// Self-check for the tasks mod's pure helpers: node tasks/mods/tasks/test_logic.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { MAX_PANES, paneArgv, runId, splits, tabState, taskPanes, answersFor, argv, configSteps, envArgs, envNamesFor, inputsFor, parseEnv, stateOf, findArgs, fromVscode, fromWorkspace, items, parseJsonc, plan, quote, resolvePath, runKey, taskSteps, tooBigToSearch } from "./logic.mjs";

// JSON with comments and trailing commas; strings keep their slashes.
assert.deepEqual(parseJsonc(`{ // a comment
  "url": "http://x/*not a comment*/", /* block */ "list": [1, 2,], }`), { url: "http://x/*not a comment*/", list: [1, 2] });

assert.equal(resolvePath("/home/alex/acme/.workspaces", ".."), "/home/alex/acme");
assert.equal(resolvePath("/home/alex/acme/.workspaces", "/srv/app"), "/srv/app");
assert.equal(resolvePath("/home/alex/acme", "./api/../web"), "/home/alex/acme/web");

assert.ok(tooBigToSearch("/home/alex"));
assert.ok(tooBigToSearch("/Users/alex/"));
assert.ok(tooBigToSearch("/"));
assert.ok(!tooBigToSearch("/home/alex/acme"));
assert.equal(findArgs("/home/alex/acme")[0], "/home/alex/acme");

// A .code-workspace one level down, with its folder at "..", and a named second folder.
const ws = fromWorkspace("/home/alex/acme/.workspaces/acme.code-workspace", {
  folders: [{ path: ".." }, { name: "web", path: "../web" }],
  tasks: { tasks: [
    { label: "build", type: "shell", command: "make build", detail: "Builds it" },
    { label: "test", type: "shell", command: "pytest", args: ["-k", "it's"], dependsOn: "build", options: { cwd: "${workspaceFolder:web}", env: { MODE: "${env:HOME}/x", "bad-name": "1" } } },
    { label: "pick", type: "shell", command: "deploy ${input:stage}" },
    { label: "image", type: "docker-build" },
    { label: "secret", type: "shell", command: "true", hide: true },
    { label: "lint", type: "npm", script: "lint", path: "web" },
    { label: "loop", dependsOn: ["loop"] },
  ] },
  launch: { configurations: [
    { name: "API", type: "debugpy", request: "launch", module: "api", args: ["--port", "8000"], envFile: "${workspaceFolder}/.env", preLaunchTask: "build" },
    { name: "Browser", type: "chrome", request: "launch" },
  ] },
});
assert.equal(ws.ws, "/home/alex/acme");
assert.deepEqual(ws.folders, { acme: "/home/alex/acme", web: "/home/alex/acme/web" });
assert.deepEqual(items(ws).map((i) => `${i.kind}:${i.name}`), ["config:API", "config:Browser", "task:build", "task:test", "task:pick", "task:image", "task:lint", "task:loop"]);

const ctx = { ...ws, os: "linux", home: null };
assert.deepEqual(taskSteps("build", ctx), { steps: [{ cwd: "/home/alex/acme", env: [], line: "make build" }] });
const test = taskSteps("test", ctx);
assert.equal(test.steps.length, 2);
// ${env:HOME} is HOME's value on the machine the item runs on, empty when unknown or unset.
assert.deepEqual(test.steps[1], { cwd: "/home/alex/acme/web", env: [["MODE", "/x"]], line: `pytest '-k' 'it'\\''s'` });
assert.deepEqual(taskSteps("test", { ...ctx, env: { HOME: "/home/alex" } }).steps[1].env, [["MODE", "/home/alex/x"]]);
assert.match(taskSteps("pick", ctx).unsupported, /\$\{input:stage\}/);
assert.match(taskSteps("image", ctx).unsupported, /docker-build/);
assert.deepEqual(taskSteps("lint", ctx).steps[0], { cwd: "/home/alex/acme/web", env: [], line: "npm run 'lint'" });
assert.match(taskSteps("loop", ctx).unsupported, /itself/);

