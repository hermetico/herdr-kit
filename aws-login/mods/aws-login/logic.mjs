// Pure helpers for aws-login: no herdr imports, so `node test_logic.mjs` can load them.
// Nothing here ever sees a token. The mod hands these helpers the AWS config, one expiresAt value
// pulled out of a cache file by sed, and file times.

const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;

/** What the person sets in the settings popup, with the defaults filled in. */
export const DEFAULTS = {
  session: "", // the sso-session to watch, or a legacy SSO profile; empty picks the only one there is
  sessionHours: 8, // how long a login lasts, for the hours left shown beside SSO
  after: "", // the command that refreshes the CodeArtifact token, run by the person's shell
  file: "~/.codeartifact.env", // the file that command writes; only its modified time is read
  hours: 12, // how long a CodeArtifact token lasts
  autoAfter: false, // run that command by itself once a login succeeds
};

const positive = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };

/** The stored settings, any of them missing or malformed, as a complete settings object. */
export function settingsOf(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const str = (v, d) => (typeof v === "string" ? v.trim() : d);
  return {
    session: str(r.session, DEFAULTS.session),
    sessionHours: positive(r.sessionHours, DEFAULTS.sessionHours),
    after: str(r.after, DEFAULTS.after),
    file: str(r.file, DEFAULTS.file) || DEFAULTS.file,
    hours: positive(r.hours, DEFAULTS.hours),
    autoAfter: r.autoAfter === true,
  };
}

/** "~/x" under the given home folder; other paths as they are. */
export const expandHome = (path, home) => (path === "~" ? home : path.startsWith("~/") ? `${home}${path.slice(1)}` : path);

/** ~/.aws/config's sections as { kind, name, keys }: kind is "sso-session", "profile" or "default". */
export function parseIni(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const head = line.match(/^\[\s*([^\]]+?)\s*\]$/);
    if (head) {
      const words = head[1].split(/\s+/);
      if (words[0] === "sso-session" && words[1]) cur = { kind: "sso-session", name: words.slice(1).join(" "), keys: {} };
      else if (words[0] === "profile" && words[1]) cur = { kind: "profile", name: words.slice(1).join(" "), keys: {} };
      else if (words.length === 1 && words[0] === "default") cur = { kind: "profile", name: "default", keys: {} };
      else cur = { kind: "other", name: head[1], keys: {} };
      out.push(cur);
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (kv && cur && !raw.match(/^\s/)) cur.keys[kv[1].toLowerCase()] = kv[2].trim();
  }
  return out;
}

/** The SSO logins the config offers, each { name, kind, cacheKey, probe }.
 *  An sso-session's token cache is named after the session; a legacy SSO profile's after its start
 *  URL. `probe` is a profile that uses it, for an STS check, or null. */
export function ssoLogins(text) {
  const sections = parseIni(text);
  const profiles = sections.filter((s) => s.kind === "profile");
  const out = [];
  for (const s of sections.filter((s) => s.kind === "sso-session")) {
    const user = profiles.find((p) => p.keys.sso_session === s.name);
    out.push({ name: s.name, kind: "sso-session", cacheKey: s.name, probe: user?.name ?? null });
  }
  for (const p of profiles) {
    if (p.keys.sso_session || !p.keys.sso_start_url) continue;
    out.push({ name: p.name, kind: "profile", cacheKey: p.keys.sso_start_url, probe: p.name });
  }
  return out;
}

/** The login the settings name, or the only one there is, or null. */
export function pickLogin(logins, chosen) {
  if (chosen) return logins.find((l) => l.name === chosen) ?? null;
  return logins.length === 1 ? logins[0] : null;
}

/** `aws` arguments that log in with the device code, printing a link and a code to type in a browser. */
export function loginArgs(login) {
  const target = login.kind === "profile" ? ["--profile", login.name] : ["--sso-session", login.name];
  return ["sso", "login", ...target, "--no-browser", "--use-device-code"];
}

/** The shell script the login terminal runs: on success it ends, so its window closes; on failure
 *  it keeps the message on screen until Enter. The aws command comes in as "$@". */
export const LOGIN_SCRIPT = [
  '"$@" && exit 0',
  "echo",
  "printf 'The AWS SSO login did not finish. Press Enter to close. '",
  "read _",
  "exit 1",
].join("\n");

