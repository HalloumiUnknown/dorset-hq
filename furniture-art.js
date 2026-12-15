// Top-down furniture illustrations, one consistent style: soft flat fills, thin outlines, rounded
// corners, a touch of shading. Each drawing is plain data ([tag, attrs] in metres, inside the
// footprint w × h, back edge at y = 0) so the app renders it with svg() and tests/tools can
// serialise it. Colours come from CSS classes (f-*), so light and dark mode restyle them.

const r = (x, y, w, h, rx, cls) => ["rect", { x, y, width: Math.max(w, 0.001), height: Math.max(h, 0.001), rx, class: cls }];
const c = (cx, cy, rr, cls) => ["circle", { cx, cy, r: rr, class: cls }];
const e = (cx, cy, rx, ry, cls, rot = 0) => ["ellipse", { cx, cy, rx, ry, class: cls, ...(rot ? { transform: `rotate(${rot} ${cx} ${cy})` } : {}) }];
const l = (x1, y1, x2, y2, cls = "ln") => ["line", { x1, y1, x2, y2, class: cls }];
const p = (d, cls) => ["path", { d, class: cls }];
const R = (v) => Math.round(v * 1000) / 1000;

function bed(w, h) {
  const hb = 0.09, m = 0.05;
  const twin = w >= 1.2;
  const pw = twin ? (w - 2 * m - 0.12) / 2 : w - 2 * m - 0.16;
  const fold = hb + 0.5;
  return [
    r(0, 0, w, h, 0.08, "f-wood ol"),
    r(0, 0, w, hb + 0.02, 0.05, "f-wood-d ol"),
    r(m, hb + 0.02, w - 2 * m, h - hb - 0.07, 0.07, "f-white ol"),
    ...(twin
      ? [r(m + 0.04, hb + 0.07, pw, 0.3, 0.09, "f-fabric ol"), r(w - m - 0.04 - pw, hb + 0.07, pw, 0.3, 0.09, "f-fabric ol")]
      : [r(m + 0.08, hb + 0.07, pw, 0.3, 0.09, "f-fabric ol")]),
    r(m, fold, w - 2 * m, h - fold - 0.05, 0.07, "f-duvet ol"),
    r(m, fold, w - 2 * m, 0.18, 0.06, "f-duvet-l ol"),
    r(m, h - 0.24, w - 2 * m, 0.19, 0.07, "f-shade"),
  ];
}

function desk(w, h) {
  return [
    r(0, 0, w, h, 0.05, "f-wood ol"),
    r(R(w * 0.3), 0.07, R(w * 0.4), 0.05, 0.025, "f-dark"),
    r(R(w * 0.47), 0.12, R(w * 0.06), 0.05, 0.01, "f-metal"),
    r(R(w * 0.32), R(h * 0.48), R(w * 0.36), R(h * 0.17), 0.02, "f-white ol"),
    l(R(w * 0.35), R(h * 0.565), R(w * 0.65), R(h * 0.565)),
    e(R(w * 0.77), R(h * 0.56), 0.03, 0.045, "f-white ol"),
    c(R(Math.min(0.14, w * 0.12)), R(h * 0.28), 0.075, "f-butter ol"),
    c(R(Math.min(0.14, w * 0.12)), R(h * 0.28), 0.028, "f-white"),
  ];
}

function wardrobe(w, h) {
  const g = 0.03, dw = (w - 3 * g) / 2;
  return [
    r(0, 0, w, h, 0.04, "f-wood ol"),
    r(g, g, dw, h - 2 * g, 0.03, "f-wood-l ol"),
    r(2 * g + dw, g, dw, h - 2 * g, 0.03, "f-wood-l ol"),
    r(R(g + dw - 0.06), R(h * 0.62), 0.03, R(h * 0.26), 0.015, "f-metal ol"),
    r(R(2 * g + dw + 0.03), R(h * 0.62), 0.03, R(h * 0.26), 0.015, "f-metal ol"),
    r(0, 0, w, 0.06, 0.03, "f-shade"),
  ];
}

