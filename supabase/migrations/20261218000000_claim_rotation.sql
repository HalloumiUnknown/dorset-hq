-- Fair rotation: nobody may claim the same house job three weeks in a row. If you claimed it in
-- each of the two weeks before, someone else has to take it this week. Someone alone in the house
-- is exempt (otherwise the job could never be done).

create or replace function public.limit_claim_streak() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.house_claims c
             where c.house_task_id = new.house_task_id and c.user_id = new.user_id and c.week = new.week - 7)
     and exists (select 1 from public.house_claims c
             where c.house_task_id = new.house_task_id and c.user_id = new.user_id and c.week = new.week - 14)
     and (select count(*) from public.household_members m
          where m.household_id = new.household_id and m.status = 'active') > 1 then
    raise exception 'you did this job the last two weeks: let someone else take a turn' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger house_claims_limit_streak before insert on public.house_claims
  for each row execute function public.limit_claim_streak();
