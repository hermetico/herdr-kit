// Pure helpers for the tasks mod: no herdr or gpui imports, so `node test_logic.mjs` can load them.
// They turn VS Code's tasks.json, launch.json and .code-workspace files into shell steps.

// JSON with line and block comments and trailing commas, as VS Code writes it. Throws on bad JSON.
export function parseJsonc(text) {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") { out += next ?? ""; i += 2; continue; }
      if (c === '"') inString = false;
      i++;
    } else if (c === '"') { inString = true; out += c; i++; }
    else if (c === "/" && next === "/") { while (i < text.length && text[i] !== "\n") i++; }
    else if (c === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else { out += c; i++; }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export const baseName = (path) => path.replace(/\/+$/, "").split("/").pop();
export const parentOf = (path) => {
  const p = path.replace(/\/+$/, "");
  const i = p.lastIndexOf("/");
  return i > 0 ? p.slice(0, i) : i === 0 && p.length > 1 ? "/" : null;
};

/** A folder written in a .code-workspace file, made absolute against the file's own folder. */
export function resolvePath(base, rel) {
  const out = [];
  for (const part of (rel.startsWith("/") ? rel : `${base}/${rel}`).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/** Home folders and anything above them are never searched for .code-workspace files: too big. */
export const tooBigToSearch = (dir) => /^(\/|\/home|\/Users|\/home\/[^/]+|\/Users\/[^/]+|\/root)\/?$/.test(dir);

/** find's arguments for the .code-workspace files in a folder and one level down. */
export const findArgs = (dir) => [dir, "-maxdepth", "2", "-type", "f", "-name", "*.code-workspace", "-not", "-path", "*/node_modules/*"];

/** What a source file holds, as { ws, folders, tasks, configs }. `vscode` sources pass the two
 *  parsed files; `.code-workspace` sources pass the parsed workspace and the file's path. */
export function fromVscode(root, tasksJson, launchJson) {
  return {
    ws: root,
    folders: {},
    tasks: Array.isArray(tasksJson?.tasks) ? tasksJson.tasks : [],
    configs: Array.isArray(launchJson?.configurations) ? launchJson.configurations : [],
    compounds: Array.isArray(launchJson?.compounds) ? launchJson.compounds : [],
    inputs: inputsOf(tasksJson?.inputs, launchJson?.inputs),
  };
}

/** The `inputs` of tasks and launch, by id. The tasks' own come first when both define one. */
function inputsOf(...lists) {
  const out = {};
  for (const list of lists) for (const i of Array.isArray(list) ? list : []) if (i?.id && !(i.id in out)) out[i.id] = i;
  return out;
}

export function fromWorkspace(path, data) {
  const base = parentOf(path) ?? "/";
  const list = Array.isArray(data?.folders) && data.folders.length ? data.folders : [{ path: "." }];
  const folders = {};
  for (const f of list) {
    const abs = resolvePath(base, String(f?.path ?? "."));
    folders[f?.name ?? baseName(abs)] = abs;
  }
  return {
    ws: resolvePath(base, String(list[0]?.path ?? ".")),
    folders,
    tasks: Array.isArray(data?.tasks?.tasks) ? data.tasks.tasks : [],
    configs: Array.isArray(data?.launch?.configurations) ? data.launch.configurations : [],
    compounds: Array.isArray(data?.launch?.compounds) ? data.launch.compounds : [],
    inputs: inputsOf(data?.tasks?.inputs, data?.launch?.inputs),
    settings: data?.settings && typeof data.settings === "object" ? data.settings : {},
  };
}

/** The rows a source offers: launch configurations, then compounds, then tasks without `hide`. */
export function items(src) {
  const configs = src.configs.map((cfg) => ({ kind: "config", name: String(cfg?.name ?? "unnamed"), detail: null, cfg }));
  const compounds = (src.compounds ?? []).filter((c) => c && !c.presentation?.hidden)
    .map((cfg) => ({ kind: "compound", name: String(cfg.name ?? "unnamed"), detail: null, cfg }));
  const tasks = src.tasks.filter((t) => t && !t.hide).map((cfg) => ({ kind: "task", name: String(cfg.label ?? "unnamed"), detail: cfg.detail ?? null, cfg }));
  return [...configs, ...compounds, ...tasks];
}

/** A compound's configurations by name: an entry is a name, or { name, folder }. */
const compoundConfigs = (compound, ctx) => [].concat(compound?.configurations ?? [])
  .map((c) => (typeof c === "string" ? c : c?.name)).map((n) => ({ name: String(n), cfg: ctx.configs.find((x) => x?.name === n) ?? null }));

// ---- turning an item into shell steps ----------------------------------------------------------
// A step is { cwd, env: [[name, value]], envFile, line }. Steps run in order; the first failure stops them.

/** A single-quoted sh word. */
export const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const words = (list) => (list ?? []).map(quote).join(" ");
const valueOf = (a) => (a && typeof a === "object" ? a.value : a);

// Variables only VS Code can answer: a command, the open editor. Inputs the mod can ask for itself.
const ASKS = /\$\{(input|command|file|selectedText|lineNumber|relativeFile|fileBasename|fileDirname|cwd|config|defaultBuildTask)[^}]*\}/g;
const ASKABLE = new Set(["pickString", "promptString"]);
/** The first variable in `v` the mod can't fill, or null. An input it can ask for is fine. */
const asker = (ctx) => (v) => {
  if (typeof v !== "string") return null;
  for (const m of v.matchAll(ASKS)) {
    const id = m[0].match(/^\$\{input:([^}]+)\}$/)?.[1];
    if (!id || !ASKABLE.has(ctx.inputs?.[id]?.type)) return m[0];
  }
  return null;
};
/** Every string inside a value, however deep. */
const strings = (v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);

/** An input's options as { label, value }. */
export const optionsOf = (input) => (Array.isArray(input?.options) ? input.options : [])
  .map((o) => (o && typeof o === "object" ? { label: String(o.label ?? o.value), value: String(o.value) } : { label: String(o), value: String(o) }));

/** Every string an item's steps use, its dependsOn and preLaunchTask included, in order. */
function itemStrings(item, ctx) {
  const out = [];
  const seen = new Set();
  const visit = (task) => {
    if (!task || seen.has(task)) return;
    seen.add(task);
    for (const dep of [].concat(task.dependsOn ?? [])) visit(ctx.tasks.find((t) => t?.label === (typeof dep === "string" ? dep : dep?.label ?? dep?.task)));
    if (task.preLaunchTask) visit(ctx.tasks.find((t) => t?.label === task.preLaunchTask));
    const { dependsOn: _d, preLaunchTask: _p, configurations: _c, ...own } = task;
    out.push(...strings(own));
  };
  if (item.kind === "compound") {
    if (item.cfg?.preLaunchTask) visit(ctx.tasks.find((t) => t?.label === item.cfg.preLaunchTask));
    for (const c of compoundConfigs(item.cfg, ctx)) visit(c.cfg);
  } else visit(item.cfg);
  return out;
}

/** The inputs an item asks for, in the order its steps first use them, its dependsOn and
 *  preLaunchTask included. Each is { id, type, description, options, default }. */
export function inputsFor(item, ctx) {
  const ids = [];
  for (const str of itemStrings(item, ctx)) for (const m of str.matchAll(/\$\{input:([^}]+)\}/g)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids.map((id) => ctx.inputs?.[id]).filter((i) => ASKABLE.has(i?.type))
    .map((i) => ({ id: i.id, type: i.type, description: i.description ?? i.id, options: optionsOf(i), default: i.default == null ? "" : String(i.default), password: i.password === true }));
}

/** Answers for an item's inputs: the last ones given where they're still valid, else each default. */
export function answersFor(inputs, last = {}) {
  const out = {};
  for (const i of inputs) {
    const prev = last?.[i.id];
    const ok = typeof prev === "string" && (i.type !== "pickString" || i.options.some((o) => o.value === prev));
    out[i.id] = ok ? prev : i.type === "pickString" && !i.options.some((o) => o.value === i.default) ? i.options[0]?.value ?? "" : i.default;
  }
  return out;
}

// ${env:NAME} is a value, as in VS Code: the variable's value on the machine the item runs on, empty
// when unset. The mod reads the ones an item names just before it runs, and the resolver puts them in
// like any other value, so quote() keeps them whole and a $ the user wrote stays literal.
const ENV_REF = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** The environment variables an item names with ${env:NAME}, its dependsOn and preLaunchTask included. */
export function envNamesFor(item, ctx) {
  const names = [];
  for (const str of itemStrings(item, ctx)) for (const m of str.matchAll(ENV_REF)) if (!names.includes(m[1])) names.push(m[1]);
  return names;
}

/** sh arguments that print each name's value from the environment, NAME=value, NUL-separated. */
export const envArgs = (names) => ["-c", `for n; do printf '%s=%s\\0' "$n" "$(printenv "$n")"; done`, "_", ...names];

/** envArgs' output as { NAME: value }; an unset variable has an empty value. */
export const parseEnv = (stdout) => Object.fromEntries(String(stdout ?? "").split("\0").filter((l) => l.includes("="))
  .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

/** Replaces the variables a shell can't: ${workspaceFolder} and friends, ${input:id} with its
 *  answer, else its default, and ${env:NAME} with ctx.env's value, else nothing. */
export function resolver(ctx) {
  return (v) => {
    if (typeof v !== "string") return v;
    return v
      .replace(/\$\{input:([^}]+)\}/g, (m, id) => ctx.answers?.[id] ?? (ctx.inputs?.[id]?.default != null ? String(ctx.inputs[id].default) : m))
      .replace(/\$\{workspaceFolder:([^}]+)\}/g, (m, n) => ctx.folders[n] ?? m)
      .replace(/\$\{workspace(Folder|Root)\}/g, ctx.ws)
      .replace(/\$\{workspaceFolderBasename\}/g, baseName(ctx.ws))
      .replace(/\$\{userHome\}/g, ctx.home ?? "${userHome}")
      .replace(/\$\{(pathSeparator|\/)\}/g, "/")
      .replace(ENV_REF, (_m, name) => ctx.env?.[name] ?? "");
  };
}

