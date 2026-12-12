# Florida official lottery ingest (Phase 04B)

## Official source verification

Confirmed on Florida Lottery pages and files (review pass after `b1297fe`):

| Item | Value |
|---|---|
| Pick 3 game page | https://floridalottery.com/games/draw-games/pick-3 |
| Pick 4 game page | https://floridalottery.com/games/draw-games/pick-4 |
| Midday draw | **1:30 PM Eastern Time** |
| Evening draw | **9:45 PM Eastern Time** |
| Session-labeled history (primary) | https://files.floridalottery.com/exptkt/p3.pdf |
| | https://files.floridalottery.com/exptkt/p4.pdf |
| Combined Midday+Evening history | https://files.floridalottery.com/exptkt/pick3_winning-numbers-history.pdf |
| | https://files.floridalottery.com/exptkt/pick4_winning-numbers-history.pdf |
| Access | Public HTTPS GET, no API key |
| Independent sessions | `p3.pdf` / `p4.pdf` use explicit **M** / **E** rows (layout-parsed) |
| Combined history Midday-only | Supported when Evening body is absent; ambiguous truncated bodies are skipped |
| HTML twin (`exptkt/p3.htm`) | Lagged in measurement; **do not use** |
| Site APIM | Present on marketing pages; unauthenticated probes fail; **not used** |

Paid aggregators were not used.

### Publication limitation (measured)

After Midday on 2026-12-12, both the session-labeled PDFs and the combined history PDFs still listed **2026-12-11** as the newest drawing and showed morning `Last Queried` stamps. No public current-results JSON endpoint was found. `files.floridalottery.com/site/pick3` returned 404.

**Implication:** the worker can ingest Midday independently as soon as the official PDF publishes an identifiable Midday row, but live five-minute freshness depends on Florida Lottery PDF update latency and must be measured after deploy. Historical backfill does **not** prove that freshness target.

## What this phase implements

- Contabo oneshot worker: `deploy/self-hosted/scripts/florida_lottery_ingest.py`
- Pure parser: `deploy/self-hosted/scripts/florida_lottery_parse.py`
- Isolated venv dependency pin: `deploy/self-hosted/requirements-florida-lottery.txt`
- systemd examples with timezone-qualified `OnCalendar=... America/New_York` expressions
- Every live run recovers missing due slots in a bounded recent window (default 3 days)
- Florida only: Pick 3 / Pick 4 × Midday / Evening
- Partial publication: persist available games immediately; do not mark a session complete until both games exist
- FIREBALL parsed but **not** stored in `numbers[]`
- Idempotent writes through existing unique `(state, game, draw, result_date)`
- Sample/mock rows are replaced (including when digits already match) via conditional PATCH on `id` + observed sample `source`; `created_at` is refreshed on replace
- Conflicting duplicate official identities are excluded from persistence (neither value is published); unaffected drawings still ingest
- Pick 3 and Pick 4 load independently; one source failure still persists the other game, with bounded retries for missing games and transient DB writes (integrity conflicts are not retried as transient)

## Migration

**Not required** for Florida Midday/Evening.

## Morning / Night session compatibility

| Layer | Current state | Impact |
|---|---|---|
| DB check `draw in ('Midday','Evening')` | Blocks Morning/Night | Future GA Night / TN Morning need a migration |
| TS type `LotteryDraw` | Midday \| Evening only | Needs widening later |
| Results UI | Hard-coded Midday/Evening browse | Needs session labels later |
| Parser vocabulary | Recognizes Morning/Night names but Florida publish path rejects them | Avoids baking a permanent two-session-only ingest model |

## Deployment

1. Ensure Contabo host can reach `files.floridalottery.com` over HTTPS.
2. Install an isolated venv (do **not** upgrade global system Python packages):

```sh
sudo mkdir -p /usr/local/lib/boulio-lottery
sudo python3 -m venv /usr/local/lib/boulio-lottery/venv
sudo /usr/local/lib/boulio-lottery/venv/bin/pip install -r deploy/self-hosted/requirements-florida-lottery.txt
```

3. Install scripts:

