// Self-check for the pipelines mod's pure helpers: node pipelines/mods/pipelines/test_logic.mjs
// Fixture JSON only: nothing here runs the CLI or reaches Bitbucket.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answersFor, ago, argv, branchBlock, chipTip, commandOf, confirmation, deploysTo, describeRun, documents, fieldsOf, formHeight, gitStateArgs, latestOn,
  lineArgs, listArgs, listHeight, listIsCurrent, locateArgs, logLine, missing, parseGitState, parseList, parseLocate, parseStart,
  parseStatus, pillLines, pipelineLine, pipelineRows, quote, runButton, runState, sections, shouldPoll, stateOf, statusArgs,
  stopLine, tabKey, webUrl, PATH_LINE, pipelinesPane, MAX_RUNS, multiFor, takesSeveral, linkable, unlinked, pick, runKey, runLabel, runNotes, runRoom, runsOf, valuesOf, keepVars, moreRuns, parseRunVars, varLines, varsArgs, varsKey, took,
  stamp,
} from "./logic.mjs";

// The shape `<cmd> list --json` prints, with the fields that say what `pipeline` can run and what
// deploys where. The DEV deployment has the shape of a real one: four variables, each with values.
const LIST = JSON.stringify([{
  source: "shop: origin/dev:bitbucket-pipelines.yml",
  pipelines: [
    { number: 1, name: "1.1-deploy-dev", kind: "dev", runnable: true, protected: false, reason: null, allowed_by_config: false,
      deploys: true, environments: ["dev"], branch_refusal: null,
      variables: [
        { name: "LOCATION", protected_values: [], default: "cloud", allowed_values: ["cloud", "prem"] },
        { name: "VERSION", protected_values: [], default: "v1", allowed_values: ["v1", "v2"] },
        { name: "MODEL", protected_values: [], default: "alpha", allowed_values: ["alpha", "beta", "gamma"] },
        { name: "ENCRYPTION", protected_values: [], default: "off", allowed_values: ["off", "on"] },
      ] },
    { number: 2, name: "deploy-stg", kind: null, runnable: false, protected: true, reason: "its name says stg", allowed_by_config: false,
      deploys: true, environments: ["stg"], branch_refusal: null, variables: [] },
    { number: 3, name: "Run Tests", kind: null, runnable: true, protected: false, reason: null, allowed_by_config: false,
      deploys: false, environments: [], branch_refusal: null,
      variables: [
        { name: "ENV", protected_values: ["stg", "prod"], default: "prod", allowed_values: ["dev", "stg", "prod", "qa"] },
        { name: "VERSION", protected_values: [], default: "1.10" },
        { name: "NOTE", protected_values: [], description: "Shown in the build" },
      ] },
  ],
}]);

const list = parseList(LIST);
assert.equal(list.runner, true);
assert.deepEqual(list.pipelines.map((p) => p.name), ["1.1-deploy-dev", "deploy-stg", "Run Tests"]);

// An older CLI without the runner fields: no pipelines to run from the popup.
const old = parseList(JSON.stringify([{ source: "x", pipelines: [{ number: 1, name: "deploy-dev", kind: "dev", variables: [] }] }]));
assert.equal(old.runner, false);
assert.throws(() => parseList("not json"));

// Where a pipeline deploys, for its hint and its Deploy button; null for a test pipeline.
assert.deepEqual(list.pipelines.map(deploysTo), ["dev", "stg", null]);
assert.equal(deploysTo({ deploys: true, environments: ["dev", "dev-eu"] }), "dev, dev-eu");
assert.equal(deploysTo({ kind: "dev" }), "dev"); // a CLI without `deploys`: read from kind
assert.equal(deploysTo({ kind: "package", deploys: true, environments: [] }), "a package registry");
assert.equal(deploysTo({ kind: null }), null);
assert.equal(deploysTo({ kind: "dev", deploys: false }), null);

