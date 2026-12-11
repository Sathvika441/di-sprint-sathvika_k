import { createClient } from '@supabase/supabase-js';
import './style.css';

const screen = document.querySelector('#screen');
const notice = document.querySelector('#notice');
const logout = document.querySelector('#logout');
const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = import.meta.env;
const client = url && key ? createClient(url, key) : null;
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const dateFormat = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const litres = (ml) => `${Number(ml) / 1000} L`;
const money = (paise) => rupees.format(Number(paise) / 100);
const dateLabel = (date) => dateFormat.format(new Date(date));
const monthLabel = (date) => monthFormat.format(new Date(date));
const escape = (value) => String(value).replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

let userId;
let activeMonth;
let requestVersion = 0;
let busy = false;

function notify(message = '', error = false) {
  notice.textContent = message;
  notice.classList.toggle('error', error);
}

function badge(status) {
  return `<span class="badge" data-status="${escape(status)}">${escape(status)}</span>`;
}

function metric(label, value) {
  return `<div class="metric"><small class="muted">${label}</small><strong>${value}</strong></div>`;
}

function hero(section, title, description, summary = '', art = '<div class="hero-art" aria-hidden="true"><i></i></div>') {
  return `<section class="hero"><div class="hero-content"><div class="eyebrow">${section}</div><h1>${title}</h1>
    <p class="muted">${description}</p>${summary && `<div class="summary">${summary}</div>`}</div>${art}</section>`;
}

function monthInput(month, today) {
  return `<form id="month-form" class="toolbar">
    <label>Billing month<input name="month" type="month" required min="2000-01"
      max="${today.slice(0, 7)}" value="${month.slice(0, 7)}"></label>
    <button class="secondary" type="submit">View month</button></form>`;
}

function showLogin() {
  screen.innerHTML = `<section class="login"><div class="login-art" aria-hidden="true"><div class="hero-art"><i></i></div></div><div class="card stack login-card">
    <div><div class="eyebrow">Milk subscriptions</div><h1>Sign in</h1>
    <p class="muted">Use the account provided by Vijayanagar Dairy.</p></div>
    <form id="login-form" class="stack">
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <div class="password-field"><label>Password<input id="password" name="password" type="password" autocomplete="current-password" required></label><button type="button" class="secondary password-toggle" data-password aria-controls="password">Show</button></div>
      <button type="submit" ${client ? '' : 'disabled'}>Sign in</button>
    </form>
  </div></section>`;
}

function householdCow({ days, pauses }, today) {
  const todayStatus = days.find((day) => day.date === today)?.status;
  const paused = todayStatus === 'Paused'
    || pauses.some((pause) => pause.starts_on <= today && pause.ends_on >= today);
  const state = todayStatus === 'Delivered' ? 'delivered' : paused ? 'paused' : 'ready';
  const messages = {
    delivered: 'Milk delivered today',
    paused: 'Delivery paused today',
    ready: todayStatus === 'Pending' ? 'Today’s delivery is pending' : 'Say hello to Mooli',
  };
  return `<div class="cow-card" data-cow-state="${state}">
    <div class="cow-scene" aria-hidden="true">
      <span class="cow-sun"></span><span class="cow-hill"></span>
      <span class="cow-accent">${state === 'paused' ? 'z z z' : '✦'}</span>
      <div class="cow-character">
        <span class="cow-ear cow-ear-left"></span><span class="cow-ear cow-ear-right"></span>
        <span class="cow-horn cow-horn-left"></span><span class="cow-horn cow-horn-right"></span>
        <div class="cow-face">
          <span class="cow-eye cow-eye-left"></span><span class="cow-eye cow-eye-right"></span>
          <span class="cow-muzzle"></span>
        </div>
      </div>
    </div>
    <div class="cow-footer"><span class="cow-caption" role="status">${messages[state]}</span>
      <button type="button" class="secondary" data-moo>Say moo</button>
    </div>
  </div>`;
}

function quantityPanel(quantity, today) {
  if (!quantity) return '';
  return `<section class="card stack">
    <div><h2>Today’s milk quantity</h2>
      <p class="muted">${dateLabel(today)} · ${quantity.delivered ? 'Delivered' : 'Requested'} ${litres(quantity.volume_ml)}</p></div>
    ${quantity.editable ? `<form id="quantity-form" class="stack" data-day="${today}">
      <label>Litres for today<input name="litres" type="number" inputmode="decimal" min="0.1" max="10" step="0.1"
        value="${quantity.volume_ml / 1000}" required></label>
      <p class="muted">This change is for today only. To skip today, schedule a pause.</p>
      <button type="submit">Save today’s quantity</button>
    </form>` : `<p class="muted">${quantity.delivered
      ? 'The quantity is locked after delivery.'
      : 'Resume today’s delivery to change the quantity.'}</p>`}
  </section>`;
}

