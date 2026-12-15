import { test } from "node:test";
import assert from "node:assert/strict";
import {
  snap, rectPts, pointInPoly, polyArea, centroid, footprint, itemCentre, rotateItem, roomAt,
  fitView, zoomAt, toWorld, isNear, clampScale, MAX_SCALE, MIN_SCALE, NEAR_SCALE,
  ensurePlan, validPlan, removeArea, findOnPlan, nextName, dueCounts, FURNITURE, planBounds,
} from "../plan.js";
import { seedState } from "../logic.js";
import { parseImport } from "../store.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("snap rounds to the 10 cm grid without float noise", () => {
  assert.equal(snap(1.04), 1);
  assert.equal(snap(1.06), 1.1);
  assert.equal(snap(0.30000000000000004), 0.3);
  assert.equal(snap(-0.26), -0.3);
});

test("polygon geometry", () => {
  const sq = rectPts(0, 0, 4, 3);
  assert.equal(polyArea(sq), 12);
  assert.deepEqual(centroid(sq), [2, 1.5]);
  assert.ok(pointInPoly([1, 1], sq));
  assert.ok(!pointInPoly([5, 1], sq));
  const L = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]; // L-shaped room
  assert.equal(polyArea(L), 12);
  assert.ok(pointInPoly([1, 3], L));
  assert.ok(!pointInPoly([3, 3], L));
});

test("rotation swaps the footprint and keeps the centre", () => {
  const it = { x: 0, y: 0, w: 2, h: 1, rot: 0 };
  const r = rotateItem(it);
  assert.equal(r.rot, 90);
  assert.deepEqual(footprint(r), { w: 1, h: 2 });
  assert.deepEqual(itemCentre(r), itemCentre(it));
  assert.equal(rotateItem(rotateItem(rotateItem(r))).rot, 0);
});

test("view: fit, zoom about a point, clamp", () => {
  const v = fitView({ minX: 0, minY: 0, maxX: 10, maxY: 5 }, 1000, 600, 0);
  assert.equal(v.s, 100); // width-limited
  close(v.ty, 50);        // vertically centred
  const z = zoomAt(v, 2, 300, 200);
  const before = toWorld(v, 300, 200), after = toWorld(z, 300, 200);
  close(before[0], after[0]); close(before[1], after[1]);
  assert.equal(clampScale(1e9), MAX_SCALE);
  assert.equal(clampScale(0), MIN_SCALE);
  assert.ok(isNear({ s: NEAR_SCALE }) && !isNear({ s: NEAR_SCALE - 1 }));
});

test("ensurePlan: sample house, existing furniture placed in Bedroom 1", () => {
  const s = seedState("2026-12-15");
  const tasksBefore = s.tasks.length;
  assert.equal(ensurePlan(s), true);
  assert.equal(ensurePlan(s), false); // idempotent
  const lv = s.plan.levels[0];
  assert.equal(lv.rooms.length, 8);
  const bed1 = lv.rooms.find((r) => s.areas.find((a) => a.id === r.areaId).name === "Bedroom 1");
  assert.ok(bed1, "old 'Room (general)' area becomes Bedroom 1");
  assert.equal(lv.items.length, 11); // bed, desk, wardrobe, 4 shelves, 4 drawers
  for (const it of lv.items) {
    assert.equal(roomAt(lv, itemCentre(it))?.id, bed1.id, "furniture sits inside Bedroom 1");
    const f = footprint(it);
    assert.ok(it.x >= 0 && it.y >= 0 && it.x + f.w <= 4 && it.y + f.h <= 4, "within the walls");
  }
  assert.equal(s.tasks.length, tasksBefore, "no tasks lost");
  assert.ok(validPlan(s.plan));
});

test("removeArea: removing a room removes its furniture and their tasks", () => {
  const s = seedState("2026-12-15");
  ensurePlan(s);
  const lv = s.plan.levels[0];
  const bed1 = lv.rooms[0];
  removeArea(s, bed1.areaId);
  assert.equal(lv.rooms.length, 7);
  assert.equal(lv.items.length, 0);
  assert.equal(s.tasks.length, 0); // all seed tasks belonged to Bedroom 1 and its furniture
  assert.equal(findOnPlan(s, bed1.areaId), null);
});

test("removeArea: removing one item leaves the rest", () => {
  const s = seedState("2026-12-15");
  ensurePlan(s);
  const it = s.plan.levels[0].items[0];
  const n = s.tasks.filter((t) => t.areaId === it.areaId).length;
  const before = s.tasks.length;
  removeArea(s, it.areaId);
  assert.equal(s.plan.levels[0].items.length, 10);
  assert.equal(s.tasks.length, before - n);
});

test("nextName numbers duplicates", () => {
  const s = { areas: [{ name: "Shelf" }, { name: "Shelf 2" }] };
  assert.equal(nextName(s, "Desk"), "Desk");
  assert.equal(nextName(s, "Shelf"), "Shelf 3");
});

