# Pipelines

Bitbucket Pipelines of the repo you're in, from Herdr's status bar, through a command-line tool that
speaks JSON. A Pipelines chip appears when the focused folder is in a git repo with a
`bitbucket-pipelines.yml`, marked with the latest run on the current branch. It opens a popup that
works like Bitbucket's "Run pipeline" dialog: the branch, then the custom pipelines with the ones
that deploy marked, then a pipeline's form with every variable. It also lists the latest runs with
their logs.

The form is the confirmation: it shows what will run, on which branch and pushed commit, and only a
click on its Run, or Deploy for a pipeline that deploys, starts it. One click starts one run per
value picked, up to eight, each its own call with `--yes --no-wait --json`, so the tool doesn't ask
again and returns once the run has started; the new runs then show under the latest runs. Nothing else passes `--yes`, and nothing starts on its own.
Deploying several models at once stays a command-line job, with `deploy .`.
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
  each variable; without them the Pipelines section is hidden and the runs stay. Newer still,
  `deploys`, `environments`, the steps' `deployment:` values, and `branch_refusal`, the message the
  tool would refuse a deploy from the branch with. Without `deploys`, a pipeline with a `kind`
  counts as one that deploys to dev.
- `<cmd> status --json --limit 8 --all-branches`: `{ branch, runs }`, the current branch and the
  latest runs of every branch, newest first. A run has `build_number`, `state`, `result`, `status`,
  `pipeline`, `branch`, `created_on` and `url`, the run's page on the web. Newer tools add
  `run_variables: true`, which says the next command works; without it no run unfolds.
- When a run unfolds: `<cmd> status N --variables --json`, `{ run }` with `variables`, an object
  of names and values as the run's step log printed them, `{}` for a run without any, or null while
  its first step has no log yet. Bitbucket's API doesn't give a run's variables, so the tool reads
  the "Pipeline variables:" section Bitbucket writes at the top of every step log.
- From a click on Run or Deploy, once per run: `<cmd> pipeline NAME --var K=V … --yes --no-wait
  --json`, every variable of the form given, one value each.
- A start prints NDJSON: `plan`, a `started` line with `build_number` and `url`, and a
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
  - A 40px header: "Pipelines" semibold, the repo as a chip on `raised`, an expand icon that opens
    the runs tab, a refresh icon and Esc.
  - **Branch**, a 28px row 6px below: "Branch" in `dim` and the local checked-out branch on
    `raised`, the one every run uses.
  - **Pipelines**: every custom pipeline of the file, named exactly as there, 28px rows. The
    runnable ones come first, in the file's order, and open the form. A test pipeline has a play icon
    in `ansi2`. One that deploys has an upload icon in `ansi4`, and its hover names the environment
    from its steps' `deployment:`. The protected ones follow, folded into one
    `dim` row, "N protected" with `▸`, so a repo with many STG and production pipelines still shows
    what can run. A click unfolds them in place, where the rows scroll: each is `dim`, says why on
    hover and can't be clicked.
  - **Latest runs**, of every branch: a lead mark, `#N`, the pipeline, the branch, cut short when long, and the age in its own `dim` column, so a long
    branch never hides it,
    a `log` link, and while it runs a stop icon in `ansi1`. The pipeline's name is a link to the
    run's page when the run has an https `url`, underlined on hover. With a tool that gives a
    run's variables, a `▸` in `dim` leads each row, and a click on the row unfolds it: under it,
    20px lines of each variable's name in `dim` and value in `foreground`, the whole pair on hover.
    "Reading its log…" while it's asked for, "No variables." for a run without any, the tool's
    message in `blocked`. The popup keeps its height and the rows scroll.
  - Errors from the tool show in `blocked`, one line each.
