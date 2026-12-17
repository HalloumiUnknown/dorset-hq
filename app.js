// The screens. Four tabs: Today, House, Shop, Me. Data and rules live in the database (data.js,
// api.js); dates and repeats in logic.js; this file only draws and reacts to taps.
import * as L from "./logic.js";
import * as D from "./data.js";
import { copyListOps, shopName } from "./store.js";
import { signIn, signUp, signOut, user, rpc, rest, q, isOffline } from "./api.js";
import { h, icon } from "./dom.js";
import { COMMON_ITEMS } from "./items.js";

const APP_VERSION = 17;   // keep equal to VERSION in sw.js (a test checks)

const $ = (s) => document.querySelector(s);
const view = $("#view");
let tab = "today", day = L.todayStr(), openListId = null;

const db = () => D.db;
const me = () => user()?.id;
const today = () => L.todayStr();
const inHouse = () => db().membership?.status === "active";
const isOwner = () => inHouse() && db().membership.role === "owner";
const hid = () => db().membership?.household_id;
const activeIds = () => db().members.filter((m) => m.status === "active").map((m) => m.user_id);
function nameOf(uid) {
  if (uid === me()) return "You";
  const m = db().members.find((x) => x.user_id === uid && x.status === "active");
  return m ? m.display_name || "Housemate" : "Former member";
}
const shortDate = (s) => L.parse(s).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
const longDate = (s) => L.parse(s).toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" });

// ---------- toast ----------
let toastTimer;
function toast(msg, undo) {
  const t = $("#toast");
  t.replaceChildren(h("span", {}, msg), undo ? h("button", { onclick: () => { undo(); t.hidden = true; } }, "Undo") : "");
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4500);
}
D.setErrorHandler((e) => toast(`Not saved: ${e.message}`));

// ---------- bottom sheet ----------
const sheet = $("#sheet");
function openSheet(title, ...nodes) {
  sheet.replaceChildren(h("div", { class: "grabber", "aria-hidden": "true" }),
    h("header", { class: "sheet-head" }, h("h2", {}, title), h("button", { class: "icon-btn", "aria-label": "Close", onclick: closeSheet }, icon("close"))),
    ...nodes);
  if (!sheet.open) { sheet.showModal(); requestAnimationFrame(() => sheet.classList.add("open")); }
  sheet.querySelector("input:not([type=checkbox]),textarea")?.focus();
}
function closeSheet() {
  sheet.classList.remove("open");
  setTimeout(() => { if (!sheet.classList.contains("open") && sheet.open) sheet.close(); }, 320);
}
sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
sheet.addEventListener("cancel", (e) => { e.preventDefault(); closeSheet(); });

// ---------- form helpers ----------
const field = (label, input, hint) => h("label", { class: "field" }, h("span", {}, label), input, hint ? h("small", {}, hint) : null);
function toggle(label, hint, checked) {
  const input = h("input", { type: "checkbox", role: "switch" });
  input.checked = !!checked;
  return { input, el: h("label", { class: "switch" }, h("span", {}, h("b", {}, label), hint ? h("small", {}, hint) : null), input, h("i", { "aria-hidden": "true" })) };
}
function form(onSubmit, ...kids) {
  const f = h("form", { class: "form" }, ...kids);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!f.checkValidity()) return;
    const btn = f.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    try { await onSubmit(); } catch (x) { toast(x.message || "That didn't work"); } finally { if (btn) btn.disabled = false; }
  });
  return f;
}
// Swipe left to delete. `onDelete` may return false (e.g. a cancelled confirm) to snap back.
function swipeable(row, onDelete) {
  const wrap = h("li", { class: "swipe" }, h("div", { class: "swipe-bg", "aria-hidden": "true" }, icon("trash"), "Delete"), row);
  let x0 = 0, y0 = 0, dx = 0, id = null, moving = false, swiped = false;
  row.addEventListener("pointerdown", (e) => { if (e.button) return; id = e.pointerId; x0 = e.clientX; y0 = e.clientY; dx = 0; moving = false; });
  row.addEventListener("pointermove", (e) => {
    if (e.pointerId !== id) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!moving) {
      if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
      if (Math.abs(my) > Math.abs(mx) || mx > 0) { id = null; return; }   // a scroll, or a swipe the wrong way
      moving = true; row.setPointerCapture(id); row.style.transition = "none";
    }
    dx = Math.min(0, mx); row.style.transform = `translateX(${dx}px)`;
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!moving) return;
    swiped = true; row.style.transition = "";
    if (dx < -Math.min(110, row.offsetWidth * 0.35)) {
      row.style.transform = "translateX(-100%)";
      setTimeout(() => { if (onDelete() === false) row.style.transform = ""; }, 200);
    } else row.style.transform = "";
  };
  row.addEventListener("pointerup", end);
  row.addEventListener("pointercancel", end);
  row.addEventListener("click", (e) => { if (swiped) { swiped = false; e.stopPropagation(); e.preventDefault(); } }, true);
  return wrap;
}

const actions = (...kids) => h("div", { class: "actions" }, ...kids);
const submit = (label) => h("button", { type: "submit", class: "primary" }, label);
const danger = (label, fn) => h("button", { type: "button", class: "danger", onclick: fn }, label);

// ---------- Today ----------
const myTasks = () => db().tasks.filter((t) => t.owner_id === me());
const undoTo = new Map();   // task id -> last_done before ticking (for Undo)

function tick(t) {
  if (t.last_done === today()) {
    if (!confirm(`Mark "${t.title}" as not done?`)) return;
    const prev = undoTo.has(t.id) ? undoTo.get(t.id) : undefined; undoTo.delete(t.id);
    return D.change({ method: "PATCH", table: "tasks", match: { id: t.id }, body: { last_done: L.untickedLastDone(t, today(), prev) } });
  }
  const prev = t.last_done ?? null;
  undoTo.set(t.id, prev);
  D.change({ method: "PATCH", table: "tasks", match: { id: t.id }, body: { last_done: today() } });
  toast(`Done: ${t.title}`, () => { undoTo.delete(t.id); D.change({ method: "PATCH", table: "tasks", match: { id: t.id }, body: { last_done: prev } }); });
}

