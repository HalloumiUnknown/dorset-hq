-- RLS tests for supabase/migrations, acting as different users:
--   anon (logged out), outsider (another household), pending (joined, not yet approved),
--   member, owner, admin, newbie (redeems an invite), and the shared house login on three phones:
--   one registered (D_OK), one signed out by the admin (D_REVOKED), one not yet registered (D_NEW).
-- Covers shared ("house") rooms, private rooms and their furniture and chores, the house plan,
-- and that an admin can't get into a private room.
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

-- Fixed ids so the tests read clearly.
create function tests.id(k text) returns uuid language sql immutable as $$
  select (case k
    when 'owner'     then 'aaaaaaaa-0000-4000-8000-000000000001'
    when 'admin'     then 'aaaaaaaa-0000-4000-8000-000000000002'
    when 'member'    then 'aaaaaaaa-0000-4000-8000-000000000003'
    when 'outsider'  then 'aaaaaaaa-0000-4000-8000-000000000004'
    when 'newbie'    then 'aaaaaaaa-0000-4000-8000-000000000005'
    when 'pending'   then 'aaaaaaaa-0000-4000-8000-000000000006'
    when 'house'     then 'aaaaaaaa-0000-4000-8000-000000000007'   -- the shared house login
    when 'spare'     then 'aaaaaaaa-0000-4000-8000-000000000008'   -- an account nobody linked
    when 'H1'        then 'bbbbbbbb-0000-4000-8000-000000000001'   -- our household
    when 'H2'        then 'bbbbbbbb-0000-4000-8000-000000000002'   -- outsider's household
    when 'D_OK'      then '99999999-0000-4000-8000-000000000001'   -- house phone sessions
    when 'D_REVOKED' then '99999999-0000-4000-8000-000000000002'
    when 'D_NEW'     then '99999999-0000-4000-8000-000000000003'
    when 'TPL'       then 'eeeeeeee-0000-4000-8000-000000000001'
    when 'KITCHEN'   then 'cccccccc-0000-4000-8000-000000000001'   -- H1 shared room
    when 'BENCH'     then 'cccccccc-0000-4000-8000-000000000002'   -- item in KITCHEN
    when 'R_MEMBER'  then 'cccccccc-0000-4000-8000-000000000003'   -- member's private room
    when 'BED'       then 'cccccccc-0000-4000-8000-000000000004'   -- item in R_MEMBER
    when 'R_OWNER'   then 'cccccccc-0000-4000-8000-000000000005'   -- owner's private room
    when 'R_BATH'    then 'cccccccc-0000-4000-8000-000000000006'   -- private, member + owner
    when 'R_EMPTY'   then 'cccccccc-0000-4000-8000-000000000007'   -- private, nobody in it yet
    when 'A_H2'      then 'cccccccc-0000-4000-8000-000000000008'
    when 'K_KITCHEN' then 'dddddddd-0000-4000-8000-000000000001'
    when 'K_BENCH'   then 'dddddddd-0000-4000-8000-000000000002'
    when 'K_MEMBER'  then 'dddddddd-0000-4000-8000-000000000003'
    when 'K_BED'     then 'dddddddd-0000-4000-8000-000000000004'
    when 'K_OWNER'   then 'dddddddd-0000-4000-8000-000000000005'
    when 'K_H2'      then 'dddddddd-0000-4000-8000-000000000006'
    when 'C_KITCHEN' then 'ffffffff-0000-4000-8000-000000000001'   -- member completed K_KITCHEN
    when 'C_MEMBER'  then 'ffffffff-0000-4000-8000-000000000002'   -- member completed K_MEMBER
  end)::uuid;
$$;