function householdView({ data, today, month }) {
  const delivered = data.days.filter((day) => day.status === 'Delivered');
  const total = delivered.reduce((sum, day) => sum + day.charge_paise, 0);
  const pausedCount = data.days.filter((day) => day.status === 'Paused').length;
  const pauses = data.pauses.map((pause) => `<div class="pause-row">
    <span>${dateLabel(pause.starts_on)} to ${dateLabel(pause.ends_on)}</span>
    <button type="button" class="secondary" data-resume="${escape(pause.id)}"
      aria-label="Resume deliveries for pause starting ${dateLabel(pause.starts_on)}">
      ${pause.starts_on > today ? 'Cancel pause' : 'Resume today'}</button></div>`).join('');
  return hero('Household account', escape(data.name), `${litres(data.daily_ml)} each morning · ₹56 per litre`,
    metric(month.slice(0, 7) === today.slice(0, 7) ? 'Running bill' : 'Monthly bill', money(total))
      + metric('Deliveries recorded', delivered.length) + metric('Paused days', pausedCount), householdCow(data, today))
    + `<div class="split">
    <section class="card"><h2>Delivery history</h2>${monthInput(month, today)}
      <div class="table-wrap"><table aria-label="Delivery history">
        <thead><tr><th scope="col">Date</th><th scope="col">Status</th><th scope="col" class="number">Milk</th><th scope="col" class="number">Charge</th></tr></thead>
        <tbody>${data.days.map((day) => `<tr><td>${dateLabel(day.date)}</td><td>${badge(day.status)}</td>
          <td class="number">${day.volume_ml == null ? '—' : litres(day.volume_ml)}</td>
          <td class="number">${day.charge_paise === null ? '—' : money(day.charge_paise)}</td></tr>`).join('')
          || '<tr><td colspan="4">No subscription days this month.</td></tr>'}</tbody>
      </table></div></section>
    <div class="stack">${quantityPanel(data.today_quantity, today)}
    <section class="card stack"><div><h2>Pause deliveries</h2>
      <p class="muted">Both dates are included. Deliveries resume the next day unless you resume sooner.</p></div>
      <form id="pause-form" class="stack">
        <label>First day to skip<input name="start" type="date" min="${today}" required></label>
        <label>Last day to skip<input name="end" type="date" min="${today}" required></label>
        <button type="submit">Schedule pause</button>
      </form>
      <div><h2>Current and upcoming pauses</h2>${pauses || '<p class="muted">No pauses scheduled.</p>'}</div>
    </section></div></div>`;
}

function filterControls(label, options = []) {
  return `<div class="filters">
    <label>${label}<input type="search" data-search autocomplete="off" placeholder="Search by name"></label>
    ${options.length ? `<label>Status<select data-filter>
      <option value="">All statuses</option>${options.map((status) => `<option>${status}</option>`).join('')}
    </select></label>` : ''}
  </div><p class="muted" data-no-results role="status" hidden>No matches. Try a different search or filter.</p>`;
}

function staffView({ data, today }) {
  const pending = data.filter((stop) => stop.status === 'Pending').length;
  const delivered = data.filter((stop) => stop.status === 'Delivered').length;
  const activeStops = pending + delivered;
  const progress = activeStops ? `<div class="route-progress">
    <label for="route-progress">${delivered} of ${activeStops} scheduled stops complete</label>
    <progress id="route-progress" value="${delivered}" max="${activeStops}"></progress>
  </div>` : '';
  return hero('Delivery staff', 'Today’s route', dateLabel(today),
    metric('To deliver', pending) + metric('Delivered', delivered) + metric('Paused', data.length - pending - delivered) + progress)
    + `<section class="card"><div class="toolbar"><h2>Delivery stops</h2>
      <button type="button" class="secondary" data-refresh>Refresh route</button></div>
      ${data.length ? filterControls('Find a stop', ['Pending', 'Delivered', 'Paused']) : ''}
      ${data.map((stop) => `<article class="stop" data-item data-name="${escape(stop.name)}" data-item-status="${escape(stop.status)}">
        <div class="stop-name"><span class="stop-number">${escape(stop.stop_number)}</span><div><strong>${escape(stop.name)}</strong>
        <div class="muted">${escape(stop.address)} · ${litres(stop.daily_ml)}</div></div></div>
        <div class="stop-actions">${badge(stop.status)}${stop.status === 'Pending'
          ? `<button type="button" data-deliver="${escape(stop.id)}" data-day="${today}" data-volume="${stop.daily_ml}"
              aria-label="Mark ${escape(stop.name)} delivered">Mark delivered</button>` : ''}</div>
      </article>`).join('') || '<p>No stops scheduled today.</p>'}</section>`;
}

