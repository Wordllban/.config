"""Collect and apply the portable part of Orca's preferences.

Usage: orca_preferences.py export <orca user data dir>
       orca_preferences.py apply [--dry-run] [--backup <file>] <orca user data dir> <preferences.json>

Orca has no preferences file. It keeps them as JSON documents in the active profile's SQLite
database, one row per domain in profile_state_documents:

    domain, payload (compact JSON), domain_version, revision, updated_at (ms), content_hash

content_hash is the SHA-256 of payload. Every write takes the next profile revision, stored as
text under profile_state_meta 'revision', for the rows it changes and for the profile.

export prints the portable keys of the 'settings' and 'ui' domains. apply merges such a file
over those two rows the way Orca's own offline commands do, in one fenced transaction, and
prints the changed domains. It must only run while Orca is stopped: a running Orca holds this
state in memory and would conflict with the new revision.

Exit codes: 0 done, 1 refused or failed, 2 no Orca profile on this machine.
"""
import argparse
import hashlib
import json
import re
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

SUPPORTED_SCHEMA_VERSIONS = {3}
DOMAINS = ("settings", "ui")

# 'settings' is mostly preferences, so it is collected except for what belongs to one machine:
# paths, devices, network, accounts, caches, consents and one-time migration markers.
SETTINGS_EXCLUDED = {
    "activeClaudeManagedAccountId",
    "activeCodexManagedAccountId",
    "activeCodexManagedAccountIdsByRuntime",
    "activeRuntimeEnvironmentId",
    "androidSdkPath",
    "claudeCodeThemeSyncOffer",
    "claudeManagedAccounts",
    "codexManagedAccounts",
    "commitMessageAi.discoveredModelsByAgent",
    "commitMessageAi.discoveredModelsByAgentByHost",
    "commitMessageAi.selectedModelByAgentByHost",
    "defaultLinearTeamSelection",
    "defaultRepoSelection",
    "devPluginPaths",
    "floatingTerminalTrustedCwds",
    "githubProjects",
    "httpProxyBypassRules",
    "httpProxyUrl",
    "localAccountWslDistro",
    "localBaseRefSuggestionDismissed",
    "machineName",
    "minimaxGroupId",
    "mobileEmulatorDefaultDeviceUdid",
    "mobilePairingCustomAddress",
    "mobilePairingCustomAddresses",
    "nodeDistMirrorUrl",
    "notifications.customSoundPath",
    "opencodeSessionCookie",
    "opencodeWorkspaceId",
    "openLinksInAppPreferencePrompted",
    # A consent approves a plugin's code on one machine; each machine gives its own.
    "pluginConsents",
    "sourceControlAi.discoveredModelsByAgent",
    "sourceControlAi.discoveredModelsByAgentByHost",
    "sourceControlAi.selectedModelByAgentByHost",
    "telemetry",
    "terminalPluginPalettes",
    "terminalWindowsWslDistro",
    "voice.microphoneDeviceId",
    "voice.microphoneDeviceLabel",
    "voice.modelsDir",
    "voice.openAiApiKeyConfigured",
    "workspaceDir",
    "workspaceDirHistory",
}
SETTINGS_EXCLUDED_PATTERN = re.compile(r"Migrated|Defaulted|MigrationApplied|KeybindingSeed$")

# 'ui' is mostly per-machine state, so only the layout choices are collected.
UI_INCLUDED = {
    "activityBarPosition",
    "agentActivityDisplayMode",
    "agentsCompactMode",
    "agentsGroupBy",
    "agentsHideAutomationGeneratedWorkspaces",
    "agentsHideCliCreatedWorkspaces",
    "agentsHideWorkspacesFromOtherDevices",
    "agentsReadFilter",
    "agentsShowChildAgents",
    "agentsShowSearch",
    "alwaysShowDefaultBranchWorkspace",
    "botSidebarView",
    "browserDefaultZoomLevel",
    "combinedDiffFileTreeWidth",
    "editorFontZoomLevel",
    "groupBy",
    "hideAutomationGeneratedWorkspaces",
    "hideBotCreatedWorkspaces",
    "hideCliCreatedWorkspaces",
    "hideDefaultBranchWorkspace",
    "hideDetachedHeadWorkspaces",
    "hideSleepingWorkspaces",
    "hideWorkspacesFromOtherDevices",
    "markdownTocPanelWidth",
    "projectOrderBy",
    "rightSidebarWidth",
    "showActiveOnly",
    "showAgentModels",
    "showSleepingWorkspaces",
    "sidebarProjectsFirst",
    "sidebarWidth",
    "sortBy",
    "statusBarItems",
    "statusBarUsageFormat",
    "statusBarUsageMode",
    "statusBarVisible",
    "syncTaskStatusFromWorkspaceBoard",
    "uiZoomLevel",
    "usagePercentageDisplay",
    "workspaceBoardColumnWidth",
    "workspaceBoardOpacity",
    "workspaceStatuses",
    "worktreeCardProperties",
}

SECRET_KEY_PATTERN = re.compile(r"token|secret|password|cookie|credential|api_?key", re.I)


class Refused(Exception):
    pass


class NoProfile(Exception):
    pass


def portable_settings(value, path=""):
    if not isinstance(value, dict):
        return value
    kept = {}
    for key, item in value.items():
        item_path = f"{path}.{key}" if path else key
        if item_path in SETTINGS_EXCLUDED or (not path and SETTINGS_EXCLUDED_PATTERN.search(key)):
            continue
        if isinstance(item, str) and item and SECRET_KEY_PATTERN.search(key):
            continue
        kept[key] = portable_settings(item, item_path)
    return kept


def portable(domain, document):
    if domain == "settings":
        return portable_settings(document)
    return {key: item for key, item in document.items() if key in UI_INCLUDED}