-- Switch to a test user for the following statements (as PostgREST would for a request).
-- 'house@D_OK' = the house login on phone (session) D_OK. 'db' = back to the database admin.
create function tests.act_as(who text) returns void language plpgsql as $$
declare usr text := split_part(who, '@', 1); sess text := nullif(split_part(who, '@', 2), '');
begin
  perform set_config('role', 'none', true);
  if who = 'db' then
    perform set_config('request.jwt.claims', '', true);
  elsif who = 'anon' then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('role', 'anon', true);
  else
    if tests.id(usr) is null then raise exception 'unknown test user %', usr; end if;
    perform set_config('request.jwt.claims',
      json_build_object('sub', tests.id(usr), 'role', 'authenticated',
                        'session_id', coalesce(tests.id(sess), gen_random_uuid()))::text, true);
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
from unnest(array['owner','admin','member','outsider','newbie','pending','house','spare']) k;

insert into public.households (id, name, created_by, house_user_id) values
  (tests.id('H1'), 'Test house', tests.id('owner'), tests.id('house')),
  (tests.id('H2'), 'Other house', tests.id('outsider'), null);

insert into public.household_members (household_id, user_id, role, status, display_name) values
  (tests.id('H1'), tests.id('owner'),    'owner',  'active',  'Owner'),
  (tests.id('H1'), tests.id('admin'),    'admin',  'active',  'Admin'),
  (tests.id('H1'), tests.id('member'),   'member', 'active',  'Member'),
  (tests.id('H1'), tests.id('pending'),  'member', 'pending', 'Pending'),
  (tests.id('H2'), tests.id('outsider'), 'owner',  'active',  'Outsider');

insert into public.invites (code, household_id, created_by, expires_at, used_by, used_at) values
  ('test-valid',   tests.id('H1'), tests.id('owner'), now() + interval '7 days', null, null),
  ('test-expired', tests.id('H1'), tests.id('owner'), now() - interval '1 day',  null, null),
  ('test-used',    tests.id('H1'), tests.id('owner'), now() + interval '7 days', tests.id('admin'), now());

insert into public.house_devices (session_id, household_id, label, revoked_at) values
  (tests.id('D_OK'),      tests.id('H1'), 'Fridge tablet', null),
  (tests.id('D_REVOKED'), tests.id('H1'), 'Old phone', now());

insert into public.templates (id, household_id, created_by, name, tasks) values
  (tests.id('TPL'), tests.id('H1'), tests.id('owner'), 'Kitchen', '[{"name":"Wipe bench","every":1,"unit":"day"}]');

insert into public.areas (id, household_id, created_by, kind, parent_id, name, access, walls) values
  (tests.id('KITCHEN'),  tests.id('H1'), tests.id('owner'),    'room', null, 'Kitchen',     'house',   null),
  (tests.id('R_MEMBER'), tests.id('H1'), tests.id('owner'),    'room', null, 'Member room', 'private', '[[0,0],[3,0],[3,3]]'),
  (tests.id('R_OWNER'),  tests.id('H1'), tests.id('owner'),    'room', null, 'Owner room',  'private', null),
  (tests.id('R_BATH'),   tests.id('H1'), tests.id('owner'),    'room', null, 'Bathroom',    'private', null),
  (tests.id('R_EMPTY'),  tests.id('H1'), tests.id('owner'),    'room', null, 'Spare',       'private', null),
  (tests.id('A_H2'),     tests.id('H2'), tests.id('outsider'), 'room', null, 'Their room',  'house',   null);
insert into public.areas (id, household_id, created_by, kind, parent_id, name, geo) values
  (tests.id('BENCH'), tests.id('H1'), tests.id('owner'),  'item', tests.id('KITCHEN'),  'Bench', '{"type":"bench","x":0,"y":0,"w":2.4,"h":0.6,"rot":0}'),
  (tests.id('BED'),   tests.id('H1'), tests.id('member'), 'item', tests.id('R_MEMBER'), 'Bed',   '{"type":"bed","x":1,"y":1,"w":1.5,"h":2,"rot":0}');

