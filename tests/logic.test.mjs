import { test } from "node:test";
import assert from "node:assert/strict";
import * as L from "../logic.js";
import {
  addInterval, addDays, weekStart, weeksBetween, dueDate, occursOn, tasksForDay, freqLabel, lateLabel,
  variantFor, jobLabel, parseJob, midweek, eventStatus, uid, loginEmail, username, validUsername, claimStreakBlocked, fairShare, fairShareBlocked,
} from "../logic.js";

const T = (o) => ({ title: "t", every: 1, unit: "week", fixed: false, start: "2026-12-01", last_done: null, ...o });

test("intervals clamp month ends", () => {
  assert.equal(addInterval("2026-01-31", 1, "month"), "2026-02-28");
  assert.equal(addInterval("2028-02-29", 1, "year"), "2029-02-28");
  assert.equal(addInterval("2026-12-30", 3, "day"), "2027-01-02");
  assert.equal(addInterval("2026-12-16", 2, "week"), "2026-12-30");
});

test("the house week starts on Monday", () => {
  assert.equal(weekStart("2026-12-16"), "2026-12-14");   // Wednesday
  assert.equal(weekStart("2026-12-14"), "2026-12-14");   // Monday
  assert.equal(weekStart("2026-12-20"), "2026-12-14");   // Sunday
  assert.equal(weeksBetween("2026-12-14", "2026-12-28"), 2);
});

test("a normal task counts from when it was last done", () => {
  assert.equal(dueDate(T({})), "2026-12-01");
  assert.equal(dueDate(T({ last_done: "2026-12-10" })), "2026-12-17");
});

test("a fixed task keeps its schedule however late it's done", () => {
  const t = T({ fixed: true, start: "2026-12-01" });   // every Tuesday from 1 Dec
  assert.equal(dueDate(t), "2026-12-01");
  assert.equal(dueDate({ ...t, last_done: "2026-12-03" }), "2026-12-08");
  assert.equal(dueDate({ ...t, last_done: "2026-12-08" }), "2026-12-15");
  const m = T({ fixed: true, unit: "month", start: "2026-01-31" });
  assert.equal(dueDate({ ...m, last_done: "2026-02-28" }), "2026-03-31", "months don't drift after a short month");
});

test("occursOn projects future days", () => {
  const daily = T({ unit: "day", last_done: "2026-12-16" });
  assert.ok(occursOn(daily, "2026-12-17") && occursOn(daily, "2026-12-20"));
  assert.ok(!occursOn(daily, "2026-12-16"));
  const fortnight = T({ every: 2, last_done: "2026-12-16" });
  assert.ok(occursOn(fortnight, "2026-12-30") && !occursOn(fortnight, "2026-12-23"));
  const fixed = T({ fixed: true, start: "2026-12-01", last_done: "2026-12-15" });
  assert.ok(occursOn(fixed, "2026-12-22") && occursOn(fixed, "2026-12-29") && !occursOn(fixed, "2026-12-24"));
});

test("Today shows overdue and due first, then what's done today", () => {
  const today = "2026-12-16";
  const rows = tasksForDay([
    T({ title: "Done", unit: "day", last_done: today }),
    T({ title: "Late", last_done: "2026-12-01" }),   // due 8 Dec
    T({ title: "Due", start: today }),
    T({ title: "Later", start: "2026-12-20" }),
  ], today, today);
  assert.deepEqual(rows.map((r) => [r.task.title, r.done, r.late]), [["Late", false, 8], ["Due", false, 0], ["Done", true, 0]]);
  assert.deepEqual(tasksForDay([T({ title: "Later", start: "2026-12-20" })], "2026-12-20", today).map((r) => r.task.title), ["Later"]);
});

test("labels", () => {
  assert.equal(freqLabel(T({})), "Weekly");
  assert.equal(freqLabel(T({ every: 3, unit: "day", fixed: true })), "Every 3 days · fixed");
  assert.equal(lateLabel(0), "");
  assert.equal(lateLabel(1), "1 day late");
});

test("alternating jobs switch every week", () => {
  const job = { title: "Mow lawn", variants: ["Front", "Back"], start_week: "2026-12-14" };
  assert.equal(variantFor(job, "2026-12-14"), "Front");
  assert.equal(variantFor(job, "2026-12-21"), "Back");
  assert.equal(variantFor(job, "2026-12-28"), "Front");
  assert.equal(variantFor(job, "2026-12-07"), "Back", "works before the start too");
  assert.equal(jobLabel(job, "2026-12-21"), "Mow lawn: Back");
  assert.equal(jobLabel({ title: "Clean kitchen", variants: [], start_week: "2026-12-14" }, "2026-12-21"), "Clean kitchen");
});

test("parseJob reads 'Title: A, B'", () => {
  assert.deepEqual(parseJob("Mow lawn: Front, Back"), { title: "Mow lawn", variants: ["Front", "Back"] });
  assert.deepEqual(parseJob("Clean kitchen"), { title: "Clean kitchen", variants: [] });
  assert.deepEqual(parseJob("Note: just one"), { title: "Note", variants: [] });
});

test("the midweek reminder starts on Wednesday", () => {
  assert.ok(!midweek("2026-12-14") && !midweek("2026-12-15"));
  assert.ok(midweek("2026-12-16") && midweek("2026-12-20"));
});

