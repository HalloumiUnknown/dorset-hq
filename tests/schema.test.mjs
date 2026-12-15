// Static checks on the database migrations (supabase/migrations/*.sql). These can't prove the policies are right (that is what
// supabase/tests/rls.test.sql is for, run against a throwaway project), but they catch the
// mistakes that are easy to make when editing: a table without RLS, a grant to anon, an unsafe
// SECURITY DEFINER function, or a new table the RLS tests don't cover.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const strip = (sql) => sql.replace(/--.*$/gm, ""); // drop comments
const migrations = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
const schema = strip(migrations.map((f) => read(`../supabase/migrations/${f}`)).join("\n"));
const rlsTests = read("../supabase/tests/rls.test.sql");

const tables = [...schema.matchAll(/create table public\.(\w+)/g)].map((m) => m[1]);

// Operations deliberately left without a policy (and without the privilege), with the reason.
const NO_POLICY = {
  "households:insert": "create_household() only",
  "household_members:insert": "create_household() / join_household() only",
  "invites:update": "join_household() marks invites used",
  "house_devices:insert": "register_house_device() only",
  "house_devices:update": "register_house_device() / revoke_house_device() only",
  "area_members:update": "rows are added or removed, never changed",
  "task_completions:update": "completions are immutable",
};

test("schema defines the expected tables", () => {
  assert.deepEqual(tables.sort(), [
    "area_members", "areas", "house_devices", "household_members", "households", "invites", "plan_shapes",
    "task_completions", "tasks", "templates",
  ]);
});

test("every table has RLS enabled", () => {
  for (const t of tables) {
    assert.match(schema, new RegExp(`alter table public\\.${t}\\s+enable row level security`), t);
  }
});

test("every operation on every table has a policy or a documented reason not to", () => {
  for (const t of tables) {
    for (const op of ["select", "insert", "update", "delete"]) {
      const has = new RegExp(`create policy \\w+ on public\\.${t} for ${op} to authenticated`).test(schema);
      const exempt = `${t}:${op}` in NO_POLICY;
      assert.ok(has !== exempt, `${t} ${op}: ${has ? "has a policy but is listed as exempt" : "no policy"}`);
    }
  }
});

test("exempt operations are not granted either", () => {
  for (const key of Object.keys(NO_POLICY)) {
    const [t, op] = key.split(":");
    const grants = [...schema.matchAll(new RegExp(`grant ([^;]+?) on public\\.${t} to`, "g"))].map((m) => m[1]);
    assert.ok(!grants.some((g) => new RegExp(`\\b${op}\\b`).test(g)), `${t}: ${op} is granted`);
  }
});

test("policies apply only to signed-in users", () => {
  for (const m of schema.matchAll(/create policy (\w+) on [\w.]+ for \w+ to (\w+)/g)) {
    assert.equal(m[2], "authenticated", m[1]);
  }
});

test("nothing is granted to anon or public", () => {
  assert.doesNotMatch(schema, /grant [^;]*\bto\b[^;]*\b(anon|public)\b/i);
  assert.match(schema, /revoke all on all tables in schema public from anon/);
  assert.match(schema, /alter default privileges in schema public revoke all on tables from anon/);
});

test("ownership and household columns are never writable by clients", () => {
  for (const m of schema.matchAll(/grant (insert|update) \(([^)]*)\) on public\.(\w+)/g)) {
    const cols = m[2].split(",").map((c) => c.trim());
    for (const banned of ["owner_id", "created_by", "done_by", "used_by", "used_at", "role", "status", "user_id", "code",
      "house_user_id", "session_id", "revoked_at"]) {
      if (banned === "user_id" && m[1] === "insert" && m[3] === "area_members") continue; // who to let in; checked by am_insert
      assert.ok(!cols.includes(banned), `${m[1]} on ${m[3]} includes ${banned}`);
    }
    // A room's privacy changes only through set_area_access().
    if (m[1] === "update") assert.ok(!cols.includes("access"), `update on ${m[3]} includes access`);
    if (m[1] === "update") assert.ok(!cols.includes("household_id") && !cols.includes("id"), `update on ${m[3]}`);
  }
  // No whole-table insert/update grants (they would include every column).
  assert.doesNotMatch(schema, /grant [^;(]*\b(insert|update)\b[^;(]* on public\./);
});

test("SECURITY DEFINER functions pin an empty search_path", () => {
  const defs = [...schema.matchAll(/create or replace function ([\w.]+)\([^)]*\)[^$]*?\$\$/g)];
  assert.ok(defs.length >= 6);
  for (const [header, name] of defs) {
    if (/security definer/.test(header)) assert.match(header, /set search_path = ''/, name);
  }
});

test("the RLS tests touch every table", () => {
  for (const t of tables) assert.ok(rlsTests.includes(`public.${t}`), `rls.test.sql never uses public.${t}`);
});

test("the RLS tests act as every kind of user", () => {
  for (const who of ["anon", "outsider", "pending", "member", "admin", "owner", "newbie", "house@D_OK", "house@D_REVOKED", "house@D_NEW"]) {
    assert.ok(rlsTests.includes(`tests.act_as('${who}')`), who);
  }
});

test("test data stays anonymous", () => {
  for (const m of rlsTests.matchAll(/'([^'@\s]+@[^'\s]+\.[a-z]+)'/g)) assert.match(m[1], /\.invalid$/, m[1]);
  assert.ok(rlsTests.includes("@test.invalid"));
});
