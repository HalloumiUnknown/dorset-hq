-- RLS tests for supabase/schema.sql, acting as different users:
--   anon (logged out), outsider (member of another household only), member, admin, owner,
--   and a new user who redeems an invite. Covers personal vs shared rows.
--
-- HOW TO RUN: on a THROWAWAY Supabase project that already has schema.sql applied.
--   * SQL editor: paste this whole file and run it.
--   * psql:       psql "<throwaway db url>" -f supabase/tests/rls.test.sql
-- It runs in one transaction and ALWAYS ends by raising an error, so nothing it creates is kept:
--   ERROR: RLS TESTS PASSED: N of N        -> all good
--   ERROR: RLS TESTS FAILED: K of N ...    -> lists each failing test and why
-- Test users use the reserved .invalid email domain and fixed ids; they are rolled back.

begin;

-- ---------- test harness ----------
create schema tests;
create table tests.results (n serial primary key, name text not null, ok boolean not null, detail text);
grant usage on schema tests to anon, authenticated;
grant select, insert on tests.results to anon, authenticated;
grant usage on sequence tests.results_n_seq to anon, authenticated;

-- Fixed ids so the tests read clearly.
create function tests.id(k text) returns uuid language sql immutable as $$
  select (case k
    when 'owner'    then 'aaaaaaaa-0000-4000-8000-000000000001'
    when 'admin'    then 'aaaaaaaa-0000-4000-8000-000000000002'
    when 'member'   then 'aaaaaaaa-0000-4000-8000-000000000003'
    when 'outsider' then 'aaaaaaaa-0000-4000-8000-000000000004'
    when 'newbie'   then 'aaaaaaaa-0000-4000-8000-000000000005'
    when 'H1'       then 'bbbbbbbb-0000-4000-8000-000000000001'   -- our household
    when 'H2'       then 'bbbbbbbb-0000-4000-8000-000000000002'   -- outsider's household
    when 'T_SHARED' then 'eeeeeeee-0000-4000-8000-000000000001'   -- H1, shared, owner
    when 'T_MINE_M' then 'eeeeeeee-0000-4000-8000-000000000002'   -- H1, personal, member
    when 'T_H2'     then 'eeeeeeee-0000-4000-8000-000000000003'
    when 'A_SHARED' then 'cccccccc-0000-4000-8000-000000000001'   -- H1, shared, owner
    when 'A_MINE_O' then 'cccccccc-0000-4000-8000-000000000002'   -- H1, personal, owner
    when 'A_MINE_M' then 'cccccccc-0000-4000-8000-000000000003'   -- H1, personal, member
    when 'A_H2'     then 'cccccccc-0000-4000-8000-000000000004'
    when 'K_SHARED' then 'dddddddd-0000-4000-8000-000000000001'   -- H1, shared task in A_SHARED, owner
    when 'K_MINE_M' then 'dddddddd-0000-4000-8000-000000000002'   -- H1, personal task in A_MINE_M
    when 'K_MINE_O' then 'dddddddd-0000-4000-8000-000000000003'   -- H1, personal task in A_MINE_O
    when 'K_H2'     then 'dddddddd-0000-4000-8000-000000000004'
    when 'C_OWNER'  then 'ffffffff-0000-4000-8000-000000000001'   -- owner completed K_SHARED
    when 'C_MEMBER' then 'ffffffff-0000-4000-8000-000000000002'   -- member completed K_SHARED
    when 'C_H2'     then 'ffffffff-0000-4000-8000-000000000003'
  end)::uuid;
$$;

