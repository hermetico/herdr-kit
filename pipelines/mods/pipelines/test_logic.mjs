// Self-check for the pipelines mod's pure helpers: node pipelines/mods/pipelines/test_logic.mjs
// Fixture JSON only: nothing here runs the CLI or reaches Bitbucket.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answersFor, ago, argv, chipTip, commandOf, confirmation, deployLine, describeRun, documents, fieldsOf, formHeight, gitStateArgs, latestOn,
  lineArgs, listArgs, listHeight, listIsCurrent, locateArgs, logLine, missing, parseGitState, parseList, parseLocate, parsePlan, parseStart,
  parseStatus, pillLines, pipelineLine, pipelineRows, planHeight, planLine, quote, runButton, runState, sections, shouldPoll, startButton, stateOf, statusArgs,
  stopLine, tabKey,
} from "./logic.mjs";

// The shape `<cmd> list --json` prints, with the fields that say what `pipeline` can run.
const LIST = JSON.stringify([{
  source: "shop: origin/dev:bitbucket-pipelines.yml",
  pipelines: [
    { number: 1, name: "deploy-dev", kind: "dev", runnable: true, protected: false, reason: null, allowed_by_config: false,
      variables: [
        { name: "SERVICE_MODEL", protected_values: [], default: "alpha", allowed_values: ["alpha", "beta"] },
        { name: "REGION", protected_values: [], default: "eu", allowed_values: ["eu", "us"] },
      ] },
    { number: 2, name: "deploy-stg", kind: null, runnable: false, protected: true, reason: "its name says stg", allowed_by_config: false, variables: [] },
    { number: 3, name: "Run Tests", kind: null, runnable: true, protected: false, reason: null, allowed_by_config: false,
      variables: [
        { name: "ENV", protected_values: ["stg", "prod"], default: "prod", allowed_values: ["dev", "stg", "prod", "qa"] },
        { name: "VERSION", protected_values: [], default: "1.10" },
        { name: "NOTE", protected_values: [], description: "Shown in the build" },
      ] },
  ],
}]);

const list = parseList(LIST);
assert.equal(list.runner, true);
assert.deepEqual(list.pipelines.map((p) => p.name), ["deploy-dev", "deploy-stg", "Run Tests"]);
assert.deepEqual(list.models, ["alpha", "beta"]);

// An older CLI without the runner fields: no pipeline list, the models still come through.
const old = parseList(JSON.stringify([{ source: "x", pipelines: [{ number: 1, name: "deploy-dev", kind: "dev", variables: [{ name: "SERVICE_MODEL", default: "a", allowed_values: ["a", "b"] }] }] }]));
assert.equal(old.runner, false);
assert.deepEqual(old.models, ["a", "b"]);
assert.throws(() => parseList("not json"));

// The Deploy to DEV row only with a dev pipeline; the dev pipelines then stay out of the Pipelines list.
assert.deepEqual(sections(list).deploy, true);
// What can run comes first; the protected ones follow, folded into one row.
assert.deepEqual(sections(list).pipelines.map((p) => p.name), ["Run Tests", "deploy-stg"]);
assert.deepEqual(sections(list).runnable.map((p) => p.name), ["Run Tests"]);
assert.deepEqual(sections(list).locked.map((p) => p.name), ["deploy-stg"]);
const testsOnly = parseList(JSON.stringify([{ source: "x", pipelines: [{ number: 1, name: "Run Tests", kind: null, runnable: true, protected: false, reason: null, allowed_by_config: false, variables: [] }] }]));
assert.deepEqual(sections(testsOnly), { deploy: false, pipelines: testsOnly.pipelines, runnable: testsOnly.pipelines, locked: [] });
assert.deepEqual(sections(old), { deploy: true, pipelines: [], runnable: [], locked: [] }); // an older CLI: the row, no Pipelines section
assert.deepEqual(sections(null), { deploy: false, pipelines: [], runnable: [], locked: [] }); // not listed yet
// A repo with many protected pipelines: the runnable ones in the file's order, then the rest.
const pipe = (name, runnable, kind = null) => ({ number: 0, name, kind, runnable, protected: !runnable, reason: runnable ? null : "protected", allowed_by_config: false, variables: [] });
const many = parseList(JSON.stringify([{ source: "x", pipelines: [
  pipe("deploy-dev", true, "dev"), pipe("deploy-stg", false), pipe("gamma", true), pipe("deploy-prod", false), pipe("alpha", true), pipe("beta-stg", false),
] }]));
const mv = sections(many);
assert.deepEqual(mv.pipelines.map((p) => p.name), ["gamma", "alpha", "deploy-stg", "deploy-prod", "beta-stg"]);
assert.equal(pipelineRows(mv), 3); // gamma, alpha and "3 protected"
assert.equal(pipelineRows(mv, true), 6);
assert.equal(pipelineRows(sections(testsOnly), true), 1); // nothing protected: no folded row
assert.equal(pipelineRows(sections(null)), 0);

