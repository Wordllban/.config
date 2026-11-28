import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, run, openOverlay, closeOverlay, theme, window, shared, layout, settings, props, updates, nextCommand, checking } from "herdr";

// The islands' fill at the opacity in islands-workspace-chrome/settings.json (1 when unset).
// Over a background picture with see-through terminals, at the terminals' opacity instead.
const islandFill = (c) => {
  const o = wallpaperOpacity() ?? shared("islands.opacity");
  if (typeof o !== "number" || o >= 1 || !/^#[0-9a-f]{6}$/i.test(c)) return c;
  return c + Math.round(Math.max(0, o) * 255).toString(16).padStart(2, "0");
};

// The panes' opacity when the background picker made them see-through on the shown layout: it
// records { layout, opacity } in shared state, clears the terminals and gives the pane frame the
// theme's background at that opacity. Null otherwise, so other setups look as they always have.
// Same as seeThroughOpacity in the mods' kit/theme.js.
// The opacity the Wallpaper mod recorded for the shown layout, 1 (solid) included, so its 100%
// wins over islands.opacity. Null when it recorded none for this layout.
function wallpaperOpacity() {
  const s = shared("backgrounds.seeThrough");
  if (!s || typeof s !== "object" || s.layout !== shared("layout")) return null;
  const o = Number(s.opacity);
  return Number.isFinite(o) ? Math.min(1, Math.max(0, o)) : null;
}

function seeThroughOpacity() {
  const s = shared("backgrounds.seeThrough");
  if (!s || typeof s !== "object" || s.layout !== shared("layout")) return null;
  const root = layout();
  if (!root || typeof root.background !== "object" || typeof root.background?.image !== "string") return null;
  const o = Number(s.opacity);
  return Number.isFinite(o) && o < 1 ? Math.max(0, o) : null;
}

// The borders' color: light or dark when the background picker wrote one of its two into the
// layout's main pane frame, else the theme's. Other custom colors there don't change the mods.
// None in the Wallpaper mod hides them: it records borders: "none" for the shown layout.
const wallpaperBordersHidden = () => {
  const s = shared("backgrounds.seeThrough");
  return Boolean(s && typeof s === "object" && s.layout === shared("layout") && s.borders === "none");
};
const PICKER_BORDERS = ["#ffffff26", "#00000059"];
const edge = (t) => {
  if (wallpaperBordersHidden()) return "#00000000";
  const c = find(layout(), "main")?.content?.pane?.border?.color;
  return PICKER_BORDERS.includes(c) ? c : t.border;
};

// The hover fill: the theme's hover color laid over the tab's own color, then at the islands'
// opacity like the tab. A hover color with its own alpha alone would show the picture through.
const over = (base, top) => {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(top), b = /^#([0-9a-f]{6})$/i.exec(base);
  if (!m || !b) return top;
  const a = m[2] ? parseInt(m[2], 16) / 255 : 1;
  const ch = (h, i) => parseInt(h.slice(i, i + 2), 16);
  return "#" + [0, 2, 4].map(i => Math.round(ch(m[1], i) * a + ch(b[1], i) * (1 - a)).toString(16).padStart(2, "0")).join("");
};
const hoverFill = (t) => islandFill(over(t.surface, t.hover));
// Space between tab pills; fitTabs uses it too, to tell how many fit.
const TAB_GAP = 6;

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// Herdr-named tabs follow their agent's live title; names the person gave stay.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Tabs extends View {
  init(_p, cx) {
    this.pressed = null;
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    // Only the copy drawing the button card answers ⌘/ (keys.json: "islands-tabs.keys").
    if (props()?.part === "tabs" || checking()) return;
    cx.spawn(async () => {
      for (;;) if ((await nextCommand()) === "keys") this.toggleKeys();
    });
  }

  // The cheatsheet drops down under its button; from a key before any click, it opens centered.
  toggleKeys() {
    const closedAt = shared("keys.closedAt") ?? 0;
    if (this.keysOverlay && this.keysOpenedAt > closedAt) {
      closeOverlay(this.keysOverlay);
      this.keysOverlay = null;
      return;
    }
    // A press on the button closes the open sheet first; its click must not reopen it.
    if (Date.now() - closedAt < 400) return;
    const z = Number(settings().zoom) || 1, width = 460, height = 600, b = this.keysBox;
    this.keysOverlay = b
      ? openOverlay({ mod: "islands-keys", kind: "popup", width, height, at: { x: b.x + b.width - width * z, y: b.y + b.height + 8 * z } })
      : openOverlay({ mod: "islands-keys", kind: "dialog", width, height });
    this.keysOpenedAt = Date.now();
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // Which tabs the strip shows. All at full width when they fit. Otherwise the others shrink to
  // icons, and if even that is too wide, the run around the active tab that fits. The wheel and
  // clicks on the faded edge tabs reach the rest.
  fitTabs(tabs, width) {
    const room = this.stripWidth, gap = TAB_GAP;
    const full = tabs.map(c => width(c, false));
    if (!room || full.reduce((n, w) => n + w + gap, -gap) <= room) return { compact: false, from: 0, to: tabs.length };
    const w = tabs.map((c, i) => c.active ? full[i] : width(c, true));
    const a = Math.max(0, tabs.findIndex(c => c.active));
    let from = a, to = a + 1, used = w[a] ?? 0, grew = true;
    while (grew) {
      grew = false;
      if (to < tabs.length && used + gap + w[to] <= room) { used += gap + w[to]; to++; grew = true; }
      if (from > 0 && used + gap + w[from - 1] <= room) { from--; used += gap + w[from]; grew = true; }
    }
    return { compact: true, from, to: Math.max(to, from + 1) };
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action, pill = false) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim)
      .when(pill, el => el.bg(t.surface).border(1).border_color(edge(t))) // neutral pill, like a tab
      .hover(s => s.bg(hoverFill(t)).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const info = (c) => {
      const tabPanes = allPanes.filter(p => p.tab === c.id);
      const chat = tabPanes.length > 0 && tabPanes.every(p => p.mod === "hey-chat");
      const lead = tabPanes.find(p => p.program?.agent) ?? tabPanes[0];
      const program = chat ? { icon: "mods/islands-tabs/chat.svg", tint: true } : lead?.program;
      const name = chat ? c.name.replace(/^Chat · /, "") : label(c, lead);
      return { program, name: c.zoomed ? `${name} Z` : name };
    };
    const allPanes = panes();
    // Mods can't measure text, so tab widths are estimated (12 px Geist, about 6.2 px a character).
    const width = (c, compact) => {
      const { program, name } = info(c);
      if (compact) return 2 + 20 + (program?.icon ? 14 : 8);
      const status = ["working", "blocked", "done"].includes(c.status) ? 19 : 0;
      return 30 + (program?.icon ? 21 : 0) + Math.min(name.length * 6.2, 170) + status + (c.active ? 19 : 0);
    };
    const fit = this.fitTabs(shown, width);
    // props.joined: all tabs share one pill with a thin divider between them, instead of a pill each.
    const joined = props()?.joined === true;
    // compact: icon only (first letter without one), name in a tooltip. faded: more tabs are hidden past it.
    // first, last: this tab sits at that end of the joined pill.
    const item = (c, i, compact, faded, first = false, last = false) => {
      const { program, name } = info(c);
      return h_flex().id(`tab-${c.id}`).h_full().px(compact ? 10 : 14).gap(7).items_center().flex_none().text_size(12)
        .when(compact, el => el.tooltip(name)).when(faded, el => el.opacity(0.4))
        // Every tab is a pill, as tall and round as the Herdr card. When joined, the one shared pill around them draws that instead.
        .when(!joined, el => el.rounded(14).border(1).border_color(edge(t)).bg(islandFill(t.surface)))
        // The pill clips to a rectangle, not to its round ends, so the end tabs round their own outer corners
        // (the pill's 14 minus its 1 px border) to keep the hover color inside.
        .when(joined && first, el => el.rounded_l(13)).when(joined && last, el => el.rounded_r(13))
        .text_color(c.active ? t.ansi3 : t.muted) // the active one in the theme's yellow (ansi3), like the branch pill
        .hover(s => s.bg(hoverFill(t)))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(c.active ? t.ansi3 : t.muted) : image(program.icon).size(14)))
        .when(!compact || !program?.icon, el => el.child(div().max_w(170).truncate().child(compact ? name.slice(0, 1) : name)))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Clear the window buttons by 10px+ when they reach past the sidebar; else align with the main panel.
    const tabsLeft = (root?.padding ?? 0) + (sidebar?.hidden ? 0 : (sidebar?.size?.px ?? 0) + (root?.gap ?? 0));
    const lightsOverlap = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? (root.traffic_lights[0] + 56) / settings().zoom - tabsLeft
      : 0;
    const lightsPadding = lightsOverlap > 0 ? Math.max(10, lightsOverlap) : 0;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    // props.part: "tabs" draws only the tab strip, "actions" only the button card, unset both.
    const part = props()?.part;
    if (part !== "tabs") this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).size(26).flex_none().items_center().justify_center().rounded(6)
        .border(1).border_color(on ? t.accent : "#00000000").text_color(on ? t.accent : t.muted)
        .hover(s => s.bg(hoverFill(t))).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14));
    };
    const iconButton = (id, icon, tip, action) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(6)
      .text_color(t.muted).hover(s => s.bg(hoverFill(t))).tooltip(tip).on_mouse_down("left", stop).on_click(action).child(svg(icon).size(14));
    // The buttons on the right share one card, like the sidebar's, flush with the main panel's right edge.
    const actions = h_flex().id("tab-actions").flex_none().h_full().px(10).gap(2).items_center().rounded(14).bg(islandFill(t.chrome)).border(1).border_color(edge(t))
        .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
        // props.wallpaper: a wallpaper button after "+", opening the wallpapers mod's settings popup.
        .when(props()?.wallpaper === true, el => el.child(iconButton("tab-wallpaper", "mods/wallpapers/image.svg", "Wallpaper", () => run("wallpapers.menu"))))
        .when(enabled.includes("files"), el => el.child(panelButton("files", "mods/files/file.svg")))
        .when(enabled.includes("changes"), el => el.child(panelButton("changes", "mods/changes/changes.svg")))
        .child(div().w(1).h(16).mx(3).flex_none().bg(edge(t)))
        .child(iconButton("tab-keys", "mods/islands-tabs/keyboard.svg", "Keyboard shortcuts (⌘/)", () => this.toggleKeys())
          .on_mouse_down("left", (e) => { this.keysBox = e.bounds; }))
        .child(iconButton("tab-machine", "mods/islands-workspace-chrome/monitor.svg", "Add machine", () => run("mod.open", { name: "machine-add" })))
        .child(iconButton("tab-settings", "mods/islands-workspace-chrome/settings.svg", "Settings", () => run("app.settings"))
          .when(Boolean(updates().app.ready), el => el.relative().child(div().absolute().top(4).right(4).size(6).rounded_full().bg(t.accent))))
        .when(w?.buttons, el => el.child(div().w(1).h(16).mx(3).flex_none().bg(edge(t)))
          .child(button("minimize", w.platform === "windows" ? svg("mods/islands-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
          .child(button("maximize", w.platform === "windows" ? svg(`mods/islands-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
          .child(button("close-window", w.platform === "windows" ? svg("mods/islands-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
    if (part === "actions") return h_flex().size_full().justify_end().items_center().child(actions);
    const tabItems = shown.slice(fit.from, fit.to).map((c, k) => {
      const i = fit.from + k;
      return item(c, i, fit.compact && !c.active, (k === 0 && fit.from > 0) || (i === fit.to - 1 && fit.to < shown.length), k === 0, i === fit.to - 1);
    });
    // Joined: one pill that hugs the tabs, clipped to its round ends, with a divider before every tab but the first.
    const strip = joined && tabItems.length > 0
      ? [h_flex().id("tab-pill").h_full().flex_none().items_center().rounded(14).overflow_hidden().border(1).border_color(edge(t)).bg(islandFill(t.surface))
          .children(tabItems.flatMap((el, k) => (k === 0 ? [el] : [div().w(1).h(14).flex_none().bg(edge(t)), el])))]
      : tabItems;
    return h_flex().size_full().min_w(0).pl(lightsPadding).gap(3).items_center() // no fill: the canvas shows through
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(TAB_GAP).overflow_x_scrollbar()
        .on_size_change((s, cx) => { const w = Math.floor(s.width); if (w !== this.stripWidth) { this.stripWidth = w; cx.notify(); } })
        .children(strip))
      .when(part !== "tabs", el => el.child(actions));
  }
}
