// Floor plan view: SVG rendering, pan / pinch-zoom, drag and drop, semantic zoom.
// Geometry and view maths live in plan.js (unit-tested); this file only touches the DOM.
import { svg } from "./dom.js";
import {
  FURNITURE, GRID, snap, fitView, zoomAt, toWorld, isNear, centroid, bounds, polyArea,
  roomAt, planBounds, footprint, itemCentre, dueCounts,
} from "./plan.js";

const TAP_SLOP = 6; // px a pointer may move and still count as a tap

export function createPlanView({ getState, getToday, onOpen, onChange }) {
  const root = svg("svg", { class: "plan far", role: "application", "aria-label": "Floor plan" });
  const world = svg("g", { class: "world" });
  const gridG = svg("g", { class: "grid" });
  const roomsG = svg("g"), itemsG = svg("g"), labelsG = svg("g"), badgesG = svg("g"), handlesG = svg("g");
  world.append(gridG, roomsG, itemsG, labelsG, badgesG, handlesG);
  root.append(world);

  let view = null;          // { s, tx, ty }
  let editing = false;
  let frame = 0;
  const level = () => getState().plan.levels[0];
  const areaName = (id) => getState().areas.find((a) => a.id === id)?.name ?? "";

  // ---------- rendering ----------
  function badge(x, y, counts, cls) {
    if (!counts.total) return null;
    return svg("g", { class: `pbadge ${cls} ${counts.overdue ? "late" : ""}`, "data-x": x, "data-y": y },
      svg("circle", { r: 9 }),
      svg("text", { y: 0.5 }, counts.total));
  }

  function renderWorld() {
    const lv = level(), st = getState(), today = getToday();
    const roomEls = [], itemEls = [], labelEls = [], badgeEls = [], handleEls = [];

    for (const room of lv.rooms) {
      const [cx, cy] = centroid(room.pts);
      const b = bounds(room.pts);
      const own = dueCounts(st.tasks, [room.areaId], today);
      const all = dueCounts(st.tasks, [room.areaId, ...lv.items.filter((i) => i.roomId === room.id).map((i) => i.areaId)], today);
      roomEls.push(svg("g", {
        class: `room ${all.total ? "has-due" : ""}`, "data-kind": "room", "data-id": room.id,
        tabindex: 0, role: "button", "aria-label": `${areaName(room.areaId)}${all.total ? `, ${all.total} due` : ""}`,
      }, svg("polygon", { points: room.pts.map((p) => p.join(",")).join(" ") })));
      const fitW = b.maxX - b.minX, name = areaName(room.areaId);
      labelEls.push(svg("text", { class: "label", "data-x": cx, "data-y": cy, "data-w": fitW, "data-n": name.length }, name));
      labelEls.push(svg("text", { class: "label sub", "data-x": cx, "data-y": cy, "data-dy": 18, "data-w": fitW, "data-n": 8 }, `${polyArea(room.pts).toFixed(1)} m²`));
      badgeEls.push(badge(b.maxX, b.minY, all, "far-only"), badge(b.maxX, b.minY, own, "near-only"));
      if (editing) room.pts.forEach((p, i) => handleEls.push(svg("circle", {
        class: "handle", "data-kind": "vertex", "data-id": room.id, "data-idx": i, "data-x": p[0], "data-y": p[1], r: 7,
      })));
    }

    for (const it of lv.items) {
      const f = FURNITURE[it.type] ?? FURNITURE.table;
      const fp = footprint(it);
      const inner = svg("g", { transform: `translate(${fp.w / 2} ${fp.h / 2}) rotate(${it.rot}) translate(${-it.w / 2} ${-it.h / 2})` },
        svg("rect", { class: "shape", width: it.w, height: it.h, rx: 0.06 }),
        ...f.detail.map(([x, y, w, hh]) => (w === 0 || hh === 0)
          ? svg("line", { class: "detail", x1: x * it.w, y1: y * it.h, x2: (x + w) * it.w, y2: (y + hh) * it.h })
          : svg("rect", { class: "detail", x: x * it.w, y: y * it.h, width: w * it.w, height: hh * it.h, rx: 0.04 })));
      const g = svg("g", {
        class: "item", "data-kind": "item", "data-id": it.id, tabindex: 0, role: "button", "aria-label": areaName(it.areaId),
      }, inner);
      g.style.transform = `translate(${it.x}px, ${it.y}px)`;
      itemEls.push(g);
      badgeEls.push(badge(it.x + fp.w, it.y, dueCounts(st.tasks, [it.areaId], today), "near-only"));
    }

    roomsG.replaceChildren(...roomEls);
    itemsG.replaceChildren(...itemEls);
    labelsG.replaceChildren(...labelEls);
    badgesG.replaceChildren(...badgeEls.filter(Boolean));
    handlesG.replaceChildren(...handleEls);
    applyView();
  }

  function renderGrid() {
    if (!editing) return gridG.replaceChildren();
    const b = planBounds(level());
    const lines = [];
    for (let x = Math.floor(b.minX) - 2; x <= Math.ceil(b.maxX) + 2; x++) lines.push(svg("line", { x1: x, y1: b.minY - 2, x2: x, y2: b.maxY + 2 }));
    for (let y = Math.floor(b.minY) - 2; y <= Math.ceil(b.maxY) + 2; y++) lines.push(svg("line", { x1: b.minX - 2, y1: y, x2: b.maxX + 2, y2: y }));
    gridG.replaceChildren(...lines);
  }

  // Cheap per-frame update: transform, constant-size text and badges, near/far class.
  function applyView() {
    if (!view) return;
    const { s, tx, ty } = view;
    world.setAttribute("transform", `translate(${tx} ${ty}) scale(${s})`);
    const inv = 1 / s;
    for (const el of labelsG.children) {
      el.setAttribute("x", el.dataset.x);
      el.setAttribute("y", +el.dataset.y + (+el.dataset.dy || 0) * inv);
      // Constant on-screen size, shrunk to fit narrow rooms (about 0.58em per character).
      const px = Math.min(el.classList.contains("sub") ? 11 : 15, (el.dataset.w * s * 0.86) / (el.dataset.n * 0.58));
      el.setAttribute("font-size", Math.max(px, 1) * inv);
      el.style.visibility = px < 8 ? "hidden" : "";
    }
    for (const el of badgesG.children) el.setAttribute("transform", `translate(${el.dataset.x} ${el.dataset.y}) scale(${inv})`);
    for (const el of handlesG.children) { el.setAttribute("cx", el.dataset.x); el.setAttribute("cy", el.dataset.y); el.setAttribute("r", 7 * inv); }
    root.classList.toggle("far", !isNear(view));
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; applyView(); }); };

  function fit() {
    const r = root.getBoundingClientRect();
    if (!r.width) return;
    const top = 100, bottom = 68; // keep clear of the title and the toolbar
    view = fitView(planBounds(level()), r.width, r.height - top - bottom, Math.min(32, r.width * 0.06));
    view.ty += top;
    applyView();
  }

  function zoomBy(factor) {
    const r = root.getBoundingClientRect();
    view = zoomAt(view, factor, r.width / 2, r.height / 2);
    schedule();
  }

  // ---------- input ----------
  const pointers = new Map();
  let g = null; // current gesture

  const local = (e) => { const r = root.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  function startPinch() {
    const [a, b] = [...pointers.values()];
    g = { type: "pinch", v0: view, d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  }

  root.addEventListener("pointerdown", (e) => {
    if (!view) return;
    root.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 2) { finishDrag(false); startPinch(); return; }
    if (pointers.size > 2) return;
    const t = e.target.closest("[data-kind]");
    g = { type: "pending", p0: local(e), v0: view, kind: t?.dataset.kind, id: t?.dataset.id, idx: +t?.dataset.idx, el: t };
  });

  root.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId) || !g) return;
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (g.type === "pinch" && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const v = zoomAt(g.v0, Math.hypot(a[0] - b[0], a[1] - b[1]) / g.d0, g.m0[0], g.m0[1]);
      view = { s: v.s, tx: v.tx + m[0] - g.m0[0], ty: v.ty + m[1] - g.m0[1] };
      return schedule();
    }
    const dx = p[0] - g.p0[0], dy = p[1] - g.p0[1];
    if (g.type === "pending") {
      if (Math.hypot(dx, dy) < TAP_SLOP) return;
      if (editing && g.kind === "item") beginItemDrag();
      else if (editing && g.kind === "room") g = { ...g, type: "room", orig: structuredClone(level()) };
      else if (editing && g.kind === "vertex") g = { ...g, type: "vertex" };
      else g.type = "pan";
    }
    const wdx = dx / view.s, wdy = dy / view.s;
    if (g.type === "pan") { view = { ...g.v0, tx: g.v0.tx + dx, ty: g.v0.ty + dy }; schedule(); }
    else if (g.type === "item") {
      g.item.x = g.ox + wdx; g.item.y = g.oy + wdy;
      g.el.style.transform = `translate(${g.item.x}px, ${g.item.y}px)`;
    } else if (g.type === "room") moveRoom(snap(wdx), snap(wdy));
    else if (g.type === "vertex") {
      const room = level().rooms.find((r) => r.id === g.id);
      const [wx, wy] = toWorld(view, p[0], p[1]);
      room.pts[g.idx] = [snap(wx), snap(wy)];
      queueRender();
    }
  });

  function beginItemDrag() {
    const item = level().items.find((i) => i.id === g.id);
    g = { ...g, type: "item", item, ox: item.x, oy: item.y };
    g.el.classList.add("dragging");
    g.el.parentNode.append(g.el); // lift above other furniture
  }

  function moveRoom(dx, dy) {
    const orig = g.orig, lv = level();
    const room = lv.rooms.find((r) => r.id === g.id), o = orig.rooms.find((r) => r.id === g.id);
    room.pts = o.pts.map(([x, y]) => [snap(x + dx), snap(y + dy)]);
    for (const it of lv.items) {
      if (it.roomId !== g.id) continue;
      const oi = orig.items.find((i) => i.id === it.id);
      it.x = snap(oi.x + dx); it.y = snap(oi.y + dy);
    }
    queueRender();
  }

  let renderQueued = 0;
  const queueRender = () => { if (!renderQueued) renderQueued = requestAnimationFrame(() => { renderQueued = 0; renderWorld(); }); };

  function finishDrag(save = true) {
    if (!g) return;
    if (g.type === "item") {
      const it = g.item;
      it.x = snap(it.x); it.y = snap(it.y);
      it.roomId = roomAt(level(), itemCentre(it))?.id ?? null;
      g.el.classList.remove("dragging");
      g.el.classList.add("settle");          // springy snap into place (CSS transition)
      g.el.style.transform = `translate(${it.x}px, ${it.y}px)`;
      const el = g.el;
      setTimeout(() => { el.classList.remove("settle"); queueRender(); }, 450); // then move its badge
      if (save) onChange({ rerender: false });
    } else if ((g.type === "room" || g.type === "vertex") && save) onChange({ rerender: false });
    g = null;
  }

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (g?.type === "pinch") { g = null; return; }
    if (g?.type === "pending" && e.type === "pointerup") {
      const target = g.kind === "item" ? level().items.find((i) => i.id === g.id)
        : g.kind === "room" ? level().rooms.find((r) => r.id === g.id) : null;
      g = null;
      if (target) onOpen(target.areaId);
      return;
    }
    finishDrag(e.type === "pointerup");
  }
  root.addEventListener("pointerup", endPointer);
  root.addEventListener("pointercancel", endPointer);

  root.addEventListener("wheel", (e) => {
    if (!view) return;
    e.preventDefault();
    const [x, y] = local(e);
    view = zoomAt(view, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), x, y);
    schedule();
  }, { passive: false });

  root.addEventListener("keydown", (e) => {
    const t = e.target.closest?.("[data-kind]");
    if (t && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      const lv = level();
      const target = t.dataset.kind === "item" ? lv.items.find((i) => i.id === t.dataset.id) : lv.rooms.find((r) => r.id === t.dataset.id);
      if (target) onOpen(target.areaId);
    } else if (e.key === "+" || e.key === "=") zoomBy(1.25);
    else if (e.key === "-") zoomBy(0.8);
  });

  new ResizeObserver(() => { if (!view) fit(); else applyView(); }).observe(root);

  return {
    el: root,
    refresh() { renderGrid(); renderWorld(); if (!view) requestAnimationFrame(fit); },
    fit,
    zoomBy,
    get editing() { return editing; },
    setEditing(on) { editing = on; root.classList.toggle("editing", on); renderGrid(); renderWorld(); },
    // World point at the centre of the screen, snapped: where new things get placed.
    centre() {
      const r = root.getBoundingClientRect();
      const [x, y] = toWorld(view, r.width / 2, r.height / 2);
      return [snap(x, GRID), snap(y, GRID)];
    },
  };
}
