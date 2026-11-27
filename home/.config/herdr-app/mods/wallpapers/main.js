// Rotates the shown layout's background through the pictures in ~/.config/herdr-app/backgrounds.
// The card shows the interval and opens a popup to change it; Herdr itself loads and draws the
// image, so this mod holds no pixels. Layout backgrounds don't animate: GIF and WebP show their
// first frame, so only still formats are picked.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, layout, nextCommand, openOverlay, props, run, setShared, shared, theme, window } from "herdr";
import * as fs from "fs/promises";

const FOLDER = "backgrounds";
const PICTURE = /\.(png|jpe?g)$/i;
const DEFAULTS = { minutes: 15, shuffle: false };
const MAX_MINUTES = 24 * 60;

const state = () => {
  const saved = shared("wallpapers");
  return { minutes: saved?.minutes ?? DEFAULTS.minutes, shuffle: saved?.shuffle ?? DEFAULTS.shuffle };
};
// Whole minutes from 1 to a day, or 0 for off, whatever a hand edit put in shared.json.
const intervalMinutes = (minutes) => (minutes > 0 ? Math.min(MAX_MINUTES, Math.max(1, Math.round(minutes))) : 0);
const step = (minutes, dir) => Math.max(0, dir > 0 ? (minutes < 10 ? minutes + 1 : minutes + 5) : (minutes <= 10 ? minutes - 1 : minutes - 5));
const label = (minutes) => (minutes > 0 ? `${minutes}m` : "off");

// The shown picture's file name, when the root background is one from the folder.
const shownName = (root) => {
  const image = root?.background?.image;
  return typeof image === "string" && image.startsWith(`${FOLDER}/`) ? image.slice(FOLDER.length + 1) : null;
};

async function pictures() {
  const names = await fs.readdir(`${appHome()}/${FOLDER}`);
  return names.filter((name) => !name.startsWith(".") && PICTURE.test(name)).sort();
}

// layout() hands back a private copy of the live tree, so it is edited and sent back as is,
// keeping whatever other mods changed since this one last looked.
async function rotate() {
  const names = await pictures();
  const root = layout();
  if (!names.length || !root) return;
  const at = names.indexOf(shownName(root));
  let pick = at + 1;
  if (state().shuffle && names.length > 1) {
    // One draw among the others: indexes from the shown one up shift by one.
    pick = Math.floor(Math.random() * (at < 0 ? names.length : names.length - 1));
    if (at >= 0 && pick >= at) pick++;
  }
  const next = names[pick % names.length];
  if (next === names[at]) return;
  root.background = { image: `${FOLDER}/${next}`, fit: root.background?.fit ?? "cover" };
  run("layout.set", { layout: root });
}

const fill = (color) => {
  const opacity = shared("islands.opacity");
  return typeof opacity === "number" && opacity < 1 && /^#[0-9a-f]{6}$/i.test(color)
    ? color + Math.round(opacity * 255).toString(16).padStart(2, "0")
    : color;
};

export default class Wallpapers extends View {
  // The card copy runs the timer and does every rotation; the popup copy only edits settings
  // and sends "next" to the card, so closing the popup never cancels a rotation half-way.
  init(p, cx) {
    this.isMenu = Boolean(p?.menu);
    this.runsTimer = !this.isMenu && !checking();
    if (!this.runsTimer) return;
    this.arm(cx);
    cx.spawn(async (cx) => {
      for (;;) if ((await nextCommand()) === "next") {
        this.arm(cx);
        await rotate().catch(() => {});
      }
    });
  }

  // One timer at a time. When it fires it starts the next one itself; a new interval (seen in
  // render) or a manual "next" cancels it and starts over. A hidden window skips that change.
  arm(cx) {
    this.timer?.cancel();
    this.armedMinutes = intervalMinutes(state().minutes);
    this.timer = this.armedMinutes > 0
      ? cx.timer.after(this.armedMinutes * 60000, (cx) => {
          if (window()?.visible) rotate().catch(() => {});
          this.arm(cx);
        })
      : null;
  }

  render(cx) {
    const s = state();
    if (this.isMenu) return this.menu(theme(), s);
    if (this.runsTimer && this.armedMinutes !== intervalMinutes(s.minutes)) this.arm(cx);
    return this.card(theme(), s);
  }

  card(t, s) {
    return h_flex().id("wallpapers-card").size_full().px(12).gap(7).justify_center().items_center()
      .rounded(13).overflow_hidden().bg(fill(t.chrome)).text_size(11.8).text_color(t.muted)
      .cursor_pointer().hover((st) => st.bg(t.hover))
      .tooltip("Wallpaper - click for options")
      .on_click(() => openOverlay({ mod: "wallpapers", kind: "popup", at: "pointer", width: 248, height: 182, props: { menu: true } }))
      .child(svg("mods/wallpapers/image.svg").size(13).text_color(t.accent))
      .child(label(intervalMinutes(s.minutes)));
  }

  menu(t, s) {
    const minutes = intervalMinutes(s.minutes);
    const save = (patch) => setShared("wallpapers", { ...s, ...patch });
    const setMinutes = (value) => { if (value !== s.minutes) save({ minutes: value }); };
    const button = (id, text, action) => div().id(id).px(8).py(3).rounded(6).bg(t.raised).text_color(t.foreground)
      .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(action).child(text);
    const toggle = (id, text, on, action) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6)
      .cursor_pointer().hover((st) => st.bg(t.hover)).on_click(action)
      .child(div().size(14).rounded(4).border_1().border_color(on ? t.accent : t.border).bg(on ? t.accent : t.surface))
      .child(div().text_color(t.foreground).child(text));
    return v_flex().size_full().p(10).gap(6).text_size(12.5)
      .child(div().text_size(11).text_color(t.dim).child("Wallpaper"))
      .child(div().truncate().text_color(t.foreground).child(shownName(layout()) ?? "None"))
      .child(h_flex().h(30).gap(6).items_center()
        .child(div().flex_1().text_color(t.muted).child("Change every"))
        .child(button("wp-less", "−", () => setMinutes(step(minutes, -1))))
        .child(div().w(40).text_center().text_color(t.foreground).child(label(minutes)))
        .child(button("wp-more", "+", () => setMinutes(step(minutes, 1)))))
      .child(toggle("wp-shuffle", "Shuffle", s.shuffle, () => save({ shuffle: !s.shuffle })))
      .child(h_flex().pt(4).gap(6)
        .child(button("wp-next", "Next wallpaper", () => run("wallpapers.next")))
        .child(div().flex_1())
        .child(button("wp-close", "Done", () => closeOverlay(props().overlay))));
  }
}