function drawers(w, h) {
  const n = w >= 1 ? 3 : 2, fw = (w - 0.04 * (n + 1)) / n;
  const out = [r(0, 0, w, h, 0.04, "f-wood ol"), l(0.06, R(h * 0.3), R(w - 0.06), R(h * 0.3), "ln soft")];
  out.push(r(0, R(h - 0.12), w, 0.12, 0.04, "f-wood-d ol"));
  for (let i = 0; i < n; i++) {
    const x = 0.04 + i * (fw + 0.04);
    out.push(r(R(x), R(h - 0.105), R(fw), 0.09, 0.025, "f-wood-l ol"), r(R(x + fw / 2 - 0.06), R(h - 0.075), 0.12, 0.028, 0.014, "f-metal ol"));
  }
  return out;
}

function shelf(w, h) {
  const out = [r(0, 0, w, h, 0.03, "f-wood ol")];
  const widths = [0.05, 0.07, 0.045, 0.06, 0.08, 0.05, 0.065, 0.055];
  const tones = ["f-b1", "f-b2", "f-b3", "f-b4"];
  let x = 0.05, i = 0;
  while (x + widths[i % widths.length] < w - 0.05) {
    const bw = widths[i % widths.length];
    if (i % 5 !== 4) out.push(r(R(x), 0.04, bw, R(h - 0.08 - (i % 3) * 0.02), 0.012, `${tones[i % tones.length]} ol`));
    x += bw + 0.012; i++;
  }
  return out;
}

function sofa(w, h) {
  const arm = Math.min(0.2, w * 0.1), back = h * 0.28, n = w > 1.6 ? 3 : 2;
  const cw = (w - 2 * arm - 0.02 * (n + 1)) / n;
  const out = [r(0, 0, w, h, 0.12, "f-fabric-d ol"), r(0, 0, w, back, 0.1, "f-fabric-d ol")];
  for (let i = 0; i < n; i++) out.push(r(R(arm + 0.02 + i * (cw + 0.02)), R(back - 0.02), R(cw), R(h - back - 0.04), 0.08, "f-fabric ol"));
  out.push(r(0, 0, arm, h, 0.1, "f-fabric-d ol"), r(R(w - arm), 0, arm, h, 0.1, "f-fabric-d ol"));
  return out;
}

function table(w, h) {
  // Chairs tuck under the long sides; the footprint includes them.
  const inset = Math.min(0.22, h * 0.18), n = Math.max(1, Math.round((w - 0.3) / 0.6)), gap = (w - 0.3) / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const cx = 0.15 + gap * (i + 0.5);
    out.push(r(R(cx - 0.2), 0, 0.4, R(inset + 0.12), 0.08, "f-fabric ol"), r(R(cx - 0.2), R(h - inset - 0.12), 0.4, R(inset + 0.12), 0.08, "f-fabric ol"));
  }
  out.push(r(0, R(inset), w, R(h - 2 * inset), 0.1, "f-wood ol"), r(0.05, R(inset + 0.05), w - 0.1, R(h - 2 * inset - 0.1), 0.08, "f-wood-l"));
  out.push(c(R(w / 2), R(h / 2), 0.07, "f-leaf ol"));
  return out;
}

function fridge(w, h) {
  return [
    r(0, 0, w, h, 0.06, "f-white ol"),
    l(R(w * 0.52), 0.05, R(w * 0.52), R(h - 0.05), "ln soft"),
    r(R(w * 0.52 - 0.05), R(h - 0.07), 0.035, 0.04, 0.015, "f-metal ol"),
    r(R(w * 0.52 + 0.015), R(h - 0.07), 0.035, 0.04, 0.015, "f-metal ol"),
    r(0, 0, w, 0.08, 0.04, "f-shade"),
  ];
}

function bench(w, h) {
  const sinkW = Math.min(0.7, w * 0.3);
  return [
    r(0, 0, w, h, 0.04, "f-stone ol"),
    r(0.12, 0.1, R(sinkW), R(h - 0.2), 0.06, "f-metal ol"),
    c(R(0.12 + sinkW / 2), R(h / 2), 0.025, "f-dark"),
    c(R(0.12 + sinkW / 2), 0.06, 0.02, "f-metal ol"),
    ...[[0.32, 0.3], [0.68, 0.3], [0.32, 0.7], [0.68, 0.7]].map(([fx, fy]) =>
      c(R(w - 0.7 + fx * 0.58), R(fy * h), 0.085, "f-dark-soft ol")),
  ];
}

