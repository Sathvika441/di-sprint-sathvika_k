begin;

create table public.daily_quantities (
  household_id uuid not null references public.households,
  delivery_date date not null,
  volume_ml integer not null check (volume_ml between 100 and 10000 and volume_ml % 100 = 0),
  primary key (household_id, delivery_date)
);

create table public.monthly_payments (
  household_id uuid not null references public.households,
  month_start date not null check (extract(day from month_start) = 1),
  paid_paise bigint not null check (paid_paise > 0),
  recorded_at timestamptz not null default now(),
  recorded_by uuid references auth.users on delete set null,
  primary key (household_id, month_start)
);

alter table public.daily_quantities enable row level security;
alter table public.monthly_payments enable row level security;
revoke all on public.daily_quantities, public.monthly_payments from public, anon, authenticated;

create function public.dairy_set_quantity(p_day date, p_volume_ml integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  home public.households;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select h.* into home from public.households h join public.dairy_accounts a
    on a.household_id = h.id where a.user_id = auth.uid() and a.role = 'household' for update of h;
  if not found then raise exception 'Household access required.' using errcode = '42501'; end if;
  if p_day is distinct from today then raise exception 'Refresh the page to update today''s quantity.'; end if;
  if today < home.starts_on or today > home.ends_on then raise exception 'This subscription is inactive today.'; end if;
  if p_volume_ml is null or p_volume_ml not between 100 and 10000 or p_volume_ml % 100 <> 0 then
    raise exception 'Enter 0.1 to 10 litres in 0.1 litre steps. To skip delivery, schedule a pause.';
  end if;
  if exists (select 1 from public.deliveries where household_id = home.id and delivered_on = today) then
    raise exception 'Today''s delivery is already recorded.';
  end if;
  if exists (select 1 from public.delivery_pauses where household_id = home.id
    and today between starts_on and ends_on and (cancelled_on is null or today < cancelled_on)) then
    raise exception 'Resume today''s delivery before changing its quantity.';
  end if;
  if p_volume_ml = home.daily_ml then
    delete from public.daily_quantities where household_id = home.id and delivery_date = today;
  else
    insert into public.daily_quantities (household_id, delivery_date, volume_ml)
      values (home.id, today, p_volume_ml)
      on conflict (household_id, delivery_date) do update set volume_ml = excluded.volume_ml;
  end if;
end;
$$;

create function public.dairy_set_payment(p_household uuid, p_month date, p_paid boolean, p_expected_paise bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  total bigint;
  already_paid bigint;
begin
  if not exists (select 1 from public.dairy_accounts where user_id = auth.uid() and role = 'owner') then
    raise exception 'Owner access required.' using errcode = '42501';
  end if;
  if p_month is null or extract(day from p_month) <> 1 or p_month > today
    or p_month < date '2000-01-01' or p_paid is null then
    raise exception 'Select a current or past billing month.';
  end if;
  perform 1 from public.households where id = p_household for update;
  if not found then raise exception 'Household not found.'; end if;

  if p_paid then
    select coalesce(sum(charge_paise), 0) into total from public.deliveries
      where household_id = p_household and delivered_on >= p_month and delivered_on < p_month + interval '1 month';
    if total <= 0 then raise exception 'There is no charge for that month.'; end if;
    if total is distinct from p_expected_paise then raise exception 'The bill changed. Refresh it before marking it paid.'; end if;
    insert into public.monthly_payments (household_id, month_start, paid_paise, recorded_by)
      values (p_household, p_month, total, auth.uid())
      on conflict (household_id, month_start) do update set
        paid_paise = excluded.paid_paise, recorded_by = excluded.recorded_by, recorded_at = now()
        where monthly_payments.paid_paise < excluded.paid_paise;
  else
    select paid_paise into already_paid from public.monthly_payments
      where household_id = p_household and month_start = p_month;
    if not found then return; end if;
    if already_paid is distinct from p_expected_paise then
      raise exception 'The payment changed. Refresh the bill before clearing it.';
    end if;
    delete from public.monthly_payments where household_id = p_household and month_start = p_month;
  end if;
end;
$$;

create or replace function public.dairy_dashboard(p_month date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  account public.dairy_accounts;
  today date := (now() at time zone 'Asia/Kolkata')::date;
  billing_start date := date_trunc('month', coalesce(p_month, today)::timestamp)::date;
  next_month date := (billing_start + interval '1 month')::date;
  result jsonb;
begin
  select * into account from public.dairy_accounts where user_id = auth.uid();
  if not found then raise exception 'This account has no dairy access.' using errcode = '42501'; end if;
  if billing_start > today or billing_start < date '2000-01-01' then
    raise exception 'Select a current or past billing month.';
  end if;

  if account.role = 'staff' then
    select jsonb_agg(to_jsonb(route) order by route.stop_number) into result
    from (
      select h.id, h.name, h.address, h.stop_number, coalesce(d.volume_ml, q.volume_ml, h.daily_ml) as daily_ml,
        case when d.household_id is not null then 'Delivered'
             when exists (select 1 from public.delivery_pauses p
               where p.household_id = h.id and today between p.starts_on and p.ends_on
                 and (p.cancelled_on is null or today < p.cancelled_on)) then 'Paused'
             else 'Pending' end as status
      from public.households h left join public.deliveries d
        on d.household_id = h.id and d.delivered_on = today
      left join public.daily_quantities q on q.household_id = h.id and q.delivery_date = today
      where today between h.starts_on and coalesce(h.ends_on, today)
    ) route;
  elsif account.role = 'owner' then
    select jsonb_agg(to_jsonb(bills) order by bills.name) into result
    from (
      select h.id, h.name, count(d.delivered_on) as delivery_count,
        coalesce(sum(d.volume_ml), 0) as volume_ml,
        coalesce(sum(d.charge_paise), 0) as charge_paise,
        coalesce(p.paid_paise, 0) as paid_paise
      from public.households h left join public.deliveries d on d.household_id = h.id
        and d.delivered_on >= billing_start and d.delivered_on < next_month
      left join public.monthly_payments p on p.household_id = h.id and p.month_start = billing_start
      where (h.starts_on < next_month and coalesce(h.ends_on, today) >= billing_start)
         or d.household_id is not null or p.household_id is not null
      group by h.id, p.paid_paise
    ) bills;
  else
    select jsonb_build_object(
      'name', h.name, 'daily_ml', h.daily_ml,
      'today_quantity', case when today between h.starts_on and coalesce(h.ends_on, today) then
        jsonb_build_object(
          'volume_ml', coalesce(delivery.volume_ml, quantity.volume_ml, h.daily_ml),
          'editable', delivery.household_id is null and not exists (
            select 1 from public.delivery_pauses p where p.household_id = h.id
              and today between p.starts_on and p.ends_on
              and (p.cancelled_on is null or today < p.cancelled_on)
          ),
          'delivered', delivery.household_id is not null
        ) end,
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
        from (select billing_start + n as delivery_date
          from generate_series(0, next_month - billing_start - 1) n) day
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
    ) into result from public.households h
      left join public.daily_quantities quantity on quantity.household_id = h.id and quantity.delivery_date = today
      left join public.deliveries delivery on delivery.household_id = h.id and delivery.delivered_on = today
    where h.id = account.household_id;
  end if;
  return jsonb_build_object('role', account.role, 'today', today,
    'month', billing_start, 'data', coalesce(result, '[]'::jsonb));
end;
$$;

drop function public.dairy_deliver(uuid,date);

create function public.dairy_deliver(p_household uuid, p_day date, p_expected_ml integer default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  home public.households;
  volume integer;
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
  if exists (select 1 from public.deliveries where household_id = home.id and delivered_on = today) then
    return;
  end if;
  select coalesce((
    select q.volume_ml from public.daily_quantities q
    where q.household_id = home.id and q.delivery_date = today
  ), home.daily_ml) into volume;
  if p_expected_ml is not null and p_expected_ml <> volume then
    raise exception 'The requested quantity changed. Refresh the route before delivering.';
  end if;
  insert into public.deliveries (household_id, delivered_on, volume_ml, rate_paise, recorded_by)
    values (home.id, today, volume, 5600, auth.uid())
    on conflict (household_id, delivered_on) do nothing;
end;
$$;

revoke all on function public.dairy_set_quantity(date,integer), public.dairy_set_payment(uuid,date,boolean,bigint),
  public.dairy_deliver(uuid,date,integer) from public, anon, authenticated;
grant execute on function public.dairy_set_quantity(date,integer), public.dairy_set_payment(uuid,date,boolean,bigint),
  public.dairy_deliver(uuid,date,integer) to authenticated;

commit;
