# Tasks

VS Code's tasks and launch configurations of the folder you're in, run from Herdr's status bar. A Run
chip appears when the focused folder has a `.vscode/tasks.json`, a `.vscode/launch.json` or a
`*.code-workspace` file, with a mark when one of its items is running, finished or failed. It opens a
list with a play button per item. Items run as plain shell commands in a tab of their own; launch
configurations run without a debugger. A finished run keeps its output and says whether it passed.

## What you see

- **In the status bar**, a block of the layout's status row, 11.8px text, 10px side padding: one
  Run chip when the focused folder has items, and nothing at all otherwise. The chip holds a green
  play icon in `ansi2`, "Run" in `muted`, and the workspace folder's name in `dim`, at most 300px.
  When this folder's items have open tabs, the chip sits on `raised` and adds a 6px `working` dot
  (with a count past one) for running ones, `✓` in `ansi2` for finished ones and `✗` in `ansi1` for
  failed ones, each with a count past one. Hover names the item count, the source file and the runs.
- **The list**, a 340px popup at the pointer, up to 560px tall, on `popover`. Its root has that exact height: a popup sizes to its content, and a `size_full` root collapses to the header.
  - A 40px header: "Run" semibold, then the source as a chip on `raised`. With several source
    files the chip reads `label  1/2` and a click switches to the next one.
  - **Launch** and **Tasks** sections with 11px `dim` titles. Rows are 28px: a 10px lead with a
    6px `working` dot while running, `✓` in `ansi2` when finished or `✗` in `ansi1` when failed,
    then the name, then a play icon, or restart and stop while its tab is open. Clicking the name of
    an item with an open tab shows that tab. Hover shows a task's `detail`. Items that can't run are
    `dim`, with the reason on hover.
  - "No tasks.json, launch.json or .code-workspace here or in the folders above." when empty, and a
    parse error in `blocked`.
- **The questions**, in place of the list when Play is pressed on an item that uses `${input:…}`.
  With such items the popup opens at least 480px tall. A 40px header: "Run" and the item's name in
  `muted`. Then each input the item uses, its `dependsOn` and `preLaunchTask` included, in the order
  they first appear: its `description` in 11.5px `dim`, then a `pickString`'s options as 22px pills
  that wrap, the chosen one on `accent`, or a `promptString` as a 28px text box. A 48px footer
  holds Back and an `accent` Run button with the play icon. Enter runs, Esc goes back.

## How it behaves

- **Which folder:** the focused pane's live folder, else the shown space's folder, on the shown
  space's machine, so remote spaces work too. It then looks upward for the nearest folder holding
  `.vscode/tasks.json` or `launch.json`, or `*.code-workspace` files in it or one level down, such as
  `.workspaces/name.code-workspace`. Home folders and anything above them are never searched with
  `find`. It looks again every 2.5 s and whenever the focused folder changes.
- **Which file:** a `.code-workspace` file comes first, else `.vscode`. The source chip switches
  between them; the pick is kept per machine and folder in shared state `tasks.picks`.
- **A `.code-workspace` file:** its `folders` are resolved against the file's own folder. The first
  one is `${workspaceFolder}`, and each can be named with `${workspaceFolder:Name}`. Its `tasks` and
  `launch` sections are read like `tasks.json` and `launch.json`.
- **Play** only from the play icon, never from a click on the row, so a stray click can't start a
  deploy. It opens a tab named after the item in the shown space, running `sh -c`: title the
  terminal `▶ name`, print `▶ name`, run each step in order and stop at the first failure. Then it
  titles the terminal `✔ name` and prints a green "finished" line, or `✖ name` and a red "failed
  (exit N)" line, and waits for Enter before the tab closes, so the output stays readable. Ctrl+C
  ends the run and closes the tab at once.
- **States** come from those titles: the mod reads the title of the pane in the item's tab
  (`panes()`), so it needs no polling of its own. A tab without one of the marks counts as running.
- **Running items** are kept in shared state `tasks.running` by key: machine, workspace folder,
  kind and name. `tab.new` doesn't say which tab it made, so the start is put in `tasks.pending`, and
  the bar copy finds the new tab with that name every 500 ms, for up to 20 s. A tab that's gone
  drops its item. Clicking a running chip's name selects its space and tab.
- **Inputs:** a `pickString` or `promptString` input is asked for before the run. Each starts at the
  answer given last for that machine and workspace folder, kept in shared state `tasks.answers`,
  else at its `default`. A pick no longer among the options falls back to the default. An input
  defined in both `tasks` and `launch` is read from `tasks`. Restart reuses the last answers without
  asking.
- **Restart** closes the tab and starts the item again. **Stop** closes the tab with `tab.close`
  `confirmed: true`.