/** The task with its platform's section (osx, linux) laid over it. */
function forPlatform(task, os) {
  const o = task?.[os];
  if (!o) return task;
  return {
    ...task, ...o,
    options: { ...(task.options ?? {}), ...(o.options ?? {}), env: { ...(task.options?.env ?? {}), ...(o.options?.env ?? {}) } },
  };
}

// Only names a shell can export: anything else would break the step's command line.
const envOf = (env, r) => Object.entries(env ?? {}).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)).map(([k, v]) => [k, r(String(v))]);
const unsupported = (why) => ({ unsupported: why });

const depName = (dep) => (typeof dep === "string" ? dep : dep?.label ?? dep?.task);

/** Steps for a task, its dependsOn first, or { unsupported }. `ownOnly` leaves its dependsOn out. */
export function taskSteps(label, ctx, seen = new Set(), ownOnly = false) {
  const raw = ctx.tasks.find((t) => t?.label === label);
  if (!raw) return unsupported(`no task called "${label}"`);
  if (seen.has(label)) return unsupported(`"${label}" depends on itself`);
  seen.add(label);
  const task = forPlatform(raw, ctx.os);
  const r = resolver(ctx);
  const steps = [];
  for (const dep of ownOnly ? [] : [].concat(task.dependsOn ?? [])) {
    // `seen` is the path down to here: two tasks may share a dependency without a loop.
    const d = taskSteps(depName(dep), ctx, new Set(seen));
    if (d.unsupported) return d;
    steps.push(...d.steps);
  }
  const type = task.type ?? "process";
  const command = valueOf(task.command);
  const args = (task.args ?? []).map(valueOf);
  const { dependsOn: _d, ...own } = task;
  const ask = strings(own).map(asker(ctx)).find(Boolean);
  if (ask) return unsupported(`uses ${ask}, which only VS Code can answer`);
  const cwd = r(task.options?.cwd) || ctx.ws;
  const env = envOf(task.options?.env, r);
  if (type === "docker-build") {
    const b = task.dockerBuild ?? {};
    if (!b.tag && !b.context) return unsupported("docker-build without dockerBuild");
    const line = ["docker build",
      b.dockerfile ? `--file ${quote(r(b.dockerfile))}` : "",
      b.tag ? `--tag ${quote(r(b.tag))}` : "",
      b.target ? `--target ${quote(r(b.target))}` : "",
      b.platform ? `--platform ${quote(r(b.platform))}` : "",
      b.pull ? "--pull" : "",
      ...Object.entries(b.buildArgs ?? {}).map(([k, v]) => `--build-arg ${quote(`${k}=${r(String(v))}`)}`),
      ...Object.entries(b.labels ?? {}).filter(([k]) => k !== "includeDefaults").map(([k, v]) => `--label ${quote(`${k}=${r(String(v))}`)}`),
      b.customOptions ? r(String(b.customOptions)) : "",
      quote(r(b.context ?? "${workspaceFolder}"))].filter(Boolean).join(" ");
    steps.push({ cwd, env, line });
  } else if (type === "docker-run") {
    const d = task.dockerRun ?? {};
    if (!d.image) return unsupported("docker-run without an image");
    const name = d.containerName ? r(d.containerName) : null;
    // VS Code's debug mode starts the Python file through its debugger; here it runs plainly.
    const py = task.python ?? {};
    const entry = !d.command && (py.file || py.module) ? ["--entrypoint python3", quote(r(d.image)), py.module ? `-m ${quote(r(py.module))}` : quote(r(py.file)), words((py.args ?? []).map(r))] : [quote(r(d.image)), d.command ? r(String(d.command)) : ""];
    const line = [
      // A container left from an earlier run would hold the name.
      ...(name ? [`{ docker rm -f ${quote(name)} >/dev/null 2>&1 || true; } &&`] : []),
      "docker run --rm -it",
      name ? `--name ${quote(name)}` : "",
      d.network ? `--network ${quote(r(d.network))}` : "",
      ...(d.ports ?? []).map((p) => `--publish ${quote(`${p.hostPort ? `${p.hostPort}:` : ""}${p.containerPort}${p.protocol ? `/${p.protocol}` : ""}`)}`),
      ...(d.volumes ?? []).map((v) => `--volume ${quote(`${r(v.localPath)}:${r(v.containerPath)}${v.permissions === "ro" ? ":ro" : ""}`)}`),
      ...(d.envFiles ?? []).map((f) => `--env-file ${quote(r(f))}`),
      ...Object.entries(d.env ?? {}).map(([k, v]) => `--env ${quote(`${k}=${r(String(v))}`)}`),
      d.customOptions ? r(String(d.customOptions)) : "",
      ...entry].filter(Boolean).join(" ");
    steps.push({ cwd, env, line });
  } else if (type === "npm") {
    if (!task.script) return unsupported("npm task without a script");
    steps.push({ cwd: task.path ? resolvePath(ctx.ws, r(task.path)) : cwd, env, line: `npm run ${quote(task.script)}` });
  } else if (type === "shell" || type === "process") {
    if (command) {
      // A shell task's command is a command line; a process task's is one program.
      const head = type === "shell" ? r(String(command)) : quote(r(String(command)));
      steps.push({ cwd, env, line: `${head} ${words(args.map(r))}`.trim() });
    } else if (!steps.length) {
      return unsupported("task without a command");
    }
  } else {
    return unsupported(`"${type}" tasks need a VS Code extension`);
  }
  return { steps };
}