insert into public.area_members (area_id, household_id, user_id) values
  (tests.id('R_MEMBER'), tests.id('H1'), tests.id('member')),
  (tests.id('R_OWNER'),  tests.id('H1'), tests.id('owner')),
  (tests.id('R_BATH'),   tests.id('H1'), tests.id('member')),
  (tests.id('R_BATH'),   tests.id('H1'), tests.id('owner'));

insert into public.plan_shapes (area_id, household_id, label, pts) values
  (tests.id('KITCHEN'),  tests.id('H1'), 'Kitchen',  '[[0,0],[4,0],[4,3],[0,3]]'),
  (tests.id('R_MEMBER'), tests.id('H1'), 'Bedroom',  '[[4,0],[7,0],[7,3],[4,3]]'),
  (tests.id('R_OWNER'),  tests.id('H1'), 'Bedroom',  '[[0,3],[4,3],[4,6],[0,6]]'),
  (tests.id('R_BATH'),   tests.id('H1'), 'Bathroom', '[[4,3],[7,3],[7,6],[4,6]]'),
  (tests.id('R_EMPTY'),  tests.id('H1'), 'Spare',    '[[7,0],[9,0],[9,3],[7,3]]'),
  (tests.id('A_H2'),     tests.id('H2'), 'Theirs',   '[[0,0],[1,0],[1,1]]');

insert into public.tasks (id, household_id, created_by, area_id, name, every, unit) values
  (tests.id('K_KITCHEN'), tests.id('H1'), tests.id('owner'),    tests.id('KITCHEN'),  'Mop floor',     1, 'week'),
  (tests.id('K_BENCH'),   tests.id('H1'), tests.id('owner'),    tests.id('BENCH'),    'Wipe bench',    1, 'day'),
  (tests.id('K_MEMBER'),  tests.id('H1'), tests.id('member'),   tests.id('R_MEMBER'), 'Vacuum',        1, 'week'),
  (tests.id('K_BED'),     tests.id('H1'), tests.id('member'),   tests.id('BED'),      'Change sheets', 1, 'week'),
  (tests.id('K_OWNER'),   tests.id('H1'), tests.id('owner'),    tests.id('R_OWNER'),  'Dust',          1, 'week'),
  (tests.id('K_H2'),      tests.id('H2'), tests.id('outsider'), tests.id('A_H2'),     'Theirs',        1, 'week');

insert into public.task_completions (id, household_id, task_id, done_by) values
  (tests.id('C_KITCHEN'), tests.id('H1'), tests.id('K_KITCHEN'), tests.id('member')),
  (tests.id('C_MEMBER'),  tests.id('H1'), tests.id('K_MEMBER'),  tests.id('member'));

-- Statement builders used below.
create function tests.ins_task(area text) returns text language sql as $$
  select format($f$insert into public.tasks (household_id, area_id, name, every, unit) values (%L, %L, 'T', 1, 'week')$f$,
                tests.id('H1'), tests.id(area));
$$;
create function tests.ins_item(room text) returns text language sql as $$
  select format($f$insert into public.areas (household_id, kind, parent_id, name) values (%L, 'item', %L, 'Chair')$f$,
                tests.id('H1'), tests.id(room));
$$;
create function tests.ins_done(task text) returns text language sql as $$
  select format($f$insert into public.task_completions (household_id, task_id) values (%L, %L)$f$, tests.id('H1'), tests.id(task));
$$;
create function tests.ins_member(room text, who text) returns text language sql as $$
  select format($f$insert into public.area_members (area_id, household_id, user_id) values (%L, %L, %L)$f$,
                tests.id(room), tests.id('H1'), tests.id(who));
$$;
grant execute on all functions in schema tests to anon, authenticated;