```sh
sudo install -m 0755 deploy/self-hosted/scripts/florida_lottery_parse.py /usr/local/lib/boulio-lottery/
sudo install -m 0755 deploy/self-hosted/scripts/florida_lottery_ingest.py /usr/local/lib/boulio-lottery/
```

4. Confirm `BOULIO_DEPLOY_ROOT` points at the deployed `deploy/self-hosted` tree whose `.env` contains:

- `GATEWAY_PORT` (numeric; private loopback publish)
- `SERVICE_ROLE_KEY` (service-role JWT)

Privileged writes use `http://127.0.0.1:${GATEWAY_PORT}` only. Non-loopback `SUPABASE_PUBLIC_URL` values are ignored for ingest writes.

5. Validate calendar expressions (optional on Contabo):

```sh
systemd-analyze calendar '*-*-* 13:35:00 America/New_York'
systemd-analyze calendar '*-*-* 21:50:00 America/New_York'
```

6. Install units:

```sh
sudo cp deploy/self-hosted/examples/boulio-florida-lottery-ingest.service /etc/systemd/system/
sudo cp deploy/self-hosted/examples/boulio-florida-lottery-ingest.timer /etc/systemd/system/
sudo cp deploy/self-hosted/examples/boulio-florida-lottery-backfill.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemd-analyze verify /etc/systemd/system/boulio-florida-lottery-ingest.timer
```

7. Dry parse (no DB writes):

```sh
sudo BOULIO_DEPLOY_ROOT=/opt/boulio/repository/deploy/self-hosted \
  /usr/local/lib/boulio-lottery/venv/bin/python \
  /usr/local/lib/boulio-lottery/florida_lottery_ingest.py --dry-parse-only
```

8. Historical recovery against the previous seven completed ET calendar days:

```sh
sudo systemctl start boulio-florida-lottery-backfill.service
sudo journalctl -u boulio-florida-lottery-backfill.service -n 200 --no-pager
```

Report `expected_slots`, `verified_slots`, `missing_slots`, conflicts, and failed writes from the journal. Claim **28/28** only when every expected slot for those exact dates is verified.

9. Enable live timers only after independent review / deploy approval:

```sh
sudo systemctl enable --now boulio-florida-lottery-ingest.timer
systemctl list-timers | grep florida
```

## Rollback

```sh
sudo systemctl disable --now boulio-florida-lottery-ingest.timer
sudo systemctl stop boulio-florida-lottery-ingest.service || true
```

Official rows already written remain in `lottery_results` (safe). To hide mistaken rows, update `source` or delete specific Florida official rows with service-role SQL — do not weaken RLS. Mock seed rows for other states are untouched.

## Post-deployment live observation

For the next Midday and Evening after deploy:

1. Note official publication on floridalottery.com and the PDF `Last Queried` / newest M/E row.
2. Watch `journalctl -u boulio-florida-lottery-ingest.service -f`.
3. Query:

```sql
select game, draw, result_date, numbers, source, created_at
from public.lottery_results
where state = 'Florida'
  and result_date = (timezone('America/New_York', now()))::date
order by game, draw;
```

4. Freshness success: both games for the session appear within **5 minutes** of official PDF publication (or within the bounded retry/timer probe window).
5. Spot-check digits against the official site. FIREBALL must not appear inside `numbers`.
6. Confirm sample/mock Florida rows for overlapping identities were upgraded to official `source` values.

## Read-only production baseline (agent environment)

| Target | Result |
|---|---|
| Environment DB `http://127.0.0.1:8010` | **4** rows, all `Mock state lottery feed`, newest `2026-07-03` |
| `https://api.boulio.app` | **Blocked**: environment anon key returns `Invalid API key` |
| Auth changes to bypass mismatch | **Not performed** |

## KEEP / IMPROVE / KILL

- **KEEP**: `lottery_results` schema, unique key, public read, Results UI, ET draw-date helper, Contabo systemd pattern, loopback gateway.
- **IMPROVE**: Official Florida PDF ingest, independent Midday parsing, recent-window recovery, timezone-qualified timers, sample provenance upgrades.
- **KILL**: Treating mock seed rows as official beta content once official rows exist.
