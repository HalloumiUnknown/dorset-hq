-- Dorset HQ, simple version: personal tasks, weekly house jobs, a house calendar (guests and events
-- that need approval) and shopping lists. Two scopes only: Mine and House.
--
-- This replaces everything from the first version (floor plan, rooms, house login). It drops those
-- tables, including the house and its members, and builds the new schema from scratch.
-- Accounts (auth.users) are untouched.
--
-- Security model:
--   * Every table has RLS; anonymous users get nothing. Column grants limit what can be written:
--     owners and creators are always "you" (auth.uid() defaults, never sent by the app).
--   * "Mine" rows (tasks, shopping lists) are seen only by their owner, whether or not they're in a house.
--   * "House" rows are seen by approved (active) members of that house only.
--   * Joining needs a single-use invite code AND the owner's approval (join_household / approve_member).
--   * Removing a member detaches them: their private data stays theirs, their shared items stay with
--     the house credited to "former member" (owner set to null), and they lose all house access.
-- Client note: write new rows with INSERT (ids are made by the app, so a retry is harmless) and
-- existing rows with UPDATE (an upsert would need UPDATE on every column it sends).

-- ---------- drop the first version ----------
drop table if exists public.task_completions, public.tasks, public.plan_shapes, public.area_members, public.areas,
  public.templates, public.house_devices, public.invites, public.household_members, public.households cascade;
drop function if exists
  public.is_member(uuid), public.is_admin(uuid), public.is_owner(uuid), public.is_member_user(uuid, uuid),
  public.is_viewer(uuid), public.can_view_house(uuid), public.room_of(uuid), public.in_room(uuid),
  public.can_see_area(uuid), public.can_edit_area(uuid), public.can_add_to_room(uuid, uuid),
  public.create_household(text), public.join_household(text), public.approve_member(uuid, uuid),
  public.set_member_role(uuid, uuid, text), public.set_house_account(uuid, text), public.register_house_device(text),
  public.revoke_house_device(uuid), public.revoke_all_house_devices(uuid), public.set_area_access(uuid, text),
  public.clear_empty_room() cascade;

create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- role: 'owner' is the admin (one per house). status: 'pending' until the owner approves.
create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','member')),
  status text not null default 'pending' check (status in ('pending','active')),
  display_name text check (char_length(display_name) between 1 and 60),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
create unique index household_one_owner on public.household_members (household_id) where role = 'owner';
create unique index one_house_per_person on public.household_members (user_id);

create table public.invites (
  code text primary key default encode(extensions.gen_random_bytes(12), 'hex'),  -- 96 random bits
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references auth.users(id) on delete set null,
  used_at timestamptz
);

-- Personal repeating tasks. Private unless shared; a shared task is seen (not changed) by the house.
-- fixed = false: next due counts from last_done. fixed = true: a set schedule from start.
-- owner_id is null only for a shared task left behind by a former member.
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid default auth.uid() references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  every int not null default 1 check (every between 1 and 1000),
  unit text not null default 'week' check (unit in ('day','week','month','year')),
  fixed boolean not null default false,
  start date not null default current_date,
  last_done date,
  shared boolean not null default false,
  created_at timestamptz not null default now(),
  check (not shared or household_id is not null),
  check (owner_id is not null or shared)
);

-- The house's weekly jobs. variants: alternate weekly, e.g. ["Front","Back"]; counted from start_week (a Monday).
create table public.house_tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  variants jsonb not null default '[]'
    check (jsonb_typeof(variants) = 'array' and jsonb_array_length(variants) <= 8 and pg_column_size(variants) <= 2000),
  start_week date not null check (extract(isodow from start_week) = 1),
  created_at timestamptz not null default now(),
  unique (id, household_id)
);

-- Who said "I'll do it" for a job in a given week (week = that Monday).
create table public.house_claims (
  house_task_id uuid not null,
  week date not null check (extract(isodow from week) = 1),
  household_id uuid not null,
  user_id uuid default auth.uid() references auth.users(id) on delete set null,
  done boolean not null default false,
  claimed_at timestamptz not null default now(),
  primary key (house_task_id, week),
  foreign key (house_task_id, household_id) references public.house_tasks(id, household_id) on delete cascade
);

-- The house calendar. kind 'guest': a heads-up, no approval. kind 'event': needs a majority yes.
create table public.events (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  kind text not null check (kind in ('guest','event')),
  title text not null check (char_length(title) between 1 and 120),
  day date not null,
  note text not null default '' check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (id, household_id)
);

create table public.event_votes (
  event_id uuid not null,
  household_id uuid not null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  yes boolean not null,
  voted_at timestamptz not null default now(),
  primary key (event_id, user_id),
  foreign key (event_id, household_id) references public.events(id, household_id) on delete cascade
);

