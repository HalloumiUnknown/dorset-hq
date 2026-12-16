// Who is signed in, loading the household's data, and saving changes. Every rule about who may
// see or change what is enforced by the database (Row Level Security); the app only follows along.
import { session, signIn, signOut, rest, rpc, q, ApiError, isOffline } from "./api.js";
import { HOUSE_EMAIL } from "./config.js";
import { toLocal, diff } from "./sync.js";

const CACHE = "dorsethq.cache";      // last data seen, so the app opens offline
const LABEL = "dorsethq.deviceLabel";

// kind: which session talks to the database ("me" or "house"). readOnly: a house phone.
export const ctx = { kind: null, hid: null, userId: null, email: "", role: null, status: null, readOnly: true, householdName: "", displayName: "" };
export const isAdmin = () => ctx.kind === "me" && ctx.status === "active" && (ctx.role === "owner" || ctx.role === "admin");
export const deviceLabel = () => localStorage.getItem(LABEL) || "";

const eq = (v) => ["eq", v];
const readCache = () => { try { return JSON.parse(localStorage.getItem(CACHE)); } catch { return null; } };

// Work out who this is. Returns "out" | "onboard" | "pending" | "ready".
export async function resolve() {
  const me = session("me"), house = session("house");
  const cache = readCache();
  if (me) {
    Object.assign(ctx, { kind: "me", userId: me.user.id, email: me.user.email ?? "", readOnly: false });
    let rows;
    try {
      rows = await rest("me", "GET", "household_members", { query: q({ select: "household_id,role,status,display_name,households(name)", user_id: eq(me.user.id) }) });
    } catch (e) {
      if (isOffline(e) && cache?.who === me.user.id) { Object.assign(ctx, cache.ctx); return "ready"; }
      if (!session("me")) return resolve();   // the sign-in expired: fall back to the house login
      throw e;
    }
    const m = rows.find((r) => r.status === "active") ?? rows[0];
    if (!m) { Object.assign(ctx, { hid: null, role: null, status: null }); return "onboard"; }
    Object.assign(ctx, { hid: m.household_id, role: m.role, status: m.status, householdName: m.households?.name ?? "", displayName: m.display_name ?? "" });
    return m.status === "active" ? "ready" : "pending";
  }
  if (house) {
    Object.assign(ctx, { kind: "house", userId: house.user.id, email: "", role: null, status: null, readOnly: true, displayName: "" });
    try {
      ctx.hid = await rpc("house", "register_house_device", { device_label: deviceLabel() || "Phone" });
      if (!ctx.hid) throw new ApiError("The house login isn't set up yet.", 403);
    } catch (e) {
      if (isOffline(e) && cache?.who === "house") { Object.assign(ctx, cache.ctx); return "ready"; }
      await signOut("house");
      throw e;
    }
    return "ready";
  }
  return "out";
}

// Everything this person may see in the household, mapped to the app's state.
export async function load() {
  const by = { household_id: eq(ctx.hid) };
  const get = (table, extra = {}) => rest(ctx.kind, "GET", table, { query: q({ select: "*", ...by, ...extra }) });
  try {
    const [plan_shapes, areas, tasks, completions, hh] = await Promise.all([
      get("plan_shapes"), get("areas"), get("tasks"),
      get("task_completions", { order: "done_on.asc" }),
      rest(ctx.kind, "GET", "households", { query: q({ select: "name", id: eq(ctx.hid) }) }),
    ]);
    ctx.householdName = hh[0]?.name ?? ctx.householdName;
    const rows = { plan_shapes, areas, tasks, completions };
    localStorage.setItem(CACHE, JSON.stringify({ who: ctx.kind === "house" ? "house" : ctx.userId, ctx: { ...ctx }, rows }));
    return toLocal(rows);
  } catch (e) {
    const c = readCache();
    if (isOffline(e) && c?.rows && c.ctx?.hid === ctx.hid) return toLocal(c.rows);
    throw e;
  }
}

// Send what changed between base and cur. Adding something that's already there (a retry after
// a dropped connection) is fine; a change the database refuses throws.
export async function push(base, cur) {
  if (ctx.readOnly || !ctx.hid) return 0;
  const ops = diff(base, cur, ctx.hid, { admin: isAdmin() });
  await run(ops);
  return ops.length;
}