function paymentRow(bill, month) {
  const paid = bill.paid_paise || 0;
  const due = Math.max(bill.charge_paise - paid, 0);
  const status = due ? (paid ? 'Part paid' : 'Unpaid') : (paid ? 'Paid' : 'No charge');
  const action = (record, label, expected) => `<button type="button" class="secondary" data-payment="${record}"
    data-household="${escape(bill.id)}" data-month="${month}" data-amount="${expected}"
    aria-label="${label} for ${escape(bill.name)}">${label}</button>`;
  return `<tr data-item data-name="${escape(bill.name)}" data-item-status="${status}">
    <td>${escape(bill.name)}</td><td class="number">${bill.delivery_count}</td>
    <td class="number">${litres(bill.volume_ml)}</td><td class="number">${money(bill.charge_paise)}</td>
    <td class="number">${money(paid)}</td><td class="number">${money(due)}</td>
    <td>${badge(status)}</td><td><div class="payment-actions">
      ${due ? action('paid', paid ? 'Mark balance paid' : 'Mark paid', bill.charge_paise) : ''}
      ${paid ? action('clear', 'Clear payment', paid) : ''}
    </div></td></tr>`;
}

function ownerView({ data, month, today }) {
  const total = data.reduce((sum, bill) => sum + bill.charge_paise, 0);
  const paid = data.reduce((sum, bill) => sum + (bill.paid_paise || 0), 0);
  const outstanding = data.reduce((sum, bill) => sum + Math.max(bill.charge_paise - (bill.paid_paise || 0), 0), 0);
  return hero('Owner account', 'Monthly billing', monthLabel(month),
    metric('Total billed', money(total)) + metric('Received', money(paid)) + metric('Outstanding', money(outstanding)))
    + `<section class="card"><h2>Household bills</h2>
      <p class="muted">Record payments after you receive them. Any new deliveries add to the outstanding balance.</p>
      ${monthInput(month, today)}
      ${data.length ? filterControls('Find a household', ['Unpaid', 'Part paid', 'Paid', 'No charge']) : ''}
      <div class="table-wrap" tabindex="0" role="region" aria-label="Household bills and payments"><table aria-label="Monthly household bills"><thead><tr>
        <th scope="col">Household</th><th scope="col" class="number">Deliveries</th>
        <th scope="col" class="number">Volume</th><th scope="col" class="number">Bill</th>
        <th scope="col" class="number">Received</th><th scope="col" class="number">Due</th>
        <th scope="col">Status</th><th scope="col">Payment</th></tr></thead>
      <tbody>${data.map((bill) => paymentRow(bill, month)).join('')
        || '<tr><td colspan="8">No households for this month.</td></tr>'}</tbody></table></div></section>`;
}

async function dashboard(month = activeMonth) {
  const version = ++requestVersion;
  const { data, error } = await client.rpc('dairy_dashboard', { p_month: month || null });
  if (version !== requestVersion) return false;
  if (error) throw error;
  const previousSearch = screen.querySelector('[data-search]')?.value;
  const previousStatus = screen.querySelector('[data-filter]')?.value;
  activeMonth = data.month;
  screen.innerHTML = { household: householdView, staff: staffView, owner: ownerView }[data.role](data);
  const search = screen.querySelector('[data-search]');
  const filter = screen.querySelector('[data-filter]');
  if (search && previousSearch) search.value = previousSearch;
  if (filter && previousStatus) filter.value = previousStatus;
  applyFilters();
  if (data.role === 'staff') activeMonth = undefined;
  return true;
}

function setSession(session) {
  const nextUser = session?.user.id ?? null;
  if (userId === nextUser) return;
  userId = nextUser;
  ++requestVersion;
  activeMonth = undefined;
  logout.hidden = !userId;
  notify();
  if (!userId) {
    showLogin();
    return;
  }
  screen.innerHTML = '<p role="status">Loading your account…</p>';
  const expectedUser = userId;
  dashboard().catch((error) => {
    if (userId !== expectedUser) return;
    screen.innerHTML = '<section class="card"><h1>Account unavailable</h1><button type="button" data-refresh>Try again</button></section>';
    notify(error.message, true);
  });
}