-- ======================================================================
select tests.act_as('anon');
select tests.refused('anon: cannot read households', $q$select * from public.households$q$);
select tests.refused('anon: cannot read members', $q$select * from public.household_members$q$);
select tests.refused('anon: cannot read areas', $q$select * from public.areas$q$);
select tests.refused('anon: cannot read plan', $q$select * from public.plan_shapes$q$);
select tests.refused('anon: cannot read tasks', $q$select * from public.tasks$q$);
select tests.refused('anon: cannot insert a task',     tests.ins_task('KITCHEN'));
select tests.refused('anon: cannot redeem an invite',  $q$select public.join_household('test-valid')$q$);
select tests.refused('anon: cannot register a phone',  $q$select public.register_house_device('x')$q$);

-- ======================================================================
select tests.act_as('outsider');
select tests.sees('outsider: sees only their own household', $q$select * from public.households$q$, 1);
select tests.sees('outsider: sees only their own area',       $q$select * from public.areas$q$, 1);
select tests.sees('outsider: sees only their own plan',       $q$select * from public.plan_shapes$q$, 1);
select tests.sees('outsider: sees only their own task',       $q$select * from public.tasks$q$, 1);
select tests.sees('outsider: no H1 members',  $q$select * from public.household_members where household_id = tests.id('H1')$q$, 0);
select tests.changes('outsider: cannot rename an H1 room',    $q$update public.areas set name = 'x' where id = tests.id('KITCHEN')$q$, 0);
select tests.refused('outsider: cannot add a task in H1',     tests.ins_task('KITCHEN'));
select tests.refused('outsider: cannot add furniture in H1',  tests.ins_item('KITCHEN'));
select tests.refused('outsider: cannot add an H1 plan shape',
  $q$insert into public.plan_shapes (area_id, household_id, label, pts) values (tests.id('BENCH'), tests.id('H1'), 'x', '[[0,0],[1,0],[1,1]]')$q$);
select tests.refused('outsider: cannot register as the house phone', $q$select public.register_house_device('x')$q$);
select tests.refused('outsider: cannot approve H1 members',  $q$select public.approve_member(tests.id('H1'), tests.id('pending'))$q$);

-- ======================================================================
select tests.act_as('pending');
select tests.sees('pending: sees their own membership', $q$select * from public.household_members$q$, 1);
select tests.sees('pending: no household yet',          $q$select * from public.households$q$, 0);
select tests.sees('pending: no areas yet',              $q$select * from public.areas$q$, 0);
select tests.sees('pending: no plan yet',               $q$select * from public.plan_shapes$q$, 0);
select tests.sees('pending: no tasks yet',              $q$select * from public.tasks$q$, 0);
select tests.refused('pending: cannot add a task',      tests.ins_task('KITCHEN'));
select tests.refused('pending: cannot approve themselves', $q$select public.approve_member(tests.id('H1'), tests.id('pending'))$q$);

