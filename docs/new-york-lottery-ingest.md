# New York official lottery ingest (Phase 04C)

## Source assessment, 2026-12-12

- Official state dataset: https://data.ny.gov/d/hsys-3def and machine-readable https://data.ny.gov/resource/hsys-3def.json
- Public HTTPS JSON GET succeeded without credentials. The response exposes `draw_date`, separate `midday_daily`, `evening_daily`, `midday_win_4`, and `evening_win_4` text fields. Lucky Sum and Booster fields are ignored.
- The seven completed Eastern calendar days, **December 5–11, 2026**, have **28/28** expected source slots in a read-only dry run: 28 verified, 0 missing, 0 conflicting, 0 failed writes. This measures source coverage only; no production records were inserted.
- The source strips leading zeros from some text fields: `midday_daily: "7"` on December 11 and `midday_win_4: "607"` on December 7. Fixed-width left zero padding yields `007` and `0607` respectively. Digit order is retained. Values exceeding the game width or containing non-digits are rejected.
- At approximately **11:37 PM Eastern on December 12**, the latest source row was **December 11**. HTTP headers reported `X-SODA2-Truth-Last-Modified: Sat, 12 Dec 2026 10:01:38 GMT`. Thus this source has not demonstrated same-day or five-minute publication. Do not claim a live latency success from historical coverage. The official lottery game pages are JavaScript rendered and did not yield a verified machine-readable current-results endpoint in this investigation. A faster permitted official source remains an open follow-up.
- The endpoint sent no rate-limit header in the sample response. Access restrictions and sustained rate limits were not independently established. The timer makes bounded requests; HTTP failures are reported and retried a finite number of times.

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

The state historical dataset currently lags live drawings, so the five-minute target cannot be met from this source until its publication improves or a faster official permitted source is verified. The worker reports unresolved live slots instead of fabricating them or claiming success.
