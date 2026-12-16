-- RLS tests for supabase/migrations (the simple app), acting as different users:
--   anon (logged out), outsider (another house), pending (asked to join, not approved),
--   owner (the house admin), member and mate (housemates), gone (a member the owner removes),
--   newbie (redeems an invite) and solo (an account with no house).
-- Covers Mine vs House for tasks and shopping lists, house jobs and claims, the calendar and
-- event approval, invites and approval, and detaching a removed member.
--
-- HOW TO RUN: CI applies the migrations to a throwaway local Supabase database and runs this file.
-- By hand, on a THROWAWAY project only: psql "<db url>" -f supabase/tests/rls.test.sql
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

create function tests.id(k text) returns uuid language sql immutable as $$
  select (case k
    when 'owner'    then 'aaaaaaaa-0000-4000-8000-000000000001'
    when 'member'   then 'aaaaaaaa-0000-4000-8000-000000000002'
    when 'mate'     then 'aaaaaaaa-0000-4000-8000-000000000003'
    when 'gone'     then 'aaaaaaaa-0000-4000-8000-000000000004'
    when 'pending'  then 'aaaaaaaa-0000-4000-8000-000000000005'
    when 'outsider' then 'aaaaaaaa-0000-4000-8000-000000000006'
    when 'newbie'   then 'aaaaaaaa-0000-4000-8000-000000000007'
    when 'solo'     then 'aaaaaaaa-0000-4000-8000-000000000008'
    when 'H1' then 'bbbbbbbb-0000-4000-8000-000000000001'
    when 'H2' then 'bbbbbbbb-0000-4000-8000-000000000002'
    when 'T_MEM'     then 'cccccccc-0000-4000-8000-000000000001'   -- member, private
    when 'T_MEM_SH'  then 'cccccccc-0000-4000-8000-000000000002'   -- member, shared with H1
    when 'T_OWNER'   then 'cccccccc-0000-4000-8000-000000000003'   -- owner, private
    when 'T_OUT_SH'  then 'cccccccc-0000-4000-8000-000000000004'   -- outsider, shared with H2
    when 'T_GONE'    then 'cccccccc-0000-4000-8000-000000000005'   -- gone, private
    when 'T_GONE_SH' then 'cccccccc-0000-4000-8000-000000000006'   -- gone, shared with H1
    when 'HT1' then 'dddddddd-0000-4000-8000-000000000001'
    when 'HT2' then 'dddddddd-0000-4000-8000-000000000002'
    when 'HT3' then 'dddddddd-0000-4000-8000-000000000003'
    when 'E_GUEST' then 'eeeeeeee-0000-4000-8000-000000000001'     -- member's guest heads-up
    when 'E_PARTY' then 'eeeeeeee-0000-4000-8000-000000000002'     -- member's party (needs approval)
    when 'E_H2'    then 'eeeeeeee-0000-4000-8000-000000000003'
    when 'L_MEM'     then 'ffffffff-0000-4000-8000-000000000001'   -- member, private list
    when 'L_MATE_SH' then 'ffffffff-0000-4000-8000-000000000002'   -- mate, shared list
    when 'L_OWNER'   then 'ffffffff-0000-4000-8000-000000000003'   -- owner, private list
    when 'L_GONE_SH' then 'ffffffff-0000-4000-8000-000000000004'   -- gone, shared list
    when 'I_MEM'   then '12121212-0000-4000-8000-000000000001'
    when 'I_MATE'  then '12121212-0000-4000-8000-000000000002'
    when 'I_OWNER' then '12121212-0000-4000-8000-000000000003'
  end)::uuid;
$$;

-- Switch to a test user for the following statements (as PostgREST would for a request).
create function tests.act_as(who text) returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  if who = 'db' then
    perform set_config('request.jwt.claims', '', true);
  elsif who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('role', 'anon', true);
  else
    if tests.id(who) is null then raise exception 'unknown test user %', who; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', tests.id(who), 'role', 'authenticated')::text, true);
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