-- Switch to a test user for the following statements (as PostgREST would for a request).
create function tests.act_as(who text) returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  if who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('role', 'anon', true);
  else
    if tests.id(who) is null then raise exception 'unknown test user %', who; end if;
    perform set_config('request.jwt.claims',
      json_build_object('sub', tests.id(who), 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
end $$;

-- Run a statement; report rows affected or the error. With undo, roll it back afterwards so
-- each probe leaves the data unchanged.
create function tests.try(q text, undo boolean, out n int, out err text) language plpgsql as $$
begin
  begin
    execute q;
    get diagnostics n = row_count;
    if undo then raise exception 'undo' using errcode = 'TSUND'; end if;
  exception
    when sqlstate 'TSUND' then null;
    when others then err := sqlstate || ': ' || sqlerrm;
  end;
end $$;

create function tests.record(name text, ok boolean, detail text) returns void language sql as $$
  insert into tests.results (name, ok, detail) values ($1, coalesce($2, false), $3);
$$;

-- A query returns exactly `expected` rows.
create function tests.sees(name text, q text, expected int) returns void language plpgsql as $$
declare n int; err text;
begin
  select t.n, t.err into n, err from tests.try(format('select 1 from (%s) s', q), true) t;
  perform tests.record(name, err is null and n = expected,
                       coalesce(err, format('expected %s rows, got %s', expected, n)));
end $$;

-- A write succeeds and changes exactly `expected` rows (0 = silently filtered out by RLS).
create function tests.changes(name text, q text, expected int) returns void language plpgsql as $$
declare n int; err text;
begin
  select t.n, t.err into n, err from tests.try(q, true) t;
  perform tests.record(name, err is null and n = expected,
                       coalesce(err, format('expected %s rows changed, got %s', expected, n)));
end $$;

-- A statement is refused with an error.
create function tests.refused(name text, q text) returns void language plpgsql as $$
declare n int; err text;
begin
  select t.n, t.err into n, err from tests.try(q, true) t;
  perform tests.record(name, err is not null, coalesce(err, format('expected an error, but it changed %s rows', n)));
end $$;

-- Like changes(), but keeps the effect (used for multi-step flows).
create function tests.apply(name text, q text) returns void language plpgsql as $$
declare n int; err text;
begin
  select t.n, t.err into n, err from tests.try(q, false) t;
  perform tests.record(name, err is null, err);
end $$;

grant execute on all functions in schema tests to anon, authenticated;

-- ---------- fixtures (as the database admin, bypassing RLS) ----------
insert into auth.users (id, instance_id, aud, role, email) values
  (tests.id('owner'),    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner@test.invalid'),
  (tests.id('admin'),    '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@test.invalid'),
  (tests.id('member'),   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'member@test.invalid'),
  (tests.id('outsider'), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'outsider@test.invalid'),
  (tests.id('newbie'),   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'newbie@test.invalid');

insert into public.households (id, name, created_by) values
  (tests.id('H1'), 'Test house', tests.id('owner')),
  (tests.id('H2'), 'Other house', tests.id('outsider'));

insert into public.household_members (household_id, user_id, role, display_name) values
  (tests.id('H1'), tests.id('owner'),    'owner',  'Owner'),
  (tests.id('H1'), tests.id('admin'),    'admin',  'Admin'),
  (tests.id('H1'), tests.id('member'),   'member', 'Member'),
  (tests.id('H2'), tests.id('outsider'), 'owner',  'Outsider');

insert into public.invites (code, household_id, created_by, expires_at, used_by, used_at) values
  ('test-valid',   tests.id('H1'), tests.id('owner'), now() + interval '7 days', null, null),
  ('test-valid-2', tests.id('H1'), tests.id('owner'), now() + interval '7 days', null, null),
  ('test-expired', tests.id('H1'), tests.id('owner'), now() - interval '1 day',  null, null),
  ('test-used',    tests.id('H1'), tests.id('owner'), now() + interval '7 days', tests.id('admin'), now());

insert into public.templates (id, household_id, owner_id, scope, name, tasks) values
  (tests.id('T_SHARED'), tests.id('H1'), tests.id('owner'),    'shared',   'Kitchen', '[{"name":"Wipe bench","every":1,"unit":"day"}]'),
  (tests.id('T_MINE_M'), tests.id('H1'), tests.id('member'),   'personal', 'My desk', '[]'),
  (tests.id('T_H2'),     tests.id('H2'), tests.id('outsider'), 'shared',   'Theirs',  '[]');

insert into public.areas (id, household_id, owner_id, scope, name, template_id) values
  (tests.id('A_SHARED'), tests.id('H1'), tests.id('owner'),    'shared',   'Kitchen',      tests.id('T_SHARED')),
  (tests.id('A_MINE_O'), tests.id('H1'), tests.id('owner'),    'personal', 'Owner room',   null),
  (tests.id('A_MINE_M'), tests.id('H1'), tests.id('member'),   'personal', 'Member room',  null),
  (tests.id('A_H2'),     tests.id('H2'), tests.id('outsider'), 'shared',   'Their lounge', null);

insert into public.tasks (id, household_id, owner_id, scope, area_id, name, every, unit) values
  (tests.id('K_SHARED'), tests.id('H1'), tests.id('owner'),    'shared',   tests.id('A_SHARED'), 'Mop floor',   1, 'week'),
  (tests.id('K_MINE_M'), tests.id('H1'), tests.id('member'),   'personal', tests.id('A_MINE_M'), 'Change sheets', 1, 'week'),
  (tests.id('K_MINE_O'), tests.id('H1'), tests.id('owner'),    'personal', tests.id('A_MINE_O'), 'Dust shelf',  1, 'week'),
  (tests.id('K_H2'),     tests.id('H2'), tests.id('outsider'), 'shared',   tests.id('A_H2'),     'Vacuum',      1, 'week');

insert into public.task_completions (id, household_id, task_id, done_by) values
  (tests.id('C_OWNER'),  tests.id('H1'), tests.id('K_SHARED'), tests.id('owner')),
  (tests.id('C_MEMBER'), tests.id('H1'), tests.id('K_SHARED'), tests.id('member')),
  (tests.id('C_H2'),     tests.id('H2'), tests.id('K_H2'),     tests.id('outsider'));

-- ======================================================================
-- Logged out (anon): no access to anything
-- ======================================================================
select tests.act_as('anon');
select tests.refused('anon: cannot read households',        $q$select * from public.households$q$);
select tests.refused('anon: cannot read household_members', $q$select * from public.household_members$q$);
select tests.refused('anon: cannot read invites',           $q$select * from public.invites$q$);
select tests.refused('anon: cannot read templates',         $q$select * from public.templates$q$);
select tests.refused('anon: cannot read areas',             $q$select * from public.areas$q$);
select tests.refused('anon: cannot read tasks',             $q$select * from public.tasks$q$);
select tests.refused('anon: cannot read task_completions',  $q$select * from public.task_completions$q$);
select tests.refused('anon: cannot insert an area',
  $q$insert into public.areas (household_id, name) values (tests.id('H1'), 'x')$q$);
select tests.refused('anon: cannot call create_household',  $q$select public.create_household('x')$q$);
select tests.refused('anon: cannot call join_household',    $q$select public.join_household('test-valid')$q$);
select tests.refused('anon: cannot call is_member',         $q$select public.is_member(tests.id('H1'))$q$);

-- ======================================================================
-- Outsider: signed in, member of H2 only. Sees and changes nothing in H1.
-- ======================================================================
select tests.act_as('outsider');
select tests.sees('outsider: sees only own household',      $q$select * from public.households$q$, 1);
select tests.sees('outsider: no H1 household',              $q$select * from public.households where id = tests.id('H1')$q$, 0);
select tests.sees('outsider: no H1 members',                $q$select * from public.household_members where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: no invites',                   $q$select * from public.invites$q$, 0);
select tests.sees('outsider: no H1 templates',              $q$select * from public.templates where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: no H1 areas',                  $q$select * from public.areas where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: no H1 tasks',                  $q$select * from public.tasks where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: no H1 completions',            $q$select * from public.task_completions where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: sees own H2 shared area',      $q$select * from public.areas where id = tests.id('A_H2')$q$, 1);
select tests.sees('outsider: is_member_user cannot probe H1',
  $q$select 1 where public.is_member_user(tests.id('H1'), tests.id('owner'))$q$, 0);
select tests.changes('outsider: cannot rename H1 shared area',
  $q$update public.areas set name = 'hacked' where id = tests.id('A_SHARED')$q$, 0);
select tests.changes('outsider: cannot delete H1 shared task',
  $q$delete from public.tasks where id = tests.id('K_SHARED')$q$, 0);
select tests.changes('outsider: cannot rename H1',
  $q$update public.households set name = 'hacked' where id = tests.id('H1')$q$, 0);
select tests.changes('outsider: cannot delete H1',
  $q$delete from public.households where id = tests.id('H1')$q$, 0);
select tests.changes('outsider: cannot remove H1 members',
  $q$delete from public.household_members where household_id = tests.id('H1')$q$, 0);
select tests.refused('outsider: cannot insert area into H1',
  $q$insert into public.areas (household_id, scope, name) values (tests.id('H1'), 'shared', 'x')$q$);
select tests.refused('outsider: cannot insert template into H1',
  $q$insert into public.templates (household_id, scope, name) values (tests.id('H1'), 'shared', 'x')$q$);
select tests.refused('outsider: cannot put an H2 task in an H1 area',
  $q$insert into public.tasks (household_id, scope, area_id, name, every, unit)
     values (tests.id('H2'), 'shared', tests.id('A_SHARED'), 'x', 1, 'week')$q$);
select tests.refused('outsider: cannot point an H2 area at an H1 template',
  $q$insert into public.areas (household_id, scope, name, template_id)
     values (tests.id('H2'), 'shared', 'x', tests.id('T_SHARED'))$q$);
select tests.refused('outsider: cannot complete an H1 task',
  $q$insert into public.task_completions (household_id, task_id) values (tests.id('H1'), tests.id('K_SHARED'))$q$);
select tests.refused('outsider: cannot complete an H1 task filed under H2',
  $q$insert into public.task_completions (household_id, task_id) values (tests.id('H2'), tests.id('K_SHARED'))$q$);
select tests.refused('outsider: cannot create an H1 invite',
  $q$insert into public.invites (household_id) values (tests.id('H1'))$q$);
select tests.refused('outsider: cannot add self to H1 directly',
  $q$insert into public.household_members (household_id, user_id) values (tests.id('H1'), tests.id('outsider'))$q$);
select tests.refused('outsider: cannot create a household directly',
  $q$insert into public.households (name) values ('x')$q$);

-- ======================================================================
-- Member of H1: shared rows + own personal rows only
-- ======================================================================
select tests.act_as('member');
-- reads
select tests.sees('member: sees H1',                        $q$select * from public.households$q$, 1);
select tests.sees('member: sees 3 housemates',              $q$select * from public.household_members$q$, 3);
select tests.sees('member: no invites (not admin)',         $q$select * from public.invites$q$, 0);
select tests.sees('member: templates = shared + own',       $q$select * from public.templates$q$, 2);
select tests.sees('member: areas = shared + own',           $q$select * from public.areas$q$, 2);
select tests.sees('member: cannot see owner personal area', $q$select * from public.areas where id = tests.id('A_MINE_O')$q$, 0);
select tests.sees('member: tasks = shared + own',           $q$select * from public.tasks$q$, 2);
select tests.sees('member: cannot see owner personal task', $q$select * from public.tasks where id = tests.id('K_MINE_O')$q$, 0);
select tests.sees('member: sees completions of shared task', $q$select * from public.task_completions$q$, 2);
-- areas: shared editable, personal of others not; ownership/household/scope locked
select tests.changes('member: can rename shared area',
  $q$update public.areas set name = 'Kitchen!' where id = tests.id('A_SHARED')$q$, 1);
select tests.changes('member: cannot rename owner personal area',
  $q$update public.areas set name = 'x' where id = tests.id('A_MINE_O')$q$, 0);
select tests.changes('member: cannot delete shared area owned by someone else',
  $q$delete from public.areas where id = tests.id('A_SHARED')$q$, 0);
select tests.changes('member: can delete own personal area',
  $q$delete from public.areas where id = tests.id('A_MINE_M')$q$, 1);
select tests.refused('member: cannot make a shared area personal',
  $q$update public.areas set scope = 'personal' where id = tests.id('A_SHARED')$q$);
select tests.changes('member: can share own personal area',
  $q$update public.areas set scope = 'shared' where id = tests.id('A_MINE_M')$q$, 1);
select tests.refused('member: cannot take ownership of shared area',
  $q$update public.areas set owner_id = tests.id('member') where id = tests.id('A_SHARED')$q$);
select tests.refused('member: cannot move shared area to another household',
  $q$update public.areas set household_id = tests.id('H2') where id = tests.id('A_SHARED')$q$);
select tests.refused('member: cannot insert an area owned by someone else',
  $q$insert into public.areas (household_id, owner_id, name) values (tests.id('H1'), tests.id('owner'), 'x')$q$);
select tests.changes('member: can insert a shared area',
  $q$insert into public.areas (household_id, scope, name) values (tests.id('H1'), 'shared', 'Bathroom')$q$, 1);
select tests.changes('member: can insert a personal area',
  $q$insert into public.areas (household_id, name) values (tests.id('H1'), 'Bedside')$q$, 1);
-- templates
select tests.changes('member: can insert a template',
  $q$insert into public.templates (household_id, name, tasks)
     values (tests.id('H1'), 'Shelf', '[{"name":"Dust","every":1,"unit":"week"}]')$q$, 1);
select tests.refused('member: template tasks must be a list',
  $q$insert into public.templates (household_id, name, tasks) values (tests.id('H1'), 'Bad', '{}')$q$);
select tests.refused('member: cannot make a shared template personal',
  $q$update public.templates set scope = 'personal' where id = tests.id('T_SHARED')$q$);
-- tasks
select tests.changes('member: personal task in shared area is fine',
  $q$insert into public.tasks (household_id, area_id, name, every, unit)
     values (tests.id('H1'), tests.id('A_SHARED'), 'My shelf in kitchen', 1, 'week')$q$, 1);
select tests.refused('member: shared task cannot go in a personal area',
  $q$insert into public.tasks (household_id, scope, area_id, name, every, unit)
     values (tests.id('H1'), 'shared', tests.id('A_MINE_M'), 'x', 1, 'week')$q$);
select tests.refused('member: cannot add task to an area they cannot see',
  $q$insert into public.tasks (household_id, area_id, name, every, unit)
     values (tests.id('H1'), tests.id('A_MINE_O'), 'x', 1, 'week')$q$);
select tests.refused('member: cannot move shared task into a hidden area',
  $q$update public.tasks set area_id = tests.id('A_MINE_O') where id = tests.id('K_SHARED')$q$);
select tests.changes('member: can assign a shared task to a housemate',
  $q$insert into public.tasks (household_id, scope, area_id, name, every, unit, assignee_id)
     values (tests.id('H1'), 'shared', tests.id('A_SHARED'), 'Bins', 1, 'week', tests.id('admin'))$q$, 1);
select tests.refused('member: cannot assign a task to a non-member',
  $q$insert into public.tasks (household_id, scope, area_id, name, every, unit, assignee_id)
     values (tests.id('H1'), 'shared', tests.id('A_SHARED'), 'Bins', 1, 'week', tests.id('outsider'))$q$);
select tests.refused('member: cannot assign own personal task to someone else',
  $q$update public.tasks set assignee_id = tests.id('admin') where id = tests.id('K_MINE_M')$q$);
select tests.changes('member: can mark shared task done',
  $q$update public.tasks set last_done = current_date where id = tests.id('K_SHARED')$q$, 1);
select tests.changes('member: cannot edit owner personal task',
  $q$update public.tasks set name = 'x' where id = tests.id('K_MINE_O')$q$, 0);
select tests.changes('member: cannot delete shared task owned by someone else',
  $q$delete from public.tasks where id = tests.id('K_SHARED')$q$, 0);
select tests.refused('member: cannot take ownership of shared task',
  $q$update public.tasks set owner_id = tests.id('member') where id = tests.id('K_SHARED')$q$);
-- completions
select tests.changes('member: can log a completion on shared task',
  $q$insert into public.task_completions (household_id, task_id) values (tests.id('H1'), tests.id('K_SHARED'))$q$, 1);
select tests.refused('member: cannot log a completion as someone else',
  $q$insert into public.task_completions (household_id, task_id, done_by)
     values (tests.id('H1'), tests.id('K_SHARED'), tests.id('owner'))$q$);
select tests.refused('member: cannot complete a task they cannot see',
  $q$insert into public.task_completions (household_id, task_id) values (tests.id('H1'), tests.id('K_MINE_O'))$q$);
select tests.refused('member: completions are immutable',
  $q$update public.task_completions set done_on = current_date - 1 where id = tests.id('C_MEMBER')$q$);
select tests.changes('member: cannot delete someone else''s completion',
  $q$delete from public.task_completions where id = tests.id('C_OWNER')$q$, 0);
select tests.changes('member: can delete own completion',
  $q$delete from public.task_completions where id = tests.id('C_MEMBER')$q$, 1);
-- membership
select tests.changes('member: can set own display name',
  $q$update public.household_members set display_name = 'Me' where user_id = tests.id('member')$q$, 1);
select tests.refused('member: cannot change own role',
  $q$update public.household_members set role = 'owner' where user_id = tests.id('member')$q$);
select tests.changes('member: cannot rename a housemate',
  $q$update public.household_members set display_name = 'x' where user_id = tests.id('owner')$q$, 0);
select tests.changes('member: cannot remove a housemate',
  $q$delete from public.household_members where user_id = tests.id('admin')$q$, 0);
select tests.changes('member: can leave the household',
  $q$delete from public.household_members where user_id = tests.id('member')$q$, 1);
select tests.changes('member: cannot rename household',
  $q$update public.households set name = 'x' where id = tests.id('H1')$q$, 0);
select tests.changes('member: cannot delete household',
  $q$delete from public.households where id = tests.id('H1')$q$, 0);
select tests.refused('member: cannot create an invite',
  $q$insert into public.invites (household_id) values (tests.id('H1'))$q$);
select tests.refused('member: used invite is refused',     $q$select public.join_household('test-used')$q$);
select tests.refused('member: expired invite is refused',  $q$select public.join_household('test-expired')$q$);
select tests.refused('member: unknown invite is refused',  $q$select public.join_household('nope')$q$);
select tests.refused('member: re-joining own household is refused', $q$select public.join_household('test-valid')$q$);

-- ======================================================================
-- Admin of H1: manages invites and members, deletes shared rows; still no access to personal rows
-- ======================================================================
select tests.act_as('admin');
select tests.sees('admin: sees H1 invites',                 $q$select * from public.invites$q$, 4);
select tests.sees('admin: failed re-join did not use up the invite',
  $q$select * from public.invites where code = 'test-valid' and used_at is null$q$, 1);
select tests.sees('admin: still cannot see personal areas of others', $q$select * from public.areas$q$, 1);
select tests.changes('admin: can create an invite',
  $q$insert into public.invites (household_id) values (tests.id('H1'))$q$, 1);
select tests.refused('admin: invite cannot last a year',
  $q$insert into public.invites (household_id, expires_at) values (tests.id('H1'), now() + interval '1 year')$q$);
select tests.refused('admin: cannot choose the invite code',
  $q$insert into public.invites (code, household_id) values ('easy', tests.id('H1'))$q$);
select tests.refused('admin: cannot create an invite for another household',
  $q$insert into public.invites (household_id) values (tests.id('H2'))$q$);
select tests.refused('admin: cannot un-use an invite',
  $q$update public.invites set used_at = null, used_by = null where code = 'test-used'$q$);
select tests.changes('admin: can delete an invite',
  $q$delete from public.invites where code = 'test-expired'$q$, 1);
select tests.changes('admin: can rename household',
  $q$update public.households set name = 'Renamed' where id = tests.id('H1')$q$, 1);
select tests.changes('admin: cannot delete household',
  $q$delete from public.households where id = tests.id('H1')$q$, 0);
select tests.changes('admin: can remove a member',
  $q$delete from public.household_members where user_id = tests.id('member')$q$, 1);
select tests.changes('admin: cannot remove the owner',
  $q$delete from public.household_members where user_id = tests.id('owner')$q$, 0);
select tests.refused('admin: cannot promote a member',
  $q$update public.household_members set role = 'admin' where user_id = tests.id('member')$q$);
select tests.changes('admin: can delete a shared area owned by someone else',
  $q$delete from public.areas where id = tests.id('A_SHARED')$q$, 1);
select tests.changes('admin: can delete a shared task owned by someone else',
  $q$delete from public.tasks where id = tests.id('K_SHARED')$q$, 1);
select tests.changes('admin: cannot delete owner personal area',
  $q$delete from public.areas where id = tests.id('A_MINE_O')$q$, 0);
select tests.changes('admin: cannot delete member personal task',
  $q$delete from public.tasks where id = tests.id('K_MINE_M')$q$, 0);
select tests.changes('admin: cannot delete someone else''s completion',
  $q$delete from public.task_completions where id = tests.id('C_MEMBER')$q$, 0);

-- ======================================================================
-- Owner of H1
-- ======================================================================
select tests.act_as('owner');
select tests.sees('owner: sees shared + own personal areas', $q$select * from public.areas$q$, 2);
select tests.sees('owner: cannot see member personal task',  $q$select * from public.tasks where id = tests.id('K_MINE_M')$q$, 0);
select tests.changes('owner: can remove an admin',
  $q$delete from public.household_members where user_id = tests.id('admin')$q$, 1);
select tests.changes('owner: cannot leave (must delete household)',
  $q$delete from public.household_members where user_id = tests.id('owner')$q$, 0);
select tests.changes('owner: can share own personal area',
  $q$update public.areas set scope = 'shared' where id = tests.id('A_MINE_O')$q$, 1);
select tests.refused('owner: even the owner cannot make a shared area personal',
  $q$update public.areas set scope = 'personal' where id = tests.id('A_SHARED')$q$);
select tests.changes('owner: can delete household',
  $q$delete from public.households where id = tests.id('H1')$q$, 1);

-- ======================================================================
-- New user: redeems an invite, then creates a household (these steps are kept)
-- ======================================================================
select tests.act_as('newbie');
select tests.sees('newbie: sees no households before joining', $q$select * from public.households$q$, 0);
select tests.apply('newbie: can join with a valid invite',     $q$select public.join_household('test-valid')$q$);
select tests.sees('newbie: sees H1 after joining',             $q$select * from public.households$q$, 1);
select tests.sees('newbie: joined as a plain member',
  $q$select * from public.household_members where user_id = tests.id('newbie') and role = 'member'$q$, 1);
select tests.sees('newbie: sees only shared areas',            $q$select * from public.areas$q$, 1);
select tests.sees('newbie: sees only shared tasks',            $q$select * from public.tasks$q$, 1);
select tests.apply('newbie: can create a household',           $q$select public.create_household('New place')$q$);
select tests.sees('newbie: is owner of the new household',
  $q$select * from public.household_members where user_id = tests.id('newbie') and role = 'owner'$q$, 1);
select tests.refused('newbie: create_household rejects an empty name', $q$select public.create_household('')$q$);

select tests.act_as('outsider');
select tests.refused('outsider: an invite works only once',    $q$select public.join_household('test-valid')$q$);

select tests.act_as('admin');
select tests.sees('admin: invite is marked used by newbie',
  $q$select * from public.invites where code = 'test-valid' and used_by = tests.id('newbie')$q$, 1);

-- ---------- summary (always raises, so the transaction is rolled back) ----------
select set_config('role', 'none', true);
do $$
declare total int; bad int; report text;
begin
  select count(*), count(*) filter (where not ok),
         string_agg(format('#%s %s -- %s', n, name, detail), E'\n' order by n) filter (where not ok)
    into total, bad, report from tests.results;
  if bad = 0 then
    -- List why each refused probe was refused, so a refusal for the wrong reason (e.g. a typo) is visible.
    select string_agg(format('#%s %s -- %s', n, name, detail), E'\n' order by n) into report
      from tests.results where detail ~ '^[0-9A-Z]{5}: ';
    raise exception E'RLS TESTS PASSED: % of %\nRefusal reasons:\n%', total, total, report;
  else
    raise exception E'RLS TESTS FAILED: % of %\n%', bad, total, report;
  end if;
end $$;

rollback;
