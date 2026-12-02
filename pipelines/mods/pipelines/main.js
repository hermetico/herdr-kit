// Pipelines: Bitbucket Pipelines of the focused repo, through a CLI that speaks JSON, from the status bar.
// In a status-bar block it shows a chip marked with the latest run on the current branch.
// Opened with { role: "list" } it is the popup: deploy to DEV, any pipeline the CLI can run, the latest runs.
// The form and the plan view are the confirmation: only a click on their Run or "Start N runs" starts
// anything, with --yes --no-wait --json, and the popup shows what started. A run's log and a stop open
// a tab of their own, where the CLI asks before it stops a run. Nothing starts or stops on its own.
// The tab bookkeeping, `where()` and the questions view are adapted from tasks/mods/tasks/main.js.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, closeOverlay, exec, focused, nextCommand, openOverlay, panes, props, run, setShared, shared, spaces, theme, window } from "herdr";
import {
  answersFor, ago, argv, baseName, chipTip, commandOf, confirmation, deployLine, describeRun, fieldsOf, formHeight, gitStateArgs, latestOn,
  lineArgs, listArgs, listHeight, listIsCurrent, locateArgs, logLine, missing, notesHeight, parseGitState, parseList, parseLocate,
  parsePlan, parseStart, parseStatus, pipelineLine, pipelineRows, planHeight, planLine, repoKey, runButton, runState, sections, shouldPoll, SIZE,
  startButton, stateOf, statusArgs, stopLine, tabKey,
} from "./logic.mjs";

const ICON = "mods/pipelines/icons";
const RUNNING = "pipelines.running"; // tab key -> { tab, space, name }
const PENDING = "pipelines.pending"; // [{ key, name, before: [tab ids], at }]
const STATUS = "pipelines.status"; // machine|repo -> { branch, runs, at, error }
const LIST = "pipelines.list"; // machine|repo -> { pipelines, runner, models, head, at, error }: kept per HEAD commit
const MODELS = "pipelines.models"; // machine|repo -> [SERVICE_MODEL values picked]; none picked: all
const ANSWERS = "pipelines.answers"; // machine|repo|pipeline -> { variable: the value given last }
const POLL_MS = 30000;
const RUNS = 8;
const ROW_H = SIZE.row;
const HEAD_H = SIZE.head;
const FOOT_H = SIZE.foot;
const WIDTH = 340;
// A popup is sized by its content: the root needs its content's exact height, capped at 560px.

const allTabs = () => spaces().flatMap((s) => s.tabs.map((t) => ({ ...t, space: s.id })));

// The folder to look from: the focused pane's live folder, else the shown space's, on its machine.
function where() {
  const space = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  return { dir: pane?.cwd || f?.cwd || space?.folder || null, machine: space?.machine ?? null };
}

const firstLine = (e) => String(e?.message ?? e).split("\n").find((l) => l.trim()) ?? "failed";

