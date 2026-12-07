// Pure helpers for the pipelines mod: no herdr or gpui imports, so `node test_logic.mjs` can load them.
// They read the CLI's JSON, build the forms and the command lines, and write the tab script.
// quote, baseName, MARK, stateOf and the tab script in argv are copied from tasks/mods/tasks/logic.mjs:
// mods stand alone, so nothing is imported from another mod.

/** A single-quoted sh word. */
export const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
export const baseName = (path) => String(path ?? "").replace(/\/+$/, "").split("/").pop();

/** The CLI a tab or a lookup runs, as the start of a shell line: the setting, or `deploy`. Tools
 *  installed with `uv tool` or `pipx` live in ~/.local/bin, which a non-login shell may not have. */
export const DEFAULT_COMMAND = "deploy";
export const commandOf = (setting) => (typeof setting === "string" && setting.trim() ? setting.trim() : DEFAULT_COMMAND);
export const PATH_LINE = `PATH="$HOME/.local/bin:$PATH"`;
const firstWord = (cmd) => cmd.split(/\s+/)[0];

/** sh arguments that print the folder holding bitbucket-pipelines.yml, the branch and HEAD's commit,
 *  one per line: the nearest folder from `dir` up to its git repo's root. Local only: no fetch. Nothing when there is none, when `dir`
 *  isn't in a git repo, or when the command isn't on PATH there. Run as exec("sh", locateArgs(cmd, dir)). */
export function locateArgs(cmd, dir) {
  const script = [
    PATH_LINE,
    `command -v ${quote(firstWord(cmd))} >/dev/null 2>&1 || exit 0`,
    `top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || exit 0`,
    `d=$(cd "$1" 2>/dev/null && pwd -P) || exit 0`,
    `top=$(cd "$top" && pwd -P)`,
    `while :; do`,
    `  if [ -f "$d/bitbucket-pipelines.yml" ]; then printf '%s\\n' "$d"; git -C "$d" branch --show-current; git -C "$d" rev-parse --verify -q HEAD; exit 0; fi`,
    `  [ "$d" = "$top" ] || [ "$d" = / ] && exit 0`,
    `  d=$(dirname "$d")`,
    `done`,
  ].join("\n");
  return ["-c", script, "_", dir];
}

/** locateArgs' output as { repo, branch, head }, or null when there's no repo. */
export function parseLocate(stdout) {
  const [repo, branch, head] = String(stdout ?? "").split("\n");
  const commit = head?.trim();
  return repo?.startsWith("/") ? { repo, branch: branch?.trim() || null, head: /^[0-9a-f]{40,64}$/.test(commit ?? "") ? commit : null } : null;
}

/** sh arguments that run `cmd args` in the repo with the PATH above. */
export const shArgs = (cmd, args) => ["-c", `${PATH_LINE}; ${cmd} ${args}`];
/** sh arguments that run a whole command line, such as pipelineLine's, with the PATH above. */
export const lineArgs = (line) => ["-c", `${PATH_LINE}; ${line}`];

// ---- `<cmd> list --json` ----------------------------------------------------------------------
// A list with one item per file: { source, pipelines: [{ number, name, kind, variables, and from
// newer CLIs runnable, protected, reason, allowed_by_config, deploys, environments, branch_refusal }] }.
// Each variable has `name`, and `default`, `allowed_values`, `description` and `protected_values` when set.

/** The list's pipelines, and whether the CLI says what it can run. */
export function parseList(stdout) {
  const data = JSON.parse(String(stdout ?? ""));
  const pipelines = (Array.isArray(data) ? data : [data]).flatMap((f) => (Array.isArray(f?.pipelines) ? f.pipelines : []));
  const runner = pipelines.length > 0 && pipelines.every((p) => typeof p?.runnable === "boolean");
  return { pipelines, runner };
}

/** Where a pipeline deploys, such as "dev", or null for a test pipeline: its steps' `deployment:`
 *  environments, else "dev" for the CLI's DEV kind. A CLI without `deploys` is read from `kind`. */