// The list is asked for again only when HEAD's commit moved, or after an error.
assert.equal(listIsCurrent({ head: "abc", error: null }, "abc"), true);
assert.equal(listIsCurrent({ head: "abc", error: null }, "def"), false);
assert.equal(listIsCurrent({ head: "abc", error: "list: failed" }, "abc"), false);
assert.equal(listIsCurrent(null, "abc"), false);
assert.equal(listIsCurrent({ head: null }, null), false); // a repo without commits: no cache

// Heights from content: header 40, rows and section titles 28, 8 below; capped at 560.
// One pipeline and eight runs, no Deploy row: 40 + 28 + 28 + 28 + 8 * 28 + 8.
assert.equal(listHeight({ pipelines: 1, runs: 8 }), 356);
assert.equal(listHeight({ deploy: true, models: ["alpha", "beta", "gamma"], pipelines: 3, runs: 4 }), 40 + 6 + 28 + 26 + 28 + 84 + 28 + 112 + 8);
assert.equal(listHeight({ runs: 0 }), 40 + 28 + 22 + 8); // "No runs yet." under its title
assert.equal(listHeight({ errors: 2, runs: 1 }), 40 + 52 + 28 + 28 + 8);
assert.equal(listHeight({ pipelines: 20, runs: 8 }), 560);
assert.equal(listHeight({ repo: false }), 40 + 44 + 8);
// Before the runs and this commit's list are kept, the popup opens at the cap: it can't grow later.
assert.equal(listHeight({ known: false, runs: 0 }), 560);
assert.equal(listHeight({ known: false, repo: false }), 40 + 44 + 8);
assert.equal(pillLines(["alpha", "beta", "gamma"], 280), 1);
assert.equal(pillLines(Array(12).fill("linux/amd64"), 280), 6);
assert.equal(pillLines([], 280), 0);

// The form: header 40, padding 24, the questions with 19px labels as measured live, footer 48 with Run, always.
assert.equal(formHeight([]), 40 + 24 + 19 + 48); // no variables: one line, and still the Run footer
assert.equal(formHeight([{ name: "LEVEL", options: null, default: "strict" }]), 40 + 24 + 19 + 5 + 28 + 48);
assert.equal(formHeight([{ name: "ENV", options: ["dev", "qa"] }, { name: "NOTE", options: null }]), 40 + 24 + (19 + 5 + 22) + 14 + (19 + 5 + 28) + 48);
assert.equal(formHeight(Array(20).fill({ name: "X", options: null })), 560);
// The commit line and its warnings sit above Run: 8 above them, 18 a line.
assert.equal(formHeight([], 2), 40 + 24 + 19 + 8 + 36 + 48);
// The plan view: a row per run, one line while it loads, the notes, the footer.
assert.equal(planHeight(2, 1), 40 + 8 + 56 + 8 + 18 + 48);
assert.equal(planHeight(0, 0), 40 + 8 + 22 + 48);
assert.equal(planHeight(30, 3), 560);