// Every pipeline is listed, the DEV deployment too, named as in the file.
// What can run comes first; the protected ones follow, folded into one row.
assert.deepEqual(sections(list).pipelines.map((p) => p.name), ["1.1-deploy-dev", "Run Tests", "deploy-stg"]);
assert.deepEqual(sections(list).runnable.map((p) => p.name), ["1.1-deploy-dev", "Run Tests"]);
assert.deepEqual(sections(list).locked.map((p) => p.name), ["deploy-stg"]);
const testsOnly = parseList(JSON.stringify([{ source: "x", pipelines: [{ number: 1, name: "Run Tests", kind: null, runnable: true, protected: false, reason: null, allowed_by_config: false, variables: [] }] }]));
assert.deepEqual(sections(testsOnly), { pipelines: testsOnly.pipelines, runnable: testsOnly.pipelines, locked: [] });
assert.deepEqual(sections(old), { pipelines: [], runnable: [], locked: [] }); // an older CLI: no Pipelines section
assert.deepEqual(sections(null), { pipelines: [], runnable: [], locked: [] }); // not listed yet
// A repo with many protected pipelines: the runnable ones in the file's order, then the rest.
const pipe = (name, runnable, kind = null) => ({ number: 0, name, kind, runnable, protected: !runnable, reason: runnable ? null : "protected", allowed_by_config: false, variables: [] });
const many = parseList(JSON.stringify([{ source: "x", pipelines: [
  pipe("deploy-dev", true, "dev"), pipe("deploy-stg", false), pipe("gamma", true), pipe("deploy-prod", false), pipe("alpha", true), pipe("beta-stg", false),
] }]));
const mv = sections(many);
assert.deepEqual(mv.pipelines.map((p) => p.name), ["deploy-dev", "gamma", "alpha", "deploy-stg", "deploy-prod", "beta-stg"]);
assert.equal(pipelineRows(mv), 4); // deploy-dev, gamma, alpha and "3 protected"
assert.equal(pipelineRows(mv, true), 7);
assert.equal(pipelineRows(sections(testsOnly), true), 1); // nothing protected: no folded row
assert.equal(pipelineRows(sections(null)), 0);

// The list is asked for again only when HEAD's commit moved, or after an error.
assert.equal(listIsCurrent({ head: "abc", error: null }, "abc"), true);
assert.equal(listIsCurrent({ head: "abc", error: null }, "def"), false);
assert.equal(listIsCurrent({ head: "abc", error: "list: failed" }, "abc"), false);
assert.equal(listIsCurrent(null, "abc"), false);
assert.equal(listIsCurrent({ head: null }, null), false); // a repo without commits: no cache

// Heights from content: header 40, the branch row 6 + 28, rows and section titles 28, 8 below; capped at 560.
// One pipeline and eight runs: 40 + 34 + 28 + 28 + 28 + 8 * 28 + 8.
assert.equal(listHeight({ pipelines: 1, runs: 8 }), 390);
assert.equal(listHeight({ pipelines: 3, runs: 4 }), 40 + 34 + 28 + 84 + 28 + 112 + 8);
assert.equal(listHeight({ runs: 0 }), 40 + 34 + 28 + 22 + 8); // "No runs yet." under its title
assert.equal(listHeight({ errors: 2, runs: 1 }), 40 + 52 + 34 + 28 + 28 + 8);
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
// The form's Run or Deploy passes --yes --no-wait --json: the click is the confirmation, one run.
assert.equal(pipelineLine(cmd, "Run Tests", fields, { ENV: "qa", VERSION: "1.10", NOTE: "it's $HOME; echo x" }),
  `deploy pipeline 'Run Tests' --var 'ENV=qa' --var 'VERSION=1.10' --var 'NOTE=it'\\''s $HOME; echo x' --yes --no-wait --json`);
assert.equal(pipelineLine(cmd, "lint", [], {}), "deploy pipeline 'lint' --yes --no-wait --json");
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