async function action(button, run) {
  if (busy) return;
  busy = true;
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  }
  const originalUser = userId;
  notify();
  try {
    await run();
  } catch (error) {
    if (userId === originalUser) notify(error.message || 'Something went wrong. Please try again.', true);
  } finally {
    busy = false;
    if (button?.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

async function save(functionName, params, message) {
  const originalUser = userId;
  const { error } = await client.rpc(functionName, params);
  if (error) throw error;
  if (userId !== originalUser) return;
  try {
    if (await dashboard()) notify(message);
  } catch {
    if (userId === originalUser) notify(`${message} Refresh to see the update.`);
  }
}

screen.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!client) return;
  const form = event.target;
  const fields = new FormData(form);
  action(event.submitter, async () => {
    if (form.id === 'login-form') {
      const { error } = await client.auth.signInWithPassword({
        email: fields.get('email').trim(), password: fields.get('password'),
      });
      if (error) throw new Error('Sign-in failed. Check your email and password and try again.');
    } else if (form.id === 'month-form') {
      await dashboard(`${fields.get('month')}-01`);
    } else if (form.id === 'quantity-form') {
      await save('dairy_set_quantity', { p_day: form.dataset.day, p_volume_ml: Math.round(Number(fields.get('litres')) * 1000) },
        'Today’s milk quantity updated.');
    } else if (form.id === 'pause-form') {
      await save('dairy_pause', { p_start: fields.get('start'), p_end: fields.get('end') }, 'Pause scheduled.');
    }
  });
});

function applyFilters() {
  const search = screen.querySelector('[data-search]');
  if (!search) return;
  const term = search.value.trim().toLocaleLowerCase('en-IN');
  const status = screen.querySelector('[data-filter]')?.value;
  let matches = 0;
  for (const item of screen.querySelectorAll('[data-item]')) {
    item.hidden = !item.dataset.name.toLocaleLowerCase('en-IN').includes(term)
      || Boolean(status && item.dataset.itemStatus !== status);
    if (!item.hidden) matches += 1;
  }
  screen.querySelector('[data-no-results]').hidden = matches !== 0;
}

screen.addEventListener('input', (event) => {
  if (event.target.matches('[data-search]')) applyFilters();
});
screen.addEventListener('change', (event) => {
  if (event.target.matches('[data-filter]')) applyFilters();
  if (event.target.matches('#pause-form [name="start"]')) {
    const end = screen.querySelector('#pause-form [name="end"]');
    end.min = event.target.value || event.target.min;
    if (end.value && end.value < end.min) end.value = end.min;
  }
});

screen.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.hasAttribute('data-password')) {
    const password = screen.querySelector('#password');
    password.type = password.type === 'password' ? 'text' : 'password';
    button.textContent = password.type === 'password' ? 'Show' : 'Hide';
  }
  if (button.hasAttribute('data-moo')) {
    const card = button.closest('.cow-card');
    const caption = card.querySelector('.cow-caption');
    const status = caption.textContent;
    if (card.classList.contains('is-mooing')) return;
    card.classList.add('is-mooing');
    caption.textContent = 'Moo!';
    setTimeout(() => {
      card.classList.remove('is-mooing');
      caption.textContent = status;
    }, 1100);
    return;
  }
  if (!userId) return;
  if (button.hasAttribute('data-refresh')) action(button, () => dashboard());
  if (button.dataset.resume) action(button, () =>
    save('dairy_resume', { p_pause: button.dataset.resume }, 'Pause ended or cancelled.'));
  if (button.dataset.deliver) action(button, () =>
    save('dairy_deliver', {
      p_household: button.dataset.deliver, p_day: button.dataset.day, p_expected_ml: Number(button.dataset.volume),
    }, 'Delivery recorded.'));
  if (button.dataset.payment) {
    const paid = button.dataset.payment === 'paid';
    if (!paid && !window.confirm('Clear the recorded payment for this household and month?')) return;
    action(button, () => save('dairy_set_payment', {
      p_household: button.dataset.household, p_month: button.dataset.month, p_paid: paid,
      p_expected_paise: Number(button.dataset.amount),
    }, paid ? 'Payment recorded.' : 'Payment cleared.'));
  }
});

logout.addEventListener('click', () => action(logout, async () => {
  const { error } = await client.auth.signOut({ scope: 'local' });
  if (error) throw error;
}));

if (client) {
  client.auth.onAuthStateChange((_event, session) => setTimeout(() => setSession(session), 0));
} else {
  showLogin();
  notify('Set the Supabase URL and publishable key to connect this app.', true);
}