const api = configSteps(ws.configs[0], ctx);
assert.equal(api.steps.length, 2);
assert.deepEqual(api.steps[1], { cwd: "/home/alex/acme", env: [], envFile: "/home/alex/acme/.env", line: `py=$(ls .venv/bin/python .venv*/bin/python venv/bin/python 2>/dev/null | head -n1) && "\${py:-python3}" -m 'api' '--port' '8000'` });
assert.match(configSteps(ws.configs[0], { ...ctx, settings: { "python.defaultInterpreterPath": "${workspaceFolder}/.venv312/bin/python" } }).steps[1].line, /^'\/home\/alex\/acme\/\.venv312\/bin\/python' -m 'api'/);
// The venv lookup really runs: a folder's .venv wins over python3.
const venv = execFileSync("sh", ["-c", `cd "$(mktemp -d)" && mkdir -p .venv/bin && printf '#!/bin/sh\\necho venv "$@"\\n' > .venv/bin/python && chmod +x .venv/bin/python && ${api.steps[1].line}`]).toString();
assert.equal(venv, "venv -m api --port 8000\n");
assert.match(configSteps(ws.configs[1], ctx).unsupported, /debugger/);
assert.match(plan(items(ws)[2], ctx).steps[0].line, /make build/);

// Platform sections lay over the task.
const plat = fromVscode("/home/alex/acme", { tasks: [{ label: "open", type: "shell", command: "xdg-open .", osx: { command: "open ." } }] }, null);
assert.equal(taskSteps("open", { ...plat, os: "osx" }).steps[0].line, "open .");
assert.equal(taskSteps("open", { ...plat, os: "linux" }).steps[0].line, "xdg-open .");

assert.equal(quote("a'b"), `'a'\\''b'`);
assert.equal(runKey(null, "/home/alex/acme", { kind: "task", name: "build" }), "|/home/alex/acme|task|build");

// The argv really runs: steps in order, a failure stops the rest, the result is printed and titled.
const run = (steps) => {
  const [sh, c, script] = argv("demo", steps);
  // Without HC_TERMINAL_ID the script stops at Enter rather than ending the terminal it runs in.
  const env = { ...process.env }; delete env.HC_TERMINAL_ID;
  return execFileSync(sh, [c, script], { input: "\n", env }).toString();
};
const ok = run([{ cwd: "/tmp", env: [["GREETING", "hi there"]], line: "echo \"$GREETING\" && pwd" }, { cwd: "/", env: [], line: "echo second" }]);
assert.match(ok, /\]0;▶ demo\x07/);
assert.match(ok, /hi there\n\/(private\/)?tmp\nsecond/);
assert.match(ok, /\]0;✔ demo\x07/);
assert.match(ok, /✔ demo finished/);
assert.match(ok, /Press Enter to close this tab/);
assert.match(argv("demo", [])[2], /exec hc kill "\$HC_TERMINAL_ID"/);
const failed = run([{ cwd: "/tmp", env: [], line: "exit 3" }, { cwd: "/", env: [], line: "echo never" }]);
assert.doesNotMatch(failed, /never/);
assert.match(failed, /\]0;✖ demo\x07/);
assert.match(failed, /✖ demo failed \(exit 3\)/);

assert.equal(stateOf("▶ Check: Tests"), "running");
assert.equal(stateOf("✔ Check: Tests"), "done");
assert.equal(stateOf("✖ Check: Tests"), "failed");
assert.equal(stateOf("fish ~/acme"), null);
assert.equal(stateOf(null), null);