// The button: Run for a test pipeline, Deploy for one that deploys; busy says Starting… and can't be
// clicked twice; a missing value or a block disables it.
assert.deepEqual(runButton({ busy: false, lacking: [] }), { label: "Run", enabled: true });
assert.deepEqual(runButton({ busy: false, lacking: ["ENV"] }), { label: "Run", enabled: false });
assert.deepEqual(runButton({ busy: true, lacking: [] }), { label: "Starting…", enabled: false });
assert.deepEqual(runButton({ busy: false, lacking: [], deploys: true }), { label: "Deploy", enabled: true });
assert.deepEqual(runButton({ busy: true, lacking: [], deploys: true }), { label: "Starting…", enabled: false });
assert.deepEqual(runButton({ busy: false, lacking: [], deploys: true, blocked: "Refusing branch 'main'" }), { label: "Deploy", enabled: false });
// The DEV deployment's form: every variable with the file's default picked, and the Deploy line.
const devFields = fieldsOf(list.pipelines[0]);
assert.deepEqual(devFields.map((f) => [f.name, f.default]), [["LOCATION", "cloud"], ["VERSION", "v1"], ["MODEL", "alpha"], ["ENCRYPTION", "off"]]);
assert.equal(pipelineLine(cmd, "1.1-deploy-dev", devFields, { ...answersFor(devFields), VERSION: "v2", MODEL: "gamma" }),
  "deploy pipeline '1.1-deploy-dev' --var 'LOCATION=cloud' --var 'VERSION=v2' --var 'MODEL=gamma' --var 'ENCRYPTION=off' --yes --no-wait --json");

// The runs tab's pipelines column: shown when the tool lists what it can run; an older tool, or a
// file without custom pipelines, leaves the tab browsing runs only.
assert.equal(pipelinesPane(null), "loading");
assert.equal(pipelinesPane({ ...list, error: null }), "shown");
assert.equal(pipelinesPane({ ...old, error: null }), "none");
assert.equal(pipelinesPane({ pipelines: [], runner: false, error: "list: No such command 'list'." }), "error");
assert.equal(pipelinesPane({ pipelines: [], runner: false, error: null }), "none");

// ---- several values: one run per value ----
// Only linked variables take several values. A form starts with none linked, except a variable whose
// kept answer holds several values.
{
  const [r, s, n] = fieldsOf({ variables: [{ name: "REGION", allowed_values: ["a", "b"] }, { name: "SIZE", allowed_values: ["s", "m"] }, { name: "NOTE" }, { name: "ONE", allowed_values: ["x"] }] });
  assert.deepEqual([...multiFor([r, s, n], undefined)], []);
  assert.deepEqual([...multiFor([r, s, n], { REGION: ["a", "b"], SIZE: "s", NOTE: ["p", "q"] })], ["REGION"]);
  assert.deepEqual([...multiFor([r], { REGION: ["a", "gone"] })], []); // one value still allowed: not linked
  assert.equal(linkable(r), true);
  assert.equal(linkable(n), false);
  assert.equal(linkable(fieldsOf({ variables: [{ name: "ONE", allowed_values: ["x"] }] })[0]), false);
  const only = new Set(["REGION"]);
  assert.equal(takesSeveral(only, r), true);
  assert.equal(takesSeveral(only, s), false);
  assert.deepEqual(pick(r, "a", "b", only), ["a", "b"]);
  assert.equal(pick(s, "s", "m", only), "m"); // an unlinked variable's click replaces, as before
  assert.equal(unlinked(r, ["a", "b"]), "a");
  assert.equal(unlinked(r, "b"), "b");
  assert.equal(runRoom([s]), 2);
  assert.equal(runRoom([n]), 0);
}
const suite = fieldsOf({ variables: [
  { name: "REGION", default: "north", allowed_values: ["north", "south", "east"] },
  { name: "SIZE", default: "s", allowed_values: ["s", "m"] },
  { name: "NOTE" },
] });
// A click adds a value, a second click takes it out again, and the last one stays.
let region = "north";
region = pick(suite[0], region, "east", true);
assert.deepEqual(region, ["north", "east"]);
region = pick(suite[0], region, "south", true);
assert.deepEqual(region, ["north", "south", "east"]); // in the pills' order, not the clicks'
region = pick(suite[0], region, "north", true);
region = pick(suite[0], region, "east", true);
assert.equal(region, "south"); // one value is a plain string again, as kept before
assert.equal(pick(suite[0], region, "south", true), "south");
// Where several aren't allowed, a click replaces the value, as before.
assert.equal(pick(suite[0], "north", "east", false), "east");
assert.deepEqual(valuesOf(["a", " ", "a", "b"]), ["a", "b"]);
assert.deepEqual(valuesOf(""), []);

