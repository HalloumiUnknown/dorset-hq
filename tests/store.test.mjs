import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyDb, applyOp, copyListOps, shopName } from "../store.js";

const ME = "u-me";
const fresh = () => {
  const db = emptyDb();
  db.lists.push({ id: "L1", owner_id: ME, name: "Weekly shop", shared: true, household_id: "H" });
  db.items.push({ id: "i1", list_id: "L1", name: "Milk", done: true }, { id: "i2", list_id: "L1", name: "Bread", done: false });
  return db;
};

test("adding fills in what the database would (owner is always me)", () => {
  const db = emptyDb();
  applyOp(db, { method: "POST", table: "tasks", body: { id: "t1", title: "Gym" } }, ME, "now");
  assert.deepEqual(db.tasks[0], { owner_id: ME, household_id: null, shared: false, fixed: false, every: 1, unit: "week", last_done: null, created_at: "now", id: "t1", title: "Gym" });
});

test("replaying the same add (offline retry) doesn't duplicate", () => {
  const db = emptyDb(), op = { method: "POST", table: "house_claims", body: { house_task_id: "j", week: "2026-12-14", household_id: "H" } };
  applyOp(db, op, ME); applyOp(db, op, ME);
  assert.equal(db.claims.length, 1);
  assert.equal(db.claims[0].user_id, ME);
});

test("ticks and edits apply to the matching row only", () => {
  const db = fresh();
  applyOp(db, { method: "PATCH", table: "shopping_items", match: { id: "i2" }, body: { done: true } }, ME);
  assert.deepEqual(db.items.map((i) => i.done), [true, true]);
});

test("deleting a list removes its items too", () => {
  const db = fresh();
  applyOp(db, { method: "DELETE", table: "shopping_lists", match: { id: "L1" } }, ME);
  assert.equal(db.lists.length, 0);
  assert.equal(db.items.length, 0);
});

test("ops for other tables are ignored", () => {
  const db = fresh();
  applyOp(db, { method: "DELETE", table: "household_members", match: {} }, ME);
  assert.equal(db.lists.length, 1);
});

test("a new shop copies every item, unticked, keeping house sharing", () => {
  const db = fresh();
  const ops = copyListOps(db.lists[0], db.items, { newId: "L2", itemIds: ["n1", "n2"], name: "Weekly shop · 16 Dec" });
  assert.deepEqual(ops[0].body, { id: "L2", name: "Weekly shop · 16 Dec", shared: true, household_id: "H" });
  assert.deepEqual(ops.slice(1).map((o) => o.body), [
    { id: "n1", list_id: "L2", name: "Milk", done: false }, { id: "n2", list_id: "L2", name: "Bread", done: false }]);
  for (const op of ops) applyOp(db, op, ME);
  assert.equal(db.items.filter((i) => i.list_id === "L1" && i.done).length, 1, "the original list is untouched");
});

test("copied list names replace the earlier date", () => {
  assert.equal(shopName("Weekly shop", "16 Dec"), "Weekly shop · 16 Dec");
  assert.equal(shopName("Weekly shop · 9 Dec", "16 Dec"), "Weekly shop · 16 Dec");
});
