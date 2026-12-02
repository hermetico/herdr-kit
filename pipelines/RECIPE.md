# Pipelines

Bitbucket Pipelines of the repo you're in, from Herdr's status bar, through a command-line tool that
speaks JSON. A Pipelines chip appears when the focused folder is in a git repo with a
`bitbucket-pipelines.yml`, marked with the latest run on the current branch. It opens a popup that
deploys to DEV, runs any pipeline the tool allows, and lists the latest runs with their logs.

The popup's form and its plan view are the confirmation: they show what will run, on which branch and
commit, and only a click on their Run or "Start N runs" starts it. That click runs the tool with
`--yes --no-wait --json`, so the tool doesn't ask again and returns once the runs have started; the
new run then shows under the latest runs. Nothing else passes `--yes`, and nothing starts on its own.
A run's log opens in a tab of its own, and so does a stop, where the tool asks first.

## The tool

The command is a block prop, `command`, default `deploy`; the bar hands it to its popup:

```json
{ "id": "pipelines", "type": "block", "size": { "px": 130 }, "content": { "mod": "pipelines", "props": { "command": "bbp" } } }
```

It may be a program name, a path, or the start of a command line. `$HOME/.local/bin`, where `uv tool`
and `pipx` install tools, goes on PATH first. The mod uses only this contract:

- `<cmd> list --json`: a list with one item per pipelines file, each `{ source, pipelines }`. A pipeline
  has `number`, `name`, `kind`, which is `"dev"` for the DEV deploy pipeline, and `variables`. Each
  variable has `name`, and `default`, `allowed_values` and `description` when set. Newer tools add
  `runnable`, `protected`, `reason` and `allowed_by_config` to each pipeline and `protected_values` to
  each variable. Without them the Pipelines section and its form are hidden; Deploy and the runs stay.
- `<cmd> status --json --limit 8 --all-branches`: `{ branch, runs }`, the current branch and the
  latest runs of every branch, newest first. A run has `build_number`, `state`, `result`, `status`,
  `pipeline`, `branch` and `created_on`.
- From a click on Run: `<cmd> pipeline NAME --var K=V … --yes --no-wait --json`.
- For the plan: `<cmd> run . --dry-run --json` with a `--model M` per picked model, NDJSON whose
  `plan` line lists each run's `name`, `pipeline`, `variables` and `skip`. From a click on "Start N
  runs": `<cmd> run . --yes --no-wait --json` with the same models.
- A start prints NDJSON: `plan`, a `started` line per run with `build_number` and `url`, and a
  `summary` with `ok`. A failure is one `{"error": {"code", "message"}}` document.
- In tabs: `<cmd> log N`, with `--follow` while the run runs, and `<cmd> stop N`.

## What you see

- **In the status bar**, a block of the layout's status row, 11.8px text, 10px side padding: one
  Pipelines chip in a repo with a `bitbucket-pipelines.yml`, and nothing at all otherwise. The chip
  holds only a play icon in `ansi4`, "Pipelines" in `muted` and the run mark, at its natural width
  and never clipped; the tasks chip beside it already names the repo. The latest run on the current branch marks it: a 6px `working` dot on `raised` while it
  runs, `✓` in `ansi2` when it succeeded, `✗` in `ansi1` when it failed or was stopped. Hover names
  the repo folder and that run: number, status, pipeline, branch and how long ago.
