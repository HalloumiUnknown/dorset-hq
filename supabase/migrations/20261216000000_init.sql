-- Dorset HQ database: households, logins and per-room privacy. Postgres 15+ on Supabase.
-- Applied to the real project by .github/workflows/deploy-db.yml when merged to main; every change
-- is tested first in CI against a throwaway local database (supabase/tests/rls.test.sql).
--
-- Who sees what
--   * Members (approved housemates, each with their own login) see the house plan, every shared
--     ("house") room, and the private rooms they are listed in (area_members). Nobody else sees a
--     private room's contents: not the admin, not the owner. Its outline on the house plan is public.
--   * The house login is one shared account (households.house_user_id). Each phone that signs in
--     with it must register (register_house_device) and is listed for the admin, who can revoke any
--     phone, or all of them. A registered, unrevoked phone may VIEW the house plan and shared rooms.
--     It can never change anything and never sees private rooms.
--   * New housemates join with a single-use invite code and wait as 'pending' until an admin
--     approves them. Pending members see nothing but their own membership.
--   * Anonymous (logged-out) users get nothing at all.
--
-- Enforcement has two layers:
--   1. Privileges (GRANT): which columns a signed-in user may write at all. Ids, household ids,
--      access levels, roles and statuses are not directly writable; the functions below change them.
--   2. Row Level Security: which rows they may read and write.
-- Client note: write new rows with INSERT (without RETURNING for rows you may not be able to read
-- back) and existing rows with UPDATE. An upsert needs UPDATE on every column it sends.

create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  house_user_id uuid unique references auth.users(id) on delete set null,   -- the shared house login
  created_at timestamptz not null default now()
);

create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member')),
  status text not null default 'pending' check (status in ('pending','active')),
  display_name text check (char_length(display_name) between 1 and 60),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
create unique index household_one_owner on public.household_members (household_id) where role = 'owner';

create table public.invites (
  code text primary key default encode(extensions.gen_random_bytes(12), 'hex'),  -- 96 random bits
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references auth.users(id) on delete set null,
  used_at timestamptz
);

-- Phones signed in with the house login. session_id is the Supabase session (JWT claim session_id).
create table public.house_devices (
  session_id uuid primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 60),
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  revoked_at timestamptz
);

create table public.templates (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  -- [{ "name": text, "every": int, "unit": "day"|"week"|"month"|"year" }, ...]
  tasks jsonb not null default '[]'
    check (case when jsonb_typeof(tasks) = 'array' then jsonb_array_length(tasks) <= 50 else false end)
    check (pg_column_size(tasks) <= 20000),
  created_at timestamptz not null default now(),
  unique (id, household_id)
);

-- Rooms (and outdoor areas) and the furniture in them. A piece of furniture (kind 'item') belongs
-- to a room (parent_id) and follows that room's privacy. walls: the room's own detailed shape for
-- the room view; geo: an item's { type, x, y, w, h, rot }.
create table public.areas (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  kind text not null check (kind in ('room','item')),
  parent_id uuid,
  name text not null check (char_length(name) between 1 and 80),
  access text not null default 'house' check (access in ('house','private')),
  template_id uuid,
  walls jsonb check (walls is null or (jsonb_typeof(walls) = 'array' and pg_column_size(walls) <= 8000)),
  geo jsonb check (geo is null or (jsonb_typeof(geo) = 'object' and pg_column_size(geo) <= 1000)),
  created_at timestamptz not null default now(),
  unique (id, household_id),
  check ((kind = 'item') = (parent_id is not null)),
  check (kind = 'room' or (walls is null and access = 'house')),
  -- composite FKs keep everything inside one household
  foreign key (parent_id, household_id) references public.areas(id, household_id) on delete cascade,
  foreign key (template_id, household_id) references public.templates(id, household_id) on delete set null (template_id)
);