/** A configuration's `args`: a list, each word quoted, or one string, which VS Code passes to the
 *  shell as a command line, so it goes in as written. */
const argWords = (a, r) => (Array.isArray(a) ? words(a.map(r)) : typeof a === "string" ? r(a) : "");

/** Steps for a launch configuration (run without a debugger), its preLaunchTask first, or { unsupported }. */
export function configSteps(cfg, ctx) {
  const r = resolver(ctx);
  const type = cfg?.type ?? "";
  const { preLaunchTask: _p, ...own } = cfg ?? {};
  const ask = strings(own).map(asker(ctx)).find(Boolean);
  if (ask) return unsupported(`uses ${ask}, which only VS Code can answer`);
  const before = [];
  if (cfg.preLaunchTask) {
    const pre = taskSteps(cfg.preLaunchTask, ctx);
    if (pre.unsupported) return unsupported(`preLaunchTask: ${pre.unsupported}`);
    before.push(...pre.steps);
  }
  const cwd = r(cfg.cwd) || ctx.ws;
  const env = envOf(cfg.env, r);
  const envFile = cfg.envFile ? r(cfg.envFile) : null;
  let line;
  // A Docker launch only attaches VS Code's debugger to what its preLaunchTask starts: run that task.
  if (type === "docker") {
    if (!before.length) return unsupported("docker configuration without a preLaunchTask");
    return { steps: before };
  }
  if (type === "node-terminal") {
    if (!cfg.command) return unsupported("node-terminal without a command");
    line = r(cfg.command);
  } else if (type === "node" || type === "pwa-node") {
    if (!cfg.program && !cfg.runtimeArgs) return unsupported("node without a program");
    line = [quote(r(cfg.runtimeExecutable) || "node"), argWords(cfg.runtimeArgs, r), cfg.program ? quote(r(cfg.program)) : "", argWords(cfg.args, r)].filter(Boolean).join(" ");
  } else if (type === "python" || type === "debugpy") {
    const target = cfg.module ? `-m ${quote(r(cfg.module))}` : cfg.program ? quote(r(cfg.program)) : null;
    if (!target) return unsupported("python without a program or module");
    // VS Code runs the interpreter picked for the folder: here the configuration's `python`, the
    // workspace's python.defaultInterpreterPath, else a venv in the folder, else python3.
    const chosen = r(cfg.python) || r(ctx.settings?.["python.defaultInterpreterPath"]);
    const py = chosen ? quote(chosen) : `"\${py:-python3}"`;
    line = [chosen ? "" : `py=$(ls .venv/bin/python .venv*/bin/python venv/bin/python 2>/dev/null | head -n1) &&`, py, target, argWords(cfg.args, r)].filter(Boolean).join(" ");
  } else {
    return unsupported(`"${type || "unknown"}" configurations need VS Code's debugger`);
  }
  return { steps: [...before, { cwd, env, envFile, line }] };
}