export async function run(ops) {
  for (const o of ops) {
    const filter = o.match ? Object.fromEntries(Object.entries(o.match).map(([k, v]) => [k, eq(v)])) : {};
    try {
      if (o.method === "POST") await rest(ctx.kind, "POST", o.table, { body: o.body, prefer: "return=minimal" });
      else {
        // Ask for the changed rows back: none means the database didn't allow it.
        const res = await rest(ctx.kind, o.method, o.table, { query: q({ ...filter, select: "household_id" }), body: o.body, prefer: "return=representation" });
        if (o.method === "PATCH" && !res?.length) throw new ApiError("You're not allowed to change that.", 403);
      }
    } catch (e) {
      if (o.method === "POST" && e.status === 409 && e.code === "23505") continue;   // already saved
      throw e;
    }
  }
}

// ---------- signing in and out ----------
export async function houseSignIn(password, label) {
  localStorage.setItem(LABEL, label.trim().slice(0, 60));
  await signIn("house", HOUSE_EMAIL, password);
}
export const meSignIn = (email, password) => signIn("me", email.trim(), password);
export async function meSignOut() { await signOut("me"); localStorage.removeItem(CACHE); }
export async function signOutAll() { await signOut("me"); await signOut("house"); localStorage.removeItem(CACHE); }
export const hasHouseSession = () => !!session("house");

// ---------- joining ----------
async function setName(hid, name) {
  if (!name?.trim()) return;
  await rest("me", "PATCH", "household_members", { query: q({ household_id: eq(hid), user_id: eq(ctx.userId) }), body: { display_name: name.trim().slice(0, 60) }, prefer: "return=minimal" });
}
export async function createHousehold(name, myName) { const hid = await rpc("me", "create_household", { hname: name.trim() }); await setName(hid, myName); }
export async function joinHousehold(code, myName) { const hid = await rpc("me", "join_household", { invite_code: code.trim().toLowerCase() }); await setName(hid, myName); }
export const setMyName = (name) => setName(ctx.hid, name);
export const leaveHousehold = () => rest("me", "DELETE", "household_members", { query: q({ household_id: eq(ctx.hid), user_id: eq(ctx.userId) }) });

// ---------- admin ----------
const list = (table, extra = {}) => rest("me", "GET", table, { query: q({ select: "*", household_id: eq(ctx.hid), ...extra }) });
export const members = () => list("household_members", { order: "joined_at.asc" });
export const approve = (uid) => rpc("me", "approve_member", { hid: ctx.hid, uid });
export const setRole = (uid, role) => rpc("me", "set_member_role", { hid: ctx.hid, uid, new_role: role });
export const removeMember = (uid) => rest("me", "DELETE", "household_members", { query: q({ household_id: eq(ctx.hid), user_id: eq(uid) }) });

export const invites = () => list("invites", { order: "created_at.desc" });
export async function createInvite(days = 7) {
  const expires_at = new Date(Date.now() + days * 864e5).toISOString();
  const r = await rest("me", "POST", "invites", { body: { household_id: ctx.hid, expires_at }, prefer: "return=representation" });
  return r[0].code;
}
export const deleteInvite = (code) => rest("me", "DELETE", "invites", { query: q({ code: eq(code) }) });

export const devices = () => list("house_devices", { order: "last_seen.desc" });
export const setHouseAccount = () => rpc("me", "set_house_account", { hid: ctx.hid, account_email: HOUSE_EMAIL });
export const revokeDevice = (sid) => rpc("me", "revoke_house_device", { sid });
export const revokeAllDevices = () => rpc("me", "revoke_all_house_devices", { hid: ctx.hid });
export const forgetDevice = (sid) => rest("me", "DELETE", "house_devices", { query: q({ session_id: eq(sid) }) });

export const roomPeople = () => list("area_members");
export const addToRoom = (aid, uid) => rest("me", "POST", "area_members", { body: { area_id: aid, household_id: ctx.hid, user_id: uid }, prefer: "return=minimal" });
export const leaveRoom = (aid) => rest("me", "DELETE", "area_members", { query: q({ area_id: eq(aid), user_id: eq(ctx.userId) }) });
export const setAccess = (aid, access) => rpc("me", "set_area_access", { aid, new_access: access });
export const houseInfo = () => rest("me", "GET", "households", { query: q({ select: "house_user_id", id: eq(ctx.hid) }) });
