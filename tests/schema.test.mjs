// Static checks on the database schema: the latest migration, which builds the whole schema from scratch. These can't prove the policies are right (that is what
// supabase/tests/rls.test.sql is for, run against a throwaway project), but they catch the
// mistakes that are easy to make when editing: a table without RLS, a grant to anon, an unsafe
// SECURITY DEFINER function, or a new table the RLS tests don't cover.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const strip = (sql) => sql.replace(/--.*$/gm, ""); // drop comments
const migrations = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
// The schema is the last migration that rebuilds everything, plus the ones after it.
const rebuild = migrations.findLastIndex((f) => /drop table if exists public\.task_completions/.test(read(`../supabase/migrations/${f}`)));
const schema = strip(migrations.slice(rebuild).map((f) => read(`../supabase/migrations/${f}`)).join("\n"));
const rlsTests = read("../supabase/tests/rls.test.sql");

const tables = [...schema.matchAll(/create table public\.(\w+)/g)].map((m) => m[1]);

// Operations deliberately left without a policy (and without the privilege), with the reason.
const NO_POLICY = {
  "households:insert": "create_household() only",
  "household_members:insert": "create_household() / join_household() only",
  "invites:update": "join_household() marks invites used",
};

test("the latest migration rebuilds everything (drops the first version)", () => {
  assert.match(schema, /drop table if exists public\.task_completions[^;]*cascade;/);
});

test("schema defines the expected tables", () => {
  assert.deepEqual(tables.sort(), [
    "event_votes", "events", "house_claims", "house_tasks", "household_members", "households", "invites",
    "shopping_items", "shopping_lists", "tasks",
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
    for (const banned of ["owner_id", "created_by", "added_by", "used_by", "used_at", "role", "status", "user_id", "code"]) {
      assert.ok(!cols.includes(banned), `${m[1]} on ${m[3]} includes ${banned}`);
    }
    if (m[1] === "update") {
      assert.ok(!cols.includes("id") && !cols.includes("kind") && !cols.includes("list_id") && !cols.includes("week"), `update on ${m[3]}`);
      // Only Mine/House items move into a house (sharing), checked by RLS and guard_sharing().
      if (!["tasks", "shopping_lists"].includes(m[3])) assert.ok(!cols.includes("household_id"), `update on ${m[3]} includes household_id`);
    }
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

test("a job can't be claimed three weeks running, nor more than a fair share", () => {
  assert.match(schema, /create trigger house_claims_limit_streak before insert on public\.house_claims/);
  assert.match(schema, /create trigger house_claims_fair_share before insert on public\.house_claims/);
});

test("sharing can only be changed by the owner", () => {
  assert.match(schema, /create trigger tasks_guard_sharing before update on public\.tasks/);
  assert.match(schema, /create trigger lists_guard_sharing before update on public\.shopping_lists/);
});

test("the RLS tests act as every kind of user", () => {
  for (const who of ["anon", "outsider", "pending", "member", "mate", "owner", "gone", "newbie", "solo"]) {
    assert.ok(rlsTests.includes(`tests.act_as('${who}')`), who);
  }
});

test("test data stays anonymous", () => {
  for (const m of rlsTests.matchAll(/'([^'@\s]+@[^'\s]+\.[a-z]+)'/g)) assert.match(m[1], /\.invalid$/, m[1]);
  assert.ok(rlsTests.includes("@test.invalid"));
});