export function deploysTo(p) {
  const envs = Array.isArray(p?.environments) ? p.environments.map(String) : [];
  if (p?.deploys === false) return null;
  if (envs.length) return envs.join(", ");
  if (p?.deploys === true || p?.kind) return p?.kind === "package" ? "a package registry" : "dev";
  return null;
}

/** What the popup lists: every custom pipeline, named as in the file. The ones the CLI can run come
 *  first, in the file's order; the protected ones follow, folded into one row until it is clicked,
 *  so a repo with many protected pipelines still shows what can run. An older CLI that doesn't say
 *  what it can run lists none. */
export function sections(list) {
  const shown = list?.runner ? list.pipelines : [];
  const runnable = shown.filter((p) => p?.runnable === true);
  const locked = shown.filter((p) => p?.runnable !== true);
  return { pipelines: [...runnable, ...locked], runnable, locked };
}

/** What the runs tab shows beside its runs, from the list kept for this commit: "loading" before
 *  it is there, "error" when the tool failed to list, "none" for an older tool that doesn't say what
 *  it can run or a file without pipelines, so the tab only browses runs as before, else "shown". */
export function pipelinesPane(listed) {
  if (!listed) return "loading";
  if (listed.error) return "error";
  return sections(listed).pipelines.length ? "shown" : "none";
}

/** The rows the Pipelines section takes: each runnable one, the "N protected" row, and the protected
 *  ones themselves once it is open. */
export const pipelineRows = (v, open = false) => v.runnable.length + (v.locked.length ? 1 + (open ? v.locked.length : 0) : 0);

/** A list is still good while HEAD's commit hasn't moved: reopening on the same commit asks no one. */
export const listIsCurrent = (cached, head) => Boolean(cached && !cached.error && head && cached.head === head);

// ---- sizes: a popup opens at a fixed height, so the root needs its content's exact height ----

export const SIZE = { head: 40, row: 28, title: 28, gap: 6, pill: 22, pillGap: 4, note: 22, error: 26, pad: 8, foot: 48, label: 19, input: 28, cap: 560 };

/** How many lines pills take when they wrap in `width` px: about 7px a character and 16px of padding. */
export function pillLines(labels, width) {
  let lines = 0;
  let used = width;
  for (const l of labels) {
    const w = 16 + 7 * String(l).length;
    if (used + SIZE.pillGap + w > width) { lines++; used = w; } else used += SIZE.pillGap + w;
  }
  return lines;
}
const pillsHeight = (labels, width) => {
  const n = pillLines(labels, width);
  return n ? n * SIZE.pill + (n - 1) * SIZE.pillGap : 0;
};

/** The list's height: header, the branch row, the Pipelines section, the runs, error lines. Capped at 560px; past that the rows scroll. While the list for this commit
 *  or the runs aren't known yet, `known` is false and the popup opens at the cap: it can't grow once
 *  open, and closing it to reopen at the right size would move it under the pointer. */
export function listHeight({ pipelines = 0, runs = 0, errors = 0, repo = true, known = true }) {
  if (!repo) return SIZE.head + 2 * SIZE.note + SIZE.pad;
  if (!known) return SIZE.cap;
  let h = SIZE.head + errors * SIZE.error + SIZE.gap + SIZE.row;
  if (pipelines) h += SIZE.title + pipelines * SIZE.row;
  h += SIZE.title + (runs ? runs * SIZE.row : SIZE.note);
  return Math.min(SIZE.cap, h + SIZE.pad);
}

/** The lines above a start button: what it confirms, its warnings, an error. 18px each, 8 above. */
export const notesHeight = (lines) => (lines > 0 ? 8 + 18 * lines : 0);

/** The form's height: header, each variable's label and pills or text box, the lines above Run,
 *  and the footer with Run. With no variables, one line says so. Capped at 560px; past that the
 *  questions scroll, never the footer. */
export function formHeight(fields, notes = 0) {
  const body = fields.length
    ? fields.reduce((h, f) => h + SIZE.label + 5 + (f.options ? Math.max(SIZE.pill, pillsHeight(f.options, 312)) : SIZE.input), 0) + (fields.length - 1) * 14
    : SIZE.label;
  return Math.min(SIZE.cap, SIZE.head + 24 + body + notesHeight(notes) + SIZE.foot);
}

