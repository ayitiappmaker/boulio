# Georgia official lottery ingest (Phase 04D)

## Official source assessment

The [Georgia Lottery Cash 3](https://www.galottery.com/en-us/games/draw-games/cash-three.html) and [Cash 4](https://www.galottery.com/en-us/games/draw-games/cash-four.html) pages use `https://gas-v2.p1.awc.lotteryservices.net/api/v2/draw-games/draws/` for public winning numbers. The worker reads the public API key embedded in the official Cash 3 page at each run and passes it as the same `X-Esa-Api-Key` header used by the site. The request succeeded without a browser `Origin` header or login. It does not use an unofficial aggregator, paid provider, or access-control bypass. A missing or rejected page key is a source failure; the worker does not try alternate credentials.

The [official FAQ](https://www.galottery.com/en-us/player-zone/player-faqs.html) gives Cash 3/Cash 4 drawing times of **12:29 PM, 6:59 PM, and 11:34 PM Eastern**, daily. Nearby 12:30, 7:00, and 11:35 times describe sales resumption. The API labels results `MIDDAY`, `EVENING`, and `NIGHT` and separates `CASH 3` from `CASH 4`. Its `drawTime` corresponds to a wager-close time, not the published drawing time, but supplies the official Eastern drawing **date**. A Night result fetched after midnight retains that date.

The `previous-draws=35` request returned 72 records (36 per game, including the next open draw), spanning more than seven days. For the seven completed Eastern drawing dates **December 6–12, 2026**, a source-only dry run measured **42 expected, 42 verified, 0 missing, 0 conflicting, 0 failed writes, 0 source errors**. Published results were `PAYABLE`, with one `Regular` primary digit array per draw; supplemental results are ignored. Leading zeros were present as strings, including Cash 3 Evening `030` on December 11 and Cash 4 Midday `0814` on December 10. These are source observations, not a full independent 42-slot visual audit.

The sampled API response did not provide a useful freshness or cache-age guarantee. Exact publication latency, sustained automated-access behavior, rate limits, and the five-minute ingestion target remain unverified. The timer uses bounded attempts after each drawing and after midnight for delayed Night results. `OPEN` and incomplete draws are never published. The official site did not reveal a separate independent historical source, so cross-source comparison is not applicable in this phase.

## Changes and migration

Migration `20261213_000024_boulio_lottery_night_session.sql` changes only the `lottery_results_draw_check` constraint to allow `Night` for Georgia. Existing rows, unique drawing identity, RLS, and read permissions remain intact. An isolated local Postgres test applied it with existing Florida/New York rows, inserted a Georgia Night row, and confirmed unsupported sessions and duplicate drawing identities still fail.

Shared application changes are limited to the `LotteryDraw` type, state-aware session list/filter, chronological session ordering, the existing card's Night label, and five language labels. Florida and New York remain Midday/Evening only. No UI design was changed. Georgia has its own parser, worker, lock, systemd service, timer, and backfill unit. Other workers are untouched.

## Deploy after independent review

1. Apply migration `000024` in the approved migration process before running the Georgia worker. Verify the constraint and keep existing RLS and grants.
2. Confirm Contabo can reach both official HTTPS hosts and that the existing isolated `/usr/local/lib/boulio-lottery/venv` and private loopback gateway are operational. No new Python package is needed.
3. Install `georgia_lottery_parse.py` and `georgia_lottery_ingest.py` from `deploy/self-hosted/scripts/` into `/usr/local/lib/boulio-lottery/` with mode `0755`. The deployed `BOULIO_DEPLOY_ROOT` `.env` must provide `GATEWAY_PORT` and a service-role `SERVICE_ROLE_KEY`; writes use only `127.0.0.1`.
4. Install the Georgia service, timer, and backfill units from `deploy/self-hosted/examples/` into `/etc/systemd/system/`. Run `systemctl daemon-reload` and `systemd-analyze verify /etc/systemd/system/boulio-georgia-lottery-ingest.timer`. All timer expressions explicitly use `America/New_York`; `Persistent=true` and the three-day recovery window handle missed runs. The Georgia lock protects overlap.
5. Run `/usr/local/lib/boulio-lottery/venv/bin/python /usr/local/lib/boulio-lottery/georgia_lottery_ingest.py --backfill-days 7 --dry-run --retries 1` and review coverage. **Only after deployment approval**, run `systemctl start boulio-georgia-lottery-backfill.service`, verify expected/verified/missing/conflicting/failed/source-error counts, and enable with `systemctl enable --now boulio-georgia-lottery-ingest.timer`.
6. Check Florida and New York timers remain active. Compare Georgia digits against the official site and measure official publication time separately from worker ingestion time. Physical-device results testing is deferred to Phase 04G.

## Rollback

Run `systemctl disable --now boulio-georgia-lottery-ingest.timer` and stop its service if active. Leave Florida and New York services running. Review any Georgia rows before a targeted correction. The Night constraint is backward-compatible and can remain; if formally reverting it, first remove or migrate Night rows in the approved database process. Do not weaken RLS.

## Remaining limitations

Production historical coverage, actual live latency, sustained API access, and physical mobile display are not established by this PR. A source failure or unpublished draw leaves expected slots missing with a nonzero worker exit; verified unaffected slots persist independently.
