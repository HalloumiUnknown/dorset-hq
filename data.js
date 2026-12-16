// Keeping the app's data in step with the database. Changes apply on the phone straight away and
// are queued; the queue is sent in order when there's a connection (supermarkets have poor signal).
// The last data seen is kept on the phone so the app opens offline.
import { rest, q, user, isOffline } from "./api.js";
import { emptyDb, applyOp } from "./store.js";
import { todayStr, addDays, weekStart } from "./logic.js";

const CACHE = "dorsethq.data", QUEUE = "dorsethq.queue";
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export let db = emptyDb();
let queue = load(QUEUE) ?? [];
export const status = { offline: false, loaded: false, error: null };
const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn());
export const pending = () => queue.length;

// Show what was there last time (offline start), for this person only.
export function openCache() {
  const c = load(CACHE), me = user();
  if (me && c?.me?.id === me.id) { db = c; for (const op of queue) applyOp(db, op, me.id); status.loaded = true; }
}

// Fetch everything this person may see. Unsent changes are applied on top.
export async function refresh() {
  const me = user();
  if (!me) return;
  const get = (table, params = {}) => rest("GET", table, { query: q({ select: "*", ...params }) });
  try {
    const mine = await get("household_members", { select: "*,households(name)", user_id: ["eq", me.id] });
    const m = mine[0] ?? null, active = m?.status === "active", hid = m?.household_id;
    const today = todayStr(), house = (table, params = {}) => (active ? get(table, { household_id: ["eq", hid], ...params }) : Promise.resolve([]));
    const [tasks, lists, items, members, house_tasks, claims, events, votes, invites] = await Promise.all([
      get("tasks"), get("shopping_lists", { order: "created_at.asc" }), get("shopping_items", { order: "created_at.asc" }),
      house("household_members", { order: "joined_at.asc" }), house("house_tasks", { order: "created_at.asc" }),
      house("house_claims", { week: ["gte", addDays(weekStart(today), -14)] }),   // two weeks back: the rotation rule
      house("events", { day: ["gte", addDays(today, -1)], order: "day.asc" }), house("event_votes"),
      active && m.role === "owner" ? get("invites", { household_id: ["eq", hid], order: "created_at.desc" }) : [],
    ]);
    const next = { ...emptyDb(), me, tasks, lists, items, members, house_tasks, claims, events, votes, invites,
      membership: m && { household_id: m.household_id, user_id: m.user_id, role: m.role, status: m.status, display_name: m.display_name },
      household: m && { id: hid, name: m.households?.name ?? "" } };
    for (const op of queue) applyOp(next, op, me.id);
    db = next;
    status.loaded = true; status.offline = false; status.error = null;
    save(CACHE, db);
  } catch (e) {
    if (isOffline(e)) status.offline = true;
    else throw e;
  } finally { emit(); }
}

let onError = () => {};
export const setErrorHandler = (fn) => { onError = fn; };

// Make changes: shown at once, saved to the database as soon as possible.
export function change(...ops) {
  const me = user()?.id;
  for (const op of ops) { applyOp(db, op, me); queue.push(op); }
  save(QUEUE, queue); save(CACHE, db);
  emit();
  flush();
}

let flushing = false;
export async function flush() {
  if (flushing || !queue.length || !user()) return;
  flushing = true;
  let refused = false;
  try {
    while (queue.length) {
      const op = queue[0];
      try { await send(op); }
      catch (e) {
        if (isOffline(e)) { status.offline = true; return; }
        const already = op.method === "POST" && e.status === 409 && e.code === "23505";   // sent before the signal dropped
        if (!already) { refused = true; onError(e); }
      }
      queue.shift(); save(QUEUE, queue);
      status.offline = false;
    }
  } finally {
    flushing = false;
    emit();
    if (refused) refresh().catch(() => {});   // put back what the database refused
  }
}

function send(op) {
  const filter = q(Object.fromEntries(Object.entries(op.match ?? {}).map(([k, v]) => [k, ["eq", v]])));
  if (op.method === "POST") return rest("POST", op.table, { body: op.body, prefer: "return=minimal" });
  return rest(op.method, op.table, { query: filter, body: op.body, prefer: "return=minimal" });
}

// Sign-out: forget this person's data on the phone.
export function clear() {
  queue = []; db = emptyDb(); status.loaded = false;
  localStorage.removeItem(QUEUE); localStorage.removeItem(CACHE);
}