function deleteTask(t) {
  D.change({ method: "DELETE", table: "tasks", match: { id: t.id } });
  const { id, title, every, unit, fixed, start, last_done, shared, household_id } = t;
  toast(`Deleted ${t.title}`, () => D.change({ method: "POST", table: "tasks", body: { id, title, every, unit, fixed, start, last_done, shared, household_id } }));
}

function taskRow({ task: t, done, late }, canTick) {
  return swipeable(h("div", { class: `task ${done ? "done" : ""} ${late ? "late" : ""}` },
    canTick ? h("button", { class: "check", "aria-pressed": String(done), "aria-label": `${done ? "Untick" : "Tick off"} ${t.title}`, onclick: () => tick(t) }, icon("check")) : h("span", { class: "check ghost", "aria-hidden": "true" }),
    h("button", { class: "body", onclick: () => taskSheet(t) },
      h("span", { class: "name" }, t.title),
      h("span", { class: "meta" }, [L.freqLabel(t), L.lateLabel(late), t.shared ? "Shared" : ""].filter(Boolean).join(" · ")))),
  () => deleteTask(t));
}

// What the house has on a day: guests and events, housemates' shared tasks, and (from Wednesday)
// a nudge about unclaimed jobs.
function houseStrip(d) {
  if (!inHouse()) return null;
  const chips = [];
  for (const e of db().events.filter((e) => e.day === d)) {
    const st = L.eventStatus(e, db().votes, activeIds());
    if (st !== "declined") chips.push(h("button", { class: "chip", onclick: () => go("house") }, icon(e.kind === "guest" ? "guest" : "party"), e.title, st === "pending" ? " (waiting for OK)" : ""));
  }
  for (const t of db().tasks.filter((t) => t.shared && t.owner_id !== me())) {
    if (d === today() ? L.dueDate(t) <= d && t.last_done !== d : L.occursOn(t, d)) chips.push(h("span", { class: "chip" }, icon("repeat"), `${t.title} · ${nameOf(t.owner_id)}`));
  }
  const open = unclaimed();
  if (d === today() && open.length && L.midweek(d)) chips.push(h("button", { class: "chip accent", onclick: () => go("house") }, icon("bell"), `${open.length} house job${open.length > 1 ? "s" : ""} still free`));
  return chips.length ? h("section", { class: "strip" }, h("h3", {}, d === today() ? "In the house today" : "In the house"), h("div", { class: "chips" }, ...chips)) : null;
}

let monthView = false, month = null;   // month: first of the month shown in month view

function monthCalendar(mine, t0) {
  const m = month ?? L.monthOf(day), mm = m.slice(0, 7);
  const busy = new Set(db().events.filter((e) => L.eventStatus(e, db().votes, activeIds()) !== "declined").map((e) => e.day));
  const shift = (n) => { month = L.addInterval(m, n, "month"); render(); };
  const grid = h("div", { class: "month-grid" },
    ...["M", "T", "W", "T", "F", "S", "S"].map((w) => h("small", { "aria-hidden": "true" }, w)),
    ...L.monthGrid(m).map((d) => {
      const dot = busy.has(d) || (d >= t0 && L.tasksForDay(mine, d, t0).some((r) => !r.done));
      return h("button", { class: `mday ${d.slice(0, 7) !== mm ? "out" : ""} ${d === day ? "sel" : ""} ${d === t0 ? "now" : ""}`, "aria-label": longDate(d), "aria-pressed": String(d === day),
        onclick: () => { day = d; month = m; render(); } }, h("b", {}, L.parse(d).getDate()), h("i", { class: dot ? "dot" : "dot off" }));
    }));
  // swipe the grid sideways to change month
  let x0 = null;
  grid.addEventListener("pointerdown", (e) => { x0 = e.clientX; });
  grid.addEventListener("pointerup", (e) => { if (x0 != null && Math.abs(e.clientX - x0) > 60) shift(e.clientX < x0 ? 1 : -1); x0 = null; });
  return h("div", { class: "month" },
    h("div", { class: "month-head" },
      h("button", { class: "round", "aria-label": "Previous month", onclick: () => shift(-1) }, icon("back")),
      h("b", {}, L.parse(m).toLocaleDateString("en-AU", { month: "long", year: "numeric" })),
      h("button", { class: "round", "aria-label": "Next month", onclick: () => shift(1) }, icon("next"))),
    grid);
}

function renderToday() {
  const t0 = today();
  if (day < t0 && !monthView) day = t0;
  const mine = myTasks();
  const toggle = h("button", { class: "pill view-toggle", "aria-pressed": String(monthView), onclick: () => { monthView = !monthView; month = null; if (!monthView) day = t0; render(); } }, monthView ? "Week view" : "Month view");
  const days = Array.from({ length: 14 }, (_, i) => L.addDays(t0, i));
  const strip = monthView ? monthCalendar(mine, t0) : h("div", { class: "days", role: "tablist", "aria-label": "Pick a day" }, ...days.map((d) => {
    const n = L.tasksForDay(mine, d, t0).filter((r) => !r.done).length, dt = L.parse(d);
    return h("button", { class: `day ${d === day ? "sel" : ""}`, role: "tab", "aria-selected": String(d === day), "aria-label": longDate(d), onclick: () => { day = d; render(); } },
      h("small", {}, d === t0 ? "Today" : dt.toLocaleDateString("en-AU", { weekday: "short" })), h("b", {}, dt.getDate()), h("i", { class: n ? "dot" : "dot off" }));
  }));
  const rows = L.tasksForDay(mine, day, t0);
  const left = rows.filter((r) => !r.done).length;
  return h("div", { class: "page" },
    h("header", { class: "head" },
      h("div", {}, h("p", { class: "eyebrow" }, longDate(day)), h("h1", {}, day === t0 ? "Today" : L.parse(day).toLocaleDateString("en-AU", { weekday: "long" }))),
      h("button", { class: "round primary", "aria-label": "Add a task", onclick: () => taskSheet(null) }, icon("plus"))),
    h("div", { class: "cal-bar" }, toggle),
    strip,
    houseStrip(day),
    h("section", {},
      h("h3", {}, day === t0 ? (left ? `${left} to do` : rows.length ? "All done" : "Your tasks") : "Your tasks"),
      rows.length ? h("ul", { class: "list" }, rows.map((r) => taskRow(r, day === t0))) : null,
      rows.length ? h("p", { class: "swipe-hint" }, "Swipe left on a task to delete it.")
        : h("div", { class: "empty" }, h("p", {}, mine.length ? "Nothing on this day." : "No tasks yet."),
          mine.length ? null : h("button", { class: "primary", onclick: () => taskSheet(null) }, "Add your first task"))));
}