-- Who may enter a private room.
create table public.area_members (
  area_id uuid not null,
  household_id uuid not null,
  user_id uuid not null,
  primary key (area_id, user_id),
  foreign key (area_id, household_id) references public.areas(id, household_id) on delete cascade,
  -- leaving the household removes you from its rooms
  foreign key (household_id, user_id) references public.household_members(household_id, user_id) on delete cascade
);

-- The house plan: one simple outline per room. Everyone in the house sees every outline (a private
-- room shows as locked); only admins change them. Editing inside a room never touches this.
create table public.plan_shapes (
  area_id uuid primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 80),
  pts jsonb not null check (jsonb_typeof(pts) = 'array' and jsonb_array_length(pts) between 3 and 64 and pg_column_size(pts) <= 8000),
  outdoor boolean not null default false,
  surface text check (surface in ('lawn','paving','pool')),
  sort int not null default 0,
  foreign key (area_id, household_id) references public.areas(id, household_id) on delete cascade
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  area_id uuid not null,
  name text not null check (char_length(name) between 1 and 120),
  every int not null check (every between 1 and 1000),
  unit text not null check (unit in ('day','week','month','year')),
  start date not null default current_date,
  last_done date,
  notes text not null default '' check (char_length(notes) <= 1000),
  minutes int check (minutes between 1 and 1440),
  assignee_id uuid references auth.users(id) on delete set null,
  rotate boolean not null default false,       -- rotate assignee among members on completion
  created_at timestamptz not null default now(),
  unique (id, household_id),
  foreign key (area_id, household_id) references public.areas(id, household_id) on delete cascade
);

create table public.task_completions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  task_id uuid not null,
  done_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  done_on date not null default current_date,
  created_at timestamptz not null default now(),
  foreign key (task_id, household_id) references public.tasks(id, household_id) on delete cascade
);

create index on public.household_members (user_id);
create index on public.invites (household_id);
create index on public.house_devices (household_id);
create index on public.templates (household_id);
create index on public.areas (household_id);
create index on public.areas (parent_id);
create index on public.area_members (user_id);
create index on public.area_members (household_id, user_id);
create index on public.plan_shapes (household_id);
create index on public.tasks (area_id, household_id);
create index on public.tasks (household_id);
create index on public.task_completions (task_id, household_id);

-- ---------- helper functions ----------
-- SECURITY DEFINER so policies can check membership without RLS recursing.
-- search_path = '' and fully qualified names so a caller can't shadow tables or functions.

-- An approved housemate (pending members are not members yet).
create or replace function public.is_member(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid() and m.status = 'active');
$$;

create or replace function public.is_admin(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid() and m.status = 'active'
                   and m.role in ('owner','admin'));
$$;

create or replace function public.is_owner(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid() and m.status = 'active' and m.role = 'owner');
$$;

