# Automatic supplier status reconciliation activation and rollback (Phase 02H.10B)

## What this phase does

After automatic (or manual) supplier submission leaves an order in `processing` / `supplier_status=pending` with a stored `supplier_reference`, the Edge Runtime main worker polls DT One through the existing `fulfill-topup` `mode=reconcile` path (same Check Status GET). It never creates a new supplier transaction, never changes payment or refund accounting, and never marks delivery solely because a fulfillment intent row is `completed`.

## Defaults

| Variable | Default | Effect |
|---|---|---|
| `BOULIO_AUTO_FULFILLMENT` | `disabled` | Worker does not submit to DT One |
| `BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS` | empty | No order is automatically submitted even if fulfillment is enabled |
| `BOULIO_AUTO_RECONCILE` | `disabled` | Worker does not poll DT One status |
| `BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS` | empty | No order is automatically reconciled even if reconcile is enabled |

Manual Admin Check Status remains available regardless of these flags.

## Experiment #003 activation sequence

Authorize a newly created order **before payment** without exposing administrative credentials:

1. Keep all automation flags disabled in production until the steps below.
2. Create the Experiment #003 checkout order through the normal app flow and copy its order UUID from Admin Fulfillment (or the order create response). Do not pay yet.
3. On the host, set both allowlists to that UUID only (env file or secret store — never commit values):
   - `BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS=<order-uuid>`
   - `BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS=<order-uuid>`
4. Redeploy / restart Edge Runtime so the main worker reads the allowlists while flags remain disabled. Confirm logs show no DT One calls.
5. Set `BOULIO_AUTO_FULFILLMENT=enabled` and `BOULIO_AUTO_RECONCILE=enabled`, then restart Edge Runtime again.
6. Complete payment for the authorized order only.
7. Expected path:
   - Payment confirms → durable fulfillment intent enqueued
   - Auto-fulfillment submits once → order `processing` / supplier `pending` with a reference (intent may become `completed` at submission)
   - Auto-reconcile polls the same reference until DT One reports delivered, rejected, or the attempt window stops
   - Successful delivery is only when order `status=completed` and `supplier_status=successful`
8. Unauthorized orders remain untouched. Historical orders outside the allowlist are never scanned.
9. If supplier status stays unresolved after the bounded window, Admin Fulfillment still shows Needs Review and Check Status remains available. No automatic refunds are issued.

## Rollback

1. Set `BOULIO_AUTO_RECONCILE=disabled` and/or clear `BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS`.
2. Optionally also set `BOULIO_AUTO_FULFILLMENT=disabled` / clear its allowlist.
3. Restart the Edge Runtime container.
4. Manual Check Status / Live Manual recovery continue to work. Do not delete supplier references.

## Safety notes

- Empty reconcile allowlist ⇒ no automatic status lookups even when `BOULIO_AUTO_RECONCILE=enabled`.
- Interrupted supplier claims left in `supplier_status=processing` become eligible only after the shared stale-claim threshold (5 minutes). Active claims are not raced; references are preserved and airtime is never resent.
- Refunded (or partially refunded) orders with an existing supplier reference may still be reconciled read-only; claim / automatic send stay blocked.
- `fulfill-topup` `mode=automatic` independently enforces `BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS` (empty ⇒ fail closed), even if invoked outside the main worker.
- One reconcile tick processes at most one due order; overlapping ticks are suppressed in-process.
- Attempt history and stop markers live in `fulfillment_action_logs` (`action=auto_reconcile`), so worker restarts preserve eligibility and backoff.
- No new migration is required for Phase 02H.10B.
