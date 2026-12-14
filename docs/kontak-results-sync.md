# Restricted Kontak results synchronization

This change stages a server-only reader of Kontak's restricted result feed. It is **disabled by default**. Do not deploy or enable it before Phase 04G confirms production eligibility, redistribution permission, Kontak's canonical uniqueness index, and a writer cutover plan.

## Contract and storage

The worker calls `GET /api/integrations/boulio/lottery-results` with inclusive `from`/`to` dates (at most seven days), a server-side bearer key, and bounded sequential pages. It validates every returned state, game, session, date, digit string, source URL, verification status, and timestamp before any database write. The complete response is deduplicated by `(state, game, draw, result_date)`; differing duplicate pages fail the run. Pick 3 and Pick 4 are separate identities. Empty results create no rows. The worker does not delete absent rows or call settlement.

Migration `20261213_000024_boulio_lottery_night_session.sql` must be applied first. New migration `20261214_000025_boulio_kontak_result_metadata.sql` retains Georgia Night, admits Texas and the state-specific Morning sessions, and adds nullable `verification_status`, `verified_at`, and `correction_version` columns. Existing records and the existing unique index remain intact. The worker inserts only missing identities through the private loopback PostgREST gateway. Existing rows are compared; a difference, including changed provenance or verification metadata, is a conflict for independent review. It does not update them. Corrections require a separate approved reconciliation procedure. A concurrent unique conflict is reported, never overwritten.

The `source` column stores Kontak's `source_attribution` URL. `source_matched` remains distinct from `formally_verified` in storage and the results screen. `verified_at` is populated only for formal verification. The current Kontak contract emits `correction_version: null`; this migration rejects a non-null value until correction handling is explicitly designed.

## Configuration and staged operation

Set `KONTAK_RESULTS_BASE_URL` to the HTTPS Kontak origin and `BOULIO_RESULTS_API_KEY` to the dedicated restricted-feed credential in the **server-only** deployment environment. Existing `GATEWAY_PORT` and `SERVICE_ROLE_KEY` are used only on the Contabo host; never put either key in `EXPO_PUBLIC_` variables. `BOULIO_KONTAK_SYNC_ENABLED` defaults to `false` and the script exits before any request when it is not exactly `true`.

For an isolated test, use `kontak_results_sync.py --from YYYY-MM-DD --to YYYY-MM-DD`; the range is one to seven inclusive days. The example systemd service uses `--previous-day` and the example timer runs at 03:30 America/New_York. Neither unit is enabled by this change. The worker uses a separate lock file, 15-second request timeouts, a 256 KB response bound, and a 100-page cap. No automatic historical recovery is configured.

## Cutover and rollback

Phase 04G must compare Kontak results with existing Florida/New York rows and resolve every conflict, verify source eligibility and redistribution, and confirm the Kontak unique index in production. It must prevent competing writers for each drawing identity before enabling this timer. Keep the Florida/New York timers running until that reviewed cutover; do not activate Georgia's independent collector. If sync fails after cutover, disable this timer and restore the previous writer only after identity reconciliation. Preserve all existing verified rows. Database migration rollback is intentionally not automatic because rows may use new states/sessions; disable the worker first, then review any new rows before reverting schema.

## Remaining limits

The Kontak feed is not a frozen snapshot. Cross-page conflicts fail the run, but source changes after a completed run require independent reconciliation. The status of legacy rows remains inferred by the existing UI from their source; new Kontak rows carry explicit verification metadata. Production authorization and live feed coverage are not tested here.