-- ---------- fixtures (as the database admin, bypassing RLS) ----------
insert into auth.users (id, instance_id, aud, role, email)
select tests.id(k), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', k || '@test.invalid'
from unnest(array['owner','member','mate','gone','pending','outsider','newbie','solo']) k;

insert into public.households (id, name, created_by) values
  (tests.id('H1'), 'Test house', tests.id('owner')), (tests.id('H2'), 'Other house', tests.id('outsider'));
insert into public.household_members (household_id, user_id, role, status, display_name) values
  (tests.id('H1'), tests.id('owner'),    'owner',  'active',  'Owner'),
  (tests.id('H1'), tests.id('member'),   'member', 'active',  'Member'),
  (tests.id('H1'), tests.id('mate'),     'member', 'active',  'Mate'),
  (tests.id('H1'), tests.id('gone'),     'member', 'active',  'Gone'),
  (tests.id('H1'), tests.id('pending'),  'member', 'pending', null),
  (tests.id('H2'), tests.id('outsider'), 'owner',  'active',  'Outsider');
insert into public.invites (code, household_id, created_by) values
  ('INVITE1', tests.id('H1'), tests.id('owner')), ('OLDCODE', tests.id('H1'), tests.id('owner'));
update public.invites set expires_at = now() - interval '1 day' where code = 'OLDCODE';

insert into public.tasks (id, owner_id, household_id, title, shared) values
  (tests.id('T_MEM'),     tests.id('member'),   null,           'Water plants', false),
  (tests.id('T_MEM_SH'),  tests.id('member'),   tests.id('H1'), 'Bins out',     true),
  (tests.id('T_OWNER'),   tests.id('owner'),    null,           'Gym',          false),
  (tests.id('T_OUT_SH'),  tests.id('outsider'), tests.id('H2'), 'Other',        true),
  (tests.id('T_GONE'),    tests.id('gone'),     tests.id('H1'), 'Diary',        false),
  (tests.id('T_GONE_SH'), tests.id('gone'),     tests.id('H1'), 'Recycling',    true);

insert into public.house_tasks (id, household_id, created_by, title, variants, start_week) values
  (tests.id('HT1'), tests.id('H1'), tests.id('owner'), 'Mow lawn', '["Front","Back"]', '2026-12-14'),
  (tests.id('HT3'), tests.id('H1'), tests.id('owner'), 'Bins', '[]', '2026-12-14'),
  (tests.id('HT2'), tests.id('H2'), tests.id('outsider'), 'Other job', '[]', '2026-12-14');
insert into public.house_claims (house_task_id, week, household_id, user_id) values
  (tests.id('HT1'), '2026-11-30', tests.id('H1'), tests.id('mate')),   -- two weeks ago, mate
  (tests.id('HT1'), '2026-12-07', tests.id('H1'), tests.id('mate')),   -- last week, mate
  (tests.id('HT2'), '2026-11-30', tests.id('H2'), tests.id('outsider')), -- outsider is alone in H2
  (tests.id('HT2'), '2026-12-07', tests.id('H2'), tests.id('outsider')),
  (tests.id('HT1'), '2026-12-21', tests.id('H1'), tests.id('gone'));   -- next week, gone (open)

insert into public.events (id, household_id, created_by, kind, title, day) values
  (tests.id('E_GUEST'), tests.id('H1'), tests.id('member'),   'guest', 'Sam staying', '2026-12-19'),
  (tests.id('E_PARTY'), tests.id('H1'), tests.id('member'),   'event', 'Party',       '2026-12-26'),
  (tests.id('E_H2'),    tests.id('H2'), tests.id('outsider'), 'event', 'Other party', '2026-12-26');
insert into public.event_votes (event_id, household_id, user_id, yes) values
  (tests.id('E_PARTY'), tests.id('H1'), tests.id('gone'), true);

insert into public.shopping_lists (id, owner_id, household_id, name, shared) values
  (tests.id('L_MEM'),     tests.id('member'), null,           'My shop',    false),
  (tests.id('L_MATE_SH'), tests.id('mate'),   tests.id('H1'), 'House shop', true),
  (tests.id('L_OWNER'),   tests.id('owner'),  null,           'Owner shop', false),
  (tests.id('L_GONE_SH'), tests.id('gone'),   tests.id('H1'), 'Party shop', true);
