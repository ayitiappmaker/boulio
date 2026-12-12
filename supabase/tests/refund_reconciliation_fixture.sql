-- Minimal schema for Phase 02H.6A refund RPC integration tests.
-- Isolated database only. Never run against production.

\set ON_ERROR_STOP on

create extension if not exists pgcrypto;

create table if not exists public.topup_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid,
  carrier text not null check (carrier in ('Digicel', 'Natcom')),
  product_type text not null check (product_type in ('airtime', 'data')),
  product_name text not null,
  recipient_phone text not null,
  recipient_name text not null default 'Test',
  amount_usd numeric(10,2) not null check (amount_usd > 0),
  service_fee_usd numeric(10,2) not null check (service_fee_usd >= 0),
  total_usd numeric(10,2) not null,
  status text not null default 'pending_payment'
    check (status in ('draft', 'pending_payment', 'paid', 'processing', 'completed', 'failed', 'refunded', 'cancelled')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid', 'pending', 'paid', 'failed', 'refunded')),
  supplier_status text not null default 'not_sent'
    check (supplier_status in ('not_sent', 'processing', 'pending', 'successful', 'failed')),
  supplier_reference text,
  stripe_payment_intent_id text,
  stripe_checkout_session_id text,
  paid_at timestamptz,
  payment_provider text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint topup_orders_total_check check (total_usd = amount_usd + service_fee_usd)
);
