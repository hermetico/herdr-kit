# herdr-kit

Small mods for the [Herdr](https://herdr.dev) desktop app.

| Mod | What it does |
|---|---|
| [tasks](tasks/RECIPE.md) | Runs VS Code tasks and launch configurations from the status bar, `.code-workspace` files included. Asks for `${input:…}` values first and runs Docker build and run tasks. A chip per running task restarts or stops it. |
| [pipelines](pipelines/RECIPE.md) | Bitbucket Pipelines of the repo you're in, through a command-line tool that speaks JSON: deploy to DEV, run any pipeline it allows from a form, once or once per value picked, and follow the latest runs and their logs. A click on the form's button is the confirmation; logs and stops run in a tab, where the tool asks first. |
| [keep-awake](keep-awake/RECIPE.md) | A cup in the status bar that keeps your Mac's display awake while it's on. |
| [theme-switch](theme-switch/RECIPE.md) | A palette in the status bar that picks any theme, light, dark or following the system, without changing the layout. Comes with Catppuccin, Tokyo Night and Ayu in all their variants, and Sodium Haze, a warm amber dark theme. |
| [aws-login](aws-login/RECIPE.md) | Two lights in the status bar for your AWS SSO session and your CodeArtifact token. One click logs in with a device code in a window that closes once you're in, another runs your own token command. It never reads a token. |
| [pane-plus](pane-plus/RECIPE.md) | Herdr's pane header with a mark on a zoomed pane, a tinted header with a dashed accent line, no zoom button on a tab's only pane, and a mark on a pane whose machine is down. |
| [spotify-mini](spotify-mini/RECIPE.md) | A Spotify miniplayer for the sidebar, with cover, progress and controls, or a compact status-bar slot. Talks to the Mac app: no sign-in. |

## Install

Ask your Herdr agent:

```text
Read ~/.config/herdr-app/AGENTS.md, then add the tasks mod from https://github.com/hermetico/herdr-kit
```

Or by hand: copy `tasks/mods/tasks` or `keep-awake/mods/keep-awake` into `~/.config/herdr-app/mods/`,
then add a block for it to your layout's status row, as each recipe shows.

## Checks

```sh
node tasks/mods/tasks/test_logic.mjs
node spotify-mini/mods/spotify-mini/test_logic.mjs
node theme-switch/mods/theme-switch/test_logic.mjs
node pipelines/mods/pipelines/test_logic.mjs
node aws-login/mods/aws-login/test_logic.mjs
herdr-app check tasks/mods/tasks
herdr-app check keep-awake/mods/keep-awake
herdr-app check spotify-mini/mods/spotify-mini
herdr-app check theme-switch/mods/theme-switch
herdr-app check pane-plus/mods/pane-plus
herdr-app check pipelines/mods/pipelines
herdr-app check aws-login/mods/aws-login
```

## License

MIT, see [LICENSE](LICENSE).