-- Is uid an approved member of hid? Answers only for the caller's own households.
create or replace function public.is_member_user(hid uuid, uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_member(hid) and exists (select 1 from public.household_members m
                                           where m.household_id = hid and m.user_id = uid and m.status = 'active');
$$;

-- A phone signed in with the house login, registered and not revoked.
create or replace function public.is_viewer(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.households h
                 join public.house_devices d on d.household_id = h.id
                 where h.id = hid and h.house_user_id = auth.uid() and d.revoked_at is null
                   and d.session_id::text = (auth.jwt() ->> 'session_id'));
$$;

create or replace function public.can_view_house(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_member(hid) or public.is_viewer(hid);
$$;

-- The room an area belongs to (itself for a room, its parent for an item).
create or replace function public.room_of(aid uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(a.parent_id, a.id) from public.areas a where a.id = aid;
$$;

-- In a private room's member list?
create or replace function public.in_room(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.area_members m where m.area_id = public.room_of(aid) and m.user_id = auth.uid());
$$;

-- May the caller see this room or item (and its chores)?
create or replace function public.can_see_area(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.areas r
                 where r.id = public.room_of(aid)
                   and ((r.access = 'house' and public.can_view_house(r.household_id))
                        or (r.access = 'private' and public.is_member(r.household_id) and public.in_room(r.id))));
$$;

-- May the caller change this room or item (and its chores)? Viewers never may.
create or replace function public.can_edit_area(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.areas r
                 where r.id = public.room_of(aid) and public.is_member(r.household_id)
                   and (r.access = 'house' or public.in_room(r.id)));
$$;

-- May the caller let someone into private room aid? Someone already inside may; an admin may fill
-- a room nobody is in yet. (SECURITY DEFINER: the admin can't see the private room itself.)
create or replace function public.can_add_to_room(aid uuid, hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.areas a where a.id = aid and a.household_id = hid and a.kind = 'room')
     and (public.in_room(aid)
          or (public.is_admin(hid) and not exists (select 1 from public.area_members m where m.area_id = aid)));
$$;

-- ---------- actions (the only way to change roles, statuses, access and devices) ----------

-- Create a household and make the caller its owner, atomically.
create or replace function public.create_household(hname text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if exists (select 1 from public.households h where h.house_user_id = auth.uid()) then
    raise exception 'the house login cannot create households' using errcode = '42501';
  end if;
  insert into public.households (name, created_by) values (hname, auth.uid()) returning id into hid;
  insert into public.household_members (household_id, user_id, role, status) values (hid, auth.uid(), 'owner', 'active');
  return hid;
end $$;

-- Redeem an invite code: single use, unexpired. You join as 'pending' until an admin approves.
-- Joining a household you're already in is refused and does NOT use up the code.
create or replace function public.join_household(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare inv public.invites;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if exists (select 1 from public.households h where h.house_user_id = auth.uid()) then
    raise exception 'the house login cannot join as a housemate' using errcode = '42501';
  end if;
  select * into inv from public.invites where code = invite_code for update;
  if not found or inv.used_at is not null or inv.expires_at < now() then
    raise exception 'invalid or expired invite' using errcode = '22023';
  end if;
  if exists (select 1 from public.household_members m
             where m.household_id = inv.household_id and m.user_id = auth.uid()) then
    raise exception 'already a member of this household' using errcode = '22023';
  end if;
  insert into public.household_members (household_id, user_id, role, status)
    values (inv.household_id, auth.uid(), 'member', 'pending');
  update public.invites set used_by = auth.uid(), used_at = now() where code = invite_code;
  return inv.household_id;
end $$;

create or replace function public.approve_member(hid uuid, uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin(hid) then raise exception 'admins only' using errcode = '42501'; end if;
  update public.household_members set status = 'active' where household_id = hid and user_id = uid and status = 'pending';
  if not found then raise exception 'no pending member' using errcode = '22023'; end if;
end $$;

-- The owner makes members admins or takes it back.
create or replace function public.set_member_role(hid uuid, uid uuid, new_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner(hid) then raise exception 'owner only' using errcode = '42501'; end if;
  if new_role not in ('admin','member') then raise exception 'role must be admin or member' using errcode = '22023'; end if;
  update public.household_members set role = new_role
    where household_id = hid and user_id = uid and role <> 'owner' and status = 'active';
  if not found then raise exception 'no such member' using errcode = '22023'; end if;
end $$;

-- Choose which account is the shared house login (an account made in the Supabase dashboard
-- that is not a housemate). Changing it signs out every phone registered with the old one.
create or replace function public.set_house_account(hid uuid, account_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid;
begin
  if not public.is_admin(hid) then raise exception 'admins only' using errcode = '42501'; end if;
  select u.id into uid from auth.users u where lower(u.email) = lower(account_email);
  if uid is null then raise exception 'no account with that email' using errcode = '22023'; end if;
  if exists (select 1 from public.household_members m where m.user_id = uid) then
    raise exception 'that account is a housemate; use a separate account for the house login' using errcode = '22023';
  end if;
  update public.households set house_user_id = uid where id = hid;
  update public.house_devices set revoked_at = now() where household_id = hid and revoked_at is null;
end $$;

-- Called by a phone right after signing in with the house login. A revoked phone stays revoked
-- for that session; signing in again (new session) needs the house password.
create or replace function public.register_house_device(device_label text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare hid uuid; sid uuid;
begin
  select h.id into hid from public.households h where h.house_user_id = auth.uid();
  if hid is null then raise exception 'not the house login' using errcode = '42501'; end if;
  begin
    sid := (auth.jwt() ->> 'session_id')::uuid;
  exception when others then sid := null;
  end;
  if sid is null then raise exception 'no session' using errcode = '42501'; end if;
  if exists (select 1 from public.house_devices d where d.session_id = sid and d.revoked_at is not null) then
    raise exception 'this phone was signed out by the admin' using errcode = '42501';
  end if;
  insert into public.house_devices (session_id, household_id, label) values (sid, hid, device_label)
    on conflict (session_id) do update set last_seen = now(), label = excluded.label;
  return hid;
end $$;

create or replace function public.revoke_house_device(sid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  select d.household_id into hid from public.house_devices d where d.session_id = sid;
  if hid is null or not public.is_admin(hid) then raise exception 'admins only' using errcode = '42501'; end if;
  update public.house_devices set revoked_at = now() where session_id = sid and revoked_at is null;
end $$;

-- Sign out every house-login phone (do this when you change the house password).
create or replace function public.revoke_all_house_devices(hid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin(hid) then raise exception 'admins only' using errcode = '42501'; end if;
  update public.house_devices set revoked_at = now() where household_id = hid and revoked_at is null;
end $$;

-- Make a room shared or private. Admins may make a shared room private; only someone inside a
-- private room may open it up (so an admin can't expose a room they can't see).
create or replace function public.set_area_access(aid uuid, new_access text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.areas;
begin
  select * into r from public.areas where id = aid and kind = 'room';
  if not found then raise exception 'no such room' using errcode = '22023'; end if;
  if new_access = 'private' then
    if not public.is_admin(r.household_id) then raise exception 'admins only' using errcode = '42501'; end if;
  elsif new_access = 'house' then
    if not (public.is_member(r.household_id) and public.in_room(aid)) then
      raise exception 'only someone in this room can share it' using errcode = '42501';
    end if;
  else
    raise exception 'access must be house or private' using errcode = '22023';
  end if;
  update public.areas set access = new_access where id = aid;
end $$;

-- When the last person leaves a private room, what was inside goes with them: its furniture and
-- chores are deleted and its own walls reset. The outline on the house plan stays. This also means
-- an admin who later puts someone in the empty room can't read what the previous person kept there.
create or replace function public.clear_empty_room() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.area_members m where m.area_id = old.area_id)
     and exists (select 1 from public.areas a where a.id = old.area_id and a.access = 'private') then
    delete from public.areas where parent_id = old.area_id;
    delete from public.tasks where area_id = old.area_id;
    update public.areas set walls = null where id = old.area_id;
  end if;
  return null;
end $$;
create trigger area_members_clear_empty after delete on public.area_members
  for each row execute function public.clear_empty_room();

-- ---------- privileges ----------
-- Start from nothing, then grant exactly what the app needs. Anonymous users get nothing at all.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
-- Tables/functions added later (e.g. from the dashboard) also start with no access: fail closed.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

grant execute on function
  public.is_member(uuid), public.is_admin(uuid), public.is_owner(uuid), public.is_member_user(uuid, uuid),
  public.is_viewer(uuid), public.can_view_house(uuid), public.in_room(uuid),   -- room_of: internal only
  public.can_see_area(uuid), public.can_edit_area(uuid), public.can_add_to_room(uuid, uuid),
  public.create_household(text), public.join_household(text), public.approve_member(uuid, uuid),
  public.set_member_role(uuid, uuid, text), public.set_house_account(uuid, text),
  public.register_house_device(text), public.revoke_house_device(uuid), public.revoke_all_house_devices(uuid),
  public.set_area_access(uuid, text)
  to authenticated;

grant select, delete on public.households to authenticated;
grant update (name) on public.households to authenticated;

grant select, delete on public.household_members to authenticated;
grant update (display_name) on public.household_members to authenticated;

grant select, delete on public.invites to authenticated;
grant insert (household_id, expires_at) on public.invites to authenticated;   -- code is always random

grant select, delete on public.house_devices to authenticated;

grant select, delete on public.templates to authenticated;
grant insert (id, household_id, name, tasks) on public.templates to authenticated;
grant update (name, tasks) on public.templates to authenticated;

grant select, delete on public.areas to authenticated;
grant insert (id, household_id, kind, parent_id, name, access, template_id, walls, geo) on public.areas to authenticated;
grant update (parent_id, name, template_id, walls, geo) on public.areas to authenticated;   -- access: set_area_access()

grant select, delete on public.area_members to authenticated;
grant insert (area_id, household_id, user_id) on public.area_members to authenticated;

grant select, delete on public.plan_shapes to authenticated;
grant insert (area_id, household_id, label, pts, outdoor, surface, sort) on public.plan_shapes to authenticated;
grant update (label, pts, outdoor, surface, sort) on public.plan_shapes to authenticated;

grant select, delete on public.tasks to authenticated;
grant insert (id, household_id, area_id, name, every, unit, start, last_done, notes, minutes, assignee_id, rotate)
  on public.tasks to authenticated;
grant update (area_id, name, every, unit, start, last_done, notes, minutes, assignee_id, rotate)
  on public.tasks to authenticated;

grant select, delete on public.task_completions to authenticated;
grant insert (id, household_id, task_id, done_on) on public.task_completions to authenticated;  -- done_by is always you

-- ---------- row level security ----------
alter table public.households        enable row level security;
alter table public.household_members enable row level security;
alter table public.invites           enable row level security;
alter table public.house_devices     enable row level security;
alter table public.templates         enable row level security;
alter table public.areas             enable row level security;
alter table public.area_members      enable row level security;
alter table public.plan_shapes       enable row level security;
alter table public.tasks             enable row level security;
alter table public.task_completions  enable row level security;

-- households: members and house phones read; admins rename; owner deletes.
-- No INSERT policy or privilege: use create_household().
create policy hh_select on public.households for select to authenticated using (public.can_view_house(id));
create policy hh_update on public.households for update to authenticated
  using (public.is_admin(id)) with check (public.is_admin(id));
create policy hh_delete on public.households for delete to authenticated using (public.is_owner(id));

-- members: the house sees who lives there (for chore assignees); a pending member sees their own row.
-- Edit your own display name (the only updatable column). Leave yourself (not the owner); admins
-- remove members and turn down pending requests; the owner removes admins.
-- No INSERT policy or privilege: use create_household() / join_household().
create policy hm_select on public.household_members for select to authenticated
  using (user_id = auth.uid() or public.can_view_house(household_id));
create policy hm_update_self on public.household_members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy hm_delete on public.household_members for delete to authenticated
  using ((user_id = auth.uid() and role <> 'owner')
         or (role = 'member' and public.is_admin(household_id))
         or (role = 'admin' and public.is_owner(household_id)));

-- invites: admins manage them for their household; at most 30 days long.
-- No UPDATE policy or privilege: join_household() marks them used.
create policy inv_select on public.invites for select to authenticated using (public.is_admin(household_id));
create policy inv_insert on public.invites for insert to authenticated
  with check (public.is_admin(household_id) and created_by = auth.uid()
              and expires_at > now() and expires_at <= now() + interval '30 days');
create policy inv_delete on public.invites for delete to authenticated using (public.is_admin(household_id));

-- house phones: admins see and forget them; a phone sees its own row (to know it was signed out).
-- No INSERT or UPDATE policy or privilege: register_house_device() / revoke_*().
create policy dev_select on public.house_devices for select to authenticated
  using (public.is_admin(household_id) or session_id::text = (auth.jwt() ->> 'session_id'));
create policy dev_delete on public.house_devices for delete to authenticated using (public.is_admin(household_id));

-- templates: shared by the household's members; the creator or an admin deletes.
create policy templates_select on public.templates for select to authenticated using (public.is_member(household_id));
create policy templates_insert on public.templates for insert to authenticated
  with check (public.is_member(household_id) and created_by = auth.uid());
create policy templates_update on public.templates for update to authenticated
  using (public.is_member(household_id)) with check (public.is_member(household_id));
create policy templates_delete on public.templates for delete to authenticated
  using (public.is_member(household_id) and (created_by = auth.uid() or public.is_admin(household_id)));

-- areas: see / change what can_see_area / can_edit_area allow. New rooms are added by admins
-- (they belong on the house plan); furniture by anyone who may change the room it goes in.
-- Deleting a room needs an admin who can see it; furniture, anyone who may change it.
create policy areas_select on public.areas for select to authenticated using (public.can_see_area(id));
create policy areas_insert on public.areas for insert to authenticated
  with check (created_by = auth.uid() and (
    (kind = 'room' and public.is_admin(household_id))
    or (kind = 'item' and public.can_edit_area(parent_id))));
create policy areas_update on public.areas for update to authenticated
  using (public.can_edit_area(id))
  with check (public.can_edit_area(id) and (parent_id is null or public.can_edit_area(parent_id)));
create policy areas_delete on public.areas for delete to authenticated
  using ((kind = 'room' and public.is_admin(household_id) and public.can_see_area(id))
         or (kind = 'item' and public.can_edit_area(id)));

-- area_members: admins see every room's list (to manage it), others the lists they're on.
-- An admin fills an EMPTY private room; after that only people inside may add someone. Anyone may
-- take themselves out. (Removing someone from the house removes them from its rooms.)
create policy am_select on public.area_members for select to authenticated
  using (user_id = auth.uid() or public.is_admin(household_id) or (public.is_member(household_id) and public.in_room(area_id)));
create policy am_insert on public.area_members for insert to authenticated
  with check (public.is_member_user(household_id, user_id) and public.can_add_to_room(area_id, household_id));
create policy am_delete on public.area_members for delete to authenticated using (user_id = auth.uid());

-- plan outlines: the whole house sees them; admins change them.
create policy ps_select on public.plan_shapes for select to authenticated using (public.can_view_house(household_id));
create policy ps_insert on public.plan_shapes for insert to authenticated with check (public.is_admin(household_id));
create policy ps_update on public.plan_shapes for update to authenticated
  using (public.is_admin(household_id)) with check (public.is_admin(household_id));
create policy ps_delete on public.plan_shapes for delete to authenticated using (public.is_admin(household_id));

-- tasks: follow their room. An assignee must be an approved housemate who can see the room.
create policy tasks_select on public.tasks for select to authenticated using (public.can_see_area(area_id));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (created_by = auth.uid() and public.can_edit_area(area_id)
              and (assignee_id is null or public.is_member_user(household_id, assignee_id)));
create policy tasks_update on public.tasks for update to authenticated
  using (public.can_edit_area(area_id))
  with check (public.can_edit_area(area_id)
              and (assignee_id is null or public.is_member_user(household_id, assignee_id)));
create policy tasks_delete on public.tasks for delete to authenticated using (public.can_edit_area(area_id));

-- completions: visible with their task; you record your own (not as a house phone); immutable.
create policy comp_select on public.task_completions for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_completions.task_id));   -- tasks RLS applies
create policy comp_insert on public.task_completions for insert to authenticated
  with check (done_by = auth.uid()
              and exists (select 1 from public.tasks t
                          where t.id = task_completions.task_id and t.household_id = task_completions.household_id
                            and public.can_edit_area(t.area_id)));
create policy comp_delete on public.task_completions for delete to authenticated
  using (done_by = auth.uid() and public.is_member(household_id));
