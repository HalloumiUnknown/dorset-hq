import {
  UNITS, uid, todayStr, bucket, dueDate, dueLabel, freqLabel, daysUntil,
  makeTask, applyTemplate, markDone,
} from "./logic.js";
import { load, save, exportJSON, parseImport } from "./store.js";

let state = load();
let tab = "due";
let openAreaId = null;

const $ = (sel) => document.querySelector(sel);
const view = $("#view");

// Safe element builder: text is always set via textContent, never innerHTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const commit = () => { save(state); render(); };
const areaName = (id) => state.areas.find((a) => a.id === id)?.name ?? "—";

// ---------- toast ----------
let toastTimer;
function toast(msg, undo) {
  const t = $("#toast");
  t.replaceChildren(h("span", {}, msg), undo ? h("button", { onclick: () => { undo(); t.hidden = true; } }, "Undo") : null);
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
function taskForm(task, defaultAreaId) {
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

function completeTask(task) {
  const prev = task.lastDone;
  const today = todayStr();
  Object.assign(task, markDone(task, today));
  state.log.push({ taskId: task.id, date: today });
  commit();
  toast(`Done: ${task.name}`, () => {
    task.lastDone = prev;
    state.log.pop();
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
        const a = { id: uid(), name: v.name.trim(), templateId: v.templateId || null };
        state.areas.push(a);
        if (v.templateId) state.tasks.push(...applyTemplate(state, v.templateId, a.id, todayStr()));
        openAreaId = a.id; tab = "areas";
      } else area.name = v.name.trim();
      commit();
    },
    onDelete: isNew ? null : () => {
      state.tasks = state.tasks.filter((t) => t.areaId !== area.id);
      state.areas = state.areas.filter((a) => a.id !== area.id);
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
function taskRow(t, today, { showArea = true } = {}) {
  const b = bucket(t, today);
  return h("li", { class: `task ${b}` },
    h("button", { class: "check", "aria-label": `Mark ${t.name} done`, onclick: () => completeTask(t) }, "✓"),
    h("button", { class: "body", onclick: () => taskForm(t) },
      h("span", { class: "name" }, t.name),
      h("span", { class: "meta" }, [showArea ? areaName(t.areaId) : null, freqLabel(t), dueLabel(t, today)].filter(Boolean).join(" · ")),
    ),
  );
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
    h("header", { class: "top" }, h("h1", {}, "Due"), h("button", { class: "primary", onclick: () => taskForm(null, state.areas[0]?.id) }, "+ Task")),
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
        h("button", { onclick: () => areaForm(area) }, "Edit"),
      ),
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: () => taskForm(null, area.id) }, "+ Task"),
        h("button", { onclick: () => applyTemplateForm(area) }, "+ From template"),
      ),
      tasks.length ? h("ul", { class: "list" }, tasks.map((t) => taskRow(t, today, { showArea: false }))) : h("p", { class: "empty" }, "No tasks yet."),
    );
  }
  return h("div", {},
    h("header", { class: "top" }, h("h1", {}, "Areas"), h("button", { class: "primary", onclick: () => areaForm(null) }, "+ Area")),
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
      state.templates.push(t); save(state); templateEditor(t);
    } }, "+ Template")),
    h("p", { class: "hint" }, "Templates are reusable task sets. Add one to any area to create its routine."),
    h("ul", { class: "list" }, state.templates.map((t) => h("li", { class: "area" }, h("button", { class: "body", onclick: () => templateEditor(t) },
      h("span", { class: "name" }, t.name),
      h("span", { class: "meta" }, t.tasks.map((x) => x.name).join(", ") || "No tasks"))))),
  );
}

function renderSettings() {
  const file = h("input", { type: "file", accept: "application/json,.json", hidden: true, onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = parseImport(await f.text());
      if (confirm("Replace everything in this app with the imported data?")) { state = data; openAreaId = null; commit(); toast("Import complete"); }
    } catch (err) { alert(err.message || "Import failed"); }
    e.target.value = "";
  } });
  return h("div", {},
    h("header", { class: "top" }, h("h1", {}, "Settings")),
    h("section", {}, h("h3", {}, "Backup"),
      h("p", { class: "hint" }, "Your data is stored on this device. Export a backup regularly, and use it to move data between devices until sync is added."),
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: () => {
          const a = h("a", { href: URL.createObjectURL(new Blob([exportJSON(state)], { type: "application/json" })), download: `dorset-hq-${todayStr()}.json` });
          document.body.append(a); a.click(); a.remove();
        } }, "Export backup"),
        h("button", { onclick: () => file.click() }, "Import backup"), file)),
    h("section", {}, h("h3", {}, "Reset"),
      h("button", { class: "danger", onclick: () => {
        if (confirm("Delete all data and restore the starter room setup?")) { localStorage.removeItem("dorsethq.v1"); state = load(); openAreaId = null; render(); }
      } }, "Reset to starter setup")),
    h("p", { class: "hint" }, `${state.areas.length} areas · ${state.tasks.length} tasks · ${state.log.length} completions logged`),
  );
}

function render() {
  const fn = { due: renderDue, areas: renderAreas, templates: renderTemplates, settings: renderSettings }[tab];
  view.replaceChildren(fn());
  document.querySelectorAll("nav button").forEach((b) => b.setAttribute("aria-current", b.dataset.tab === tab ? "page" : "false"));
}

document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => { tab = b.dataset.tab; openAreaId = null; render(); }));
$("#dlg").addEventListener("click", (e) => { if (e.target.id === "dlg") e.target.close(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); }); // refresh "today" after midnight

render();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
