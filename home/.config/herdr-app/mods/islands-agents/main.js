// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// A viewed done agent stays in Done until left.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Popup } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, settings, exec, watchFolder, appHome, checking } from "herdr";
import * as fs from "fs/promises";

// Space icons as islands-spaces finds them: space-icons/<space>.png, else the repo's, else _default.png.
const ICONS = "space-icons";
const ICON_FILE = /\.(png|jpe?g|svg)$/i;
const DEFAULT_ICON = "_default";
// The letter tile's colors, the same as islands-spaces draws them.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const base = (path) => path.replace(/\/+$/, "").split("/").pop();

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

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 100;

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const telling = live && live !== prog && !/^[~/]|^[A-Za-z]:\\/.test(live) && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const STATUS = { 4: "blocked", 3: "done", 2: "working", 1: "idle" };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
  { id: "manual", label: "Manual (drag to sort)", icon: "hand" },
];
// The selected agent: an accent tint and a 4px fuchsia bar on the left edge (inset px from the row's top and bottom).
const selFill = (t) => (/^#[0-9a-f]{6}$/i.test(t.accent) ? t.accent + "2e" : t.selected);
const SEL_BAR = "#df73ff"; // the status line's neon fuchsia, brighter than the theme accent
const selBar = (t, inset, left = 0) => div().absolute().left(left).top(inset).bottom(inset).w(4).rounded(2).bg(SEL_BAR);
// Agents waiting on the person (blocked, or done while unseen) pulse natively until looked at.
const pulse = (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1200 });
const sortIcon = (s) => s.icon === "hand" ? "mods/islands-agents/hand.svg" : `mods/workspace-chrome/${s.icon}.svg`;
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
    this.peekSpace = null; // the space whose rail tile opened the panel
    this.repos = {}; // JSON [machine, folder] -> repo name, null: none (yet)
    this.icons = new Map(); // lower-case name -> file in ICONS
    if (!checking()) cx.spawn(async (cx) => {
      const dir = `${appHome()}/${ICONS}`;
      try {
        for (;;) {
          const names = await fs.readdir(dir);
          this.icons = new Map(names.filter((n) => ICON_FILE.test(n)).map((n) => [n.replace(ICON_FILE, "").toLowerCase(), n]));
          cx.notify();
          await watchFolder(dir);
        }
      } catch {} // no folder: letter tiles only
    });
  }

  // The repo a space's first terminal is in, named as islands-spaces names it (a worktree by its
  // main checkout). Asked once per place; null until git answers, or when it isn't a repo.
  repoOf(s, ps, cx) {
    const tabs = new Set(s.tabs.map((c) => c.id));
    const cwd = ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
    if (!cwd) return null;
    const key = JSON.stringify([s.machine ?? null, cwd]);
    if (!(key in this.repos) && !checking()) {
      this.repos[key] = null;
      cx.spawn(async (cx) => {
        try {
          const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on: s.machine });
          const repo = r.code === 0 ? r.stdout.trim() : "";
          if (!repo) return;
          this.repos[key] = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
          cx.notify();
        } catch {}
      });
    }
    return this.repos[key];
  }

  avatar(t, s, size, radius, ps, cx) {
    const file = this.icons.get(s.name.toLowerCase())
      ?? (this.icons.size ? this.icons.get(this.repoOf(s, ps, cx)?.toLowerCase()) ?? this.icons.get(DEFAULT_ICON) : undefined);
    if (file) return image(`${ICONS}/${file}`).size(size).flex_none().rounded(radius);
    const color = shared("space.colors")?.[s.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return h_flex().size(size).flex_none().rounded(radius).bg(fill).items_center().justify_center()
      .text_size(size / 2).font_bold().text_color("#ffffff").child([...s.name][0]?.toUpperCase() ?? "?");
  }

  // Closes the panel once the pointer is outside both the rail and the panel. Window moves
  // keep arriving over terminals, where hover exits from the panel's layer don't.
  peekTrack(part, e, cx) {
    this[part] = e.bounds;
    if (!this.peekSpace) return;
    const p = e.position, slack = 6;
    const inside = (b) => b && p.x >= b.x - slack && p.x <= b.x + b.width + slack && p.y >= b.y - slack && p.y <= b.y + b.height + slack;
    if (inside(this.railBox) || inside(this.panelBox)) return;
    this.peekSpace = null;
    cx.notify();
  }

  // The panel stays while the pointer is on the rail or on the panel; the grace lets it cross between them.
  peekHover(part, on, cx) {
    this[part] = on;
    if (on || !this.peekSpace) return;
    cx.timer.after(150, (cx) => {
      if (!this.peekSpace || this.onRail || this.onPanel) return;
      this.peekSpace = null;
      cx.notify();
    });
  }

  // Manual sort: drag a row onto another; a line shows where it lands.
  agentDrag(el, a, t) {
    const base = this.manualBase ?? [];
    const from = base.indexOf(this.dragAgent), at = base.indexOf(a.address);
    const target = this.dragAgent && this.dragOver === a.address && this.dragAgent !== a.address;
    return el.relative()
      .when(this.dragAgent === a.address && this.dragOver !== a.address, (el) => el.opacity(0.5))
      .when(target, (el) => el.child(div().absolute().left(0).right(0).h(2).bg(t.accent).when(from < at, (l) => l.bottom(0)).when(from > at, (l) => l.top(0))))
      .on_mouse_down("left", (_e, cx) => { this.dragAgent = a.address; this.dragOver = a.address; cx.notify(); })
      .on_mouse_move((_e, cx) => {
        if (!this.dragAgent || this.dragOver === a.address) return;
        this.dragOver = a.address;
        cx.notify();
      });
  }

  // Rail tiles reorder their spaces (within a machine), as the spaces list does.
  spaceDrag(el, s, t) {
    const sp = spaces();
    const from = sp.findIndex((x) => x.id === this.dragSpace), at = sp.findIndex((x) => x.id === s.id);
    const target = this.dragSpace && this.dragOver === s.id && this.dragSpace !== s.id;
    return el.relative()
      .when(this.dragSpace === s.id && this.dragOver !== s.id, (el) => el.opacity(0.5))
      .when(target, (el) => el.child(div().absolute().left(2).right(2).h(2).rounded(1).bg(t.accent).when(from < at, (l) => l.bottom(-6)).when(from > at, (l) => l.top(-6))))
      .on_mouse_down("left", (_e, cx) => { this.dragSpace = s.id; this.dragOver = s.id; cx.notify(); })
      .on_mouse_move((_e, cx) => {
        const source = sp.find((x) => x.id === this.dragSpace);
        if (!source || this.dragOver === s.id || (source.machine ?? null) !== (s.machine ?? null)) return;
        this.dragOver = s.id;
        cx.notify();
      });
  }

  drop(cx) {
    const { dragAgent, dragSpace, dragOver } = this;
    this.dragAgent = this.dragSpace = this.dragOver = null;
    cx.notify();
    if (dragSpace && dragOver && dragOver !== dragSpace) {
      const index = spaces().findIndex((x) => x.id === dragOver);
      if (index !== -1) run("space.move", { id: dragSpace, index: index + 1 });
    }
    if (dragAgent && dragOver && dragOver !== dragAgent) {
      const base = this.manualBase ?? [];
      const down = base.indexOf(dragAgent) < base.indexOf(dragOver);
      const order = base.filter((x) => x !== dragAgent);
      order.splice(order.indexOf(dragOver) + (down ? 1 : 0), 0, dragAgent);
      setShared("agents.order", order);
    }
  }

  // One rail tile per space: its icon, outlined in its most urgent agent's state, a dot per agent.
  tile(t, g, ps, cx, manual) {
    const s = g.space;
    const status = STATUS[g.rank];
    const pip = (a) => {
      const st = STATUS[this.rank(a)] ?? "idle";
      const dot = div().size(5).rounded(3).flex_none();
      return st === "idle" ? dot.border(1).border_color(t.idle ?? t.dim) : dot.bg(t[st]);
    };
    return v_flex()
      .id(`sp-${s.id}`)
      .flex_none()
      .items_center()
      .gap(5)
      .cursor_pointer()
      .on_hover((on, cx) => {
        if (!on || this.peekSpace === s.id) return;
        this.peekSpace = s.id;
        cx.notify();
      })
      .when(manual, (el) => this.spaceDrag(el, s, t))
      .on_click(() => run("pane.focus", { pane: g.members[0].pane }))
      .child(h_flex()
        .id(`sp-tile-${s.id}`)
        .relative()
        .size(40)
        .rounded(9)
        .items_center()
        .justify_center()
        .when(s.active, (el) => el.bg(selFill(t)).child(selBar(t, 6, -8)))
        .when(!s.active, (el) => el.hover((st) => st.bg(t.hover)))
        .when(status !== "idle", (el) => el.child(div().absolute().inset_0().rounded(9).border(2).border_color(t[status])
          .when(status === "blocked", (el) => el.bg(t.blocked + "33"))
          .when(status === "blocked" || status === "done", pulse)))
        .child(div().when(status === "idle" && !s.active, (el) => el.opacity(0.5)).child(this.avatar(t, s, 26, 6, ps, cx)))
        .when(g.members.length > 1, (el) => el.child(h_flex().absolute().top(-4).right(-4).min_w(16).h(16).px(4)
          .rounded(8).bg(t.border).border(2).border_color(t.chrome).items_center().justify_center()
          .text_size(9).font_semibold().text_color(t.foreground).child(String(g.members.length))))
        .when(Boolean(s.machine), (el) => el.child(h_flex().absolute().bottom(-3).right(-3).size(16).rounded(8)
          .bg(t.chrome).border(1).border_color(t.border).items_center().justify_center().text_color(t.ansi6)
          .child(svg("mods/workspace-chrome/server.svg").size(9)))))
      // Four dots fit under a 40px tile; the count badge says how many there are.
      .child(h_flex().h(5).gap(3).children(g.members.slice(0, 4).map(pip)));
  }

  mark(t, st) {
    const box = h_flex().size(14).flex_none().rounded(7).items_center().justify_center();
    if (st === "blocked") return pulse(box.bg(t.blocked).text_size(9).font_bold().text_color(t.background).child("!"));
    if (st === "working") return box.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
    if (st === "done") return pulse(box.bg(t.done).text_color(t.background).child(svg("mods/workspace-chrome/check.svg").size(9)));
    return box.child(div().size(10).rounded(5).border(2).border_color(t.idle ?? t.dim));
  }

  // Beside the rail: every space with agents, the hovered tile's space highlighted.
  panel(t, groups, ctx, cx) {
    const { all, shown, now, ps, nameOf } = ctx;
    const row = (a) => {
      const st = STATUS[this.rank(a)] ?? "idle";
      const on = a.address === shown;
      const subs = this.tree(all, a.address).length;
      const when = this.since(a);
      const detail = on ? "shown" : subs ? `+${subs} sub` : when ? duration(now - when) : null;
      return h_flex()
        .id(`pk-${a.address}`)
        .h(26)
        .px(8)
        .gap(8)
        .flex_none()
        .items_center()
        .relative()
        .rounded(7)
        .text_size(12.5)
        .cursor_pointer()
        .when(on, (el) => el.bg(selFill(t)).font_semibold().child(selBar(t, 5)))
        .when(!on && st === "blocked", (el) => el.bg(t.blocked + "1f"))
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => {
          run("pane.focus", { pane: a.pane });
          this.peekSpace = null;
          this.onPanel = false;
          cx.notify();
        })
        .child(this.mark(t, st))
        .child(div().flex_1().min_w(0).truncate().text_color(st === "idle" && !on ? t.muted : t.foreground)
          .when(st === "blocked", (el) => el.font_semibold()).child(nameOf(a)))
        .when(Boolean(detail), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(detail)));
    };
    const section = (g) => {
      const s = g.space;
      const on = s.id === this.peekSpace;
      return v_flex()
        .id(`pk-sp-${s.id}`)
        .flex_none()
        .rounded(9)
        .pt(2)
        .pb(4)
        .when(on, (el) => el.bg(t.raised))
        .child(h_flex().px(8).pt(7).pb(3).gap(7).items_center().text_size(10.5).font_semibold()
          .child(div().when(g.rank === RANK.idle && !s.active, (el) => el.opacity(0.6)).child(this.avatar(t, s, 16, 4, ps, cx)))
          .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(s.name.toUpperCase()))
          .child(div().flex_none().text_color(s.machine ? t.ansi6 : t.dim).child(s.machine ?? String(g.members.length))))
        .children(g.members.map(row));
    };
    // The left padding bridges the gap to the rail (and overlaps it a little), so crossing it keeps the panel.
    return div()
      .id("peek")
      .pl(14)
      .on_hover((on, cx) => this.peekHover("onPanel", on, cx))
      .on_window_mouse_move((e, cx) => this.peekTrack("panelBox", e, cx))
      .child(v_flex()
        .id("peek-list")
        .w(306)
        .max_h(Math.max(160, this.railHeight ?? 480))
        .pt(4)
        .px(6)
        .pb(6)
        .gap(2)
        .bg(t.popover)
        .border(1)
        .border_color(t.border)
        .rounded(12)
        .shadow_lg()
        .overflow_y_scrollbar()
        .children(groups.map(section)));
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Looking at a done agent makes it idle; it stays with Done until you leave
  // it rather than drop away under you. Any other change moves it at once.
  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    // Arriving, or any change but done turning idle, sets what it was.
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  rank(a) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    return sawDone ? RANK.done : RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(sortIcon(s)).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .my(2)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .relative()
      .when(on, (el) => el.bg(selFill(t)).child(selBar(t, 5)))
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.peek(k.address))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return pulse(div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!"));
    if (a.status === "blocked") return pulse(div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you"));
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    const dot = div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
    return a.status === "done" ? pulse(dot) : dot;
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    this.hold(list);
    const byPriority = sort.id === "priority";
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const manual = sort.id === "manual";
    if (manual) {
      // The saved order, new agents last; agents that need the person float above it.
      const saved = new Map((shared("agents.order") ?? []).map((addr, i) => [addr, i]));
      list = [...list].sort((x, y) => (saved.get(x.address) ?? Infinity) - (saved.get(y.address) ?? Infinity));
      this.manualBase = list.map((a) => a.address);
      list = [...list.filter((a) => rankOf(a) === RANK.blocked), ...list.filter((a) => rankOf(a) !== RANK.blocked)];
    }
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];

    // The rail: one tile per space, pinned agents' spaces first, then the most urgent; ties keep the
    // list's order. Within a space, the most urgent agent leads (a click on the tile goes to it).
    const spaceList = spaces();
    const ps = panes();
    let railGroups = [];
    if (collapsed) {
      const byId = new Map(spaceList.map((s) => [s.id, s]));
      const members = new Map();
      for (const a of list) members.set(a.space, [...(members.get(a.space) ?? []), a]);
      railGroups = [...members]
        .filter(([id]) => byId.has(id))
        .map(([id, m]) => {
          const sorted = [...m].sort((x, y) => rankOf(y) - rankOf(x));
          return { space: byId.get(id), members: sorted, rank: rankOf(sorted[0]) || RANK.idle, pinned: m.some((a) => a.pinned) };
        })
        .sort((x, y) => y.pinned - x.pinned || (manual
          ? (y.rank === RANK.blocked) - (x.rank === RANK.blocked) || spaceList.indexOf(x.space) - spaceList.indexOf(y.space)
          : y.rank - x.rank));
    } else this.peekSpace = null;
    setAgentOrder((collapsed ? railGroups.flatMap((g) => g.members) : list).map((a) => a.address));

    const withKids = (a) => {
      const subs = this.tree(all, a.address);
      const r = row(a, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(ps);
    const tabLabels = new Map(spaceList.flatMap(s => s.tabs).map(tab => [tab.id, title(tab, leads.get(tab.id))]));
    const labels = new Map(list.map(a => [a.address, tabLabels.get(a.tab) ?? (a.title || a.program?.name || "")]));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || manual || isPinned;
      const name = full ? a.space_name || label(a) : nameOf(a);
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .my(2) // 4px between rows, as in the spaces list
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .relative()
        .when(a.focused, (el) => el.bg(selFill(t)).child(selBar(t, 4)))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .when(manual && !isPinned && rankOf(a) !== RANK.blocked, (el) => this.agentDrag(el, a, t))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).when(a.focused, (el) => el.font_semibold()).child(name))
          .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(a.focused ? t.muted : t.dim).child(`\u00b7 ${more}`))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const section = byPriority || (manual && r === RANK.blocked);
      const id = section ? `sec-${r}` : manual ? "manual" : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: section ? SECTION[r] : manual ? "Others" : a.space_name || "", status: section ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().min_w(0).truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || manual || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const nameOf = (a) => detail.get(a.address) ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
    const rows = collapsed
      ? railGroups.map((g) => this.tile(t, g, ps, cx, manual))
      : groups.flatMap((g, i) => [
        // A lone manual list sits right under the "Agents" title, so it needs no header of its own.
        ...(g.id === "manual" && i === 0 ? [] : [header(g)]),
        ...(this.folded.has(g.id) && !(g.id === "manual" && i === 0) ? [] : g.members.flatMap(withKids)),
      ]);

    const peeking = collapsed && Boolean(this.peekSpace) && railGroups.length > 0;
    return v_flex()
      .id("agents")
      .size_full()
      .min_h(0)
      .rounded(13) // its own card now, so no top divider
      .overflow_hidden()
      .bg(islandFill(t.chrome))
      .text_size(13)
      .when(collapsed, (el) => el
        .pt(6)
        .on_hover((on, cx) => this.peekHover("onRail", on, cx))
        .when(peeking, (el) => el.on_window_mouse_move((e, cx) => this.peekTrack("railBox", e, cx)))
        .on_size_change((size) => { this.railHeight = size.height / (Number(settings().zoom) || 1); })
        // The hover panel, pinned by its top left to the island's top right.
        .child(Popup.new("peek", div().size(0)).anchor("top_left").absolute().top(0).right(4)
          .when(peeking, (el) => el.content(this.panel(t, railGroups, { all, shown, now, ps, nameOf }, cx)))))
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "islands-agents", kind: "popup", width: 200, height: 172, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(sortIcon(sort)).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).when(collapsed, (el) => el.items_center()).overflow_y_scrollbar().mode("always").when(collapsed, (el) => el.pt(4).pb(10).gap(10))
        .when(Boolean(this.dragAgent || this.dragSpace), (el) => el.on_window_mouse_up("left", (_e, cx) => this.drop(cx)))
        .children(rows));
  }
}