// Inputs: a pickString and a promptString are asked for, a command input can't be.
const dk = fromWorkspace("/home/alex/acme/.workspaces/acme.code-workspace", {
  folders: [{ path: ".." }],
  launch: {
    inputs: [{ id: "model", type: "pickString", options: ["indoor", "outdoor"], default: "indoor" }],
    configurations: [
      { name: "Docker", type: "docker", request: "launch", preLaunchTask: "run-local" },
      { name: "Script", type: "debugpy", request: "launch", program: "main.py", args: ["-c", "cfg.${input:model}.yaml"] },
      { name: "Cmd", type: "debugpy", request: "launch", program: "main.py", args: ["${command:pickFile}"] },
    ],
  },
  tasks: {
    inputs: [
      { id: "model", type: "pickString", options: ["indoor", "outdoor"], default: "outdoor" },
      { id: "tag", type: "pickString", options: [{ label: "Latest", value: "v2" }, "v1"], default: "v2" },
      { id: "runs", type: "promptString", description: "How many runs", default: "10" },
      { id: "pick", type: "command", command: "some.command" },
    ],
    tasks: [
      { label: "login", type: "shell", command: "aws sso login", options: { cwd: "${userHome}" } },
      { label: "build-local", type: "docker-build", dockerBuild: { context: "${workspaceFolder}", dockerfile: "${workspaceFolder}/Dockerfile.local", tag: "acme-${input:model}:${input:tag}", customOptions: "--secret id=s,src=${userHome}/.s.env", buildArgs: { MODEL: "${input:model}" } } },
      { label: "run-local", type: "docker-run", dependsOn: ["login", "build-local"],
        dockerRun: { containerName: "acme-${input:model}", image: "acme-${input:model}:${input:tag}", network: "host", customOptions: "--gpus=all",
          volumes: [{ localPath: "${userHome}/.aws", containerPath: "/root/.aws", permissions: "ro" }], env: { MODE: "${input:model}" } },
        python: { file: "/app/main.py" } },
      { label: "queue", type: "shell", command: "python", args: ["queue.py", "--number", "${input:runs}"] },
      { label: "picky", type: "shell", command: "echo ${input:pick}" },
    ],
  },
});
const dctx = { ...dk, os: "linux", home: "/home/alex" };
assert.equal(dk.inputs.model.default, "outdoor");
const runLocal = items(dk).find((i) => i.name === "Docker");
assert.deepEqual(inputsFor(runLocal, dctx).map((i) => i.id), ["model", "tag"]);
assert.deepEqual(inputsFor(runLocal, dctx)[1].options, [{ label: "Latest", value: "v2" }, { label: "v1", value: "v1" }]);
assert.deepEqual(answersFor(inputsFor(runLocal, dctx), { model: "indoor", tag: "gone" }), { model: "indoor", tag: "v2" });
const dsteps = plan(runLocal, { ...dctx, answers: { model: "indoor", tag: "v1" } }).steps;
assert.equal(dsteps.length, 3);
assert.deepEqual(dsteps[0], { cwd: "/home/alex", env: [], line: "aws sso login" });
assert.equal(dsteps[1].line, "docker build --file '/home/alex/acme/Dockerfile.local' --tag 'acme-indoor:v1' --build-arg 'MODEL=indoor' --secret id=s,src=/home/alex/.s.env '/home/alex/acme'");
assert.equal(dsteps[2].line, "{ docker rm -f 'acme-indoor' >/dev/null 2>&1 || true; } && docker run --rm -it --name 'acme-indoor' --network 'host' --volume '/home/alex/.aws:/root/.aws:ro' --env 'MODE=indoor' --gpus=all --entrypoint python3 'acme-indoor:v1' '/app/main.py'");
// Without answers, defaults fill in, the tasks' input winning over launch's, so the row can be checked before asking.
assert.match(plan(items(dk).find((i) => i.name === "Script"), dctx).steps[0].line, /'main\.py' '-c' 'cfg\.outdoor\.yaml'/);
assert.match(plan(items(dk).find((i) => i.name === "Cmd"), dctx).unsupported, /command:pickFile/);
assert.deepEqual(inputsFor(items(dk).find((i) => i.name === "queue"), dctx).map((i) => [i.type, i.description, i.default]), [["promptString", "How many runs", "10"]]);
assert.match(plan(items(dk).find((i) => i.name === "picky"), dctx).unsupported, /input:pick/);
assert.match(configSteps({ name: "D", type: "docker", request: "launch" }, dctx).unsupported, /preLaunchTask/);

