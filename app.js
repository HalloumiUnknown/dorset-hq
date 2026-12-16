import {
  UNITS, uid, todayStr, bucket, dueDate, dueLabel, freqLabel, daysUntil,
  makeTask, applyTemplate, markDone,
} from "./logic.js";
import { exportJSON } from "./store.js";
import { isOffline } from "./api.js";
import * as R from "./remote.js";
import { gate, accountSection } from "./account.js";
import { h, svg, icon } from "./dom.js";
import { ART } from "./furniture-art.js";
import { FURNITURE, floorTone, roomWalls, findOnPlan, removeArea, rotateItem, nextName, roomAt, rectPts, snap, polyArea, dueCounts } from "./plan.js";
import { createPlanView } from "./planview.js";

// state: what this person can see, from the database. base: the same as last saved there.
let state = null, base = null, status = "loading", gateMsg = "", loadedAt = 0, planKey = "", needFit = false;
let tab = "home";
let openAreaId = null;

const $ = (sel) => document.querySelector(sel);
const view = $("#view");
const ro = () => R.ctx.readOnly;

const commit = () => { saveTemplates(); render(); schedulePush(); };
const areaName = (id) => state.areas.find((a) => a.id === id)?.name ?? state.plan.levels[0].rooms.find((r) => r.areaId === id)?.label ?? "—";

// ---------- loading and saving ----------
// Templates are personal shortcuts kept on this device.
const TPL = "dorsethq.templates";
function saveTemplates() { if (state) localStorage.setItem(TPL, JSON.stringify(state.templates)); }
function localTemplates(s) { try { const t = JSON.parse(localStorage.getItem(TPL)); if (Array.isArray(t)) s.templates = t; } catch {} }

async function boot(message = "") {
  if (sheetContent) closeSheet();
  status = "loading"; gateMsg = message; tab = "home"; openAreaId = null; $("#toast").hidden = true; render();
  try { status = await R.resolve(); } catch (e) { status = "out"; gateMsg = e.message; }
  if (status === "ready") {
    try { await reloadData(false); } catch (e) { status = "error"; gateMsg = e.message; }
  }
  render();
}

async function reloadData(draw = true) {
  const s = await R.load();
  localTemplates(s);
  const key = s.plan.levels[0].rooms.map((r) => r.id).join();
  if (key !== planKey) { planKey = key; needFit = true; }
  state = s; base = structuredClone(s); loadedAt = Date.now(); edits = saved = 0;
  if (pv?.focus && !state.plan.levels[0].rooms.some((r) => r.id === pv.focus.id && !r.locked)) pv.setFocus(null);
  if (draw) render();
}

// Changes are sent shortly after they're made. Offline, they wait and go when the connection is back.
let pushTimer, pushing = false, edits = 0, saved = 0;
function schedulePush() {
  if (!state || ro()) return;
  edits++;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(flush, 400);
}
async function flush() {
  if (pushing) { pushTimer = setTimeout(flush, 400); return; }
  if (saved === edits) return;
  pushing = true;
  const n = edits, snap = structuredClone(state);
  try {
    await R.push(base, snap);
    base = snap; saved = n;
  } catch (e) {
    if (isOffline(e)) toast("You're offline: changes will save when you're back online.");
    else { toast(`Not saved: ${e.message}`); try { await reloadData(); } catch {} }
  } finally { pushing = false; }
}
addEventListener("online", () => { if (saved !== edits) flush(); });

// ---------- toast ----------
let toastTimer;
function toast(msg, undo) {
  const t = $("#toast");
  t.replaceChildren(...[h("span", {}, msg), undo ? h("button", { onclick: () => { undo(); t.hidden = true; } }, "Undo") : null].filter(Boolean));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 5000);
}