-- ======================================================================
select tests.act_as('member');
select tests.sees('member: sees the household',         $q$select * from public.households$q$, 1);
select tests.sees('member: sees kitchen, bench, own room, bed, shared bathroom',  $q$select * from public.areas$q$, 5);
select tests.sees('member: does not see the owner''s private room', $q$select * from public.areas where id = tests.id('R_OWNER')$q$, 0);
select tests.sees('member: does not see an empty private room',     $q$select * from public.areas where id = tests.id('R_EMPTY')$q$, 0);
select tests.sees('member: sees every outline on the house plan',  $q$select * from public.plan_shapes$q$, 5);
select tests.sees('member: sees chores in shared and own rooms',    $q$select * from public.tasks$q$, 4);
select tests.sees('member: does not see the owner''s private chores', $q$select * from public.tasks where id = tests.id('K_OWNER')$q$, 0);
select tests.sees('member: sees housemates (not the other house)',  $q$select * from public.household_members$q$, 4);
select tests.sees('member: sees the lists of rooms they are in',    $q$select * from public.area_members$q$, 3);
select tests.sees('member: no house phones',                        $q$select * from public.house_devices$q$, 0);
select tests.sees('member: no invites',                             $q$select * from public.invites$q$, 0);
select tests.changes('member: can rename the kitchen',     $q$update public.areas set name = 'Kitchen!' where id = tests.id('KITCHEN')$q$, 1);
select tests.changes('member: can edit own room walls',    $q$update public.areas set walls = '[[0,0],[2,0],[2,2]]' where id = tests.id('R_MEMBER')$q$, 1);
select tests.changes('member: cannot edit the owner''s room', $q$update public.areas set walls = '[[0,0],[2,0],[2,2]]' where id = tests.id('R_OWNER')$q$, 0);
select tests.refused('member: cannot set access directly', $q$update public.areas set access = 'house' where id = tests.id('R_MEMBER')$q$);
select tests.changes('member: can move the bed',           $q$update public.areas set geo = '{"type":"bed","x":2,"y":1,"w":1.5,"h":2,"rot":90}' where id = tests.id('BED')$q$, 1);
select tests.refused('member: cannot move the bed into the owner''s room', $q$update public.areas set parent_id = tests.id('R_OWNER') where id = tests.id('BED')$q$);
select tests.changes('member: can add furniture to own room',    tests.ins_item('R_MEMBER'), 1);
select tests.changes('member: can add furniture to the kitchen', tests.ins_item('KITCHEN'), 1);
select tests.refused('member: cannot add furniture to the owner''s room', tests.ins_item('R_OWNER'));
select tests.refused('member: cannot add a room (admins only)',
  $q$insert into public.areas (household_id, kind, name) values (tests.id('H1'), 'room', 'New')$q$);
select tests.changes('member: can add a chore in own room', tests.ins_task('R_MEMBER'), 1);
select tests.changes('member: can add a chore on the bed',  tests.ins_task('BED'), 1);
select tests.refused('member: cannot add a chore in the owner''s room', tests.ins_task('R_OWNER'));
select tests.refused('member: cannot assign a chore to an outsider',
  format($f$insert into public.tasks (household_id, area_id, name, every, unit, assignee_id) values (%L, %L, 'T', 1, 'week', %L)$f$,
         tests.id('H1'), tests.id('KITCHEN'), tests.id('outsider')));
select tests.refused('member: cannot assign a chore to a pending member',
  format($f$insert into public.tasks (household_id, area_id, name, every, unit, assignee_id) values (%L, %L, 'T', 1, 'week', %L)$f$,
         tests.id('H1'), tests.id('KITCHEN'), tests.id('pending')));
select tests.changes('member: can tick off a kitchen chore',       tests.ins_done('K_KITCHEN'), 1);
select tests.refused('member: cannot tick off the owner''s chore', tests.ins_done('K_OWNER'));
select tests.changes('member: cannot change a plan outline',
  $q$update public.plan_shapes set label = 'x' where area_id = tests.id('KITCHEN')$q$, 0);
select tests.refused('member: cannot add a plan outline',
  $q$insert into public.plan_shapes (area_id, household_id, label, pts) values (tests.id('BENCH'), tests.id('H1'), 'x', '[[0,0],[1,0],[1,1]]')$q$);
select tests.changes('member: can let a housemate into own room',     tests.ins_member('R_MEMBER', 'admin'), 1);
select tests.refused('member: cannot put themselves in the owner''s room', tests.ins_member('R_OWNER', 'member'));
select tests.refused('member: cannot fill an empty room (admins only)', tests.ins_member('R_EMPTY', 'member'));
select tests.changes('member: cannot remove the owner from the bathroom',
  $q$delete from public.area_members where area_id = tests.id('R_BATH') and user_id = tests.id('owner')$q$, 0);
