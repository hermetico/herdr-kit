// Pipelines: Bitbucket Pipelines of the focused repo, through a CLI that speaks JSON, from the status bar.
// In a status-bar block it shows a chip marked with the latest run on the current branch.
// Opened with { role: "list" } it is the popup, like Bitbucket's "Run pipeline" dialog: the branch, the
// custom pipelines with the ones that deploy marked, then a pipeline's form with every variable. The
// form is the confirmation: only a click on its Run or Deploy starts runs, one per value picked, each
// with --yes --no-wait --json. A run's log and a stop open a tab of their own, where the CLI asks before it stops a run.
// Nothing starts or stops on its own. A run unfolds to the variables it was started with, and the
// runs open in a tab of their own, { role: "runs" }, to browse more of them.
// The tab bookkeeping, `where()` and the questions view are adapted from tasks/mods/tasks/main.js.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, closeOverlay, exec, focused, nextCommand, openOverlay, panes, props, run, setShared, shared, spaces, theme, window } from "herdr";
import {
  pipelinesPane, answersFor, ago, stamp, argv, baseName, branchBlock, chipTip, commandOf, confirmation, deploysTo, describeRun, fieldsOf, formHeight, gitStateArgs, latestOn,
  lineArgs, listArgs, listHeight, listIsCurrent, locateArgs, logLine, missing, notesHeight, parseGitState, parseList, parseLocate,
  MAX_RUNS, multiFor, linkable, unlinked, parseStart, parseStatus, pick, pipelineLine, pipelineRows, runKey, runNotes, runsOf, valuesOf, repoKey, runButton, runState, sections, shouldPoll, SIZE,
  stateOf, statusArgs, stopLine, tabKey, webUrl, keepVars, moreRuns, parseRunVars, RUNS_PAGE, took, varLines, varsArgs, varsKey,
} from "./logic.mjs";