export default class Pipelines extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "bar";
    this.overlay = props()?.overlay ?? null;
    // The block's `command` prop names the CLI; the bar hands it to the popup.
    this.cmd = commandOf(props()?.command);
    this.section = props()?.section ?? null;
    // `ask: NAME` opens that pipeline's form once the list is there, as a click on it would, and
    // `plan: true` the DEV deploy's plan. A popup opens at a fixed height, so each view gets a popup
    // of its own size: `height` is the one this popup was opened with, and its root keeps it.
    this.askFor = typeof props()?.ask === "string" ? props().ask : null;
    this.wantPlan = props()?.plan === true;
    this.opened = typeof props()?.height === "number" ? props().height : null;
    this.given = { git: props()?.git ?? null, picked: Array.isArray(props()?.picked) ? props().picked : null };
    Object.assign(this, { at: null, repo: null, branch: null, head: null, busy: false, fetching: false, asking: null, planning: null, unfolded: false });
    if (checking()) return; // `herdr-app check` renders the empty chip without running the CLI
    this.locate(cx);
    // Looks rest while the window is hidden, covered or minimized.
    cx.timer.every(2500, (cx) => { if (window()?.visible !== false) this.locate(cx); });
    cx.timer.every(POLL_MS, (cx) => this.poll(cx));
    // Only the bar settles new tabs and hears the palette: a popup's timers stop when it closes.
    if (this.role !== "bar") return;
    cx.timer.every(500, (cx) => this.settle(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (!this.repo) continue;
        if (c === "open") this.openPopup();
        else if (c === "deploy") this.openPopup(null, { plan: true, picked: this.picked() }, planHeight(Math.max(1, this.picked().length || this.models().length), 1));
        else if (c === "run") this.openPopup("pipelines");
        else if (c === "log") this.latestLog();
        cx.notify();
      }
    });
  }

  key() { return repoKey(this.at?.machine, this.repo); }
  status() { return (shared(STATUS) ?? {})[this.key()] ?? null; }
  listed() { return (shared(LIST) ?? {})[this.key()] ?? null; }

  // Opens a popup for a view at that view's height, and closes this one when it is a popup itself.
  openPopup(section = null, extra = {}, height = this.listHeightNow()) {
    openOverlay({ mod: "pipelines", kind: "popup", width: WIDTH, height, props: { role: "list", command: this.cmd, section, height, ...extra } });
    if (this.overlay) closeOverlay(this.overlay);
  }

  // The list's height from what is known now: the cap until the runs and this commit's list are kept.
  listHeightNow() {
    const s = this.status();
    const l = this.listed();
    const v = sections(l);
    return listHeight({
      repo: Boolean(this.repo),
      known: Boolean(s && l && l.head === this.head),
      deploy: v.deploy,
      models: v.deploy ? l?.models ?? [] : [],
      pipelines: pipelineRows(v, this.unfolded),
      runs: s?.runs?.length ?? 0,
      errors: [s?.error, l?.error].filter(Boolean).length,
    });
  }

  // The shown view's height: in a popup, the one it was opened with, so the footer never falls off its
  // bottom edge; elsewhere, such as in a tab, its content's.
  height() {
    if (this.opened) return this.opened;
    if (this.asking) return formHeight(this.asking.fields, this.noteCount(this.asking));
    if (this.planning) return planHeight(this.planning.plan?.runs?.length ?? 0, this.noteCount(this.planning));
    return this.listHeightNow();
  }

  // ---- finding the repo, and asking the CLI ----

  locate(cx) {
    if (this.busy) return;
    const now = where();
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = now.dir ? await exec("sh", locateArgs(this.cmd, now.dir), { on: now.machine }).catch(() => null) : null;
        if (now.dir && !r) return; // the lookup failed: try again next time
        const found = parseLocate(r?.stdout);
        const moved = found?.repo !== this.repo || now.machine !== this.at?.machine;
        const opened = this.role === "list" && !this.at;
        Object.assign(this, { at: now, repo: found?.repo ?? null, branch: found?.branch ?? null, head: found?.head ?? null });
        // Fresh runs on a repo change and when the popup opens. The pipelines only in the popup:
        // listing them may fetch from the remote, so the chip itself only looks at local files.
        if (this.repo && (moved || opened) && !this.fetching) this.refresh(cx);
        // A cached list counts only for this commit; else the form waits for the fresh one.
        if (listIsCurrent(this.listed(), this.head)) this.maybeAsk(cx);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  cli(args) { return exec("sh", args, { cwd: this.repo, on: this.at?.machine, timeout: 120000 }); }

  // The runs, and in the popup the pipelines: again only when HEAD's commit moved, or on Refresh.
  refresh(cx, force = false) {
    if (!this.repo || this.fetching) return;
    this.fetching = true;
    const key = this.key();
    const head = this.head;
    const keep = (name, value) => setShared(name, { ...(shared(name) ?? {}), [key]: { ...value, at: Date.now() } });
    const listToo = this.role === "list" && (force || !listIsCurrent(this.listed(), head));
    cx.spawn(async (cx) => {
      try {
        await Promise.all([
          this.cli(statusArgs(this.cmd, RUNS))
            .then((r) => keep(STATUS, { ...parseStatus(r.stdout), error: null }))
            .catch((e) => keep(STATUS, { ...(this.status() ?? { runs: [] }), error: `status: ${firstLine(e)}` })),
          listToo && this.cli(listArgs(this.cmd))
            .then((r) => keep(LIST, { ...parseList(r.stdout), head, error: null }))
            .catch((e) => keep(LIST, { pipelines: [], runner: false, models: [], head, error: `list: ${firstLine(e)}` })),
        ]);
      } finally {
        this.fetching = false;
        this.maybeAsk(cx);
        cx.notify();
      }
    });
  }

  // The form `ask` named, once: only for a pipeline the list says can run. It opens the form, nothing more.
  maybeAsk(cx) {
    if (this.wantPlan && this.role === "list" && this.repo) {
      this.wantPlan = false;
      this.plan(cx);
    }
    if (!this.askFor || this.role !== "list") return;
    const p = sections(this.listed()).pipelines.find((x) => x.name === this.askFor);
    if (!p) return;
    this.askFor = null;
    if (p.runnable === true) this.ask(p, cx);
  }

  // Runs again only while the popup is open, one of our tabs or a run still runs, and the window shows.
  poll(cx) {
    const runs = this.status()?.runs ?? [];
    const go = shouldPoll({
      visible: window()?.visible,
      popup: this.role === "list",
      tabsRunning: Object.keys(this.running()).some((k) => k.startsWith(`${this.key()}|`) && this.stateOfKey(k) === "running"),
      runsRunning: runs.some((r) => runState(r) === "running"),
    });
    if (go) this.statusNow(cx);
  }

  // The runs again, now: on a poll, and right after a start.
  statusNow(cx) {
    if (this.repo && !this.fetching) {
      this.fetching = true;
      const key = this.key();
      cx.spawn(async (cx) => {
        try {
          const r = await this.cli(statusArgs(this.cmd, RUNS));
          setShared(STATUS, { ...(shared(STATUS) ?? {}), [key]: { ...parseStatus(r.stdout), error: null, at: Date.now() } });
        } catch (e) {
          setShared(STATUS, { ...(shared(STATUS) ?? {}), [key]: { ...(this.status() ?? { runs: [] }), error: `status: ${firstLine(e)}`, at: Date.now() } });
        } finally {
          this.fetching = false;
          cx.notify();
        }
      });
    }
  }

  // ---- tabs: one per action and repo ----

  running() { return shared(RUNNING) ?? {}; }

  tabOf(key) {
    const r = this.running()[key];
    return r ? allTabs().find((t) => t.id === r.tab) ?? null : null;
  }

  // An action's state from its terminal title, which the script sets: running, done or failed.
  stateOfKey(key) {
    const tab = this.tabOf(key);
    if (!tab) return null;
    const pane = panes().find((p) => p.tab === tab.id && p.terminal);
    return stateOf(pane?.title) ?? "running";
  }

  // Opens the action's tab, or shows it when it is already open.
  open(action, name, line) {
    if (!this.repo) return;
    const key = tabKey(this.at?.machine, this.repo, action);
    if (this.tabOf(key)) return this.show(key);
    const before = allTabs().map((t) => t.id);
    run("tab.new", { name, folder: this.repo, argv: argv(name, line) });
    setShared(PENDING, [...(shared(PENDING) ?? []).filter((x) => x.key !== key), { key, name, before, at: Date.now() }]);
  }

  show(key) {
    const r = this.running()[key];
    if (!r) return;
    run("space.select", { id: r.space });
    run("tab.select", { id: r.tab });
  }

  // tab.new doesn't say which tab it made: the new one is the tab with that name that wasn't there before.
  settle(cx) {
    const pending = shared(PENDING) ?? [];
    const tabs = allTabs();
    const live = new Set(tabs.map((t) => t.id));
    const now = Object.fromEntries(Object.entries(this.running()).filter(([, r]) => live.has(r.tab)));
    let changed = Object.keys(now).length !== Object.keys(this.running()).length;
    const left = [];
    for (const p of pending) {
      const tab = tabs.find((t) => !p.before.includes(t.id) && t.name === p.name);
      if (tab) { now[p.key] = { tab: tab.id, space: tab.space, name: p.name }; changed = true; }
      else if (Date.now() - p.at < 20000) left.push(p);
    }
    if (left.length !== pending.length) setShared(PENDING, left);
    if (changed) { setShared(RUNNING, now); cx.notify(); }
  }

  // ---- actions ----

  repoName() { return baseName(this.repo); }
  models() { return sections(this.listed()).deploy ? this.listed()?.models ?? [] : []; }
  picked() { return ((shared(MODELS) ?? {})[this.key()] ?? []).filter((m) => this.models().includes(m)); }
  toggle(model) {
    const now = this.picked();
    setShared(MODELS, { ...(shared(MODELS) ?? {}), [this.key()]: now.includes(model) ? now.filter((m) => m !== model) : [...now, model] });
  }

  log(r) {
    const n = r.build_number;
    this.open(`log ${n}`, `log #${n}`, logLine(this.cmd, n, runState(r) === "running"));
  }

  stopRun(r) { this.open(`stop ${r.build_number}`, `stop #${r.build_number}`, stopLine(this.cmd, r.build_number)); }

  latestLog() {
    const r = this.status()?.runs?.[0];
    if (r) this.log(r);
  }

  // ---- starting: the form and the plan view are the confirmation ----

  // What a start would build, read locally into the view: the branch and commit, and warnings.
  readGitState(view, cx) {
    const repo = this.repo, on = this.at?.machine;
    cx.spawn(async (cx) => {
      const r = await exec("sh", gitStateArgs(repo), { on }).catch(() => null);
      view.git = r ? confirmation(parseGitState(r.stdout)) : { text: "Couldn't read the branch here.", warnings: [] };
      cx.notify();
    });
  }

  // The lines above a start button: the commit line, its warnings and an error.
  noteCount(view) { return 1 + (view.git?.warnings?.length ?? 0) + (view.error ? 1 : 0); }

  // A click on Run or "Start N runs": the CLI with --yes --no-wait --json, once at a time. Success goes
  // back to the list with fresh runs; a failure stays, with the CLI's message.
  start(view, line, cx) {
    if (view.busy) return;
    Object.assign(view, { busy: true, error: null });
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", lineArgs(line), { cwd: this.repo, on: this.at?.machine, timeout: 300000 });
        const out = parseStart(r);
        if (out.ok) {
          this.backToList(cx);
          this.statusNow(cx);
        } else {
          view.error = out.error;
        }
      } catch (e) {
        view.error = firstLine(e);
      } finally {
        view.busy = false;
        cx.notify();
      }
    });
  }

  // A click on a pipeline: a popup of the form's own size, after reading the branch, so its warnings
  // fit. The form's popup, opened with `ask`, shows the form itself.
  ask(p, cx) {
    if (!(this.overlay && this.given.git !== null && props()?.ask === p.name)) {
      const repo = this.repo, on = this.at?.machine;
      cx.spawn(async () => {
        const r = await exec("sh", gitStateArgs(repo), { on }).catch(() => null);
        const git = r ? confirmation(parseGitState(r.stdout)) : { text: "Couldn't read the branch here.", warnings: [] };
        this.openPopup(null, { ask: p.name, git }, formHeight(fieldsOf(p), 1 + git.warnings.length));
      });
      return;
    }
    this.form0(p, cx);
  }

  // The form for a pipeline: its variables as pills or text boxes, from the answers given last.
  form0(p, cx) {
    const fields = fieldsOf(p);
    const answers = answersFor(fields, (shared(ANSWERS) ?? {})[`${this.key()}|${p.name}`]);
    const boxes = {};
    // Enter in a box doesn't start: only a click on Run does.
    for (const f of fields.filter((f) => !f.options)) boxes[f.name] = InputState.new({ value: answers[f.name], placeholder: f.default ?? "required" });
    this.asking = { p, fields, answers, boxes, busy: false, error: null, git: this.given.git };
    if (!this.asking.git) this.readGitState(this.asking, cx);
    const first = Object.values(boxes)[0];
    if (first) { first.focus(); cx.timer.after(100, () => first.focus()); }
    cx.notify();
  }

  current() {
    const a = this.asking;
    const answers = { ...a.answers };
    for (const [name, box] of Object.entries(a.boxes)) answers[name] = box.value();
    return answers;
  }

  // Run: starts the pipeline with the answers, and keeps them for next time.
  go(cx) {
    const a = this.asking;
    if (!a || a.busy) return;
    const answers = this.current();
    if (missing(a.fields, answers).length) return;
    setShared(ANSWERS, { ...(shared(ANSWERS) ?? {}), [`${this.key()}|${a.p.name}`]: answers });
    this.start(a, pipelineLine(this.cmd, a.p.name, a.fields, answers), cx);
  }

  // Back from the form or the plan: the list, in a popup of the list's size again.
  backToList(cx) {
    this.asking = null;
    this.planning = null;
    if (this.overlay && this.opened) this.openPopup();
    cx.notify();
  }

  // Deploy to DEV: a popup for the plan, a dry run that starts nothing, then "Start N runs" from it.
  plan(cx) {
    if (this.overlay && !props()?.plan) {
      const picked = this.picked();
      return this.openPopup(null, { plan: true, picked }, planHeight(Math.max(1, picked.length || this.models().length), 1));
    }
    const view = { loading: true, plan: null, picked: this.given.picked ?? this.picked(), busy: false, error: null, git: null };
    this.planning = view;
    this.readGitState(view, cx);
    cx.spawn(async (cx) => {
      const r = await exec("sh", lineArgs(planLine(this.cmd, view.picked)), { cwd: this.repo, on: this.at?.machine, timeout: 300000 })
        .catch((e) => ({ code: -1, stdout: "", stderr: firstLine(e) }));
      const p = parsePlan(r);
      if (p.error) view.error = p.error;
      else view.plan = p;
      view.loading = false;
      cx.notify();
    });
    cx.notify();
  }

  deploy(cx) {
    const v = this.planning;
    if (v?.plan?.count) this.start(v, deployLine(this.cmd, v.picked), cx);
  }

  // ---- drawing ----

  icon(id, name, tip, color, onClick, t) {
    return div().id(id).flex_none().p(3).rounded(4).cursor_pointer().text_color(color)
      .hover((s) => s.bg(t.hover)).tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation?.(); onClick(cx); })
      .child(svg(`${ICON}/${name}.svg`).size(12));
  }

  // A run's or a tab's state as the lead mark: a working dot, ✓ or ✗.
  lead(state, t) {
    if (state === "done") return div().w(10).flex_none().text_size(11).text_color(t.ansi2).child("✓");
    if (state === "failed" || state === "stopped") return div().w(10).flex_none().text_size(11).text_color(t.ansi1).child("✗");
    return div().w(10).flex_none().flex().justify_center().child(div().size(6).rounded(3).bg(state === "running" ? t.working : "#00000000"));
  }

  render(cx) {
    const t = theme();
    if (this.role !== "list") return this.bar(t);
    return this.asking ? this.form(t) : this.planning ? this.planView(t) : this.list(t);
  }

  bar(t) {
    // Right-aligned: in a fixed status-bar slot the chip sits next to whatever follows it.
    const root = h_flex().size_full().min_w(0).px(10).gap(6).items_center().justify_end().text_size(11.8).overflow_hidden()
      .bg(t.chrome).border_t(1).border_color(t.border);
    if (!this.repo) return root;
    const latest = latestOn(this.status()?.runs, this.branch);
    const state = latest ? runState(latest) : null;
    // Only the icon, "Pipelines" and the mark, never clipped: the tasks chip beside it names the repo,
    // and the tooltip does too.
    return root.child(h_flex().id("pipelines-open").h(20).px(7).gap(5).flex_none().items_center().rounded(5).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(state === "running", (el) => el.bg(t.raised))
      .tooltip(chipTip(this.repoName(), latest))
      .on_click(() => this.openPopup())
      .child(svg(`${ICON}/play.svg`).size(11).flex_none().text_color(t.ansi4))
      .child(div().flex_none().child("Pipelines"))
      .when(state === "running", (el) => el.child(div().flex_none().size(6).rounded(3).bg(t.working)))
      .when(state === "done", (el) => el.child(div().flex_none().text_color(t.ansi2).child("✓")))
      .when(state === "failed" || state === "stopped", (el) => el.child(div().flex_none().text_color(t.ansi1).child("✗"))));
  }

  button(id, label, primary, onClick, t) {
    return h_flex().id(id).h(22).px(8).gap(5).flex_none().items_center().rounded(5).cursor_pointer().text_size(11.5)
      .bg(primary ? t.accent : t.raised).text_color(primary ? t.accent_foreground : t.foreground)
      .hover((s) => (primary ? s.opacity(0.9) : s.bg(t.hover)))
      .on_click((_e, cx) => { cx.stop_propagation?.(); onClick(cx); })
      .when(primary, (el) => el.child(svg(`${ICON}/play.svg`).size(10)))
      .child(label);
  }

  pill(id, label, on, onClick, t) {
    return div().id(id).h(22).px(8).flex().items_center().rounded(5).cursor_pointer().text_size(11.5)
      .bg(on ? t.accent : t.raised).text_color(on ? t.accent_foreground : t.muted)
      .when(!on, (e) => e.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .child(label);
  }

  deployRows(t) {
    const models = this.models();
    const picked = this.picked();
    // Deploy shows the plan, a dry run, first: only its "Start N runs" starts anything.
    const rows = [h_flex().h(ROW_H).flex_none().px(8).gap(6).items_center()
      .child(this.lead(null, t))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child("Deploy to DEV"))
      .child(this.button("deploy", "Deploy…", true, (cx) => this.plan(cx), t))];
    if (models.length) {
      rows.push(h_flex().flex_wrap().flex_none().gap(4).px(24).pb(4)
        .tooltip(picked.length ? "Only the models picked" : "None picked: every model")
        .children(models.map((m, n) => this.pill(`model-${n}`, m, picked.includes(m), () => this.toggle(m), t))));
    }
    return rows;
  }

  pipelineRow(p, t, i) {
    const can = p.runnable === true;
    return h_flex().id(`pipe-${i}`).h(ROW_H).flex_none().px(8).gap(6).items_center().rounded(6)
      .when(can, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(p.variables?.length ? "Choose its variables, then Run" : "Check the branch, then Run")
        .on_click((_e, cx) => this.ask(p, cx)))
      .when(!can, (el) => el.tooltip(p.reason ? `Protected: ${p.reason}` : "Protected"))
      .child(this.lead(null, t))
      .child(div().flex_1().min_w(0).truncate().text_color(can ? t.foreground : t.dim).child(p.name))
      .when(can, (el) => el.child(svg(`${ICON}/play.svg`).size(11).flex_none().text_color(t.ansi2)));
  }

  // The protected pipelines, folded into one dim row that opens them in place; the rows scroll.
  lockedRows(locked, t) {
    if (!locked.length) return [];
    const head = h_flex().id("protected").h(ROW_H).flex_none().px(8).gap(6).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(this.unfolded ? "Fold them again" : "Pipelines this tool won't start")
      .on_click((_e, cx) => { this.unfolded = !this.unfolded; cx.notify(); })
      .child(this.lead(null, t))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`${locked.length} protected`))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(this.unfolded ? "▾" : "▸"));
    return [head, ...(this.unfolded ? locked.map((p, i) => this.pipelineRow(p, t, `locked-${i}`)) : [])];
  }

  runRow(r, t, i) {
    const state = runState(r);
    const when = ago(r.created_on);
    return h_flex().id(`run-${i}`).h(ROW_H).flex_none().px(8).gap(6).items_center().rounded(6)
      .hover((s) => s.bg(t.hover)).tooltip(describeRun(r))
      .child(this.lead(state, t))
      .child(div().flex_none().text_color(t.muted).child(`#${r.build_number}`))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.pipeline ?? "pipeline"))
      .child(div().flex_none().max_w(90).truncate().text_size(11).text_color(t.dim).child(`${r.branch ?? ""}${when ? ` · ${when}` : ""}`))
      .child(div().id(`log-${i}`).flex_none().px(4).rounded(4).cursor_pointer().text_size(11).text_color(t.muted)
        .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip(state === "running" ? "Follow its log in a tab" : "Its log in a tab")
        .on_click((_e, cx) => { cx.stop_propagation?.(); this.log(r); }).child("log"))
      .when(state === "running", (el) => el.child(this.icon(`stop-${i}`, "square", "Stop it: asks first, in a tab", t.ansi1, () => this.stopRun(r), t)));
  }

  list(t) {
    const height = this.height();
    const s = this.status();
    const l = this.listed();
    const section = (label) => div().px(8).pt(8).pb(2).flex_none().text_size(11).font_medium().text_color(t.dim).child(label);
    const errors = [s?.error, l?.error].filter(Boolean);
    const v = sections(l);
    const pipelines = v.pipelines.length
      ? [section("Pipelines"), ...v.runnable.map((p, i) => this.pipelineRow(p, t, i)), ...this.lockedRows(v.locked, t)]
      : [];
    const runs = [section("Latest runs"), ...(s?.runs?.length
      ? s.runs.map((r, i) => this.runRow(r, t, i))
      : [div().px(8).pt(4).text_size(12).text_color(t.dim).child(s ? "No runs yet." : "Loading…")])];
    // The row says Deploy to DEV itself; without a dev pipeline it isn't there at all.
    const deploy = v.deploy ? [div().h(6).flex_none(), ...this.deployRows(t)] : [];
    const body = this.section === "pipelines" ? [...pipelines, ...deploy, ...runs] : [...deploy, ...pipelines, ...runs];
    return v_flex().w_full().h(height).bg(t.popover).text_size(13)
      .child(h_flex().px(14).h(HEAD_H).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().font_semibold().text_color(t.foreground).child("Pipelines"))
        .when(Boolean(this.repo), (el) => el.child(div().min_w(0).truncate().px(6).py(1).rounded(4).text_size(11).bg(t.raised).text_color(t.dim)
          .child(`${this.repoName()}${this.branch ? `  ${this.branch}` : ""}`)))
        .child(div().flex_1())
        .when(Boolean(this.repo), (el) => el.child(this.icon("refresh", "rotate", this.fetching ? "Refreshing…" : "Refresh", t.muted, (cx) => this.refresh(cx, true), t)))
        .child(div().id("close").flex_none().text_size(11).text_color(t.dim).cursor_pointer()
          .on_click(() => this.overlay && closeOverlay(this.overlay)).child("Esc")))
      .child(v_flex().id("rows").w_full().h(height - HEAD_H).px(6).pb(SIZE.pad).overflow_y_scrollbar()
        .children(errors.map((e) => div().px(8).pt(8).text_size(12).text_color(t.blocked).child(e)))
        .when(!this.repo, (el) => el.child(div().px(8).pt(10).text_size(12).text_color(t.dim)
          .child("No bitbucket-pipelines.yml in this git repo, or the command isn't installed here.")))
        .when(Boolean(this.repo), (el) => el.children(body)));
  }

  // The lines above a start button: what the click confirms, its warnings, and an error.
  notes(view, t) {
    const line = (id, text, color) => div().id(id).h(18).flex_none().min_w(0).truncate().text_size(11.5).text_color(color).tooltip(text).child(text);
    return v_flex().flex_none().px(14).pt(8)
      .child(line("confirm", view.git?.text ?? "Reading the branch…", t.muted))
      .children((view.git?.warnings ?? []).map((w, n) => line(`warn-${n}`, `⚠ ${w}`, t.ansi3)))
      .when(Boolean(view.error), (el) => el.child(line("start-error", view.error, t.blocked)));
  }

  header(title, back, t) {
    return h_flex().px(14).h(HEAD_H).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("back").flex_none().px(6).py(1).rounded(4).cursor_pointer().text_size(12).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Back to the list").on_click((_e, cx) => back(cx)).child("‹ Back"))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(title))
      .child(div().id("close").flex_none().text_size(11).text_color(t.dim).cursor_pointer()
        .on_click(() => this.overlay && closeOverlay(this.overlay)).child("Esc"));
  }

  // The footer's start button: accent while it can be clicked, dim otherwise, never scrolled away.
  footer(id, b, why, onClick, t) {
    return h_flex().h(FOOT_H).flex_none().px(14).gap(8).items_center().justify_end().border_t(1).border_color(t.border)
      .when(Boolean(why), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(why)))
      .child(h_flex().id(id).h(26).px(10).gap(6).items_center().rounded(6).text_size(12).font_medium()
        .bg(b.enabled ? t.accent : t.raised).text_color(b.enabled ? t.accent_foreground : t.dim)
        .when(b.enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.9)).on_click((_e, cx) => { cx.stop_propagation?.(); onClick(cx); }))
        .when(Boolean(why) && !b.enabled, (el) => el.tooltip(why))
        .child(svg(`${ICON}/play.svg`).size(11)).child(b.label));
  }

  // The questions for a pipeline's variables: allowed values as pills, free values in a box. Back and
  // Esc in the header; above Run, what it confirms; Run only from a click.
  form(t) {
    const a = this.asking;
    const height = this.height();
    const lacking = missing(a.fields, this.current());
    const notesH = notesHeight(this.noteCount(a));
    const question = (f) => v_flex().gap(5).flex_none()
      .child(div().text_size(11.5).text_color(t.dim).child(`${f.name}${f.description ? `: ${f.description}` : ""}${f.default === null && !a.answers[f.name] && f.options ? ", pick one" : ""}`))
      .child(f.options
        ? h_flex().flex_wrap().gap(4).children(f.options.map((o, n) => this.pill(`pick-${f.name}-${n}`, o, a.answers[f.name] === o, () => { a.answers[f.name] = o; }, t)))
        : Input.new(a.boxes[f.name]).w_full().h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground));
    const back = (cx) => this.backToList(cx);
    return v_flex().id("ask").w_full().h(height).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => { if (e.key === "escape" && !a.busy) { back(cx); cx.stop_propagation(); } })
      .child(this.header(a.p.name, back, t))
      .child(v_flex().id("questions").w_full().h(height - HEAD_H - FOOT_H - notesH).px(14).py(12).gap(14).overflow_y_scrollbar()
        .when(!a.fields.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No variables.")))
        .children(a.fields.map(question)))
      .child(this.notes(a, t))
      .child(this.footer("ask-run", runButton({ busy: a.busy, lacking }), lacking.length ? `Needs ${lacking.join(", ")}` : null, (cx) => this.go(cx), t));
  }

  // Deploy to DEV's plan: each run the deploy would start or skip, what it confirms, and the button.
  planView(t) {
    const v = this.planning;
    const height = this.height();
    const runs = v.plan?.runs ?? [];
    const back = (cx) => this.backToList(cx);
    const row = (r, i) => h_flex().id(`plan-${i}`).h(ROW_H).flex_none().px(8).gap(6).items_center()
      .child(this.lead(null, t))
      .child(div().flex_none().text_color(r.skip ? t.dim : t.foreground).child(r.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(r.pipeline))
      .when(Boolean(r.skip), (el) => el.child(div().flex_none().max_w(140).truncate().text_size(11).text_color(t.dim).tooltip(r.skip).child(`skip: ${r.skip}`)));
    return v_flex().id("plan").w_full().h(height).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => { if (e.key === "escape" && !v.busy) { back(cx); cx.stop_propagation(); } })
      .child(this.header(`Deploy to DEV${v.picked.length ? `: ${v.picked.join(", ")}` : ""}`, back, t))
      .child(v_flex().id("plan-runs").w_full().h(height - HEAD_H - FOOT_H - notesHeight(this.noteCount(v))).px(6).pt(8).overflow_y_scrollbar()
        .when(v.loading, (el) => el.child(div().px(8).text_size(12).text_color(t.dim).child("Planning: a dry run, nothing starts…")))
        .when(!v.loading && !runs.length && !v.error, (el) => el.child(div().px(8).text_size(12).text_color(t.dim).child("Nothing to deploy.")))
        .children(runs.map(row)))
      .child(this.notes(v, t))
      .child(this.footer("plan-start", startButton({ busy: v.busy, loading: v.loading, count: v.plan?.count ?? 0 }), null, (cx) => this.deploy(cx), t));
  }
}
