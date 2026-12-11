# Vijayanagar Dairy

A mobile-friendly milk delivery tracker for a fictional dairy in Vijayanagar, Mysuru. The app uses Vite for the web interface and Supabase Auth and PostgreSQL for the backend.

| Account | What it can do |
| --- | --- |
| Household | Change today’s milk quantity, pause or resume deliveries, and see its running bill and monthly delivery history |
| Delivery staff | See today's route and mark pending deliveries complete from a phone |
| Owner | View bills by month, mark payments received, and see what is still owed |

Recorded deliveries cost ₹56 per litre. Paused days and days without a recorded delivery carry no charge. Each delivery stores the volume and rate used at the time so later changes to the subscription do not change past charges. Delivery dates use Asia/Kolkata. A household can pause today's delivery until staff records it. Resuming takes effect today and preserves earlier paused days.

## Set up Supabase

1. Create a Supabase project. In the SQL Editor, run the [initial schema](supabase/migrations/202612100001_dairy.sql), then the [quantity and payment migration](supabase/migrations/202612110001_quantities_and_payments.sql). If the initial schema is already installed, run only the new migration. Apply it before using the updated frontend.
2. For a demo project, run [the optional seed](supabase/seed.sql) once. It creates eight fictional subscriptions, includes Khan's 5th–9th and Reddy's 20th–22nd pauses, and records sample deliveries through yesterday outside the pause periods. The current and previous months both have sample data.
3. Disable public sign-up in Supabase Authentication. Create accounts under **Authentication → Users** using distinct email addresses and passwords. Copy each user's UUID and assign access through the SQL Editor as shown below. Sample billing data does not create Auth users or passwords.
4. Copy the project URL and publishable key into a local `.env` using [.env.example](.env.example). The web app uses only the publishable key. Keep Supabase secret and service-role keys out of the frontend and repository.

Replace the three UUID placeholders before running this example:

```sql
insert into public.dairy_accounts (user_id, role) values
  ('<owner-user-uuid>', 'owner'),
  ('<staff-user-uuid>', 'staff');

insert into public.dairy_accounts (user_id, role, household_id)
select '<household-user-uuid>'::uuid, 'household', id
from public.households where stop_number = 2;
```

The example links the household account to Rao. Repeat the household statement with the relevant user UUID and route stop for other households. For live subscriptions, create household rows in the SQL Editor with a unique stop number, name, route address, daily volume in millilitres and start date. Set an end date to stop future deliveries. To revoke app access, remove the corresponding row from `dairy_accounts`.

## Daily quantities and monthly payments

Customers can change **Today’s milk quantity** before staff records delivery. The subscription quantity still applies on other days. For zero milk, schedule a pause. If staff still has an older quantity on screen, refresh the route before marking the stop delivered.

In **Monthly billing**, the owner can select the month, filter households by payment status, and click **Mark paid** after receiving the amount shown. **Received** and **Outstanding** are totals for the selected month. The app records the bill amount at the time the owner marks it paid. If more deliveries are recorded later, only the additional amount becomes due. Use **Clear payment** to correct a mistaken entry. Payments are tracked manually.

## Run locally

Use Node.js 22.12 or later.

```sh
npm ci
npm run dev
```

Sign in with each provisioned account to check its dashboard. On the owner dashboard, choose the previous month for a complete sample bill. On a staff account, mark a pending stop delivered and then refresh the matching household dashboard to see the recorded charge.

```sh
npm test
npm run build
```

The automated test runs the migration and seed in embedded PostgreSQL with Supabase-style roles. It covers role isolation, pause conflicts, early resumption, duplicate delivery submissions, and monthly bill amounts.

For deployment, use an HTTPS static host with build command `npm run build` and publish directory `dist`. Set the same two `VITE_SUPABASE_*` variables in the host's build environment. Serve the app at the site root.

## Access and billing integrity

Supabase Auth handles identity. PostgreSQL checks the database-assigned role on every app operation. Row-level security is enabled on all app tables and API clients have no direct table grants. The exposed functions return role-specific data and derive the household identity from the authenticated account. Staff can only record deliveries for the current Mysuru date and cannot record a paused stop or submit a charge. A household lock serializes pauses and delivery recording, and the delivery primary key prevents duplicate billing.
