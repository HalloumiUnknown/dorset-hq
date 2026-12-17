// Pure logic: dates, repeating tasks, the house week, alternating jobs and event approval.
// No DOM and no network, so it is unit-tested and portable to a future phone app.

export const UNITS = ["day", "week", "month", "year"];

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (Math.random() * 16 >> c / 4)).toString(16));

// ---------- usernames ----------
// Supabase needs an email behind every account. People sign in with a username; the app adds a
// domain that can never receive mail (.invalid), so "forgot password" can't be used against it.
// Something with an @ is used as a full email (older accounts).
export const LOGIN_DOMAIN = "dorset-hq.invalid";
export function loginEmail(name) {
  const n = name.trim().toLowerCase();
  return n.includes("@") ? n : `${n}@${LOGIN_DOMAIN}`;
}
// 3-30 letters, numbers, dots, dashes or underscores.
export const validUsername = (name) => /^[a-z0-9._-]{3,30}$/.test(name.trim().toLowerCase());
export const username = (email = "") => email.endsWith("@" + LOGIN_DOMAIN) ? email.slice(0, -LOGIN_DOMAIN.length - 1) : email;

// ---------- dates (YYYY-MM-DD strings, local time) ----------
const pad = (n) => String(n).padStart(2, "0");
export const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayStr = (d = new Date()) => fmt(d);
export const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return fmt(d); };
export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);

// Add n units. Months and years clamp to the month's end (31 Jan + 1 month = 28/29 Feb).
export function addInterval(s, n, unit) {
  if (unit === "day") return addDays(s, n);
  if (unit === "week") return addDays(s, 7 * n);
  const d = parse(s), day = d.getDate(), months = unit === "year" ? 12 * n : n;
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return fmt(d);
}

// The house week starts on Monday.
export function weekStart(s) { const d = parse(s); return addDays(s, -((d.getDay() + 6) % 7)); }
export const weeksBetween = (a, b) => Math.round(daysBetween(weekStart(a), weekStart(b)) / 7);

// ---------- personal tasks ----------
// task: { every, unit, fixed, start, last_done }.
// Not fixed: the next date counts from when it was last done. Fixed: a set schedule from start
// (occurrence k is start + k intervals, counted from start so months don't drift).
export function dueDate(t) {
  if (!t.fixed) return t.last_done ? addInterval(t.last_done, t.every, t.unit) : t.start;
  if (!t.last_done || t.last_done < t.start) return t.start;
  let k = 0, d = t.start;
  while (d <= t.last_done && k < 5000) d = addInterval(t.start, ++k * t.every, t.unit);
  return d;
}

// Does the task fall on `day` (on or after its next due date)?
export function occursOn(t, day) {
  let d = dueDate(t);
  if (day < d) return false;
  if (!t.fixed) {
    const base = d;
    for (let k = 1; d < day && k < 5000; k++) d = addInterval(base, k * t.every, t.unit);
    return d === day;
  }
  for (let k = 0; d < day && k < 5000; k++) d = addInterval(t.start, k * t.every, t.unit);
  return d === day;
}

// What the Today list shows for a day: due or overdue (on today), done today, or falling on a later day.
export function tasksForDay(tasks, day, today) {
  const isToday = day === today;
  const rows = [];
  for (const t of tasks) {
    if (isToday && t.last_done === today) rows.push({ task: t, done: true, late: 0 });
    else if (isToday && dueDate(t) <= today) rows.push({ task: t, done: false, late: daysBetween(dueDate(t), today) });
    else if (!isToday && occursOn(t, day)) rows.push({ task: t, done: false, late: 0 });
  }
  return rows.sort((a, b) => a.done - b.done || b.late - a.late || a.task.title.localeCompare(b.task.title));
}

