# Phase 02B.3 validation report

Validation date: 2026-12-07 CST

## Executed in the isolated build worker

The worker used Ubuntu 24.04 amd64, Docker 29.1.3, and Docker Compose 2.40.3.
This validates the Compose model and runtime behavior, but it does not replace
the required verification on the target Contabo versions (Docker 29.10.1 and
Docker Compose 5.8.1).

| Check | Result |
| --- | --- |
| `docker compose --env-file .env config --quiet` | Pass |
| Five pinned image pulls by immutable digest | Pass |
| Exact service set (`db`, `auth`, `rest`, `functions`, `gateway`) | Pass |
| PostgreSQL and GoTrue clean initialization | Pass |
| Every repository migration in filename order | Pass |
| Merged `20261207_000012` privacy migration required and applied | Pass |
| Idempotent migration replay with SHA-256 drift detection | Pass |
| All five container health checks | Pass |
| GoTrue signup, user lookup, session refresh, and signout | Pass |
| PostgREST RPC through `/rest/v1` | Pass |
| All four Edge Functions boot and fail closed without integration credentials | Pass |
| Anonymous invalid request-code lookup returns no rows | Pass |
| Public request-code limit returns HTTP 429 after 30 requests/minute | Pass |
| Gateway health and Supabase-compatible route checks | Pass |
| PostgreSQL marker survives a container restart | Pass |
| Gateway host binding is exactly `127.0.0.1:8000` | Pass |
| Gateway probe through the worker's non-loopback IPv4 address | Blocked as required |
| No host port published by PostgreSQL, GoTrue, PostgREST, or Edge Runtime | Pass |
| Container log rotation present in rendered Compose | Pass |
| `shellcheck` for deployment shell scripts | Pass |
| Python bytecode compilation for environment scripts | Pass |
| `git diff --check` | Pass |

The isolated smoke-test snapshot, while routes were being exercised, was:

| Service | CPU | Memory |
| --- | ---: | ---: |
| PostgreSQL | 0.03% | 69.99 MiB |
| GoTrue | 0.00% | 9.88 MiB |
| PostgREST | 0.06% | 27.74 MiB |
| Envoy | 0.16% | 76.26 MiB |
| Edge Runtime | 2.03% | 161.6 MiB |
| Total | | approximately 346 MiB |

After the final healthy steady state, the same stack measured:

| Service | CPU | Memory |
| --- | ---: | ---: |
| PostgreSQL | 2.40% | 89.02 MiB |
| GoTrue | 0.00% | 8.84 MiB |
| PostgREST | 0.63% | 21.69 MiB |
| Envoy | 0.20% | 15.89 MiB |
| Edge Runtime | 0.06% | 41.46 MiB |
| Total | | approximately 177 MiB |

Docker-reported disk for that isolated stack was 3.239 GB of images, 44.33 MB of named volumes, and 118.8 KB of container writable layers. Image sizes were PostgreSQL 1.69 GB, Edge Runtime 1.14 GB, Envoy 283 MB, GoTrue 97.3 MB, and PostgREST 28 MB.

These are smoke-test measurements, not capacity guarantees. The configured
limits total approximately 5.75 GiB and leave host headroom on the 8 GiB VPS.

The Edge Function probes made no Stripe or DT One transaction:

- `create-payment` returned `PAYMENT_NOT_ENABLED`;
- `stripe-webhook` returned `WEBHOOK_NOT_CONFIGURED`;
- `fulfill-topup` rejected a missing authorization header;
- `admin-fulfillment-action` rejected missing administrator authorization.

## Worker-only networking condition

The build worker had conflicting nftables and legacy iptables forwarding rules
after Docker was installed inside the already-running cloud VM. Container
bridge traffic initially timed out. Temporary worker-only forwarding rules were
added to complete runtime validation. They are not part of this repository.
Do not apply them on Contabo, and do not change the Contabo firewall from this
configuration. Revalidate bridge connectivity there with its normal
Docker-managed rules.

The target host must be tested with its normal Docker-managed bridge rules.
Do not solve a target networking failure by publishing internal service ports.

## Static configuration findings

- Every image is pinned by both version tag and registry digest.
- Only Envoy has a `ports` entry, and its host IP is literal `127.0.0.1`.
- The PostgREST admin listener and Envoy admin listener use container loopback.
- PostgreSQL data and its generated encryption configuration use named volumes.
- The database password is not present in command arguments.
- `.env.example` contains names and safe non-secret settings only.
- Generated `.env` uses mode 0600 and is ignored by Git.
- Deployment scripts read selected `.env` values as data and never evaluate it
  as shell code.
- The migration runner refuses to run without the merged privacy migration.
- Each migration and its SHA-256 ledger entry commit in one transaction.
- PostgreSQL data/config volume names can be switched to clean restore volumes
  without deleting or mutating the failed volumes.
- The Edge Runtime router limits each function to its named environment values.
- No service mounts `/var/run/docker.sock`.

## Not executed here

These remain target-deployment acceptance checks:

