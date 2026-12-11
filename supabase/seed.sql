-- Optional fictional data. Run once in a fresh demo database.
do $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  this_month date := date_trunc('month', today::timestamp)::date;
  last_month date := (this_month - interval '1 month')::date;
begin
  insert into public.households (name, daily_ml, stop_number, address, starts_on) values
    ('Sharma', 1000, 1, 'Demo Stop 1, Vijayanagar 1st Stage', last_month),
    ('Rao',     500, 2, 'Demo Stop 2, Vijayanagar 1st Stage', last_month),
    ('Iyer',   2000, 3, 'Demo Stop 3, Vijayanagar 1st Stage', last_month),
    ('Khan',   1000, 4, 'Demo Stop 4, Vijayanagar 1st Stage', last_month),
    ('Gowda',  1500, 5, 'Demo Stop 5, Vijayanagar 2nd Stage', last_month),
    ('Thomas',  500, 6, 'Demo Stop 6, Vijayanagar 2nd Stage', last_month),
    ('Bhat',   1000, 7, 'Demo Stop 7, Vijayanagar 2nd Stage', last_month),
    ('Reddy',  2000, 8, 'Demo Stop 8, Vijayanagar 2nd Stage', last_month);

  insert into public.delivery_pauses (household_id, starts_on, ends_on)
    select h.id, period.month_start + sample.start_offset, period.month_start + sample.end_offset
    from public.households h join (values (4, 4, 8), (8, 19, 21))
      as sample(stop_number, start_offset, end_offset) using (stop_number)
    cross join (values (last_month), (this_month)) as period(month_start);

  insert into public.deliveries (household_id, delivered_on, volume_ml, rate_paise)
    select h.id, last_month + n, h.daily_ml, 5600
    from public.households h cross join generate_series(0, today - last_month - 1) n
    where not exists (select 1 from public.delivery_pauses p
      where p.household_id = h.id and last_month + n between p.starts_on and p.ends_on);
end
$$;