// ${env:NAME} as in VS Code: the value on the machine the task runs on, empty when unset, wherever it
// appears. A $ the user wrote stays as written.
const ev = fromVscode("/home/alex/acme", { tasks: [
  { label: "run-aws", type: "docker-run", dockerRun: { image: "acme:dev",
    volumes: [{ localPath: "${env:HOME}${env:USERPROFILE}/.aws", containerPath: "/root/.aws", permissions: "ro" }],
    env: { CONFIG: "${env:HOME}/.config", PRICE: "$5" } } },
  { label: "copy", type: "process", command: "cp", args: ["${env:HOME}/a b", "$HOME/literal"] },
  { label: "show", type: "shell", command: "echo ${env:HOME} '${env:HOME}' $HOME", options: { cwd: "${env:HOME}/acme" } },
] }, null);
const evCtx = { ...ev, os: "linux", home: "/home/alex" };
const evItem = (name) => items(ev).find((i) => i.name === name);
assert.deepEqual(envNamesFor(evItem("run-aws"), evCtx), ["HOME", "USERPROFILE"]);
assert.deepEqual(envNamesFor(evItem("copy"), evCtx), ["HOME"]);
const withHome = { ...evCtx, env: { HOME: "/home/alex", USERPROFILE: "" } };
assert.equal(taskSteps("run-aws", withHome).steps[0].line,
  "docker run --rm -it --volume '/home/alex/.aws:/root/.aws:ro' --env 'CONFIG=/home/alex/.config' --env 'PRICE=$5' 'acme:dev'");
assert.equal(taskSteps("copy", withHome).steps[0].line, `'cp' '/home/alex/a b' '$HOME/literal'`);
assert.deepEqual(taskSteps("show", withHome).steps[0], { cwd: "/home/alex/acme", env: [], line: "echo /home/alex '/home/alex' $HOME" });
// Unset, or not read: empty, as VS Code does.
assert.match(taskSteps("run-aws", { ...evCtx, env: {} }).steps[0].line, /--volume '\/\.aws:\/root\/\.aws:ro'/);
// The values really read: printenv on this machine, here with a known HOME and no USERPROFILE.
const { USERPROFILE: _up, ...noProfile } = process.env;
const read = parseEnv(execFileSync("sh", envArgs(["HOME", "USERPROFILE"]), { env: { ...noProfile, HOME: "/home/alex" } }).toString());
assert.deepEqual(read, { HOME: "/home/alex", USERPROFILE: "" });
assert.equal(taskSteps("run-aws", { ...evCtx, env: read }).steps[0].line.includes("--volume '/home/alex/.aws:/root/.aws:ro'"), true);
assert.deepEqual(parseEnv(""), {});

// A configuration's args may be one string, as VS Code allows: it goes in as a command line.
assert.equal(configSteps({ name: "S", type: "debugpy", module: "m", args: "--port 8000 ${workspaceFolder}", python: "/usr/bin/python3" }, ctx).steps[0].line,
  "'/usr/bin/python3' -m 'm' --port 8000 /home/alex/acme");
assert.equal(configSteps({ name: "S", type: "node", program: "a.js", runtimeArgs: "--inspect" }, ctx).steps[0].line, "'node' --inspect 'a.js'");

