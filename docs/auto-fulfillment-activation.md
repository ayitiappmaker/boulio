# Automatic fulfillment activation and rollback (Phase 02H.10A)

## What this phase does

After the first verified Stripe payment confirmation, `confirm_topup_payment` inserts one durable row into `topup_fulfillment_intents` in the same database transaction (after pending-refund drain).

The Edge Runtime main worker polls that table and, only when automation is enabled and the order is beta-authorized, calls the existing `fulfill-topup` `mode=automatic` path. Supplier submission still uses `claim_topup_fulfillment`. Ambiguous supplier outcomes are marked `needs_review` and are not blindly resent.

The Stripe webhook does not call DT One and does not hold a supplier request open.

## Defaults

| Variable | Default | Effect |
|---|---|---|
| `BOULIO_AUTO_FULFILLMENT` | `disabled` | Worker does not submit to DT One |
| `BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS` | empty | No order is automatically submitted even if the flag is enabled |

Manual Admin Fulfillment (`dry_run` / `live_manual` / `check_status`) remains available regardless of the flag.

## Activation (beta)

1. Apply migration `20261212_000023_boulio_auto_fulfillment_intents.sql` during a normal deploy window.
2. Redeploy Edge Runtime so `auto-fulfillment-loop.ts` is loaded.
3. Keep `BOULIO_AUTO_FULFILLMENT=disabled` until ready.
4. Set `BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS` to a comma-separated list of **new** paid order UUIDs that are explicitly authorized for beta. Historical paid orders without intent rows are never scanned.
5. Set `BOULIO_AUTO_FULFILLMENT=enabled`.
6. Restart the Edge Runtime container so the main worker reads the new env values.
7. Confirm the beta order intent moves from `pending` → `processing` → `completed` / `failed` / `needs_review`, and that Admin Fulfillment still shows supplier evidence.

## Rollback

1. Set `BOULIO_AUTO_FULFILLMENT=disabled` (or clear the beta allowlist).
2. Restart the Edge Runtime container.
3. Manual fulfillment continues to work. Pending intents remain durable but are not processed.
4. Do not delete supplier references. Use Admin Check Status / Live Manual recovery for unresolved rows.

## Safety notes

- Duplicate Stripe webhooks do not create a second intent (`order_id` primary key + `already_enqueued`).
- Refunded or partially refunded orders are not enqueued after drain; worker also cancels blocked intents.
- Worker restart reclaims stale `processing` intents after five minutes.
- A completed fulfillment intent means automatic submission finished, not that airtime delivery succeeded. Delivery confirmation still requires verified supplier evidence (`status=completed` and `supplier_status=successful`). See `docs/auto-reconcile-activation.md` for Phase 02H.10B status polling.