test("dueCounts counts overdue and due-today for the given areas only", () => {
  const today = "2026-12-15";
  const tasks = [
    { areaId: "a", every: 1, unit: "week", lastDone: "2026-12-01", start: today }, // overdue
    { areaId: "a", every: 1, unit: "week", lastDone: "2026-12-08", start: today }, // today
    { areaId: "a", every: 1, unit: "week", lastDone: "2026-12-14", start: today }, // later
    { areaId: "b", every: 1, unit: "week", lastDone: "2026-12-01", start: today },
  ];
  assert.deepEqual(dueCounts(tasks, ["a"], today), { overdue: 1, today: 1, total: 2 });
});

test("validPlan rejects malformed plans; import falls back to the sample", () => {
  const s = seedState("2026-12-15");
  ensurePlan(s);
  const bad = structuredClone(s.plan);
  bad.levels[0].items[0].type = "rocket";
  assert.equal(validPlan(bad), false);
  assert.equal(validPlan({ levels: [{ id: "x", rooms: [{ id: "r", areaId: "a", pts: [[0, 0], [1, "1"], [1, 0]] }], items: [] }] }), false);
  assert.equal(validPlan(null), false);
  const imported = parseImport(JSON.stringify({ data: { ...s, plan: bad } }));
  assert.ok(validPlan(imported.plan));
  assert.ok(imported.plan.levels[0].items.every((i) => i.type in FURNITURE));
});

test("planBounds covers rooms and furniture", () => {
  const b = planBounds({ rooms: [{ pts: rectPts(0, 0, 4, 4) }], items: [{ x: 5, y: 5, w: 1, h: 2, rot: 90 }] });
  assert.deepEqual(b, { minX: 0, minY: 0, maxX: 7, maxY: 6 });
});

import { insertVertex, removeVertexIfMerged, validLayout, mergeLayout } from "../plan.js";

test("corners: add in the middle of an edge, remove by dropping on a neighbour", () => {
  const sq = rectPts(0, 0, 4, 4);
  const five = insertVertex(sq, 1); // edge (4,0)-(4,4)
  assert.deepEqual(five[2], [4, 2]);
  assert.equal(five.length, 5);
  five[2] = [4.1, 0.1]; // dragged onto corner (4,0)
  assert.deepEqual(removeVertexIfMerged(five, 2), sq);
  assert.equal(removeVertexIfMerged(sq, 0).length, 4, "far from neighbours: kept");
  const tri = [[0, 0], [1, 0], [1, 0.05]];
  assert.equal(removeVertexIfMerged(tri, 2).length, 3, "never below 3 corners");
});

const layout = {
  app: "dorset-hq-layout",
  rooms: [
    { name: "Room A", from: "Bedroom 1", pts: rectPts(10, 10, 3, 3) },
    { name: "Kitchen", pts: rectPts(13, 10, 4, 3) },
    { name: "Yard", outdoor: true, pts: rectPts(10, 0, 7, 9) },
  ],
};

test("validLayout accepts layouts and rejects junk", () => {
  assert.ok(validLayout(layout));
  assert.equal(validLayout({ ...layout, app: "x" }), false);
  assert.equal(validLayout({ ...layout, rooms: [{ name: "", pts: rectPts(0, 0, 1, 1) }] }), false);
  assert.equal(validLayout({ ...layout, rooms: [{ name: "A", pts: [[0, 0], [1, 1]] }] }), false);
  assert.equal(validLayout({ ...layout, rooms: [{ name: "A", outdoor: "yes", pts: rectPts(0, 0, 1, 1) }] }), false);
});

test("mergeLayout replaces rooms but keeps every task and moves furniture with its room", () => {
  const s = seedState("2026-12-15");
  ensurePlan(s);
  const tasks = s.tasks.length;
  const bed1 = s.plan.levels[0].rooms[0];
  const first = { ...s.plan.levels[0].items[0] };
  const r = mergeLayout(s, structuredClone(layout));
  const lv = s.plan.levels[0];
  assert.equal(r.rooms, 3);
  assert.equal(s.tasks.length, tasks, "no tasks lost");
  const roomA = lv.rooms.find((x) => s.areas.find((a) => a.id === x.areaId).name === "Room A");
  assert.equal(roomA.areaId, bed1.areaId, "Bedroom 1 became Room A, keeping its tasks");
  assert.ok(lv.items.every((i) => i.roomId === roomA.id), "furniture followed");
  const moved = lv.items.find((i) => i.id === first.id);
  assert.deepEqual([moved.x, moved.y], [first.x + 10, first.y + 10], "same place relative to the room corner");
  assert.ok(lv.rooms.find((x) => x.outdoor), "outdoor flag kept");
  assert.ok(!s.areas.some((a) => a.name === "Bedroom 2"), "empty sample rooms are dropped");
  assert.ok(s.areas.some((a) => a.name === "Kitchen"), "same-name room reused");
  assert.ok(validPlan(s.plan));
});