const PRESETS = [["Daily", 1, "day"], ["Weekly", 1, "week"], ["Monthly", 1, "month"], ["Yearly", 1, "year"]];
function taskSheet(t) {
  const isNew = !t;
  if (t && t.owner_id !== me()) return toast(`${nameOf(t.owner_id)}'s task: only they can change it`);
  const title = h("input", { required: true, maxlength: 120, placeholder: "e.g. Change sheets", value: t?.title ?? "", autocomplete: "off" });
  let every = t?.every ?? 1, unit = t?.unit ?? "week";
  const n = h("input", { type: "number", min: 1, max: 1000, required: true, value: every, "aria-label": "Every how many" });
  const u = h("select", { "aria-label": "Unit" }, L.UNITS.map((x) => h("option", { value: x }, x + "s")));
  u.value = unit;
  const custom = h("div", { class: "custom" }, h("span", {}, "Every"), n, u);
  // Native radio buttons (not custom buttons): they behave the same in every phone browser.
  const initial = PRESETS.find(([, e, un]) => e === every && un === unit)?.[0] ?? "Custom";
  custom.hidden = initial !== "Custom";
  const group = "repeats-" + L.uid();
  const chips = h("div", { class: "seg", role: "radiogroup", "aria-label": "Repeats" }, [...PRESETS, ["Custom"]].map(([label, e, un]) => {
    const r = h("input", { type: "radio", name: group, value: label });
    r.checked = label === initial;
    r.addEventListener("change", () => {
      if (!r.checked) return;
      if (e) { every = e; unit = un; n.value = e; u.value = un; custom.hidden = true; } else custom.hidden = false;
    });
    return h("label", {}, r, h("span", {}, label));
  }));
  n.addEventListener("input", () => { every = Math.max(1, Math.floor(+n.value) || 1); });
  u.addEventListener("change", () => { unit = u.value; });
  const start = h("input", { type: "date", required: true, value: t?.start ?? today() });
  const fixed = toggle("Fixed schedule", "Off: the next date counts from when you last did it.", t?.fixed);
  const share = toggle("Share with house", "Housemates can see it (not change it).", t?.shared);
  openSheet(isNew ? "New task" : "Edit task", form(() => {
    const body = { title: title.value.trim(), every, unit, start: start.value, fixed: fixed.input.checked };
    if (inHouse()) Object.assign(body, { shared: share.input.checked, household_id: share.input.checked ? hid() : null });
    if (isNew) D.change({ method: "POST", table: "tasks", body: { id: L.uid(), ...body } });
    else D.change({ method: "PATCH", table: "tasks", match: { id: t.id }, body });
    closeSheet();
  },
  field("Task", title),
  h("div", { class: "field", role: "group", "aria-label": "Repeats" }, h("span", {}, "Repeats"), chips, custom),
  field(isNew ? "Starts" : "Starts / started", start),
  fixed.el,
  inHouse() ? share.el : null,
  actions(isNew ? null : danger("Delete", () => { if (confirm(`Delete "${t.title}"?`)) { D.change({ method: "DELETE", table: "tasks", match: { id: t.id } }); closeSheet(); } }),
    h("span", { class: "spacer" }), submit(isNew ? "Add task" : "Save"))));
}

// ---------- House ----------
const thisWeek = () => L.weekStart(today());
const claimFor = (job, w = thisWeek()) => db().claims.find((c) => c.house_task_id === job.id && c.week === w);
const unclaimed = () => db().house_tasks.filter((j) => !claimFor(j));

function jobRow(job) {
  const w = thisWeek(), c = claimFor(job), mine = c?.user_id === me(), v = L.variantFor(job, w);
  const status = !c && L.claimStreakBlocked(db().claims, job.id, w, me(), activeIds().length) ? "Nobody yet · you did it the last 2 weeks"
    : !c && L.fairShareBlocked(db().claims, w, me(), db().house_tasks.length, activeIds().length, today()) ? "Nobody yet · you have your fair share this week"
    : !c ? "Nobody yet" : c.done ? `Done by ${nameOf(c.user_id)}` : mine ? "You're on it" : `${nameOf(c.user_id)} is on it`;
  const claimKey = { house_task_id: job.id, week: w };
  let action = null;
  const streak = !c && L.claimStreakBlocked(db().claims, job.id, w, me(), activeIds().length);
  const share = !c && !streak && L.fairShareBlocked(db().claims, w, me(), db().house_tasks.length, activeIds().length, today());
  if (streak) action = h("span", { class: "turn-done" }, "Someone else's turn");
  else if (share) action = h("span", { class: "turn-done" }, "Free from Thu");
  else if (!c) action = h("button", { class: "primary claim", onclick: () => D.change({ method: "POST", table: "house_claims", body: { ...claimKey, household_id: hid() } }) }, "I'll do it");
  else if (mine && !c.done) action = h("div", { class: "row tight" },
    h("button", { class: "link", onclick: () => D.change({ method: "DELETE", table: "house_claims", match: claimKey }) }, "Drop"),
    h("button", { class: "primary", onclick: () => { D.change({ method: "PATCH", table: "house_claims", match: claimKey, body: { done: true } }); toast(`Done: ${job.title}`, () => D.change({ method: "PATCH", table: "house_claims", match: claimKey, body: { done: false } })); } }, "Done"));
  else if (mine && c.done) action = h("div", { class: "row tight" },
    h("button", { class: "link", onclick: () => D.change({ method: "PATCH", table: "house_claims", match: claimKey, body: { done: false } }) }, "Undo"),
    h("span", { class: "done-badge", "aria-label": "Done" }, icon("check")));
  else if (c.done) action = h("span", { class: "done-badge", "aria-label": "Done" }, icon("check"));
  return swipeable(h("div", { class: `card job ${c ? "" : "free"} ${c?.done ? "done" : ""}` },
    h("button", { class: "body", onclick: () => jobSheet(job) },
      h("span", { class: "name" }, job.title), v ? h("span", { class: "variant" }, v, " this week") : null,
      h("span", { class: "meta" }, status)),
    action), () => deleteJob(job));
}

