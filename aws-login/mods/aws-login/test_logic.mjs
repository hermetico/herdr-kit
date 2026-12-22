// Self-check for aws-login's helpers: node mods/aws-login/test_logic.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  caState, expandHome, fmtLeft, lastLine, loginArgs, parseExpiry, parseIni, parseMtime, pickLogin,
  runAddress, settingsOf, sha1Hex, sinceAfter, ssoLogins, ssoState, REFRESH_WINDOW,
} from "./logic.mjs";

const H = 3600 * 1000, M = 60 * 1000, now = Date.parse("2030-01-01T12:00:00Z");

// SHA-1 matches node's, so the cache file name matches the AWS CLI's.
for (const s of ["", "my-sso", "https://example.awsapps.com/start", "ñandú ☃ 😀"]) {
  assert.equal(sha1Hex(s), createHash("sha1").update(s, "utf8").digest("hex"));
}
assert.equal(sha1Hex("a".repeat(200)), createHash("sha1").update("a".repeat(200)).digest("hex"));

// Settings: defaults fill gaps, bad numbers fall back.
assert.deepEqual(settingsOf(null), { session: "", sessionHours: 8, after: "", file: "~/.codeartifact.env", hours: 12, autoAfter: false });
assert.deepEqual(settingsOf({ session: " corp ", hours: "6", sessionHours: -1, after: "pip-login", file: "", autoAfter: true }),
  { session: "corp", sessionHours: 8, after: "pip-login", file: "~/.codeartifact.env", hours: 6, autoAfter: true });
assert.equal(expandHome("~/.token", "/home/me"), "/home/me/.token");
assert.equal(expandHome("/abs/x", "/home/me"), "/abs/x");

// The config: sso-sessions, a profile that uses one, and a legacy SSO profile.
const CONFIG = `
# a comment
[default]
region = eu-west-1

[sso-session my-sso]
sso_start_url = https://example.awsapps.com/start
sso_region = eu-west-1
sso_registration_scopes = sso:account:access

[profile dev]
sso_session = my-sso
sso_account_id = 000000000000
sso_role_name = Developer
s3 =
  max_concurrent_requests = 5

[profile old]
sso_start_url = https://legacy.example.com/start
sso_region = us-east-1

[sso-session other]
sso_start_url = https://other.example.com/start
`;
const ini = parseIni(CONFIG);
assert.deepEqual(ini.map((s) => `${s.kind}:${s.name}`), ["profile:default", "sso-session:my-sso", "profile:dev", "profile:old", "sso-session:other"]);
assert.equal(ini[2].keys.max_concurrent_requests, undefined);
const logins = ssoLogins(CONFIG);
assert.deepEqual(logins, [
  { name: "my-sso", kind: "sso-session", cacheKey: "my-sso", probe: "dev" },
  { name: "other", kind: "sso-session", cacheKey: "other", probe: null },
  { name: "old", kind: "profile", cacheKey: "https://legacy.example.com/start", probe: "old" },
]);
assert.equal(pickLogin(logins, ""), null);
assert.equal(pickLogin(logins, "other").name, "other");
assert.equal(pickLogin(logins, "gone"), null);
assert.equal(pickLogin(logins.slice(0, 1), "").name, "my-sso");
assert.deepEqual(ssoLogins(""), []);

assert.deepEqual(loginArgs(logins[0]), ["sso", "login", "--sso-session", "my-sso", "--no-browser", "--use-device-code"]);
assert.deepEqual(loginArgs(logins[2]), ["sso", "login", "--profile", "old", "--no-browser", "--use-device-code"]);

// Only a plain timestamp gets through from the cache.
assert.equal(parseExpiry("2030-01-01T13:00:00Z\n"), now + H);
assert.equal(parseExpiry("2030-01-01T13:00:00.000Z"), now + H);
assert.equal(parseExpiry("2030-01-01T14:00:00+01:00"), now + H);
assert.equal(parseExpiry(""), null);
assert.equal(parseExpiry('{"accessToken": "x", "expiresAt": "2030-01-01T13:00:00Z"}'), null);
assert.equal(parseExpiry("aoaAAAAA-secret"), null);
assert.equal(parseMtime("1893499200\n"), 1893499200000);
assert.equal(parseMtime("stat: nope"), null);
assert.equal(parseMtime(""), null);