// ---- panes: what runs side by side --------------------------------------------------------------
// A pane is { name, steps, waits, background }: its steps run in order, after the panes in `waits`
// ended well. A wait is a pane's index, or { pane, mark, after } for a point inside that pane: the
// pane reaches it once the steps before it, the task `after`, ended well. A step { mark } is that point. Parallel dependsOn, VS Code's default, gives each dependency its own pane, and a
// compound each configuration. A task's own command, or a configuration's, after dependencies that
// split into several panes gets a pane of its own that waits for them: VS Code runs it once they
// finished, or once a background one says it's ready, which the mod can't see, so it doesn't wait for
// background panes. dependsOrder "sequence" keeps one pane, in order, as do one dependency that is a
// single pane and everything past MAX_PANES.

/** The most panes an item's tab splits into. */
export const MAX_PANES = 4;

const one = (name, steps, background = false) => ({ panes: [{ name, steps, waits: [], background }], done: background ? [] : [0] });

/** A wait moved along by `at` panes. */
const shift = (w, at) => (typeof w === "number" ? w + at : { ...w, pane: w.pane + at });

/** Adds `sub`'s panes after `panes`, its waits moved along, and returns its done panes moved along. */
function append(panes, sub, waitFirst = []) {
  const at = panes.length;
  for (const p of sub.panes) panes.push({ ...p, waits: p.waits.length ? p.waits.map((w) => shift(w, at)) : [...waitFirst] });
  return sub.done.map((i) => i + at);
}

