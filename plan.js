// Floor plan logic: furniture library, sample layout, geometry and view maths. No DOM.
// Units are metres. The repo only ever contains this generic sample house; a real layout lives
// in the user's own storage (and later the private database), never in the code.
import { uid, bucket } from "./logic.js";

export const GRID = 0.1;          // snap step, metres
export const NEAR_SCALE = 40;     // px per metre at which furniture and task badges appear
export const MIN_SCALE = 6;
export const MAX_SCALE = 400;

// Furniture library. The drawings live in furniture-art.js (keyed by type); group sorts the picker.
export const FURNITURE = {
  bed:        { label: "Bed",            w: 1.53, h: 2.03, template: "tpl-bed",      group: "Bedroom" },
  desk:       { label: "Desk",           w: 1.4,  h: 0.7,  template: "tpl-desk",     group: "Bedroom" },
  wardrobe:   { label: "Wardrobe",       w: 1.2,  h: 0.6,  template: "tpl-wardrobe", group: "Bedroom" },
  drawers:    { label: "Drawers",        w: 0.8,  h: 0.45, template: "tpl-drawer",   group: "Bedroom" },
  shelf:      { label: "Shelf",          w: 0.8,  h: 0.3,  template: "tpl-shelf",    group: "Bedroom" },
  sofa:       { label: "Sofa",           w: 2.0,  h: 0.9,  template: null,           group: "Living" },
  table:      { label: "Table",          w: 1.6,  h: 0.9,  template: null,           group: "Living" },
  plant:      { label: "Plant",          w: 0.45, h: 0.45, template: null,           group: "Living" },
  bench:      { label: "Kitchen bench",  w: 2.4,  h: 0.6,  template: null,           group: "Kitchen & bathroom" },
  fridge:     { label: "Fridge",         w: 0.7,  h: 0.7,  template: null,           group: "Kitchen & bathroom" },
  bath:       { label: "Bath",           w: 1.7,  h: 0.75, template: null,           group: "Kitchen & bathroom" },
  toilet:     { label: "Toilet",         w: 0.4,  h: 0.7,  template: null,           group: "Kitchen & bathroom" },
  binWaste:   { label: "Rubbish bin",    w: 0.58, h: 0.74, template: null,           group: "Outside" },
  binRecycle: { label: "Recycling bin",  w: 0.58, h: 0.74, template: null,           group: "Outside" },
  binGarden:  { label: "Green waste bin", w: 0.58, h: 0.74, template: null,          group: "Outside" },
  poolPump:   { label: "Pool pump",      w: 0.7,  h: 0.45, template: null,           group: "Outside" },
  gate:       { label: "Gate",           w: 1.0,  h: 0.08, template: null,           group: "Outside" },
};

// Outdoor surfaces. Drawn beneath everything else, in this order; a room without one is indoors
// (or a plain outdoor area such as a carport when outdoor is true).
export const SURFACES = ["lawn", "paving", "pool"];
const layer = (r) => (r.surface ? SURFACES.indexOf(r.surface) : r.outdoor ? 3 : 4);
// Rooms in drawing order: lawns, then paths and driveways, then the pool, outdoor areas, indoor rooms.
export const drawOrder = (rooms) => rooms.map((r, i) => [r, i]).sort((a, b) => layer(a[0]) - layer(b[0]) || a[1] - b[1]).map(([r]) => r);

// Floor colour family for a room, from its surface or its name.
export function floorTone(room, name = "") {
  if (room.surface) return room.surface;
  if (room.outdoor) return "out";
  const n = name.toLowerCase();
  if (/bath|toilet|ensuite|laundry|wc\b/.test(n)) return "wet";
  if (/kitchen|dining|pantry/.test(n)) return "kit";
  if (/living|family|rumpus|lounge/.test(n)) return "liv";
  if (/bed|room|robe|study|office/.test(n)) return "bed";
  return "hall";
}

const r2 = (v) => Math.round(v * 100) / 100;
export const snap = (v, g = GRID) => r2(Math.round(v / g) * g);
export const rectPts = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

export function pointInPoly([x, y], pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polyArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return Math.abs(a) / 2;
}