// ---- several processes: one pane each ----
const par = fromVscode("/home/alex/acme", {
  tasks: [
    { label: "api", type: "shell", command: "serve api", isBackground: true },
    { label: "web", type: "shell", command: "serve web", isBackground: true },
    { label: "worker", type: "shell", command: "run worker" },
    { label: "jobs", type: "shell", command: "run jobs" },
    { label: "gen", type: "shell", command: "make gen" },
    { label: "all", dependsOn: ["api", "web"] },
    { label: "all-explicit", dependsOn: ["api", "web", "worker"], dependsOrder: "parallel" },
    { label: "in-order", dependsOn: ["gen", "worker"], dependsOrder: "sequence" },
    { label: "then-check", dependsOn: ["gen", "worker"], command: "make check", type: "shell" },
    { label: "one-dep", dependsOn: "gen", command: "make it", type: "shell" },
    { label: "nested", dependsOn: ["all", "jobs"] },
    { label: "via-one", dependsOn: "all" },
    { label: "shared", dependsOn: ["gen", "then-check"] },
    { label: "five", dependsOn: ["api", "web", "worker", "jobs", "gen"] },
    { label: "bad", dependsOn: ["gen", "missing"] },
  ],
}, {
  configurations: [
    { name: "App", type: "node", program: "app.js", preLaunchTask: "all" },
    { name: "Tool", type: "node", program: "tool.js", preLaunchTask: "gen" },
    { name: "Box", type: "docker", request: "launch", preLaunchTask: "all" },
  ],
  compounds: [
    { name: "Both", configurations: ["App", "Tool"] },
    { name: "Prepared", configurations: ["Tool", { name: "Tool" }], preLaunchTask: "gen" },
    { name: "Broken", configurations: ["Nope"] },
  ],
});
const pctx = { ...par, os: "linux", home: null };
const item = (kind, name) => items(par).find((i) => i.kind === kind && i.name === name);
const shape = (p) => p.panes.map((x) => `${x.name}${x.waits.length ? `<${x.waits.join(",")}` : ""}${x.background ? "~" : ""}`);
assert.deepEqual(items(par).filter((i) => i.kind === "compound").map((i) => i.name), ["Both", "Prepared", "Broken"]);

// One process stays one pane, exactly as before: the steps in order, named after the item.
const single = plan(item("task", "gen"), pctx);
assert.deepEqual([single.panes.length, single.panes[0].name, single.note], [1, "gen", null]);
assert.deepEqual(single.panes[0].steps, single.steps);
assert.equal(plan(item("task", "one-dep"), pctx).panes.length, 1); // one dependency: in order, one pane
assert.deepEqual(plan(item("task", "one-dep"), pctx).steps.map((x) => x.line), ["make gen", "make it"]);
assert.equal(plan(item("task", "in-order"), pctx).panes.length, 1); // sequence: one pane, in order
assert.deepEqual(plan(item("task", "in-order"), pctx).steps.map((x) => x.line), ["make gen", "run worker"]);

// Parallel dependsOn, the default and the explicit kind: a pane per dependency.
assert.deepEqual(shape(plan(item("task", "all"), pctx)), ["api~", "web~"]);
assert.deepEqual(shape(plan(item("task", "all-explicit"), pctx)), ["api~", "web~", "worker"]);
// The task's own command gets a pane that waits for the others.
const then = plan(item("task", "then-check"), pctx);
assert.deepEqual(shape(then), ["gen", "worker", "then-check<0,1"]);
assert.equal(then.panes[2].waitNames, "gen, worker");
// Nested dependencies follow the same rules, and a single dependency that splits keeps its panes.
assert.deepEqual(shape(plan(item("task", "nested"), pctx)), ["api~", "web~", "jobs"]);
assert.deepEqual(shape(plan(item("task", "via-one"), pctx)), ["api~", "web~"]);
// Two dependencies may share one without counting as a loop.
assert.deepEqual(shape(plan(item("task", "shared"), pctx)), ["gen", "gen", "worker", "then-check<1,2"]);
assert.deepEqual(taskSteps("shared", pctx).steps.map((x) => x.line), ["make gen", "make gen", "run worker", "make check"]);
// Background panes aren't waited for: VS Code waits for a ready signal the mod can't see.
assert.deepEqual(taskPanes("all", pctx).done, []);
assert.ok(plan(item("task", "bad"), pctx).unsupported.includes("missing"));

// Past four panes: one pane, in order, and the note says so.
assert.equal(MAX_PANES, 4);
const five = plan(item("task", "five"), pctx);
assert.equal(five.panes.length, 1);
assert.deepEqual(five.steps.map((x) => x.line), ["serve api", "serve web", "run worker", "run jobs", "make gen"]);
assert.match(five.note, /5 parts .* past 4 they run in one pane/);