/** The form for a pipeline: per variable, its pills or a free value, without protected values.
 *  A default that is protected, or not among the pills, is dropped, so it must be picked. */
export function fieldsOf(pipeline) {
  return (pipeline?.variables ?? []).map((v) => {
    const refused = new Set((v.protected_values ?? []).map(String));
    const options = Array.isArray(v.allowed_values) ? v.allowed_values.map(String).filter((o) => !refused.has(o)) : null;
    let dflt = v.default == null ? null : String(v.default);
    if (dflt !== null && (refused.has(dflt) || (options && !options.includes(dflt)))) dflt = null;
    return { name: String(v.name), description: v.description ? String(v.description) : null, options, default: dflt };
  });
}

// ---- several values: one run per value ----------------------------------------------------
// A pill variable of a test pipeline can take several values, and the form then starts one run for
// each. With several such variables it starts one run per combination, up to MAX_RUNS a click.
// A pipeline that deploys takes one value per variable: its runs would all deploy to the same
// environment, where Bitbucket lets one deployment go at a time and holds the others.
// An answer is a string, or an array of strings when several values are picked.

/** The most runs one click starts. */
export const MAX_RUNS = 8;

/** The variables whose pills take several values: the ones linked with the toggle beside their name.
 *  A form starts with none linked, except a variable whose kept answer holds several values. Pipelines
 *  that deploy can link too: Bitbucket's deployment concurrency settings decide whether their deploys
 *  wait or run together. */
export const multiFor = (fields, last = {}) =>
  new Set(fields.filter((f) => f.options?.length > 1 && valuesOf(last?.[f.name]).filter((v) => f.options.includes(v)).length > 1).map((f) => f.name));

/** Whether a variable can be linked: it has two or more pills. */
export const linkable = (f) => (f?.options?.length ?? 0) > 1;

/** An answer once its variable is unlinked: its first picked value. */
export const unlinked = (field, answer) => answerOf(valuesOf(answer).slice(0, 1), field.options);

/** Whether a field takes several values: `multi` is true for every field, or a set of names. */
export const takesSeveral = (multi, f) => Boolean(f?.options) && (multi === true || (multi instanceof Set && multi.has(f.name)));

/** An answer's values: none, one, or the several picked. */
export const valuesOf = (answer) =>
  (Array.isArray(answer) ? answer : [answer]).map((v) => String(v ?? "").trim()).filter((v, i, all) => v !== "" && all.indexOf(v) === i);

/** Values back to an answer: a string for one, the pills' order for several. */
const answerOf = (values, options) => {
  const ordered = options ? options.filter((o) => values.includes(o)) : values;
  return ordered.length > 1 ? ordered : ordered[0] ?? "";
};

/** Answers to start from: the last ones given where still valid, else each default, else empty.
 *  A kept answer may be one value or several; several stay only where `multi` allows them, else
 *  the first is kept. */
export function answersFor(fields, last = {}, multi = false) {
  const out = {};
  for (const f of fields) {
    let prev = valuesOf(last?.[f.name]);
    if (f.options) prev = prev.filter((v) => f.options.includes(v));
    if (!takesSeveral(multi, f)) prev = prev.slice(0, 1);
    out[f.name] = prev.length ? answerOf(prev, f.options) : f.default ?? "";
  }
  return out;
}

/** A click on a pill: it becomes the value; where several are allowed it is added, or taken out
 *  when it was picked, but the last picked value stays. */
export function pick(field, answer, value, multi = false) {
  if (!takesSeveral(multi, field)) return value;
  const now = valuesOf(answer);
  if (!now.includes(value)) return answerOf([...now, value], field.options);
  return now.length > 1 ? answerOf(now.filter((v) => v !== value), field.options) : answer;
}

/** The variables that still need a value: no answer and no default to fall back on. */
export const missing = (fields, answers) => fields.filter((f) => !valuesOf(answers?.[f.name]).length && f.default === null).map((f) => f.name);