export function centroid(pts) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const f = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    a += f; cx += (pts[j][0] + pts[i][0]) * f; cy += (pts[j][1] + pts[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  return [cx / (3 * a), cy / (3 * a)];
}

export function bounds(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

// Footprint of an item after rotation (rot is 0/90/180/270; x,y is the top-left of the footprint).
export const footprint = (it) => (it.rot % 180 ? { w: it.h, h: it.w } : { w: it.w, h: it.h });
export const itemCentre = (it) => { const f = footprint(it); return [it.x + f.w / 2, it.y + f.h / 2]; };

export function planBounds(level) {
  const pts = level.rooms.flatMap((r) => r.pts);
  for (const it of level.items) { const f = footprint(it); pts.push([it.x, it.y], [it.x + f.w, it.y + f.h]); }
  return pts.length ? bounds(pts) : { minX: 0, minY: 0, maxX: 10, maxY: 8 };
}

// Topmost room containing a point (in drawing order, so a pool beats the lawn around it).
export function roomAt(level, pt) {
  const rooms = drawOrder(level.rooms);
  for (let i = rooms.length - 1; i >= 0; i--) if (pointInPoly(pt, rooms[i].pts)) return rooms[i];
  return null;
}

// A room has two shapes: pts, its simple outline on the house plan, and walls, its own detailed
// shape in the room view (starts as a copy of pts). Editing inside a room changes only walls and
// furniture, never the house plan.
export const roomWalls = (room) => room.walls ?? room.pts;

// The house itself: the largest group of indoor rooms that touch each other (so a separate shed or
// granny flat doesn't count). The plan opens fitted to this.
export function houseRooms(rooms) {
  const indoor = rooms.filter((r) => !r.outdoor), bs = indoor.map((r) => bounds(r.pts)), gap = 0.3;
  const touch = (a, b) => a.minX <= b.maxX + gap && b.minX <= a.maxX + gap && a.minY <= b.maxY + gap && b.minY <= a.maxY + gap;
  const seen = new Set();
  let best = [];
  for (let i = 0; i < indoor.length; i++) {
    if (seen.has(i)) continue;
    const group = [i], stack = [i];
    seen.add(i);
    while (stack.length) {
      const k = stack.pop();
      for (let j = 0; j < indoor.length; j++) if (!seen.has(j) && touch(bs[k], bs[j])) { seen.add(j); group.push(j); stack.push(j); }
    }
    if (group.length > best.length) best = group;
  }
  return best.map((i) => indoor[i]);
}

// Smooth closed curve through the points (Catmull-Rom as cubic Béziers), for curved shapes like a pool.
export function smoothPathD(pts) {
  const n = pts.length, at = (i) => pts[(i + n) % n], f = (p) => `${r2(p[0])} ${r2(p[1])}`;
  let d = `M${f(at(0))}`;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${f([p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6])} ${f([p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6])} ${f(p2)}`;
  }
  return d + "Z";
}

// ---------- room labels ----------
// Where a name fits best inside a (possibly L-shaped) room. Tries one line and every two-line split;
// for each finds the largest text, in metres of font size, whose box lies wholly inside the room,
// placed as near the room's roomiest point as possible. holes: shapes drawn on top of this one (the
// house on a lawn, the pool on its deck), which the label keeps out of. The view turns that into on-screen pixels
// (size × zoom) and hides the label when it would be too small to read.
const CHAR_W = 0.6, LINE_H = 1.2;
const segDist = ([x, y], [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
export function labelFit(pts, text, holes = []) {
  const b = bounds(pts), step = Math.max(0.05, Math.sqrt(((b.maxX - b.minX) * (b.maxY - b.minY)) / 500));
  const cands = [];
  for (let x = b.minX + step / 2; x < b.maxX; x += step)
    for (let y = b.minY + step / 2; y < b.maxY; y += step)
      if (pointInPoly([x, y], pts) && !holes.some((hp) => pointInPoly([x, y], hp))) cands.push([x, y, Math.min(...pts.map((p, i) => segDist([x, y], p, pts[(i + 1) % pts.length])))]);
  if (!cands.length) return null;
  const pole = cands.reduce((m, c) => (c[2] > m[2] ? c : m));
  cands.sort((a, c) => Math.hypot(a[0] - pole[0], a[1] - pole[1]) - Math.hypot(c[0] - pole[0], c[1] - pole[1]));
  const words = text.split(" "), splits = [[text]];
  for (let i = 1; i < words.length; i++) splits.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
  const inBox = (x, y, hw, hh) => ([px, py]) => px > x - hw && px < x + hw && py > y - hh && py < y + hh;
  const fits = (x, y, hw, hh) => [[x - hw, y - hh], [x + hw, y - hh], [x - hw, y + hh], [x + hw, y + hh]].every((c) => pointInPoly(c, pts) && !holes.some((hp) => pointInPoly(c, hp))) &&
    !pts.some(inBox(x, y, hw, hh)) && !holes.some((hp) => hp.some(inBox(x, y, hw, hh)));
  let best = { size: 0, x: pole[0], y: pole[1], lines: splits[0], pole: [pole[0], pole[1]] };
  for (const lines of splits) {
    const cw = Math.max(...lines.map((l) => l.length)) * CHAR_W / 2, ch = lines.length * LINE_H / 2;
    const at = (size) => cands.find(([x, y]) => fits(x, y, cw * size + 0.08, ch * size + 0.04));
    let lo = 0, hi = Math.min(b.maxX - b.minX, b.maxY - b.minY), spot = null;
    for (let k = 0; k < 14; k++) { const mid = (lo + hi) / 2, c = at(mid); if (c) { lo = mid; spot = c; } else hi = mid; }
    if (spot && lo > best.size * 1.05) best = { size: r2(lo * 1000) / 1000, x: r2(spot[0]), y: r2(spot[1]), lines, pole: [pole[0], pole[1]] };
  }
  return best;
}

// Rotate 90° clockwise about the centre, keeping the centre fixed.
export function rotateItem(it) {
  const [cx, cy] = itemCentre(it);
  const rot = (it.rot + 90) % 360;
  const f = footprint({ ...it, rot });
  return { ...it, rot, x: snap(cx - f.w / 2), y: snap(cy - f.h / 2) };
}

// Add a corner in the middle of edge i (between corner i and i+1).
export function insertVertex(pts, i) {
  const p = pts[i], q = pts[(i + 1) % pts.length];
  return [...pts.slice(0, i + 1), [snap((p[0] + q[0]) / 2), snap((p[1] + q[1]) / 2)], ...pts.slice(i + 1)];
}

// Dropping a corner onto a neighbouring corner removes it (a room keeps at least 3 corners).
export function removeVertexIfMerged(pts, i, tol = 0.2) {
  const n = pts.length;
  if (n <= 3) return pts;
  for (const j of [(i + n - 1) % n, (i + 1) % n]) {
    if (Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) <= tol) return pts.filter((_, k) => k !== i);
  }
  return pts;
}

// ---------- view (screen = world * s + t) ----------
export const clampScale = (s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
export const toWorld = (v, px, py) => [(px - v.tx) / v.s, (py - v.ty) / v.s];
export const isNear = (v) => v.s >= NEAR_SCALE;

export function fitView(b, w, h, pad = 32) {
  const s = clampScale(Math.min((w - 2 * pad) / Math.max(b.maxX - b.minX, 1), (h - 2 * pad) / Math.max(b.maxY - b.minY, 1)));
  return { s, tx: (w - (b.maxX - b.minX) * s) / 2 - b.minX * s, ty: (h - (b.maxY - b.minY) * s) / 2 - b.minY * s };
}

// Zoom by `factor` keeping screen point (px, py) over the same world point.
export function zoomAt(v, factor, px, py) {
  const s = clampScale(v.s * factor);
  const [wx, wy] = toWorld(v, px, py);
  return { s, tx: px - wx * s, ty: py - wy * s };
}

// ---------- tasks on the plan ----------
// Counts of overdue and due-today tasks for a set of area ids.
export function dueCounts(tasks, areaIds, today) {
  const ids = new Set(areaIds);
  let overdue = 0, now = 0;
  for (const t of tasks) {
    if (!ids.has(t.areaId)) continue;
    const b = bucket(t, today);
    if (b === "overdue") overdue++;
    else if (b === "today") now++;
  }
  return { overdue, today: now, total: overdue + now };
}

// Shape check for plans from imported files; a bad plan is dropped and replaced by the sample.
export function validPlan(plan) {
  const num = (v) => Number.isFinite(v) && Math.abs(v) < 1e4;
  const str = (v) => typeof v === "string" && v.length > 0 && v.length < 100;
  return !!plan && Array.isArray(plan.levels) && plan.levels.length > 0 && plan.levels.every((lv) =>
    str(lv.id) && Array.isArray(lv.rooms) && Array.isArray(lv.items) &&
    lv.rooms.every((r) => str(r.id) && str(r.areaId) && (r.outdoor === undefined || typeof r.outdoor === "boolean") &&
      (r.surface === undefined || SURFACES.includes(r.surface)) &&
      [r.pts, r.walls ?? r.pts].every((ps) => Array.isArray(ps) && ps.length >= 3 && ps.length <= 64 &&
        ps.every((p) => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1])))) &&
    lv.items.every((i) => str(i.id) && str(i.areaId) && Object.hasOwn(FURNITURE, i.type) && [i.x, i.y].every(num) &&
      [i.w, i.h].every((v) => num(v) && v > 0) && [0, 90, 180, 270].includes(i.rot) && (i.roomId === null || str(i.roomId))));
}

// ---------- sample layout & migration ----------
const SAMPLE_ROOMS = [
  ["Bedroom 1", 0, 0, 4, 4], ["Bedroom 2", 0, 4, 4, 4], ["Bathroom", 4, 0, 2.5, 2.5], ["Laundry", 4, 2.5, 2.5, 1.5],
  ["Hall", 4, 4, 2.5, 4], ["Kitchen", 6.5, 0, 4.5, 4], ["Bedroom 3", 11, 0, 3, 4], ["Living", 6.5, 4, 7.5, 4],
];

// Give a state without a plan the sample house. Existing furniture areas made from templates
// (bed, desk, shelf, ...) are placed in Bedroom 1 so earlier data shows up on the plan.
export function ensurePlan(state) {
  if (state.plan?.levels?.length) return false;
  const level = { id: uid(), name: "Ground floor", rooms: [], items: [] };
  const existingRoom = state.areas.find((a) => a.templateId === "tpl-room" && !a.kind);
  for (const [name, x, y, w, h] of SAMPLE_ROOMS) {
    let area;
    if (name === "Bedroom 1" && existingRoom) {
      area = existingRoom;
      if (area.name === "Room (general)") area.name = name;
    } else {
      area = { id: uid(), name, templateId: null };
      state.areas.push(area);
    }
    area.kind = "room";
    level.rooms.push({ id: uid(), areaId: area.id, pts: rectPts(x, y, w, h) });
  }
  const typeByTemplate = Object.fromEntries(Object.entries(FURNITURE).filter(([, f]) => f.template).map(([k, f]) => [f.template, k]));
  const bed1 = level.rooms[0];
  let cx = 0.1, cy = 0.1, rowH = 0;
  for (const a of state.areas) {
    const type = typeByTemplate[a.templateId];
    if (!type || a.kind) continue;
    const f = FURNITURE[type];
    if (cx + f.w > 3.9) { cx = 0.1; cy = r2(cy + rowH + 0.1); rowH = 0; }
    level.items.push({ id: uid(), areaId: a.id, type, roomId: bed1.id, x: r2(cx), y: cy, w: f.w, h: f.h, rot: 0 });
    a.kind = "item";
    cx = r2(cx + f.w + 0.1);
    rowH = Math.max(rowH, f.h);
  }
  state.plan = { version: 1, levels: [level] };
  return true;
}

// Where an area appears on the plan, if anywhere.
export function findOnPlan(state, areaId) {
  for (const level of state.plan?.levels ?? []) {
    const room = level.rooms.find((r) => r.areaId === areaId);
    if (room) return { level, room };
    const item = level.items.find((i) => i.areaId === areaId);
    if (item) return { level, item };
  }
  return null;
}

// Remove an area with its tasks and plan shapes. Removing a room also removes the furniture in it.
export function removeArea(state, areaId) {
  const ids = new Set([areaId]);
  for (const level of state.plan?.levels ?? []) {
    const room = level.rooms.find((r) => r.areaId === areaId);
    if (room) {
      for (const it of level.items) if (it.roomId === room.id) ids.add(it.areaId);
      level.rooms = level.rooms.filter((r) => r !== room);
    }
    level.items = level.items.filter((it) => !ids.has(it.areaId));
  }
  state.tasks = state.tasks.filter((t) => !ids.has(t.areaId));
  state.areas = state.areas.filter((a) => !ids.has(a.id));
}

// Next free numbered name, e.g. "Shelf 5".
export function nextName(state, label) {
  const used = new Set(state.areas.map((a) => a.name));
  if (!used.has(label)) return label;
  for (let n = 2; ; n++) if (!used.has(`${label} ${n}`)) return `${label} ${n}`;
}

// ---------- layout files ----------
// A layout file holds room shapes and optional fixed items (bins, a pool pump, a gate):
// { app: "dorset-hq-layout", rooms: [{ name, pts, outdoor?, surface?, from?, items?: [{ type, name?, x, y, rot? }] }] }.
// Item positions are in plan metres, like the room corners. The file is kept outside the repo
// (real layouts are private) and imported in Settings.
export function validLayout(x) {
  const n = (v) => Number.isFinite(v) && Math.abs(v) < 1e4;
  const pt = (p) => Array.isArray(p) && p.length === 2 && p.every(n);
  const name = (v) => typeof v === "string" && v.length >= 1 && v.length <= 80;
  const item = (i) => !!i && Object.hasOwn(FURNITURE, i.type) && n(i.x) && n(i.y) && (i.name === undefined || name(i.name)) &&
    (i.rot === undefined || [0, 90, 180, 270].includes(i.rot));
  return x?.app === "dorset-hq-layout" && Array.isArray(x.rooms) && x.rooms.length >= 1 && x.rooms.length <= 100 &&
    x.rooms.every((r) => name(r.name) && Array.isArray(r.pts) && r.pts.length >= 3 && r.pts.length <= 64 && r.pts.every(pt) &&
      (r.outdoor === undefined || typeof r.outdoor === "boolean") && (r.surface === undefined || SURFACES.includes(r.surface)) &&
      (r.from === undefined || name(r.from)) && (r.items === undefined || (Array.isArray(r.items) && r.items.length <= 50 && r.items.every(item))));
}

// Replace the rooms with a layout, keeping every task. A room reuses the existing room area with the
// same name (or the one named in `from`, which is renamed), so its tasks and furniture come along;
// furniture keeps its place relative to the room's corner. Old rooms that aren't in the layout are
// dropped if they have no tasks, otherwise kept as areas that aren't on the plan.
export function mergeLayout(state, layout) {
  ensurePlan(state);
  const lv = state.plan.levels[0];
  const oldRooms = lv.rooms, used = new Set();
  const findRoomArea = (n) => state.areas.find((a) => a.kind === "room" && a.name === n && !used.has(a.id));
  const rooms = layout.rooms.map((r) => {
    let area = findRoomArea(r.name) ?? (r.from ? findRoomArea(r.from) : null);
    if (area) area.name = r.name;
    else { area = { id: uid(), name: r.name, templateId: null, kind: "room" }; state.areas.push(area); }
    used.add(area.id);
    const old = oldRooms.find((o) => o.areaId === area.id);
    return { id: old?.id ?? uid(), areaId: area.id, pts: r.pts.map(([x, y]) => [r2(x), r2(y)]),
      ...(r.outdoor || r.surface ? { outdoor: true } : {}), ...(r.surface ? { surface: r.surface } : {}),
      ...(old?.walls ? { walls: old.walls } : {}) };
  });
  for (const o of oldRooms) {
    if (used.has(o.areaId)) continue;
    if (state.tasks.some((t) => t.areaId === o.areaId)) { const a = state.areas.find((x) => x.id === o.areaId); if (a) delete a.kind; }
    else state.areas = state.areas.filter((a) => a.id !== o.areaId);
  }
  let moved = 0;
  for (const it of lv.items) {
    const old = oldRooms.find((o) => o.id === it.roomId);
    const dest = rooms.find((r) => r.id === it.roomId) ?? rooms[0];
    if (dest.id !== it.roomId) moved++;
    if (old) {
      const ob = bounds(old.pts), nb = bounds(dest.pts);
      it.x = r2(it.x - ob.minX + nb.minX); it.y = r2(it.y - ob.minY + nb.minY);
    }
    it.roomId = dest.id;
  }
  lv.rooms = rooms;
  // Fixed items from the file are added once; if one with that name is already on the plan it is left
  // where the user put it.
  let added = 0;
  layout.rooms.forEach((r, ri) => {
    for (const it of r.items ?? []) {
      const f = FURNITURE[it.type], nm = it.name ?? f.label;
      const onPlan = state.areas.find((a) => a.kind === "item" && a.name === nm && lv.items.some((i) => i.areaId === a.id));
      if (onPlan) continue;
      const area = { id: uid(), name: nm, templateId: f.template, kind: "item" };
      state.areas.push(area);
      lv.items.push({ id: uid(), areaId: area.id, type: it.type, x: r2(it.x), y: r2(it.y), w: f.w, h: f.h, rot: it.rot ?? 0, roomId: rooms[ri].id });
      added++;
    }
  });
  return { rooms: rooms.length, moved, added };
}
