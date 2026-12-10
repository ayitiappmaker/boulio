# Natcom Airtime $5 sandbox mapping

This note records one verified DT One sandbox product. It does not change the
production catalog, customer prices, or payment settings. The mapping SQL in
`supabase/sql/sandbox/` runs only against a database named `boulio_sandbox`.

The product fields below come from a read-only `GET /v1/products/9762`
response that returned HTTP 200. This environment did not repeat that request.

## Verified supplier product

| Field | Value |
| --- | --- |
| Product ID | 9762 |
| Operator | Natcom Haiti |
| Operator ID | 1703 |
| Country | HTI |
| Product type | FIXED_VALUE_RECHARGE |
| Service | Mobile / Airtime |
| Destination denomination | 5 USD |
| Recipient benefit | 647.21 HTG CREDITS |
| Promotion bonus | 0 |
| Wholesale price | 4.63 USD |
| Wholesale fee | 0 USD |
| DT One retail price | 5.15 USD |
| Required identifier | mobile_number |
| Availability | INTERNATIONAL |

The destination denomination of 5 USD is what the supplier prices. The
recipient benefit of 647.21 HTG is what the phone receives. Those are
different values and are stored in different metadata fields.

Supplier wholesale price, wholesale fee, and supplier retail price are
recorded in this note only. They are not stored in
`external_product_metadata`.

## Customer price

The catalog price is unchanged:

| Field | Amount |
| --- | --- |
| Airtime price | 5.00 USD |
| Service fee | 0.99 USD |
| Total customer payment | 5.99 USD |

The DT One retail price of 5.15 USD is not the Boulio customer price.

## Transaction economics

| Item | Amount | Status |
| --- | --- | --- |
| Customer payment | 5.99 USD | Catalog price |
| Supplier cost | 4.63 USD | Verified wholesale price; wholesale fee is 0 |
| Gross profit before payment processing | 1.36 USD | 5.99 − 4.63 |
| Stripe processing cost | — | Unverified |
| Other direct costs | none identified | — |
| Net transaction contribution | — | Unverified until the Stripe cost is known |
| Contribution margin | — | Unverified until the Stripe cost is known |

The 0.99 USD service fee is not profit. Gross profit is the customer total
minus the verified wholesale cost.

## Display fields

`external_product_metadata.recipient_receives` is `647.21 HTG`.
`benefit_amount` is 647.21 and `recipient_currency` is HTG. The supplier
denomination is `supplier_destination_amount` 5 with
`supplier_destination_currency` USD, so the recipient helper does not treat
5 USD as the amount the recipient receives.

Screen layout remains deferred to Issue #29.

## Customer catalog exposure

`fetchActiveTopUpProducts` selects `external_product_metadata` and copies
that object through unchanged. The policy "Public read active topup products"
allows select of every active catalog row, and the table has no separate
supplier-cost column. A customer catalog response therefore contains exactly
the keys stored in that metadata document. The sandbox mapping stores
identification, fulfillment, and recipient-display fields only.

## Atomic sandbox scripts

Both sandbox scripts run as one explicit transaction and set psql
`ON_ERROR_STOP`. Validation runs after the update and before `commit`. A
failed check aborts the transaction, so the database keeps the state from
before the script. The apply script updates a row only when that row is
unmapped or already mapped to DT One product 9762. A different existing
mapping is left in place.

`natcom-airtime-5-only-active.sql` then deactivates every other catalog row.
It also refuses every database except `boulio_sandbox`. The sandbox prepare
script runs the mapping first and this catalog limit second. Production is
unchanged.