/** The runs the answers ask for, each with one value per variable: one per combination of picked
 *  values, in the pills' order. */
export function runsOf(fields, answers) {
  let runs = [{}];
  for (const f of fields) {
    const vals = valuesOf(answers?.[f.name]);
    const each = vals.length ? vals : [""];
    runs = runs.flatMap((r) => each.map((v) => ({ ...r, [f.name]: v })));
  }
  return runs;
}

/** A run's key, to keep its outcome by its values. */
export const runKey = (run) => JSON.stringify(Object.entries(run ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));

/** What tells a run from the others: its values of the variables that differ, as NAME=value. */
export function runLabel(fields, runs, run) {
  const differ = fields.filter((f) => new Set(runs.map((r) => r[f.name])).size > 1);
  return differ.map((f) => `${f.name}=${run[f.name]}`).join(", ");
}

/** Lines the form keeps above its button for the runs, so linking a variable doesn't push the
 *  questions: two where a variable can be linked, else none. A popup can't grow once open. */
export const runRoom = (fields) => (fields.some(linkable) ? 2 : 0);

/** The lines the runs take above the button: one per run, or one that says there are too many;
 *  with one run, a hint where several could be picked. Never fewer than the room kept for them. */
export function runNotes(fields, multi, runs, outcomes = []) {
  const n = runs.length;
  let lines;
  if (n > MAX_RUNS) lines = [{ text: `${n} runs: one click starts up to ${MAX_RUNS}`, blocked: true }];
  else if (n > 1) {
    lines = runs.map((r, i) => {
      const label = runLabel(fields, runs, r);
      const o = outcomes[runKey(r)];
      if (!o) return { text: `Run ${i + 1}: ${label}` };
      return o.ok ? { text: `✔ ${label}: started${o.numbers.length ? ` #${o.numbers.join(", #")}` : ""}`, done: true }
        : { text: `✖ ${label}: ${o.error}`, blocked: true };
    });
  } else if (!runRoom(fields)) lines = [];
  else lines = [{ text: multi?.size ? "1 run. Pick more values of a linked variable to add runs." : "Link a variable to start a run for each value you pick.", hint: true }];
  return { lines, count: Math.max(lines.length, runRoom(fields)) };
}

// ---- command lines ---------------------------------------------------------------------------
// The popup's form is the confirmation: one click on its Run or Deploy passes --yes, so the CLI
// doesn't ask again, and --no-wait, so it hands the run off and returns. One click starts one run
// per value picked, each its own call, up to MAX_RUNS. Nothing else ever passes --yes. log and stop run in tabs, where the CLI asks before a stop.

/** `<cmd> pipeline NAME --var K=V … --yes --no-wait --json`, every value shell-quoted. One run's
 *  answers: an answer with several values is refused, as runsOf splits them. */
export function pipelineLine(cmd, name, fields, answers) {
  const one = (f) => {
    const vals = valuesOf(answers?.[f.name]);
    if (vals.length > 1) throw new Error(`${f.name} has several values: start one run per value`);
    return vals[0] ?? "";
  };
  const vars = fields.map((f) => [f.name, one(f)]).filter(([, v]) => v !== "")
    .map(([k, v]) => ` --var ${quote(`${k}=${v}`)}`).join("");
  return `${cmd} pipeline ${quote(name)}${vars} --yes --no-wait --json`;
}
export const logLine = (cmd, n, follow) => `${cmd} log ${Number(n)}${follow ? " --follow" : ""}`;
export const stopLine = (cmd, n) => `${cmd} stop ${Number(n)}`;
export const statusArgs = (cmd, limit = 8) => shArgs(cmd, `status --json --limit ${Number(limit)} --all-branches`);
export const listArgs = (cmd) => shArgs(cmd, "list --json");

// ---- what a start answers ----------------------------------------------------------
// `--json` streams one compact object per line; a failure is one indented {"error": {code, message}}.

/** The JSON documents in a CLI's stdout: the whole of it when it is one, else one per line. */
export function documents(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return [];
  try { return [JSON.parse(text)]; } catch { /* NDJSON */ }
  return text.split("\n").filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

const lastLine = (text) => String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";

/** A start's outcome: { ok, started: [{ name, build_number, url }], error }. */
export function parseStart({ code, stdout, stderr }) {
  const docs = documents(stdout);
  const failed = docs.find((d) => d?.error);
  if (failed) return { ok: false, started: [], error: String(failed.error.message ?? failed.error) };
  const started = docs.filter((d) => d?.type === "started").map((d) => ({ name: d.name, build_number: d.build_number, url: d.url }));
  const summary = docs.find((d) => d?.type === "summary");
  if (summary?.ok && code === 0) return { ok: true, started, error: null };
  const bad = docs.filter((d) => d?.type === "result").map((d) => `${d.name}: ${d.result}`);
  const error = bad.length ? `Not started: ${bad.join(", ")}` : lastLine(stderr) || `exited with ${code}`;
  return { ok: false, started, error };
}

// ---- what the click confirms: the branch and commit, read locally --------------------------

/** sh arguments that print the checkout's branch, HEAD, origin's commit for the branch as of the
 *  last fetch, how far apart they are, and whether tracked files changed. Local only. */
export function gitStateArgs(dir) {
  const script = [
    `cd "$1" || exit 0`,
    `b=$(git branch --show-current)`,
    `printf 'branch=%s\\nhead=%s\\n' "$b" "$(git rev-parse --verify -q HEAD)"`,
    `o=$(git rev-parse --verify -q "refs/remotes/origin/$b") && {`,
    `  printf 'origin=%s\\n' "$o"`,
    `  set -- $(git rev-list --left-right --count "$o...HEAD")`,
    `  printf 'behind=%s\\nahead=%s\\n' "$1" "$2"`,
    `}`,
    `[ -n "$(git status --porcelain --untracked-files=no)" ] && echo dirty=1`,
    `exit 0`,
  ].join("\n");
  return ["-c", script, "_", dir];
}

export function parseGitState(stdout) {
  const kv = Object.fromEntries(String(stdout ?? "").split("\n").map((l) => l.split("=")).filter(([k, v]) => k && v !== undefined));
  return {
    branch: kv.branch || null,
    head: kv.head || null,
    origin: kv.origin || null,
    ahead: Number(kv.ahead ?? 0),
    behind: Number(kv.behind ?? 0),
    dirty: kv.dirty === "1",
  };
}

const short = (sha) => String(sha ?? "").slice(0, 7);
const commits = (n) => `${n} commit${n === 1 ? "" : "s"}`;

/** The line above the form's button, its warnings, and what blocks it. Bitbucket builds what origin
 *  has for the branch, so the line names that commit; --yes skips the CLI's own question, so the
 *  differences are said here. Only a branch origin doesn't have blocks: there is nothing to build.
 *  `env` is where the pipeline deploys, or null for a test pipeline. */
export function confirmation(state, env = null) {
  const says = (branch, sha) => (env ? `Deploys to ${env} from ${branch} at ${short(sha)}` : `Runs on ${branch} at ${short(sha)}`);
  if (!state?.branch) return { text: "No branch checked out", warnings: [], block: "Check out a pushed branch: a detached HEAD can't run." };
  if (!state.origin) {
    return { text: says(state.branch, state.head), warnings: [], block: `${state.branch} isn't on origin: push it first.` };
  }
  const warnings = [];
  // Short enough for one line of the form; the line's tooltip repeats it.
  if (state.dirty) warnings.push("Uncommitted changes aren't in the run.");
  if (state.ahead && state.behind) warnings.push(`Diverged: ${state.ahead} ahead, ${state.behind} behind origin. Runs origin's.`);
  else if (state.ahead) warnings.push(`${commits(state.ahead)} ahead of origin, not in the run.`);
  else if (state.behind) warnings.push(`${commits(state.behind)} behind origin: runs origin's newer one.`);
  return { text: says(state.branch, state.origin), warnings, block: null };
}

// ---- the start buttons ------------------------------------------------------------------------

/** What blocks a deploy on this branch, said short: the CLI's own message is in `branch_refusal`. */
export const branchBlock = (refusal, branch) => (refusal ? `Deploys only from dev and Jira-key branches, not ${branch ?? "this one"}.` : null);

/** The form's button: Deploy for a pipeline that deploys, else Run, with how many runs when more
 *  than one, such as "Run 2". "Starting…" and disabled while a start is under way, so a double click
 *  can't start more; disabled while a value is missing, something blocks the run, or the picks ask
 *  for more than MAX_RUNS. */
export const runButton = ({ busy, lacking, deploys = false, blocked = null, runs = 1, step = null }) => ({
  label: busy ? (runs > 1 && step ? `Starting ${step} of ${runs}…` : "Starting…") : `${deploys ? "Deploy" : "Run"}${runs > 1 ? ` ${runs}` : ""}`,
  enabled: !busy && !(lacking?.length) && !blocked && runs >= 1 && runs <= MAX_RUNS,
});

// ---- `<cmd> status --json` -------------------------------------------------------------------
// { repo, branch, runs: [{ build_number, state, result, status, pipeline, branch, created_on, url, … }] }

export function parseStatus(stdout) {
  const data = JSON.parse(String(stdout ?? ""));
  // runVariables: the tool gives one run's variables, so a run can unfold to show them. Older tools
  // don't say so, and their runs don't unfold.
  return { branch: data?.branch ?? null, runs: Array.isArray(data?.runs) ? data.runs : [], runVariables: data?.run_variables === true };
}

// ---- a run's variables: `<cmd> status N --variables --json` -----------------------------------

/** One run with the variables it was started with, read by the tool from a step log. Asked for when
 *  a run unfolds, never on a poll: that is a log read per run. */
export const varsArgs = (cmd, n) => shArgs(cmd, `status ${Number(n)} --variables --json`);

/** The run's variables as strings, or null while its first step has no log yet. A finished run's never
 *  change, so an object is kept for good. */
export function parseRunVars(stdout) {
  const data = JSON.parse(String(stdout ?? ""));
  if (data?.error) throw new Error(String(data.error.message ?? data.error.code ?? "failed"));
  const v = data?.run?.variables;
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [String(k), String(x ?? "")]));
}

