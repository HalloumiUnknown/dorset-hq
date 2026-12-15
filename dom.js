// Safe DOM builders: text is always set via textContent, never innerHTML.
const SVG_NS = "http://www.w3.org/2000/svg";

function build(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.setAttribute("class", v);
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

export const h = (tag, attrs = {}, ...kids) => build(document.createElement(tag), attrs, kids);
export const svg = (tag, attrs = {}, ...kids) => build(document.createElementNS(SVG_NS, tag), attrs, kids);

// Minimal line icons (24px grid, stroked).
const ICONS = {
  home: "M3 11l9-7 9 7M5 9.5V20h14V9.5",
  due: "M4 12.5l5 5L20 6.5",
  areas: "M4 6h16M4 12h16M4 18h10",
  templates: "M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5",
  settings: "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4",
  plus: "M12 5v14M5 12h14",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  close: "M6 6l12 12M18 6L6 18",
  rotate: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
  back: "M15 5l-7 7 7 7",
  edit: "M4.5 19.5l1-4L15.5 5.5l3 3-10 10zM13.5 7.5l3 3",
  sofa: "M4 11V9a2 2 0 012-2h12a2 2 0 012 2v2M3 12a1.5 1.5 0 013 0v2h12v-2a1.5 1.5 0 013 0v5H3z",
  room: "M7 4h10a3 3 0 013 3v10a3 3 0 01-3 3H7a3 3 0 01-3-3V7a3 3 0 013-3zM4 12h7v8",
};
export const icon = (name) =>
  svg("svg", { class: "ic", viewBox: "0 0 24 24", "aria-hidden": "true" }, svg("path", { d: ICONS[name] }));