// Launch: a preLaunchTask that splits, then the program in a pane that waits for what isn't background.
assert.deepEqual(shape(plan(item("config", "App"), pctx)), ["api~", "web~", "App"]);
assert.equal(plan(item("config", "Tool"), pctx).panes.length, 1);
assert.deepEqual(shape(plan(item("config", "Box"), pctx)), ["api~", "web~"]); // Docker: only its preLaunchTask
// Compounds: each configuration in its own pane; a compound's preLaunchTask runs first.
assert.deepEqual(shape(plan(item("compound", "Both"), pctx)), ["api~", "web~", "App", "Tool"]);
assert.deepEqual(shape(plan(item("compound", "Prepared"), pctx)), ["gen", "Tool<0", "Tool<0"]);
assert.match(plan(item("compound", "Broken"), pctx).unsupported, /no configuration called "Nope"/);

// A background task inside a sequence: VS Code moves on once it's ready, so it gets its own pane,
// started once the steps before it ended well, and the sequence goes on.
const seq = fromVscode("/home/alex/acme", { tasks: [
  { label: "db", type: "shell", command: "db up" },
  { label: "migrate", type: "shell", command: "db migrate" },
  { label: "api", type: "shell", command: "serve api", isBackground: true },
  { label: "web", type: "shell", command: "serve web", isBackground: true },
  { label: "boot", type: "shell", command: "serve boot", isBackground: true, dependsOn: "migrate" },
  { label: "stack", dependsOn: ["db", "migrate", "api", "web"], dependsOrder: "sequence" },
  { label: "api-only", dependsOn: ["db", "migrate", "api"], dependsOrder: "sequence" },
  { label: "api-first", dependsOn: ["api", "db"], dependsOrder: "sequence" },
  { label: "api-then", dependsOn: ["db", "api", "migrate"], dependsOrder: "sequence", type: "shell", command: "make seed" },
  { label: "one-server", dependsOn: "api", type: "shell", command: "make check" },
  { label: "nested-bg", dependsOn: ["db", "boot"], dependsOrder: "sequence" },
  { label: "plain-seq", dependsOn: ["db", "migrate"], dependsOrder: "sequence" },
  { label: "wide", dependsOn: ["db", "api", "web", "boot", "api"], dependsOrder: "sequence" },
] });
const sctx = { ...seq, os: "linux", home: null };
const splan = (name) => plan({ kind: "task", name, cfg: seq.tasks.find((t) => t.label === name) }, sctx);
const sshape = (p) => p.panes.map((x) => `${x.name}[${x.steps.map((st) => st.mark ? `#${st.mark}` : st.line).join(";")}]${x.waits.length ? `<${x.waits.map((w) => typeof w === "number" ? w : `${w.pane}.${w.mark}`).join(",")}` : ""}`);
assert.deepEqual(sshape(splan("stack")), ["stack[db up;db migrate;#1]", "api[serve api]<0.1", "web[serve web]<0.1"]);
assert.equal(splan("stack").panes[1].waitNames, "migrate");
assert.deepEqual(sshape(splan("api-only")), ["api-only[db up;db migrate;#1]", "api[serve api]<0.1"]);
assert.deepEqual(sshape(splan("api-first")), ["api-first[db up]", "api[serve api]"]); // first in line: at once
assert.deepEqual(sshape(splan("api-then")), ["api-then[db up;#1;db migrate;make seed]", "api[serve api]<0.1"]);
assert.deepEqual(sshape(splan("one-server")), ["one-server[make check]", "api[serve api]"]);
assert.deepEqual(sshape(splan("nested-bg")), ["nested-bg[db up;#1]", "boot[db migrate;serve boot]<0.1"]);
assert.deepEqual(sshape(splan("plain-seq")), ["plain-seq[db up;db migrate]"]); // no background task: one pane, as before
assert.equal(splan("wide").panes.length, 1); // five panes: past the cap, one pane in order
// In a compound or behind a parallel parent, the marks move along with their pane.
const host = fromVscode("/home/alex/acme", { tasks: [...seq.tasks, { label: "both", dependsOn: ["migrate", "api-only"] }] });
const hplan = plan({ kind: "task", name: "both", cfg: null }, { ...host, os: "linux", home: null });
assert.deepEqual(sshape(hplan), ["migrate[db migrate]", "api-only[db up;db migrate;#1]", "api[serve api]<1.1"]);

// A mark's pane failing before the mark: the waiting pane stops waiting and doesn't run.
{
  const t2 = execFileSync("mktemp", ["-d"]).toString().trim();
  const go = (pane, index) => {
    const [sh, c, script] = paneArgv(pane, index, "m1", 2);
    const env = { ...process.env, TMPDIR: t2 }; delete env.HC_TERMINAL_ID;
    return execFileSync(sh, [c, script], { input: "\n", env }).toString();
  };
  const st = (line) => ({ cwd: t2, env: [], line });
  assert.match(go({ name: "lane", steps: [st("true"), { mark: 1 }, st("echo after")], waits: [] }, 0), /after[\s\S]*lane finished/);
  assert.equal(execFileSync("cat", [`${t2}/herdr-tasks/m1/0.1`]).toString(), "0");
  assert.match(go({ name: "srv", steps: [st("echo served")], waits: [{ pane: 0, mark: 1, after: "x" }], waitNames: "x" }, 1), /served/);
  const t3 = execFileSync("mktemp", ["-d"]).toString().trim();
  const go3 = (pane, index) => {
    const [sh, c, script] = paneArgv(pane, index, "m2", 2);
    const env = { ...process.env, TMPDIR: t3 }; delete env.HC_TERMINAL_ID;
    return execFileSync(sh, [c, script], { input: "\n", env }).toString();
  };
  assert.match(go3({ name: "lane", steps: [st("false"), { mark: 1 }], waits: [] }, 0), /lane failed/);
  assert.match(go3({ name: "srv", steps: [st("echo served")], waits: [{ pane: 0, mark: 1, after: "x" }] }, 1), /Not run/);
}

// The splits: two side by side, three as one and two stacked, four as a grid.
assert.deepEqual(splits(1), []);
assert.deepEqual(splits(2), [{ from: 0, direction: "right" }]);
assert.deepEqual(splits(3), [{ from: 0, direction: "right" }, { from: 1, direction: "down" }]);
assert.deepEqual(splits(4), [{ from: 0, direction: "right" }, { from: 0, direction: "down" }, { from: 1, direction: "down" }]);

// The item's state from its panes' titles.
assert.equal(tabState([]), null);
assert.equal(tabState(["▶ api", "✔ gen"]), "running");
assert.equal(tabState(["▶ api", "✖ gen"]), "failed");
assert.equal(tabState(["✔ api", "✔ gen"]), "done");
assert.equal(tabState(["zsh", "✔ gen"]), "running"); // a title not ours yet counts as running

// The pane scripts, run for real with harmless steps: a pane writes its status, a waiting pane runs
// only once the ones it waits for ended well.
assert.equal(runId("1700/ab;c"), "1700abc");
const tmp = execFileSync("mktemp", ["-d"]).toString().trim();
const runPane = (pane, index) => {
  const [sh, c, script] = paneArgv(pane, index, "t1", 3);
  const env = { ...process.env, TMPDIR: tmp }; delete env.HC_TERMINAL_ID;
  return execFileSync(sh, [c, script], { input: "\n", env }).toString();
};
const step = (line) => ({ cwd: tmp, env: [], line });
assert.match(runPane({ name: "ok", steps: [step("true")], waits: [] }, 0), /ok finished/);
assert.match(runPane({ name: "no", steps: [step("false")], waits: [] }, 1), /no failed, exit 1/);
assert.match(runPane({ name: "after", steps: [step("echo ran")], waits: [0], waitNames: "ok" }, 2), /Waiting for ok[\s\S]*ran[\s\S]*after finished/);
const skipped = runPane({ name: "after", steps: [step("echo ran")], waits: [0, 1] }, 2);
assert.match(skipped, /Not run: a pane it waits for failed/);
assert.doesNotMatch(skipped, /\nran\n/);
assert.equal(execFileSync("cat", [`${tmp}/herdr-tasks/t1/0`, `${tmp}/herdr-tasks/t1/1`]).toString(), "01");
assert.match(paneArgv({ name: "x", steps: [], waits: [] }, 0, "t1", 2)[2], /exec hc kill "\$HC_TERMINAL_ID"/);

console.log("ok");
