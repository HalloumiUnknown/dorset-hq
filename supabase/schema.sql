-- Dorset HQ multi-user schema for Supabase (Postgres).
-- DRAFT: not yet applied to a real project. Run in a THROWAWAY project first and
-- write and run RLS tests (acting as different users) before trusting it. Not used by the app until sync is added.
--
-- Model: households -> members (owner/admin/member). Every row is either
--   scope = 'personal' (only owner_id can see/edit) or
--   scope = 'shared'   (any household member can see/edit; deletes need admin/owner).

create extension if not exists pgcrypto;

-- ---------- tables ----------
create table households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now()
);

create table household_members (
  household_id uuid not null references households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member')),
  display_name text check (char_length(display_name) <= 60),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table invites (
  code text primary key default encode(gen_random_bytes(9), 'hex'),
  household_id uuid not null references households(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references auth.users(id),
  used_at timestamptz
);

create table areas (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id),
  scope text not null default 'personal' check (scope in ('personal','shared')),
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now()
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id),
  scope text not null default 'personal' check (scope in ('personal','shared')),
  area_id uuid not null references areas(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  every int not null check (every between 1 and 1000),
  unit text not null check (unit in ('day','week','month','year')),
  start date not null default current_date,
  last_done date,
  notes text not null default '' check (char_length(notes) <= 1000),
  assignee_id uuid references auth.users(id),
  rotate boolean not null default false,       -- rotate assignee among members on completion
  created_at timestamptz not null default now()
);

create table task_completions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households(id) on delete cascade,
  task_id uuid not null references tasks(id) on delete cascade,
  done_by uuid not null default auth.uid() references auth.users(id),
  done_on date not null default current_date
);

create index on household_members (user_id);
create index on areas (household_id);
create index on tasks (household_id, scope);
create index on tasks (area_id);
create index on task_completions (task_id);

-- ---------- helper functions (SECURITY DEFINER so RLS policies don't recurse) ----------
create or replace function is_member(hid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from household_members where household_id = hid and user_id = auth.uid());
$$;

create or replace function is_admin(hid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from household_members
                 where household_id = hid and user_id = auth.uid() and role in ('owner','admin'));
$$;

-- Create a household and make the caller its owner, atomically.
create or replace function create_household(hname text) returns uuid
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into households (name, created_by) values (hname, auth.uid()) returning id into hid;
  insert into household_members (household_id, user_id, role) values (hid, auth.uid(), 'owner');
  return hid;
end $$;

-- Redeem an invite code. Single use, must be unexpired.
create or replace function join_household(invite_code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv invites;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into inv from invites where code = invite_code for update;
  if not found or inv.used_at is not null or inv.expires_at < now() then
    raise exception 'invalid or expired invite';
  end if;
  insert into household_members (household_id, user_id, role)
    values (inv.household_id, auth.uid(), 'member') on conflict do nothing;
  update invites set used_by = auth.uid(), used_at = now() where code = invite_code;
  return inv.household_id;
end $$;

-- Only signed-in users may call these; never anonymous.
revoke all on function create_household(text), join_household(text) from public, anon;
grant execute on function create_household(text), join_household(text) to authenticated;

-- ---------- row level security ----------
alter table households        enable row level security;
alter table household_members enable row level security;
alter table invites           enable row level security;
alter table areas             enable row level security;
alter table tasks             enable row level security;
alter table task_completions  enable row level security;

-- households: members can read; admins can rename; creation only via create_household()
create policy hh_select on households for select to authenticated using (is_member(id));
create policy hh_update on households for update to authenticated using (is_admin(id)) with check (is_admin(id));

-- members: see housemates; leave yourself; admins remove others. Joining only via join_household().
create policy hm_select on household_members for select to authenticated using (is_member(household_id));
create policy hm_update_self on household_members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and role = (select role from household_members m where m.household_id = household_members.household_id and m.user_id = auth.uid()));
create policy hm_delete on household_members for delete to authenticated
  using (user_id = auth.uid() or (is_admin(household_id) and role <> 'owner'));

-- invites: admins manage them for their household
create policy inv_select on invites for select to authenticated using (is_admin(household_id));
create policy inv_insert on invites for insert to authenticated with check (is_admin(household_id) and created_by = auth.uid());
create policy inv_delete on invites for delete to authenticated using (is_admin(household_id));

-- areas & tasks: personal = owner only; shared = any member (delete needs admin or the creator)
create policy areas_select on areas for select to authenticated
  using (is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy areas_insert on areas for insert to authenticated
  with check (is_member(household_id) and owner_id = auth.uid());
create policy areas_update on areas for update to authenticated
  using (is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()))
  with check (is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy areas_delete on areas for delete to authenticated
  using (is_member(household_id) and (owner_id = auth.uid() or (scope = 'shared' and is_admin(household_id))));

create policy tasks_select on tasks for select to authenticated
  using (is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy tasks_insert on tasks for insert to authenticated
  with check (is_member(household_id) and owner_id = auth.uid());
create policy tasks_update on tasks for update to authenticated
  using (is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()))
  with check (is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy tasks_delete on tasks for delete to authenticated
  using (is_member(household_id) and (owner_id = auth.uid() or (scope = 'shared' and is_admin(household_id))));

-- completions: visible/insertable if you can see the parent task; only your own, immutable
create policy comp_select on task_completions for select to authenticated
  using (exists (select 1 from tasks t where t.id = task_id));   -- inherits tasks RLS
create policy comp_insert on task_completions for insert to authenticated
  with check (done_by = auth.uid() and exists (select 1 from tasks t where t.id = task_id));
create policy comp_delete on task_completions for delete to authenticated using (done_by = auth.uid());

-- Anonymous users get nothing at all.
revoke all on all tables in schema public from anon;