// When the shown login began.
const prev = now + 40 * M;
assert.equal(sinceAfter({ prevExpiry: prev, nextExpiry: now + H, since: 5, wasOff: false, now }), now, "early jump is a login");
assert.equal(sinceAfter({ prevExpiry: now + 5 * M, nextExpiry: now + H, since: 5, wasOff: false, now }), 5, "late jump is a renewal");
assert.equal(sinceAfter({ prevExpiry: now - M, nextExpiry: now + H, since: 5, wasOff: true, now }), now, "after off it is a login");
assert.equal(sinceAfter({ prevExpiry: prev, nextExpiry: prev, since: 5, wasOff: false, now }), 5);
assert.equal(sinceAfter({ prevExpiry: null, nextExpiry: now + H, since: null, wasOff: false, now }), null, "first look knows nothing");
assert.equal(sinceAfter({ prevExpiry: null, nextExpiry: now + H, since: null, wasOff: true, now }), now);
assert.equal(sinceAfter({ prevExpiry: prev, nextExpiry: now - M, since: 5, wasOff: false, now }), 5);
assert.ok(REFRESH_WINDOW === 15 * M);

// The SSO light.
assert.deepEqual(ssoState({ expiry: null, probe: null, since: null, sessionHours: 8, now }), { state: "unknown", left: null });
assert.deepEqual(ssoState({ expiry: now - M, probe: null, since: null, sessionHours: 8, now }), { state: "off", left: null });
assert.deepEqual(ssoState({ expiry: now - M, probe: false, since: now - H, sessionHours: 8, now }), { state: "off", left: null });
assert.deepEqual(ssoState({ expiry: now - M, probe: true, since: null, sessionHours: 8, now }), { state: "on", left: null });
assert.deepEqual(ssoState({ expiry: now + H, probe: null, since: now - 3 * H, sessionHours: 8, now }), { state: "on", left: 5 * H });
assert.deepEqual(ssoState({ expiry: now + H, probe: null, since: now - 7.5 * H, sessionHours: 8, now }), { state: "soon", left: 0.5 * H });
assert.deepEqual(ssoState({ expiry: now + H, probe: null, since: now - 9 * H, sessionHours: 8, now }), { state: "on", left: null });

// The CodeArtifact light.
assert.deepEqual(caState({ mtime: null, hours: 12, now }), { state: "unknown", left: null });
assert.deepEqual(caState({ mtime: now - 3 * H, hours: 12, now }), { state: "on", left: 9 * H });
assert.deepEqual(caState({ mtime: now - 11.5 * H, hours: 12, now }), { state: "soon", left: 0.5 * H });
assert.deepEqual(caState({ mtime: now - 13 * H, hours: 12, now }), { state: "off", left: 0 });

assert.equal(fmtLeft(null), "");
assert.equal(fmtLeft(0), "");
assert.equal(fmtLeft(20 * 1000), "1m");
assert.equal(fmtLeft(45 * M), "45m");
assert.equal(fmtLeft(5.9 * H), "5h");
assert.equal(fmtLeft(72 * H), "3d");

assert.equal(runAddress('{"address":"t7","argv":["sh"]}'), "t7");
assert.equal(runAddress('noise {"address": "t12b"} more'), "t12b");
assert.equal(runAddress("error: nope"), null);

// Failure lines never carry a token or a URL.
assert.equal(lastLine("Fetching...\nFailed to get the token. Check the profile.\n"), "Failed to get the token. Check the profile.");
assert.equal(lastLine("token abcdefghijklmnopqrstuvwxyz0123456789ABCD"), "token …");
assert.equal(lastLine("see https://example.com/x?y=z now"), "see https://… now");
assert.equal(lastLine("x".repeat(30) + " " + "y ".repeat(100)).length, 158);
assert.equal(lastLine(""), "");
console.log("ok");
