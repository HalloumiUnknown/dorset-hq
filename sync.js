// Pure mapping between database rows and the app's state, and the list of writes that turns one
// state into the next. No network or DOM here, so it is unit-tested. The database (Row Level
// Security) decides what is allowed; this only works out what changed.
import { uid, seedTemplates, applyTemplate, todayStr } from "./logic.js";
import { FURNITURE } from "./plan.js";

const r2 = (v) => Math.round(v * 100) / 100;

// rows: { plan_shapes, areas, tasks, completions } as the database returns them (only what the
// signed-in person may see). A plan outline whose room they can't see is a locked room.
export function toLocal(rows) {
  const areaById = new Map(rows.areas.map((a) => [a.id, a]));
  const areas = rows.areas.map((a) => ({ id: a.id, name: a.name, templateId: null, kind: a.kind, ...(a.kind === "room" ? { access: a.access } : {}) }));
  const rooms = [...rows.plan_shapes]
    .sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label))
    .map((s) => {
      const a = areaById.get(s.area_id);
      return {
        id: s.area_id, areaId: s.area_id, label: s.label, pts: s.pts, sort: s.sort,
        ...(s.outdoor ? { outdoor: true } : {}), ...(s.surface ? { surface: s.surface } : {}),
        ...(a?.walls ? { walls: a.walls } : {}), ...(a ? {} : { locked: true }),
      };
    });
  const items = rows.areas.filter((a) => a.kind === "item" && a.geo && Object.hasOwn(FURNITURE, a.geo.type)).map((a) => ({
    id: a.id, areaId: a.id, roomId: a.parent_id, type: a.geo.type, x: a.geo.x, y: a.geo.y,
    w: a.geo.w ?? FURNITURE[a.geo.type].w, h: a.geo.h ?? FURNITURE[a.geo.type].h, rot: a.geo.rot ?? 0,
  }));
  const tasks = rows.tasks.map((t) => ({
    id: t.id, areaId: t.area_id, name: t.name, every: t.every, unit: t.unit, start: t.start,
    lastDone: t.last_done, notes: t.notes ?? "", minutes: t.minutes,
  }));
  const log = rows.completions.map((c) => ({ id: c.id, taskId: c.task_id, date: c.done_on, by: c.done_by }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { version: 1, areas, templates: seedTemplates(), tasks, log, plan: { version: 1, levels: [{ id: "ground", name: "Ground floor", rooms, items }] } };
}

// The parts of a state that are saved, keyed by database id.
function norm(s) {
  const lv = s.plan?.levels?.[0] ?? { rooms: [], items: [] };
  const areaById = new Map(s.areas.map((a) => [a.id, a]));
  const roomArea = new Map(lv.rooms.map((r) => [r.id, r.areaId]));
  const rooms = new Map(), shapes = new Map(), items = new Map(), tasks = new Map(), log = new Map();
  for (const a of s.areas) if (a.kind === "room") rooms.set(a.id, { name: a.name, walls: null });
  lv.rooms.forEach((r, i) => {
    const a = areaById.get(r.areaId);
    if (rooms.has(r.areaId)) rooms.get(r.areaId).walls = r.walls ?? null;
    shapes.set(r.areaId, { label: a?.name ?? r.label, pts: r.pts, outdoor: !!r.outdoor, surface: r.surface ?? null, sort: r.sort ?? i });
  });
  for (const it of lv.items) {
    const a = areaById.get(it.areaId);
    if (!a) continue;
    items.set(it.areaId, { name: a.name, parent_id: roomArea.get(it.roomId) ?? null,
      geo: { type: it.type, x: r2(it.x), y: r2(it.y), w: it.w, h: it.h, rot: it.rot ?? 0 } });
  }
  for (const t of s.tasks) {
    tasks.set(t.id, { area_id: t.areaId, name: t.name, every: t.every, unit: t.unit, start: t.start,
      last_done: t.lastDone ?? null, notes: t.notes ?? "", minutes: t.minutes ?? null });
  }
  for (const e of s.log) if (e.id) log.set(e.id, { task_id: e.taskId, done_on: e.date });
  return { rooms, shapes, items, tasks, log };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function changes(o, n) {
  const p = {};
  for (const k of Object.keys(n)) if (!same(o[k], n[k])) p[k] = n[k];
  return Object.keys(p).length ? p : null;
}

// Writes that turn `base` (what the database had) into `cur`. Each op is
// { method: "POST" | "PATCH" | "DELETE", table, match?: { col: value }, body? }, in a safe order:
// parents are added before children and removed after them. Only admins change the house plan's
// outlines, so for everyone else outline changes (such as a new label) aren't sent.
export function diff(base, cur, hid, { admin = true } = {}) {
  const B = norm(base), C = norm(cur), ops = [];
  const add = (table, body) => ops.push({ method: "POST", table, body });
  const patch = (table, match, body) => ops.push({ method: "PATCH", table, match, body });
  const del = (table, match) => ops.push({ method: "DELETE", table, match });

  for (const [id, r] of C.rooms) if (!B.rooms.has(id)) add("areas", { id, household_id: hid, kind: "room", name: r.name, access: "house", walls: r.walls });
  for (const [id, s] of C.shapes) if (!B.shapes.has(id) && C.rooms.has(id)) add("plan_shapes", { area_id: id, household_id: hid, ...s });
  for (const [id, it] of C.items) if (!B.items.has(id) && it.parent_id) add("areas", { id, household_id: hid, kind: "item", ...it });
  for (const [id, t] of C.tasks) if (!B.tasks.has(id)) add("tasks", { id, household_id: hid, ...t });
  for (const [id, e] of C.log) if (!B.log.has(id)) add("task_completions", { id, household_id: hid, ...e });

  for (const [id, r] of C.rooms) { const o = B.rooms.get(id); const p = o && changes(o, r); if (p) patch("areas", { id }, p); }
  for (const [id, s] of C.shapes) { const o = B.shapes.get(id); const p = admin && o && changes(o, s); if (p) patch("plan_shapes", { area_id: id }, p); }
  for (const [id, it] of C.items) {
    const o = B.items.get(id), p = o && changes(o, it);
    if (p && p.parent_id !== null) patch("areas", { id }, p);
  }
  for (const [id, t] of C.tasks) { const o = B.tasks.get(id); const p = o && changes(o, t); if (p) patch("tasks", { id }, p); }

  for (const id of B.log.keys()) if (!C.log.has(id)) del("task_completions", { id });
  for (const id of B.tasks.keys()) if (!C.tasks.has(id)) del("tasks", { id });
  for (const id of B.items.keys()) if (!C.items.has(id)) del("areas", { id });
  for (const id of B.shapes.keys()) if (!C.shapes.has(id) && C.rooms.has(id)) del("plan_shapes", { area_id: id });
  for (const id of B.rooms.keys()) if (!C.rooms.has(id)) del("areas", { id });
  return ops;
}

// Rooms that are probably private, to pre-tick in the upload form: bedrooms ("X's room"),
// bathrooms and ensuites. The admin confirms each one.
export const looksPrivate = (name) => /'s room$|bed ?room|bathroom|ensuite/i.test(name.trim());

// Writes that put a layout file onto the house plan. choices: { private: Set<name>, mine: Set<name> }.
// Rooms already on the plan (same name) get their outline updated; new rooms are added, with their
// furniture when it's a shared room or one of yours. Private rooms that aren't yours stay empty:
// their people fill them in.
export function uploadOps(layout, choices, { hid, me, existing = [], today = todayStr() }) {
  const ops = [], templates = seedTemplates();
  const byLabel = new Map(existing.map((s) => [s.label, s]));
  layout.rooms.forEach((r, i) => {
    const pts = r.pts.map(([x, y]) => [r2(x), r2(y)]);
    const shape = { pts, outdoor: !!(r.outdoor || r.surface), surface: r.surface ?? null, sort: i };
    const old = byLabel.get(r.name);
    if (old) { ops.push({ method: "PATCH", table: "plan_shapes", match: { area_id: old.area_id }, body: shape }); return; }
    const id = uid(), priv = choices.private.has(r.name), mine = priv && choices.mine.has(r.name);
    ops.push({ method: "POST", table: "areas", body: { id, household_id: hid, kind: "room", name: r.name, access: priv ? "private" : "house", walls: null } });
    ops.push({ method: "POST", table: "plan_shapes", body: { area_id: id, household_id: hid, label: r.name, ...shape } });
    if (mine) ops.push({ method: "POST", table: "area_members", body: { area_id: id, household_id: hid, user_id: me } });
    if (priv && !mine) return;
    for (const it of r.items ?? []) {
      const f = FURNITURE[it.type], iid = uid();
      ops.push({ method: "POST", table: "areas", body: { id: iid, household_id: hid, kind: "item", parent_id: id, name: it.name ?? f.label,
        geo: { type: it.type, x: r2(it.x), y: r2(it.y), w: f.w, h: f.h, rot: it.rot ?? 0 } } });
      if (f.template) for (const t of applyTemplate({ templates }, f.template, iid, today, 1)) {
        ops.push({ method: "POST", table: "tasks", body: { id: t.id, household_id: hid, area_id: iid, name: t.name, every: t.every, unit: t.unit, start: t.start, last_done: null, notes: "", minutes: null } });
      }
    }
  });
  return ops;
}