- **The form**, a popup of its own size when a pipeline is clicked. A 40px header: `‹ Back` to the
  list, the pipeline's name semibold, and Esc, which closes the popup. Then each variable: its name
  and description in 11.5px `dim`, and its allowed values as pills, protected values left out, with
  the default picked; or a 28px text box with the default filled. A click on a pill picks it; once its
  variable is linked, see Several values, a click on another pill adds it, picked pills are all on `accent`, and a click on a picked one
  takes it out, but the last picked value stays. A pipeline without variables says
  so in one line. Above the footer, 18px lines in `muted`: "Runs on BRANCH at SHORTSHA" for a test
  pipeline, "Deploys to ENV from BRANCH at SHORTSHA" for one that deploys. Then any warning in
  `ansi3`, then the runs: with one, a hint in `dim` where a variable can be linked, "Link a variable
  to start a run for each value you pick." or, once one is linked, "1 run. Pick more values of a
  linked variable to add runs."; with several, "Run N: NAME=value" per run, naming only the variables
  whose values differ; past eight, one line in `blocked` saying so. Then what blocks the run in
  `blocked`, and a failed start's message in `blocked`. A 48px
  footer always holds the button, Run or Deploy, "Run 2" when it starts two, and never scrolls away. It is `dim` and says what's
  missing while a variable has no value and no default, `dim` while something blocks the run, and
  reads "Starting…", or "Starting 1 of 2…", disabled, while a start runs. It is `dim` past eight runs too. Only a click starts: Enter in a text box does
  nothing, and Esc goes back.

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
- **Starting:** a click on Run or Deploy runs the tool with `exec` in the repo, on the repo's
  machine, with no tab, once per run. The runs start one after another, since each start may fetch
  in the same repo, and each hands its run off at once, so the runs themselves go in parallel. The
  button is disabled until the last one answers, so a double click can't start more. When every run
  started, the popup goes back to the list and asks for the runs at once. Otherwise it stays: each
  run's line says `✔ started #N` in `ansi2` or `✖` and the tool's message in `blocked`, and the
  error line says how many started. Nothing is retried on its own; a second click starts only the
  runs that didn't start. With one run, a failure shows only the tool's message, as before.
- **Several values:** only for a linked variable. Beside the name of a variable with two or more
  pills, a small link toggle: unlinked, a broken link in `dim`, and its pills take one value as
  before; linked, an `accent` chip with a link and the count of runs the click would start, such as
  "2 runs", and its pills take several. Unlinking keeps the first picked value. A form starts with
  nothing linked, except a variable whose kept answer holds several values. One run per picked value, and with several variables of several values one
  run per combination, at most eight a click: enough for most combinations, and few enough that one
  click never starts a large batch. Past eight the button is `dim` and says so rather
  than starting a part of them. A pipeline that deploys takes several values too, each run its own
  deployment to the same environment. Whether those run together or wait for each other is up to the
  repo's deployment concurrency settings in Bitbucket. A form with a variable that can be linked keeps
  room for two run lines from the start, since a popup can't grow once open; three or more runs make
  the questions scroll.
- **What the click confirms:** read locally with `git`, no fetch: the branch, HEAD, origin's commit
  for the branch as of the last fetch, and whether tracked files changed. The line names origin's
  commit, since that is what Bitbucket builds. A warning shows when there are uncommitted changes,
  or when HEAD is ahead of, behind or diverged from origin, saying which: `--yes` skips the tool's
  own warning about them.
- **What blocks:** only two things. A branch origin doesn't have, or a detached HEAD, since there
  is nothing to build. And for a pipeline that deploys, the tool's branch rule, from the list's
  `branch_refusal`: it deploys only from `dev` and Jira-key branches, and test pipelines run from
  any branch. The tool refuses both anyway.
- **Popup sizes:** a popup opens at a fixed height and doesn't follow its content later, and an open
  popup can't be resized. So the list and each form open as popups of their own size, and
  the root keeps the height its popup opened with: the footer stays and, when a line is added, the
  middle scrolls. The list's size needs the runs and this commit's list; without them it opens at the
  560px cap rather than closing and reopening once they land, which would move it under the pointer.
- **Tabs:** one per log and per stop, `log #N` and `stop #N`. Clicking one whose tab is open shows
  that tab. The tab runs `sh -c`:
  title the terminal `▶ name`, run the tool, then title it `✔ name` or `✖ name`, print the result and
  wait for Enter before the tab closes. States come from those titles, as in tasks.
- **A run's variables** are asked for when it unfolds, one `status N --variables` call, never on a
  poll: each is a log read. Once the log has them they never change, so they are kept for good per
  machine, repo and run number in shared state `pipelines.vars`, the newest 300. A run whose first
  step has no log yet is asked again the next time it unfolds. Values show as the log printed them:
  Bitbucket never prints a secured variable's value there, and the protected values the tool
  refuses to start with aren't secrets, so nothing is masked.