function deleteJob(job) {
  if (!confirm(`Delete "${job.title}" for everyone in the house?`)) return false;
  D.change({ method: "DELETE", table: "house_tasks", match: { id: job.id } });
  toast(`Deleted ${job.title}`);
}

function eventRow(e) {
  const ids = activeIds(), st = L.eventStatus(e, db().votes, ids), d = L.parse(e.day);
  const myVote = db().votes.find((v) => v.event_id === e.id && v.user_id === me());
  const canVote = e.kind === "event" && e.created_by !== me();
  const yes = db().votes.filter((v) => v.event_id === e.id && v.yes && ids.includes(v.user_id) && v.user_id !== e.created_by).length + (ids.includes(e.created_by) ? 1 : 0);
  const vote = (y) => D.change(myVote
    ? { method: "PATCH", table: "event_votes", match: { event_id: e.id, user_id: me() }, body: { yes: y } }
    : { method: "POST", table: "event_votes", body: { event_id: e.id, household_id: hid(), yes: y } });
  const label = { info: "Guest", pending: "Waiting for OK", approved: "Approved", declined: "Declined" }[st];
  return h("li", { class: `card event ${st}` },
    h("div", { class: "date" }, h("b", {}, d.getDate()), h("small", {}, d.toLocaleDateString("en-AU", { month: "short" }))),
    h("button", { class: "body", onclick: () => eventSheet(e) },
      h("span", { class: "name" }, e.title),
      h("span", { class: "meta" }, [e.kind === "guest" ? `Heads-up from ${nameOf(e.created_by)}` : `${nameOf(e.created_by)} · ${yes} of ${ids.length} said yes`, e.note].filter(Boolean).join(" · ")),
      h("span", { class: `pill-status ${st}` }, label)),
    canVote ? h("div", { class: "vote", role: "group", "aria-label": "Your answer" },
      h("button", { class: myVote?.yes === true ? "primary" : "", "aria-pressed": String(myVote?.yes === true), onclick: () => vote(true) }, "Yes"),
      h("button", { class: myVote?.yes === false ? "primary" : "", "aria-pressed": String(myVote?.yes === false), onclick: () => vote(false) }, "No")) : null);
}

function renderHouse() {
  if (!inHouse()) return joinPage();
  const w = thisWeek(), jobs = db().house_tasks, free = unclaimed();
  const upcoming = db().events.filter((e) => e.day >= today()).sort((a, b) => a.day.localeCompare(b.day) || a.created_at.localeCompare(b.created_at));
  return h("div", { class: "page" },
    h("header", { class: "head" },
      h("div", {}, h("p", { class: "eyebrow" }, db().household?.name || "House"), h("h1", {}, "House")),
      h("button", { class: "round primary", "aria-label": "Add to the house", onclick: addSheet }, icon("plus"))),
    h("section", {},
      h("h3", {}, `This week · ${shortDate(w)} – ${shortDate(L.addDays(w, 6))}`),
      jobs.length && activeIds().length > 1 ? h("p", { class: "hint share" }, `Fair share: up to ${L.fairShare(jobs.length, activeIds().length)} job${L.fairShare(jobs.length, activeIds().length) > 1 ? "s" : ""} each until Thursday, then anyone can take what's left.`) : null,
      free.length && L.midweek(today()) ? h("p", { class: "nudge" }, icon("bell"), `${free.length} job${free.length > 1 ? "s are" : " is"} still free this week. Could you take one?`) : null,
      jobs.length ? h("ul", { class: "list" }, jobs.map(jobRow)) : null,
      jobs.length ? h("p", { class: "swipe-hint" }, "Tap a job to edit it, or swipe left to delete it.")
        : h("div", { class: "empty" }, h("p", {}, "No house jobs yet."), h("button", { class: "primary", onclick: () => jobSheet(null) }, "Add a house job"))),
    h("section", {},
      h("h3", {}, "Coming up"),
      upcoming.length ? h("ul", { class: "list" }, upcoming.map(eventRow)) : h("p", { class: "hint" }, "Nothing planned. Add a guest heads-up or an event with the + button.")));
}

function addSheet() {
  const opt = (ic, title, text, fn) => h("button", { class: "option", onclick: fn }, icon(ic), h("span", {}, h("b", {}, title), h("small", {}, text)));
  openSheet("Add to the house",
    h("div", { class: "options" },
      opt("repeat", "House job", "A weekly job anyone can claim.", () => jobSheet(null)),
      opt("guest", "Guest heads-up", "Let the house know someone's coming.", () => eventSheet(null, "guest")),
      opt("party", "Big event", "A party or gathering: housemates approve it.", () => eventSheet(null, "event"))));
}

