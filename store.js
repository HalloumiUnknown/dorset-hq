// Local-first storage. All persistence goes through this module so a Supabase
// backend can replace it later without touching the UI.
import { seedState } from "./logic.js";
import { ensurePlan, validPlan } from "./plan.js";

const KEY = "dorsethq.v1";
const OLD_KEY = "homebase.v1"; // pre-rename key, migrated on first load

export function load() {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && Array.isArray(s.areas) && Array.isArray(s.tasks) && Array.isArray(s.templates)) {
        s.log ||= [];
        if (ensurePlan(s)) save(s);
        return s;
      }
    }
  } catch (e) {
    console.warn("load failed", e);
  }
  const s = seedState();
  ensurePlan(s);
  save(s);
  return s;
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.warn("save failed", e);
  }
}

export function exportJSON(state) {
  return JSON.stringify({ app: "dorset-hq", exportedAt: new Date().toISOString(), data: state }, null, 2);
}

// Validates shape before accepting an import so a bad file can't corrupt state.
export function parseImport(text) {
  const obj = JSON.parse(text);
  const d = obj?.data ?? obj;
  const ok =
    d && Array.isArray(d.areas) && Array.isArray(d.tasks) && Array.isArray(d.templates) &&
    d.areas.every((a) => typeof a.id === "string" && typeof a.name === "string") &&
    d.tasks.every((t) => typeof t.id === "string" && typeof t.name === "string" && Number.isFinite(t.every) && typeof t.unit === "string");
  if (!ok) throw new Error("This file doesn't look like a Dorset HQ export.");
  d.log ||= [];
  d.version = 1;
  if (!validPlan(d.plan)) delete d.plan;
  ensurePlan(d);
  return d;
}