insert into public.shopping_items (id, list_id, name) values
  (tests.id('I_MEM'), tests.id('L_MEM'), 'Milk'), (tests.id('I_MATE'), tests.id('L_MATE_SH'), 'Bread'),
  (tests.id('I_OWNER'), tests.id('L_OWNER'), 'Eggs');

-- ---------- anon: nothing at all ----------
select tests.act_as('anon');
select tests.refused('anon: no households', $q$select * from public.households$q$);
select tests.refused('anon: no members',    $q$select * from public.household_members$q$);
select tests.refused('anon: no tasks',      $q$select * from public.tasks$q$);
select tests.refused('anon: no house jobs', $q$select * from public.house_tasks$q$);
select tests.refused('anon: no claims',     $q$select * from public.house_claims$q$);
select tests.refused('anon: no events',     $q$select * from public.events$q$);
select tests.refused('anon: no votes',      $q$select * from public.event_votes$q$);
select tests.refused('anon: no lists',      $q$select * from public.shopping_lists$q$);
select tests.refused('anon: no items',      $q$select * from public.shopping_items$q$);
select tests.refused('anon: no invites',    $q$select * from public.invites$q$);
select tests.refused('anon: cannot join',   $q$select public.join_household('INVITE1')$q$);
select tests.refused('anon: cannot add a task', $q$insert into public.tasks (title) values ('x')$q$);

-- ---------- outsider (another house) ----------
select tests.act_as('outsider');
select tests.sees('outsider: sees only own house', $q$select * from public.households$q$, 1);
select tests.sees('outsider: no H1 members', $q$select * from public.household_members where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: only own tasks', $q$select * from public.tasks$q$, 1);
select tests.sees('outsider: no H1 jobs', $q$select * from public.house_tasks where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: no H1 claims', $q$select * from public.house_claims where household_id = tests.id('H1')$q$, 0);
select tests.changes('outsider: alone in the house, may claim a third week running', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT2'), '2026-12-14', tests.id('H2'))$q$, 1);
select tests.sees('outsider: no H1 events', $q$select * from public.events where household_id = tests.id('H1')$q$, 0);
select tests.sees('outsider: no H1 votes', $q$select * from public.event_votes$q$, 0);
select tests.sees('outsider: no H1 lists', $q$select * from public.shopping_lists$q$, 0);
select tests.sees('outsider: no H1 items', $q$select * from public.shopping_items$q$, 0);
select tests.refused('outsider: cannot share a task into H1', $q$insert into public.tasks (title, household_id, shared) values ('x', tests.id('H1'), true)$q$);
select tests.refused('outsider: cannot add a job to H1', $q$insert into public.house_tasks (household_id, title, start_week) values (tests.id('H1'), 'x', '2026-12-14')$q$);
select tests.refused('outsider: cannot claim an H1 job', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), '2026-12-14', tests.id('H1'))$q$);
select tests.refused('outsider: cannot add an H1 event', $q$insert into public.events (household_id, kind, title, day) values (tests.id('H1'), 'guest', 'x', '2026-12-20')$q$);
select tests.refused('outsider: cannot vote on an H1 event', $q$insert into public.event_votes (event_id, household_id, yes) values (tests.id('E_PARTY'), tests.id('H1'), false)$q$);
select tests.refused('outsider: cannot add to a shared H1 list', $q$insert into public.shopping_items (list_id, name) values (tests.id('L_MATE_SH'), 'x')$q$);
select tests.changes('outsider: cannot rename an H1 list', $q$update public.shopping_lists set name = 'x' where id = tests.id('L_MATE_SH')$q$, 0);
select tests.changes('outsider: cannot tick an H1 item', $q$update public.shopping_items set done = true where id = tests.id('I_MATE')$q$, 0);
select tests.changes('outsider: cannot delete an H1 job', $q$delete from public.house_tasks where id = tests.id('HT1')$q$, 0);
select tests.changes('outsider: cannot remove an H1 member', $q$delete from public.household_members where user_id = tests.id('member')$q$, 0);
select tests.refused('outsider: cannot approve for H1', $q$select public.approve_member(tests.id('H1'), tests.id('pending'))$q$);
select tests.refused('outsider: cannot make H1 invites', $q$insert into public.invites (household_id, expires_at) values (tests.id('H1'), now() + interval '1 day')$q$);

-- ---------- pending (asked to join, not approved yet) ----------
select tests.act_as('pending');
select tests.sees('pending: sees own membership row only', $q$select * from public.household_members$q$, 1);
select tests.sees('pending: sees the house name', $q$select * from public.households$q$, 1);
select tests.sees('pending: no shared tasks', $q$select * from public.tasks$q$, 0);
select tests.sees('pending: no jobs', $q$select * from public.house_tasks$q$, 0);
select tests.sees('pending: no events', $q$select * from public.events$q$, 0);
select tests.sees('pending: no shared lists', $q$select * from public.shopping_lists$q$, 0);
select tests.refused('pending: cannot approve self', $q$select public.approve_member(tests.id('H1'), tests.id('pending'))$q$);
select tests.refused('pending: cannot claim', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), '2026-12-14', tests.id('H1'))$q$);
select tests.refused('pending: cannot share a task', $q$insert into public.tasks (title, household_id, shared) values ('x', tests.id('H1'), true)$q$);
select tests.changes('pending: can set own name', $q$update public.household_members set display_name = 'P' where user_id = tests.id('pending')$q$, 1);
select tests.refused('pending: cannot make self active', $q$update public.household_members set status = 'active' where user_id = tests.id('pending')$q$);
select tests.refused('pending: cannot make self owner', $q$update public.household_members set role = 'owner' where user_id = tests.id('pending')$q$);