function jobSheet(job) {
  const isNew = !job;
  const title = h("input", { required: true, maxlength: 120, placeholder: "e.g. Mow the lawn", value: job?.title ?? "", autocomplete: "off" });
  const turns = h("input", { maxlength: 200, placeholder: "e.g. Front, Back", value: (job?.variants ?? []).join(", "), autocomplete: "off" });
  openSheet(isNew ? "New house job" : "House job", form(() => {
    const variants = turns.value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 8);
    const body = { title: title.value.trim(), variants: variants.length > 1 ? variants : [] };
    if (isNew) D.change({ method: "POST", table: "house_tasks", body: { id: L.uid(), household_id: hid(), start_week: thisWeek(), ...body } });
    else D.change({ method: "PATCH", table: "house_tasks", match: { id: job.id }, body });
    closeSheet();
  },
  field("Job", title),
  field("Takes turns (optional)", turns, "Different each week, in this order. This week is the first one."),
  actions(isNew ? null : danger("Delete", () => { if (deleteJob(job) !== false) closeSheet(); }),
    h("span", { class: "spacer" }), submit(isNew ? "Add job" : "Save"))));
}

function eventSheet(e, kind = e?.kind) {
  const isNew = !e, mine = e?.created_by === me();
  if (!isNew && !mine && !isOwner()) return;
  const guest = kind === "guest";
  const title = h("input", { required: true, maxlength: 120, placeholder: guest ? "e.g. Sam staying Saturday night" : "e.g. Birthday party", value: e?.title ?? "", autocomplete: "off" });
  const dayIn = h("input", { type: "date", required: true, min: today(), value: e?.day ?? today() });
  const note = h("textarea", { rows: 2, maxlength: 500, placeholder: "Optional" });
  note.value = e?.note ?? "";
  if (!isNew) dayIn.disabled = true;
  openSheet(isNew ? (guest ? "Guest heads-up" : "Big event") : e.title, form(() => {
    if (isNew) D.change({ method: "POST", table: "events", body: { id: L.uid(), household_id: hid(), kind, title: title.value.trim(), day: dayIn.value, note: note.value.trim() } });
    else D.change({ method: "PATCH", table: "events", match: { id: e.id }, body: { title: title.value.trim(), note: note.value.trim() } });
    closeSheet();
  },
  guest ? null : h("p", { class: "hint" }, "Housemates get a request. It's approved once most of the house says yes."),
  field(guest ? "Who's coming" : "What's happening", title),
  field("Day", dayIn),
  field("Note", note),
  actions(isNew ? null : danger(guest ? "Remove" : "Cancel event", () => { if (confirm("Remove this from the calendar?")) { D.change({ method: "DELETE", table: "events", match: { id: e.id } }); closeSheet(); } }),
    h("span", { class: "spacer" }), !isNew && !mine ? null : submit(isNew ? (guest ? "Tell the house" : "Ask the house") : "Save"))));
}

// Not in a house yet (or waiting): join with a code, or start one.
function joinPage() {
  const m = db().membership;
  if (m?.status === "pending") return h("div", { class: "page" },
    h("header", { class: "head" }, h("div", {}, h("p", { class: "eyebrow" }, db().household?.name || "House"), h("h1", {}, "House"))),
    h("div", { class: "card pad" }, h("h2", {}, "Waiting for approval"),
      h("p", { class: "hint" }, "You've asked to join. Once the house admin approves you, the house jobs and calendar show up here. Your own tasks and lists work in the meantime."),
      h("button", { onclick: () => D.refresh().catch(() => {}) }, "Check again")));
  const code = h("input", { required: true, autocomplete: "off", spellcheck: "false", placeholder: "24 letters and numbers", pattern: "[0-9a-fA-F]{24}" });
  const name = h("input", { required: true, maxlength: 60, autocomplete: "nickname" });
  const hname = h("input", { required: true, maxlength: 80, value: "Dorset HQ" });
  const myName = h("input", { required: true, maxlength: 60, autocomplete: "nickname" });
  const setName = (n) => rest("PATCH", "household_members", { query: q({ user_id: ["eq", me()] }), body: { display_name: n.trim() }, prefer: "return=minimal" });
  return h("div", { class: "page" },
    h("header", { class: "head" }, h("div", {}, h("h1", {}, "House"))),
    h("div", { class: "card pad" }, h("h2", {}, "Join your house"),
      h("p", { class: "hint" }, "Ask the house admin for an invite code. They approve you after you join."),
      form(async () => { await rpc("join_household", { invite_code: code.value.trim().toLowerCase() }); await setName(name.value); await D.refresh(); },
        field("Invite code", code), field("Your name", name), actions(h("span", { class: "spacer" }), submit("Join")))),
    h("details", {}, h("summary", {}, "Starting a new house instead?"),
      h("div", { class: "card pad" }, form(async () => { await rpc("create_household", { hname: hname.value.trim() }); await setName(myName.value); await D.refresh(); },
        field("House name", hname), field("Your name", myName), actions(h("span", { class: "spacer" }), submit("Create the house"))))));
}

// ---------- Shop ----------
const listItems = (id) => db().items.filter((i) => i.list_id === id);
let addInput = null;
// The add-an-item picker: common items to scroll or search, then an amount to pick or type.
// Kept between renders (like addInput) so syncing doesn't reset what you're choosing.
const picker = { list: null, open: false, item: null, panel: null, amount: null };