// ---------- generic form dialog ----------
function openForm({ title, fields, submitLabel = "Save", onSubmit, onDelete }) {
  const dlg = $("#dlg");
  const form = h("form", { method: "dialog", class: "form" });
  const inputs = {};
  form.append(h("h2", {}, title));
  for (const f of fields) {
    let input;
    if (f.type === "select") {
      input = h("select", {}, f.options.map((o) => h("option", { value: o.value }, o.label)));
      input.value = f.value ?? f.options[0]?.value ?? "";
    } else if (f.type === "textarea") {
      input = h("textarea", { rows: 2 });
      input.value = f.value ?? "";
    } else {
      input = h("input", { type: f.type || "text", min: f.min, max: f.max, placeholder: f.placeholder });
      input.value = f.value ?? "";
    }
    if (f.required) input.required = true;
    inputs[f.name] = input;
    form.append(h("label", { class: f.inline ? "inline" : "" }, h("span", {}, f.label), input));
  }
  const actions = h("div", { class: "actions" },
    onDelete ? h("button", { type: "button", class: "danger", onclick: () => { if (confirm("Delete this? This can't be undone.")) { dlg.close(); onDelete(); } } }, "Delete") : null,
    h("span", { class: "spacer" }),
    h("button", { type: "button", onclick: () => dlg.close() }, "Cancel"),
    h("button", { type: "submit", class: "primary" }, submitLabel),
  );
  form.append(actions);
  form.addEventListener("submit", (e) => {
    if (!form.checkValidity()) return;
    const vals = {};
    for (const [k, el] of Object.entries(inputs)) vals[k] = el.value;
    onSubmit(vals);
  });
  dlg.replaceChildren(form);
  dlg.showModal();
  const first = form.querySelector("input,select,textarea");
  first?.focus();
}

const unitOptions = UNITS.map((u) => ({ value: u, label: u + "(s)" }));
const areaOptions = () => state.areas.map((a) => ({ value: a.id, label: a.name }));

// ---------- task / area actions ----------
const viewOnly = () => toast("This phone can only look. Sign in as yourself (Settings) to make changes.");

function taskForm(task, defaultAreaId) {
  if (ro()) return viewOnly();
  const isNew = !task;
  openForm({
    title: isNew ? "New task" : "Edit task",
    fields: [
      { name: "name", label: "Task", value: task?.name, required: true, placeholder: "e.g. Dust shelf" },
      { name: "areaId", label: "Area", type: "select", options: areaOptions(), value: task?.areaId ?? defaultAreaId },
      { name: "every", label: "Repeat every", type: "number", min: 1, value: task?.every ?? 1, required: true, inline: true },
      { name: "unit", label: "Unit", type: "select", options: unitOptions, value: task?.unit ?? "week", inline: true },
      { name: "lastDone", label: isNew ? "Last done (optional — leave empty to start today)" : "Last done", type: "date", value: task?.lastDone ?? "" },
      { name: "notes", label: "Notes", type: "textarea", value: task?.notes ?? "" },
    ],
    onSubmit: (v) => {
      const today = todayStr();
      if (isNew) state.tasks.push(makeTask(v, today));
      else Object.assign(task, { name: v.name.trim(), areaId: v.areaId, every: Math.max(1, Math.floor(+v.every) || 1), unit: v.unit, lastDone: v.lastDone || null, notes: v.notes });
      commit();
    },
    onDelete: isNew ? null : () => { state.tasks = state.tasks.filter((t) => t.id !== task.id); commit(); },
  });
}

// Ticking a task off asks first: the card shows as ticked and a bar at the bottom offers Cancel / Done.
let pendingDone = null;
function askDone(task, li) {
  if (ro()) return viewOnly();
  const bar = $("#confirm");
  pendingDone?.li.classList.remove("pending");
  pendingDone = { task, li };
  li.classList.add("pending");
  const close = () => { bar.classList.remove("show"); setTimeout(() => { if (!pendingDone) bar.hidden = true; }, 250); };
  const cancel = () => { li.classList.remove("pending"); pendingDone = null; close(); };
  bar.replaceChildren(
    h("p", {}, "Tick off ", h("b", {}, task.name), "?"),
    h("div", { class: "actions" },
      h("button", { onclick: cancel }, "Cancel"),
      h("button", { class: "primary", onclick: () => { pendingDone = null; close(); completeTask(task); } }, "Done")));
  bar.hidden = false;
  requestAnimationFrame(() => bar.classList.add("show"));
  bar.querySelector(".primary").focus();
}

