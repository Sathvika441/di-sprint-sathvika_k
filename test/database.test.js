import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';

test('dairy roles, pause boundaries, and delivery-based invoices', async (t) => {
  const db = new PGlite({ extensions: { btree_gist } });
  t.after(() => db.close());
  // Emulate the database roles and JWT user ID Supabase provides to SQL.
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid());
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  `);
  for (const file of ['202612100001_dairy.sql', '202612110001_quantities_and_payments.sql', '../seed.sql']) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8'));
  }

  const query = async (sql, params = []) => (await db.query(sql, params)).rows;
  const [khan, rao] = await query("select id, name from households where name in ('Khan', 'Rao') order by name");
  const users = await query('insert into auth.users select gen_random_uuid() from generate_series(1, 4) returning id');
  const [household, staff, owner, unassigned] = users.map(({ id }) => id);
  await query("insert into dairy_accounts values ($1, 'household', $4), ($2, 'staff', null), ($3, 'owner', null)",
    [household, staff, owner, rao.id]);
  const login = async (id) => {
    await db.exec('set role authenticated');
    await query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  };
  const dashboard = async (month = null) =>
    (await query('select dairy_dashboard($1) as dashboard', [month]))[0].dashboard;
  const [dates] = await query(`select ((now() at time zone 'Asia/Kolkata')::date)::text as today,
    (date_trunc('month', now() at time zone 'Asia/Kolkata') - interval '1 month')::date::text as last_month,
    extract(day from date_trunc('month', now() at time zone 'Asia/Kolkata') - interval '1 day')::int as days`);

  await db.exec('set role anon');
  await assert.rejects(dashboard(), /permission denied/);
  await login(unassigned);
  await assert.rejects(dashboard(), /no dairy access/);
  await login(owner);
  const bills = await dashboard(dates.last_month);
  assert.equal(bills.data.length, 8);
  assert.equal(bills.data.find((bill) => bill.name === 'Khan').charge_paise, (dates.days - 5) * 5600);
  assert.equal(bills.data.find((bill) => bill.name === 'Reddy').charge_paise, (dates.days - 3) * 11200);
  assert.equal(bills.data.find((bill) => bill.name === 'Rao').charge_paise, dates.days * 2800);
  await assert.rejects(query('select dairy_deliver($1, $2)', [rao.id, dates.today]), /Staff access required/);
  await assert.rejects(query('select dairy_set_quantity($1, 1000)', [dates.today]), /Household access required/);
  const setPayment = (month, paid, amount) =>
    query('select dairy_set_payment($1, $2, $3, $4)', [rao.id, month, paid, amount]);
  const raoBill = async (month) => (await dashboard(month)).data.find((bill) => bill.id === rao.id);
  await assert.rejects(setPayment(dates.last_month, true, 1), /bill changed/);
  await setPayment(dates.last_month, true, dates.days * 2800);
  await setPayment(dates.last_month, true, dates.days * 2800);
  assert.equal((await raoBill(dates.last_month)).paid_paise, dates.days * 2800);
  await assert.rejects(setPayment(dates.last_month, false, 1), /payment changed/);
  await setPayment(dates.last_month, false, dates.days * 2800);
  assert.equal((await raoBill(dates.last_month)).paid_paise, 0);
  const initialCurrent = (await raoBill(null)).charge_paise;
  const currentMonth = (await dashboard()).month;
  if (initialCurrent) await setPayment(currentMonth, true, initialCurrent);

  await login(household);
  assert.equal((await dashboard()).data.name, 'Rao');
  await assert.rejects(setPayment(dates.last_month, true, dates.days * 2800), /Owner access required/);
  await assert.rejects(query('select * from monthly_payments'), /permission denied/);
  await assert.rejects(query('select dairy_set_quantity($1, 1000)', [dates.last_month]), /today/);
  await assert.rejects(query('select dairy_set_quantity($1, 0)', [dates.today]), /0.1 to 10/);
  await assert.rejects(query('select * from households'), /permission denied/);
  await assert.rejects(query("update dairy_accounts set role = 'owner'"), /permission denied/);
  await query('select dairy_pause($1, $1)', [dates.today]);
  assert.equal((await dashboard()).data.today_quantity.editable, false);
  await assert.rejects(query('select dairy_set_quantity($1, 1000)', [dates.today]), /Resume/);
  await assert.rejects(query('select dairy_pause($1, $1)', [dates.today]), /overlap/);
  const [pause] = (await dashboard()).data.pauses;
  const before = (await dashboard()).data.days.filter((day) => day.status === 'Delivered').length;

  await login(staff);
  const route = await dashboard();
  assert.equal(route.data.find((stop) => stop.id === rao.id).status, 'Paused');
  assert.equal('charge_paise' in route.data.find((stop) => stop.id === khan.id), false);
  await assert.rejects(query('select dairy_deliver($1, $2)', [rao.id, dates.today]), /paused/);
  await assert.rejects(query('select dairy_deliver($1, $2)', [rao.id, dates.last_month]), /Refresh the route/);
  await assert.rejects(query('select dairy_resume($1)', [pause.id]), /Household access required/);

  await login(household);
  await query('select dairy_resume($1)', [pause.id]);
  await query('select dairy_pause($1, $1)', [dates.today]);
  const [secondPause] = (await dashboard()).data.pauses;
  await query('select dairy_resume($1)', [secondPause.id]);
  await query('select dairy_set_quantity($1, 1000)', [dates.today]);
  await query('select dairy_set_quantity($1, 500)', [dates.today]);
  assert.equal((await dashboard()).data.today_quantity.volume_ml, 500);
  await query('select dairy_set_quantity($1, 1000)', [dates.today]);
  const home = (await dashboard()).data;
  assert.equal(home.daily_ml, 500);
  assert.equal(home.today_quantity.volume_ml, 1000);
  await login(staff);
  assert.equal((await dashboard()).data.find((stop) => stop.id === rao.id).daily_ml, 1000);
  await assert.rejects(query('select dairy_deliver($1, $2, 500)', [rao.id, dates.today]), /quantity changed/);
  await query('select dairy_deliver($1, $2, 1000)', [rao.id, dates.today]);
  await query('select dairy_deliver($1, $2)', [rao.id, dates.today]);
  assert.equal((await dashboard()).data.find((stop) => stop.id === rao.id).status, 'Delivered');

  await login(household);
  const latest = (await dashboard()).data.days.filter((day) => day.status === 'Delivered');
  assert.equal(latest.length, before + 1);
  assert.equal(latest.find((day) => day.date === dates.today).charge_paise, 5600);
  await assert.rejects(query('select dairy_set_quantity($1, 500)', [dates.today]), /already recorded/);
  await assert.rejects(query('select dairy_pause($1, $1)', [dates.today]), /already recorded/);
  await login(owner);
  const updatedBill = await raoBill(currentMonth);
  assert.equal(updatedBill.charge_paise - updatedBill.paid_paise, 5600);
  await setPayment(currentMonth, true, updatedBill.charge_paise);
  assert.equal((await raoBill(currentMonth)).paid_paise, updatedBill.charge_paise);
});
