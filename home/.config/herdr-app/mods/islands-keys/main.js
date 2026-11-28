// Keyboard shortcuts cheatsheet, opened from the top bar's keyboard button (and ⌘/).
// Rows come from keys(), so it follows keys.json; bindings no row describes land in "Other".

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { keys, commands, props, closeOverlay, run, theme, setShared } from "herdr";

const ROWS = [
  ["Navigate", "Go to a tab, space or agent", ["mod.open:islands-picker"]],
  ["Navigate", "Next / previous tab", ["tab.next", "tab.prev"]],
  ["Navigate", "Tab 1 to 9", [/^tab\.select:\d+$/]],
  ["Navigate", "Next / previous space", ["space.next", "space.prev"]],
  ["Navigate", "Space 1 to 9", [/^space\.select:\d+$/]],
  ["Navigate", "Next / previous agent", ["agent.next", "agent.prev"]],
  ["Create", "New tab", ["tab.new"]],
  ["Create", "Close tab", ["tab.close"]],
  ["Create", "New space", ["space.new"]],
  ["Create", "Rename tab", ["tab.rename"]],
  ["Create", "Rename space", ["space.rename"]],
  ["Panes", "Focus the pane beside", [/^pane\.go:/]],
  ["Panes", "Swap with the pane beside", [/^pane\.swap:/]],
  ["Panes", "Split right", ["pane.split:right"]],
  ["Panes", "Split down", ["pane.split:down"]],
  ["Panes", "Zoom pane / show all", ["pane.zoom"]],
  ["Panes", "Close pane", ["pane.close"]],
  ["Panes", "Show / hide sidebar", ["layout.toggle:sidebar"]],
  ["Panes", "Next layout", ["layout.switch"]],
  ["Terminal", "Find", ["terminal.search"]],
  ["Terminal", "Select all", ["terminal.select_all"]],
  ["Terminal", "Copy", ["terminal.copy"]],
  ["Terminal", "Paste", ["terminal.paste"]],
  ["Terminal", "Paste image", ["terminal.paste_image"]],
  ["Terminal", "Word back / forward", ["send:\u001bb", "send:\u001bf"]],
  ["Terminal", "Line start / end", ["send:\u0001", "send:\u0005"]],
  ["Terminal", "Delete word before", ["send:\u0017"]],
  ["Terminal", "Delete to line start", ["send:\u0015"]],
  ["App", "Command palette", ["app.palette"]],
  ["App", "This cheatsheet", ["islands-tabs.keys", "app.help"]],
  ["App", "Settings", ["app.settings"]],
  ["App", "Bigger / smaller / normal size", ["app.zoom_in", "app.zoom_out", "app.zoom_reset"]],
  ["App", "Hide / hide others", ["app.hide", "app.hide_others"]],
  ["App", "Minimize", ["window.minimize"]],
  ["App", "Quit", ["app.quit"]],
  ["App", "Reset layout and keys (escape hatch)", ["app.reset"]],
];
const GROUPS = ["Navigate", "Create", "Panes", "Terminal", "App", "Other"];
export const HEIGHT = 600;
const CHORDS = "⌃B chords";

const MODS = [["ctrl", "⌃"], ["alt", "⌥"], ["shift", "⇧"], ["cmd", "⌘"]];
const NAMES = { left: "←", right: "→", up: "↑", down: "↓", enter: "↩", tab: "⇥", backspace: "⌫", escape: "Esc", space: "Space", delete: "⌦" };

// "cmd-shift-]" -> { prefix: "⇧⌘", key: "]" }; a trailing "-" or "+" is the key itself.
function stroke(s) {
  const parts = s.endsWith("--") ? [...s.slice(0, -2).split("-"), "-"] : s.split("-");
  const key = parts.pop();
  const held = new Set(parts);
  const name = NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));
  return { prefix: MODS.filter(([m]) => held.has(m)).map(([, g]) => g).join(""), key: name };
}

// One binding: a single stroke, or a chord such as "ctrl-b h" (press ⌃B, then H).
function parse(binding) {
  const strokes = binding.split(" ").map(stroke);
  const last = strokes.pop();
  const lead = strokes.map((s) => s.prefix + s.key).join(" ");
  return { lead, prefix: last.prefix, key: last.key, chord: strokes.length > 0 };
}

// Bindings sharing everything but the final key make one cap: "⌥⌘ ←→↑↓", "⌃B then H J K L".
function caps(bindings) {
  const groups = new Map();
  for (const b of bindings) {
    const p = parse(b);
    const id = `${p.lead}|${p.prefix}`;
    if (!groups.has(id)) groups.set(id, { ...p, keys: [] });
    if (!groups.get(id).keys.includes(p.key)) groups.get(id).keys.push(p.key);
  }
  return [...groups.values()].map((g) => {
    const digits = g.keys.length > 3 && g.keys.every((k) => /^\d$/.test(k));
    const tail = digits ? `${g.keys[0]}…${g.keys.at(-1)}` : g.keys.join(" ");
    return g.lead ? { lead: g.lead, rest: g.prefix + tail } : { text: g.prefix + (g.keys.length > 1 && g.prefix ? " " : "") + tail };
  });
}