- Docker 29.10.1 and Docker Compose 5.8.1 execution on Contabo;
- external IPv4 and IPv6 probes from a second machine;
- production SMTP delivery and password-recovery email;
- host reverse proxy, TLS, HSTS, DNS, and per-client rate limits;
- production off-site backup destination, cron, and failure alert on Contabo;
- hosted Supabase roles/schema/data migration;
- sustained load, swap, disk-growth, restart, RPO, and RTO measurements;
- live Stripe or DT One calls, which are explicitly outside this phase.

No Contabo deployment, production migration, DNS change, or public traffic was
performed.

## Compatibility corrections

The deployment scripts call `sudo docker` unless they are already running as
root. They do not add `boulioadmin` to the `docker` group or change the Docker
socket mode. On this worker, `sudo -n docker version` returned Docker 29.1.3.

`verify.sh` now reads `HostConfig.PortBindings`. An unpublished container
returned `{}` and passed. A container published as `0.0.0.0:18080:8000` returned
that binding and failed the check. Both test containers were removed. The
earlier suite row for unpublished internal ports used the previous check, which
did not inspect port bindings; that suite was not repeated.

Isolated environment validation passed with the documented `127.0.0.1` URLs,
`ENABLE_EMAIL_AUTOCONFIRM=true`, and `SMTP_HOST=127.0.0.1` / `SMTP_PORT=2525`.
The same file was rejected without `--allow-localhost`, with a non-loopback
SMTP host, with email autoconfirm disabled, and in production mode while SMTP
still pointed at loopback. The temporary `.env` was deleted. No mail listener
was started.

## Phase 02D Edge Functions

The four existing function directories are mounted read-only. No second copy
was added. `./scripts/verify-functions.sh --isolated-auth` passed on the
loopback stack:

- static mounts and per-function secret allowlist
- `create-payment` preflight and application payload return `PAYMENT_NOT_ENABLED` with no checkout URL
- `stripe-webhook` without a webhook secret returns `WEBHOOK_NOT_CONFIGURED`
- `fulfill-topup` rejects a missing authorization header, an invalid payload, and a wrong admin secret
- `fulfill-topup` dry run for an unknown order returns `ORDER_NOT_FOUND`
- `admin-fulfillment-action` denies a missing token and a non-allowlisted user
- an allowlisted probe user can list orders, including a probe row read back from PostgREST
- `live_manual` with empty DT One credentials returns `DTONE_NOT_CONFIGURED` and leaves `supplier_status` as `not_sent`
- an unknown function returns `NOT_FOUND`
- Edge Runtime logs include `main function started` and do not contain configured secrets

The probe user, probe order, and temporary product mapping were removed. Auth users, orders, and mapped products were all zero before the stack and volumes were deleted. No Stripe or DT One request was sent. The completed port, persistence, and external IPv4 checks were not repeated. This worker again needed its temporary bridge-forwarding exception before GoTrue could reach PostgreSQL; that exception is not part of the repository or the Contabo commands.

## Phase 02E.1 application integration

The application client already reads only `EXPO_PUBLIC_SUPABASE_URL` and
`EXPO_PUBLIC_SUPABASE_ANON_KEY`. No application source change was required.
The MacBook SSH tunnel and those two variables are documented in `README.md`.

This worker could not open an SSH session to Contabo. The same pinned
self-hosted images were started on loopback with the documented localhost
contract, which is the URL the Mac tunnel presents as
`http://127.0.0.1:8000`. Email autoconfirm was enabled and SMTP pointed at an
unused loopback port. Stripe and DT One values stayed empty. No public DNS,
HTTPS, firewall, or Contabo change was made.

The checks used `@supabase/supabase-js` with the application's session options:
persisted storage, automatic refresh, and no session detection in the URL.

| Check | Result |
| --- | --- |
| Account registration | Pass |
| Login | Pass |
| Session persistence across a second client with the same storage | Pass |
| Active product catalog | Pass, 16 products |
| Profile write | Pass |
| Saved recipient insert and read | Pass |
| `create_topup_order` transaction history | Pass, `pending_payment` / `unpaid`, catalog price |
| `POST /functions/v1/create-payment` | Pass, HTTP 200 `PAYMENT_NOT_ENABLED`, no checkout URL |
| Lottery rows for 2026-12-07 | Pass, none; the four seeded rows are July 2026 mock-feed samples |
| Rendered `/results` for 7 desanm 2026, America/New_York | Pass, `Rezilta poko disponib.` and `Pa gen rezilta fyab pou dat sa a.`; the mock feed was not shown |
| Logout | Pass, session removed and orders no longer readable |
| Synthetic cleanup | Pass, zero auth users, profiles, saved recipients, and orders |
| Production web export | Pass, inlines the loopback URL and the anonymous key only |

The web export does not contain `SERVICE_ROLE_KEY`, `POSTGRES_PASSWORD`,
`JWT_SECRET`, Stripe secrets, DT One credentials, or the fulfillment admin
secret. The anonymous JWT role is `anon`. The string `*.supabase.co` appears
once inside the Supabase client library's default host list. It is not a
configured project URL, and the exported client calls `http://127.0.0.1:8000`.