export function freqLabel(t) {
  const n = t.every;
  const simple = { day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" };
  const base = n === 1 ? simple[t.unit] : `Every ${n} ${t.unit}s`;
  return t.fixed ? `${base} · fixed` : base;
}

export const lateLabel = (n) => (n <= 0 ? "" : n === 1 ? "1 day late" : `${n} days late`);

// ---------- house jobs ----------
// variants alternate each week, counted from the job's start_week.
export function variantFor(job, week) {
  const v = job.variants ?? [];
  if (!v.length) return null;
  const i = ((weeksBetween(job.start_week, week) % v.length) + v.length) % v.length;
  return v[i];
}
export const jobLabel = (job, week) => { const v = variantFor(job, week); return v ? `${job.title}: ${v}` : job.title; };

// "Mow lawn: Front, Back" → { title: "Mow lawn", variants: ["Front", "Back"] }
export function parseJob(text) {
  const i = text.indexOf(":");
  if (i < 0) return { title: text.trim(), variants: [] };
  const variants = text.slice(i + 1).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 8);
  return { title: text.slice(0, i).trim(), variants: variants.length > 1 ? variants : [] };
}

// Fair rotation (also enforced by the database): you can't claim a job you claimed in each of the
// two weeks before, unless you're the only one in the house.
export function claimStreakBlocked(claims, jobId, week, userId, activeMembers) {
  if (activeMembers <= 1) return false;
  const did = (w) => claims.some((c) => c.house_task_id === jobId && c.week === w && c.user_id === userId);
  return did(addDays(week, -7)) && did(addDays(week, -14));
}

// Fair share (also enforced by the database): until Thursday of the week, nobody claims more than
// jobs / members (rounded up). From Thursday anyone may take what's left.
export const fairShare = (jobs, members) => (members > 0 ? Math.ceil(jobs / members) : jobs);
export function fairShareBlocked(claims, week, userId, jobs, members, today) {
  if (today >= addDays(week, 3)) return false;
  return claims.filter((c) => c.week === week && c.user_id === userId).length >= fairShare(jobs, members);
}

// Show the reminder from Wednesday when jobs are still unclaimed.
export const midweek = (day) => (parse(day).getDay() + 6) % 7 >= 2;

// ---------- events ----------
// Mirrors public.status() in the database: approved once more than half the current members say
// yes (the organiser counts as yes); declined once half or more say no. Guests are 'info'.
export function eventStatus(ev, votes, memberIds) {
  if (ev.kind === "guest") return "info";
  const members = new Set(memberIds);
  const vs = votes.filter((v) => v.event_id === ev.id && members.has(v.user_id) && v.user_id !== ev.created_by);
  const yes = vs.filter((v) => v.yes).length + (members.has(ev.created_by) ? 1 : 0);
  const no = vs.filter((v) => !v.yes).length;
  if (yes * 2 > members.size) return "approved";
  if (no * 2 >= members.size) return "declined";
  return "pending";
}

// Unticking a task done today: put last_done back so the task is due today again.
// `prev` is what it was before ticking, when the app still remembers it.
export function untickedLastDone(t, today, prev) {
  if (prev !== undefined) return prev;
  return t.fixed ? addDays(today, -1) : addInterval(today, -t.every, t.unit);
}

// Month view: the first of the month, and the Monday-start weeks that cover it.
export const monthOf = (s) => s.slice(0, 8) + "01";
export function monthGrid(first) {
  const start = weekStart(first), next = addInterval(first, 1, "month"), days = [];
  for (let d = start; d < next || days.length % 7; d = addDays(d, 1)) days.push(d);
  return days;
}

// Shopping: common items matching what's typed (names starting with it first), and the saved name.
export function searchItems(items, q) {
  const s = q.trim().toLowerCase();
  if (!s) return items;
  const hits = items.filter((i) => i.name.toLowerCase().includes(s));
  return [...hits.filter((i) => i.name.toLowerCase().startsWith(s)), ...hits.filter((i) => !i.name.toLowerCase().startsWith(s))];
}
export const itemName = (name, amount) => (amount?.trim() ? `${name.trim()} · ${amount.trim()}` : name.trim()).slice(0, 120);
