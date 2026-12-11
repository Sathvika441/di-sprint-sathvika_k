create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  stop_number integer not null unique check (stop_number > 0),
  address text not null,
  daily_ml integer not null check (daily_ml between 100 and 10000 and daily_ml % 100 = 0),
  starts_on date not null default ((now() at time zone 'Asia/Kolkata')::date),
  ends_on date check (ends_on >= starts_on)
);

create table public.dairy_accounts (
  user_id uuid primary key references auth.users on delete cascade,
  role text not null check (role in ('household', 'staff', 'owner')),
  household_id uuid references public.households,
  check ((role = 'household') = (household_id is not null))
);

create table public.delivery_pauses (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households,
  starts_on date not null,
  ends_on date not null check (ends_on >= starts_on),
  created_at timestamptz not null default now(),
  cancelled_on date,
  check (cancelled_on is null or cancelled_on <= ends_on),
  exclude using gist (household_id extensions.gist_uuid_ops with =,
    daterange(starts_on, greatest(starts_on, least(ends_on + 1, coalesce(cancelled_on, ends_on + 1))), '[)') with &&)
);

create table public.deliveries (
  household_id uuid not null references public.households,
  delivered_on date not null,
  volume_ml integer not null check (volume_ml between 100 and 10000 and volume_ml % 100 = 0),
  rate_paise integer not null check (rate_paise > 0),
  charge_paise integer generated always as (volume_ml * rate_paise / 1000) stored,
  recorded_at timestamptz not null default now(),
  recorded_by uuid references auth.users on delete set null,
  primary key (household_id, delivered_on)
);
create index deliveries_by_date on public.deliveries (delivered_on);

alter table public.households enable row level security;
alter table public.dairy_accounts enable row level security;
alter table public.delivery_pauses enable row level security;
alter table public.deliveries enable row level security;
revoke all on public.households, public.dairy_accounts, public.delivery_pauses, public.deliveries
  from public, anon, authenticated;