-- ---------- member: Mine vs House ----------
select tests.act_as('member');
select tests.sees('member: own tasks + house shared tasks', $q$select * from public.tasks$q$, 3);   -- T_MEM, T_MEM_SH, T_GONE_SH
select tests.sees('member: not the owner''s private task', $q$select * from public.tasks where id = tests.id('T_OWNER')$q$, 0);
select tests.sees('member: not another house''s shared task', $q$select * from public.tasks where id = tests.id('T_OUT_SH')$q$, 0);
select tests.sees('member: not gone''s private task', $q$select * from public.tasks where id = tests.id('T_GONE')$q$, 0);
select tests.changes('member: ticks own task', $q$update public.tasks set last_done = current_date where id = tests.id('T_MEM')$q$, 1);
select tests.changes('member: cannot change a housemate''s shared task', $q$update public.tasks set title = 'x' where id = tests.id('T_GONE_SH')$q$, 0);
select tests.changes('member: cannot delete a housemate''s shared task', $q$delete from public.tasks where id = tests.id('T_GONE_SH')$q$, 0);
select tests.changes('member: shares own task with the house', $q$update public.tasks set shared = true, household_id = tests.id('H1') where id = tests.id('T_MEM')$q$, 1);
select tests.refused('member: cannot share into another house', $q$update public.tasks set shared = true, household_id = tests.id('H2') where id = tests.id('T_MEM')$q$);
select tests.refused('member: cannot set a task''s owner', $q$insert into public.tasks (title, owner_id) values ('x', tests.id('mate'))$q$);
select tests.refused('member: cannot give a task away', $q$update public.tasks set owner_id = tests.id('mate') where id = tests.id('T_MEM')$q$);
select tests.changes('member: adds a private task', $q$insert into public.tasks (id, title, every, unit, fixed) values (gen_random_uuid(), 'Stretch', 1, 'day', true)$q$, 1);
select tests.refused('member: bad repeat unit refused', $q$insert into public.tasks (title, unit) values ('x', 'fortnight')$q$);

