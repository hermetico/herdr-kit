// AWS login: two lights in the status bar, one for the AWS SSO session and one for the CodeArtifact
// token. A click on SSO logs in with a device code in a small terminal window that closes once the
// login succeeds. A click on CA runs the person's own command that fetches a CodeArtifact token,
// headless, once SSO is active. Right-click either one for the settings popup.
//
// It never reads a token. From the SSO cache it takes only expiresAt, cut out by sed so the rest of
// the file never reaches the mod, and from the CodeArtifact token file only its modified time.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, closeOverlay, exec, hc, home, nextCommand, notify, openOverlay, props, readTextFile, setShared, shared, terminals, theme, window, run } from "herdr";
import {
  caState, expandHome, fmtLeft, lastLine, loginArgs, parseExpiry, parseMtime, pickLogin, runAddress,
  settingsOf, sha1Hex, sinceAfter, ssoLogins, ssoState, LOGIN_SCRIPT,
} from "./logic.mjs";
const ICON = "mods/aws-login/icons";

const SETTINGS = "aws-login.settings"; // what the settings popup saves; lives in Herdr's shared state
const SINCE = "aws-login.since"; // { key, at }: when the shown login began, as far as the mod saw
const TERMINAL = "aws-login.terminal"; // the login terminal while it runs
const POLL_MS = 60 * 1000, PROBE_MS = 5 * 60 * 1000, WATCH_MS = 2000;
const POPUP = { w: 340, h: 470 };
const WINDOW = { w: 680, h: 300 };

// Only expiresAt's value is printed; every other line and field stays in sed.
const EXPIRES_AT = 's/.*"expiresAt"[[:space:]]*:[[:space:]]*"([^"]+)".*/\\1/p';
// GNU stat first: BSD stat rejects -c and prints nothing, while GNU stat would take -f.
const STAT = 'stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"';
// The person's command runs in their login shell, so functions and aliases from its config work.
// That shell comes from the account database: $SHELL is often another shell than the login one.
const IN_SHELL = [
  'me=$(id -un)',
  'sh=$(dscl . -read "/Users/$me" UserShell 2>/dev/null | sed "s/^UserShell: //")',
  '[ -n "$sh" ] || sh=$(getent passwd "$me" 2>/dev/null | cut -d: -f7)',
  'exec "${sh:-${SHELL:-/bin/sh}}" -c "$1"',
].join("\n");

const settings = () => settingsOf(shared(SETTINGS));
const awsConfig = () => readTextFile(`${home()}/.aws/config`).catch(() => null);

