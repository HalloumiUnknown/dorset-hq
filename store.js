// The app's copy of the data, and how a change is applied to it. Pure (no network, no DOM), so the
// same change can be applied straight away on the phone and sent to the database later, even
// after time offline. Rows look exactly like the database's.

export const emptyDb = () => ({
  me: null, membership: null, household: null, members: [], invites: [],
  tasks: [], house_tasks: [], claims: [], events: [], votes: [], lists: [], items: [],
});

// Database table -> key in db, and each table's primary key.
export const KEYOF = {
  tasks: "tasks", house_tasks: "house_tasks", house_claims: "claims", events: "events", event_votes: "votes",
  shopping_lists: "lists", shopping_items: "items",
};
const PK = { house_claims: ["house_task_id", "week"], event_votes: ["event_id", "user_id"] };
// What the database fills in for a new row (owner and author are always the signed-in person).
const DEFAULTS = {
  tasks: (me) => ({ owner_id: me, household_id: null, shared: false, fixed: false, every: 1, unit: "week", last_done: null }),
  house_tasks: (me) => ({ created_by: me, variants: [] }),
  house_claims: (me) => ({ user_id: me, done: false }),
  events: (me) => ({ created_by: me, note: "" }),
  event_votes: (me) => ({ user_id: me }),
  shopping_lists: (me) => ({ owner_id: me, household_id: null, shared: false }),
  shopping_items: (me) => ({ added_by: me, done: false }),
};
// Removing a row removes what belongs to it (the database does the same with ON DELETE CASCADE).
const CASCADE = {
  shopping_lists: [["items", "list_id"]],
  house_tasks: [["claims", "house_task_id"]],
  events: [["votes", "event_id"]],
};

const keyOf = (table, row) => (PK[table] ?? ["id"]).map((k) => row[k]).join("|");

// op: { method: "POST" | "PATCH" | "DELETE", table, body?, match? }
export function applyOp(db, op, me, now = new Date().toISOString()) {
  const key = KEYOF[op.table];
  if (!key) return;
  const match = (r) => Object.entries(op.match ?? {}).every(([k, v]) => r[k] === v);
  if (op.method === "POST") {
    const row = { ...DEFAULTS[op.table]?.(me), created_at: now, ...op.body };
    const k = keyOf(op.table, row);
    if (!db[key].some((r) => keyOf(op.table, r) === k)) db[key].push(row);
  } else if (op.method === "PATCH") {
    for (const r of db[key]) if (match(r)) Object.assign(r, op.body);
  } else if (op.method === "DELETE") {
    const gone = db[key].filter(match);
    db[key] = db[key].filter((r) => !match(r));
    for (const [child, fk] of CASCADE[op.table] ?? []) {
      const ids = new Set(gone.map((r) => r.id));
      db[child] = db[child].filter((r) => !ids.has(r[fk]));
    }
  }
}

// "Start a new shop from this list": the same items, all unticked, in a new list.
export function copyListOps(list, items, { newId, itemIds, name }) {
  return [
    { method: "POST", table: "shopping_lists", body: { id: newId, name, shared: list.shared, household_id: list.shared ? list.household_id : null } },
    ...items.map((it, i) => ({ method: "POST", table: "shopping_items", body: { id: itemIds[i], list_id: newId, name: it.name, done: false } })),
  ];
}

// Name for a copied list: "Weekly shop · 16 Dec" (replacing an earlier date).
export const shopName = (name, date) => `${name.replace(/ · \d{1,2} \w{3}$/, "")} · ${date}`.slice(0, 80);