const isBackground = (label, ctx) => {
  const raw = ctx.tasks.find((t) => t?.label === label);
  return Boolean(raw && forPlatform(raw, ctx.os).isBackground === true);
};

/** A sequence with background tasks in it: VS Code moves past a background task once it is ready,
 *  so each one gets its own pane, started when the sequence reaches it, and the sequence goes on in
 *  its own pane at once, as the mod can't see the ready signal. The other tasks run in order in the
 *  first pane, with the task's own command last. null when no dependency is a background task, so
 *  the sequence keeps one pane, as before. */
function sequencePanes(label, task, deps, ctx, seen) {
  if (!deps.some((d) => isBackground(depName(d), ctx))) return null;
  const lane = [];
  const servers = [];
  let marks = 0, last = null;
  for (const dep of deps) {
    const name = depName(dep);
    if (isBackground(name, ctx)) {
      const sub = taskPanes(name, ctx, new Set([...seen, label]));
      if (sub.unsupported) return sub;
      // Started once the steps before it ended well: a mark in the first pane, or at once.
      let at = [];
      // Two background tasks in a row share the mark: nothing ran between them.
      if (lane.length) {
        if (!lane[lane.length - 1].mark) lane.push({ mark: ++marks });
        at = [{ pane: 0, mark: marks, after: last }];
      }
      servers.push({ sub, at });
      continue;
    }
    const s = taskSteps(name, ctx, new Set([...seen, label]));
    if (s.unsupported) return s;
    lane.push(...s.steps);
    last = name;
  }
  const own = taskSteps(label, ctx, new Set(seen), true);
  if (own.unsupported && own.unsupported !== "task without a command") return own;
  if (!own.unsupported) lane.push(...own.steps);
  const panes = lane.some((x) => !x.mark) ? [{ name: label, steps: lane, waits: [], background: task.isBackground === true }] : [];
  for (const { sub, at } of servers) append(panes, sub, panes.length ? at : []);
  return { panes, done: panes.length && panes[0].name === label && task.isBackground !== true ? [0] : [] };
}

