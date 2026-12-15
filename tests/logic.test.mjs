import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addInterval, dueDate, bucket, dueLabel, freqLabel, makeTask,
  applyTemplate, seedState, markDone, daysBetween,
} from "../logic.js";
import { parseImport } from "../store.js";

test("addInterval: days and weeks", () => {
  assert.equal(addInterval("2026-12-15", 1, "day"), "2026-12-16");
  assert.equal(addInterval("2026-12-15", 2, "week"), "2026-12-29");
  assert.equal(addInterval("2026-12-30", 3, "day"), "2027-01-02"); // year rollover
});

test("addInterval: months clamp to month end", () => {
  assert.equal(addInterval("2026-01-31", 1, "month"), "2026-02-28");
  assert.equal(addInterval("2028-01-31", 1, "month"), "2028-02-29"); // leap year
  assert.equal(addInterval("2026-11-30", 3, "month"), "2027-02-28");
  assert.equal(addInterval("2026-12-15", 6, "month"), "2027-06-15");
});

test("addInterval: years, including leap day", () => {
  assert.equal(addInterval("2026-12-15", 1, "year"), "2027-12-15");
  assert.equal(addInterval("2028-02-29", 1, "year"), "2029-02-28");
});

test("due date comes from lastDone, else start", () => {
  const t = makeTask({ areaId: "a", name: "Dust", every: 1, unit: "week", lastDone: "2026-12-01" }, "2026-12-15");
  assert.equal(dueDate(t), "2026-12-08");
  const n = makeTask({ areaId: "a", name: "New", every: 1, unit: "week" }, "2026-12-15");
  assert.equal(dueDate(n), "2026-12-15");
});

test("skipping a task keeps it overdue until actually done, then resets from the done date", () => {
  const today = "2026-12-20";
  let t = makeTask({ areaId: "a", name: "Dust", every: 1, unit: "week", lastDone: "2026-12-01" }, today);
  assert.equal(bucket(t, today), "overdue");
  assert.equal(dueLabel(t, today), "12 days overdue");
  t = markDone(t, today);
  assert.equal(dueDate(t), "2026-12-27"); // from completion date, not the old schedule
  assert.equal(bucket(t, today), "week");
});

test("buckets and labels", () => {
  const today = "2026-12-15";
  const mk = (lastDone) => makeTask({ areaId: "a", name: "x", every: 1, unit: "week", lastDone }, today);
  assert.equal(bucket(mk("2026-12-08"), today), "today");
  assert.equal(dueLabel(mk("2026-12-08"), today), "Due today");
  assert.equal(bucket(mk("2026-12-09"), today), "week");
  assert.equal(dueLabel(mk("2026-12-09"), today), "Due tomorrow");
  assert.equal(dueLabel(mk("2026-12-14"), today), "Due in 6 days");
  assert.equal(dueLabel(mk("2026-12-07"), today), "1 day overdue");
  assert.equal(bucket(mk("2026-12-15"), today), "week");
  assert.equal(freqLabel({ every: 1, unit: "month" }), "Monthly");
  assert.equal(freqLabel({ every: 3, unit: "month" }), "Every 3 months");
});

test("makeTask sanitises bad input", () => {
  const t = makeTask({ areaId: "a", name: "  Spaced  ", every: "0", unit: "fortnight" }, "2026-12-15");
  assert.equal(t.name, "Spaced");
  assert.equal(t.every, 1);
  assert.equal(t.unit, "week");
});

test("seed: room areas, templates applied, tasks staggered", () => {
  const today = "2026-12-15";
  const s = seedState(today);
  const names = s.areas.map((a) => a.name);
  for (const n of ["Desk", "Queen bed", "Wardrobe", "Shelf 1", "Shelf 4", "Cabinet drawer 1", "Cabinet drawer 4"]) assert.ok(names.includes(n), n);
  assert.equal(s.areas.length, 12);
  // 4 shelves x 3 + 4 drawers x 2 + desk 5 + bed 7 + wardrobe 4 + room 8
  assert.equal(s.tasks.length, 12 + 8 + 5 + 7 + 4 + 8);
  assert.ok(s.tasks.every((t) => s.areas.some((a) => a.id === t.areaId)));
  // not everything lands on day one
  const dueNow = s.tasks.filter((t) => dueDate(t) <= today).length;
  assert.ok(dueNow < s.tasks.length / 2, `too many due immediately: ${dueNow}`);
  // weekly tasks start within the first week
  for (const t of s.tasks.filter((t) => t.unit === "week")) assert.ok(daysBetween(today, dueDate(t)) <= 7);
});

test("applyTemplate creates tasks only for the target area", () => {
  const s = seedState("2026-12-15");
  const before = s.tasks.length;
  const added = applyTemplate(s, "tpl-shelf", "area-x", "2026-12-15");
  assert.equal(added.length, 3);
  assert.ok(added.every((t) => t.areaId === "area-x"));
  assert.equal(s.tasks.length, before); // pure: caller decides to push
  assert.deepEqual(applyTemplate(s, "nope", "a", "2026-12-15"), []);
});

test("parseImport accepts valid exports and rejects junk", () => {
  const s = seedState("2026-12-15");
  const ok = parseImport(JSON.stringify({ app: "dorset-hq", data: s }));
  assert.equal(ok.tasks.length, s.tasks.length);
  assert.throws(() => parseImport("{}"));
  assert.throws(() => parseImport(JSON.stringify({ areas: [{ id: 1 }], tasks: [], templates: [] })));
  assert.throws(() => parseImport("not json"));
});