def merged(base, overlay):
    """overlay over base: objects merge key by key, everything else is replaced."""
    if not (isinstance(base, dict) and isinstance(overlay, dict)):
        return overlay
    result = dict(base)
    for key, item in overlay.items():
        result[key] = merged(base[key], item) if key in base else item
    return result


def content_hash(payload):
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def database_path(user_data_dir):
    index_file = user_data_dir / "orca-profile-index.json"
    if not index_file.is_file():
        raise NoProfile(f"no Orca profile index at {index_file}")
    profile_id = json.loads(index_file.read_text("utf-8")).get("activeProfileId")
    if not isinstance(profile_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", profile_id):
        raise Refused(f"unexpected active profile id in {index_file}")
    database = user_data_dir / "profiles" / profile_id / "profile-state.db"
    if not database.is_file():
        raise NoProfile(f"no Orca profile database at {database}")
    return database


def read_document(db, domain):
    """The domain's row after checking it is stored the way this script writes it."""
    if db.execute("SELECT 1 FROM profile_state_document_parts_meta WHERE domain = ?", (domain,)).fetchone():
        raise Refused(f"Orca now stores '{domain}' in parts")
    row = db.execute(
        "SELECT payload, domain_version, revision, content_hash FROM profile_state_documents WHERE domain = ?",
        (domain,),
    ).fetchone()
    if row is None:
        raise Refused(f"the profile has no '{domain}' document yet; start Orca once first")
    payload, domain_version, revision, stored_hash = row
    if not isinstance(payload, str) or content_hash(payload) != stored_hash:
        raise Refused(f"the '{domain}' document does not match its content hash")
    document = json.loads(payload)
    if not isinstance(document, dict):
        raise Refused(f"the '{domain}' document is not an object")
    return {"payload": payload, "document": document, "domain_version": domain_version, "revision": revision}


def profile_revision(db):
    row = db.execute("SELECT value FROM profile_state_meta WHERE key = 'revision'").fetchone()
    if row is None or not isinstance(row[0], str) or not row[0].isdigit():
        raise Refused("the profile revision is missing or not a number")
    return int(row[0])


def check_format(db):
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version not in SUPPORTED_SCHEMA_VERSIONS:
        raise Refused(f"profile database schema {version} is not one this script knows")


def export(user_data_dir):
    database = database_path(user_data_dir)
    db = sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)
    try:
        check_format(db)
        collected = {domain: portable(domain, read_document(db, domain)["document"]) for domain in DOMAINS}
    finally:
        db.close()
    json.dump(collected, sys.stdout, indent=2, sort_keys=True, ensure_ascii=False)
    sys.stdout.write("\n")


def backup_database(database, backup_file):
    backup_file.parent.mkdir(parents=True, exist_ok=True)
    # Its own connection, so it copies the state from before the caller's open transaction.
    with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as source:
        with closing(sqlite3.connect(backup_file)) as target:
            source.backup(target)


def apply(user_data_dir, preferences_file, dry_run, backup_file):
    database = database_path(user_data_dir)
    marker = Path(f"{database}.authority")
    if not marker.is_file() or marker.read_text("utf-8").strip() != "sqlite":
        raise Refused("the profile is not marked as stored in SQLite")
    preferences = json.loads(preferences_file.read_text("utf-8"))

    # Autocommit mode, so the transaction below is exactly the one written out.
    db = sqlite3.connect(database, timeout=2, isolation_level=None)
    try:
        check_format(db)
        db.execute("BEGIN IMMEDIATE")
        revision = profile_revision(db)
        changes = []
        for domain in DOMAINS:
            wanted = preferences.get(domain)
            if not isinstance(wanted, dict):
                raise Refused(f"{preferences_file} has no '{domain}' object")
            current = read_document(db, domain)
            if current["revision"] > revision:
                raise Refused(f"the '{domain}' document is ahead of the profile revision")
            # Filtered again so a hand-edited file cannot set what export leaves out.
            document = merged(current["document"], portable(domain, wanted))
            if document != current["document"]:
                # Compact, like the JSON.stringify output Orca stores.
                payload = json.dumps(document, separators=(",", ":"), ensure_ascii=False)
                changes.append((domain, payload, current["domain_version"]))

        if not changes or dry_run:
            db.execute("ROLLBACK")
        else:
            if backup_file:
                backup_database(database, backup_file)
            next_revision = revision + 1
            now = int(time.time() * 1000)
            for domain, payload, domain_version in changes:
                db.execute(
                    "UPDATE profile_state_documents SET payload = ?, domain_version = ?, revision = ?,"
                    " updated_at = ?, content_hash = ? WHERE domain = ?",
                    (payload, domain_version, next_revision, now, content_hash(payload), domain),
                )
            db.execute("UPDATE profile_state_meta SET value = ? WHERE key = 'revision'", (str(next_revision),))
            db.execute("COMMIT")
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise
    finally:
        db.close()
    print(",".join(domain for domain, _, _ in changes) or "unchanged")


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    export_command = commands.add_parser("export")
    export_command.add_argument("user_data_dir", type=Path)
    apply_command = commands.add_parser("apply")
    apply_command.add_argument("--dry-run", action="store_true")
    apply_command.add_argument("--backup", type=Path)
    apply_command.add_argument("user_data_dir", type=Path)
    apply_command.add_argument("preferences_file", type=Path)
    args = parser.parse_args()

    try:
        if args.command == "export":
            export(args.user_data_dir)
        else:
            apply(args.user_data_dir, args.preferences_file, args.dry_run, args.backup)
    except NoProfile as error:
        print(error, file=sys.stderr)
        return 2
    except (Refused, sqlite3.Error, OSError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