function drawPicker() {
  const p = picker, list = p.list;
  const close = h("button", { type: "button", class: "link", onclick: () => { p.open = false; p.item = null; addInput.value = ""; drawPicker(); } }, "Close");
  if (!p.open) return p.panel.replaceChildren();
  if (p.item) {
    const it = p.item, group = "amount-" + L.uid();
    p.amount = h("input", { placeholder: it.options.length ? "Or type an amount" : "Amount (optional), e.g. 2", maxlength: 40, autocomplete: "off", enterkeyhint: "done", "aria-label": "Amount" });
    const opts = it.options.length ? h("div", { class: "seg", role: "radiogroup", "aria-label": "Amount" }, it.options.map((o) => {
      const r = h("input", { type: "radio", name: group, value: o });
      r.addEventListener("change", () => { if (r.checked) p.amount.value = o; });
      return h("label", {}, r, h("span", {}, o));
    })) : null;
    p.amount.addEventListener("input", () => p.panel.querySelectorAll(".seg input").forEach((r) => { r.checked = r.value === p.amount.value; }));
    const f = h("form", { class: "pick-amount" },
      h("div", { class: "pick-head" }, h("button", { type: "button", class: "round", "aria-label": "Back to items", onclick: () => { p.item = null; drawPicker(); } }, icon("back")), h("b", {}, it.name)),
      opts, p.amount,
      h("div", { class: "actions" }, close, h("span", { class: "spacer" }), h("button", { type: "submit", class: "primary" }, "Add to list")));
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      D.change({ method: "POST", table: "shopping_items", body: { id: L.uid(), list_id: list.id, name: L.itemName(it.name, p.amount.value) } });
      p.item = null; addInput.value = ""; drawPicker();
    });
    p.panel.replaceChildren(f);
    if (!it.options.length) p.amount.focus();
    return;
  }
  const q = addInput.value.trim(), hits = L.searchItems(COMMON_ITEMS, q);
  const choose = (it) => { p.item = it; drawPicker(); };
  const rows = [];
  if (q && !hits.some((i) => i.name.toLowerCase() === q.toLowerCase())) rows.push(h("button", { type: "button", class: "pick custom", onclick: () => choose({ name: q, options: [] }) }, icon("plus"), `Add “${q}”`));
  let cat = null;
  for (const it of hits) {
    if (!q && it.category !== cat) rows.push(h("h4", {}, (cat = it.category)));
    rows.push(h("button", { type: "button", class: "pick", onclick: () => choose(it) }, h("span", {}, it.name), h("small", {}, it.options.join(" · "))));
  }
  p.panel.replaceChildren(h("div", { class: "pick-bar" }, h("small", {}, q ? "Tap one, or add what you typed" : "Common items, or type anything"), close), h("div", { class: "pick-list" }, ...rows));
}

function renderShop() {
  const list = db().lists.find((l) => l.id === openListId);
  if (list) return listPage(list);
  openListId = null;
  const lists = db().lists;
  return h("div", { class: "page" },
    h("header", { class: "head" }, h("div", {}, h("h1", {}, "Shop")),
      h("button", { class: "round primary", "aria-label": "New list", onclick: () => listSheet(null) }, icon("plus"))),
    lists.length ? h("ul", { class: "list" }, lists.map((l) => {
      const its = listItems(l.id), left = its.filter((i) => !i.done).length;
      return h("li", { class: "card" }, h("button", { class: "body", onclick: () => { openListId = l.id; render(); } },
        h("span", { class: "name" }, l.name, l.shared ? h("span", { class: "tag" }, icon("shared"), "House") : null),
        h("span", { class: "meta" }, its.length ? `${left} to get${its.length - left ? ` · ${its.length - left} got` : ""}` : "Empty")));
    })) : h("div", { class: "empty" }, h("p", {}, "No lists yet."), h("button", { class: "primary", onclick: () => listSheet(null) }, "Make a list")));
}