create function public.dairy_dashboard(p_month date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  account public.dairy_accounts;
  today date := (now() at time zone 'Asia/Kolkata')::date;
  month_start date := date_trunc('month', coalesce(p_month, today)::timestamp)::date;
  next_month date := (month_start + interval '1 month')::date;
  result jsonb;
begin
  select * into account from public.dairy_accounts where user_id = auth.uid();
  if not found then raise exception 'This account has no dairy access.' using errcode = '42501'; end if;
  if month_start > today or month_start < date '2000-01-01' then
    raise exception 'Select a current or past billing month.';
  end if;

  if account.role = 'staff' then
    select jsonb_agg(to_jsonb(route) order by route.stop_number) into result
    from (
      select h.id, h.name, h.address, h.stop_number, coalesce(d.volume_ml, h.daily_ml) as daily_ml,
        case when d.household_id is not null then 'Delivered'
             when exists (select 1 from public.delivery_pauses p
               where p.household_id = h.id and today between p.starts_on and p.ends_on
                 and (p.cancelled_on is null or today < p.cancelled_on)) then 'Paused'
             else 'Pending' end as status
      from public.households h left join public.deliveries d
        on d.household_id = h.id and d.delivered_on = today
      where today between h.starts_on and coalesce(h.ends_on, today)
    ) route;
  elsif account.role = 'owner' then
    select jsonb_agg(to_jsonb(bills) order by bills.name) into result
    from (
      select h.name, count(d.delivered_on) as delivery_count,
        coalesce(sum(d.volume_ml), 0) as volume_ml, coalesce(sum(d.charge_paise), 0) as charge_paise
      from public.households h left join public.deliveries d on d.household_id = h.id
        and d.delivered_on >= month_start and d.delivered_on < next_month
      where (h.starts_on < next_month and coalesce(h.ends_on, today) >= month_start)
         or d.household_id is not null
      group by h.id
    ) bills;
  else
    select jsonb_build_object(
      'name', h.name, 'daily_ml', h.daily_ml,
      'days', coalesce((
        select jsonb_agg(jsonb_build_object(
          'date', day.delivery_date, 'volume_ml', d.volume_ml, 'charge_paise', d.charge_paise,
          'status', case when d.delivered_on is not null then 'Delivered'
            when exists (select 1 from public.delivery_pauses p
              where p.household_id = h.id and day.delivery_date between p.starts_on and p.ends_on
                and (p.cancelled_on is null or day.delivery_date < p.cancelled_on)) then 'Paused'
            when day.delivery_date < today then 'Not recorded'
            when day.delivery_date = today then 'Pending' else 'Scheduled' end
        ) order by day.delivery_date desc)
        from (select month_start + n as delivery_date
          from generate_series(0, next_month - month_start - 1) n) day
        left join public.deliveries d on d.household_id = h.id and d.delivered_on = day.delivery_date
        where day.delivery_date between h.starts_on and coalesce(h.ends_on, day.delivery_date)
          or d.delivered_on is not null
      ), '[]'::jsonb),
      'pauses', coalesce((
        select jsonb_agg(jsonb_build_object('id', p.id, 'starts_on', p.starts_on, 'ends_on', p.ends_on)
                         order by p.starts_on)
        from public.delivery_pauses p where p.household_id = h.id
          and p.ends_on >= today and p.cancelled_on is null
      ), '[]'::jsonb)
    ) into result from public.households h where h.id = account.household_id;
  end if;
  return jsonb_build_object('role', account.role, 'today', today,
    'month', month_start, 'data', coalesce(result, '[]'::jsonb));
end;
$$;

create function public.dairy_pause(p_start date, p_end date)
returns void language plpgsql security definer set search_path = '' as $$
declare
  home public.households;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select h.* into home from public.households h join public.dairy_accounts a
    on a.household_id = h.id where a.user_id = auth.uid() and a.role = 'household' for update of h;
  if not found then raise exception 'Household access required.' using errcode = '42501'; end if;
  if p_start is null or p_end is null or p_start < greatest(today, home.starts_on)
    or p_end < p_start or p_end > today + 366 or p_end > home.ends_on then
    raise exception 'Choose dates within your subscription and the next 366 days.';
  end if;
  if exists (select 1 from public.deliveries where household_id = home.id
      and delivered_on between p_start and p_end) then
    raise exception 'A delivery is already recorded for a selected day.';
  end if;
  insert into public.delivery_pauses (household_id, starts_on, ends_on)
    values (home.id, p_start, p_end);
exception when exclusion_violation then
  raise exception 'These dates overlap an existing pause.';
end;
$$;

create function public.dairy_resume(p_pause uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  home_id uuid;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select h.id into home_id from public.households h join public.dairy_accounts a
    on a.household_id = h.id where a.user_id = auth.uid() and a.role = 'household' for update of h;
  if not found then raise exception 'Household access required.' using errcode = '42501'; end if;
  update public.delivery_pauses set cancelled_on = today where id = p_pause and household_id = home_id
    and cancelled_on is null and ends_on >= today;
end;
$$;

create function public.dairy_deliver(p_household uuid, p_day date)
returns void language plpgsql security definer set search_path = '' as $$
declare
  home public.households;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not exists (select 1 from public.dairy_accounts where user_id = auth.uid() and role = 'staff') then
    raise exception 'Staff access required.' using errcode = '42501';
  end if;
  if p_day is distinct from today then raise exception 'Refresh the route to record today''s delivery.'; end if;
  select * into home from public.households where id = p_household for update;
  if not found or today < home.starts_on or today > home.ends_on then
    raise exception 'This subscription is inactive today.';
  end if;
  if exists (select 1 from public.delivery_pauses where household_id = home.id
    and today between starts_on and ends_on and (cancelled_on is null or today < cancelled_on)) then
    raise exception 'This delivery is paused. Refresh the route.';
  end if;
  insert into public.deliveries (household_id, delivered_on, volume_ml, rate_paise, recorded_by)
    values (home.id, today, home.daily_ml, 5600, auth.uid())
    on conflict (household_id, delivered_on) do nothing;
end;
$$;

revoke all on function public.dairy_dashboard(date), public.dairy_pause(date,date),
  public.dairy_resume(uuid), public.dairy_deliver(uuid,date) from public, anon, authenticated;
grant execute on function public.dairy_dashboard(date), public.dairy_pause(date,date),
  public.dairy_resume(uuid), public.dairy_deliver(uuid,date) to authenticated;