- **The popup**, 340px wide at the pointer, on `popover`. A popup opens at a fixed height, so its root
  has its content's exact height, added up from 40px headers, 28px rows and section titles and 8px
  below, capped at 560px; past that the rows scroll. Until the runs and the list for this commit are
  kept, it can't know that height, so it opens at the 560px cap and fills in.
  - A 40px header: "Pipelines" semibold, the repo and branch as a chip on `raised`, a refresh icon
    and Esc.
  - **Deploy to DEV**, a row of its own without a section title, only when the list has a pipeline of
    kind `dev`, with an `accent` "Deploy…" button that opens the plan. When the DEV pipeline has
    `SERVICE_MODEL` values, they follow as 22px pills; the picked ones are on `accent`, and none
    picked means every model.
  - **Pipelines**: each pipeline of the file, 28px rows, without the dev pipelines while the Deploy
    to DEV row covers them. The runnable ones come first, in the file's order, each with a play icon,
    and open the form. The protected ones follow, folded into one `dim` row, "N protected" with `▸`,
    so a repo with many STG and production pipelines still shows what can run. A click unfolds them
    in place, where the rows scroll: each is `dim`, says why on hover and can't be clicked.
  - **Latest runs**, of every branch: a lead mark, `#N`, the pipeline, the branch and age in `dim`,
    a `log` link, and while it runs a stop icon in `ansi1`.
  - Errors from the tool show in `blocked`, one line each.
- **The form**, a popup of its own size when a pipeline is clicked. A 40px header: `‹ Back` to the
  list, the pipeline's name semibold, and Esc, which closes the popup. Then each variable: its name
  and description in 11.5px `dim`, and its allowed values as pills, protected values left out, with
  the default picked; or a 28px text box with the default filled. A pipeline without variables says
  so in one line. Above the footer, 18px lines: "Runs on BRANCH at SHORTSHA" in `muted`, then any
  warning in `ansi3`, then a failed start's message in `blocked`. A 48px footer always holds Run and
  never scrolls away. Run is `dim` and says what's missing while a variable has no value and no
  default, and reads "Starting…", disabled, while a start runs. Only a click starts: Enter in a text
  box does nothing, and Esc goes back.
- **The plan**, a popup of its own when Deploy… is clicked, or from "Pipelines: deploy to DEV": the
  header with Back and Esc, then each run the dry run lists, its name and pipeline, `dim` with the
  reason when it would be skipped; the same commit line and warnings; and a footer button "Start N
  runs", disabled at 0, while the plan loads, and while starting. The plan is the dry run, so there's
  no separate Dry run button.

## How it behaves

- **Which repo:** the focused pane's live folder, else the shown space's folder, on the shown space's
  machine, so remote spaces work too. From there it looks for `bitbucket-pipelines.yml` in each folder
  up to the git repo's root, with one `sh` call through `exec(…, { on })`. A file above the repo's
  root doesn't count. It also checks the command is on PATH there. It looks again every 2.5 s while
  the window shows.
- **Asking the tool:** the chip only looks at local files: the lookup above, which also reads HEAD's
  commit. `status` runs when the repo changes and when the popup opens, then every 30 s, and only
  while the popup is open, one of the mod's tabs runs, or a run is still running; never while
  `window()?.visible` is false. `list` runs only in the popup, since a tool may fetch from the remote
  to answer it, and only when the list kept for this machine, repo and HEAD commit is missing:
  reopening on the same commit asks no one. The refresh icon asks for both again. The answers are
  kept in shared state `pipelines.status` and `pipelines.list`, so the popup opens with data.
- **Starting:** a click on Run or "Start N runs" runs the tool with `exec` in the repo, on the repo's
  machine, with no tab. The button is disabled until it answers, so a double click can't start two.
  When every run started, the popup goes back to the list and asks for the runs at once; otherwise
  it stays and shows the tool's message.
- **What the click confirms:** read locally with `git`, no fetch: the branch, HEAD, origin's commit
  for the branch as of the last fetch, and whether tracked files changed. The line names origin's
  commit, since that is what Bitbucket builds. A warning shows when the branch isn't pushed, when
  there are uncommitted changes, or when HEAD is ahead of or behind origin, saying which: `--yes`
  skips the tool's own warning about them.