// The form leaves protected values out, and drops a protected default so it must be picked.
const fields = fieldsOf(list.pipelines[2]);
assert.deepEqual(fields, [
  { name: "ENV", description: null, options: ["dev", "qa"], default: null },
  { name: "VERSION", description: null, options: null, default: "1.10" },
  { name: "NOTE", description: "Shown in the build", options: null, default: null },
]);
const first = answersFor(fields);
assert.deepEqual(first, { ENV: "", VERSION: "1.10", NOTE: "" });
assert.deepEqual(missing(fields, first), ["ENV", "NOTE"]);
// The last answers come back where still allowed; a value no longer offered does not.
assert.deepEqual(answersFor(fields, { ENV: "qa", NOTE: "hi" }), { ENV: "qa", VERSION: "1.10", NOTE: "hi" });
assert.deepEqual(answersFor(fields, { ENV: "prod" }).ENV, "");
assert.deepEqual(missing(fields, { ENV: "qa", VERSION: "", NOTE: " x " }), []); // an empty VERSION falls back on its default

// Command lines: every value shell-quoted, never --yes.
const cmd = commandOf(undefined);
assert.equal(cmd, "deploy");
assert.equal(commandOf("  bbp "), "bbp");
// The form's Run and the plan's Start pass --yes --no-wait --json: the click is the confirmation.
assert.equal(pipelineLine(cmd, "Run Tests", fields, { ENV: "qa", VERSION: "1.10", NOTE: "it's $HOME; echo x" }),
  `deploy pipeline 'Run Tests' --var 'ENV=qa' --var 'VERSION=1.10' --var 'NOTE=it'\\''s $HOME; echo x' --yes --no-wait --json`);
assert.equal(pipelineLine(cmd, "lint", [], {}), "deploy pipeline 'lint' --yes --no-wait --json");
// The plan starts nothing: a dry run, never --yes.
assert.equal(planLine("bbp", []), "bbp run . --dry-run --json");
assert.equal(planLine("bbp", ["alpha", "beta"]), "bbp run . --dry-run --json --model 'alpha' --model 'beta'");
assert.ok(!/--yes/.test(planLine("bbp", ["a"])));
assert.equal(deployLine("bbp", ["alpha"]), "bbp run . --yes --no-wait --json --model 'alpha'");
assert.equal(logLine(cmd, 42, true), "deploy log 42 --follow");
assert.equal(logLine(cmd, "42; echo x", false), "deploy log NaN"); // a build number is only ever a number
// stop and log keep their tabs, where the CLI asks before a stop: never --yes.
assert.equal(stopLine(cmd, 7), "deploy stop 7");
assert.deepEqual(statusArgs(cmd, 6), ["-c", 'PATH="$HOME/.local/bin:$PATH"; deploy status --json --limit 6 --all-branches']);
assert.deepEqual(listArgs("bbp"), ["-c", 'PATH="$HOME/.local/bin:$PATH"; bbp list --json']);
assert.deepEqual(lineArgs("bbp pipeline 'lint' --yes --no-wait --json"), ["-c", `PATH="$HOME/.local/bin:$PATH"; bbp pipeline 'lint' --yes --no-wait --json`]);

// What a start answers: NDJSON events, or one indented error document.
const startedOut = [
  JSON.stringify({ type: "plan", branch: "dev", runs: [{ stage: 1, repo: "acme/shop", name: "shop", pipeline: "lint", variables: {}, skip: null }] }),
  JSON.stringify({ type: "started", repo: "acme/shop", name: "shop", build_number: 45, url: "https://bitbucket.org/acme/shop/pipelines/results/45" }),
  JSON.stringify({ type: "summary", ok: true, deployed: true, branch: "dev", runs: [{ name: "shop", build_number: 45 }] }),
].join("\n");
assert.equal(documents(startedOut).length, 3);
assert.deepEqual(parseStart({ code: 0, stdout: startedOut, stderr: "" }),
  { ok: true, started: [{ name: "shop", build_number: 45, url: "https://bitbucket.org/acme/shop/pipelines/results/45" }], error: null });
