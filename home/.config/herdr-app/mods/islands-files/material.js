// File and folder icons from the Material Icon Theme, resolved the way VS Code resolves an icon theme.
import * as fs from "fs/promises";
import { appHome } from "herdr";

const ROOT = "mods/islands-files/material";
const MAPPING = `${ROOT}/dist/material-icons.json`;

function resolve(base, relative) {
  const parts = base.split("/");
  for (const part of relative.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

// Rejects when the theme isn't installed, so callers can fall back to generic icons.
export async function loadMaterialIcons() {
  const theme = JSON.parse(await fs.readFile(`${appHome()}/${MAPPING}`, "utf8"));
  const paths = new Map(Object.entries(theme.iconDefinitions).map(([id, d]) => [id, resolve(`${ROOT}/dist`, d.iconPath)]));
  let depth = 1;
  const table = entries => new Map(Object.entries(entries ?? {}).flatMap(([key, id]) => {
    if (!paths.has(id)) return [];
    depth = Math.max(depth, key.split("/").length);
    return [[key.toLowerCase(), paths.get(id)]];
  }));
  const icons = {
    fileNames: table(theme.fileNames),
    fileExtensions: table(theme.fileExtensions),
    folderNames: table(theme.folderNames),
    folderNamesExpanded: table(theme.folderNamesExpanded),
    file: paths.get(theme.file),
    folder: paths.get(theme.folder),
    folderExpanded: paths.get(theme.folderExpanded),
  };
  if (!icons.file || !icons.folder || !icons.folderExpanded) throw new Error("Incomplete Material Icon Theme mapping");
  return { ...icons, depth };
}

// Names can be keyed with parent folders (".github/ISSUE_TEMPLATE"): the longest matching suffix wins.
function byName(names, segments, depth) {
  for (let i = Math.max(0, segments.length - depth); i < segments.length; i++) {
    const hit = names.get(segments.slice(i).join("/"));
    if (hit) return hit;
  }
  return null;
}

// "a.test.ts" tries "test.ts", then "ts"; ".gitignore" tries "gitignore".
function byExtension(extensions, name) {
  const dots = name.split(".");
  for (let i = 1; i < dots.length; i++) {
    const hit = extensions.get(dots.slice(i).join("."));
    if (hit) return hit;
  }
  return null;
}

export function materialIcon(icons, path, dir, open) {
  const segments = path.toLowerCase().split(/[\\/]/).filter(Boolean);
  if (dir) {
    return byName(open ? icons.folderNamesExpanded : icons.folderNames, segments, icons.depth)
      ?? (open ? icons.folderExpanded : icons.folder);
  }
  return byName(icons.fileNames, segments, icons.depth)
    ?? byExtension(icons.fileExtensions, segments.at(-1) ?? "")
    ?? icons.file;
}
