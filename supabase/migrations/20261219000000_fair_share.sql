-- Fair share: in a given week nobody may claim more than their share of the house jobs
-- (jobs / approved members, rounded up). From Thursday of that week (house time) the limit lifts,
-- so jobs nobody took can still be picked up.

create or replace function public.limit_fair_share() returns trigger
language plpgsql security definer set search_path = '' as $$
declare jobs int; people int; mine int; today date := (now() at time zone 'Australia/Sydney')::date;
begin
  if today >= new.week + 3 then return new; end if;   -- Thursday onwards: anyone may take what's left
  select count(*) into jobs from public.house_tasks t where t.household_id = new.household_id;
  select count(*) into people from public.household_members m where m.household_id = new.household_id and m.status = 'active';
  select count(*) into mine from public.house_claims c
    where c.household_id = new.household_id and c.week = new.week and c.user_id = new.user_id;
  if people > 0 and mine >= ceil(jobs::numeric / people) then
    raise exception 'you have your fair share of jobs this week: the rest are free for others until Thursday' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger house_claims_fair_share before insert on public.house_claims
  for each row execute function public.limit_fair_share();