const errorDoc = JSON.stringify({ error: { code: "usage", message: "Refusing shop: ENV is set to prod, a protected value." } }, null, 2);
assert.deepEqual(parseStart({ code: 2, stdout: errorDoc, stderr: "" }), { ok: false, started: [], error: "Refusing shop: ENV is set to prod, a protected value." });
const notStarted = [
  JSON.stringify({ type: "plan", branch: "dev", runs: [] }),
  JSON.stringify({ type: "result", name: "shop", build_number: null, result: "ERROR" }),
  JSON.stringify({ type: "summary", ok: false, runs: [] }),
].join("\n");
assert.equal(parseStart({ code: 1, stdout: notStarted, stderr: "" }).error, "Not started: shop: ERROR");
assert.equal(parseStart({ code: 127, stdout: "", stderr: "sh: deploy: not found\n" }).error, "sh: deploy: not found");

// The DEV deploy's plan from `run . --dry-run --json`: each run, and how many would start.
const planOut = [
  JSON.stringify({ type: "plan", branch: "dev", runs: [
    { stage: 1, repo: "acme/shop", name: "shop [alpha]", pipeline: "deploy-dev", variables: { REGION: "eu", SERVICE_MODEL: "alpha" }, skip: null },
    { stage: 1, repo: "acme/shop", name: "shop [beta]", pipeline: "deploy-dev", variables: { SERVICE_MODEL: "beta" }, skip: "deployed #42" },
  ] }),
  JSON.stringify({ type: "summary", ok: true, deployed: false }),
].join("\n");
assert.deepEqual(parsePlan({ code: 0, stdout: planOut, stderr: "" }), {
  branch: "dev",
  runs: [
    { name: "shop [alpha]", pipeline: "deploy-dev", model: "alpha", skip: null },
    { name: "shop [beta]", pipeline: "deploy-dev", model: "beta", skip: "deployed #42" },
  ],
  count: 1,
  error: null,
});
assert.deepEqual(parsePlan({ code: 2, stdout: JSON.stringify({ error: { code: "usage", message: "Refusing branch 'main'" } }, null, 2), stderr: "" }), { error: "Refusing branch 'main'" });
assert.deepEqual(parsePlan({ code: 4, stdout: "", stderr: "fetch failed\n" }), { error: "fetch failed" });

// The buttons: busy says Starting… and can't be clicked twice; Start 0 runs can't be clicked.
assert.deepEqual(runButton({ busy: false, lacking: [] }), { label: "Run", enabled: true });
assert.deepEqual(runButton({ busy: false, lacking: ["ENV"] }), { label: "Run", enabled: false });
assert.deepEqual(runButton({ busy: true, lacking: [] }), { label: "Starting…", enabled: false });
assert.deepEqual(startButton({ busy: false, loading: false, count: 2 }), { label: "Start 2 runs", enabled: true });
assert.deepEqual(startButton({ busy: false, loading: false, count: 1 }), { label: "Start 1 run", enabled: true });
assert.deepEqual(startButton({ busy: false, loading: false, count: 0 }), { label: "Start 0 runs", enabled: false });
assert.deepEqual(startButton({ busy: false, loading: true, count: 3 }), { label: "Start 3 runs", enabled: false });
assert.deepEqual(startButton({ busy: true, loading: false, count: 3 }), { label: "Starting…", enabled: false });

// What the click confirms, from fixture git states.
const A = "a".repeat(40), B = "b".repeat(40);
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: A, ahead: 0, behind: 0, dirty: false }), { text: "Runs on dev at aaaaaaa", warnings: [] });
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: A, ahead: 0, behind: 0, dirty: true }).warnings, ["Uncommitted changes here aren't part of the run."]);
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: B, ahead: 2, behind: 0, dirty: false }),
  { text: "Runs on dev at bbbbbbb", warnings: ["2 commits ahead of origin, not pushed: the run won't include them."] });
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: B, ahead: 1, behind: 0, dirty: false }).warnings, ["1 commit ahead of origin, not pushed: the run won't include it."]);
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: B, ahead: 0, behind: 1, dirty: false }).warnings, ["1 commit behind origin: the run builds origin's newer commit."]);
assert.match(confirmation({ branch: "dev", head: A, origin: B, ahead: 1, behind: 3, dirty: false }).warnings[0], /1 commit ahead, 3 commits behind/);
assert.deepEqual(confirmation({ branch: "AB-1-x", head: A, origin: null, ahead: 0, behind: 0, dirty: false }),
  { text: "Runs on AB-1-x at aaaaaaa", warnings: ["AB-1-x isn't pushed: Bitbucket only runs what origin has."] });