const ICON = "mods/pipelines/icons";
const RUNNING = "pipelines.running"; // tab key -> { tab, space, name }
const PENDING = "pipelines.pending"; // [{ key, name, before: [tab ids], at }]
const STATUS = "pipelines.status"; // machine|repo -> { branch, runs, at, error }
const LIST = "pipelines.list"; // machine|repo -> { pipelines, runner, head, at, error }: kept per HEAD commit
const ANSWERS = "pipelines.answers"; // machine|repo|pipeline -> { variable: the value or values given last }
const VARS = "pipelines.vars"; // machine|repo|run number -> { variable: value }: kept for good, the newest 300
const POLL_MS = 30000;
const RUNS = 8;
const ROW_H = SIZE.row;
const HEAD_H = SIZE.head;
const FOOT_H = SIZE.foot;
const WIDTH = 340;
const VAR_H = 20;
const SIDE_W = 380; // the runs tab's pipelines column, and its form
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
    // `ask: NAME` opens that pipeline's form once the list is there, as a click on it would. A popup
    // opens at a fixed height, so the form gets a popup of its own size: `height` is the one this
    // popup was opened with, and its root keeps it.
    this.askFor = typeof props()?.ask === "string" ? props().ask : null;
    this.opened = typeof props()?.height === "number" ? props().height : null;
    this.given = { git: props()?.git ?? null };
    Object.assign(this, { at: null, repo: null, branch: null, head: null, busy: false, fetching: false, asking: null, unfolded: false });
    this.unfoldedRuns = new Set();
    this.vars = {}; // what isn't kept for good: { loading }, { error }, or { vars: null } before a log
    if (this.role === "runs") return this.initRuns(cx);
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
        // "deploy" and "run" are older palette names for the same popup.
        if (c === "open" || c === "deploy" || c === "run") this.openPopup();
        else if (c === "log") this.latestLog();
        else if (c === "runs") this.openRunsTab();
        cx.notify();
      }
    });
  }

  key() { return repoKey(this.at?.machine, this.repo); }
  status() { return (shared(STATUS) ?? {})[this.key()] ?? null; }
  listed() { return (shared(LIST) ?? {})[this.key()] ?? null; }

  // Opens a popup for a view at that view's height, and closes this one when it is a popup itself.
  openPopup(extra = {}, height = this.listHeightNow()) {
    openOverlay({ mod: "pipelines", kind: "popup", width: WIDTH, height, props: { role: "list", command: this.cmd, height, ...extra } });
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
            .catch((e) => keep(LIST, { pipelines: [], runner: false, head, error: `list: ${firstLine(e)}` })),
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
      tabsRunning: Object.keys(this.running()).some((k) => k.startsWith(`${this.key()}|`) && !k.endsWith("|runs") && this.stateOfKey(k) === "running"),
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

  // ---- the runs tab: more runs, every branch ----

  // The tab is handed its repo and machine: it shows that repo, whatever is focused.
  // Beside the runs it lists the repo's pipelines and starts them as the popup does, from the list
  // kept for this commit, shared with the popup.
  initRuns(cx) {
    Object.assign(this, { limit: RUNS_PAGE, history: null, repo: props()?.repo ?? null, listing: false, again: false });
    this.at = { machine: props()?.machine ?? null, dir: this.repo };
    if (checking() || !this.repo) return;
    this.loadRuns(cx);
    this.readBranch(cx);
    // Again only while a run still runs and the window shows; Refresh asks at once.
    cx.timer.every(POLL_MS, (cx) => {
      if (window()?.visible !== false && (this.history?.runs ?? []).some((r) => runState(r) === "running")) this.loadRuns(cx);
    });
    // The branch and commit, read locally, so a checkout is seen: the list again when HEAD moved.
    cx.timer.every(5000, (cx) => { if (window()?.visible !== false) this.readBranch(cx); });
  }

  loadRuns(cx) {
    // A load asked for while one runs, such as right after a start, runs once that one ends.
    if (this.fetching) { this.again = true; return; }
    this.fetching = true;
    this.again = false;
    cx.spawn(async (cx) => {
      try {
        this.history = { ...parseStatus((await this.cli(statusArgs(this.cmd, this.limit))).stdout), error: null };
      } catch (e) {
        this.history = { ...(this.history ?? { runs: [], runVariables: false }), error: `status: ${firstLine(e)}` };
      } finally {
        this.fetching = false;
        if (this.again) this.loadRuns(cx);
        cx.notify();
      }
    });
  }

  // The tab's branch and HEAD, from the same local lookup the chip uses, and the list for that commit.
  readBranch(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", locateArgs(this.cmd, this.repo), { on: this.at?.machine }).catch(() => null);
        const found = r ? parseLocate(r.stdout) : null;
        if (!found) return;
        Object.assign(this, { branch: found.branch, head: found.head });
        if (!listIsCurrent(this.listed(), this.head)) this.loadList(cx);
      } finally {
        this.reading = false;
        cx.notify();
      }
    });
  }

  // The pipelines, kept per machine, repo and commit as the popup keeps them. Listing may fetch
  // from the remote, so only when this commit's list isn't kept, or on Refresh.
  loadList(cx) {
    if (this.listing) return;
    this.listing = true;
    const key = this.key(), head = this.head;
    cx.spawn(async (cx) => {
      let value;
      try {
        value = { ...parseList((await this.cli(listArgs(this.cmd))).stdout), head, error: null };
      } catch (e) {
        value = { pipelines: [], runner: false, head, error: `list: ${firstLine(e)}` };
      }
      setShared(LIST, { ...(shared(LIST) ?? {}), [key]: { ...value, at: Date.now() } });
      this.listing = false;
      cx.notify();
    });
  }

  // The runs tab for this repo, or the open one shown; the popup closes.
  openRunsTab() {
    if (!this.repo) return;
    const key = tabKey(this.at?.machine, this.repo, "runs");
    if (this.overlay) closeOverlay(this.overlay);
    if (this.tabOf(key)) return this.show(key);
    const name = `runs · ${this.repoName()}`;
    const before = allTabs().map((t) => t.id);
    run("tab.new", { name, mod: "pipelines", props: { role: "runs", command: this.cmd, repo: this.repo, machine: this.at?.machine ?? null } });
    setShared(PENDING, [...(shared(PENDING) ?? []).filter((x) => x.key !== key), { key, name, before, at: Date.now() }]);
  }

  // ---- a run's variables: read when it unfolds, kept for good once its log has them ----

  runVars(r) {
    const key = varsKey(this.at?.machine, this.repo, r.build_number);
    const kept = (shared(VARS) ?? {})[key];
    return kept !== undefined ? { vars: kept } : this.vars[key];
  }

  toggleRun(r, cx) {
    const n = r.build_number;
    if (this.unfoldedRuns.has(n)) this.unfoldedRuns.delete(n);
    else { this.unfoldedRuns.add(n); this.fetchVars(r, cx); }
    cx.notify();
  }

  // One `status N --variables` per unfold, never on a poll: it reads a step log.
  fetchVars(r, cx) {
    const key = varsKey(this.at?.machine, this.repo, r.build_number);
    if ((shared(VARS) ?? {})[key] !== undefined || this.vars[key]?.loading) return;
    this.vars[key] = { loading: true };
    cx.spawn(async (cx) => {
      try {
        const vars = parseRunVars((await this.cli(varsArgs(this.cmd, r.build_number))).stdout);
        if (vars) { setShared(VARS, keepVars(shared(VARS), key, vars)); delete this.vars[key]; }
        else this.vars[key] = { vars: null };
      } catch (e) {
        this.vars[key] = { error: `status: ${firstLine(e)}` };
      } finally {
        cx.notify();
      }
    });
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

  log(r) {
    const n = r.build_number;
    this.open(`log ${n}`, `log #${n}`, logLine(this.cmd, n, runState(r) === "running"));
  }

  stopRun(r) { this.open(`stop ${r.build_number}`, `stop #${r.build_number}`, stopLine(this.cmd, r.build_number)); }

  latestLog() {
    const r = this.status()?.runs?.[0];
    if (r) this.log(r);
  }

  // ---- starting: the form is the confirmation ----

  // What a start would build, read locally into the view: the branch and commit, and warnings.
  readGitState(view, cx) {
    const repo = this.repo, on = this.at?.machine;
    cx.spawn(async (cx) => {
      const r = await exec("sh", gitStateArgs(repo), { on }).catch(() => null);
      view.git = r ? confirmation(parseGitState(r.stdout), view.env) : { text: "Couldn't read the branch here.", warnings: [], block: null };
      cx.notify();
    });
  }

  // What stops the form's button: the CLI's branch rule for a pipeline that deploys, or a branch
  // origin doesn't have.
  blocked(view) { return branchBlock(view.p?.branch_refusal, this.branch) || view.git?.block || null; }

  // The answers a pipeline's form starts from: the ones kept for it, where still allowed.
  savedAnswers(p, fields) { return answersFor(fields, this.kept(p), true); }
  kept(p) { return (shared(ANSWERS) ?? {})[`${this.key()}|${p.name}`]; }

  // The runs' lines above the button: one per run when there are several, else the hint.
  runLines(view) {
    const fields = view.fields ?? fieldsOf(view.p);
    const answers = view.fields ? this.current() : this.savedAnswers(view.p, fields);
    return runNotes(fields, view.multi ?? multiFor(fields, this.kept(view.p)), runsOf(fields, answers), view.outcomes ?? {});
  }

  // The lines above the button: the commit line, its warnings, the runs, what blocks it and an error.
  noteCount(view) {
    return 1 + (view.git?.warnings?.length ?? 0) + this.runLines(view).count + (this.blocked(view) ? 1 : 0) + (view.error ? 1 : 0);
  }

  // A click on Run or Deploy: the CLI with --yes --no-wait --json for each run, one after another, so
  // two starts never fetch in the same repo at once. Each run's outcome is kept by its values. When
  // all started, back to the list with fresh runs; else the form stays with what started and what
  // didn't, and a second click starts only the ones that didn't. Nothing is retried on its own.
  start(view, runs, cx) {
    if (view.busy) return;
    Object.assign(view, { busy: true, error: null, step: 0, total: runs.length });
    cx.notify();
    cx.spawn(async (cx) => {
      let failed = 0, last = null;
      for (const run of runs) {
        view.step++;
        cx.notify();
        let out;
        try {
          const r = await exec("sh", lineArgs(pipelineLine(this.cmd, view.p.name, view.fields, run)), { cwd: this.repo, on: this.at?.machine, timeout: 300000 });
          out = parseStart(r);
        } catch (e) {
          out = { ok: false, started: [], error: firstLine(e) };
        }
        view.outcomes = { ...view.outcomes, [runKey(run)]: { ok: out.ok, numbers: out.started.map((s) => s.build_number).filter((n) => n != null), error: out.error } };
        if (!out.ok) { failed++; last = out.error; }
      }
      view.busy = false;
      if (!failed) {
        this.backToList(cx);
      } else if (runs.length === 1 && Object.keys(view.outcomes).length === 1) {
        view.error = last; // one run, as before: its message alone
        view.outcomes = {};
      } else {
        const ok = Object.values(view.outcomes).filter((o) => o.ok).length;
        view.error = ok ? `${ok} started, ${failed} didn't. A click starts only the ones that didn't.` : "None started.";
      }
      // The new runs show at once: the tab's own runs, or the popup's.
      if (failed < runs.length) { if (this.role === "runs") this.loadRuns(cx); else this.statusNow(cx); }
      cx.notify();
    });
  }

  // A click on a pipeline: a popup of the form's own size, after reading the branch, so its warnings
  // fit. The form's popup, opened with `ask`, shows the form itself.
  // In the runs tab the form shows in place, beside the runs.
  ask(p, cx) {
    if (this.role === "list" && !(this.overlay && this.given.git !== null && props()?.ask === p.name)) {
      const repo = this.repo, on = this.at?.machine;
      cx.spawn(async () => {
        const r = await exec("sh", gitStateArgs(repo), { on }).catch(() => null);
        const git = r ? confirmation(parseGitState(r.stdout), deploysTo(p)) : { text: "Couldn't read the branch here.", warnings: [], block: null };
        this.openPopup({ ask: p.name, git }, formHeight(fieldsOf(p), this.noteCount({ p, git })));
      });
      return;
    }
    this.form0(p, cx);
  }

  // The form for a pipeline: its variables as pills or text boxes, from the answers given last.
  form0(p, cx) {
    const fields = fieldsOf(p);
    const answers = this.savedAnswers(p, fields);
    const boxes = {};
    // Enter in a box doesn't start: only a click on Run does.
    for (const f of fields.filter((f) => !f.options)) boxes[f.name] = InputState.new({ value: answers[f.name], placeholder: f.default ?? "required" });
    this.asking = { p, env: deploysTo(p), multi: multiFor(fields, this.kept(p)), fields, answers, boxes, busy: false, error: null, outcomes: {}, git: this.given.git };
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

  // The runs a click would start: one per value picked, without the ones this form already started.
  todo(a) { return runsOf(a.fields, this.current()).filter((r) => !a.outcomes[runKey(r)]?.ok); }

  // Run or Deploy: starts the runs the answers ask for, and keeps the answers for next time.
  go(cx) {
    const a = this.asking;
    if (!a || a.busy || this.blocked(a)) return;
    const answers = this.current();
    const runs = this.todo(a);
    if (missing(a.fields, answers).length || !runs.length || runsOf(a.fields, answers).length > MAX_RUNS) return;
    setShared(ANSWERS, { ...(shared(ANSWERS) ?? {}), [`${this.key()}|${a.p.name}`]: answers });
    this.start(a, runs, cx);
  }

  // Back from the form: the list, in a popup of the list's size again.
  backToList(cx) {
    this.asking = null;
    if (this.overlay && this.opened) this.openPopup();
    cx.notify();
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
    if (this.role === "runs") return this.runsView(t);
    if (this.role !== "list") return this.bar(t);
    return this.asking ? this.form(t) : this.list(t);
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

  // Beside a pill variable's name: linked, its pills take several values and each one picked is a run
  // of its own; the count of runs the click would start shows beside it. Unlinked keeps the first value.
  linkToggle(a, f, runs, t) {
    const on = a.multi.has(f.name);
    return h_flex().id(`link-${f.name}`).flex_none().h(18).px(5).gap(4).items_center().rounded(4).cursor_pointer().text_size(10.5)
      .text_color(on ? t.accent_foreground : t.dim).when(on, (e) => e.bg(t.accent))
      .when(!on, (e) => e.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(on ? "Linked: each value you pick is a run of its own. Click to keep one value." : "Link to pick several values, one run each")
      .on_click((_e, cx) => {
        if (a.busy) return;
        if (on) { a.multi.delete(f.name); a.answers[f.name] = unlinked(f, a.answers[f.name]); }
        else a.multi.add(f.name);
        cx.notify();
      })
      .child(svg(`${ICON}/${on ? "link" : "unlink"}.svg`).size(11))
      .when(on, (el) => el.child(`${runs} ${runs === 1 ? "run" : "runs"}`));
  }

  pill(id, label, on, onClick, t) {
    return div().id(id).h(22).px(8).flex().items_center().rounded(5).cursor_pointer().text_size(11.5)
      .bg(on ? t.accent : t.raised).text_color(on ? t.accent_foreground : t.muted)
      .when(!on, (e) => e.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .child(label);
  }

  // A pipeline, named as in the file. One that deploys has its own icon, where a test pipeline has the
  // play icon; the environment shows on hover.
  pipelineRow(p, t, i) {
    const can = p.runnable === true;
    const env = deploysTo(p);
    const verb = env ? "Deploy" : "Run";
    return h_flex().id(`pipe-${i}`).h(ROW_H).flex_none().px(8).gap(6).items_center().rounded(6)
      .when(can, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(`${env ? `Deploys to ${env}. ` : ""}${p.variables?.length ? `Choose its variables, then ${verb}` : `Check the branch, then ${verb}`}`)
        .on_click((_e, cx) => this.ask(p, cx)))
      .when(!can, (el) => el.tooltip(p.reason ? `Protected: ${p.reason}` : "Protected"))
      .child(div().w(10).flex_none().flex().justify_center()
        .child(svg(`${ICON}/${env ? "deploy" : "play"}.svg`).size(11).text_color(!can ? t.dim : env ? t.ansi4 : t.ansi2)))
      .child(div().flex_1().min_w(0).truncate().text_color(can ? t.foreground : t.dim).child(p.name));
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

  // A run's row, and under it its variables while it's unfolded. A run unfolds only when the tool can
  // give one run's variables; wide, in the runs tab, it also says who started it and how long it took.
  runRows(r, t, i, canUnfold, wide = false) {
    const open = canUnfold && this.unfoldedRuns.has(r.build_number);
    const row = this.runRow(r, t, i, canUnfold, open, wide);
    return open ? [row, this.varRows(r, t, i, wide)] : [row];
  }

  runRow(r, t, i, canUnfold = false, open = false, wide = false) {
    const state = runState(r);
    const when = ago(r.created_on);
    const meta = wide ? [took(r.duration_seconds), r.creator].filter(Boolean).join(" · ") : "";
    return h_flex().id(`run-${i}`).h(ROW_H).flex_none().px(8).gap(6).items_center().rounded(6)
      .hover((s) => s.bg(t.hover)).tooltip(canUnfold ? `${describeRun(r)}. Click for its variables` : describeRun(r))
      .when(canUnfold, (el) => el.cursor_pointer().on_click((_e, cx) => this.toggleRun(r, cx))
        .child(div().w(8).flex_none().text_size(10).text_color(t.dim).child(open ? "▾" : "▸")))
      .child(this.lead(state, t))
      .child(div().flex_none().text_color(t.muted).child(`#${r.build_number}`))
      .child(this.runName(r, t, i))
      .when(Boolean(meta), (el) => el.child(div().flex_none().max_w(220).truncate().text_size(11).text_color(t.dim).child(meta)))
      .child(div().flex_initial().min_w(0).max_w(wide ? 320 : 90).truncate().text_size(11).text_color(t.dim).child(r.branch ?? ""))
      // The time has its own column, so a long branch name never cuts it off. The wide view adds the date.
      .when(Boolean(when), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim)
        .child(wide ? `${stamp(r.created_on)} · ${when}` : when)))
      .child(div().id(`log-${i}`).flex_none().px(4).rounded(4).cursor_pointer().text_size(11).text_color(t.muted)
        .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip(state === "running" ? "Follow its log in a tab" : "Its log in a tab")
        .on_click((_e, cx) => { cx.stop_propagation?.(); this.log(r); }).child("log"))
      .when(state === "running", (el) => el.child(this.icon(`stop-${i}`, "square", "Stop it: asks first, in a tab", t.ansi1, () => this.stopRun(r), t)));
  }

  // An unfolded run's variables, one NAME and value a line, as its step log printed them.
  varRows(r, t, i, wide) {
    return v_flex().id(`vars-${i}`).flex_none().pl(38).pr(8).pb(4)
      .children(varLines(this.runVars(r)).map((l, n) => l.name
        ? h_flex().id(`var-${i}-${n}`).h(VAR_H).gap(10).items_center().text_size(11.5).tooltip(`${l.name}: ${l.value}`)
          .child(div().flex_none().w(wide ? 220 : 130).truncate().text_color(t.dim).child(l.name))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(l.value))
        : div().id(`var-${i}-${n}`).h(VAR_H).flex().items_center().text_size(11.5).text_color(l.error ? t.blocked : t.dim).child(l.text)));
  }

  // The pipeline's name, a link to the run's page in the browser when it has an https url.
  runName(r, t, i) {
    const url = webUrl(r.url);
    const name = div().id(`name-${i}`).flex_initial().min_w(0).truncate().text_color(t.foreground).child(r.pipeline ?? "pipeline");
    return h_flex().flex_1().min_w(0).child(url === null ? name
      : name.cursor_pointer().hover((s) => s.underline()).tooltip("Open it in the browser")
        .on_click((_e, cx) => { cx.stop_propagation?.(); exec("open", [url]).catch(() => {}); }));
  }

  // The branch first, as in Bitbucket's dialog: the local checked-out one, which every run uses.
  branchRow(t) {
    return h_flex().mt(6).h(ROW_H).flex_none().px(8).gap(8).items_center()
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Branch"))
      .child(div().min_w(0).truncate().px(6).py(1).rounded(4).bg(t.raised).text_size(12).text_color(t.foreground).child(this.branch ?? "detached HEAD"));
  }

  // The Pipelines section: the runnable ones, then the protected ones folded into one row.
  pipelineRows(t, section) {
    const v = sections(this.listed());
    return v.pipelines.length
      ? [section("Pipelines"), ...v.runnable.map((p, i) => this.pipelineRow(p, t, i)), ...this.lockedRows(v.locked, t)]
      : [];
  }

  list(t) {
    const height = this.height();
    const s = this.status();
    const l = this.listed();
    const section = (label) => div().px(8).pt(8).pb(2).flex_none().text_size(11).font_medium().text_color(t.dim).child(label);
    const errors = [s?.error, l?.error].filter(Boolean);
    const pipelines = this.pipelineRows(t, section);
    const runs = [section("Latest runs"), ...(s?.runs?.length
      ? s.runs.flatMap((r, i) => this.runRows(r, t, i, s.runVariables === true))
      : [div().px(8).pt(4).text_size(12).text_color(t.dim).child(s ? "No runs yet." : "Loading…")])];
    // The branch first, as in Bitbucket's dialog: the local checked-out one, which every run uses.
    const body = [this.branchRow(t), ...pipelines, ...runs];
    return v_flex().w_full().h(height).bg(t.popover).text_size(13)
      .child(h_flex().px(14).h(HEAD_H).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().font_semibold().text_color(t.foreground).child("Pipelines"))
        .when(Boolean(this.repo), (el) => el.child(div().min_w(0).truncate().px(6).py(1).rounded(4).text_size(11).bg(t.raised).text_color(t.dim)
          .child(this.repoName())))
        .child(div().flex_1())
        .when(Boolean(this.repo), (el) => el.child(this.icon("browse", "expand", "More runs in a tab", t.muted, () => this.openRunsTab(), t)))
        .when(Boolean(this.repo), (el) => el.child(this.icon("refresh", "rotate", this.fetching ? "Refreshing…" : "Refresh", t.muted, (cx) => this.refresh(cx, true), t)))
        .child(div().id("close").flex_none().text_size(11).text_color(t.dim).cursor_pointer()
          .on_click(() => this.overlay && closeOverlay(this.overlay)).child("Esc")))
      .child(v_flex().id("rows").w_full().h(height - HEAD_H).px(6).pb(SIZE.pad).overflow_y_scrollbar()
        .children(errors.map((e) => div().px(8).pt(8).text_size(12).text_color(t.blocked).child(e)))
        .when(!this.repo, (el) => el.child(div().px(8).pt(10).text_size(12).text_color(t.dim)
          .child("No bitbucket-pipelines.yml in this git repo, or the command isn't installed here.")))
        .when(Boolean(this.repo), (el) => el.children(body)));
  }

  // The runs tab: the pipelines and their form in a column on the left, the latest runs of every
  // branch beside them.
  runsView(t) {
    const runs = this.history?.runs ?? [];
    // Only the list for this commit: a kept one for another commit waits for the fresh one.
    const kept = this.listed();
    const pane = pipelinesPane(kept && this.head && kept.head === this.head ? kept : null);
    return v_flex().size_full().bg(t.background).text_size(13)
      .child(h_flex().px(14).h(HEAD_H).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().font_semibold().text_color(t.foreground).child("Runs"))
        .when(Boolean(this.repo), (el) => el.child(div().min_w(0).truncate().px(6).py(1).rounded(4).text_size(11).bg(t.raised).text_color(t.dim).child(this.repoName())))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(runs.length ? `latest ${runs.length}, every branch` : ""))
        .child(div().flex_1())
        .child(this.icon("refresh", "rotate", this.fetching || this.listing ? "Refreshing…" : "Refresh", t.muted, (cx) => { this.loadRuns(cx); if (this.head) this.loadList(cx); }, t)))
      .child(h_flex().flex_1().min_h(0).w_full().items_start()
        .when(pane !== "none" && Boolean(this.repo), (el) => el.child(this.side(pane, t)))
        .child(this.runsColumn(t)));
  }

  // The column beside the runs: the branch and the pipelines, or a pipeline's form in their place,
  // as in the popup. A fixed width, the popup's and a little more, so the runs keep the rest.
  side(pane, t) {
    const section = (label) => div().px(8).pt(8).pb(2).flex_none().text_size(11).font_medium().text_color(t.dim).child(label);
    const note = (text, color = t.dim) => div().px(8).pt(8).text_size(12).text_color(color).child(text);
    const col = v_flex().id("side").w(SIDE_W).h_full().flex_none().border_r(1).border_color(t.border);
    if (this.asking) return col.child(this.form(t, true));
    return col.child(v_flex().id("pipelines").size_full().px(6).pb(SIZE.pad).overflow_y_scrollbar()
      .child(this.branchRow(t))
      .when(pane === "loading", (el) => el.child(note("Loading the pipelines…")))
      .when(pane === "error", (el) => el.child(note(this.listed()?.error ?? "", t.blocked)))
      .when(pane === "shown", (el) => el.children(this.pipelineRows(t, section))));
  }

  // The runs tab's runs: every branch, 30 at a time, each unfolding to its variables.
  runsColumn(t) {
    const h = this.history;
    const runs = h?.runs ?? [];
    const more = runs.length >= this.limit && this.limit < 100;
    const note = (text, color = t.dim) => div().px(8).pt(8).text_size(12).text_color(color).child(text);
    return v_flex().id("runs").flex_1().min_w(0).h_full().px(8).py(6).overflow_y_scrollbar()
        .when(!this.repo, (el) => el.child(note("No repo: open it from the Pipelines popup.")))
        .when(Boolean(h?.error), (el) => el.child(note(h?.error ?? "", t.blocked)))
        .when(Boolean(this.repo) && !h, (el) => el.child(note("Loading…")))
        .when(Boolean(h) && !runs.length && !h?.error, (el) => el.child(note("No runs yet.")))
        .children(runs.flatMap((r, i) => this.runRows(r, t, i, h?.runVariables === true, true)))
        .when(more, (el) => el.child(div().id("more").mx(8).mt(6).h(ROW_H).flex_none().flex().items_center().justify_center().rounded(6)
          .cursor_pointer().text_size(12).text_color(t.muted).bg(t.raised).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.limit = moreRuns(this.limit); this.loadRuns(cx); })
          .child(this.fetching ? "Loading…" : `${moreRuns(this.limit) - this.limit} more`)));
  }

  // The lines above a start button: what the click confirms, its warnings, and an error.
  notes(view, t) {
    const line = (id, text, color) => div().id(id).h(18).flex_none().min_w(0).truncate().text_size(11.5).text_color(color).tooltip(text).child(text);
    return v_flex().flex_none().px(14).pt(8)
      .child(line("confirm", view.git?.text ?? "Reading the branch…", t.muted))
      .children((view.git?.warnings ?? []).map((w, n) => line(`warn-${n}`, `⚠ ${w}`, t.ansi3)))
      .children(this.runLines(view).lines.map((l, n) => line(`run-${n}`, l.text, l.blocked ? t.blocked : l.done ? t.ansi2 : l.hint ? t.dim : t.muted)))
      .when(Boolean(this.blocked(view)), (el) => el.child(line("block", this.blocked(view), t.blocked)))
      .when(Boolean(view.error), (el) => el.child(line("start-error", view.error, t.blocked)));
  }

  header(title, back, t) {
    return h_flex().px(14).h(HEAD_H).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("back").flex_none().px(6).py(1).rounded(4).cursor_pointer().text_size(12).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Back to the list").on_click((_e, cx) => back(cx)).child("‹ Back"))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(title))
      .when(this.role === "list", (el) => el.child(div().id("close").flex_none().text_size(11).text_color(t.dim).cursor_pointer()
        .on_click(() => this.overlay && closeOverlay(this.overlay)).child("Esc")));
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
  // Esc in the header; above the button, what it confirms; Run or Deploy only from a click.
  // In a popup it keeps the popup's height and the questions scroll in what's left; in the runs tab,
  // `fill`, it takes the column's height, so no popup size limits it.
  form(t, fill = false) {
    const a = this.asking;
    const height = fill ? 0 : this.height();
    const lacking = missing(a.fields, this.current());
    const all = runsOf(a.fields, this.current()).length;
    const notesH = fill ? 0 : notesHeight(this.noteCount(a));
    const question = (f) => v_flex().gap(5).flex_none()
      .child(h_flex().gap(6).items_center()
        .child(div().flex_initial().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(`${f.name}${f.description ? `: ${f.description}` : ""}${f.default === null && !a.answers[f.name] && f.options ? ", pick one" : ""}`))
        .when(linkable(f), (el) => el.child(this.linkToggle(a, f, all, t))))
      .child(f.options
        ? h_flex().flex_wrap().gap(4).children(f.options.map((o, n) => this.pill(`pick-${f.name}-${n}`, o, valuesOf(a.answers[f.name]).includes(o),
          () => { if (!a.busy) a.answers[f.name] = pick(f, a.answers[f.name], o, a.multi); }, t)))
        : Input.new(a.boxes[f.name]).w_full().h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground));
    const back = (cx) => this.backToList(cx);
    return v_flex().id("ask").w_full().text_size(13).when(fill, (el) => el.h_full()).when(!fill, (el) => el.h(height).bg(t.popover))
      .on_key_down((e, cx) => { if (e.key === "escape" && !a.busy) { back(cx); cx.stop_propagation(); } })
      .child(this.header(a.p.name, back, t))
      .child(v_flex().id("questions").w_full().px(14).py(12).gap(14).overflow_y_scrollbar()
        .when(fill, (el) => el.flex_1().min_h(0)).when(!fill, (el) => el.h(height - HEAD_H - FOOT_H - notesH))
        .when(!a.fields.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No variables.")))
        .children(a.fields.map(question)))
      .child(this.notes(a, t))
      .child(this.footer("ask-run", runButton({ busy: a.busy, lacking, deploys: Boolean(a.env), blocked: this.blocked(a), runs: a.busy ? a.total : all > MAX_RUNS ? all : this.todo(a).length, step: a.step }),
        lacking.length ? `Needs ${lacking.join(", ")}` : all > MAX_RUNS ? `Up to ${MAX_RUNS} runs a click` : null, (cx) => this.go(cx), t));
  }
}