/** A task's panes and the ones it is done with, or { unsupported }. */
export function taskPanes(label, ctx, seen = new Set()) {
  const raw = ctx.tasks.find((t) => t?.label === label);
  if (!raw) return unsupported(`no task called "${label}"`);
  if (seen.has(label)) return unsupported(`"${label}" depends on itself`);
  const task = forPlatform(raw, ctx.os);
  const deps = [].concat(task.dependsOn ?? []);
  const background = task.isBackground === true;
  const flat = () => {
    const s = taskSteps(label, ctx, new Set(seen));
    return s.unsupported ? s : one(label, s.steps, background);
  };
  if (!deps.length) return flat();
  const ownCommand = !taskSteps(label, ctx, new Set(seen), true).unsupported;
  // A sequence, or one background dependency before the task's own command: in order, with each
  // background task in a pane of its own.
  if ((deps.length > 1 && task.dependsOrder === "sequence") || (deps.length === 1 && ownCommand && isBackground(depName(deps[0]), ctx))) {
    return sequencePanes(label, task, deps, ctx, seen) ?? flat();
  }
  const subs = [];
  for (const dep of deps) {
    const sub = taskPanes(depName(dep), ctx, new Set([...seen, label]));
    if (sub.unsupported) return sub;
    subs.push(sub);
  }
  if (subs.length === 1 && subs[0].panes.length === 1) return flat();
  const own = taskSteps(label, ctx, new Set(seen), true);
  const panes = [];
  const done = subs.flatMap((sub) => append(panes, sub));
  if (own.unsupported) return own.unsupported === "task without a command" ? { panes, done } : own;
  panes.push({ name: label, steps: own.steps, waits: done, background });
  return { panes, done: background ? [] : [panes.length - 1] };
}

/** A configuration's panes: its preLaunchTask's, then its own program, or { unsupported }. */
function configPanes(cfg, ctx) {
  const name = String(cfg?.name ?? "unnamed");
  const pre = cfg?.preLaunchTask ? taskPanes(cfg.preLaunchTask, ctx) : null;
  if (!pre || pre.unsupported || pre.panes.length === 1) {
    const s = configSteps(cfg, ctx);
    return s.unsupported ? s : one(name, s.steps);
  }
  const own = configSteps({ ...cfg, preLaunchTask: undefined }, ctx);
  // A Docker launch only attaches VS Code's debugger to what its preLaunchTask starts.
  if (cfg.type === "docker") return pre;
  if (own.unsupported) return own;
  const panes = [];
  const done = append(panes, pre);
  panes.push({ name, steps: own.steps, waits: done, background: false });
  return { panes, done: [panes.length - 1] };
}

/** A compound's panes: its preLaunchTask's, then each configuration's, which wait for it. */
function compoundPanes(compound, ctx) {
  const panes = [];
  let first = [];
  if (compound?.preLaunchTask) {
    const pre = taskPanes(compound.preLaunchTask, ctx);
    if (pre.unsupported) return unsupported(`preLaunchTask: ${pre.unsupported}`);
    first = append(panes, pre);
  }
  const list = compoundConfigs(compound, ctx);
  if (!list.length) return unsupported("compound without configurations");
  for (const c of list) {
    if (!c.cfg) return unsupported(`no configuration called "${c.name}"`);
    const sub = configPanes(c.cfg, ctx);
    if (sub.unsupported) return unsupported(`${c.name}: ${sub.unsupported}`);
    append(panes, sub, first);
  }
  return { panes, done: [] };
}