// Kept answers: an older single value loads; several load where allowed, else only the first.
assert.deepEqual(answersFor(suite, { REGION: "south" }, true), { REGION: "south", SIZE: "s", NOTE: "" });
assert.deepEqual(answersFor(suite, { REGION: ["east", "gone", "north"] }, true).REGION, ["north", "east"]);
assert.equal(answersFor(suite, { REGION: ["east", "north"] }, false).REGION, "east");
assert.equal(answersFor(suite, { REGION: ["gone"] }, true).REGION, "north");
assert.equal(answersFor(suite, { NOTE: ["x", "y"] }, true).NOTE, "x"); // a text box holds one value
assert.deepEqual(missing(fields, { ENV: ["dev", "qa"], NOTE: "x" }), []);
assert.deepEqual(missing(fields, { ENV: [], NOTE: "x" }), ["ENV"]);

// One run per value, and per combination when two variables have several, in the pills' order.
const two = { REGION: ["north", "east"], SIZE: "s", NOTE: "" };
assert.deepEqual(runsOf(suite, two), [{ REGION: "north", SIZE: "s", NOTE: "" }, { REGION: "east", SIZE: "s", NOTE: "" }]);
assert.equal(runsOf(suite, { REGION: "north", SIZE: "s" }).length, 1);
const four = runsOf(suite, { REGION: ["north", "east"], SIZE: ["s", "m"] });
assert.deepEqual(four.map((r) => runLabel(suite, four, r)), ["REGION=north, SIZE=s", "REGION=north, SIZE=m", "REGION=east, SIZE=s", "REGION=east, SIZE=m"]);
assert.equal(MAX_RUNS, 8);
assert.equal(runsOf(suite, { REGION: ["north", "south", "east"], SIZE: ["s", "m"] }).length, 6);
// Each run is its own call with one value per variable; several values are never joined into one.
assert.deepEqual(runsOf(suite, two).map((r) => pipelineLine(cmd, "Suite", suite, r)), [
  "deploy pipeline 'Suite' --var 'REGION=north' --var 'SIZE=s' --yes --no-wait --json",
  "deploy pipeline 'Suite' --var 'REGION=east' --var 'SIZE=s' --yes --no-wait --json",
]);
assert.throws(() => pipelineLine(cmd, "Suite", suite, two), /REGION has several values/);
assert.equal(runKey({ B: "1", A: "2" }), runKey({ A: "2", B: "1" }));

