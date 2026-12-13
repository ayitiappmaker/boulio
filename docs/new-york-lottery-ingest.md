# New York official lottery ingest (Phase 04C)

## Source assessment, 2026-12-12

- Official state dataset: https://data.ny.gov/d/hsys-3def and machine-readable https://data.ny.gov/resource/hsys-3def.json
- Public HTTPS JSON GET succeeded without credentials. The response exposes `draw_date`, separate `midday_daily`, `evening_daily`, `midday_win_4`, and `evening_win_4` text fields. Lucky Sum and Booster fields are ignored.
- The seven completed Eastern calendar days before the December 12 Evening drawing were **December 5–11, 2026**. After that drawing, the seven-day window is **December 6–12**. A read-only dry run after the Evening boundary measured **28/28** expected slots: 28 verified, 0 missing, 0 conflicting, 0 failed writes. This measures source coverage only; no production records were inserted. If today's results have not yet been published, they are reported as missing.
- The source strips leading zeros from some text fields: `midday_daily: "7"` on December 11 and `midday_win_4: "607"` on December 7. Fixed-width left zero padding yields `007` and `0607` respectively. The [Lottery's visible past-results page](https://nylottery.ny.gov/all-winning-numbers?game=numbers) showed **0‑0‑7** for Numbers Midday on December 11; its [Win 4 view](https://nylottery.ny.gov/all-winning-numbers?game=win4) showed **0‑6‑0‑7** for December 7 Midday. Digit order is retained. Values exceeding the game width or containing non-digits are rejected.
- At approximately **11:37 PM Eastern on December 12**, the state dataset's latest row was **December 11**. HTTP headers reported `X-SODA2-Truth-Last-Modified: Sat, 12 Dec 2026 10:01:38 GMT`. It is retained for historical backfill and recovery.
- The official Numbers and Win 4 draw-game pages use the public same-origin `https://nylottery.ny.gov/nyl-api/games/all/draws` JSON endpoint. A December 12 **11:50 PM Eastern** request returned both December 12 sessions for both games, while the state dataset still ended December 11. It exposes explicit `drawPeriod` values (1 Midday, 2 Evening), `status: 22` for published draws, and ordered single-digit `results[].primary` arrays. The response also contains future draws without results, which the parser skips. Its public fallback (`/drupal-api/api/all/draw_games_fallback?_format=json`) was inspected but is not used. No login, API key, or access bypass was needed.
- The current endpoint returned ten draws per game, so it is used for recent results while the state dataset supplies older backfill. Fourteen overlapping slots matched exactly in a direct comparison. Conflicting identities across the two official sources are excluded. Source failures are isolated so one can still supply unaffected slots.
- HTTP response headers for the current endpoint included `cache-control: no-store` but also `cf-cache-status: HIT` and `age: 40`; publication latency and practical cache delay still require live measurement. The current source was available the same day, but a five-minute publication or ingestion target has **not** been proven.
- Neither sampled endpoint sent a rate-limit header. Sustained rate limits and automated-access terms were not independently established. The timer makes bounded requests; HTTP failures are reported and retried a finite number of times.

The worker maps Numbers to existing `Pick 3` and Win 4 to `Pick 4`, with `New York` state and explicit `Midday`/`Evening` sessions. It uses the existing `lottery_results` table and private loopback gateway. **No migration is needed.** The New York service, timer, lock, and parser are separate from Florida.

## Deploy after independent review

1. On Contabo, verify outbound HTTPS to `data.ny.gov`, and confirm the existing isolated `/usr/local/lib/boulio-lottery/venv` and private gateway are operational. No new Python packages are required.
2. Install `deploy/self-hosted/scripts/new_york_lottery_parse.py` and `new_york_lottery_ingest.py` into `/usr/local/lib/boulio-lottery/` with mode `0755`. Keep `BOULIO_DEPLOY_ROOT` pointing to the deployed `deploy/self-hosted` tree with `GATEWAY_PORT` and `SERVICE_ROLE_KEY`. The worker accepts only a numeric port and service-role JWT and writes to `127.0.0.1`.
3. Install the three `boulio-new-york-lottery-*.service` and `.timer` examples into `/etc/systemd/system/`. Run `systemctl daemon-reload` and `systemd-analyze verify /etc/systemd/system/boulio-new-york-lottery-ingest.timer`. The timer uses Eastern timezone-qualified `OnCalendar` events after 2:30 PM and 10:30 PM, `Persistent=true`, and a three-day recovery window. The separate lock prevents overlap. Each invocation retries at most three times, 30 seconds apart; subsequent timer events provide further bounded attempts.
4. Run `python /usr/local/lib/boulio-lottery/new_york_lottery_ingest.py --backfill-days 7 --dry-run --retries 1` and inspect the JSON coverage. Then, **only after deployment approval**, run `systemctl start boulio-new-york-lottery-backfill.service`, inspect its journal for 28 verified slots and no missing, conflicting, or failed writes, and enable the timer with `systemctl enable --now boulio-new-york-lottery-ingest.timer`.
5. Compare all 28 winning numbers with the official New York Lottery display, especially zero-padded cases. Record official publication time separately from ingestion time and inspect physical mobile display. These are post-deployment checks, not claims established by this PR.

Unresolved slots cause a nonzero exit. Missing source fields represent publication delay or missing source data; source/network errors and failed gateway writes are separately logged. A verified row is never overwritten by a conflicting row. Matching samples are upgraded with a conditional `id` plus observed `source` PATCH; other slots continue independently.

## Rollback

Run `systemctl disable --now boulio-new-york-lottery-ingest.timer`, then `systemctl stop boulio-new-york-lottery-ingest.service` if active. Leave Florida services running. Review any New York rows written during the deployment before deciding on a targeted correction; do not change public RLS or authentication.

## Remaining limitation

The state historical dataset lags live drawings. The Lottery's current-results endpoint is faster, but its exact publication latency, cache behavior, and sustained access reliability are not yet established. The worker reports unresolved slots instead of fabricating them or claiming success. Production 28/28 coverage, physical mobile display, and a full 28-slot accuracy audit remain post-deployment checks.
