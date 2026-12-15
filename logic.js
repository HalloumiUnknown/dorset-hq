// Pure logic: dates, recurrence, templates, seed data. No DOM access, so it is unit-testable.

export const UNITS = ["day", "week", "month", "year"];

export const uid = () =>
  (globalThis.crypto?.randomUUID?.() ?? "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36));

const pad = (n) => String(n).padStart(2, "0");
export const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayStr = (d = new Date()) => fmt(d);
export const parse = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};

// Add n units to a YYYY-MM-DD string. Month/year additions clamp (31 Jan + 1 month = 28/29 Feb).
export function addInterval(s, n, unit) {
  const d = parse(s);
  if (unit === "day") d.setDate(d.getDate() + n);
  else if (unit === "week") d.setDate(d.getDate() + 7 * n);
  else {
    const months = unit === "year" ? 12 * n : n;
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + months);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
  }
  return fmt(d);
}

export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);

// Due date comes from "last done", not a fixed calendar slot.
export const dueDate = (t) => (t.lastDone ? addInterval(t.lastDone, t.every, t.unit) : t.start);

export const daysUntil = (t, today) => daysBetween(today, dueDate(t));

export function bucket(t, today) {
  const n = daysUntil(t, today);
  if (n < 0) return "overdue";
  if (n === 0) return "today";
  if (n <= 7) return "week";
  return "later";
}

export function dueLabel(t, today) {
  const n = daysUntil(t, today);
  if (n < -1) return `${-n} days overdue`;
  if (n === -1) return "1 day overdue";
  if (n === 0) return "Due today";
  if (n === 1) return "Due tomorrow";
  if (n <= 14) return `Due in ${n} days`;
  return `Due ${dueDate(t)}`;
}

export function freqLabel(t) {
  if (t.every === 1) return { day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" }[t.unit];
  return `Every ${t.every} ${t.unit}s`;
}

const unitDays = { day: 1, week: 7, month: 30, year: 365 };

export function makeTask({ areaId, name, every = 1, unit = "week", lastDone = null, start, notes = "", minutes = null }, today) {
  return {
    id: uid(),
    areaId,
    name: name.trim(),
    every: Math.max(1, Math.floor(Number(every)) || 1),
    unit: UNITS.includes(unit) ? unit : "week",
    lastDone: lastDone || null,
    start: start || today,
    notes,
    minutes: minutes ? Number(minutes) : null,
  };
}

export function applyTemplate(state, templateId, areaId, today, stagger = 0) {
  const tpl = state.templates.find((t) => t.id === templateId);
  if (!tpl) return [];
  return tpl.tasks.map((tt, i) => {
    const days = tt.every * unitDays[tt.unit];
    const offset = stagger ? (i * 5 + stagger) % Math.max(1, Math.min(days, 28)) : 0;
    return makeTask({ areaId, name: tt.name, every: tt.every, unit: tt.unit, start: addInterval(today, offset, "day") }, today);
  });
}

export function markDone(task, date) {
  return { ...task, lastDone: date };
}

// ---- seed data: Joseph's room ----
const T = (name, every, unit) => ({ name, every, unit });

export function seedTemplates() {
  return [
    { id: "tpl-shelf", name: "Shelf", tasks: [T("Dust shelf & items", 1, "week"), T("Wipe shelf surface", 1, "month"), T("Declutter shelf", 1, "year")] },
    { id: "tpl-drawer", name: "Drawer", tasks: [T("Tidy drawer", 1, "month"), T("Empty, wipe & reorganise", 1, "year")] },
    { id: "tpl-desk", name: "Desk", tasks: [
      T("Clear & wipe desk surface", 1, "week"), T("Dust monitor, keyboard & cables", 1, "week"),
      T("Deep clean keyboard & mouse", 3, "month"), T("Cable management check", 6, "month"), T("Declutter desk drawers/items", 1, "year") ] },
    { id: "tpl-bed", name: "Bed", tasks: [
      T("Change sheets", 1, "week"), T("Wash pillow protectors", 1, "month"), T("Wash pillows & mattress protector", 3, "month"),
      T("Vacuum mattress", 3, "month"), T("Rotate/flip mattress", 6, "month"), T("Wash doona/quilt", 6, "month"), T("Vacuum under bed", 1, "month") ] },
    { id: "tpl-wardrobe", name: "Wardrobe", tasks: [
      T("Tidy wardrobe & put away clothes", 1, "week"), T("Wipe shelves & rails", 3, "month"),
      T("Declutter clothes (donate/bin)", 6, "month"), T("Seasonal clothes swap", 6, "month") ] },
    { id: "tpl-room", name: "Room (general)", tasks: [
      T("Vacuum/mop floor", 1, "week"), T("Empty bin", 1, "week"), T("Wipe light switches & door handle", 1, "month"),
      T("Dust skirting boards & vents", 1, "month"), T("Wash windows & tracks", 3, "month"), T("Wash curtains/blinds", 6, "month"),
      T("Wipe ceiling fan/air conditioner filter", 3, "month"), T("Deep clean room (move furniture)", 1, "year") ] },
  ];
}

export function seedState(today = todayStr()) {
  const templates = seedTemplates();
  const mk = (name, tpl) => ({ id: uid(), name, templateId: tpl });
  const areas = [
    mk("Room (general)", "tpl-room"), mk("Desk", "tpl-desk"), mk("Queen bed", "tpl-bed"), mk("Wardrobe", "tpl-wardrobe"),
    mk("Shelf 1", "tpl-shelf"), mk("Shelf 2", "tpl-shelf"), mk("Shelf 3", "tpl-shelf"), mk("Shelf 4", "tpl-shelf"),
    mk("Cabinet drawer 1", "tpl-drawer"), mk("Cabinet drawer 2", "tpl-drawer"), mk("Cabinet drawer 3", "tpl-drawer"), mk("Cabinet drawer 4", "tpl-drawer"),
  ];
  const state = { version: 1, areas, templates, tasks: [], log: [] };
  areas.forEach((a, i) => {
    state.tasks.push(...applyTemplate(state, a.templateId, a.id, today, i + 1));
  });
  return state;
}