/** Every step of an item in one pane, in order: an item of one pane, and the fallback past MAX_PANES. */
function flatSteps(item, ctx) {
  if (item.kind === "task") return taskSteps(item.name, ctx);
  if (item.kind === "config") return configSteps(item.cfg, ctx);
  const steps = [];
  if (item.cfg?.preLaunchTask) {
    const pre = taskSteps(item.cfg.preLaunchTask, ctx);
    if (pre.unsupported) return unsupported(`preLaunchTask: ${pre.unsupported}`);
    steps.push(...pre.steps);
  }
  for (const c of compoundConfigs(item.cfg, ctx)) {
    if (!c.cfg) return unsupported(`no configuration called "${c.name}"`);
    const s = configSteps(c.cfg, ctx);
    if (s.unsupported) return unsupported(`${c.name}: ${s.unsupported}`);
    steps.push(...s.steps);
  }
  return { steps };
}

/** An item's plan: { steps, panes, note }, or { unsupported }. `steps` are all of them in order;
 *  `panes` has one pane for an item that runs one process, as before. Past MAX_PANES the item runs
 *  in one pane, in order, and `note` says so. */
export function plan(item, ctx) {
  const flat = flatSteps(item, ctx);
  if (flat.unsupported) return flat;
  const split = item.kind === "task" ? taskPanes(item.name, ctx) : item.kind === "config" ? configPanes(item.cfg, ctx) : compoundPanes(item.cfg, ctx);
  if (split.unsupported) return split;
  const single = { steps: flat.steps, panes: [{ name: item.name, steps: flat.steps, waits: [], background: false }], note: null };
  if (split.panes.length <= 1) return single;
  if (split.panes.length > MAX_PANES) {
    return { ...single, note: `${split.panes.length} parts run side by side in VS Code; past ${MAX_PANES} they run in one pane, one after another` };
  }
  const named = (w) => (typeof w === "number" ? split.panes[w].name : w.after);
  const panes = split.panes.map((p) => (p.waits.length ? { ...p, waitNames: p.waits.map(named).join(", ") } : p));
  return { steps: flat.steps, panes, note: null };
}

/** How a tab of n panes is split, in order: each split names the pane it splits by its index and the
 *  new pane takes the next index. Two side by side; three as one on the left and two stacked on the
 *  right; four as a grid. */
export function splits(n) {
  if (n === 2) return [{ from: 0, direction: "right" }];
  if (n === 3) return [{ from: 0, direction: "right" }, { from: 1, direction: "down" }];
  if (n === 4) return [{ from: 0, direction: "right" }, { from: 0, direction: "down" }, { from: 1, direction: "down" }];
  return [];
}

/** The item's state from its panes' titles: failed when any pane failed, so a failure shows even
 *  while others still run; else running while any runs; else finished. null when it has none. */
export function tabState(titles) {
  const states = titles.map((t) => stateOf(t) ?? "running");
  if (!states.length) return null;
  return states.includes("failed") ? "failed" : states.includes("running") ? "running" : "done";
}

// The terminal title marks a run's state, so the mod can read it from panes() without polling.
export const MARK = { running: "▶", done: "✔", failed: "✖" };

/** A pane title's state: "running", "done" or "failed", or null when it isn't one of ours. */
export function stateOf(title) {
  for (const [state, mark] of Object.entries(MARK)) if (String(title ?? "").startsWith(`${mark} `)) return state;
  return null;
}

/** One step as a shell line: its folder, env file and variables, then its command. */
const stepLine = (s) => [
  `cd ${quote(s.cwd)}`,
  ...(s.envFile ? [`set -a`, `. ${quote(s.envFile)}`, `set +a`] : []),
  ...s.env.map(([k, v]) => `export ${k}=${quote(v)}`),
  s.line,
].join(" && ");

/** Sets the terminal's title to the mark and the quoted name, which the mod reads back. */
const titleLine = (mark, quotedName) => `printf '\\033]0;%s %s\\007' '${mark}' ${quotedName}`;

/** The terminal's argv. It titles the terminal "▶ name" and runs the steps, stopping at the first
 *  failure. Then it prints the result, titles the terminal "✔ name" or "✖ name", and waits for Enter
 *  before closing, so the output stays readable. Enter ends the terminal with `hc kill`, which closes
 *  the tab. Ctrl+C ends it at once and closes the tab. */
