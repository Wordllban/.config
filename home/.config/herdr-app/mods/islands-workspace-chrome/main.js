import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, shared, setShared, updates, layout, appHome, readTextFile, watchFolder, spaces, agents } from "herdr";

// A #rrggbb color at an opacity (0..1), as #rrggbbaa. Other colors stay as they are.
const fade = (c, o) => typeof o !== "number" || o >= 1 || !/^#[0-9a-f]{6}$/i.test(c)
  ? c : c + Math.round(Math.max(0, o) * 255).toString(16).padStart(2, "0");
// The islands' fill at "opacity" in this mod's settings.json (1 when unset).
// With the background picker's see-through panes, at the panes' opacity instead.
const islandFill = (c) => fade(c, wallpaperOpacity() ?? shared("islands.opacity"));

// The main panel's fill comes from the layout, not a mod, so "main_opacity" rewrites
// the main pane's background there: the theme's background, faded. At 1 it goes back
// to the plain theme color. Only writes when the value differs.
function applyMainOpacity() {
  const root = layout();
  const pane = find(root, "main")?.content?.pane;
  if (!pane) return;
  // The background picker made the panes see-through: their frame is the theme's background at
  // that opacity, written as a color, so it is written again when the theme changes (render).
  if (seeThroughOpacity() !== null) { syncSeeThrough(); return; }
  const o = shared("islands.mainOpacity");
  const want = typeof o === "number" && o < 1 ? fade(theme().background, o) : "background";
  if (pane.background === want) return;
  const next = JSON.parse(JSON.stringify(root));
  find(next, "main").content.pane.background = want;
  run("layout.set", { layout: next });
}

/** See-through panes: the main pane frame at the theme's background and the panes' opacity. */
function syncSeeThrough() {
  const root = layout();
  const pane = find(root, "main")?.content?.pane;
  const o = seeThroughOpacity();
  if (!pane || o === null) return;
  const want = fade(theme().background, o);
  if (pane.background === want) return;
  const next = JSON.parse(JSON.stringify(root));
  find(next, "main").content.pane.background = want;
  run("layout.set", { layout: next });
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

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

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 100;
// The macOS window buttons: in the brand card while the sidebar is wide; on the 56px rail they
// don't fit in it, so the card turns into an empty corner and they sit there, ending before the
// tab bar starts (12 padding + 56 + 12 gap = 80; the buttons take about 52 from x = 20).
const LIGHTS_X = 24;
const LIGHTS_X_RAIL = 20;
const LIGHTS_Y = 24;
// Herdr can only move the macOS window buttons, not remove them: placed far outside the window
// they don't show. Close, minimize and full screen remain in the menu bar and on their keys.
const HIDE_WINDOW_BUTTONS = true;
const OFFSCREEN = [-200, -200];

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 56 : 44 });
}