- **Popup sizes:** a popup opens at a fixed height and doesn't follow its content later, and an open
  popup can't be resized. So the list, each form and the plan open as popups of their own size, and
  the root keeps the height its popup opened with: the footer stays and, when a line is added, the
  middle scrolls. The list's size needs the runs and this commit's list; without them it opens at the
  560px cap rather than closing and reopening once they land, which would move it under the pointer.
- **Tabs:** one per log and per stop, `log #N` and `stop #N`. Clicking one whose tab is open shows
  that tab. The tab runs `sh -c`:
  title the terminal `▶ name`, run the tool, then title it `✔ name` or `✖ name`, print the result and
  wait for Enter before the tab closes. States come from those titles, as in tasks.
- **Answers** are kept per machine, repo and pipeline in shared state `pipelines.answers`, and each
  form starts from them where they're still allowed, else from the defaults. Picked models are kept in
  `pipelines.models`. Values are shell-quoted.
- **Props:** `command`, above. `ask: NAME`, such as from a key binding with
  `tab.new {mod: "pipelines", props: {role: "list", ask: "Run Tests"}}`, opens that pipeline's form
  once the list for this commit is there, as a click on it would, and `plan: true` the plan; Run and
  "Start N runs" still need a click.
- **Palette:** "Pipelines: open" opens the popup, "Pipelines: deploy to DEV" the plan, "Pipelines:
  run…" the popup with the Pipelines section first, and "Pipelines: latest log" opens the newest run's log
  tab. They reach the bar copy through `nextCommand()`, so the chip must be in the layout.

## Built from

- `mods/pipelines/`: `main.js`, the view in two roles by `props().role`; `logic.mjs`, pure: the repo
  lookup script, parsing the tool's JSON, the form's fields, the command lines and the tab script;
  `test_logic.mjs`; `mod.json` with the four palette entries; and three stroke icons in `icons/`.
  The tab bookkeeping, the lookup of the focused folder, the questions view and the tab script are
  adapted from tasks, copied rather than imported, so each mod stands alone.
- Placed as a block in the layout's status row, next to tasks, as shown above.
- `herdr`: `spaces`, `panes`, `focused`, `exec` with `on` and `cwd`, `openOverlay`, `closeOverlay`,
  `shared`, `setShared`, `run`, `theme`, `window`, `props`, `nextCommand`, `checking`. From
  `gpui-base`: `Input` and `InputState` for free values.
- Commands: `tab.new`, `space.select`, `tab.select`. Programs: `sh`, `git`, and the tool.

## Watch out

- The tool decides what may run. The form leaves out the values it marks protected, and the tool
  refuses them anyway.
- Polling asks Bitbucket through the tool, with your login there. It stops while nothing runs and
  the popup is closed.
- `herdr-app check` renders the empty chip: under `checking()` the mod doesn't run the tool.

## Done when

- `node pipelines/mods/pipelines/test_logic.mjs` prints `ok` and `herdr-app check
  pipelines/mods/pipelines` passes.
- In a git repo with `bitbucket-pipelines.yml` and the tool installed, the chip shows with the repo's
  name; in a folder without the file, or without the tool, nothing shows.
- With a stand-in tool that prints fixture JSON, the popup lists Deploy to DEV with the model pills,
  the runnable pipelines first, the protected ones folded into "N protected", the dev pipeline left
  out, and the runs with their marks, with no empty space below them. On a commit whose list isn't
  kept yet, the popup opens at 560px and fills in. A stand-in with only a pipeline without variables shows no
  Deploy to DEV row, and its form shows Back, Esc and Run.
- Clicking a runnable pipeline with variables shows the form with the defaults picked, protected
  values left out and Run `dim` until every required value is there.
- Run on a pipeline whose tool answers `started` goes back to the list, and the new run shows under
  the latest runs; a tool that answers an error keeps the form, with the message. Deploy… shows the
  plan, and "Start N runs" starts it the same way.
- log and stop each open one tab that runs the tool's command; a second click shows the same tab.
