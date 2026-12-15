// Floor plan view: SVG rendering, pan / pinch-zoom, drag and drop.
// Two modes: the house overview (rooms only, kept simple) and a single room (its walls and furniture,
// all editable). Geometry and view maths live in plan.js (unit-tested); this file only touches the DOM.
import { svg } from "./dom.js";
import {
  GRID, snap, rectPts, fitView, zoomAt, toWorld, bounds, drawOrder, houseRooms, floorTone, smoothPathD, labelFit,
  planBounds, footprint, dueCounts, insertVertex, removeVertexIfMerged,
} from "./plan.js";
import { ART } from "./furniture-art.js";

const TAP_SLOP = 6; // px a pointer may move and still count as a tap

export function createPlanView({ getState, getToday, onOpen, onEnterRoom, onChange }) {
  const root = svg("svg", { class: "plan", role: "application", "aria-label": "Floor plan" });
  const world = svg("g", { class: "world" });
  const gridG = svg("g", { class: "grid" });
  const roomsG = svg("g"), wallsG = svg("g", { class: "walls" }), itemsG = svg("g"), labelsG = svg("g"), badgesG = svg("g"), handlesG = svg("g");
  world.append(roomsG, gridG, wallsG, itemsG, labelsG, badgesG, handlesG);
  root.append(world);

  let view = null;          // { s, tx, ty }
  let houseView = null;     // remembered overview position while a room is open
  let editing = false;
  let focusId = null;       // room id when a single room is open
  let frame = 0;
  let pendingFit = false;   // fit asked for while hidden; done once the plan has a size
  const level = () => getState().plan.levels[0];
  const areaName = (id) => getState().areas.find((a) => a.id === id)?.name ?? "";
  const focusRoom = () => level().rooms.find((r) => r.id === focusId) ?? null;
  const roomItems = (room) => level().items.filter((i) => i.roomId === room.id);

  // ---------- rendering ----------
  function badge(x, y, counts) {
    if (!counts.total) return null;
    return svg("g", { class: `pbadge ${counts.overdue ? "late" : ""}`, "data-x": x, "data-y": y },
      svg("circle", { r: 9 }), svg("text", { y: 0.5 }, counts.total));
  }
  // Room names: placed once per shape and name (labelFit is the slow part), sized each frame.
  const fitCache = new Map();
  const cachedFit = (pts, text, holes) => {
    const key = `${text}|${pts.join(";")}|${holes.map((hp) => hp.join(";")).join("|")}`;
    if (!fitCache.has(key)) { if (fitCache.size > 300) fitCache.clear(); fitCache.set(key, labelFit(pts, text, holes)); }
    return fitCache.get(key);
  };
  // Prefer clear floor; if the furniture leaves too little room, sit over it (the halo keeps it readable).
  function roomLabel(room, text, holes, furniture) {
    let f = cachedFit(room.pts, text, [...holes, ...furniture]);
    if (furniture.length) { const open = cachedFit(room.pts, text, holes); if (!f?.size || (open?.size ?? 0) > f.size * 1.6) f = open; }
    if (!f?.size) return null;
    return svg("text", { class: "label", "data-x": f.x, "data-y": f.y, "data-size": f.size, "data-lines": f.lines.length },
      ...f.lines.map((t, i) => svg("tspan", { dy: i === 0 ? `${-(f.lines.length - 1) * 0.6}em` : "1.2em" }, t)));
  }
  // Furniture labels wrap onto two lines when that lets them be bigger (long names in small rooms).
  function label(x, y, w, hgt, text, cls = "label") {
    const words = text.split(" ");
    let lines = [text];
    if (words.length > 1) {
      let best = null;
      for (let i = 1; i < words.length; i++) {
        const l = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
        if (!best || Math.max(...l.map((t) => t.length)) < Math.max(...best.map((t) => t.length))) best = l;
      }
      if (Math.max(...best.map((t) => t.length)) < text.length * 0.8) lines = best;
    }
    const n = Math.max(3, ...lines.map((t) => t.length));
    const el = svg("text", { class: cls, "data-x": x, "data-y": y, "data-w": w, "data-h": hgt, "data-n": n, "data-lines": lines.length },
      ...lines.map((t, i) => svg("tspan", { dy: i === 0 ? `${-(lines.length - 1) * 0.6}em` : "1.2em" }, t)));
    return el;
  }

  function itemShape(it, interactive) {
    const fp = footprint(it), art = Object.hasOwn(ART, it.type) ? ART[it.type] : ART.table;
    const inner = svg("g", { transform: `translate(${fp.w / 2} ${fp.h / 2}) rotate(${it.rot}) translate(${-it.w / 2} ${-it.h / 2})` },
      svg("rect", { class: "hit", width: it.w, height: it.h }),
      ...art(it.w, it.h).map(([tag, attrs]) => svg(tag, attrs)));
    const g = interactive
      ? svg("g", { class: "item", "data-kind": "item", "data-id": it.id, tabindex: 0, role: "button", "aria-label": areaName(it.areaId) }, inner)
      : svg("g", { class: "item mini", "aria-hidden": "true" }, inner);
    g.style.transform = `translate(${it.x}px, ${it.y}px)`;
    return g;
  }

  function renderWorld() {
    const lv = level(), st = getState(), today = getToday(), focus = focusRoom();
    if (focusId && !focus) focusId = null;
    const rooms = focus ? [focus] : drawOrder(lv.rooms);
    const roomEls = [], wallEls = [], itemEls = [], labelEls = [], badgeEls = [], handleEls = [];

    for (const room of rooms) {
      const b = bounds(room.pts), name = areaName(room.areaId);
      const all = dueCounts(st.tasks, [room.areaId, ...roomItems(room).map((i) => i.areaId)], today);
      const shape = () => room.surface === "pool"
        ? svg("path", { d: smoothPathD(room.pts) })
        : svg("polygon", { points: room.pts.map((p) => p.join(",")).join(" ") });
      roomEls.push(svg("g", {
        class: `room t-${floorTone(room, name)} ${room.outdoor ? "outdoor" : ""} ${all.total ? "has-due" : ""}`, "data-kind": "room", "data-id": room.id,
        tabindex: 0, role: "button", "aria-label": `${name}${all.total ? `, ${all.total} due` : ""}`,
      }, shape()));
      if (!room.outdoor) wallEls.push(shape());
      if (!focus) {
        // Shapes drawn above this one (the house on a lawn) that overlap it: the label keeps out of them.
        // Furniture in the room counts too, so the name sits on clear floor.
        const above = rooms.slice(rooms.indexOf(room) + 1).filter((o) => { const ob = bounds(o.pts); return ob.minX < b.maxX && ob.maxX > b.minX && ob.minY < b.maxY && ob.maxY > b.minY; });
        const furniture = roomItems(room).map((it) => { const f = footprint(it); return rectPts(it.x, it.y, f.w, f.h); });
        labelEls.push(roomLabel(room, name, above.map((o) => o.pts), furniture));
        // The overview shows furniture too (not tappable: a tap opens the room), so edits made inside
        // a room show on the house plan.
        for (const it of roomItems(room)) itemEls.push(itemShape(it, false));
        badgeEls.push(badge(b.maxX, b.minY, all));
      }
      if (editing) {
        room.pts.forEach((p, i) => {
          handleEls.push(svg("circle", { class: "handle", "data-kind": "vertex", "data-id": room.id, "data-idx": i, "data-x": p[0], "data-y": p[1], "data-r": 7 }));
          if (focus) { // midpoints: drag one to add a corner
            const q = room.pts[(i + 1) % room.pts.length];
            handleEls.push(svg("circle", { class: "handle mid", "data-kind": "mid", "data-id": room.id, "data-idx": i, "data-x": (p[0] + q[0]) / 2, "data-y": (p[1] + q[1]) / 2, "data-r": 5 }));
          }
        });
      }
    }

    if (focus) {
      for (const it of roomItems(focus)) {
        const fp = footprint(it);
        itemEls.push(itemShape(it, true));
        labelEls.push(label(it.x + fp.w / 2, it.y + fp.h / 2, fp.w, fp.h, areaName(it.areaId), "label item-label"));
        badgeEls.push(badge(it.x + fp.w, it.y, dueCounts(st.tasks, [it.areaId], today)));
      }
    }

    roomsG.replaceChildren(...roomEls);
    wallsG.replaceChildren(...wallEls);
    itemsG.replaceChildren(...itemEls);
    labelsG.replaceChildren(...labelEls.filter(Boolean));
    badgesG.replaceChildren(...badgeEls.filter(Boolean));
    handlesG.replaceChildren(...handleEls);
    root.classList.toggle("focus", !!focus);
    applyView();
  }

  function renderGrid() {
    if (!editing) return gridG.replaceChildren();
    const b = contentBounds();
    const lines = [];
    for (let x = Math.floor(b.minX) - 3; x <= Math.ceil(b.maxX) + 3; x++) lines.push(svg("line", { x1: x, y1: b.minY - 3, x2: x, y2: b.maxY + 3 }));
    for (let y = Math.floor(b.minY) - 3; y <= Math.ceil(b.maxY) + 3; y++) lines.push(svg("line", { x1: b.minX - 3, y1: y, x2: b.maxX + 3, y2: y }));
    gridG.replaceChildren(...lines);
  }

  // whole: the whole property; otherwise the house itself (indoor rooms), which is where the plan opens.
  function contentBounds(whole = false) {
    const room = focusRoom();
    if (!room) {
      const house = houseRooms(level().rooms);
      return planBounds({ rooms: whole || !house.length ? level().rooms : house, items: [] });
    }
    return planBounds({ rooms: [room], items: roomItems(room) });
  }

  // Cheap per-frame update: transform, constant-size text, badges and handles.
  function applyView() {
    if (!view) return;
    const { s, tx, ty } = view;
    world.setAttribute("transform", `translate(${tx} ${ty}) scale(${s})`);
    const inv = 1 / s;
    for (const el of labelsG.children) {
      for (const t of [el, ...el.children]) t.setAttribute("x", el.dataset.x);
      el.setAttribute("y", el.dataset.y);
      el.setAttribute("stroke-width", 3 * inv); // halo keeps names readable over furniture
      if (el.dataset.size) { // room name: as large as fits, up to 15px; hidden below 7px
        const px = Math.min(15, el.dataset.size * s);
        el.setAttribute("font-size", px * inv);
        el.style.visibility = px < 7 ? "hidden" : "";
        continue;
      }
      // Constant on-screen size, shrunk to fit (about 0.58em per character); hidden when too small.
      const max = el.classList.contains("item-label") ? 12 : 15;
      const px = Math.min(max, (el.dataset.w * s * 0.86) / (el.dataset.n * 0.58), (el.dataset.h * s * 0.8) / (el.dataset.lines * 1.2));
      el.setAttribute("font-size", Math.max(px, 1) * inv);
      el.style.visibility = px < 8 ? "hidden" : "";
    }
    for (const el of badgesG.children) el.setAttribute("transform", `translate(${el.dataset.x} ${el.dataset.y}) scale(${inv})`);
    for (const el of handlesG.children) { el.setAttribute("cx", el.dataset.x); el.setAttribute("cy", el.dataset.y); el.setAttribute("r", el.dataset.r * inv); }
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; applyView(); }); };
  let renderQueued = 0;
  const queueRender = () => { if (!renderQueued) renderQueued = requestAnimationFrame(() => { renderQueued = 0; renderWorld(); }); };

  function fit(whole = false) {
    const r = root.getBoundingClientRect();
    if (!r.width) { pendingFit = true; return; }
    pendingFit = false;
    const top = 8, bottom = 60; // keep clear of the floating buttons along the bottom
    view = fitView(contentBounds(whole), r.width, r.height - top - bottom, Math.min(focusId ? 32 : 12, r.width * 0.05));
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

  root.addEventListener("pointerdown", (e) => {
    if (!view) return;
    root.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 2) {
      finishDrag(false);
      const [a, b] = [...pointers.values()];
      g = { type: "pinch", v0: view, d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
      return;
    }
    if (pointers.size > 2) return;
    const t = e.target.closest("[data-kind]");
    g = { type: "pending", p0: local(e), v0: view, kind: t?.dataset.kind, id: t?.dataset.id, idx: +t?.dataset.idx, el: t };
  });

  root.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId) || !g) return;
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (g.type === "pinch") {
      if (pointers.size !== 2) return;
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
      else if (editing && g.kind === "room" && !focusId) g = { ...g, type: "room", orig: structuredClone(level()) };
      else if (editing && g.kind === "vertex") g = { ...g, type: "vertex" };
      else if (editing && g.kind === "mid") {
        const room = level().rooms.find((r) => r.id === g.id);
        room.pts = insertVertex(room.pts, g.idx);
        g = { ...g, type: "vertex", idx: g.idx + 1 };
      } else g.type = "pan";
    }
    if (g.type === "pan") { view = { ...g.v0, tx: g.v0.tx + dx, ty: g.v0.ty + dy }; schedule(); }
    else if (g.type === "item") {
      g.item.x = g.ox + dx / view.s; g.item.y = g.oy + dy / view.s;
      g.el.style.transform = `translate(${g.item.x}px, ${g.item.y}px)`;
    } else if (g.type === "room") moveRoom(snap(dx / view.s), snap(dy / view.s));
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
    for (const l of labelsG.children) l.style.opacity = "0";
  }

  function moveRoom(dx, dy) {
    const lv = level();
    const room = lv.rooms.find((r) => r.id === g.id), o = g.orig.rooms.find((r) => r.id === g.id);
    room.pts = o.pts.map(([x, y]) => [snap(x + dx), snap(y + dy)]);
    for (const it of lv.items) {
      if (it.roomId !== g.id) continue;
      const oi = g.orig.items.find((i) => i.id === it.id);
      it.x = snap(oi.x + dx); it.y = snap(oi.y + dy);
    }
    queueRender();
  }

  function finishDrag(save = true) {
    if (!g) return;
    if (g.type === "item") {
      const it = g.item, el = g.el;
      it.x = snap(it.x); it.y = snap(it.y);   // stays in its room even outside the walls (built-ins)
      el.classList.remove("dragging");
      el.classList.add("settle");             // springy snap into place (CSS transition)
      el.style.transform = `translate(${it.x}px, ${it.y}px)`;
      setTimeout(() => { el.classList.remove("settle"); queueRender(); }, 450);
      if (save) onChange();
    } else if (g.type === "vertex") {
      const room = level().rooms.find((r) => r.id === g.id);
      room.pts = removeVertexIfMerged(room.pts, g.idx);
      queueRender();
      if (save) onChange();
    } else if (g.type === "room" && save) onChange();
    g = null;
  }

  function tap(kind, id) {
    const lv = level();
    if (kind === "item") { const it = lv.items.find((i) => i.id === id); if (it) onOpen(it.areaId); }
    else if (kind === "room") {
      const room = lv.rooms.find((r) => r.id === id);
      if (!room) return;
      if (focusId || editing) onOpen(room.areaId);
      else onEnterRoom(room.id);
    }
  }

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (g?.type === "pinch") { g = null; return; }
    if (g?.type === "pending" && e.type === "pointerup") { const { kind, id } = g; g = null; tap(kind, id); return; }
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
    if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); tap(t.dataset.kind, t.dataset.id); }
    else if (e.key === "+" || e.key === "=") zoomBy(1.25);
    else if (e.key === "-") zoomBy(0.8);
  });

  new ResizeObserver(() => { if (!view || pendingFit) fit(); else applyView(); }).observe(root);

  return {
    el: root,
    refresh() { renderGrid(); renderWorld(); if (!view) requestAnimationFrame(fit); },
    fit,
    fitWhole: () => fit(true),
    zoomBy,
    get editing() { return editing; },
    get focus() { return focusRoom(); },
    setEditing(on) { editing = on; root.classList.toggle("editing", on); renderGrid(); renderWorld(); },
    // Open one room (or null for the whole house); the house view position is remembered.
    setFocus(roomId) {
      if (roomId && !focusId) houseView = view;
      focusId = roomId;
      renderGrid(); renderWorld();
      if (roomId || !houseView) fit(); else { view = houseView; applyView(); }
    },
    // World point at the centre of the screen, snapped: where new things get placed.
    centre() {
      const r = root.getBoundingClientRect();
      const [x, y] = toWorld(view, r.width / 2, r.height / 2);
      return [snap(x, GRID), snap(y, GRID)];
    },
  };
}
