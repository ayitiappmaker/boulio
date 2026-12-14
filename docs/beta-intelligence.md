# Minimum beta intelligence

PostHog events are behavioral signals, not financial records. Autocapture and
session replay stay disabled. Events contain only fixed categories, product
identifiers, price, carrier, and customer kind; no contact details, credentials,
tokens, or exception text are sent. `app_launched` fires once per process with
`first_install_launch` based on a local marker; `app_foregrounded` fires after
a background return, with a 30-second debounce. Registration is emitted only
when Supabase returns a new identity. Verification is emitted for a successful
signup callback, not a recovery or sign-in link. Identity events are deduped
in process; use backend auth records for canonical account counts.
The SDK retains anonymous identity only in memory, so unique anonymous-user
counts across launches are approximate. Signed-in users are identified by
internal user ID at launch.

## Read-only database scorecard

Run with a read-only database role. Set `:start_at` and `:end_at` to UTC
timestamptz bounds; the end is exclusive. Aggregate results only. Do not
export recipient or customer contact fields.

```sql
-- Confirmed purchases, first and repeat purchase orders by paid customer.
with paid as (
  select id, user_id, paid_at, total_usd, coalesce(refunded_amount_usd, 0) refunded_usd,
         row_number() over (partition by user_id order by paid_at, id) purchase_number
  from public.topup_orders
  where payment_status in ('paid', 'refunded') and paid_at is not null
)
select count(*) filter (where purchase_number = 1) first_purchases,
       count(*) filter (where purchase_number > 1) repeat_purchases,
       count(distinct user_id) customers,
       count(*) confirmed_purchases,
       sum(total_usd) gross_charged_usd,
       sum(refunded_usd) refunded_usd,
       sum(total_usd - refunded_usd) net_collected_usd
from paid
where paid_at >= :start_at and paid_at < :end_at;

-- Current payment outcomes for orders created in the window.
select payment_status, count(*) orders
from public.topup_orders
where created_at >= :start_at and created_at < :end_at
group by payment_status;

-- Supplier outcomes and recorded payment-confirmation-to-completion duration.
select o.supplier_status, count(*) orders,
       avg(extract(epoch from (i.completed_at - o.paid_at)))
         filter (where i.completed_at is not null and o.paid_at is not null)
         avg_confirmation_to_completion_seconds
from public.topup_orders o
left join public.topup_fulfillment_intents i on i.order_id = o.id
where o.created_at >= :start_at and o.created_at < :end_at
group by o.supplier_status;
```

Order `created_at` is an order cohort timestamp, not the Stripe payment time.
The duration covers only orders with a completed automatic fulfillment intent;
it starts at payment confirmation, not checkout initiation. Exact Stripe
fees and actual DT One supplier costs are not stored as authoritative columns
in these tables. Reconcile those amounts against Stripe balance transactions
and DT One transaction records before calculating contribution. Never infer
costs or fees from catalog prices or PostHog events.

## Event-delivery check before APK distribution

In a test build with the intended `EXPO_PUBLIC_POSTHOG_KEY` and host, open the
PostHog project Live Events view. Launch a fresh install, background and resume
the app twice within 30 seconds, register a new test account, and complete its
signup verification link. Confirm one `app_launched` with
`first_install_launch=true`, one `app_foregrounded`, `account_registered`, and
`account_verified`. Repeat launch and verify the first-install property is
false. Trigger a controlled render error only in a local test build and confirm
`application_error` contains `category=render` with no exception text. Check
the existing product, checkout, and payment-sheet events with synthetic flows.
Inspect every event's properties for contact data, tokens, and secrets. Record
receipt timestamps and build identifier. This procedure is not evidence that
events reached PostHog until it is performed in the dashboard.