function listPage(list) {
  const its = listItems(list.id), left = its.filter((i) => !i.done), got = its.filter((i) => i.done);
  const canEdit = list.owner_id === me();
  if (!addInput) {
    addInput = h("input", { placeholder: "Add an item", maxlength: 120, autocomplete: "off", enterkeyhint: "next", "aria-label": "Add an item" });
    picker.panel = h("div", { class: "picker" });
    addInput.addEventListener("focus", () => { if (!picker.open || picker.item) { picker.open = true; picker.item = null; drawPicker(); } });
    addInput.addEventListener("input", () => { picker.open = true; picker.item = null; drawPicker(); });
  }
  if (picker.list?.id !== list.id) { picker.list = list; picker.open = false; picker.item = null; addInput.value = ""; drawPicker(); }
  picker.list = list;
  const add = h("form", { class: "quick-add" }, addInput, h("button", { type: "submit", class: "primary", "aria-label": "Add" }, icon("plus")));
  add.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = addInput.value.trim();
    picker.open = true;
    picker.item = q ? COMMON_ITEMS.find((i) => i.name.toLowerCase() === q.toLowerCase()) ?? { name: q, options: [] } : null;
    drawPicker();
    if (!q) addInput.focus();
  });
  const item = (i) => h("li", { class: `item ${i.done ? "done" : ""}` },
    h("button", { class: "check", "aria-pressed": String(i.done), "aria-label": `${i.done ? "Untick" : "Tick"} ${i.name}`,
      onclick: () => D.change({ method: "PATCH", table: "shopping_items", match: { id: i.id }, body: { done: !i.done } }) }, icon("check")),
    h("span", { class: "name" }, i.name),
    h("button", { class: "x", "aria-label": `Remove ${i.name}`, onclick: () => { D.change({ method: "DELETE", table: "shopping_items", match: { id: i.id } }); toast(`Removed ${i.name}`, () => D.change({ method: "POST", table: "shopping_items", body: { id: L.uid(), list_id: list.id, name: i.name, done: i.done } })); } }, icon("close")));
  return h("div", { class: "page" },
    h("header", { class: "head mid" },
      h("button", { class: "round", "aria-label": "All lists", onclick: () => { openListId = null; render(); } }, icon("back")),
      h("div", { class: "grow" }, h("p", { class: "eyebrow" }, list.shared ? `Shared with the house${canEdit ? "" : ` · ${nameOf(list.owner_id)}'s`}` : "Only you"), h("h1", { class: "sub" }, list.name)),
      h("button", { class: "round", "aria-label": "List options", onclick: () => listSheet(list) }, icon("more"))),
    add, picker.panel,
    left.length ? h("ul", { class: "items" }, left.map(item)) : h("p", { class: "empty" }, its.length ? "Everything's in the trolley." : "Add what you need above."),
    got.length ? h("section", {}, h("h3", {}, `Got · ${got.length}`), h("ul", { class: "items" }, got.map(item))) : null,
    its.length ? h("button", { class: "wide", onclick: () => newShop(list) }, icon("repeat"), " Start a new shop from this list") : null);
}

function newShop(list) {
  const its = listItems(list.id), newId = L.uid();
  D.change(...copyListOps(list, its, { newId, itemIds: its.map(() => L.uid()), name: shopName(list.name, shortDate(today())) }));
  openListId = newId; render();
  toast("New shop started, everything unticked");
}

function listSheet(list) {
  const isNew = !list, owner = isNew || list.owner_id === me();
  const name = h("input", { required: true, maxlength: 80, placeholder: "e.g. Weekly shop", value: list?.name ?? "", autocomplete: "off" });
  const share = toggle("Share with house", "Everyone in the house can add and tick items.", list?.shared);
  openSheet(isNew ? "New list" : "List", form(() => {
    if (isNew) {
      const id = L.uid(), s = inHouse() && share.input.checked;
      D.change({ method: "POST", table: "shopping_lists", body: { id, name: name.value.trim(), shared: s, household_id: s ? hid() : null } });
      openListId = id;
    } else {
      const body = { name: name.value.trim() };
      if (owner && inHouse()) Object.assign(body, { shared: share.input.checked, household_id: share.input.checked ? hid() : null });
      D.change({ method: "PATCH", table: "shopping_lists", match: { id: list.id }, body });
    }
    closeSheet(); render();
  },
  field("Name", name),
  owner && inHouse() ? share.el : null,
  !isNew && listItems(list.id).length ? h("button", { type: "button", class: "wide", onclick: () => { closeSheet(); newShop(list); } }, icon("repeat"), " Start a new shop from this list") : null,
  actions(!isNew && (owner || (list.owner_id === null && isOwner())) ? danger("Delete list", () => {
    if (confirm(`Delete "${list.name}" and its items?`)) { D.change({ method: "DELETE", table: "shopping_lists", match: { id: list.id } }); openListId = null; closeSheet(); render(); }
  }) : null, h("span", { class: "spacer" }), submit(isNew ? "Make list" : "Save"))));
}

// ---------- Me ----------
function renderMe() {
  const m = db().membership;
  const name = h("input", { required: true, maxlength: 60, value: m?.display_name ?? "", autocomplete: "nickname" });
  const online = async (fn, ok) => { try { await fn(); if (ok) toast(ok); } catch (e) { toast(isOffline(e) ? "You're offline. Try again with signal." : e.message); } await D.refresh().catch(() => {}); };
  const members = db().members, pend = members.filter((x) => x.status === "pending"), act = members.filter((x) => x.status === "active");
  const invites = db().invites.filter((i) => !i.used_at && new Date(i.expires_at) > new Date());
  const drop = (uid) => rest("DELETE", "household_members", { query: q({ household_id: ["eq", hid()], user_id: ["eq", uid] }) });
  const remove = (x) => { if (confirm(`Remove ${x.display_name || "this housemate"} from the house?\n\nThey keep their account and their private tasks and lists, but lose access to everything in the house. Things they shared stay, marked "former member".`)) online(() => drop(x.user_id), "Removed"); };
  return h("div", { class: "page" },
    h("header", { class: "head" }, h("div", {}, h("p", { class: "eyebrow" }, L.username(user()?.email ?? "")), h("h1", {}, m?.display_name || "Me"))),
    m ? h("section", {}, h("h3", {}, "Profile"),
      h("div", { class: "card pad" }, form(() => online(() => rest("PATCH", "household_members", { query: q({ user_id: ["eq", me()] }), body: { display_name: name.value.trim() }, prefer: "return=minimal" }), "Name saved"),
        field("Your name", name, "What housemates see."), actions(h("span", { class: "spacer" }), submit("Save"))))) : null,
    inHouse() ? h("section", {}, h("h3", {}, db().household?.name || "House"),
      pend.length && isOwner() ? h("ul", { class: "list" }, pend.map((x) => h("li", { class: "card person" },
        h("div", { class: "grow" }, h("b", {}, x.display_name || "New housemate"), h("p", { class: "meta" }, "Wants to join")),
        h("button", { onclick: () => online(() => drop(x.user_id), "Turned down") }, "Decline"),
        h("button", { class: "primary", onclick: () => online(() => rpc("approve_member", { hid: hid(), uid: x.user_id }), "Approved") }, "Approve")))) : null,
      h("ul", { class: "list" }, act.map((x) => h("li", { class: "card person" },
        h("div", { class: "grow" }, h("b", {}, x.user_id === me() ? `${x.display_name || "You"} (you)` : x.display_name || "Housemate"), h("p", { class: "meta" }, x.role === "owner" ? "Admin" : "Housemate")),
        isOwner() && x.role !== "owner" ? h("button", { class: "link danger", onclick: () => remove(x) }, "Remove") : null))),
      isOwner() ? h("div", { class: "card pad" }, h("b", {}, "Invite someone"),
        h("p", { class: "hint" }, "They make their own account in the app, then join with a code. It works once, for 7 days, and you approve them after they join."),
        ...invites.map((i) => h("div", { class: "code" }, h("code", {}, i.code), h("small", {}, `until ${shortDate(i.expires_at.slice(0, 10))}`),
          h("button", { onclick: async () => { try { await navigator.clipboard.writeText(i.code); toast("Copied"); } catch { toast("Couldn't copy"); } } }, "Copy"))),
        h("button", { onclick: () => online(() => rest("POST", "invites", { body: { household_id: hid(), expires_at: new Date(Date.now() + 7 * 864e5).toISOString() }, prefer: "return=minimal" }), "Invite code made") }, "Make an invite code")) : null,
      !isOwner() ? h("button", { class: "link danger", onclick: () => { if (confirm("Leave the house? You keep your private tasks and lists. Things you shared stay with the house.")) online(() => drop(me()), "You left the house"); } }, "Leave the house") : null)
      : h("section", {}, h("h3", {}, "House"), h("div", { class: "card pad" }, h("p", { class: "hint" }, m ? "Waiting for the admin to approve you." : "You're not in a house yet."), h("button", { onclick: () => go("house") }, m ? "See status" : "Join a house"))),
    h("section", {}, h("h3", {}, "Privacy"),
      h("div", { class: "card pad prose" },
        h("p", {}, h("b", {}, "Mine"), " is only you. ", h("b", {}, "House"), " is everyone approved in your house. Nothing is shared unless you switch it on."),
        h("p", {}, "This is enforced by the database's access rules, not by encryption. Whoever runs the database could technically read the raw data."))),
    h("section", {}, h("h3", {}, "Your data"),
      h("div", { class: "row" },
        h("button", { onclick: download }, icon("download"), " Download my data"),
        h("button", { onclick: async () => {
          if (D.pending() && !confirm(`${D.pending()} change(s) haven't reached the database yet and will be lost. Sign out anyway?`)) return;
          await signOut(); D.clear(); tab = "today"; render();
        } }, "Sign out")),
      h("p", { class: "hint" }, `${syncLine()} · version ${APP_VERSION}`)));
}

function syncLine() {
  const n = D.pending();
  if (n) return D.status.offline ? `${n} change${n > 1 ? "s" : ""} waiting for signal` : "Saving…";
  return D.status.offline ? "Offline: showing what was saved last" : "Everything is saved";
}

function download() {
  const mine = { tasks: db().tasks.filter((t) => t.owner_id === me()), lists: db().lists.filter((l) => l.owner_id === me()) };
  mine.items = db().items.filter((i) => mine.lists.some((l) => l.id === i.list_id));
  const blob = new Blob([JSON.stringify({ app: "dorset-hq", exported: new Date().toISOString(), ...mine }, null, 2)], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `dorset-hq-my-data-${today()}.json` });
  document.body.append(a); a.click(); a.remove();
}