function bath(w, h) {
  return [
    r(0, 0, w, h, 0.12, "f-white ol"),
    r(0.09, 0.09, w - 0.18, h - 0.18, Math.min(0.25, (w - 0.18) / 2), "f-sky ol"),
    c(R(w / 2), R(h - 0.22), 0.03, "f-metal ol"),
    r(R(w / 2 - 0.05), 0.02, 0.1, 0.05, 0.02, "f-metal ol"),
  ];
}

function toilet(w, h) {
  const tank = Math.min(0.2, h * 0.28);
  return [
    r(0.02, 0, w - 0.04, tank, 0.05, "f-white ol"),
    e(R(w / 2), R(tank + (h - tank) / 2), R(w / 2 - 0.02), R((h - tank) / 2 - 0.01), "f-white ol"),
    e(R(w / 2), R(tank + (h - tank) / 2 + 0.02), R(w / 2 - 0.08), R((h - tank) / 2 - 0.08), "f-sky ol"),
    c(R(w / 2), R(tank / 2), 0.025, "f-metal ol"),
  ];
}

function plant(w, h) {
  const cx = w / 2, cy = h / 2, rr = Math.min(w, h) / 2;
  const leaves = [0, 60, 120, 180, 240, 300].map((a) => {
    const rad = (a * Math.PI) / 180, d = rr * 0.5;
    return e(R(cx + Math.cos(rad) * d), R(cy + Math.sin(rad) * d), R(rr * 0.42), R(rr * 0.2), a % 120 ? "f-leaf ol" : "f-leaf-d ol", a);
  });
  return [c(R(cx), R(cy), R(rr * 0.62), "f-clay ol"), ...leaves, c(R(cx), R(cy), R(rr * 0.14), "f-leaf-d")];
}

// Wheelie bin seen from above: coloured lid with a hinge bar at the back and a handle.
const wheelieBin = (lid) => (w, h) => [
  r(0, 0, w, h, 0.06, "f-dark-soft ol"),
  r(0.03, 0.07, w - 0.06, h - 0.1, 0.05, `${lid} ol`),
  r(0.03, 0.02, w - 0.06, 0.06, 0.03, "f-dark ol"),
  r(R(w / 2 - 0.1), R(h - 0.12), 0.2, 0.05, 0.02, "f-shade"),
];

function poolPump(w, h) {
  return [
    r(0, 0, w, h, 0.05, "f-stone ol"),
    c(R(w * 0.32), R(h / 2), R(Math.min(w, h) * 0.32), "f-sky ol"),
    r(R(w * 0.58), R(h * 0.25), R(w * 0.34), R(h * 0.5), 0.04, "f-metal ol"),
    l(R(w * 0.32), 0, R(w * 0.32), R(h * 0.18)),
  ];
}

// Gate: the leaf along the back edge and a dashed swing arc.
function gate(w, h) {
  return [
    ["path", { d: `M0 0 A ${R(w)} ${R(w)} 0 0 1 ${R(w)} ${R(w)}`, class: "ln soft", "stroke-dasharray": "3 3" }],
    r(0, 0, w, Math.min(h, 0.08), 0.02, "f-wood-d ol"),
  ];
}

export const ART = { bed, desk, wardrobe, drawers, shelf, sofa, table, fridge, bench, bath, toilet, plant,
  binWaste: wheelieBin("f-bin-red"), binRecycle: wheelieBin("f-bin-yellow"), binGarden: wheelieBin("f-bin-green"), poolPump, gate };

// Serialise for previews and tools (the app itself builds DOM nodes with svg()).
const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
export const toSvgString = (nodes) =>
  nodes.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${esc(typeof v === "number" ? R(v) : v)}"`).join(" ")}/>`).join("");