function completeTask(task) {
  const prev = task.lastDone;
  const today = todayStr();
  Object.assign(task, markDone(task, today));
  const entry = { id: uid(), taskId: task.id, date: today, by: R.ctx.userId };
  state.log.push(entry);
  commit();
  toast(`Done: ${task.name}`, () => {
    task.lastDone = prev;
    state.log = state.log.filter((e) => e !== entry);
    commit();
  });
}

function areaForm(area) {
  const isNew = !area;
  const tplOpts = [{ value: "", label: "— none —" }, ...state.templates.map((t) => ({ value: t.id, label: t.name }))];
  openForm({
    title: isNew ? "New area" : "Rename area",
    fields: [
      { name: "name", label: "Name", value: area?.name, required: true, placeholder: "e.g. Bedside table" },
      isNew && { name: "templateId", label: "Start from template", type: "select", options: tplOpts, value: "" },
    ].filter(Boolean),
    onSubmit: (v) => {
      if (isNew) {
        const a = { id: uid(), name: v.name.trim(), templateId: v.templateId || null, kind: "room" };
        state.areas.push(a);
        if (v.templateId) state.tasks.push(...applyTemplate(state, v.templateId, a.id, todayStr()));
        openAreaId = a.id; tab = "areas";
      } else area.name = v.name.trim();
      commit();
    },
    onDelete: isNew ? null : () => {
      removeArea(state, area.id);
      openAreaId = null;
      commit();
    },
  });
}

function applyTemplateForm(area) {
  openForm({
    title: `Add template tasks to ${area.name}`,
    submitLabel: "Add tasks",
    fields: [{ name: "templateId", label: "Template", type: "select", options: state.templates.map((t) => ({ value: t.id, label: t.name })) }],
    onSubmit: (v) => { state.tasks.push(...applyTemplate(state, v.templateId, area.id, todayStr())); commit(); },
  });
}

// ---------- views ----------
// Picture for a task: the furniture it belongs to, or a tile in its room's floor colour.
function taskTile(t) {
  const where = findOnPlan(state, t.areaId);
  if (where?.item && Object.hasOwn(ART, where.item.type)) return h("span", { class: "tile" }, artThumb(where.item.type, 36));
  const room = where?.room;
  return h("span", { class: `tile tone-${room ? floorTone(room, areaName(t.areaId)) : "hall"}` }, icon("home"));
}

function taskRow(t, today, { showArea = true, tile = false } = {}) {
  const b = bucket(t, today);
  const li = h("li", { class: `task ${b}` });
  li.append(
    h("button", { class: "check", "aria-label": `Tick off ${t.name}`, onclick: () => askDone(t, li) }),
    h("button", { class: "body", onclick: () => taskForm(t) },
      h("span", { class: "name" }, t.name),
      h("span", { class: "meta" }, [showArea ? areaName(t.areaId) : null, freqLabel(t), dueLabel(t, today)].filter(Boolean).join(" · ")),
    ),
    tile ? taskTile(t) : null,
  );
  return li;
}

function section(title, tasks, today, opts) {
  if (!tasks.length) return null;
  return h("section", {}, h("h3", {}, `${title} `, h("small", {}, tasks.length)), h("ul", { class: "list" }, tasks.map((t) => taskRow(t, today, opts))));
}