// ---------- sign in / make an account ----------
let signUpMode = false;
function signInPage() {
  const name = h("input", { required: true, autocomplete: "username", autocapitalize: "none", spellcheck: "false", maxlength: 120 });
  const pw = h("input", { type: "password", required: true, minlength: signUpMode ? 8 : 1, autocomplete: signUpMode ? "new-password" : "current-password" });
  const pw2 = h("input", { type: "password", required: true, minlength: 8, autocomplete: "new-password" });
  const after = async () => { D.clear(); tab = signUpMode ? "house" : "today"; signUpMode = false; render(); await sync(); };
  const flip = (to) => () => { signUpMode = to; render(); };
  return h("div", { class: "page gate" },
    h("p", { class: "eyebrow" }, "Dorset HQ"),
    h("h1", {}, signUpMode ? "Make an account" : "Welcome home"),
    h("div", { class: "card pad" }, signUpMode
      ? form(async () => {
          if (!L.validUsername(name.value)) throw new Error("Usernames are 3 to 30 letters or numbers (dots, dashes and underscores are fine too).");
          if (pw.value !== pw2.value) throw new Error("The passwords don't match.");
          await signUp(L.loginEmail(name.value), pw.value); await after();
        },
        field("Username", name, "Letters and numbers, e.g. joe. You'll sign in with this."), field("Password", pw, "At least 8 characters."), field("Password again", pw2),
        actions(h("span", { class: "spacer" }), submit("Make account")))
      : form(async () => { await signIn(L.loginEmail(name.value), pw.value); await after(); },
        field("Username", name), field("Password", pw), actions(h("span", { class: "spacer" }), submit("Sign in")))),
    h("p", { class: "hint center" }, signUpMode ? "Next you join the house with an invite code from the admin, who then approves you." : "New here?"),
    h("button", { class: "link", onclick: flip(!signUpMode) }, signUpMode ? "I already have an account" : "Make an account"));
}

// ---------- shell ----------
function go(t) { tab = t; if (sheet.open) closeSheet(); render(); window.scrollTo(0, 0); }

function render() {
  const signedIn = !!user();
  document.body.classList.toggle("gated", !signedIn || !D.status.loaded);
  if (!signedIn) return view.replaceChildren(signInPage());
  if (!D.status.loaded) return view.replaceChildren(h("p", { class: "empty loading" }, D.status.offline ? "You're offline and nothing is saved on this phone yet." : "Opening…"));
  const focused = view.contains(document.activeElement) ? document.activeElement : null;
  view.replaceChildren({ today: renderToday, house: renderHouse, shop: renderShop, me: renderMe }[tab]());
  if (focused?.isConnected && (focused === addInput || picker.panel?.contains(focused))) focused.focus();
  document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-current", b.dataset.tab === tab ? "page" : "false"));
  $("nav [data-tab=me]").classList.toggle("has-badge", isOwner() && db().members.some((m) => m.status === "pending"));
  $("nav [data-tab=house]").classList.toggle("has-badge", inHouse() && db().events.some((e) => e.kind === "event" && e.created_by !== me() && e.day >= today()
    && !db().votes.some((v) => v.event_id === e.id && v.user_id === me()) && L.eventStatus(e, db().votes, activeIds()) === "pending"));
}

document.querySelectorAll("nav button").forEach((b) => {
  b.prepend(icon(b.dataset.tab));
  b.lastChild.replaceWith(h("span", {}, b.lastChild.textContent));
  b.addEventListener("click", () => go(b.dataset.tab));
});

D.onChange(render);
async function sync() {
  if (!user()) return render();
  try { await D.flush(); await D.refresh(); }
  catch (e) { if (e.status === 401) { await signOut(); D.clear(); } else toast(e.message); }
  render();
}
addEventListener("online", sync);
// One size: no pinch or double-tap zoom (iOS ignores the viewport setting, so stop its gestures too).
for (const ev of ["gesturestart", "gesturechange"]) document.addEventListener(ev, (e) => e.preventDefault());
document.addEventListener("touchmove", (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
setInterval(() => { if (!document.hidden) sync(); }, 60000);

D.openCache();
render();
sync();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