export function argv(name, steps, note = null) {
  const n = quote(name);
  const title = (mark) => titleLine(mark, n);
  const script = [
    title(MARK.running),
    `printf '\\033[1m▶ %s\\033[0m\\n' ${n}`,
    ...(note ? [`printf '\\033[2m%s\\033[0m\\n' ${quote(note)}`] : []),
    `${steps.map((s) => `(${stepLine(s)})`).join(" && ")}`,
    `status=$?`,
    `if [ "$status" -eq 0 ]; then ${title(MARK.done)}; printf '\\n\\033[32m✔ %s finished\\033[0m\\n' ${n};`,
    `else ${title(MARK.failed)}; printf '\\n\\033[31m✖ %s failed (exit %s)\\033[0m\\n' ${n} "$status"; fi`,
    `printf '\\033[2mPress Enter to close this tab.\\033[0m'`,
    `read -r _`,
    // Herdr starts a shell when the program ends, so the tab would stay open: end the terminal itself.
    `if [ -n "$HC_TERMINAL_ID" ] && command -v hc >/dev/null 2>&1; then exec hc kill "$HC_TERMINAL_ID"; fi`,
  ].join("\n");
  return ["sh", "-c", script];
}

/** A pane's argv in an item of several panes: as argv, titled with the pane's name, and it first
 *  waits for the panes in `waits` to end. Each pane writes its exit status to a file named by its
 *  index in `dir`, the run's own folder, so the waiting ones know. When one it waits for failed, it
 *  doesn't run, as VS Code doesn't. Enter closes the pane; the last one closes the tab. */
export function paneArgv(pane, index, id, total) {
  const n = quote(pane.name);
  const title = (mark) => titleLine(mark, n);
  const d = `"$d"`;
  // A wait's file, and the file that says its pane ended: a mark never comes when the steps before
  // it failed, so a waiting pane also stops waiting when that pane ends.
  const files = pane.waits.map((w) => (typeof w === "number" ? [`${w}`, `${w}`] : [`${w.pane}.${w.mark}`, `${w.pane}`]));
  const script = [
    `d="\${TMPDIR:-/tmp}/herdr-tasks/${runId(id)}"`,
    `mkdir -p ${d}`,
    title(MARK.running),
    `printf '\\033[1m▶ %s\\033[0m  \\033[2m%s of %s\\033[0m\\n' ${n} ${index + 1} ${total}`,
    `bad=`,
    ...(files.length ? [
      `printf '\\033[2mWaiting for %s to finish\\033[0m\\n' ${quote(pane.waitNames ?? `${files.length} other panes`)}`,
      ...files.map(([f, end]) => `while [ ! -f "$d/${f}" ] && [ ! -f "$d/${end}" ]; do sleep 1; done; [ "$(cat "$d/${f}" 2>/dev/null)" = 0 ] || bad=1`),
    ] : []),
    `if [ -n "$bad" ]; then printf '\\n\\033[31mNot run: a pane it waits for failed.\\033[0m\\n'; status=1;`,
    `else ${pane.steps.map((s) => (s.mark ? `printf 0 > "$d/${index}.${s.mark}"` : `(${stepLine(s)})`)).join(" && ")}; status=$?; fi`,
    `printf %s "$status" > "$d/${index}"`,
    `if [ "$status" -eq 0 ]; then ${title(MARK.done)}; printf '\\n\\033[32m✔ %s finished\\033[0m\\n' ${n};`,
    `else ${title(MARK.failed)}; printf '\\n\\033[31m✖ %s failed, exit %s\\033[0m\\n' ${n} "$status"; fi`,
    `printf '\\033[2mPress Enter to close this pane.\\033[0m'`,
    `read -r _`,
    `if [ -n "$HC_TERMINAL_ID" ] && command -v hc >/dev/null 2>&1; then exec hc kill "$HC_TERMINAL_ID"; fi`,
  ].join("\n");
  return ["sh", "-c", script];
}

/** A run's id as it goes in a folder name: letters, digits, - and _ only. Its panes keep their exit
 *  statuses in $TMPDIR/herdr-tasks/ID on the machine they run on. */
export const runId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "") || "run";

/** The key a running item is kept under: machine, workspace folder, kind and name. */
export const runKey = (machine, ws, item) => `${machine ?? ""}|${ws}|${item.kind}|${item.name}`;