select tests.apply('member: can share own room with the house', $q$select public.set_area_access(tests.id('R_MEMBER'), 'house')$q$);
select tests.act_as('admin');
select tests.sees('admin: sees the member room once it is shared', $q$select * from public.areas where id = tests.id('R_MEMBER')$q$, 1);
select tests.act_as('db');
update public.areas set access = 'private' where id = tests.id('R_MEMBER');
select tests.act_as('member');
select tests.refused('member: cannot make a shared room private', $q$select public.set_area_access(tests.id('KITCHEN'), 'private')$q$);
select tests.refused('member: cannot approve members',     $q$select public.approve_member(tests.id('H1'), tests.id('pending'))$q$);
select tests.refused('member: cannot set the house login', $q$select public.set_house_account(tests.id('H1'), 'spare@test.invalid')$q$);
select tests.refused('member: cannot sign out house phones', $q$select public.revoke_house_device(tests.id('D_OK'))$q$);
select tests.refused('member: cannot register as a house phone', $q$select public.register_house_device('x')$q$);
select tests.changes('member: can change own display name',
  $q$update public.household_members set display_name = 'M' where user_id = tests.id('member')$q$, 1);
select tests.refused('member: cannot make themselves admin',
  $q$update public.household_members set role = 'admin' where user_id = tests.id('member')$q$);
select tests.changes('member: cannot delete the kitchen',  $q$delete from public.areas where id = tests.id('KITCHEN')$q$, 0);
select tests.changes('member: can delete the bed',         $q$delete from public.areas where id = tests.id('BED')$q$, 1);

-- ======================================================================
select tests.act_as('admin');   -- an admin who is in no private room
select tests.sees('admin: sees only shared areas',          $q$select * from public.areas$q$, 2);
select tests.sees('admin: sees every outline',              $q$select * from public.plan_shapes$q$, 5);
select tests.sees('admin: sees only shared chores',         $q$select * from public.tasks$q$, 2);
select tests.sees('admin: cannot read private completions', $q$select * from public.task_completions where id = tests.id('C_MEMBER')$q$, 0);
select tests.sees('admin: sees every room''s member list',  $q$select * from public.area_members$q$, 4);
select tests.sees('admin: sees the house phones',           $q$select * from public.house_devices$q$, 2);
select tests.sees('admin: sees invites',                    $q$select * from public.invites$q$, 3);
select tests.refused('admin: cannot put themselves in someone''s room', tests.ins_member('R_MEMBER', 'admin'));
select tests.refused('admin: cannot open up someone''s private room', $q$select public.set_area_access(tests.id('R_MEMBER'), 'house')$q$);
select tests.changes('admin: cannot edit a private room',  $q$update public.areas set walls = '[[0,0],[1,0],[1,1]]' where id = tests.id('R_MEMBER')$q$, 0);
select tests.changes('admin: cannot delete a private room', $q$delete from public.areas where id = tests.id('R_MEMBER')$q$, 0);
select tests.changes('admin: can put someone in an empty room', tests.ins_member('R_EMPTY', 'member'), 1);
select tests.refused('admin: cannot put a pending member in a room', tests.ins_member('R_EMPTY', 'pending'));
select tests.apply('admin: can make the kitchen private',   $q$select public.set_area_access(tests.id('KITCHEN'), 'private')$q$);
select tests.sees('admin: then no longer sees the kitchen', $q$select * from public.areas where id = tests.id('KITCHEN')$q$, 0);
select tests.act_as('db');
update public.areas set access = 'house' where id = tests.id('KITCHEN');
select tests.act_as('admin');
select tests.changes('admin: can add a room',
  $q$insert into public.areas (household_id, kind, name) values (tests.id('H1'), 'room', 'Office')$q$, 1);
select tests.changes('admin: can change a plan outline',
  $q$update public.plan_shapes set label = 'Bedroom 2' where area_id = tests.id('R_MEMBER')$q$, 1);
select tests.changes('admin: can rename the household', $q$update public.households set name = 'Home' where id = tests.id('H1')$q$, 1);
select tests.changes('admin: cannot delete the household (owner only)', $q$delete from public.households where id = tests.id('H1')$q$, 0);
select tests.changes('admin: can create an invite',
  $q$insert into public.invites (household_id, expires_at) values (tests.id('H1'), now() + interval '3 days')$q$, 1);