-- Shopping lists: private unless shared; a shared list can be used by the whole house.
create table public.shopping_lists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid default auth.uid() references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete set null,
  name text not null check (char_length(name) between 1 and 80),
  shared boolean not null default false,
  created_at timestamptz not null default now(),
  check (not shared or household_id is not null),
  check (owner_id is not null or shared)
);

create table public.shopping_items (
  id uuid primary key default gen_random_uuid(),
  list_id uuid not null references public.shopping_lists(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  done boolean not null default false,
  added_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index on public.invites (household_id);
create index on public.tasks (owner_id);
create index on public.tasks (household_id) where shared;
create index on public.house_tasks (household_id);
create index on public.house_claims (household_id, week);
create index on public.events (household_id, day);
create index on public.event_votes (household_id);
create index on public.shopping_lists (owner_id);
create index on public.shopping_lists (household_id) where shared;
create index on public.shopping_items (list_id);

-- ---------- helpers ----------
-- SECURITY DEFINER so policies can check membership without RLS recursing.
-- search_path = '' and fully qualified names so a caller can't shadow tables or functions.

-- An approved member of hid (pending people are not members yet).
create or replace function public.is_member(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid() and m.status = 'active');
$$;

-- The house admin.
create or replace function public.is_owner(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid() and m.status = 'active' and m.role = 'owner');
$$;

-- May the caller use this shopping list (it's theirs, or shared with their house)?
create or replace function public.can_use_list(lid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.shopping_lists l
                 where l.id = lid and (l.owner_id = auth.uid() or (l.shared and public.is_member(l.household_id))));
$$;

-- May the caller vote on this event (a big event in their house that someone else organised)?
create or replace function public.can_vote(eid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.events e
                 where e.id = eid and e.kind = 'event' and e.created_by is distinct from auth.uid()
                   and public.is_member(e.household_id));
$$;

-- An event's status, worked out in the database: approved once more than half of the current
-- members say yes (the organiser counts as a yes); declined once half or more say no.
-- Read it with select=*,status (a PostgREST computed field). Guests are just 'info'.
create or replace function public.status(e public.events) returns text
language sql stable security invoker set search_path = '' as $$
  with m as (select user_id from public.household_members where household_id = e.household_id and status = 'active'),
  v as (select v.yes from public.event_votes v join m on m.user_id = v.user_id
        where v.event_id = e.id and v.user_id is distinct from e.created_by),
  c as (select (select count(*) from m) as n,
               (select count(*) from v where yes) + (case when e.created_by in (select user_id from m) then 1 else 0 end) as y,
               (select count(*) from v where not yes) as no)
  select case when e.kind = 'guest' then 'info'
              when c.y * 2 > c.n then 'approved'
              when c.no * 2 >= c.n then 'declined'
              else 'pending' end
  from c;
$$;

-- ---------- actions ----------
-- Create a house and become its owner (admin). You can only be in one house.
create or replace function public.create_household(hname text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if exists (select 1 from public.household_members m where m.user_id = auth.uid()) then
    raise exception 'you are already in a house' using errcode = '22023';
  end if;
  insert into public.households (name, created_by) values (hname, auth.uid()) returning id into hid;
  insert into public.household_members (household_id, user_id, role, status) values (hid, auth.uid(), 'owner', 'active');
  return hid;
end $$;

-- Redeem an invite code: single use, unexpired. You join as 'pending' until the owner approves.
create or replace function public.join_household(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare inv public.invites;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into inv from public.invites where code = invite_code for update;
  if not found or inv.used_at is not null or inv.expires_at < now() then
    raise exception 'invalid or expired invite' using errcode = '22023';
  end if;
  if exists (select 1 from public.household_members m where m.user_id = auth.uid()) then
    raise exception 'you are already in a house' using errcode = '22023';
  end if;
  insert into public.household_members (household_id, user_id, role, status)
    values (inv.household_id, auth.uid(), 'member', 'pending');
  update public.invites set used_by = auth.uid(), used_at = now() where code = invite_code;
  return inv.household_id;
end $$;

create or replace function public.approve_member(hid uuid, uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner(hid) then raise exception 'only the house admin can approve' using errcode = '42501'; end if;
  update public.household_members set status = 'active' where household_id = hid and user_id = uid and status = 'pending';
  if not found then raise exception 'no pending member' using errcode = '22023'; end if;
end $$;

-- Leaving or being removed detaches a person: their shared tasks and lists stay with the house
-- credited to "former member", their open claims and their votes go. Private data stays theirs.
create or replace function public.detach_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks set owner_id = null where owner_id = old.user_id and household_id = old.household_id and shared;
  update public.shopping_lists set owner_id = null where owner_id = old.user_id and household_id = old.household_id and shared;
  update public.tasks set household_id = null where owner_id = old.user_id and household_id = old.household_id;
  update public.shopping_lists set household_id = null where owner_id = old.user_id and household_id = old.household_id;
  delete from public.house_claims where user_id = old.user_id and household_id = old.household_id and not done;
  delete from public.event_votes where user_id = old.user_id and household_id = old.household_id;
  return null;
end $$;
create trigger household_members_detach after delete on public.household_members
  for each row execute function public.detach_member();

-- Only the owner of a task or list may share it, unshare it, or move it to another house
-- (a housemate using a shared list may rename it and its items, nothing more). Changes made by
-- detach_member() (a trigger, so depth > 1) are allowed.
create or replace function public.guard_sharing() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.shared, new.household_id) is distinct from (old.shared, old.household_id)
     and old.owner_id is distinct from auth.uid() and auth.uid() is not null and pg_trigger_depth() = 1 then
    raise exception 'only the owner can change who sees this' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger tasks_guard_sharing before update on public.tasks for each row execute function public.guard_sharing();
create trigger lists_guard_sharing before update on public.shopping_lists for each row execute function public.guard_sharing();

-- ---------- privileges ----------
-- Start from nothing, then grant exactly what the app needs. Anonymous users get nothing at all.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

grant execute on function
  public.is_member(uuid), public.is_owner(uuid), public.can_use_list(uuid), public.can_vote(uuid),
  public.status(public.events),
  public.create_household(text), public.join_household(text), public.approve_member(uuid, uuid)
  to authenticated;

grant select, delete on public.households to authenticated;
grant update (name) on public.households to authenticated;

grant select, delete on public.household_members to authenticated;
grant update (display_name) on public.household_members to authenticated;

grant select, delete on public.invites to authenticated;
grant insert (household_id, expires_at) on public.invites to authenticated;   -- code is always random

grant select, delete on public.tasks to authenticated;
grant insert (id, household_id, title, every, unit, fixed, start, last_done, shared) on public.tasks to authenticated;
grant update (household_id, title, every, unit, fixed, start, last_done, shared) on public.tasks to authenticated;

grant select, delete on public.house_tasks to authenticated;
grant insert (id, household_id, title, variants, start_week) on public.house_tasks to authenticated;
grant update (title, variants) on public.house_tasks to authenticated;

grant select, delete on public.house_claims to authenticated;
grant insert (house_task_id, week, household_id) on public.house_claims to authenticated;   -- user_id is always you
grant update (done) on public.house_claims to authenticated;

grant select, delete on public.events to authenticated;
grant insert (id, household_id, kind, title, day, note) on public.events to authenticated;
grant update (title, note) on public.events to authenticated;

grant select, delete on public.event_votes to authenticated;
grant insert (event_id, household_id, yes) on public.event_votes to authenticated;
grant update (yes) on public.event_votes to authenticated;

grant select, delete on public.shopping_lists to authenticated;
grant insert (id, household_id, name, shared) on public.shopping_lists to authenticated;
grant update (household_id, name, shared) on public.shopping_lists to authenticated;

grant select, delete on public.shopping_items to authenticated;
grant insert (id, list_id, name, done) on public.shopping_items to authenticated;
grant update (name, done) on public.shopping_items to authenticated;

-- ---------- row level security ----------
alter table public.households        enable row level security;
alter table public.household_members enable row level security;
alter table public.invites           enable row level security;
alter table public.tasks             enable row level security;
alter table public.house_tasks       enable row level security;
alter table public.house_claims      enable row level security;
alter table public.events            enable row level security;
alter table public.event_votes       enable row level security;
alter table public.shopping_lists    enable row level security;
alter table public.shopping_items    enable row level security;

-- households: members read; the owner renames or deletes. No INSERT: use create_household().
-- A pending person may read the name of the house they asked to join.
create policy hh_select on public.households for select to authenticated
  using (public.is_member(id) or exists (select 1 from public.household_members m where m.household_id = households.id and m.user_id = auth.uid()));
create policy hh_update on public.households for update to authenticated
  using (public.is_owner(id)) with check (public.is_owner(id));
create policy hh_delete on public.households for delete to authenticated using (public.is_owner(id));

-- members: the house sees who lives there; a pending person sees their own row. Edit your own name.
-- Leave (not the owner); the owner removes members and turns down requests.
-- No INSERT: use create_household() / join_household().
create policy hm_select on public.household_members for select to authenticated
  using (user_id = auth.uid() or public.is_member(household_id));
create policy hm_update_self on public.household_members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy hm_delete on public.household_members for delete to authenticated
  using (role <> 'owner' and (user_id = auth.uid() or public.is_owner(household_id)));

-- invites: the owner makes and sees them; at most 30 days. No UPDATE: join_household() marks them used.
create policy inv_select on public.invites for select to authenticated using (public.is_owner(household_id));
create policy inv_insert on public.invites for insert to authenticated
  with check (public.is_owner(household_id) and created_by = auth.uid()
              and expires_at > now() and expires_at <= now() + interval '30 days');
create policy inv_delete on public.invites for delete to authenticated using (public.is_owner(household_id));

-- tasks: yours, plus the house's shared ones (read only). The owner deletes a former member's shared task.
create policy tasks_select on public.tasks for select to authenticated
  using (owner_id = auth.uid() or (shared and public.is_member(household_id)));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (owner_id = auth.uid() and (household_id is null or public.is_member(household_id)));
create policy tasks_update on public.tasks for update to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid() and (household_id is null or public.is_member(household_id)));
create policy tasks_delete on public.tasks for delete to authenticated
  using (owner_id = auth.uid() or (owner_id is null and public.is_owner(household_id)));

-- house jobs: the house manages them together.
create policy ht_select on public.house_tasks for select to authenticated using (public.is_member(household_id));
create policy ht_insert on public.house_tasks for insert to authenticated with check (public.is_member(household_id) and created_by = auth.uid());
create policy ht_update on public.house_tasks for update to authenticated
  using (public.is_member(household_id)) with check (public.is_member(household_id));
create policy ht_delete on public.house_tasks for delete to authenticated using (public.is_member(household_id));

-- claims: everyone in the house sees who claimed what; you claim, finish or drop your own.
create policy hc_select on public.house_claims for select to authenticated using (public.is_member(household_id));
create policy hc_insert on public.house_claims for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(household_id));
create policy hc_update on public.house_claims for update to authenticated
  using (user_id = auth.uid() and public.is_member(household_id)) with check (user_id = auth.uid() and public.is_member(household_id));
create policy hc_delete on public.house_claims for delete to authenticated
  using (user_id = auth.uid() and public.is_member(household_id));

-- calendar: anyone in the house adds guests and events; the organiser edits or cancels; the owner can remove.
create policy ev_select on public.events for select to authenticated using (public.is_member(household_id));
create policy ev_insert on public.events for insert to authenticated
  with check (created_by = auth.uid() and public.is_member(household_id));
create policy ev_update on public.events for update to authenticated
  using (created_by = auth.uid() and public.is_member(household_id)) with check (created_by = auth.uid() and public.is_member(household_id));
create policy ev_delete on public.events for delete to authenticated
  using (public.is_member(household_id) and (created_by = auth.uid() or public.is_owner(household_id)));

-- votes: the house sees them; you vote on others' big events, and may change or withdraw your vote.
create policy vote_select on public.event_votes for select to authenticated using (public.is_member(household_id));
create policy vote_insert on public.event_votes for insert to authenticated
  with check (user_id = auth.uid() and public.can_vote(event_id)
              and household_id = (select e.household_id from public.events e where e.id = event_id));
create policy vote_update on public.event_votes for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_vote(event_id));
create policy vote_delete on public.event_votes for delete to authenticated using (user_id = auth.uid());

-- shopping lists: yours, plus the house's shared ones (which the house can use).
create policy sl_select on public.shopping_lists for select to authenticated
  using (owner_id = auth.uid() or (shared and public.is_member(household_id)));
create policy sl_insert on public.shopping_lists for insert to authenticated
  with check (owner_id = auth.uid() and (household_id is null or public.is_member(household_id)));
create policy sl_update on public.shopping_lists for update to authenticated
  using (owner_id = auth.uid() or (shared and public.is_member(household_id)))
  with check ((owner_id = auth.uid() or (shared and public.is_member(household_id)))
              and (household_id is null or public.is_member(household_id)));
create policy sl_delete on public.shopping_lists for delete to authenticated
  using (owner_id = auth.uid() or (owner_id is null and public.is_owner(household_id)));

create policy si_select on public.shopping_items for select to authenticated using (public.can_use_list(list_id));
create policy si_insert on public.shopping_items for insert to authenticated with check (public.can_use_list(list_id));
create policy si_update on public.shopping_items for update to authenticated
  using (public.can_use_list(list_id)) with check (public.can_use_list(list_id));
create policy si_delete on public.shopping_items for delete to authenticated using (public.can_use_list(list_id));
