# Florida official lottery ingest (Phase 04B)

## Official source verification

Confirmed on Florida Lottery pages and history files (2026-12-12):

| Item | Value |
|---|---|
| Pick 3 game page | https://floridalottery.com/games/draw-games/pick-3 |
| Pick 4 game page | https://floridalottery.com/games/draw-games/pick-4 |
| Midday draw | **1:30 PM Eastern Time** |
| Evening draw | **9:45 PM Eastern Time** |
| Machine-readable history | https://files.floridalottery.com/exptkt/pick3_winning-numbers-history.pdf |
| | https://files.floridalottery.com/exptkt/pick4_winning-numbers-history.pdf |
| Access | Public HTTPS GET, no API key, User-Agent friendly |
| Structure | One row per date: Midday digits + optional FB, Evening digits + optional FB |
| History depth | Multi-year (PDF ~80 pages); sufficient for 7-day backfill |
| HTML twin (`exptkt/p3.htm`) | Lagged behind PDF in measurement (stopped ~2025-08-26); **do not use** |

Paid aggregators were not used.

### Live freshness caveat (measured 2026-12-12 ~18:10 ET)

After Midday (1:30 PM ET), the official history PDF still listed **2026-12-11** as the newest complete row and showed `Last Queried: 12/12/2026 as of 08:11 AM`. The site also references `https://apim-website-prod-eastus.azure-api.net`, but unauthenticated probes return 404 and no public subscription key is published. This implementation therefore uses the **public history PDFs only** and does not scrape or bypass APIM credentials.

**Implication:** the five-minute post-publication latency target must be validated after deploy against actual PDF update timing. Historical backfill success does **not** prove that freshness target.

## What this phase implements

- Contabo oneshot worker: `deploy/self-hosted/scripts/florida_lottery_ingest.py`
- Pure parser: `deploy/self-hosted/scripts/florida_lottery_parse.py`
- systemd examples for live Midday/Evening windows + manual 7-day backfill
- Florida only: Pick 3 / Pick 4 × Midday / Evening
- FIREBALL parsed but **not** stored in `numbers[]` (kept separate; not persisted yet)
- Idempotent writes through existing unique `(state, game, draw, result_date)`
- Sample/mock rows may be replaced by official numbers; verified conflicts are left unchanged and logged

## Migration

**Not required** for Florida Midday/Evening. Existing `lottery_results_draw_check` already allows `Midday` and `Evening`.

## Morning / Night session compatibility

| Layer | Current state | Impact |
|---|---|---|
| DB check `draw in ('Midday','Evening')` | Blocks Morning/Night | Future GA Night / TN Morning need a migration |
| TS type `LotteryDraw` | Midday \| Evening only | Needs widening later |
| Results UI | Hard-coded Midday/Evening browse | Needs session labels later |
| Parser vocabulary | Recognizes Morning/Night names but Florida publish path rejects them | Avoids baking a permanent two-session-only ingest model |

No schema change in this PR because Florida does not need Morning/Night.

## Deployment

1. Ensure Contabo host can reach `files.floridalottery.com` over HTTPS.
2. Install parser dependency once: `python3 -m pip install --upgrade pypdf`
3. Copy scripts (do not execute from a mutable checkout if following the backup pattern):

```sh
sudo mkdir -p /usr/local/lib/boulio-lottery
sudo install -m 0755 deploy/self-hosted/scripts/florida_lottery_parse.py /usr/local/lib/boulio-lottery/
sudo install -m 0755 deploy/self-hosted/scripts/florida_lottery_ingest.py /usr/local/lib/boulio-lottery/
```

4. Confirm `BOULIO_DEPLOY_ROOT` points at the deployed `deploy/self-hosted` tree whose `.env` contains `SUPABASE_PUBLIC_URL` / `SERVICE_ROLE_KEY` (server-side only).
5. Install units:

```sh
sudo cp deploy/self-hosted/examples/boulio-florida-lottery-ingest.service /etc/systemd/system/
sudo cp deploy/self-hosted/examples/boulio-florida-lottery-ingest.timer /etc/systemd/system/
sudo cp deploy/self-hosted/examples/boulio-florida-lottery-backfill.service /etc/systemd/system/
sudo systemctl daemon-reload
```

6. Dry parse (no DB writes):

```sh
sudo BOULIO_DEPLOY_ROOT=/opt/boulio/repository/deploy/self-hosted \
  /usr/local/lib/boulio-lottery/florida_lottery_ingest.py --dry-parse-only
```

7. Historical recovery (Experiment #004 baseline):

```sh
sudo systemctl start boulio-florida-lottery-backfill.service
sudo journalctl -u boulio-florida-lottery-backfill.service -n 200 --no-pager
```

Expect 28 slots across 7 completed days when the official schedule has both sessions each day.

8. Enable live timers (after independent review / deploy approval):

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

## Post-deployment live observation (do not claim from backfill alone)

For the next Midday and Evening after deploy:

1. Note official publication on floridalottery.com / the history PDF `Last Queried` stamp.
2. Watch `journalctl -u boulio-florida-lottery-ingest.service -f`.
3. Query:

```sql
select game, draw, result_date, numbers, source, created_at
from public.lottery_results
where state = 'Florida'
  and result_date = (timezone('America/New_York', now()))::date
order by game, draw;
```

4. Success for freshness: both games for the session appear within **5 minutes** of official publication (or within the bounded retry window starting 13:35 / 21:50 ET).
5. Spot-check digits against the official site. FIREBALL must not appear inside `numbers`.

## Read-only production baseline (this agent run)

| Target | Result |
|---|---|
| Environment DB `http://127.0.0.1:8010` | **4** rows, all `Mock state lottery feed`, newest `2026-07-03` |
| `https://api.boulio.app` | **Blocked**: environment anon key returns `Invalid API key` |
| Auth changes to bypass mismatch | **Not performed** (in scope restrictions) |

## KEEP / IMPROVE / KILL

- **KEEP**: `lottery_results` schema, unique key, public read, Results UI, ET draw-date helper, Contabo systemd pattern.
- **IMPROVE**: Official Florida PDF ingest, Midday/Evening timers, 7-day backfill, conflict logging.
- **KILL**: Treating mock seed rows as official beta content for Florida dates once official rows exist.