// The lines above the button: room for two kept where several can be picked, so the form doesn't
// shift; a hint with one run; one line per run with several; one line when there are too many.
assert.equal(runRoom(suite), 2);
assert.equal(runRoom(fields.slice(1)), 0); // no pills: nothing to link
assert.deepEqual(runNotes(fields.slice(1), new Set(), runsOf(fields.slice(1), {})), { lines: [], count: 0 });
assert.deepEqual(runNotes(suite, new Set(), runsOf(suite, { REGION: "north" })).count, 2);
assert.match(runNotes(suite, new Set(), runsOf(suite, { REGION: "north" })).lines[0].text, /^Link a variable/);
assert.match(runNotes(suite, new Set(["REGION"]), runsOf(suite, { REGION: "north" })).lines[0].text, /^1 run/);
assert.deepEqual(runNotes(suite, true, runsOf(suite, two)).lines.map((l) => l.text), ["Run 1: REGION=north", "Run 2: REGION=east"]);
assert.equal(runNotes(suite, true, four).count, 4);
assert.equal(runNotes(suite, true, runsOf(suite, { REGION: ["north", "south", "east"], SIZE: ["s", "m"] })).lines.length, 6);
{
  const nine = fieldsOf({ variables: [{ name: "A", allowed_values: ["1", "2", "3"] }, { name: "B", allowed_values: ["x", "y", "z"] }] });
  assert.deepEqual(runNotes(nine, true, runsOf(nine, { A: ["1", "2", "3"], B: ["x", "y", "z"] })),
    { lines: [{ text: "9 runs: one click starts up to 8", blocked: true }], count: 2 });
}
// After a click: which started, with its number, and which didn't, with the tool's message.
const [r1, r2] = runsOf(suite, two);
const outcomes = { [runKey(r1)]: { ok: true, numbers: [46], error: null }, [runKey(r2)]: { ok: false, numbers: [], error: "Refused" } };
assert.deepEqual(runNotes(suite, true, runsOf(suite, two), outcomes).lines,
  [{ text: "✔ REGION=north: started #46", done: true }, { text: "✖ REGION=east: Refused", blocked: true }]);

// The button counts its runs, and refuses past the cap.
assert.deepEqual(runButton({ busy: false, lacking: [], runs: 2 }), { label: "Run 2", enabled: true });
assert.deepEqual(runButton({ busy: false, lacking: [], runs: 8 }), { label: "Run 8", enabled: true });
assert.deepEqual(runButton({ busy: false, lacking: [], runs: 9 }), { label: "Run 9", enabled: false });
assert.deepEqual(runButton({ busy: true, lacking: [], runs: 2, step: 1 }), { label: "Starting 1 of 2…", enabled: false });
assert.deepEqual(runButton({ busy: false, lacking: [], runs: 0 }), { label: "Run", enabled: false });

// What the click confirms, from fixture git states.
const A = "a".repeat(40), B = "b".repeat(40);
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: A, ahead: 0, behind: 0, dirty: false }), { text: "Runs on dev at aaaaaaa", warnings: [], block: null });
// A pipeline that deploys names its environment, the branch and the pushed commit Bitbucket builds.
assert.deepEqual(confirmation({ branch: "AB-1-x", head: A, origin: B, ahead: 1, behind: 0, dirty: false }, "dev"),
  { text: "Deploys to dev from AB-1-x at bbbbbbb", warnings: ["1 commit ahead of origin, not in the run."], block: null });
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: A, ahead: 0, behind: 0, dirty: true }).warnings, ["Uncommitted changes aren't in the run."]);
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: B, ahead: 2, behind: 0, dirty: false }),
  { text: "Runs on dev at bbbbbbb", warnings: ["2 commits ahead of origin, not in the run."], block: null });
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: B, ahead: 0, behind: 1, dirty: false }).warnings, ["1 commit behind origin: runs origin's newer one."]);
assert.deepEqual(confirmation({ branch: "dev", head: A, origin: B, ahead: 1, behind: 3, dirty: false }).warnings, ["Diverged: 1 ahead, 3 behind origin. Runs origin's."]);
// Every warning fits one line of the form, about 50 characters at 11.5px in 312px.
for (const w of confirmation({ branch: "dev", head: A, origin: B, ahead: 12, behind: 30, dirty: true }).warnings) assert.ok(w.length <= 52, w);
// The CLI's branch rule, said short; nothing for a branch it allows.
assert.equal(branchBlock("Refusing branch 'main': only dev and feature branches (e.g. PROJ-123-...) can be deployed.", "main"),
  "Deploys only from dev and Jira-key branches, not main.");