assert.equal(confirmation({ branch: null }).text, "No branch checked out");

// `<cmd> status --json`: the newest run on the branch marks the chip.
const STATUS = JSON.stringify({
  repo: "acme/shop", branch: "dev",
  runs: [
    { build_number: 44, state: "IN_PROGRESS", result: null, status: "RUNNING", pipeline: "lint", branch: "feature-x", created_on: "2026-01-02T11:58:00Z" },
    { build_number: 43, state: "COMPLETED", result: "FAILED", status: "FAILED", pipeline: "Run Tests", branch: "dev", created_on: "2026-01-02T11:55:00Z" },
    { build_number: 42, state: "COMPLETED", result: "SUCCESSFUL", status: "SUCCESSFUL", pipeline: "deploy-dev", branch: "dev", created_on: "2026-01-02T09:00:00Z" },
    { build_number: 41, state: "COMPLETED", result: "STOPPED", status: "STOPPED", pipeline: "lint", branch: "dev", created_on: "2026-01-01T09:00:00Z" },
  ],
});
const status = parseStatus(STATUS);
assert.equal(status.branch, "dev");
assert.deepEqual(status.runs.map(runState), ["running", "failed", "done", "stopped"]);
assert.equal(latestOn(status.runs, "dev").build_number, 43);
assert.equal(latestOn(status.runs, "feature-x").build_number, 44);
assert.equal(latestOn(status.runs, "main"), null);
assert.equal(latestOn(status.runs, null), null);
const now = Date.parse("2026-01-02T12:00:00Z");
assert.deepEqual(["2026-01-02T11:59:30Z", "2026-01-02T11:55:00Z", "2026-01-02T09:00:00Z", "2025-12-30T12:00:00Z", "bad"].map((t) => ago(t, now)), ["now", "5m", "3h", "3d", ""]);
assert.equal(describeRun(status.runs[1], now), "#43 FAILED, Run Tests on dev, 5m ago");
assert.equal(describeRun(null, now), "No runs on this branch yet");
// The chip shows no repo name; its tooltip does.
assert.equal(chipTip("shop", status.runs[1], now), "shop: #43 FAILED, Run Tests on dev, 5m ago");
assert.equal(chipTip("shop", null, now), "shop: No runs on this branch yet");

// Polling: only while someone looks or something runs, and never while the window is hidden.
assert.equal(shouldPoll({ visible: true, popup: false, tabsRunning: false, runsRunning: false }), false);
assert.equal(shouldPoll({ visible: true, popup: true }), true);
assert.equal(shouldPoll({ visible: undefined, runsRunning: true }), true);
assert.equal(shouldPoll({ visible: false, popup: true, tabsRunning: true, runsRunning: true }), false);

// The tab script: its title marks the state, and Enter closes the tab.
assert.equal(stateOf("▶ Run Tests"), "running");
assert.equal(stateOf("✔ Run Tests"), "done");
assert.equal(stateOf("✖ deploy"), "failed");
assert.equal(stateOf("zsh"), null);
const [sh, flag, script] = argv("Run Tests", "deploy pipeline 'Run Tests'");
assert.equal(sh, "sh");
assert.equal(flag, "-c");
assert.match(script, /^PATH="\$HOME\/\.local\/bin:\$PATH"\n/);
assert.match(script, /\ndeploy pipeline 'Run Tests'\nstatus=\$\?\n/);
// The script really runs: a stand-in command, then the result line; Enter is answered by stdin.
// Without HC_TERMINAL_ID, so its last line can't close the terminal running this test.
const { HC_TERMINAL_ID: _own, ...safeEnv } = process.env;
const out = execFileSync("sh", ["-c", script.replace("deploy pipeline 'Run Tests'", "echo ran; false")], { input: "\n", env: safeEnv }).toString();
assert.match(out, /ran\n/);
assert.match(out, /✖ Run Tests failed, exit 1/);
assert.equal(tabKey(null, "/home/alex/shop", "log 42"), "|/home/alex/shop|log 42");
assert.equal(quote("a'b"), `'a'\\''b'`);