export default class AwsLogin extends View {
  init(_props, cx) {
    // Read through props(), as the other kit mods do: a popup's role did not arrive in init's argument.
    const p = props();
    this.role = p?.role ?? (p?.overlay ? "settings" : "bar");
    if (this.role === "settings") return this.initSettings(cx);
    if (this.role !== "bar") return;
    this.login = null; // the SSO login the settings pick
    this.expiry = null; // its access token's expiresAt, ms
    this.expiryOf = null; // which login that expiry belongs to
    this.probe = null; // the last STS check since the access token ran out
    this.probeAt = 0;
    this.mtime = null; // the CodeArtifact token file's modified time, ms
    this.fetching = false;
    this.readWith = null;
    this.paused = false;
    if (checking()) return;
    this.refresh(cx);
    // Once a minute, and not at all while the window is hidden; render starts it again.
    cx.timer.every(POLL_MS, (cx) => {
      if (window()?.visible === false) { this.paused = true; return; }
      this.refresh(cx);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "sso") this.startLogin(cx);
        else if (c === "codeartifact") this.fetchToken(cx);
      }
    });
    if (this.liveTerminal()) this.watch(cx);
  }

  // ---- reading the state ----

  refresh(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      try { await this.read(); } finally { this.reading = false; }
      cx.notify();
    });
  }

  async read() {
    const s = settings(), now = () => Date.now();
    this.readWith = JSON.stringify(s);
    this.login = pickLogin(ssoLogins(await awsConfig()), s.session);
    const login = this.login;
    if (login) {
      // Seen signed out, or with no token at all, on an earlier read of this same login.
      const wasOff = this.expiryOf === login.name && ["off", "unknown"].includes(this.ssoNow().state);
      const next = await this.readExpiry(login);
      const rec = shared(SINCE);
      const since = rec?.key === login.name ? rec.at : null;
      const prevExpiry = this.expiryOf === login.name ? this.expiry : null;
      const after = sinceAfter({ prevExpiry, nextExpiry: next, since, wasOff, now: now() });
      if (after !== since) setShared(SINCE, { key: login.name, at: after });
      this.expiry = next;
      this.expiryOf = login.name;
      if (next != null && next > now()) this.probe = null;
      else if (login.probe && now() - this.probeAt >= PROBE_MS) {
        // The access token ran out. The AWS CLI renews it while the session lasts, so ask STS,
        // which renews it as a side effect, and throw its answer away.
        this.probeAt = now();
        const r = await exec("aws", ["sts", "get-caller-identity", "--profile", login.probe, "--output", "text"], { timeout: 20000 }).catch(() => null);
        this.probe = r ? r.code === 0 : null;
        if (this.probe) this.expiry = await this.readExpiry(login);
      }
    }
    const m = await exec("/bin/sh", ["-c", STAT, "sh", expandHome(s.file, home())]).catch(() => null);
    this.mtime = m?.code === 0 ? parseMtime(m.stdout) : null;
  }

  async readExpiry(login) {
    const file = `${home()}/.aws/sso/cache/${sha1Hex(login.cacheKey)}.json`;
    const r = await exec("sed", ["-n", "-E", EXPIRES_AT, file]).catch(() => null);
    return r?.code === 0 ? parseExpiry(r.stdout) : null;
  }

  ssoNow() {
    const s = settings(), rec = shared(SINCE);
    const since = this.login && rec?.key === this.login.name ? rec.at : null;
    const expiry = this.login && this.expiryOf === this.login.name ? this.expiry : null;
    return ssoState({ expiry, probe: this.probe, since, sessionHours: s.sessionHours, now: Date.now() });
  }

  caNow() {
    return caState({ mtime: this.mtime, hours: settings().hours, now: Date.now() });
  }

  // ---- logging in ----

  liveTerminal() {
    const addr = shared(TERMINAL);
    if (typeof addr !== "string" || !addr) return null;
    return terminals().some((t) => t.address === addr && t.finished_ms == null && t.exit_code == null) ? addr : null;
  }

  startLogin(cx) {
    const open = this.liveTerminal();
    if (open) return openWindow(open);
    if (!this.login) {
      notify({ title: "AWS login", body: "Pick the SSO session to log in to.", level: "info" });
      return openSettings();
    }
    const login = this.login;
    cx.spawn(async (cx) => {
      const which = await exec("/bin/sh", ["-c", "command -v aws"]).catch(() => null);
      const aws = which?.code === 0 && which.stdout.trim() ? which.stdout.trim() : "aws";
      const r = await hc(["run", "--bg", "--json", "--no-parent", "--rm", "--cwd", home(), "--",
        "/bin/sh", "-c", LOGIN_SCRIPT, "sh", aws, ...loginArgs(login)]).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
      const addr = r.code === 0 ? runAddress(r.stdout) : null;
      if (!addr) {
        notify({ title: "AWS login", body: `The login terminal did not start. ${lastLine(r.stderr || r.stdout)}`.trim(), level: "error" });
        return;
      }
      setShared(TERMINAL, addr);
      openWindow(addr);
      this.watch(cx);
      cx.notify();
    });
  }

  // While the login terminal runs, look every 2 s; when it ends, see whether the login took.
  // A terminal not listed yet in its first seconds is still starting, not gone.
  watch(cx, started = Date.now()) {
    cx.timer.after(WATCH_MS, (cx) => {
      if (this.liveTerminal()) return this.watch(cx, 0);
      if (started && Date.now() - started < 10000) return this.watch(cx, started);
      setShared(TERMINAL, null);
      this.loginEnded(cx);
    });
  }

  loginEnded(cx) {
    cx.spawn(async (cx) => {
      this.probe = null;
      this.probeAt = 0;
      await this.read().catch(() => {});
      const ok = this.login && this.expiry != null && this.expiry > Date.now();
      if (ok) {
        setShared(SINCE, { key: this.login.name, at: Date.now() });
        const s = settings();
        if (s.after && s.autoAfter) this.fetchToken(cx);
        else notify({
          title: "AWS SSO", body: s.after ? "Signed in. Click to refresh the CodeArtifact token." : "Signed in.", level: "success",
          ...(s.after ? { action: { name: "aws-login.codeartifact" } } : {}),
        });
      } else {
        notify({ title: "AWS SSO", body: "The login did not finish.", level: "warning", action: { name: "aws-login.sso" } });
      }
      cx.notify();
    });
  }

  // ---- the CodeArtifact token ----

  fetchToken(cx) {
    const s = settings();
    if (!s.after) {
      notify({ title: "CodeArtifact", body: "Set the command that fetches the token.", level: "info" });
      return openSettings();
    }
    if (this.fetching) return;
    const sso = this.ssoNow().state;
    if (sso !== "on" && sso !== "soon") {
      notify({ title: "CodeArtifact", body: "Log in to AWS SSO first. Click to log in.", level: "warning", action: { name: "aws-login.sso" } });
      return;
    }
    this.fetching = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("/bin/sh", ["-c", IN_SHELL, "sh", s.after], { cwd: home(), timeout: 120000 })
        .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
      this.fetching = false;
      await this.read().catch(() => {});
      // Only the last line of a failure is shown, with anything token-like masked; output of a success never is.
      if (r.code === 0) notify({ title: "CodeArtifact", body: "Token refreshed.", level: "success" });
      else notify({ title: "CodeArtifact", body: lastLine(r.stderr) || lastLine(r.stdout) || `The command ended with code ${r.code}.`, level: "error" });
      cx.notify();
    });
  }

  // ---- drawing ----

  render(cx) {
    const t = theme();
    if (this.role === "settings") return this.settingsView(t);
    if (this.role === "titlebar") return titleBar(t);
    // Back from hidden, or settings changed: read again.
    if (!checking() && !this.reading && ((this.paused && window()?.visible !== false) || this.readWith !== JSON.stringify(settings()))) {
      this.paused = false;
      this.refresh(cx);
    }
    return this.bar(t);
  }

  bar(t) {
    const s = settings(), sso = this.ssoNow(), ca = this.caNow(), name = this.login?.name;
    const logging = Boolean(this.liveTerminal());
    const ssoTip = logging ? "Logging in to AWS SSO. Click to show the login window."
      : !this.login ? "AWS SSO: no session picked. Click to pick one."
      : sso.state === "on" || sso.state === "soon"
        ? `AWS SSO ${name}: signed in${sso.left ? `, about ${fmtLeft(sso.left)} left` : ""}. Click to log in again.`
        : `AWS SSO ${name}: signed out. Click to log in with a device code.`;
    const ssoOn = sso.state === "on" || sso.state === "soon";
    const caTip = !s.after ? "CodeArtifact: no command set. Click to set one."
      : this.fetching ? "Fetching a CodeArtifact token."
      : `${ca.state === "on" || ca.state === "soon" ? `CodeArtifact token: about ${fmtLeft(ca.left)} left` : ca.state === "off" ? "CodeArtifact token: expired" : "CodeArtifact token: none yet"}.${ssoOn ? " Click to fetch a new one." : " Log in to AWS SSO first."}`;
    // Drawn like the other status-bar blocks: chrome, a top border, and a divider on its left.
    return h_flex().size_full().items_center().justify_center().gap(2).px(4).text_size(11.8)
      .bg(t.chrome).border_t(1).border_l(1).border_color(t.border)
      .child(chip(t, "aws-login-sso", "aws", logging ? "busy" : this.login ? sso.state : "unknown", fmtLeft(sso.left), `${ssoTip} Right-click for settings.`,
        (cx) => this.startLogin(cx)))
      .child(chip(t, "aws-login-ca", "pip", this.fetching ? "busy" : s.after ? ca.state : "unknown", fmtLeft(ca.left), `${caTip} Right-click for settings.`,
        (cx) => this.fetchToken(cx)));
  }

  // ---- the settings popup ----

  initSettings(cx) {
    const s = settings();
    this.form = { session: s.session, autoAfter: s.autoAfter };
    this.boxes = {
      sessionHours: InputState.new({ value: String(s.sessionHours) }),
      after: InputState.new({ value: s.after, placeholder: "a command or a shell function" }),
      file: InputState.new({ value: s.file }),
      hours: InputState.new({ value: String(s.hours) }),
    };
    this.logins = [];
    if (checking()) return;
    cx.spawn(async (cx) => { this.logins = ssoLogins(await awsConfig()); cx.notify(); });
  }

  save() {
    const b = this.boxes;
    setShared(SETTINGS, settingsOf({
      session: this.form.session, autoAfter: this.form.autoAfter, after: b.after.value(), file: b.file.value(),
      sessionHours: b.sessionHours.value(), hours: b.hours.value(),
    }));
    closeOverlay(props().overlay);
  }

  settingsView(t) {
    const f = this.form, chosen = pickLogin(this.logins, f.session);
    const label = (text) => div().text_size(10.5).font_semibold().text_color(t.dim).child(text.toUpperCase());
    const note = (text) => div().text_size(11).text_color(t.dim).child(text);
    const field = (box) => Input.new(box).w_full().h(26).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground);
    const small = (text, box) => h_flex().gap(8).items_center().child(div().flex_1().text_color(t.muted).child(text)).child(div().w(64).flex_none().child(field(box)));
    const loginRow = (l) => {
      const on = chosen?.name === l.name;
      return h_flex().id(`aws-login-pick-${l.name}`).h(26).px(8).gap(8).items_center().rounded(5).cursor_pointer()
        .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { f.session = l.name; cx.notify(); })
        .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(l.name))
        .child(div().text_size(10.5).text_color(t.dim).child(l.kind === "profile" ? "profile" : "session"))
        .child(div().w(12).flex_none().when(on, (e) => e.child(svg(`${ICON}/check.svg`).size(12).text_color(t.accent))));
    };
    const button = (id, text, solid, onClick) => div().id(id).h(26).px(12).flex().items_center().rounded(6).cursor_pointer()
      .bg(solid ? t.solid : t.raised).text_color(solid ? t.solid_foreground : t.foreground)
      .hover((s) => s.bg(solid ? t.accent : t.hover)).on_click(onClick).child(text);
    return v_flex().w(POPUP.w).h(POPUP.h).p(14).gap(8).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(div().text_size(13).font_semibold().child("AWS login"))
      .child(label("SSO session"))
      .child(v_flex().id("aws-login-sessions").h(84).flex_none().gap(1).overflow_y_scrollbar()
        .when(this.logins.length === 0, (e) => e.child(note("No SSO session in ~/.aws/config yet. Set one up with aws configure sso.")))
        .children(this.logins.map(loginRow)))
      .child(small("A login lasts, in hours", this.boxes.sessionHours))
      .child(label("CodeArtifact"))
      .child(field(this.boxes.after))
      .child(note("Runs in your shell once SSO is active. It should write the token file below."))
      .child(field(this.boxes.file))
      .child(small("A token lasts, in hours", this.boxes.hours))
      .child(h_flex().id("aws-login-auto").gap(8).items_center().cursor_pointer()
        .on_click((_e, cx) => { f.autoAfter = !f.autoAfter; cx.notify(); })
        .child(div().size(14).flex_none().rounded(3).border_1().border_color(t.input).flex().items_center().justify_center()
          .when(f.autoAfter, (e) => e.bg(t.accent).child(svg(`${ICON}/check.svg`).size(10).text_color(t.accent_foreground))))
        .child(div().text_color(t.muted).child("Fetch a token after each login")))
      .child(div().flex_1())
      .child(h_flex().gap(8).justify_end()
        .child(button("aws-login-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("aws-login-save", "Save", true, () => this.save())));
  }
}

// A status light with its icon and the time left: a dot in the state's color, then the icon.
function chip(t, id, icon, state, left, tip, onClick) {
  const color = { on: t.done, soon: t.working, off: t.blocked, busy: t.working }[state] ?? t.dim;
  const dot = div().size(6).flex_none().rounded(3).bg(color).when(state === "busy", (e) => e.loop("opacity", { from: 0.3, to: 1, period: 900 }));
  return h_flex().id(id).h(22).px(6).gap(5).flex_none().items_center().rounded(5).cursor_pointer()
    .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip)
    .on_click((_e, cx) => onClick(cx))
    .on_mouse_down("right", () => openSettings())
    .child(dot)
    .child(svg(`${ICON}/${icon}.svg`).size(14).flex_none())
    .when(Boolean(left), (e) => e.child(div().flex_none().text_color(t.dim).child(left)));
}

function openSettings() {
  openOverlay({ mod: "aws-login", kind: "popup", at: "pointer", width: POPUP.w, height: POPUP.h, props: { role: "settings" } });
}

// The login terminal in a small window with a title bar to drag it by. The window closes by itself
// when the terminal ends.
function openWindow(addr) {
  openOverlay({
    kind: "window", key: "aws-login", width: WINDOW.w, height: WINDOW.h,
    layout: {
      type: "column",
      children: [
        { type: "block", size: { px: 30 }, content: { mod: "aws-login", props: { role: "titlebar", terminal: addr } } },
        { type: "block", content: { terminal: addr } },
      ],
    },
  });
}

function titleBar(t) {
  const p = props();
  return h_flex().size_full().px(10).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border).text_size(12)
    .child(div().flex_none().font_semibold().text_color(t.foreground).child("AWS SSO login"))
    .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child("Open the link, enter the code. This closes once you are signed in."))
    .child(div().id("aws-login-close").flex_none().px(6).rounded(4).cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Stop the login")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => { if (p?.terminal) run("terminal.kill", { terminal: p.terminal }); if (p?.overlay) closeOverlay(p.overlay); })
      .child("✕"));
}