-- house jobs and claims
select tests.sees('member: sees house jobs', $q$select * from public.house_tasks$q$, 2);
select tests.sees('member: sees who claimed what', $q$select * from public.house_claims$q$, 3);
select tests.changes('member: adds a house job', $q$insert into public.house_tasks (id, household_id, title, variants, start_week) values (gen_random_uuid(), tests.id('H1'), 'Clean kitchen', '[]', '2026-12-14')$q$, 1);
select tests.refused('member: a job''s week starts on a Monday', $q$insert into public.house_tasks (household_id, title, start_week) values (tests.id('H1'), 'x', '2026-12-16')$q$);
select tests.changes('member: claims this week''s job', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), '2026-12-14', tests.id('H1'))$q$, 1);
select tests.refused('member: a claim must be for a Monday week', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), '2026-12-16', tests.id('H1'))$q$);
select tests.refused('member: cannot claim for someone else', $q$insert into public.house_claims (house_task_id, week, household_id, user_id) values (tests.id('HT1'), '2026-12-14', tests.id('H1'), tests.id('mate'))$q$);
select tests.refused('member: cannot claim an already claimed job', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), '2026-12-07', tests.id('H1'))$q$);
select tests.changes('member: cannot drop mate''s claim', $q$delete from public.house_claims where week = '2026-12-07'$q$, 0);
select tests.changes('member: cannot mark mate''s claim done', $q$update public.house_claims set done = true where week = '2026-12-07'$q$, 0);
select tests.refused('member: cannot take over a claim', $q$update public.house_claims set user_id = tests.id('member') where week = '2026-12-07'$q$);
-- fair share: 2 jobs, 4 members -> 1 each, until Thursday of that week
select tests.apply('member claims one job in a future week', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), date_trunc('week', current_date)::date + 28, tests.id('H1'))$q$);
select tests.refused('member: cannot take more than a fair share before Thursday', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT3'), date_trunc('week', current_date)::date + 28, tests.id('H1'))$q$);
select tests.apply('member claims one job in a past week', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), date_trunc('week', current_date)::date - 28, tests.id('H1'))$q$);
select tests.changes('member: from Thursday the limit lifts', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT3'), date_trunc('week', current_date)::date - 28, tests.id('H1'))$q$, 1);
select tests.refused('member: cannot claim an H2 job into H1', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT2'), '2026-12-14', tests.id('H1'))$q$);

-- calendar and approval
select tests.sees('member: sees the house calendar', $q$select * from public.events$q$, 2);
select tests.changes('member: adds a guest heads-up', $q$insert into public.events (id, household_id, kind, title, day, note) values (gen_random_uuid(), tests.id('H1'), 'guest', 'Alex', '2026-12-20', 'Saturday night')$q$, 1);
select tests.refused('member: cannot vote on own event', $q$insert into public.event_votes (event_id, household_id, yes) values (tests.id('E_PARTY'), tests.id('H1'), true)$q$);
select tests.refused('member: cannot fake the organiser', $q$insert into public.events (household_id, kind, title, day, created_by) values (tests.id('H1'), 'event', 'x', '2026-12-20', tests.id('mate'))$q$);
select tests.refused('member: cannot change an event''s kind', $q$update public.events set kind = 'guest' where id = tests.id('E_PARTY')$q$);

-- shopping lists
select tests.sees('member: own lists + house shared lists', $q$select * from public.shopping_lists$q$, 3);   -- L_MEM, L_MATE_SH, L_GONE_SH
select tests.sees('member: not the owner''s private list items', $q$select * from public.shopping_items where id = tests.id('I_OWNER')$q$, 0);
select tests.changes('member: adds to mate''s shared list', $q$insert into public.shopping_items (id, list_id, name) values (gen_random_uuid(), tests.id('L_MATE_SH'), 'Butter')$q$, 1);
select tests.changes('member: ticks an item on the shared list', $q$update public.shopping_items set done = true where id = tests.id('I_MATE')$q$, 1);
select tests.changes('member: renames the shared list', $q$update public.shopping_lists set name = 'Big shop' where id = tests.id('L_MATE_SH')$q$, 1);
select tests.refused('member: cannot unshare mate''s list', $q$update public.shopping_lists set shared = false where id = tests.id('L_MATE_SH')$q$);
select tests.changes('member: cannot delete mate''s list', $q$delete from public.shopping_lists where id = tests.id('L_MATE_SH')$q$, 0);
select tests.refused('member: cannot add to the owner''s private list', $q$insert into public.shopping_items (list_id, name) values (tests.id('L_OWNER'), 'x')$q$);
select tests.refused('member: cannot move an item to another list', $q$update public.shopping_items set list_id = tests.id('L_OWNER') where id = tests.id('I_MEM')$q$);

-- people
select tests.sees('member: sees the house members', $q$select * from public.household_members$q$, 5);
select tests.sees('member: cannot see invites', $q$select * from public.invites$q$, 0);
select tests.refused('member: cannot make invites', $q$insert into public.invites (household_id, expires_at) values (tests.id('H1'), now() + interval '1 day')$q$);
select tests.refused('member: cannot approve', $q$select public.approve_member(tests.id('H1'), tests.id('pending'))$q$);
select tests.changes('member: cannot remove a housemate', $q$delete from public.household_members where user_id = tests.id('mate')$q$, 0);
select tests.changes('member: cannot remove the owner', $q$delete from public.household_members where user_id = tests.id('owner')$q$, 0);
select tests.changes('member: cannot rename the house', $q$update public.households set name = 'x'$q$, 0);
select tests.refused('member: cannot create a second house', $q$select public.create_household('Mine')$q$);

-- ---------- mate: voting ----------
select tests.act_as('mate');
select tests.sees('status starts pending (organiser + gone yes, of 4)', $q$select 1 from public.events e where e.id = tests.id('E_PARTY') and public.status(e) = 'pending'$q$, 1);
select tests.apply('mate votes yes', $q$insert into public.event_votes (event_id, household_id, yes) values (tests.id('E_PARTY'), tests.id('H1'), true)$q$);
select tests.sees('3 of 4 yes: approved', $q$select 1 from public.events e where e.id = tests.id('E_PARTY') and public.status(e) = 'approved'$q$, 1);
select tests.sees('a guest heads-up is just info', $q$select 1 from public.events e where e.id = tests.id('E_GUEST') and public.status(e) = 'info'$q$, 1);
select tests.refused('mate: cannot vote on a guest heads-up', $q$insert into public.event_votes (event_id, household_id, yes) values (tests.id('E_GUEST'), tests.id('H1'), true)$q$);
select tests.refused('mate: cannot vote twice', $q$insert into public.event_votes (event_id, household_id, yes) values (tests.id('E_PARTY'), tests.id('H1'), false)$q$);
select tests.changes('mate: cannot change gone''s vote', $q$update public.event_votes set yes = false where user_id = tests.id('gone')$q$, 0);
select tests.refused('mate: cannot vote into the wrong house', $q$insert into public.event_votes (event_id, household_id, yes) values (tests.id('E_H2'), tests.id('H1'), true)$q$);
select tests.apply('mate changes to no', $q$update public.event_votes set yes = false where user_id = tests.id('mate')$q$);
select tests.changes('mate: cannot delete member''s event', $q$delete from public.events where id = tests.id('E_PARTY')$q$, 0);

select tests.refused('mate: cannot claim the same job a third week running', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), '2026-12-14', tests.id('H1'))$q$);
select tests.changes('mate: can still take the other job that week', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT3'), date_trunc('week', current_date)::date + 28, tests.id('H1'))$q$, 1);

-- ---------- owner (admin) ----------
select tests.act_as('owner');
select tests.sees('owner: cannot read member''s private task', $q$select * from public.tasks where id = tests.id('T_MEM') and not shared$q$, 0);
select tests.sees('owner: cannot read member''s private list', $q$select * from public.shopping_lists where id = tests.id('L_MEM')$q$, 0);
select tests.apply('owner votes no', $q$insert into public.event_votes (event_id, household_id, yes) values (tests.id('E_PARTY'), tests.id('H1'), false)$q$);
select tests.sees('2 no of 4: declined', $q$select 1 from public.events e where e.id = tests.id('E_PARTY') and public.status(e) = 'declined'$q$, 1);
select tests.sees('owner: sees invites', $q$select * from public.invites$q$, 2);
select tests.changes('owner: makes an invite', $q$insert into public.invites (household_id, expires_at) values (tests.id('H1'), now() + interval '7 days')$q$, 1);
select tests.refused('owner: invite at most 30 days', $q$insert into public.invites (household_id, expires_at) values (tests.id('H1'), now() + interval '60 days')$q$);
select tests.refused('owner: cannot choose the code', $q$insert into public.invites (code, household_id, expires_at) values ('easy', tests.id('H1'), now() + interval '1 day')$q$);
select tests.apply('owner approves pending', $q$select public.approve_member(tests.id('H1'), tests.id('pending'))$q$);
select tests.changes('owner: removes an event', $q$delete from public.events where id = tests.id('E_GUEST')$q$, 1);
select tests.changes('owner: cannot remove self (the owner)', $q$delete from public.household_members where user_id = tests.id('owner')$q$, 0);

-- removing a member detaches them
select tests.apply('owner removes gone', $q$delete from public.household_members where user_id = tests.id('gone')$q$);
select tests.sees('gone''s shared task stays with the house (former member)', $q$select * from public.tasks where id = tests.id('T_GONE_SH') and owner_id is null$q$, 1);
select tests.sees('gone''s shared list stays with the house', $q$select * from public.shopping_lists where id = tests.id('L_GONE_SH') and owner_id is null$q$, 1);
select tests.sees('gone''s open claim is released', $q$select * from public.house_claims where week = '2026-12-21'$q$, 0);
select tests.sees('gone''s vote no longer counts', $q$select * from public.event_votes where user_id = tests.id('gone')$q$, 0);
select tests.changes('owner: deletes a former member''s shared task', $q$delete from public.tasks where id = tests.id('T_GONE_SH')$q$, 1);

select tests.act_as('gone');
select tests.sees('gone: keeps own private task', $q$select * from public.tasks where id = tests.id('T_GONE')$q$, 1);
select tests.changes('gone: can still tick own private task', $q$update public.tasks set last_done = current_date where id = tests.id('T_GONE')$q$, 1);
select tests.sees('gone: no longer sees house jobs', $q$select * from public.house_tasks$q$, 0);
select tests.sees('gone: no longer sees events', $q$select * from public.events$q$, 0);
select tests.sees('gone: no longer sees members', $q$select * from public.household_members$q$, 0);
select tests.sees('gone: no longer sees their old shared list', $q$select * from public.shopping_lists$q$, 0);
select tests.refused('gone: cannot claim', $q$insert into public.house_claims (house_task_id, week, household_id) values (tests.id('HT1'), '2026-12-14', tests.id('H1'))$q$);

-- ---------- pending, now approved ----------
select tests.act_as('pending');
select tests.sees('approved: now sees house jobs', $q$select * from public.house_tasks$q$, 2);

-- ---------- newbie: invite codes ----------
select tests.act_as('newbie');
select tests.refused('newbie: expired code refused', $q$select public.join_household('OLDCODE')$q$);
select tests.refused('newbie: made-up code refused', $q$select public.join_household('nope')$q$);
select tests.apply('newbie joins with a code', $q$select public.join_household('INVITE1')$q$);
select tests.sees('newbie: joined as pending', $q$select * from public.household_members where user_id = tests.id('newbie') and status = 'pending'$q$, 1);
select tests.sees('newbie: pending sees no jobs', $q$select * from public.house_tasks$q$, 0);

-- ---------- solo (no house) ----------
select tests.act_as('solo');
select tests.refused('a used code can''t be used again', $q$select public.join_household('INVITE1')$q$);
select tests.changes('solo: adds a private task', $q$insert into public.tasks (id, title) values (gen_random_uuid(), 'Read')$q$, 1);
select tests.changes('solo: makes a private list', $q$insert into public.shopping_lists (id, name) values (gen_random_uuid(), 'Mine')$q$, 1);
select tests.refused('solo: cannot share into a house', $q$insert into public.shopping_lists (name, household_id, shared) values ('x', tests.id('H1'), true)$q$);
select tests.sees('solo: sees nothing of the house', $q$select * from public.shopping_items$q$, 0);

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
