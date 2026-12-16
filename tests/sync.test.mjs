import { test } from "node:test";
import assert from "node:assert/strict";
import { toLocal, diff, uploadOps, looksPrivate } from "../sync.js";
import { validPlan, removeArea } from "../plan.js";

const H = "hid-1";
const sq = (x) => [[x, 0], [x + 2, 0], [x + 2, 2], [x, 2]];
const rows = () => ({
  plan_shapes: [
    { area_id: "r-kitchen", household_id: H, label: "Kitchen", pts: sq(0), outdoor: false, surface: null, sort: 0 },
    { area_id: "r-locked", household_id: H, label: "Bedroom A", pts: sq(3), outdoor: false, surface: null, sort: 1 },
    { area_id: "r-lawn", household_id: H, label: "Lawn", pts: sq(6), outdoor: true, surface: "lawn", sort: 2 },
  ],
  areas: [
    { id: "r-kitchen", kind: "room", parent_id: null, name: "Kitchen", access: "house", walls: sq(0.5), geo: null },
    { id: "r-lawn", kind: "room", parent_id: null, name: "Lawn", access: "house", walls: null, geo: null },
    { id: "i-fridge", kind: "item", parent_id: "r-kitchen", name: "Fridge", access: "house", walls: null, geo: { type: "fridge", x: 1, y: 1, w: 0.7, h: 0.7, rot: 0 } },
  ],
  tasks: [{ id: "t-1", area_id: "i-fridge", name: "Clean fridge", every: 1, unit: "month", start: "2026-12-01", last_done: null, notes: "", minutes: null }],
  completions: [{ id: "c-1", task_id: "t-1", done_on: "2026-12-02", done_by: "u-1" }],
});

test("toLocal builds a valid plan with locked rooms for outlines you can't open", () => {
  const s = toLocal(rows());
  assert.ok(validPlan(s.plan));
  const lv = s.plan.levels[0];
  assert.deepEqual(lv.rooms.map((r) => [r.label, !!r.locked]), [["Kitchen", false], ["Bedroom A", true], ["Lawn", false]]);
  assert.deepEqual(lv.rooms[0].walls, sq(0.5));
  assert.equal(lv.rooms[2].surface, "lawn");
  assert.equal(lv.items[0].roomId, "r-kitchen");
  assert.equal(s.tasks[0].areaId, "i-fridge");
  assert.deepEqual(s.log[0], { id: "c-1", taskId: "t-1", date: "2026-12-02", by: "u-1" });
  assert.ok(!s.areas.some((a) => a.id === "r-locked"));
});

test("no changes, no writes", () => {
  const s = toLocal(rows());
  assert.deepEqual(diff(s, structuredClone(s), H), []);
});

test("ticking off a task updates it and records a completion; undo removes it", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.tasks[0].lastDone = "2026-12-16";
  cur.log.push({ id: "c-2", taskId: "t-1", date: "2026-12-16" });
  const ops = diff(base, cur, H);
  assert.deepEqual(ops, [
    { method: "POST", table: "task_completions", body: { id: "c-2", household_id: H, task_id: "t-1", done_on: "2026-12-16" } },
    { method: "PATCH", table: "tasks", match: { id: "t-1" }, body: { last_done: "2026-12-16" } },
  ]);
  const undo = diff(cur, base, H);
  assert.deepEqual(undo.map((o) => [o.method, o.table]), [["PATCH", "tasks"], ["DELETE", "task_completions"]]);
});

test("editing walls inside a room changes only that room, never the house outline", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.plan.levels[0].rooms[0].walls[0] = [0.4, 0.4];
  assert.deepEqual(diff(base, cur, H), [{ method: "PATCH", table: "areas", match: { id: "r-kitchen" }, body: { walls: cur.plan.levels[0].rooms[0].walls } }]);
});

test("moving an outline (admin) patches the plan shape, even for a locked room", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.plan.levels[0].rooms[1].pts = sq(4);
  assert.deepEqual(diff(base, cur, H), [{ method: "PATCH", table: "plan_shapes", match: { area_id: "r-locked" }, body: { pts: sq(4) } }]);
});

test("renaming a room renames its area and its outline label", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.areas.find((a) => a.id === "r-kitchen").name = "Galley";
  const ops = diff(base, cur, H);
  assert.deepEqual(ops.map((o) => [o.method, o.table, o.body]), [["PATCH", "areas", { name: "Galley" }], ["PATCH", "plan_shapes", { label: "Galley" }]]);
});

test("for a housemate (not admin), a rename changes their room but never the house outline", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.areas.find((a) => a.id === "r-kitchen").name = "Galley";
  cur.plan.levels[0].rooms[1].pts = sq(4);
  assert.deepEqual(diff(base, cur, H, { admin: false }), [{ method: "PATCH", table: "areas", match: { id: "r-kitchen" }, body: { name: "Galley" } }]);
});