function renderDue() {
  const today = todayStr();
  const by = { overdue: [], today: [], week: [], later: [] };
  for (const t of state.tasks) by[bucket(t, today)].push(t);
  for (const k in by) by[k].sort((a, b) => daysUntil(a, today) - daysUntil(b, today) || a.name.localeCompare(b.name));
  const nothing = !by.overdue.length && !by.today.length && !by.week.length;
  return h("div", {},
    h("header", { class: "top" }, h("h1", {}, "Due"), ro() ? null : h("button", { class: "primary", onclick: () => taskForm(null, state.areas[0]?.id) }, "+ Task")),
    nothing ? h("p", { class: "empty" }, "Nothing due this week. 🎉") : null,
    section("Overdue", by.overdue, today),
    section("Today", by.today, today),
    section("Next 7 days", by.week, today),
    by.later.length ? h("details", {}, h("summary", {}, `Later (${by.later.length})`), h("ul", { class: "list" }, by.later.slice(0, 60).map((t) => taskRow(t, today)))) : null,
  );
}

function renderAreas() {
  const today = todayStr();
  const area = state.areas.find((a) => a.id === openAreaId);
  if (area) {
    const tasks = state.tasks.filter((t) => t.areaId === area.id).sort((a, b) => daysUntil(a, today) - daysUntil(b, today));
    return h("div", {},
      h("header", { class: "top" },
        h("button", { onclick: () => { openAreaId = null; render(); } }, "‹ Areas"),
        h("h1", {}, area.name),
        ro() ? h("span") : h("button", { onclick: () => areaForm(area) }, "Edit"),
      ),
      ro() ? null : h("div", { class: "row" },
        h("button", { class: "primary", onclick: () => taskForm(null, area.id) }, "+ Task"),
        h("button", { onclick: () => applyTemplateForm(area) }, "+ From template"),
      ),
      tasks.length ? h("ul", { class: "list" }, tasks.map((t) => taskRow(t, today, { showArea: false }))) : h("p", { class: "empty" }, "No tasks yet."),
    );
  }
  return h("div", {},
    h("header", { class: "top" }, h("h1", {}, "Areas"), R.isAdmin() ? h("button", { class: "primary", onclick: () => areaForm(null) }, "+ Area") : null),
    h("ul", { class: "list" }, state.areas.map((a) => {
      const ts = state.tasks.filter((t) => t.areaId === a.id);
      const over = ts.filter((t) => bucket(t, today) === "overdue").length;
      return h("li", { class: "area" }, h("button", { class: "body", onclick: () => { openAreaId = a.id; render(); } },
        h("span", { class: "name" }, a.name),
        h("span", { class: "meta" }, `${ts.length} tasks`, over ? h("b", { class: "badge" }, `${over} overdue`) : null)));
    })),
  );
}

function templateEditor(tpl) {
  const rows = tpl.tasks.map((tt) => ({ ...tt }));
  const dlg = $("#dlg");
  const list = h("div", { class: "tplrows" });
  const nameInput = h("input", { value: tpl.name, required: true });
  const drawRows = () => {
    list.replaceChildren(...rows.map((r, i) => h("div", { class: "tplrow" },
      h("input", { value: r.name, "aria-label": "Task name", oninput: (e) => (r.name = e.target.value) }),
      h("input", { type: "number", min: 1, value: r.every, "aria-label": "Every", oninput: (e) => (r.every = Math.max(1, +e.target.value || 1)) }),
      (() => { const s = h("select", { "aria-label": "Unit", onchange: (e) => (r.unit = e.target.value) }, UNITS.map((u) => h("option", { value: u }, u))); s.value = r.unit; return s; })(),
      h("button", { type: "button", "aria-label": "Remove", onclick: () => { rows.splice(i, 1); drawRows(); } }, "✕"),
    )));
  };
  drawRows();
  const form = h("form", { method: "dialog", class: "form" },
    h("h2", {}, "Edit template"),
    h("label", {}, h("span", {}, "Template name"), nameInput),
    list,
    h("button", { type: "button", onclick: () => { rows.push({ name: "", every: 1, unit: "week" }); drawRows(); } }, "+ Add task"),
    h("p", { class: "hint" }, "Changes affect areas you add this template to in future, not existing tasks."),
    h("div", { class: "actions" },
      h("button", { type: "button", class: "danger", onclick: () => { if (confirm("Delete this template? Existing tasks are kept.")) { state.templates = state.templates.filter((t) => t.id !== tpl.id); dlg.close(); commit(); } } }, "Delete"),
      h("span", { class: "spacer" }),
      h("button", { type: "button", onclick: () => dlg.close() }, "Cancel"),
      h("button", { type: "submit", class: "primary" }, "Save")),
  );
  form.addEventListener("submit", () => {
    tpl.name = nameInput.value.trim() || tpl.name;
    tpl.tasks = rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), every: r.every, unit: r.unit }));
    commit();
  });
  dlg.replaceChildren(form);
  dlg.showModal();
}

