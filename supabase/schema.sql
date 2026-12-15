-- Dorset HQ multi-user schema for Supabase (Postgres 15+).
-- NOT YET APPLIED to a real project. Apply it to a THROWAWAY project first, then run
-- supabase/tests/rls.test.sql there, before trusting it. Not used by the app until sync is added.
--
-- Model: households -> members (owner/admin/member). Data rows (templates, areas, tasks) are
--   scope = 'personal' (only owner_id can see/edit) or
--   scope = 'shared'   (any household member can see/edit; delete needs the row's owner or an admin).
-- Sharing is one-way: only a row's owner can turn personal -> shared, and shared never goes back
-- (so nobody can quietly hide a shared row from housemates).
--
-- Enforcement has two layers:
--   1. Privileges (GRANT): which columns a signed-in user may write at all. id, household_id and
--      owner_id are not updatable, so rows can't be taken over or moved to another household.
--   2. Row Level Security: which rows they may read and write.
-- Households and memberships are created only through the SECURITY DEFINER functions below.
-- Client note: write new rows with INSERT and existing rows with UPDATE. An upsert needs UPDATE
-- on every column it sends, so it will be refused.

create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member')),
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

create table public.templates (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  scope text not null default 'personal' check (scope in ('personal','shared')),
  name text not null check (char_length(name) between 1 and 80),
  -- [{ "name": text, "every": int, "unit": "day"|"week"|"month"|"year" }, ...]
  tasks jsonb not null default '[]'
    check (case when jsonb_typeof(tasks) = 'array' then jsonb_array_length(tasks) <= 50 else false end)
    check (pg_column_size(tasks) <= 20000),
  created_at timestamptz not null default now(),
  unique (id, household_id)
);

create table public.areas (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  scope text not null default 'personal' check (scope in ('personal','shared')),
  name text not null check (char_length(name) between 1 and 80),
  template_id uuid,
  created_at timestamptz not null default now(),
  unique (id, household_id),
  -- composite FK: the template must be in the same household
  foreign key (template_id, household_id) references public.templates(id, household_id) on delete set null (template_id)
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  scope text not null default 'personal' check (scope in ('personal','shared')),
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
  -- composite FK: the area must be in the same household (otherwise deleting an area in one
  -- household could cascade into another)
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
create index on public.templates (household_id);
create index on public.areas (household_id);
create index on public.tasks (household_id, scope);
create index on public.tasks (area_id, household_id);
create index on public.task_completions (task_id, household_id);

-- ---------- helper functions ----------
-- SECURITY DEFINER so policies can check membership without RLS recursing on household_members.
-- search_path = '' and fully qualified names so a caller can't shadow tables or functions.
create or replace function public.is_member(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid());
$$;

create or replace function public.is_admin(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid() and m.role in ('owner','admin'));
$$;

create or replace function public.is_owner(hid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.household_members m
                 where m.household_id = hid and m.user_id = auth.uid() and m.role = 'owner');
$$;

-- Is uid a member of hid? Answers only for the caller's own households, so it can't be used to probe others.
create or replace function public.is_member_user(hid uuid, uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_member(hid) and exists (select 1 from public.household_members m
                                           where m.household_id = hid and m.user_id = uid);
$$;

-- Scope changes: only the row's owner, and only personal -> shared.
-- auth.uid() is null only for database admins (SQL editor, migrations), who may fix data.
create or replace function public.guard_scope() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.scope is distinct from old.scope and auth.uid() is not null then
    if old.scope <> 'personal' or new.scope <> 'shared' or old.owner_id <> auth.uid() then
      raise exception 'only the owner can share a personal item, and shared items cannot be made personal'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger templates_guard_scope before update of scope on public.templates
  for each row execute function public.guard_scope();
create trigger areas_guard_scope before update of scope on public.areas
  for each row execute function public.guard_scope();
create trigger tasks_guard_scope before update of scope on public.tasks
  for each row execute function public.guard_scope();

-- Create a household and make the caller its owner, atomically.
create or replace function public.create_household(hname text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  insert into public.households (name, created_by) values (hname, auth.uid()) returning id into hid;
  insert into public.household_members (household_id, user_id, role) values (hid, auth.uid(), 'owner');
  return hid;
end $$;

-- Redeem an invite code. Single use, must be unexpired. Joining a household you're already in
-- is refused and does NOT use up the code.
create or replace function public.join_household(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare inv public.invites;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into inv from public.invites where code = invite_code for update;
  if not found or inv.used_at is not null or inv.expires_at < now() then
    raise exception 'invalid or expired invite' using errcode = '22023';
  end if;
  if exists (select 1 from public.household_members m
             where m.household_id = inv.household_id and m.user_id = auth.uid()) then
    raise exception 'already a member of this household' using errcode = '22023';
  end if;
  insert into public.household_members (household_id, user_id, role)
    values (inv.household_id, auth.uid(), 'member');
  update public.invites set used_by = auth.uid(), used_at = now() where code = invite_code;
  return inv.household_id;
end $$;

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
  public.guard_scope(), public.create_household(text), public.join_household(text)
  to authenticated;

grant select, delete on public.households to authenticated;
grant update (name) on public.households to authenticated;

grant select, delete on public.household_members to authenticated;
grant update (display_name) on public.household_members to authenticated;

grant select, delete on public.invites to authenticated;
grant insert (household_id, expires_at) on public.invites to authenticated;   -- code is always random

grant select, delete on public.templates to authenticated;
grant insert (id, household_id, scope, name, tasks) on public.templates to authenticated;
grant update (scope, name, tasks) on public.templates to authenticated;

grant select, delete on public.areas to authenticated;
grant insert (id, household_id, scope, name, template_id) on public.areas to authenticated;
grant update (scope, name, template_id) on public.areas to authenticated;

grant select, delete on public.tasks to authenticated;
grant insert (id, household_id, scope, area_id, name, every, unit, start, last_done, notes, minutes, assignee_id, rotate)
  on public.tasks to authenticated;
grant update (scope, area_id, name, every, unit, start, last_done, notes, minutes, assignee_id, rotate)
  on public.tasks to authenticated;

grant select, delete on public.task_completions to authenticated;
grant insert (id, household_id, task_id, done_on) on public.task_completions to authenticated;  -- done_by is always you

-- ---------- row level security ----------
alter table public.households        enable row level security;
alter table public.household_members enable row level security;
alter table public.invites           enable row level security;
alter table public.templates         enable row level security;
alter table public.areas             enable row level security;
alter table public.tasks             enable row level security;
alter table public.task_completions  enable row level security;

-- households: members read; admins rename; owner deletes.
-- No INSERT policy or privilege: use create_household().
create policy hh_select on public.households for select to authenticated using (public.is_member(id));
create policy hh_update on public.households for update to authenticated
  using (public.is_admin(id)) with check (public.is_admin(id));
create policy hh_delete on public.households for delete to authenticated using (public.is_owner(id));

-- members: see housemates; edit your own display name (the only updatable column).
-- Leave yourself (the owner can't: delete the household instead). Admins remove members; the owner removes admins.
-- No INSERT policy or privilege: use create_household() / join_household().
create policy hm_select on public.household_members for select to authenticated
  using (public.is_member(household_id));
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

-- templates & areas: personal = owner only; shared = any member (delete needs the owner or an admin)
create policy templates_select on public.templates for select to authenticated
  using (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy templates_insert on public.templates for insert to authenticated
  with check (public.is_member(household_id) and owner_id = auth.uid());
create policy templates_update on public.templates for update to authenticated
  using (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()))
  with check (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy templates_delete on public.templates for delete to authenticated
  using (public.is_member(household_id) and (owner_id = auth.uid() or (scope = 'shared' and public.is_admin(household_id))));

create policy areas_select on public.areas for select to authenticated
  using (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy areas_insert on public.areas for insert to authenticated
  with check (public.is_member(household_id) and owner_id = auth.uid());
create policy areas_update on public.areas for update to authenticated
  using (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()))
  with check (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy areas_delete on public.areas for delete to authenticated
  using (public.is_member(household_id) and (owner_id = auth.uid() or (scope = 'shared' and public.is_admin(household_id))));

-- tasks: as above, plus
--   * the area must be one you can see, and a shared task must sit in a shared area;
--   * an assignee must be a household member (and a personal task can only be assigned to its owner).
create policy tasks_select on public.tasks for select to authenticated
  using (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (
    public.is_member(household_id) and owner_id = auth.uid()
    and exists (select 1 from public.areas a                       -- areas RLS applies here
                where a.id = tasks.area_id and (tasks.scope = 'personal' or a.scope = 'shared'))
    and (tasks.assignee_id is null
         or (public.is_member_user(tasks.household_id, tasks.assignee_id)
             and (tasks.scope = 'shared' or tasks.assignee_id = tasks.owner_id))));
create policy tasks_update on public.tasks for update to authenticated
  using (public.is_member(household_id) and (scope = 'shared' or owner_id = auth.uid()))
  with check (
    public.is_member(household_id) and (tasks.scope = 'shared' or tasks.owner_id = auth.uid())
    and exists (select 1 from public.areas a
                where a.id = tasks.area_id and (tasks.scope = 'personal' or a.scope = 'shared'))
    and (tasks.assignee_id is null
         or (public.is_member_user(tasks.household_id, tasks.assignee_id)
             and (tasks.scope = 'shared' or tasks.assignee_id = tasks.owner_id))));
create policy tasks_delete on public.tasks for delete to authenticated
  using (public.is_member(household_id) and (owner_id = auth.uid() or (scope = 'shared' and public.is_admin(household_id))));

-- completions: visible/insertable if you can see the task; always your own; immutable (no UPDATE).
create policy comp_select on public.task_completions for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_completions.task_id));   -- tasks RLS applies
create policy comp_insert on public.task_completions for insert to authenticated
  with check (done_by = auth.uid()
              and exists (select 1 from public.tasks t where t.id = task_completions.task_id));
create policy comp_delete on public.task_completions for delete to authenticated
  using (done_by = auth.uid() and public.is_member(household_id));
