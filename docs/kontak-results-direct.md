# Direct Kontak lottery results

The existing Results screen requests one selected drawing date from Boulio's read-only `kontak-lottery-results` Edge Function. The function calls Kontak's restricted results API with a dedicated server-only bearer credential. It returns only validated public display fields. It does not use Boulio's service-role key, write a database, invoke settlement, or schedule work.

## Disabled mode and configuration

`BOULIO_KONTAK_RESULTS_ENABLED` defaults to `false`. While disabled, the function returns `{ "mode": "disabled" }` without contacting Kontak, and the mobile read path continues using Boulio's existing `lottery_results` table. The client also uses that path when an older deployment has no function (404). Once enabled, Kontak errors produce an unavailable state; they do not silently substitute old Boulio rows.

Set `KONTAK_RESULTS_BASE_URL` to the exact HTTPS Kontak origin and `BOULIO_RESULTS_API_KEY` to the dedicated restricted-feed credential in the Boulio **server** environment. Never place either value in `EXPO_PUBLIC_` settings. The Edge Function router passes only these settings and the enabled flag to the result function; it does not pass `SUPABASE_SERVICE_ROLE_KEY`. The function rejects upstream redirects and applies a 20-second overall deadline, 6-second per-page timeout, 128 KB page limit, 20-page limit, and 500-component total limit. The existing Envoy gateway has a route-specific 60-request-per-minute flood limit for this public function.

The upstream request uses `from` and `to` equal to the selected date and follows `next_page`. Results are validated for state, game, session, local drawing date, exact digits, HTTPS source attribution, and verification metadata; identical page duplicates are deduplicated and conflicting duplicates fail the whole response. Texas Sunday and Tennessee Sunday Morning/Midday rows fail validation. Pick 3 and Pick 4 remain independent. `source_matched` is displayed separately from `formally_verified`. Empty eligible results stay empty, and the user can pull to refresh the selected date for newly published results. Late responses for an earlier date are ignored.

## Existing records and review boundary

No Boulio result rows or migrations are changed. Migration `20261213_000024_boulio_lottery_night_session.sql` remains in the repository. Existing Florida and New York timers remain active. Production activation, Kontak eligibility and redistribution rights, live coverage, and writer cutover remain Phase 04G decisions. Deploying these files is prohibited in this phase.