export const varsKey = (machine, repo, n) => `${machine ?? ""}|${repo}|${Number(n)}`;

/** Adds one kept answer, dropping the oldest past `max`, so the shared state doesn't grow for ever. */
export function keepVars(kept, key, vars, max = 300) {
  const next = { ...(kept ?? {}) };
  delete next[key];
  next[key] = vars;
  const keys = Object.keys(next);
  for (const old of keys.slice(0, Math.max(0, keys.length - max))) delete next[old];
  return next;
}

/** The lines an unfolded run shows: each NAME and value, or one line saying why there are none. */
export function varLines(entry) {
  if (!entry || entry.loading) return [{ text: "Reading its log…" }];
  if (entry.error) return [{ text: entry.error, error: true }];
  if (entry.vars === null) return [{ text: "Not known yet: its first step has no log." }];
  const pairs = Object.entries(entry.vars ?? {});
  return pairs.length ? pairs.map(([name, value]) => ({ name, value })) : [{ text: "No variables." }];
}

/** How long a run took: 42s, 9m 53s, 1h 5m; empty when unknown. */
export function took(seconds) {
  const s = Math.round(Number(seconds));
  if (!Number.isFinite(s) || seconds === null || s < 0) return "";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** More runs for the runs tab, 30 at a time, up to the tool's 100. */
export const RUNS_PAGE = 30;
export const moreRuns = (limit) => Math.min(100, limit + RUNS_PAGE);

/** A run's state for its marks: running, done, stopped or failed. */
export const runState = (r) => (r?.state !== "COMPLETED" ? "running" : r.result === "SUCCESSFUL" ? "done" : r.result === "STOPPED" ? "stopped" : "failed");

/** The newest run on the branch, from runs newest first. */
/** A run's page for the browser: only an https link, so `open` never gets a path or another scheme. */
export const webUrl = (url) => (typeof url === "string" && /^https:\/\/[^\s]+$/.test(url) ? url : null);

export const latestOn = (runs, branch) => (runs ?? []).find((r) => branch && r?.branch === branch) ?? null;

/** How long ago an ISO time was: now, 5m, 3h, 2d; empty when it can't tell. */
export function ago(iso, now = Date.now()) {
  const s = (now - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "now";
  return s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
}

/** When an ISO time was, in local time: "14:32" today, "5 Dec 14:32" this year, else "5 Dec 2025".
 *  Empty when it can't tell. */
export function stamp(iso, now = Date.now()) {
  const d = new Date(Date.parse(iso));
  if (!Number.isFinite(d.getTime())) return "";
  const n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  if (d.getFullYear() !== n.getFullYear()) return `${day} ${d.getFullYear()}`;
  return d.toDateString() === n.toDateString() ? hm : `${day} ${hm}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** What hovering the chip says about a run: "#42 SUCCESSFUL, Run Tests on dev, 5m ago". */
export function describeRun(r, now = Date.now()) {
  if (!r) return "No runs on this branch yet";
  const when = ago(r.created_on, now);
  return `#${r.build_number} ${r.status ?? r.result ?? r.state}, ${r.pipeline ?? "a pipeline"} on ${r.branch ?? "?"}${when ? `, ${when === "now" ? "just now" : `${when} ago`}` : ""}`;
}

/** The chip's tooltip: the repo's name, then its latest run on the branch. */
export const chipTip = (repo, run, now = Date.now()) => `${repo}: ${describeRun(run, now)}`;

/** Whether to ask Bitbucket again: only while someone looks or something runs, and never while the
 *  window is hidden. */
export const shouldPoll = ({ visible, popup, tabsRunning, runsRunning }) => visible !== false && Boolean(popup || tabsRunning || runsRunning);

// ---- tabs ------------------------------------------------------------------------------------

// The terminal title marks a run's state, so the mod reads it from panes() without polling.
export const MARK = { running: "▶", done: "✔", failed: "✖" };

/** A pane title's state: "running", "done" or "failed", or null when it isn't one of ours. */
export function stateOf(title) {
  for (const [state, mark] of Object.entries(MARK)) if (String(title ?? "").startsWith(`${mark} `)) return state;
  return null;
}

/** The terminal's argv. It titles the terminal "▶ name", runs the line, then titles it "✔ name" or
 *  "✖ name", prints the result and waits for Enter. Enter ends the terminal with `hc kill`, which
 *  closes the tab; Ctrl+C ends it at once. */
export function argv(name, line) {
  const n = quote(name);
  const title = (mark) => `printf '\\033]0;%s %s\\007' '${mark}' ${n}`;
  const script = [
    PATH_LINE,
    title(MARK.running),
    `printf '\\033[1m▶ %s\\033[0m\\n' ${n}`,
    line,
    `status=$?`,
    `if [ "$status" -eq 0 ]; then ${title(MARK.done)}; printf '\\n\\033[32m✔ %s finished\\033[0m\\n' ${n};`,
    `else ${title(MARK.failed)}; printf '\\n\\033[31m✖ %s failed, exit %s\\033[0m\\n' ${n} "$status"; fi`,
    `printf '\\033[2mPress Enter to close this tab.\\033[0m'`,
    `read -r _`,
    // Herdr starts a shell when the program ends, so the tab would stay open: end the terminal itself.
    `if [ -n "$HC_TERMINAL_ID" ] && command -v hc >/dev/null 2>&1; then exec hc kill "$HC_TERMINAL_ID"; fi`,
  ].join("\n");
  return ["sh", "-c", script];
}

/** The key an action's tab is kept under: machine, repo and action, such as "deploy" or "log 42". */
export const tabKey = (machine, repo, action) => `${machine ?? ""}|${repo}|${action}`;
/** The key the status and list caches use. */
export const repoKey = (machine, repo) => `${machine ?? ""}|${repo}`;
