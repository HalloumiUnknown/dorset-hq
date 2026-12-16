// A small Supabase client of our own (no third-party library): password sign-in, token refresh,
// REST and RPC calls. Talks only to the one project in config.js (the page's CSP enforces that too).
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const KEY = "dorsethq.auth";
let sess = read();

function read() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); return s?.access_token && s?.refresh_token ? s : null; } catch { return null; }
}
function write(s) {
  sess = s;
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
}

export class ApiError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}
// Network trouble (offline) as opposed to the server saying no.
export const isOffline = (e) => !(e instanceof ApiError);

async function call(path, { method = "GET", token, body, headers = {} } = {}) {
  const res = await fetch(SUPABASE_URL + path, {
    method,
    headers: { apikey: SUPABASE_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data?.msg || data?.message || data?.error_description || data?.error || `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, data?.code || data?.error_code);
  }
  return data;
}

function keep(d) {
  write({ access_token: d.access_token, refresh_token: d.refresh_token,
    expires_at: d.expires_at ?? Math.floor(Date.now() / 1000) + (d.expires_in ?? 3600),
    user: { id: d.user?.id ?? sess?.user?.id, email: d.user?.email ?? sess?.user?.email } });
  return sess;
}

export const user = () => sess?.user ?? null;

export async function signIn(email, password) {
  try {
    return keep(await call("/auth/v1/token?grant_type=password", { method: "POST", body: { email: email.trim(), password } }));
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) throw new ApiError("Wrong username or password.", 400, e.code);
    throw e;
  }
}

// Make an account (sign-ups must be on in Supabase, with email confirmation off: usernames
// can't receive mail). Joining the house still needs an invite code and the admin's approval.
export async function signUp(email, password) {
  let d;
  try { d = await call("/auth/v1/signup", { method: "POST", body: { email: email.trim(), password } }); }
  catch (e) {
    if (e instanceof ApiError && /registered|exists/i.test(e.message)) throw new ApiError("That username is taken. Try another.", e.status, e.code);
    if (e instanceof ApiError && /signups? (are )?not allowed|disabled/i.test(e.message)) throw new ApiError("New accounts are switched off. Ask the house admin.", e.status, e.code);
    throw e;
  }
  if (!d?.access_token) throw new ApiError("Account made, but it needs email confirmation, which usernames can't do. Ask the house admin to turn off \"Confirm email\" in Supabase.", 400);
  return keep(d);
}

// Signs out this device only.
export async function signOut() {
  const s = sess;
  write(null);
  if (s) { try { await call("/auth/v1/logout?scope=local", { method: "POST", token: s.access_token }); } catch {} }
}

let refreshing = null;
async function token() {
  if (!sess) throw new ApiError("Not signed in", 401);
  if (sess.expires_at - 60 > Date.now() / 1000) return sess.access_token;
  refreshing ??= call("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: sess.refresh_token } })
    .then((d) => keep(d).access_token)
    .catch((e) => { if (e instanceof ApiError) write(null); throw e; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function rest(method, table, { query = "", body, prefer } = {}) {
  return call(`/rest/v1/${table}${query ? "?" + query : ""}`, { method, token: await token(), body, headers: prefer ? { Prefer: prefer } : {} });
}
export async function rpc(fn, args = {}) {
  return call(`/rest/v1/rpc/${fn}`, { method: "POST", token: await token(), body: args });
}

// Build a PostgREST query string; values are URL-encoded. q({ select: "*", id: ["eq", x] })
export function q(params) {
  return Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(Array.isArray(v) ? `${v[0]}.${v[1]}` : v)}`).join("&");
}
