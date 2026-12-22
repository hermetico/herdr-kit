# AWS login

Two lights in Herdr's status bar: one for your AWS SSO session and one for your CodeArtifact token.
A click on SSO logs in with a device code in a small terminal window, which closes once you are
signed in. A click on CA runs your own command that fetches a CodeArtifact token, without a
terminal, once SSO is active. It never reads a token.

## What you see

- A status-bar block on `chrome` with a 1px `border` line on top and on its left, 11.8px text. It holds
  two chips, a cloud for SSO and a package for CodeArtifact, each a 6px dot, its 14px icon in `muted`
  and the time left in `dim`, such
  as "5h" or "40m". Hover tints a chip `hover` and its text `foreground`.
- The dot is `done` while signed in or fresh, `working` with less than an hour left, `blocked` once
  signed out or expired, and `dim` when there is nothing to show yet. It pulses in `working` while a
  login window is open or a token is being fetched.
- The tooltips say what a click does. A right-click on either chip opens the settings popup.

## How it behaves

- **The session.** The mod finds the `[sso-session …]` sections in `~/.aws/config`, and any legacy
  profile with its own `sso_start_url`. With only one there, it uses that one, and nothing needs
  setting. With several, pick one in the settings.
- **SSO state.** The AWS CLI caches the session's token in `~/.aws/sso/cache/<sha1 of the session
  name>.json`. Once a minute the mod runs `sed` over that file, which prints only the value of
  `expiresAt`, so no token ever reaches the mod. That value is the access token's, which the CLI
  renews by itself while the session lasts. When it has run out, the mod runs `aws sts
  get-caller-identity` with a profile that uses the session, at most every five minutes and with its
  output thrown away. If that succeeds the CLI has renewed the token and the session is still on.
- **Time left.** AWS keeps the session's end to itself. The mod counts from the login it saw, using
  "A login lasts, in hours", default 8. A login seen after a sign-out, or a new token while the old
  one still had more than 15 minutes, counts as a login. Until it has seen one, the SSO chip shows no
  hours.
- **Logging in.** A click on SSO starts `aws sso login --sso-session <name> --no-browser
  --use-device-code` through `hc run --rm`, and shows that terminal in a window with a title bar to
  drag it by. Open the link, enter the code, and the window closes once the login succeeds. If the
  login fails, the message stays until you press Enter. The bar's ✕ stops it. A click while it is
  open brings the window back.
- **CodeArtifact.** A click on CA runs your command through your login shell, taken from the account
  database and not from `$SHELL`, so a shell function or alias works. It runs with no terminal, for
  up to two minutes, and a toast tells how it went. On a failure the toast shows only the last line
  printed, with long token-like strings and links masked. Freshness is the modified time of the token
  file the command writes, default `~/.codeartifact.env`, and "A token lasts, in hours", default 12.
  The file's contents are never read. The CA chip refuses to run while SSO is signed out and offers
  a login instead.
- After a login, a toast offers to fetch a token. With "Fetch a token after each login" on, it runs
  the command right away.
- Polls stop while the window is hidden and start again when it shows.

## Your own values

Nothing about your account lives in this mod. The settings popup saves them in Herdr's shared state,
key `aws-login.settings`, in `~/.config/herdr-app/shared.json`. Open it from the palette with "AWS
login settings", or right-click a chip. The first time, set the CodeArtifact command, such as the
name of a shell function of yours that fetches the token and writes the file.

## Built from

- `mods/aws-login/`: `main.js`, `logic.mjs` with its `test_logic.mjs`, `icons/` with `aws.svg`, `pip.svg` and `check.svg` drawn after Lucide, and `mod.json`
  `{ "place": "none", "title": "AWS login" }` with three palette entries: "AWS: log in to SSO",
  "AWS: fetch a CodeArtifact token" and "AWS login settings".
- Placed in the layout's status row:
  `{ "id": "aws-login", "type": "block", "size": { "px": 140 }, "content": { "mod": "aws-login" } }`.
- `herdr`: `exec`, `hc`, `readTextFile`, `openOverlay` with a terminal window, `notify`, `shared`,
  `setShared`, `terminals`, `window`, `checking`. Programs: `aws`, `sed`, `stat`, `hc`.

## Watch out

- `herdr-app check` runs `init` for real: it returns early under `checking()`.
- The terminal window closes by itself when its terminal ends, so the login script waits for Enter
  on a failure to keep the message readable.
- `aws sso login --sso-session` needs AWS CLI v2.

## Done when

- `node aws-login/mods/aws-login/test_logic.mjs` prints `ok`.
- `herdr-app check aws-login/mods/aws-login` passes.
- With a session signed in, the SSO dot is `done`; a click opens the device-code window, which
  closes after the browser step, and a toast says you are signed in.
- A click on CA with SSO on refreshes the token file's time and turns the CA dot `done` with about
  12h left.