export default class WorkspaceChrome extends View {
  // The header copy reads settings.json and shares both opacities with every islands mod,
  // again whenever the file changes.
  init(p, cx) {
    if (p?.footer) return;
    const dir = `${appHome()}/mods/islands-workspace-chrome`;
    const clamp = (v) => (typeof v === "number" ? Math.min(1, Math.max(0, v)) : 1);
    cx.spawn(async () => {
      for (;;) {
        let s = {};
        try { s = JSON.parse((await readTextFile(`${dir}/settings.json`)) ?? "{}"); } catch {}
        const o = clamp(s.opacity), main = clamp(s.main_opacity);
        if (shared("islands.opacity") !== o) setShared("islands.opacity", o);
        if (shared("islands.mainOpacity") !== main) setShared("islands.mainOpacity", main);
        applyMainOpacity();
        await watchFolder(dir);
      }
    });
  }
  // The shown space's machine (an icon when it is this computer), its branch, and its agents:
  // a red "N needs you" when any is waiting on the person.
  status(t) {
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const icon = (name, color) => svg(`mods/islands-workspace-chrome/${name}.svg`).size(12).flex_none().text_color(color);
    return h_flex().h(28).px(8).gap(10).items_center().min_w(0).text_size(11.8).text_color(t.muted)
      .child(h_flex().id("status-machine").flex_none().gap(5).items_center().tooltip(space?.machine ?? "This computer")
        .child(icon(space?.machine ? "server" : "monitor", t.working))
        .when(Boolean(space?.machine), el => el.child(div().max_w(70).truncate().child(space.machine))))
      .when(Boolean(space?.branch), el => el.child(h_flex().min_w(0).gap(5).items_center()
        .child(icon("branch", t.accent)).child(div().min_w(0).truncate().child(space.branch))))
      .child(h_flex().flex_none().gap(5).items_center()
        .child(div().size(6).rounded(3).bg(needs > 0 ? t.blocked : list.length > 0 ? t.done : t.dim))
        .child(needs > 0 ? div().text_color(t.blocked).child(`${needs} needs you`) : div().child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)));
  }

  button(id, label, action) {
    const t = theme();
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
  }
  render() {
    const t = theme();
    const collapsed = narrow();
    // Mods draw again when the theme changes: the header copy keeps see-through panes in its colors.
    if (!props()?.footer) syncSeeThrough();
    if (props()?.footer) {
      // Bigger icons on the macOS rail, matching the space tiles.
      const big = collapsed && (find(layout(), "sidebar")?.size?.px ?? 0) >= 56;
      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(collapsed ? 6 : 8).gap(9).items_center().rounded(8).when(collapsed, el => el.justify_center())
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/islands-workspace-chrome/${icon}.svg`).size(big ? 18 : 14))
        .when(!collapsed, el => el.child(div().min_w(0).truncate().child(label)));
      const settings = row("settings", "settings", "Settings", false, () => run("app.settings"))
        .when(Boolean(updates().app.ready), el => el.child(div().size(6).rounded_full().bg(t.accent)));
      const card = v_flex().size_full().rounded(13).overflow_hidden().bg(islandFill(t.chrome)).px(collapsed ? 5 : 8).py(8).text_size(13); // its own card, no divider
      if (collapsed) return card.child(settings).child(row("machine", "plus", "Add machine", true, () => run("mod.open", { name: "machine-add" })));
      // Wide: the status line (what the old bottom status bar showed) over Settings and an
      // Add machine button, in the same 72px.
      return card.child(this.status(t)).child(h_flex().items_center().gap(2)
        .child(settings.flex_1().min_w(0))
        .child(h_flex().id("machine").size(28).flex_none().items_center().justify_center().rounded(8).text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip("Add machine")
          .on_click(() => run("mod.open", { name: "machine-add" })).child(svg("mods/islands-workspace-chrome/plus.svg").size(14))));
    }
    // A narrow sidebar drops the logo, then search, so nothing overlaps.
    // Room needed: left padding, logo 20, buttons 26 each, gaps 4, right padding 10, plus the card border.
    const lights = window()?.platform === "macos" && !window()?.fullscreen && !HIDE_WINDOW_BUTTONS;
    const left = lights ? 76 : 14;
    const root = layout();
    const width = find(root, "sidebar")?.size?.px ?? Infinity;
    const emptyCorner = collapsed && lights;
    const want = HIDE_WINDOW_BUTTONS ? OFFSCREEN : [emptyCorner ? LIGHTS_X_RAIL : LIGHTS_X, LIGHTS_Y];
    const brand = find(root, "brand");
    const placed = root?.traffic_lights;
    if (Array.isArray(placed) && (placed[0] !== want[0] || placed[1] !== want[1] || Boolean(brand?.border) === emptyCorner)) {
      const next = JSON.parse(JSON.stringify(root));
      next.traffic_lights = want;
      const card = find(next, "brand");
      if (card && emptyCorner) delete card.border;
      else if (card) card.border = { width: 1, color: "border" };
      run("layout.set", { layout: next });
    }
    if (emptyCorner) return div();
    const showSearch = width >= left + 26 + 4 + 26 + 10 + 4;
    const showLogo = width >= left + 20 + 4 + 26 + 4 + 26 + 10 + 4;
    return h_flex().size_full().rounded(13).overflow_hidden().bg(islandFill(t.chrome)).when(collapsed, el => el.justify_center()).when(!collapsed, el => el.pl(14).pr(10)).gap(4).items_center().text_size(13.5)
      .when(lights && !collapsed, el => el.pl(76))
      .when(!collapsed, el => el.child(h_flex().flex_1().min_w(0).gap(8).items_center()
        .when(showLogo, el => el.child(image("frame/welcome/herdr.png").size(20).flex_none().rounded(5)))))
      // The macOS rail without traffic lights (full screen) has the row free: the logo alone.
      .when(collapsed && window()?.platform === "macos" && Boolean(window()?.fullscreen), el => el.child(image("frame/welcome/herdr.png").size(20).flex_none().rounded(5)))
      .when(!collapsed && showSearch, el => el.child(this.button("search", svg("mods/islands-workspace-chrome/search.svg").size(15), () => run("mod.open", { name: "islands-picker" }))))
      .when(!(collapsed && window()?.platform === "macos" && Boolean(window()?.fullscreen)), el => el.child(this.button("sidebar-toggle", svg("mods/islands-workspace-chrome/sidebar.svg").size(15), toggleSidebar)));
  }
}