/** The ISO time sed pulled out of a token cache file, as epoch ms, or null.
 *  Anything that isn't a plain timestamp is dropped. */
export function parseExpiry(stdout) {
  const line = String(stdout ?? "").split("\n").map((l) => l.trim()).find(Boolean);
  if (!line || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.test(line)) return null;
  const ms = Date.parse(line);
  return Number.isFinite(ms) ? ms : null;
}

/** A file's modified time from `stat`, in seconds, as epoch ms, or null. */
export function parseMtime(stdout) {
  const line = String(stdout ?? "").trim().split("\n").pop()?.trim();
  return line && /^\d+$/.test(line) ? Number(line) * 1000 : null;
}

/** The AWS CLI renews an sso-session's access token by itself once fewer than this many ms are left. */
export const REFRESH_WINDOW = 15 * MINUTE;

/** When the login now in the cache began, from the expiry seen before and the one seen now.
 *  A later expiry while more than the refresh window was left can only be a new login, and so is
 *  any new expiry after a session was seen to be over. Otherwise it was a renewal: `since` stays. */
export function sinceAfter({ prevExpiry, nextExpiry, since, wasOff, now }) {
  if (nextExpiry == null || nextExpiry <= now) return since;
  if (prevExpiry == null) return wasOff ? now : since;
  if (nextExpiry <= prevExpiry) return since;
  if (wasOff || prevExpiry - now > REFRESH_WINDOW) return now;
  return since;
}

/** The SSO light: "on", "soon", "off" or "unknown", with the ms left when known.
 *  expiry is the access token's, which the CLI renews; probe is the last STS check, true or false,
 *  or null when none ran since the token ran out. */
export function ssoState({ expiry, probe, since, sessionHours, now }) {
  const tokenLive = expiry != null && expiry > now;
  const on = tokenLive || probe === true;
  if (!on) return { state: expiry == null && probe == null ? "unknown" : "off", left: null };
  const left = since != null ? since + sessionHours * HOUR - now : null;
  if (left == null || left <= 0) return { state: "on", left: null };
  return { state: left < HOUR ? "soon" : "on", left };
}

/** The CodeArtifact light from the token file's modified time. */
export function caState({ mtime, hours, now }) {
  if (mtime == null) return { state: "unknown", left: null };
  const left = mtime + hours * HOUR - now;
  if (left <= 0) return { state: "off", left: 0 };
  return { state: left < HOUR ? "soon" : "on", left };
}

/** Time left, short: "45m", "5h", "2d". */
export function fmtLeft(ms) {
  if (ms == null || ms <= 0) return "";
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MINUTE))}m`;
  if (ms < 48 * HOUR) return `${Math.floor(ms / HOUR)}h`;
  return `${Math.floor(ms / (24 * HOUR))}d`;
}

/** The terminal address `hc run --json` printed, or null. */
export function runAddress(stdout) {
  const text = String(stdout ?? "").trim();
  try {
    const v = JSON.parse(text);
    if (typeof v?.address === "string" && v.address) return v.address;
  } catch {}
  return text.match(/"address"\s*:\s*"([^"]+)"/)?.[1] ?? null;
}

/** The last line a failed command printed, cut short, with anything that looks like a secret masked. */
export function lastLine(text) {
  const line = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
  const masked = line.replace(/[A-Za-z0-9+/=_.:-]{32,}/g, "…").replace(/(https?:\/\/)[^\s]*/g, "$1…");
  return masked.length > 160 ? `${masked.slice(0, 157)}…` : masked;
}

// UTF-8 by hand: the mod runtime isn't promised a TextEncoder.
function utf8(s) {
  const out = [];
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

/** SHA-1 of a string's UTF-8 bytes as hex: the AWS CLI names a token cache file this way. */
export function sha1Hex(str) {
  const bytes = utf8(String(str));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 0xff);
  let [h0, h1, h2, h3, h4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Array(80);
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = (bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3];
    }
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = [h0, h1, h2, h3, h4];
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999]
        : i < 40 ? [b ^ c ^ d, 0x6ed9eba1]
        : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
        : [b ^ c ^ d, 0xca62c1d6];
      const tmp = (rotl(a, 5) + f + e + k + w[i]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = tmp;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  return [h0, h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, "0")).join("");
}