function renderTemplates() {
  return h("div", {},
    h("header", { class: "top" }, h("h1", {}, "Templates"), h("button", { class: "primary", onclick: () => {
      const t = { id: uid(), name: "New template", tasks: [] };
      state.templates.push(t); saveTemplates(); templateEditor(t);
    } }, "+ Template")),
    h("p", { class: "hint" }, "Templates are reusable task sets. Add one to any area to create its routine."),
    h("ul", { class: "list" }, state.templates.map((t) => h("li", { class: "area" }, h("button", { class: "body", onclick: () => templateEditor(t) },
      h("span", { class: "name" }, t.name),
      h("span", { class: "meta" }, t.tasks.map((x) => x.name).join(", ") || "No tasks"))))),
  );
}

function renderSettings() {
  return h("div", {},
    h("header", { class: "top" }, h("h1", {}, "Settings")),
    ...accountSection({ state, toast, reboot: () => boot(), reload: () => reloadData() }),
    h("section", {}, h("h3", {}, "Backup"),
      h("p", { class: "hint" }, "Everything is saved to the house database. You can also download a copy of what you can see. Keep it private: it isn't locked."),
      h("button", { onclick: () => {
        const a = h("a", { href: URL.createObjectURL(new Blob([exportJSON(state)], { type: "application/json" })), download: `dorset-hq-${todayStr()}.json` });
        document.body.append(a); a.click(); a.remove();
      } }, "Download a copy")),
    h("p", { class: "hint" }, `${state.areas.length} areas · ${state.tasks.length} tasks · ${state.log.length} completions logged`),
  );
}

// ---------- bottom sheet ----------
const sheet = $("#sheet");
let sheetContent = null; // () => nodes; redrawn on every render while open

function openSheet(builder) {
  sheetContent = builder;
  drawSheet();
  if (!sheet.open) { sheet.showModal(); requestAnimationFrame(() => sheet.classList.add("open")); }
  sheet.scrollTop = 0;
}
function closeSheet() {
  sheetContent = null;
  sheet.classList.remove("open");
  setTimeout(() => { if (!sheetContent && sheet.open) sheet.close(); }, 320);
}
function drawSheet() {
  const nodes = sheetContent?.();
  if (!nodes) return closeSheet();
  sheet.replaceChildren(h("div", { class: "grabber", "aria-hidden": "true" }), ...nodes.filter(Boolean));
}
sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
sheet.addEventListener("cancel", (e) => { e.preventDefault(); closeSheet(); });

const sheetHead = (title, meta) => h("header", { class: "sheet-head" },
  h("div", {}, h("h2", {}, title), meta ? h("p", { class: "meta" }, meta) : null),
  h("button", { class: "icon-btn", "aria-label": "Close", onclick: closeSheet }, icon("close")));