select tests.refused('admin: invite cannot last over 30 days',
  $q$insert into public.invites (household_id, expires_at) values (tests.id('H1'), now() + interval '60 days')$q$);
select tests.refused('admin: cannot set roles (owner only)', $q$select public.set_member_role(tests.id('H1'), tests.id('member'), 'admin')$q$);
select tests.refused('admin: cannot make a housemate the house login', $q$select public.set_house_account(tests.id('H1'), 'member@test.invalid')$q$);
select tests.refused('admin: unknown email for the house login',      $q$select public.set_house_account(tests.id('H1'), 'nobody@test.invalid')$q$);
select tests.changes('admin: cannot remove the owner', $q$delete from public.household_members where user_id = tests.id('owner')$q$, 0);

-- ======================================================================
select tests.act_as('owner');
select tests.sees('owner: sees kitchen, own room and bathroom, not the member''s room',
  $q$select * from public.areas where kind = 'room'$q$, 3);
select tests.sees('owner: cannot read the member''s chores', $q$select * from public.tasks where id = tests.id('K_MEMBER')$q$, 0);
select tests.changes('owner: can make the admin a member',   $q$select public.set_member_role(tests.id('H1'), tests.id('admin'), 'member')$q$, 1);
select tests.refused('owner: cannot hand out the owner role', $q$select public.set_member_role(tests.id('H1'), tests.id('member'), 'owner')$q$);

-- ======================================================================
select tests.act_as('house@D_OK');      -- registered house phone
select tests.sees('house phone: sees the household',       $q$select * from public.households$q$, 1);
select tests.sees('house phone: sees shared areas only',   $q$select * from public.areas$q$, 2);
select tests.sees('house phone: sees every outline',       $q$select * from public.plan_shapes$q$, 5);
select tests.sees('house phone: sees shared chores only',  $q$select * from public.tasks$q$, 2);
select tests.sees('house phone: sees who lives there',     $q$select * from public.household_members$q$, 4);
select tests.sees('house phone: sees its own device row',  $q$select * from public.house_devices$q$, 1);
select tests.sees('house phone: no templates',             $q$select * from public.templates$q$, 0);
select tests.refused('house phone: cannot tick off chores', tests.ins_done('K_KITCHEN'));
select tests.refused('house phone: cannot add chores',      tests.ins_task('KITCHEN'));
select tests.refused('house phone: cannot add furniture',   tests.ins_item('KITCHEN'));
select tests.changes('house phone: cannot rename rooms',    $q$update public.areas set name = 'x' where id = tests.id('KITCHEN')$q$, 0);
select tests.changes('house phone: cannot edit chores',     $q$update public.tasks set name = 'x' where id = tests.id('K_KITCHEN')$q$, 0);
select tests.changes('house phone: cannot change the plan', $q$update public.plan_shapes set label = 'x'$q$, 0);
select tests.refused('house phone: cannot join as a housemate', $q$select public.join_household('test-valid')$q$);
select tests.refused('house phone: cannot create a household',  $q$select public.create_household('Mine')$q$);
select tests.apply('house phone: re-registering just refreshes it', $q$select public.register_house_device('Fridge tablet')$q$);

select tests.act_as('house@D_REVOKED'); -- signed out by the admin
select tests.sees('revoked phone: sees no household',      $q$select * from public.households$q$, 0);
select tests.sees('revoked phone: sees no areas',          $q$select * from public.areas$q$, 0);
select tests.sees('revoked phone: sees no plan',           $q$select * from public.plan_shapes$q$, 0);
select tests.refused('revoked phone: cannot register again', $q$select public.register_house_device('Old phone')$q$);

select tests.act_as('house@D_NEW');     -- signed in, not registered yet
select tests.sees('new phone: sees nothing before registering', $q$select * from public.areas$q$, 0);
select tests.apply('new phone: registers',                  $q$select public.register_house_device('Tablet')$q$);
select tests.sees('new phone: sees shared areas after registering', $q$select * from public.areas$q$, 2);