The temporary app `.env`, server `.env`, synthetic rows, stack, and volumes
were removed after the checks. `start.sh` also ran the existing five-service
route check while booting; that check passed and was not treated as a new
infrastructure investigation. The worker again needed its temporary
bridge-forwarding exception before GoTrue could reach PostgreSQL. Do not apply
that exception on Contabo.

## Phase 02F backup and recovery

`scripts/backup.py` and `scripts/drill-backup-restore.sh` ran on an isolated
stack at 11:02 PM America/Chicago on December 8, 2026. No production container,
production volume, or `.env` was present. The restore target used a separate
container, volume, and network, and it published no host port. The stack,
volumes, environment file, key, and inventory files were removed afterward.

The backup completed in 1.167 seconds and produced 249,536 bytes of ciphertext.
A deep check decrypted it and listed 558 archive entries, including table data
for `auth`, `public`, and `boulio_deploy`. The local off-site copy was
hash-checked. Remote transport is `scp` with strict host-key checking; this
worker did not copy to a second machine. Database restore completed in 1.070
seconds. The restored inventory matched the source: 1 auth user, 37 tables, 1
drill marker row, 10 schemas, 13 roles, role-password fingerprints, grants,
functions, and row-level security flags. `wal_level` was `logical`,
`archive_mode` was `off`, and `archive_timeout` was `0`.

Eleven retained copies are 0.002745 decimal GB. Inside Cloudflare R2's 10
GB-month Standard allowance that estimated storage cost is $0 per month. No R2
account was created. The recovery point objective is 24 hours because the
backup is a daily logical dump. Physical base backups, WAL archiving, and
point-in-time recovery are not implemented, so a 15-minute recovery point is
not claimed. The 1.070 seconds is the database restore duration only. Full
disaster-recovery time, including host provisioning and stack startup, was
not measured.

`scripts/backup.py self-test` covers the later integrity corrections: a second
daily backup does not change that week's snapshot, off-site checks read the
copied files, a missing or altered remote file fails without pruning, remote
retention keeps seven daily and four weekly snapshots inside `boulio-backups`,
and the manifest signature covers the backup id, Git commit, PostgreSQL image,
archive entry count, and off-site status. The same test checks that the
systemd examples start `/usr/local/lib/boulio-backup/backup.py` and
`backup-alert.sh` as root without sudo, that `BOULIO_DEPLOY_ROOT` selects the
deployed Git commit and PostgreSQL image, and that unattended SSH uses the
dedicated identity and known-hosts file. `scripts/install-backup.sh` copies
those two programs to that directory as `root:root` mode `0755`. The timers
were not enabled on this worker.

This worker again needed its temporary bridge-forwarding exception before
GoTrue could reach PostgreSQL. Do not apply that exception on Contabo.

Keep the logical restore order, clean restore volumes, the pinned PostgreSQL
image, seven daily and four weekly copies, the loopback gateway, and the
12-character password minimum. The scripts, encryption, integrity check,
off-site copy, failure exit, measured objectives, and secrets bundle are the
improvement over the previous written procedure. Do not keep an undocumented
manual dump, and do not enable `archive_mode` before an archive destination
has been tested.

## Development web environment

`expo start --web` does not inline `EXPO_PUBLIC_*` values. Babel rewrites them
to `expo/virtual/env`. Metro indexes `.env.local` but not the extensionless
`.env` file, because `path.extname('.env')` is empty. When `.env.local` contains
`EXPO_PUBLIC_SUPABASE_URL=` and `EXPO_PUBLIC_SUPABASE_ANON_KEY=`, that empty
pair replaces the Node environment inside the development bundle.
`isSupabaseConfigured` is then false and authentication throws
`Supabase is not configured.` The HTML document does not contain the variable
names or the gateway URL. A production export still inlines the shell values,
so the earlier production check passed.

`readExpoPublicEnv` keeps the production inline and, when that value is empty,
reads the development `process.env` polyfill. With the shell values set and
the empty `.env.local` assignments present, the development client initialized
against `http://127.0.0.1:8000`.

The current `@supabase/supabase-js` browser client also sends
`X-Supabase-Api-Version`. Envoy's CORS allow list omitted it, so the browser
rejected signup with `Failed to fetch` after the client had initialized. The
allow list now includes `x-supabase-api-version`. A development-client signup
then returned a session, and sign-out cleared it. The synthetic auth users
were deleted. This was not applied to Contabo.

PostgREST reads from the same browser client also send `Accept-Profile`.
Writes send `Content-Profile` and `Prefer`. Those names were still absent
from the allow list, so catalog and saved-recipient requests failed in the
browser with `TypeError: Failed to fetch` while authentication continued to
work. The allow list now includes `accept-profile`, `content-profile`,
`prefer`, and `range`. Recreate only the gateway after this change.
