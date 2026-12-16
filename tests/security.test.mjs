// Static guards for the client: the CSP allows talking only to our own Supabase project, and
// nothing secret or unsafe ends up in the shipped code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { SUPABASE_URL, SUPABASE_KEY } from "../config.js";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const js = readdirSync(new URL("../", import.meta.url)).filter((f) => f.endsWith(".js"));

test("CSP connects only to this site and the one Supabase project", () => {
  const csp = read("index.html").match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const dir = Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dir["connect-src"], ["'self'", SUPABASE_URL]);
  assert.deepEqual(dir["script-src"], ["'self'"]);
  assert.match(SUPABASE_URL, /^https:\/\/[a-z0-9]{20}\.supabase\.co$/);
});

test("only the publishable key is in the client, and no unsafe DOM or eval", () => {
  assert.match(SUPABASE_KEY, /^sb_publishable_/);
  for (const f of js) {
    const src = read(f);
    assert.ok(!/sb_secret_|service_role|eyJhbGciOi/.test(src), `${f} must not contain a secret key or JWT`);
    assert.ok(!/\b(innerHTML|outerHTML|insertAdjacentHTML)\b\s*=|\beval\(|new Function\(/.test(src), `${f} uses an unsafe DOM/eval API`);
  }
});

test("sign-out only ends this device's session", () => {
  assert.match(read("api.js"), /\/auth\/v1\/logout\?scope=local/);
});

test("the version shown in the app matches the service worker", () => {
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8").match(/dorset-hq-v(\d+)/)[1];
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8").match(/APP_VERSION = (\d+)/)[1];
  assert.equal(app, sw);
});