- **The runs tab**, from the popup's expand icon or the palette's "Pipelines: browse runs": a tab
  of the space shown, named `runs · REPO`, whose only pane is the mod with `{ role: "runs", repo,
  machine, command }`. It shows that repo whatever is focused. A 40px header with "Runs", the repo,
  how many runs and a refresh icon, which asks for the runs and the pipelines again. Below it two
  columns on `background`.
  - On the left, a 380px column with a border on its right: the Branch row and the Pipelines
    section, the same rows as the popup's. A click on a runnable pipeline shows its form in the
    column, in place of the list: the popup's form, with the same pills, link toggles, text boxes,
    run lines, confirmation lines and Run or Deploy, under the rules of **Starting** and **Several
    values**. `‹ Back` and Esc go back to the list, and there is no Esc label, since there is no
    popup to close. The form takes the column's full height: the questions scroll in what the
    notes and the footer leave, and no popup height or room kept for run lines applies.
  - On the right, the latest 30 runs of every branch, as wide rows that also say how long each
    run took, who started it and when, as `14:32 · 3h` today or `5 Dec 14:32 · 2d` before, and unfold the same way. A "30 more" row at the bottom asks for
    30 more, up to the tool's 100.

  The pipelines come from the same list the popup keeps per machine, repo and commit. The tab reads
  its branch and HEAD locally every 5 s while the window shows, and lists again only when HEAD
  moved; until this commit's list is there the column says "Loading the pipelines…". A tool that
  answers `list` with an error shows the error in the column; a tool without the runner fields, or
  a file without custom pipelines, has no column, and the tab only browses runs as before.
  After a start, the tab asks for its runs at once, so the new ones show without a refresh, and
  then again every 30 s while a run still runs and the window shows. A second open shows the same
  tab.
  A tab rather than a bigger popup or a dialog: an overlay keeps the size it opened with, while
  the tab follows the window, can sit beside a terminal and stays open while you work. Pipelines
  beside the runs rather than above them: the runs keep their full height, and a run started from
  the form shows on the right while the form is still open.
- **Answers** are kept per machine, repo and pipeline in shared state `pipelines.answers`, and each
  form starts from them where they're still allowed, else from the defaults. A variable's answer is
  its value, or a list of values when several were picked; an answer kept by an older version is a
  value and loads as one. Values are shell-quoted.
- **Props:** `command`, above. `ask: NAME`, such as from a key binding with
  `tab.new {mod: "pipelines", props: {role: "list", ask: "Run Tests"}}`, opens that pipeline's form
  once the list for this commit is there, as a click on it would; Run and Deploy still need a click.
- **Palette:** "Pipelines: run or deploy…" opens the popup, "Pipelines: latest log" opens the
  newest run's log tab, and "Pipelines: browse runs" the runs tab. The older commands `pipelines.run` and `pipelines.deploy` open the popup too. They reach the bar copy through `nextCommand()`, so the chip must be in the layout.

## Built from

- `mods/pipelines/`: `main.js`, the view in three roles by `props().role`: the chip, the popup and
  the runs tab, which reuses the popup's rows and form; `logic.mjs`, pure: the repo
  lookup script, parsing the tool's JSON, the form's fields, the command lines and the tab script;
  `test_logic.mjs`; `mod.json` with the three palette entries; and five stroke icons in `icons/`.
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
- With a stand-in tool that prints fixture JSON, the popup shows the branch, then every pipeline
  named as in the file, the runnable ones first with the DEV deployment's upload icon, the
  protected ones folded into "N protected", and the runs with their marks, with no empty space below
  them. On a commit whose list isn't kept yet, the popup opens at 560px and fills in. A stand-in with
  only a pipeline without variables shows its form with Back, Esc and Run.
- Clicking a runnable pipeline with variables shows the form with every variable, the defaults
  picked, protected values left out and the button `dim` until every required value is there. The
  DEV deployment's form says "Deploys to dev from BRANCH at SHORTSHA" and its button Deploy.
- On a test pipeline, picking a second pill keeps both picked, the button reads "Run 2" and the
  lines above it name each run; two variables of three values give nine, which is
  refused. The DEV deployment's pills still replace each other. Reopening the form keeps both.
  A tool that starts one run and refuses the other keeps the form with each run's outcome, and the
  next click starts only the refused one.
- Run or Deploy on a pipeline whose tool answers `started` goes back to the list, and the new run
  shows under the latest runs; a tool that answers an error keeps the form, with the message. On a
  branch origin doesn't have, or a deploy from a branch the tool refuses, the button is `dim` with
  the reason.
- log and stop each open one tab that runs the tool's command; a second click shows the same tab.
- With a tool that says `run_variables`, a click on a run unfolds it to its variables, asked for
  once; with an older tool the rows have no `▸` and don't unfold. The expand icon opens the runs
  tab with 30 runs, and "30 more" shows 60.
- The runs tab lists the pipelines on the left with the branch; a click opens the form there, and
  a start from it shows the new runs on the right without a refresh. With a stand-in whose `list`
  fails, the column shows the error and the runs still list.
- Clicking a run's name opens its page in the browser with `open` on this computer, even for a
  repo on another machine. Only an https link is passed.