function areaSheet(areaId) {
  const area = state.areas.find((a) => a.id === areaId);
  if (!area) return null;
  const today = todayStr();
  const where = findOnPlan(state, areaId);
  const tasks = state.tasks.filter((t) => t.areaId === areaId).sort((a, b) => daysUntil(a, today) - daysUntil(b, today));
  let meta = "Not on the floor plan";
  if (where?.room) meta = `Room · ${polyArea(roomWalls(where.room)).toFixed(1)} m²`;
  if (where?.item) {
    const room = where.level.rooms.find((r) => r.id === where.item.roomId);
    meta = `${FURNITURE[where.item.type]?.label ?? "Furniture"}${room ? ` · in ${areaName(room.areaId)}` : ""}`;
  }
  const furniture = where?.room ? where.level.items.filter((i) => i.roomId === where.room.id) : [];
  const canRemove = area.kind === "item" || R.isAdmin();
  return [
    sheetHead(area.name, meta),
    ro() ? null : h("div", { class: "row" },
      where?.room && pv?.focus?.id !== where.room.id ? h("button", { class: "primary", onclick: () => { closeSheet(); enterRoom(where.room.id); } }, "Open room") : null,
      h("button", { class: where?.room && pv?.focus?.id !== where.room.id ? "" : "primary", onclick: () => taskForm(null, areaId) }, "+ Task"),
      h("button", { onclick: () => applyTemplateForm(area) }, "+ From template")),
    tasks.length ? h("ul", { class: "list" }, tasks.map((t) => taskRow(t, today, { showArea: false }))) : h("p", { class: "empty" }, "No tasks yet."),
    furniture.length ? h("section", {}, h("h3", {}, "In this room"), h("ul", { class: "list" }, furniture.map((it) => {
      const c = dueCounts(state.tasks, [it.areaId], today);
      return h("li", { class: "area" }, h("button", { class: "body", onclick: () => openSheet(() => areaSheet(it.areaId)) },
        h("span", { class: "name" }, areaName(it.areaId)),
        h("span", { class: "meta" }, `${state.tasks.filter((t) => t.areaId === it.areaId).length} tasks`, c.total ? h("b", { class: "badge" }, `${c.total} due`) : null)));
    }))) : null,
    ro() ? null : h("section", {}, h("h3", {}, "Layout"), h("div", { class: "row" },
      h("button", { onclick: () => areaForm(area) }, "Rename"),
      where?.item ? h("button", { onclick: () => {
        const items = where.level.items;
        items[items.indexOf(where.item)] = rotateItem(where.item);
        commit();
      } }, icon("rotate"), " Rotate") : null,
      canRemove && h("button", { class: "danger", onclick: () => {
        const extra = furniture.length ? ` and the ${furniture.length} pieces of furniture in it` : "";
        if (!confirm(`Remove ${area.name}${extra}, with all their tasks? This can't be undone.`)) return;
        removeArea(state, areaId); closeSheet(); commit();
      } }, "Remove"))),
  ];
}

// Small drawing of a furniture type, scaled to fit a square box (px).
function artThumb(type, box = 44) {
  const f = FURNITURE[type], sc = (box - 8) / Math.max(f.w, f.h, 0.5);
  return svg("svg", { class: "thumb", width: box, height: box, viewBox: `0 0 ${box} ${box}`, "aria-hidden": "true" },
    svg("g", { transform: `translate(${(box - f.w * sc) / 2} ${(box - f.h * sc) / 2}) scale(${sc})` }, ...ART[type](f.w, f.h).map(([t, a]) => svg(t, a))));
}

function furnitureLibrary() {
  const groups = [...new Set(Object.values(FURNITURE).map((f) => f.group))];
  return [
    sheetHead("Add furniture", "It appears in the middle of the screen. Drag it into place, even outside the walls for built-ins."),
    ...groups.map((g) => h("section", {}, h("h3", {}, g), h("div", { class: "lib" }, Object.entries(FURNITURE).filter(([, f]) => f.group === g).map(([type, f]) =>
      h("button", { class: "lib-tile", onclick: () => addFurniture(type) }, artThumb(type),
        h("span", {}, h("span", { class: "name" }, f.label), h("span", { class: "meta" }, `${f.w} × ${f.h} m${f.template ? " · with tasks" : ""}`))))))),
  ];
}

function addFurniture(type) {
  const f = FURNITURE[type], lv = state.plan.levels[0], [cx, cy] = pv.centre(), today = todayStr();
  const area = { id: uid(), name: nextName(state, f.label), templateId: f.template, kind: "item" };
  state.areas.push(area);
  if (f.template) state.tasks.push(...applyTemplate(state, f.template, area.id, today, 1));
  lv.items.push({ id: uid(), areaId: area.id, type, x: snap(cx - f.w / 2), y: snap(cy - f.h / 2), w: f.w, h: f.h, rot: 0, roomId: pv.focus?.id ?? roomAt(lv, [cx, cy])?.id ?? null });
  closeSheet();
  commit();
  toast(`Added ${area.name}`);
}

