// A small Supabase client of our own (no third-party library): password sign-in, token refresh and
// REST calls. Two sessions can be kept at once: "house" (the shared viewing login) and "me".
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const KEY = { house: "dorsethq.auth.house", me: "dorsethq.auth.me" };
const sessions = { house: read("house"), me: read("me") };

function read(kind) {
  try { const s = JSON.parse(localStorage.getItem(KEY[kind])); return s?.access_token && s?.refresh_token ? s : null; } catch { return null; }
}
function write(kind, s) {
  sessions[kind] = s;
  if (s) localStorage.setItem(KEY[kind], JSON.stringify(s));
  else localStorage.removeItem(KEY[kind]);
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

function keep(kind, d) {
  const s = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: d.expires_at ?? Math.floor(Date.now() / 1000) + (d.expires_in ?? 3600), user: { id: d.user?.id, email: d.user?.email } };
  write(kind, s);
  return s;
}

export const session = (kind) => sessions[kind];

export async function signIn(kind, email, password) {
  try {
    return keep(kind, await call("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } }));
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) throw new ApiError("Wrong email or password.", 400, e.code);
    throw e;
  }
}

// Signs out this device only (scope=local), never every phone using the same login.
export async function signOut(kind) {
  const s = sessions[kind];
  write(kind, null);
  if (s) { try { await call("/auth/v1/logout?scope=local", { method: "POST", token: s.access_token }); } catch {} }
}

let refreshing = {};
async function token(kind) {
  const s = sessions[kind];
  if (!s) throw new ApiError("Not signed in", 401);
  if (s.expires_at - 60 > Date.now() / 1000) return s.access_token;
  refreshing[kind] ??= call("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: s.refresh_token } })
    .then((d) => keep(kind, d).access_token)
    .catch((e) => { if (e instanceof ApiError) write(kind, null); throw e; })
    .finally(() => { delete refreshing[kind]; });
  return refreshing[kind];
}

// REST on the database. `query` is a PostgREST query string (filters are built by the caller with q()).
export async function rest(kind, method, table, { query = "", body, prefer } = {}) {
  const t = await token(kind);
  return call(`/rest/v1/${table}${query ? "?" + query : ""}`, { method, token: t, body, headers: prefer ? { Prefer: prefer } : {} });
}
export async function rpc(kind, fn, args = {}) {
  const t = await token(kind);
  return call(`/rest/v1/rpc/${fn}`, { method: "POST", token: t, body: args });
}

// Build a PostgREST query string; values are URL-encoded. q({ select: "*", id: ["eq", x] })
export function q(params) {
  return Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(Array.isArray(v) ? `${v[0]}.${v[1]}` : v)}`).join("&");
}