What runs:

- Tasks of type `shell`, `process` and `npm`, with `dependsOn` first, `options.cwd`, `options.env`,
  and the `osx` or `linux` section laid over the task.
- Tasks of type `docker-build`, as `docker build` with `dockerfile`, `tag`, `target`, `platform`,
  `pull`, `buildArgs`, `labels`, `customOptions` and `context`.
- Tasks of type `docker-run`, as `docker run --rm -it` in the foreground, after removing a container
  of the same `containerName`. It passes `network`, `ports`, `volumes` with `ro`, `envFiles`, `env`,
  `customOptions`, the image and `command`. A `python.file` or `python.module` runs with
  `--entrypoint python3` and `python.args`, without the debugger VS Code would add.
- Launch configurations of type `node` and `pwa-node`, `node-terminal`, and `python` or `debugpy`,
  with `cwd`, `env`, `envFile` and `preLaunchTask`. Python runs the configuration's `python`, else
  the workspace's `python.defaultInterpreterPath` setting, else the first of `.venv/bin/python`,
  `.venv*/bin/python` and `venv/bin/python` in the folder, else `python3`.
- Launch configurations of type `docker`: VS Code only attaches its debugger to what the
  `preLaunchTask` starts, so they run that task.
- Variables: `${workspaceFolder}`, `${workspaceFolder:Name}`, `${workspaceRoot}`,
  `${workspaceFolderBasename}`, `${userHome}` of the machine the steps run on, read once per machine
  with `sh -c 'printf %s "$HOME"'`, `${pathSeparator}`, `${/}`, `${input:id}` for `pickString` and
  `promptString` inputs, and `${env:NAME}`. As in VS Code, `${env:NAME}` is the variable's value,
  empty when unset, wherever it appears: on each run the mod reads the values the item names on the
  machine it runs on, with `printenv` through `exec`, and puts them in like any other value. A `$`
  written in the file stays as written.

## Built from

- `mods/tasks/`: `main.js` (the view in two roles by `props().role`), `logic.mjs` (pure: JSONC
  parsing, sources, items, steps, the `sh` script), `test_logic.mjs`, `mod.json`
  `{ "place": "none", "title": "Tasks" }`, and three stroke icons in `icons/`.
- Placed as a block in the layout's status row:
  `{ "id": "tasks", "type": "block", "size": { "px": 300 }, "content": { "mod": "tasks" } }`. The chip is
  right-aligned in its block, so a fixed slot on the right of the status row keeps it next to what follows.
- `herdr`: `spaces`, `panes`, `focused`, `readTextFile` and `exec` with `on`, `openOverlay`,
  `closeOverlay`, `shared`, `setShared`, `run`, `theme`, `window`, `home`, `props`. From
  `gpui-base`: `Input` and `InputState` for `promptString` answers.
- Commands: `tab.new`, `tab.close`, `space.select`, `tab.select`. Programs: `find`, `sh`, and
  whatever the items run.

## Watch out

- A popup's timers stop when it closes, so only the bar copy settles new tabs; the popup only writes
  `tasks.pending`.
- Other task types from VS Code extensions, such as `aws-sam` or `docker-compose`, inputs of type
  `command`, and variables only VS Code can answer, such as `${command:…}`, `${file}` or `${config:…}`,
  can't run. Those items show why on hover.
- `dependsOrder: "parallel"` still runs one after another.
- Launch configurations run without a debugger: breakpoints need VS Code.
- It runs the projects' own commands as written: use it in repos you trust.

## Done when

- `node tasks/mods/tasks/test_logic.mjs` prints `ok` and `herdr-app check tasks/mods/tasks` passes.
- Focusing a terminal in a folder with `.workspaces/x.code-workspace` holding a `build` shell task
  shows the Run chip; the list shows `build` with a play icon.
- Play on `build` opens a tab named `build` that prints `▶ build`; while it runs the Run chip shows a
  `working` dot and the row shows restart and stop.
- When it ends, the tab keeps the output and says "✔ build finished"; the row and the chip show
  `✓`. A task whose command exits 1 says "✖ … failed (exit 1)" and shows `✗`. Enter closes the tab
  and the mark goes.
- Stop closes the tab at once; Ctrl+C in the tab does too.
- A task using `${input:model}`, a `pickString`, shows the questions on Play with the default picked;
  picking another option and Run opens the tab with it, and the next Play starts at that option.
- A `docker` launch configuration with a `docker-run` `preLaunchTask` runs its `dependsOn`, then
  `docker build`, then `docker run` in the tab.
- An `aws-sam` task shows `dim` with "need a VS Code extension" on hover.
- Focusing a terminal in a folder without any of the files hides the Run chip.