function addRoom() {
  const [cx, cy] = pv.centre();
  const area = { id: uid(), name: nextName(state, "Room"), templateId: null, kind: "room" };
  state.areas.push(area);
  state.plan.levels[0].rooms.push({ id: uid(), areaId: area.id, pts: rectPts(snap(cx - 1.5), snap(cy - 1.5), 3, 3) });
  commit();
  toast(`Added ${area.name}. Drag its corners to reshape it.`);
}

// ---------- home: header, the floor plan, and what's due ----------
let pv = null, homeEl = null, homeHead = null, planHead = null, homeTools = null, duePeek = null;
function enterRoom(roomId) {
  const room = state.plan.levels[0].rooms.find((r) => r.id === roomId);
  if (room?.locked) return toast(`${room.label} is private.`);
  pv.setEditing(false); pv.setFocus(roomId); render();
}
function leaveRoom() { pv.setEditing(false); pv.setFocus(null); render(); }

function renderHome() {
  if (!pv) {
    pv = createPlanView({
      getState: () => state, getToday: todayStr,
      onOpen: (id) => state.areas.some((a) => a.id === id) ? openSheet(() => areaSheet(id)) : enterRoom(id),
      onEnterRoom: enterRoom,
      onChange: schedulePush,
    });
    homeHead = h("header", { class: "home-head" });
    planHead = h("div", { class: "plan-head" });
    homeTools = h("div", { class: "plan-tools" });
    duePeek = h("section", { class: "due-peek" });
    homeEl = h("div", { class: "home-page" }, homeHead, planHead, h("div", { class: "plan-wrap" }, pv.el, homeTools), duePeek);
  }
  pv.refresh();
  if (needFit) { needFit = false; requestAnimationFrame(() => pv.fit()); }
  const today = todayStr(), room = pv.focus, lv = state.plan.levels[0];
  const ids = room ? [room.areaId, ...lv.items.filter((i) => i.roomId === room.id).map((i) => i.areaId)] : state.areas.map((a) => a.id);
  const c = dueCounts(state.tasks, ids, today);
  const toDue = () => { tab = "due"; render(); };
  const chips = h("div", { class: "chips" }, ...[
    c.today ? h("button", { class: "chip accent", onclick: toDue }, h("i", { class: "dot" }), `${c.today} due today`) : null,
    c.overdue ? h("button", { class: "chip late", onclick: toDue }, `${c.overdue} overdue`) : null,
    !c.total ? h("span", { class: "chip" }, "All caught up") : null,
    room ? h("button", { class: "chip", onclick: () => openSheet(() => areaSheet(room.areaId)) }, `${polyArea(roomWalls(room)).toFixed(1)} m²`) : null,
  ].filter(Boolean));
  const canEdit = room ? !ro() : R.isAdmin();
  const editBtn = !canEdit ? h("span") : h("button", { class: `pill ${pv.editing ? "primary" : ""}`, "aria-pressed": String(pv.editing), onclick: () => { pv.setEditing(!pv.editing); render(); } },
    pv.editing ? null : icon("edit"), pv.editing ? "Done" : "Edit");
  const hour = new Date().getHours();

  if (room) {
    homeHead.className = "home-head room";
    homeHead.replaceChildren(
      h("div", { class: "head-btns" },
        h("button", { class: "round", "aria-label": "Back to the house", onclick: leaveRoom }, icon("back")),
        editBtn),
      h("h1", {}, areaName(room.areaId)), chips);
    planHead.replaceChildren();
  } else {
    homeHead.className = "home-head";
    homeHead.replaceChildren(
      h("div", { class: "head-btns" }, h("span"),
        ro() ? h("button", { class: "pill", onclick: () => { tab = "settings"; render(); } }, "View only · Sign in")
          : h("button", { class: "round", "aria-label": "Add a task", onclick: () => taskForm(null) }, icon("plus"))),
      h("p", { class: "eyebrow" }, new Date().toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" })),
      h("h1", {}, hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"), chips);
    planHead.replaceChildren(h("h2", {}, "Your home"), editBtn);
  }

  homeTools.replaceChildren(...[
    room && !pv.editing ? h("button", { class: "pill", onclick: () => openSheet(() => areaSheet(room.areaId)) }, "Chores") : null,
    room && pv.editing ? h("button", { class: "pill", onclick: () => openSheet(() => areaSheet(room.areaId)) }, icon("room"), " Room") : null,
    room && pv.editing ? h("button", { class: "pill primary", onclick: () => openSheet(furnitureLibrary) }, icon("sofa"), " Furniture") : null,
    !room && pv.editing ? h("button", { class: "pill", onclick: addRoom }, icon("plus"), " Room") : null,
    !room && pv.editing ? h("span", { class: "tool-hint" }, "Drag rooms and corners. Tap a room to rename.") : null,
    h("button", { class: "pill icon-btn", "aria-label": room ? "Fit the room" : "Show the whole property", onclick: () => room ? pv.fit() : pv.fitWhole() }, icon("fit")),
  ].filter(Boolean));

  // The next couple of chores: due today and overdue first, for the open room or the whole house.
  const idSet = new Set(ids);
  const next = state.tasks.filter((t) => idSet.has(t.areaId)).sort((a, b) => daysUntil(a, today) - daysUntil(b, today));
  const dueNow = next.filter((t) => daysUntil(t, today) <= 0);
  const shown = (dueNow.length ? dueNow : next).slice(0, 2);
  duePeek.replaceChildren(
    h("div", { class: "section-head" }, h("h2", {}, dueNow.length ? "Due today" : "Coming up"),
      h("button", { class: "link", onclick: room ? () => openSheet(() => areaSheet(room.areaId)) : toDue }, "See all")),
    shown.length ? h("ul", { class: "list" }, shown.map((t) => taskRow(t, today, { tile: true }))) : h("p", { class: "empty" }, "Nothing to do here."));
  return homeEl;
}

function render() {
  document.body.classList.toggle("gated", status !== "ready");
  if (status !== "ready") {
    document.body.classList.remove("home");
    if (status === "loading") return view.replaceChildren(h("p", { class: "empty gate-loading" }, "Opening Dorset HQ…"));
    if (status === "error") return view.replaceChildren(h("div", { class: "gate" }, h("p", { class: "form-error" }, `Couldn't load the house: ${gateMsg}`),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: () => boot() }, "Try again"),
        h("button", { onclick: async () => { await R.signOutAll(); boot(); } }, "Sign out"))));
    return view.replaceChildren(gate(status, { onDone: () => boot(), message: gateMsg }));
  }
  const fn = { home: renderHome, due: renderDue, areas: renderAreas, templates: renderTemplates, settings: renderSettings }[tab];
  document.body.classList.toggle("home", tab === "home");
  view.replaceChildren(fn());
  document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-current", b.dataset.tab === tab ? "page" : "false"));
  if (sheetContent) drawSheet();
}

document.querySelectorAll("nav button").forEach((b) => {
  b.prepend(icon(b.dataset.tab));
  b.lastChild.replaceWith(h("span", {}, b.lastChild.textContent));
  b.addEventListener("click", () => { if (sheetContent) closeSheet(); tab = b.dataset.tab; openAreaId = null; render(); });
});
$("#dlg").addEventListener("click", (e) => { if (e.target.id === "dlg") e.target.close(); });
// Coming back to the app: fetch what others changed (unless something is still being saved), and
// refresh "today" after midnight.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || status !== "ready") return;
  if (saved === edits && !pushing && Date.now() - loadedAt > 30000) reloadData().catch(() => render());
  else render();
});

boot();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