test("new furniture with a task is inserted parent first; removal deletes children first", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.areas.push({ id: "i-new", name: "Plant", kind: "item", templateId: null });
  cur.plan.levels[0].items.push({ id: "x", areaId: "i-new", type: "plant", x: 0.123, y: 0.5, w: 0.45, h: 0.45, rot: 0, roomId: "r-lawn" });
  cur.tasks.push({ id: "t-new", areaId: "i-new", name: "Water", every: 3, unit: "day", start: "2026-12-16", lastDone: null, notes: "", minutes: null });
  const ops = diff(base, cur, H);
  assert.deepEqual(ops.map((o) => [o.method, o.table]), [["POST", "areas"], ["POST", "tasks"]]);
  assert.deepEqual(ops[0].body, { id: "i-new", household_id: H, kind: "item", name: "Plant", parent_id: "r-lawn", geo: { type: "plant", x: 0.12, y: 0.5, w: 0.45, h: 0.45, rot: 0 } });

  const gone = structuredClone(cur);
  removeArea(gone, "r-kitchen");   // completions go with their task (database cascade)
  const d = diff(cur, gone, H);
  assert.deepEqual(d.map((o) => [o.method, o.table, o.match]), [
    ["DELETE", "tasks", { id: "t-1" }],
    ["DELETE", "areas", { id: "i-fridge" }], ["DELETE", "areas", { id: "r-kitchen" }],
  ]);
});

test("furniture outside any room isn't sent (every item needs a room)", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.areas.push({ id: "i-loose", name: "Plant", kind: "item" });
  cur.plan.levels[0].items.push({ id: "i-loose", areaId: "i-loose", type: "plant", x: 0, y: 0, w: 0.45, h: 0.45, rot: 0, roomId: null });
  assert.deepEqual(diff(base, cur, H), []);
});

test("a new room (admin) sends the area, then its outline", () => {
  const base = toLocal(rows()), cur = structuredClone(base);
  cur.areas.push({ id: "r-new", name: "Room", kind: "room", templateId: null });
  cur.plan.levels[0].rooms.push({ id: "r-new", areaId: "r-new", pts: sq(9) });
  const ops = diff(base, cur, H);
  assert.deepEqual(ops.map((o) => [o.method, o.table]), [["POST", "areas"], ["POST", "plan_shapes"]]);
  assert.equal(ops[0].body.access, "house");
  assert.equal(ops[1].body.label, "Room");
});

test("looksPrivate pre-ticks bedrooms and bathrooms only", () => {
  for (const n of ["Sam's room", "Bathroom", "Ensuite", "Bedroom 2"]) assert.ok(looksPrivate(n), n);
  for (const n of ["Kitchen", "Laundry", "Toilet", "Office", "Family & rumpus"]) assert.ok(!looksPrivate(n), n);
});

test("uploadOps: private rooms that aren't yours stay empty; yours get you and your furniture", () => {
  const layout = { app: "dorset-hq-layout", rooms: [
    { name: "Kitchen", pts: sq(0), items: [{ type: "fridge", x: 1, y: 1 }] },
    { name: "Room A", pts: sq(3), items: [{ type: "bed", x: 3.2, y: 0.1 }] },
    { name: "Room B", pts: sq(6), items: [{ type: "desk", x: 6.2, y: 0.1 }] },
    { name: "Lawn", pts: sq(9), surface: "lawn" },
  ] };
  const ops = uploadOps(layout, { private: new Set(["Room A", "Room B"]), mine: new Set(["Room B"]) },
    { hid: H, me: "u-me", existing: [{ area_id: "old-lawn", label: "Lawn" }], today: "2026-12-16" });
  const rooms = ops.filter((o) => o.table === "areas" && o.body.kind === "room");
  assert.deepEqual(rooms.map((o) => [o.body.name, o.body.access]), [["Kitchen", "house"], ["Room A", "private"], ["Room B", "private"]]);
  const a = rooms[1].body.id, b = rooms[2].body.id;
  assert.ok(!ops.some((o) => o.body?.parent_id === a), "no furniture in someone else's room");
  assert.deepEqual(ops.filter((o) => o.table === "area_members").map((o) => o.body), [{ area_id: b, household_id: H, user_id: "u-me" }]);
  const iB = ops.findIndex((o) => o.body?.parent_id === b), mB = ops.findIndex((o) => o.table === "area_members");
  assert.ok(mB < iB, "you're put in the room before its furniture is added");
  assert.ok(ops.some((o) => o.table === "tasks" && o.body.area_id === ops[iB].body.id), "desk gets its template tasks");
  assert.deepEqual(ops.at(-1), { method: "PATCH", table: "plan_shapes", match: { area_id: "old-lawn" }, body: { pts: sq(9), outdoor: true, surface: "lawn", sort: 3 } });
});