// The repo lookup really runs: the nearest bitbucket-pipelines.yml from the folder up to the git root.
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pipelines-")));
const bin = join(tmp, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "fake-cli"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
const repo = join(tmp, "shop");
mkdirSync(join(repo, "api", "src"), { recursive: true });
execFileSync("git", ["init", "-q", "-b", "dev", repo]);
writeFileSync(join(repo, "bitbucket-pipelines.yml"), "pipelines: {}\n");
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: tmp, GIT_CONFIG_GLOBAL: "/dev/null" };
const locate = (cmdName, dir) => parseLocate(execFileSync("sh", locateArgs(cmdName, dir), { env }).toString());
assert.deepEqual(locate("fake-cli", join(repo, "api", "src")), { repo, branch: "dev", head: null }); // no commit yet
execFileSync("git", ["-C", repo, "add", "."], { env: gitEnv });
execFileSync("git", ["-C", repo, "commit", "-q", "-m", "first"], { env: gitEnv });
const head = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"]).toString().trim();
assert.deepEqual(locate("fake-cli", join(repo, "api", "src")), { repo, branch: "dev", head });
assert.deepEqual(locate("fake-cli --flag", repo), { repo, branch: "dev", head });
assert.equal(locate("not-installed-cli", repo), null); // the command isn't on PATH there
// The file above the git root does not count: the repo's own root bounds the search.
const inner = join(tmp, "outer", "inner");
mkdirSync(inner, { recursive: true });
writeFileSync(join(tmp, "outer", "bitbucket-pipelines.yml"), "pipelines: {}\n");
execFileSync("git", ["init", "-q", inner]);
assert.equal(locate("fake-cli", inner), null);
assert.equal(locate("fake-cli", join(tmp, "outer")), null); // not a git repo
// The CLI in ~/.local/bin is found even when PATH lacks it.
mkdirSync(join(tmp, ".local", "bin"), { recursive: true });
writeFileSync(join(tmp, ".local", "bin", "local-cli"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
assert.deepEqual(locate("local-cli", repo), { repo, branch: "dev", head });
assert.equal(parseLocate(""), null);

// The git state really reads: a clone of a local bare repo, then dirty, ahead, behind and unpushed.
const origin = join(tmp, "origin.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "dev", origin], { env: gitEnv });
const work = join(tmp, "work");
execFileSync("git", ["clone", "-q", origin, work], { env: gitEnv, stdio: ["ignore", "ignore", "ignore"] }); // an empty repo: git warns
const g = (...args) => execFileSync("git", ["-C", work, ...args], { env: gitEnv }).toString().trim();
const commit = (name) => { writeFileSync(join(work, name), name); g("add", name); g("commit", "-q", "-m", name); };
const state = () => parseGitState(execFileSync("sh", gitStateArgs(work), { env: gitEnv }).toString());
commit("a");
g("push", "-q", "origin", "dev");
const pushed = g("rev-parse", "HEAD");
assert.deepEqual(state(), { branch: "dev", head: pushed, origin: pushed, ahead: 0, behind: 0, dirty: false });
assert.deepEqual(confirmation(state()), { text: `Runs on dev at ${pushed.slice(0, 7)}`, warnings: [] });
writeFileSync(join(work, "a"), "changed");
assert.equal(state().dirty, true);
g("checkout", "-q", "--", "a");
commit("b");
assert.deepEqual([state().ahead, state().behind], [1, 0]);
g("push", "-q", "origin", "dev");
g("reset", "-q", "--hard", "HEAD~1");
assert.deepEqual([state().ahead, state().behind], [0, 1]);
g("checkout", "-q", "-b", "AB-2-new");
assert.equal(state().origin, null);
assert.match(confirmation(state()).warnings[0], /AB-2-new isn't pushed/);

console.log("ok");