test("event status matches the database rule (majority yes, organiser counts)", () => {
  const ev = { id: "e", kind: "event", created_by: "a" };
  const members = ["a", "b", "c", "d"];
  const v = (user_id, yes) => ({ event_id: "e", user_id, yes });
  assert.equal(eventStatus(ev, [], members), "pending");
  assert.equal(eventStatus(ev, [v("b", true)], members), "pending");          // 2 of 4 is not a majority
  assert.equal(eventStatus(ev, [v("b", true), v("c", true)], members), "approved");
  assert.equal(eventStatus(ev, [v("b", false), v("c", false)], members), "declined");
  assert.equal(eventStatus(ev, [v("x", true), v("y", true)], members), "pending", "former members don't count");
  assert.equal(eventStatus(ev, [v("a", false)], members), "pending", "the organiser's own vote is ignored");
  assert.equal(eventStatus({ ...ev, kind: "guest" }, [], members), "info");
  assert.equal(eventStatus(ev, [], ["a"]), "approved", "alone in the house");
});

test("usernames become a non-deliverable email; full emails still work", () => {
  assert.equal(loginEmail(" Joe "), "joe@dorset-hq.invalid");
  assert.equal(loginEmail("Someone@Example.com"), "someone@example.com");
  assert.equal(username("joe@dorset-hq.invalid"), "joe");
  assert.equal(username("someone@example.com"), "someone@example.com");
  assert.ok(validUsername("joe") && validUsername("Mary.Jane_2"));
  assert.ok(!validUsername("jo") && !validUsername("joe smith") && !validUsername("a@b") && !validUsername("x".repeat(31)));
});

test("fair rotation: no third week running, unless you're alone", () => {
  const c = (week, user_id, house_task_id = "j") => ({ house_task_id, week, user_id });
  const two = [c("2026-11-30", "a"), c("2026-12-07", "a")];
  assert.ok(claimStreakBlocked(two, "j", "2026-12-14", "a", 3));
  assert.ok(!claimStreakBlocked(two, "j", "2026-12-14", "b", 3), "someone else may");
  assert.ok(!claimStreakBlocked(two, "j", "2026-12-14", "a", 1), "alone in the house");
  assert.ok(!claimStreakBlocked(two, "other", "2026-12-14", "a", 3), "a different job");
  assert.ok(!claimStreakBlocked([c("2026-11-30", "a"), c("2026-12-07", "b")], "j", "2026-12-14", "a", 3), "not in a row");
});

test("fair share: jobs / people rounded up, lifted from Thursday", () => {
  assert.equal(fairShare(5, 5), 1); assert.equal(fairShare(6, 5), 2); assert.equal(fairShare(1, 4), 1); assert.equal(fairShare(3, 1), 3);
  const mine = [{ week: "2026-12-14", user_id: "a" }];
  assert.ok(fairShareBlocked(mine, "2026-12-14", "a", 4, 4, "2026-12-16"), "Wednesday: one each");
  assert.ok(!fairShareBlocked(mine, "2026-12-14", "b", 4, 4, "2026-12-16"), "others still can");
  assert.ok(!fairShareBlocked(mine, "2026-12-14", "a", 4, 4, "2026-12-17"), "Thursday: lifted");
  assert.ok(!fairShareBlocked(mine, "2026-12-14", "a", 6, 4, "2026-12-16"), "6 jobs, 4 people: 2 each");
});

test("uid makes UUIDs", () => assert.match(uid(), /^[0-9a-f-]{36}$/));

test("unticking makes a task due today again", () => {
  const t = { every: 1, unit: "week", fixed: false, start: "2026-01-01", last_done: "2026-12-17" };
  assert.equal(L.untickedLastDone(t, "2026-12-17", "2026-12-03"), "2026-12-03", "remembered value wins");
  assert.equal(L.untickedLastDone(t, "2026-12-17", null), null);
  const back = L.untickedLastDone(t, "2026-12-17");
  assert.equal(L.dueDate({ ...t, last_done: back }), "2026-12-17");
  const m = { every: 1, unit: "month", fixed: false, start: "2026-01-01" };
  assert.equal(L.dueDate({ ...m, last_done: L.untickedLastDone(m, "2026-03-31") }), "2026-03-28", "month clamp lands on or before today");
  const f = { every: 1, unit: "week", fixed: true, start: "2026-12-03", last_done: "2026-12-17" };
  assert.equal(L.dueDate({ ...f, last_done: L.untickedLastDone(f, "2026-12-17") }), "2026-12-17");
});

test("month grid covers the month in whole Monday weeks", () => {
  assert.equal(L.monthOf("2026-12-17"), "2026-12-01");
  const g = L.monthGrid("2026-12-01");
  assert.equal(g[0], "2026-11-30"); assert.equal(g.at(-1), "2027-01-03"); assert.equal(g.length, 35);
  assert.equal(L.monthGrid("2027-02-01").length, 28, "Feb 2027 starts on a Monday");
  for (const m of ["2026-01-01", "2026-06-01", "2027-08-01"]) { const x = L.monthGrid(m); assert.equal(x.length % 7, 0); assert.ok(x.includes(m)); }
});

test("common item search and saved names", () => {
  const items = [{ name: "Cheese (block)" }, { name: "Shredded cheese" }, { name: "Milk" }];
  assert.deepEqual(L.searchItems(items, "chee").map((i) => i.name), ["Cheese (block)", "Shredded cheese"]);
  assert.equal(L.searchItems(items, " ").length, 3);
  assert.equal(L.itemName("Milk", "2 L"), "Milk · 2 L");
  assert.equal(L.itemName(" Milk ", "  "), "Milk");
});

test("common items data is well formed", async () => {
  const { COMMON_ITEMS } = await import("../items.js");
  const names = new Set();
  for (const i of COMMON_ITEMS) {
    assert.ok(i.name && i.category && i.unit && i.options.length, i.name);
    assert.ok(!names.has(i.name), `duplicate ${i.name}`); names.add(i.name);
    assert.ok(L.itemName(i.name, i.options.at(-1)).length <= 120);
  }
});