select tests.act_as('admin');
select tests.sees('admin: sees the newly registered phone', $q$select * from public.house_devices where session_id = tests.id('D_NEW')$q$, 1);
select tests.apply('admin: signs out the new phone',        $q$select public.revoke_house_device(tests.id('D_NEW'))$q$);
select tests.act_as('house@D_NEW');
select tests.sees('new phone: sees nothing once signed out', $q$select * from public.areas$q$, 0);
select tests.act_as('admin');
select tests.apply('admin: signs out every house phone',    $q$select public.revoke_all_house_devices(tests.id('H1'))$q$);
select tests.act_as('house@D_OK');
select tests.sees('house phone: sees nothing after sign-out-all', $q$select * from public.areas$q$, 0);

select tests.act_as('spare');           -- an account nobody linked
select tests.sees('unlinked account: sees nothing',         $q$select * from public.areas$q$, 0);
select tests.refused('unlinked account: cannot register a phone', $q$select public.register_house_device('x')$q$);
select tests.act_as('admin');
select tests.apply('admin: can make a spare account the house login', $q$select public.set_house_account(tests.id('H1'), 'spare@test.invalid')$q$);

-- ======================================================================
-- Joining: invite -> pending -> approved.
select tests.act_as('newbie');
select tests.refused('newbie: expired invite refused',     $q$select public.join_household('test-expired')$q$);
select tests.refused('newbie: used invite refused',        $q$select public.join_household('test-used')$q$);
select tests.apply('newbie: joins with a valid invite',    $q$select public.join_household('test-valid')$q$);
select tests.sees('newbie: is pending',
  $q$select * from public.household_members where user_id = tests.id('newbie') and status = 'pending'$q$, 1);
select tests.sees('newbie: sees nothing while pending',    $q$select * from public.areas$q$, 0);
select tests.act_as('outsider');
select tests.refused('outsider: an invite works only once', $q$select public.join_household('test-valid')$q$);
select tests.act_as('admin');
select tests.apply('admin: approves newbie',               $q$select public.approve_member(tests.id('H1'), tests.id('newbie'))$q$);
select tests.act_as('newbie');
select tests.sees('newbie: sees shared areas once approved', $q$select * from public.areas$q$, 2);
select tests.sees('newbie: sees no private rooms',         $q$select * from public.areas where access = 'private'$q$, 0);

-- ======================================================================
-- Leaving a private room: when the last person leaves, what was inside is deleted.
select tests.act_as('member');
select tests.apply('member: leaves own room', $q$delete from public.area_members where area_id = tests.id('R_MEMBER') and user_id = tests.id('member')$q$);
select tests.act_as('db');
select tests.sees('emptied room: its furniture is gone', $q$select * from public.areas where parent_id = tests.id('R_MEMBER')$q$, 0);
select tests.sees('emptied room: its chores are gone',
  $q$select * from public.tasks where id in (tests.id('K_MEMBER'), tests.id('K_BED'))$q$, 0);
select tests.sees('emptied room: its walls are reset',   $q$select * from public.areas where id = tests.id('R_MEMBER') and walls is null$q$, 1);
select tests.sees('emptied room: its outline stays',     $q$select * from public.plan_shapes where area_id = tests.id('R_MEMBER')$q$, 1);
select tests.act_as('member');
select tests.apply('member: leaves the bathroom', $q$delete from public.area_members where area_id = tests.id('R_BATH') and user_id = tests.id('member')$q$);
select tests.act_as('owner');
select tests.sees('owner: still in the bathroom', $q$select * from public.areas where id = tests.id('R_BATH')$q$, 1);
select tests.act_as('admin');
select tests.changes('admin: removes a member from the house', $q$delete from public.household_members where user_id = tests.id('member')$q$, 1);
select tests.act_as('db');
select tests.sees('removed member: off every room list', $q$select * from public.area_members where user_id = tests.id('member')$q$, 0);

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