// A key action as a command call, or null when a row has no single thing to run.
function runnable(action) {
  if (typeof action !== "string" || action.startsWith("send:")) return null;
  const [name, value] = action.split(/:(.*)/s);
  if (value === undefined) return { name, args: {} };
  const first = commands().find((c) => c.name === name)?.args?.[0]?.name;
  return first ? { name, args: { [first]: /^\d+$/.test(value) ? Number(value) : value } } : null;
}

export default class Keys extends View {
  init(_props, cx) {
    this.filter = "";
    this.group = "All";
    this.input = InputState.new({ placeholder: "Filter by what it does or by key" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value(); cx.notify(); });
    this.input.focus();
    cx.timer.after(300, () => this.input.focus());
  }

  close() {
    // The button that opened this closes it too; without a mark its click would reopen it.
    setShared("keys.closedAt", Date.now());
  }

  rows() {
    const all = keys();
    const used = new Set();
    const match = (pattern, action) => (typeof pattern === "string" ? pattern === action : pattern.test(action));
    const rows = ROWS.map(([group, label, patterns]) => {
      const actions = [];
      const bindings = [];
      for (const pattern of patterns) {
        for (const k of all) {
          if (!match(pattern, k.action) || bindings.includes(k.keys)) continue;
          used.add(k);
          if (!actions.includes(k.action)) actions.push(k.action);
          bindings.push(k.keys);
        }
      }
      return { group, label, bindings, run: actions.length === 1 ? runnable(actions[0]) : null };
    }).filter((r) => r.bindings.length > 0);
    const seen = new Set(rows.flatMap((r) => r.bindings));
    for (const k of all) {
      if (used.has(k) || seen.has(k.keys)) continue;
      seen.add(k.keys);
      rows.push({ group: "Other", label: k.action.replace(/[._:]/g, " "), bindings: [k.keys], run: runnable(k.action) });
    }
    return rows;
  }

  cap(t, text) {
    return h_flex().h(20).px(6).flex_none().items_center().rounded(5).bg(t.raised ?? t.surface).border(1).border_color(t.border)
      .text_size(11.5).font_medium().text_color(t.foreground).child(text);
  }

  render() {
    const t = theme();
    const f = this.filter.trim().toLowerCase();
    const chordsOnly = this.group === CHORDS;
    const rows = this.rows()
      .map((r) => (chordsOnly ? { ...r, bindings: r.bindings.filter((b) => b.includes(" ")) } : r))
      .filter((r) => r.bindings.length > 0)
      .filter((r) => this.group === "All" || chordsOnly || r.group === this.group)
      .map((r) => ({ ...r, caps: caps(r.bindings) }))
      .filter((r) => !f || r.label.toLowerCase().includes(f) || r.bindings.some((b) => b.includes(f))
        || r.caps.some((c) => `${c.lead ?? ""} ${c.rest ?? c.text}`.toLowerCase().includes(f)));
    const present = new Set(this.rows().map((r) => r.group));
    const chips = ["All", ...GROUPS.filter((g) => present.has(g)), CHORDS];

    const row = (r, i) => {
      const parts = [];
      r.caps.forEach((c, j) => {
        if (j > 0) parts.push(div().px(2).text_size(10.5).text_color(t.dim).child("or"));
        if (c.lead) parts.push(this.cap(t, c.lead), div().text_size(10.5).text_color(t.dim).child("then"), this.cap(t, c.rest));
        else parts.push(this.cap(t, c.text));
      });
      return h_flex().id(`key-${r.group}-${i}`).h(28).flex_none().px(8).gap(5).items_center().rounded(7).text_size(12.5)
        .when(Boolean(r.run), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => {
          closeOverlay(props().overlay);
          run(r.run.name, r.run.args);
        }))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.label))
        .children(parts);
    };
    const sections = GROUPS.map((g) => [g, rows.filter((r) => r.group === g)]).filter(([, list]) => list.length > 0);

    // A popup doesn't hand its content a definite height, so the list's flex_1 would get none.
    return v_flex().id("keys").w_full().h(HEIGHT).min_h(0).p(10).gap(8).bg(t.popover).text_color(t.foreground)
      .child(h_flex().h(24).px(4).gap(8).items_center()
        .child(div().text_size(13.5).font_semibold().child("Keyboard shortcuts"))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("toggle"))
        .child(this.cap(t, "⌘/")))
      .child(Input.new(this.input).h(32).flex_none().px(10).rounded(8).border_1().border_color(t.border).bg(t.raised ?? t.surface).text_size(12.5).text_color(t.foreground))
      .child(h_flex().flex_wrap().gap(4).children(chips.map((c) => {
        const on = c === this.group;
        return h_flex().id(`chip-${c}`).h(24).px(10).items_center().rounded(12).text_size(11.5).cursor_pointer()
          .when(on, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
          .when(!on, (el) => el.border(1).border_color(t.border).text_color(t.muted).hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => { this.group = c; cx.notify(); })
          .child(c);
      })))
      .child(v_flex().id("keys-list").flex_1().min_h(0).gap(1).overflow_y_scrollbar()
        .when(sections.length === 0, (el) => el.child(div().p(12).text_size(12).text_color(t.dim).child("No shortcut matches.")))
        .children(sections.flatMap(([g, list]) => [
          div().px(8).pt(6).pb(4).text_size(10.5).font_semibold().text_color(t.muted).child(g.toUpperCase()),
          ...list.map(row),
        ])))
      .child(div().px(4).text_size(11).text_color(t.dim).child("Click a row to run it · Esc to close"));
  }
}