assert.equal(branchBlock(null, "main"), null);
// Only a branch origin doesn't have blocks: there is nothing to build.
assert.deepEqual(confirmation({ branch: "AB-1-x", head: A, origin: null, ahead: 0, behind: 0, dirty: false }),
  { text: "Runs on AB-1-x at aaaaaaa", warnings: [], block: "AB-1-x isn't on origin: push it first." });
assert.equal(confirmation({ branch: null }).text, "No branch checked out");
assert.match(confirmation({ branch: null }).block, /detached HEAD/);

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
assert.deepEqual(confirmation(state()), { text: `Runs on dev at ${pushed.slice(0, 7)}`, warnings: [], block: null });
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
assert.match(confirmation(state(), "dev").block, /AB-2-new isn't on origin/);

// A run's browser link: https only.
assert.equal(webUrl("https://bitbucket.org/acme/shop/pipelines/results/45"), "https://bitbucket.org/acme/shop/pipelines/results/45");
for (const bad of [null, undefined, "", "/etc/passwd", "file:///tmp/x", "http://example.com", "https://a b", "-a Calculator"]) assert.equal(webUrl(bad), null);

// A run's variables, on unfold.
assert.equal(parseStatus('{"branch":"dev","runs":[]}').runVariables, false);
assert.equal(parseStatus('{"branch":"dev","runs":[],"run_variables":true}').runVariables, true);
assert.deepEqual(varsArgs("deploy", 12), ["-c", `${PATH_LINE}; deploy status 12 --variables --json`]);
assert.deepEqual(varsArgs("deploy", "1; rm x"), ["-c", `${PATH_LINE}; deploy status NaN --variables --json`]);
assert.deepEqual(parseRunVars('{"run":{"build_number":12,"variables":{"MODE":"fast","LEVEL":2}}}'), { MODE: "fast", LEVEL: "2" });
assert.deepEqual(parseRunVars('{"run":{"variables":{}}}'), {});
assert.equal(parseRunVars('{"run":{"variables":null}}'), null);
assert.equal(parseRunVars('{"run":{}}'), null);
assert.equal(varsKey(null, "/r", 7), "|/r|7");
let kept = {};
for (let n = 1; n <= 4; n++) kept = keepVars(kept, `k${n}`, { N: String(n) }, 3);
assert.deepEqual(Object.keys(kept), ["k2", "k3", "k4"]);
assert.deepEqual(Object.keys(keepVars(kept, "k2", {}, 3)), ["k3", "k4", "k2"]);
assert.deepEqual(varLines({ loading: true }), [{ text: "Reading its log…" }]);
assert.deepEqual(varLines({ error: "status: boom" }), [{ text: "status: boom", error: true }]);
assert.deepEqual(varLines({ vars: null }), [{ text: "Not known yet: its first step has no log." }]);
assert.deepEqual(varLines({ vars: {} }), [{ text: "No variables." }]);
assert.deepEqual(varLines({ vars: { MODE: "fast" } }), [{ name: "MODE", value: "fast" }]);
assert.throws(() => parseRunVars('{"error":{"code":"bitbucket","message":"No run #9."}}'), /No run #9/);
assert.deepEqual([took(42), took(593), took(3900), took(null), took(undefined)], ["42s", "9m 53s", "1h 5m", "", ""]);
assert.deepEqual([moreRuns(30), moreRuns(90), moreRuns(100)], [60, 100, 100]);

console.log("ok");

// A run's time: the hour today, the day and hour this year, the day and year before.
{
  const now = new Date(2026, 11, 7, 18, 0).getTime();
  assert.equal(stamp(new Date(2026, 11, 7, 9, 5).toISOString(), now), "09:05");
  assert.equal(stamp(new Date(2026, 11, 5, 14, 32).toISOString(), now), "5 Dec 14:32");
  assert.equal(stamp(new Date(2025, 0, 3, 8, 0).toISOString(), now), "3 Jan 2025");
  assert.equal(stamp("nope", now), "");
}
