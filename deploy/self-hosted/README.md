# Boulio self-hosted Supabase configuration

This directory implements the Phase 02B.1 minimum backend plan. It runs only
PostgreSQL, GoTrue, PostgREST, Envoy, and Supabase Edge Runtime. It does not
include Studio, postgres-meta, Realtime, Storage, imgproxy, Supavisor, Logflare,
Vector, or a Docker socket mount.

The initial gateway is deliberately available only at `127.0.0.1:8000`.
Public HTTPS, DNS, production data migration, and Contabo deployment are later
tasks.

## Compatibility baseline

Configuration was reduced from the official Supabase
`self-hosted/v0.8.6` snapshot at commit
`d65dacdb74d173f73839c98c09d74ddcc88a6502`.

| Service | Pinned image |
| --- | --- |
| PostgreSQL | `supabase/postgres:17.6.1.136@sha256:f371b5f3f2ac0a05703f33d6e6134515fb2498cab708fb948a0aeb7481467c00` |
| GoTrue | `supabase/gotrue:v2.199.0@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f` |
| PostgREST | `postgrest/postgrest:v14.18@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf` |
| Envoy | `envoyproxy/envoy:v1.39.6@sha256:1fde8efee875e4e4f6a39a90fe49d9338e1caacce5762034ef9fb4bbb9ad6aed` |
| Edge Runtime | `supabase/edge-runtime:v1.79.2@sha256:24e7dcf98a5da18ee8bbb2f7ed9de8852bdc482a276d07a4a28312fc12b91deb` |

Both the version tag and immutable registry digest are pinned. Upgrade the
snapshot as one tested unit; never update one image independently and never use
`latest`.

The app remains compatible through:

- `/auth/v1` for GoTrue;
- `/rest/v1` for PostgREST tables and RPCs;
- `/functions/v1` for the mounted Edge Functions, including commercial registration, sale execution, and reconciliation;
- `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` on clients;
- the existing symmetric JWT/API-key contract for the initial migration.

## Security properties

- PostgreSQL, GoTrue, PostgREST, and Edge Runtime have no host port mapping.
- Envoy alone maps `127.0.0.1:${GATEWAY_PORT}:8000`; Docker cannot expose it
  on a public interface even if UFW is misconfigured.
- Envoy's administrative listener and PostgREST's admin listener bind only
  inside their respective containers to loopback.
- No application container receives the Docker socket.
- Envoy exposes only Auth, REST, Functions, and `/healthz`; unknown and
  administrative paths return 404.
- The REST OpenAPI root requires the service-role key. Normal Auth and REST
  routes require either the anonymous or service-role key.
- GoTrue applies per-client limits for registration, login, confirmation
  resend, password recovery, token verification, and session refresh. Envoy
  keeps a coarser instance-wide Auth backstop and a limit of 30 public
  request-code lookups/minute. See Authentication rate limits.
- Edge Runtime globally uses `FUNCTIONS_VERIFY_JWT=false` because Stripe
  webhook ingress is anonymous. Existing per-function authorization remains
  authoritative.
- The Edge Runtime router filters the environment inherited by each function.
  A function receives only its own integration secrets plus the required
  Supabase variables.
- Logs rotate at 10 MiB with five files per container. Envoy logs method,
  route name, status, and byte count without query strings, request bodies,
  authorization headers, phone numbers, or payment payloads.
- Containers have health checks and `unless-stopped` restart policies.
- The gateway runs read-only, with all Linux capabilities dropped and a small
  temporary filesystem.

Before public exposure, a host TLS reverse proxy must terminate TLS 1.2+ and
proxy only to `127.0.0.1:8000`. The proxy must replace `X-Boulio-Client-IP`
as documented under Authentication rate limits. Configure HSTS after HTTPS
validation. The proxy is intentionally not part of this five-service
configuration. Do not publish port 8000.

## Required environment variables

Run `./scripts/generate-env.py` to copy `.env.example` to a mode-0600 `.env`
and generate:

- `POSTGRES_PASSWORD`
- `JWT_SECRET`
- `ANON_KEY`
- `SERVICE_ROLE_KEY`
- `FULFILLMENT_ADMIN_SECRET`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY`

Configure these non-secret values:

- `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`
- `POSTGRES_DATA_VOLUME`, `POSTGRES_CONFIG_VOLUME`
- `JWT_EXPIRY`
- `GATEWAY_PORT`
- `SUPABASE_PUBLIC_URL`, `API_EXTERNAL_URL`, `SITE_URL`
- `ADDITIONAL_REDIRECT_URLS`
- `PGRST_DB_SCHEMAS`, `PGRST_DB_MAX_ROWS`
- `DISABLE_SIGNUP`, `ENABLE_EMAIL_SIGNUP`, `ENABLE_EMAIL_AUTOCONFIRM`
- `SMTP_ADMIN_EMAIL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`
- `SMTP_SENDER_NAME`
- `MAILER_URLPATHS_INVITE`, `MAILER_URLPATHS_CONFIRMATION`
- `MAILER_URLPATHS_RECOVERY`, `MAILER_URLPATHS_EMAIL_CHANGE`
- `FUNCTIONS_MEMORY_LIMIT`, `FUNCTIONS_VERIFY_JWT`
- `BOULIO_AUTO_FULFILLMENT` (`disabled` until automatic submission is approved)
- `BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS` (empty until specific paid order UUIDs are authorized)
- `BOULIO_AUTO_RECONCILE` (`disabled` until automatic status reconciliation is approved)
- `BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS` (empty until specific order UUIDs are authorized for status polling)
- `FULFILLMENT_ADMIN_EMAILS` and/or `FULFILLMENT_ADMIN_USER_IDS`
- `CHECKOUT_SUCCESS_URL`, `CHECKOUT_CANCEL_URL`
- `STRIPE_EXPECTED_LIVEMODE`
- `EXPO_PUBLIC_SUPABASE_URL`

Configure these secret values outside Git when their integrations are enabled:

- `SMTP_PASS`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
- `DTONE_API_USERNAME`, `DTONE_API_PASSWORD`

The optional DT One connection variables are:

- `DTONE_API_BASE_URL`
- `DTONE_TRANSACTIONS_PATH`
- `DTONE_TRANSACTION_LOOKUP_PATH`

`JWT_KEYS`, `JWT_JWKS`, `SUPABASE_PUBLISHABLE_KEY`, and
`SUPABASE_SECRET_KEY` are reserved in the template for a later coordinated
asymmetric-key migration. They are intentionally unused initially so existing
clients continue using `ANON_KEY`.

Do not paste secrets into shell history. The generator writes them directly to
`.env`; edit that file locally over SSH using Compose dotenv syntax. Deployment
scripts parse selected values as data and never source `.env` as shell code.
Never commit, print, or attach `.env`. Back up secret-recovery material
separately, encrypted, and off-host.

## Exact Contabo installation commands

The verified server already has Docker 29.10.1 and Docker Compose 5.8.1. Docker
is available only through `sudo`. Run the scripts as `boulioadmin`; they call
`sudo docker` themselves. Do not add `boulioadmin` to the `docker` group and do
not change the permissions of `/var/run/docker.sock`.

```sh
sudo docker version --format '{{.Server.Version}}'
sudo docker compose version --short

sudo install -d -m 0750 -o "$USER" -g "$USER" /opt/boulio
git clone https://github.com/ayitiappmaker/boulio.git /opt/boulio/repository
cd /opt/boulio/repository
git fetch --tags origin main

# Use the reviewed merge commit for Phase 02B.3, never a moving branch.
export BOULIO_COMMIT='<approved-phase-02b3-merge-commit>'
git checkout --detach "$BOULIO_COMMIT"

cd deploy/self-hosted
./scripts/generate-env.py
chmod 0600 .env
${EDITOR:-vi} .env
./scripts/validate-env.py

sudo docker compose --env-file .env config --quiet
sudo docker compose --env-file .env pull
./scripts/start.sh
```

Do not add a PostgreSQL port mapping. Do not change the gateway mapping from
`127.0.0.1` to `0.0.0.0`. UFW is a second layer, not the control that makes
these ports private.

## Localhost-only startup

This setup validates the stack without public DNS, HTTPS, or email delivery.
After `./scripts/generate-env.py`, set these exact non-secret values in `.env`:

```sh
SUPABASE_PUBLIC_URL=http://127.0.0.1:8000
API_EXTERNAL_URL=http://127.0.0.1:8000/auth/v1
SITE_URL=http://127.0.0.1:3000
ADDITIONAL_REDIRECT_URLS=http://127.0.0.1:3000/**
CHECKOUT_SUCCESS_URL=http://127.0.0.1:3000/checkout-success
CHECKOUT_CANCEL_URL=http://127.0.0.1:3000/topup
EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:8000
ENABLE_EMAIL_AUTOCONFIRM=true
SMTP_ADMIN_EMAIL=mailer@localhost
SMTP_HOST=127.0.0.1
SMTP_PORT=2525
SMTP_USER=boulio-isolated
SMTP_PASS=boulio-isolated-no-delivery
SMTP_SENDER_NAME=Boulio Isolated
FULFILLMENT_ADMIN_EMAILS=admin@localhost
```

Leave every Stripe and DT One value empty. GoTrue requires the SMTP variables
to start, but `ENABLE_EMAIL_AUTOCONFIRM=true` prevents signup from sending a
confirmation message. `SMTP_HOST` and `SMTP_PORT` point at loopback port 2525,
where no mail service is installed or allowed, so password-recovery mail cannot
be delivered either. The SMTP user and password are placeholders, not an
account on a mail provider. Do not install a mail catcher and do not open port
2525.

```sh
chmod 0600 .env
./scripts/validate-env.py --allow-localhost
./scripts/start.sh --allow-localhost
```

Do not use this environment or the localhost exception for production.
Production validation rejects a loopback `SMTP_HOST`. Anonymous sign-in stays
off unless the production `.env` sets `ENABLE_ANONYMOUS_USERS=true`. The
committed example and the Compose default stay `false`.

## Isolated transaction sandbox

This prepares one loopback stack for a later guest airtime experiment. It does
not take a payment and it does not call DT One. Production keeps its own
volumes, network, container names, and gateway port `8000`. The Compose
default leaves anonymous sign-in off. The sandbox uses port `8010`, the
`boulio-sandbox-` volume prefix, the `boulio-sandbox-backend` network, and a
database named `boulio_sandbox`.

```sh
cd deploy/self-hosted
./scripts/generate-env.py --sandbox
./scripts/prepare-sandbox.sh
```

`generate-env.py --sandbox` writes mode-0600 `.env.sandbox` and does not touch
`.env`. Leave the Stripe and DT One credential lines empty until the owner
fills them on that machine. The file must stay uncommitted.

Before the first transaction, the owner adds these values only in
`.env.sandbox`:

- `STRIPE_SECRET_KEY`: a Stripe test secret, `sk_test_` or `rk_test_`
- `EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY`: the matching `pk_test_` key
- `STRIPE_WEBHOOK_SECRET`: the `whsec_` value printed by Stripe CLI
- `DTONE_API_USERNAME` and `DTONE_API_PASSWORD`: the DT One preproduction key pair

`STRIPE_EXPECTED_LIVEMODE` stays `false`. `DTONE_API_BASE_URL` stays
`https://preprod-dvs-api.dtone.com/v1`. Validation rejects a live Stripe prefix
and any other DT One host. Fulfillment remains the existing manual admin
action. Do not turn on automatic supplier fulfillment.

The gateway stays on `127.0.0.1:8010`. Stripe cannot reach that address. On
the same machine, forward test events without opening a public port:

```sh
stripe listen --forward-to http://127.0.0.1:8010/functions/v1/stripe-webhook
```

Put the printed signing secret in `STRIPE_WEBHOOK_SECRET`, then restart the
sandbox functions container. Until that secret is present, the webhook route
answers `WEBHOOK_NOT_CONFIGURED` and does not record a payment.

The native card experiment needs an Android development build, not Expo Go,
because PaymentSheet is a native module. Google Pay stays off and Apple Pay is
not configured. iOS still has no bundle identifier, so the first build is
Android. From the app checkout, with a USB device:

```sh
adb reverse tcp:8081 tcp:8081
adb reverse tcp:8010 tcp:8010
```

Point Metro at the sandbox with `EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:8010`,
the sandbox anon key, and the test publishable key. Those values belong in an
uncommitted app env file. Install the existing development client with
`npx expo run:android` or `eas build --profile development --platform android`.
Stop before paying.

## MacBook web preview

The Contabo gateway listens only on the server loopback. Preview the app
through SSH port forwarding. Do not open port 8000 in the firewall and do not
change the gateway publish address.

On the Mac, keep this session open:

```sh
ssh -N -L 8000:127.0.0.1:8000 boulioadmin@<contabo-host>
```

The forward target is `127.0.0.1` on the server, not the server's public
address. In a second terminal, from the app checkout:

```sh
umask 077
cat > .env <<'EOF'
EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:8000
EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon key>
EOF
npm install
npx expo start --web
```

Copy `<anon key>` from `ANON_KEY` in the server's `deploy/self-hosted/.env`
(`./scripts/read-env.py ANON_KEY` on the server). The app reads only
`EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. Do not put
`SERVICE_ROLE_KEY`, `POSTGRES_PASSWORD`, `JWT_SECRET`, Stripe, DT One, or the
fulfillment admin secret in the app `.env`, an EAS environment, or a client
build. The app `.env` is gitignored.

Expo also loads `.env.local` and gives it priority over `.env`. Delete empty
`EXPO_PUBLIC_SUPABASE_URL=` or `EXPO_PUBLIC_SUPABASE_ANON_KEY=` lines from
`.env.local`, or the development server treats Supabase as unconfigured.
Restart Metro from the same terminal that exported the variables, then
hard-reload the browser. The preview page itself does not contain the variable
names; they are in the Metro bundle.

If port 8000 is already in use on the Mac, forward another local port:

```sh
ssh -N -L 18000:127.0.0.1:8000 boulioadmin@<contabo-host>
```

Set `EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:18000` to match. Expo prints the
web preview address, normally `http://localhost:8081`.

The seeded lottery rows are dated July 2026 and come from a mock feed. The
results screen shows `Rezilta poko disponib.` for a date that has no
trustworthy row. Official Florida Pick 3 / Pick 4 Midday and Evening ingest is
documented in `docs/florida-lottery-ingest.md` and stays off until its systemd
timer is enabled after review. Payment stays disabled while Stripe credentials
are empty.

## Authentication redirects

Confirmation and recovery emails use a one-time `token_hash`. The app
exchanges that code with `verifyOtp` on `/auth/callback`. The exchange
response carries the session. The link itself does not carry an access token
or a refresh token. `detectSessionInUrl` stays off. `index.js` saves a trusted
HTTPS callback and removes it from the address bar before Expo Router loads.

The app accepts that callback only from `https://boulio.app`,
`https://app.boulio.app`, or a loopback
web preview. It rejects `boulio://`, `exp://`, and any other unverified scheme,
including a link that contains an access token, a refresh token, or a one-time
code. A custom scheme is not verified by the operating system, so another
installed app can register it and receive the link.

When `EXPO_PUBLIC_SUPABASE_URL` is the production API, `https://api.boulio.app`,
consumer registration and password recovery request `https://boulio.app/auth/callback`
on web and on native. Commercial web registration requests
`https://app.boulio.app/auth/callback`; native registration keeps the consumer
callback. The page origin is not used, so a preview host cannot
send a redirect GoTrue will replace with `SITE_URL`. A loopback API keeps the
loopback web origin plus `/auth/callback`, and that entry belongs only on the
isolated server. Native registration and recovery that have no web origin use
`https://boulio.app/auth/callback`. Android App Links are declared for that
host and path. iOS Universal Links still need a bundle identifier and an Apple
Team ID; this repository does not contain either value. Opening
`deploy/auth-callback/index.html` in a browser checks the fallback shown when
the app is not installed. It does not show that Android App Links or iOS
Universal Links open the installed app.

Production allowlist, set exactly, with no wildcard and no custom scheme:

```sh
SITE_URL=https://boulio.app
ADDITIONAL_REDIRECT_URLS=https://boulio.app/auth/callback,https://app.boulio.app/auth/callback
```

Do not add a localhost origin to the production allowlist. A local web preview
needs its own GoTrue allowlist entry, for example
`http://127.0.0.1:8081/auth/callback`, only on an isolated server.
Serve the Expo web app at `https://app.boulio.app` with HTTPS and route
`/auth/callback` to the app. Keep the apex callback for consumer mobile links.

For the B2B web authentication release, deploy the current Expo web export to
`app.boulio.app` and ensure `/auth/callback`, `/business/login`, and
`/business/register` resolve directly. Invalidate any cached JavaScript from
the previous export. Keep the confirmation template using `{{ .RedirectTo }}`
and `{{ .TokenHash }}`; the redirect comes from the signup or resend request.
Confirm the GoTrue allowlist above is active without changing `SITE_URL`.
Then use fresh reseller and operator email addresses to inspect the rendered
email links, verify them in the browser, sign in, and complete the saved
registration drafts. Test a confirmation resend after the GoTrue cooldown.
Check that consumer mobile confirmation still uses the apex callback and that
the public-site links return to `https://boulio.app`. If the release fails,
restore the previous Expo web export and its cached assets; leave the two
exact GoTrue callback URLs authorized so existing email links remain valid.

Passwords for registration and recovery must be at least 12 characters.
GoTrue enforces that with `GOTRUE_PASSWORD_MIN_LENGTH=12`. There is no extra
character-class rule, so a password manager can still generate and fill the
password. Existing shorter passwords can still be used to sign in. Replacing
one requires 12 characters.

`boulio.app` does not have to serve the Expo application. Host these files on
the apex site, not on `api.boulio.app`:

- `deploy/auth-email/confirmation.html` at `https://boulio.app/auth/email/confirmation.html`
- `deploy/auth-email/recovery.html` at `https://boulio.app/auth/email/recovery.html`
- `deploy/auth-callback/index.html` at `https://boulio.app/auth/callback`

GoTrue fetches the two email templates when it sends mail. Each template puts
`token_hash` on `{{ .RedirectTo }}`. If the fetch fails, GoTrue falls back to
its default `/auth/v1/verify` link, which redirects with a session fragment.
The fallback page must still not copy that fragment anywhere. Serve the
callback with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
Do not log the request URI. The page does not open a custom scheme. If the
installed app is verified for `boulio.app`, the operating system opens the app
before this page is shown. The page removes an access token or refresh token
from the address bar if a fallback verify redirect reaches the browser.

Leave `MAILER_URLPATHS_CONFIRMATION` and `MAILER_URLPATHS_RECOVERY` at
`/auth/v1/verify` for GoTrue's own verify route. Customer emails use the
templates above instead of that route. Email confirmation stays disabled
(`ENABLE_EMAIL_AUTOCONFIRM=false`) in production. Unverified users do not keep
a session. After the gateway and GoTrue are already running, applying the
allowlist and the template settings is a recreate of only the auth service:

```sh
cd deploy/self-hosted
sudo docker compose --env-file .env -f docker-compose.yml up -d --no-deps --force-recreate auth
```

Native email links stay in the browser until the association files below are
hosted and a new native build is installed. Expo Go cannot claim
`https://boulio.app`.

Android, after `eas credentials -p android` provides the release SHA-256
fingerprint, publish `deploy/well-known/assetlinks.json.example` as
`https://boulio.app/.well-known/assetlinks.json` with content type
`application/json`. Replace `REPLACE_WITH_RELEASE_CERT_SHA256`. The package
name is `com.luvme03.boulio`.

iOS still needs the bundle identifier and the Apple Team ID. Add this to the
Expo iOS config once those exist, then publish the association file as
`https://boulio.app/.well-known/apple-app-site-association` with content type
`application/json` and no redirect. Start from
`deploy/well-known/apple-app-site-association.example`.

```json
{
  "bundleIdentifier": "REPLACE_WITH_IOS_BUNDLE_ID",
  "associatedDomains": ["applinks:boulio.app"]
}
```

## Authentication rate limits

GoTrue v2.199.0 does not apply its per-client limiters unless
`GOTRUE_RATE_LIMIT_HEADER` names a header that contains the client address.
The pinned defaults below are what the image uses when that header is unset.
Signup, confirmation resend, and password recovery each have a separate
limiter. Password login and session refresh share one limiter. The burst of
every per-client limiter except anonymous sign-in is fixed at 30 inside this
GoTrue version; only the refill rate is configurable. SMS stays disabled.
Anonymous sign-in stays off unless `ENABLE_ANONYMOUS_USERS` is true. The
committed default is false. Production turns it on only by setting that value
explicitly. The 30-per-hour anonymous limit applies on any stack where the
flag is true.

| Limit | Pinned default | Configured value | What it limits |
| --- | --- | --- | --- |
| Header | empty, so per-client limits are skipped | `X-Boulio-Client-IP` | Bucket key |
| `GOTRUE_RATE_LIMIT_OTP` | 30 per 5 minutes | 120 per 5 minutes | Signup, resend, and recovery, separately |
| `GOTRUE_RATE_LIMIT_VERIFY` | 30 per 5 minutes | 120 per 5 minutes | `/verify` |
| `GOTRUE_RATE_LIMIT_TOKEN_REFRESH` | 150 per 5 minutes | 600 per 5 minutes | Password login and refresh |
| `GOTRUE_RATE_LIMIT_EMAIL_SENT` | 30 per hour, global | 600 per hour, global | Mail sends for the whole instance |
| `GOTRUE_RATE_LIMIT_SMS_SENT` | 30 per hour, global | 30 per hour, global | Unused while phone auth is off |
| `GOTRUE_RATE_LIMIT_ANONYMOUS_USERS` | 30 per hour | 30 per hour | Per client IP when anonymous auth is enabled. Inactive while `ENABLE_ANONYMOUS_USERS` is false |
| `Sb-Forwarded-For` | disabled | disabled | Not a client identity |
| Envoy `auth-v1-protected` | 60 per minute, one shared bucket | 600 per minute, one shared bucket | Flood backstop for `/auth/v1/` |
| Envoy `auth-v1-open` | 60 per minute, one shared bucket | 180 per minute, one shared bucket | Flood backstop for verify and callbacks |
| Envoy public request-code lookup | 30 per minute | 30 per minute | Unchanged |

After the burst of 30, a shared carrier address refills login and refresh at
2 requests per second, and signup, resend, recovery, and verify at 0.4
requests per second. The global mail cap is not per address. Raise it if
legitimate mail waits; do not raise it by trusting a client-supplied IP
header. `GOTRUE_PASSWORD_MIN_LENGTH` stays 12.

Envoy ignores `X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP`,
`True-Client-IP`, `X-Client-IP`, `Forwarded`, and `Sb-Forwarded-For` for the
bucket key and removes them before the request reaches GoTrue. It also does
not append the peer address onto `X-Forwarded-For`. The only address GoTrue
uses is `X-Boulio-Client-IP`, and Envoy sets that itself:

- Docker publishes the gateway on host loopback, so Caddy's connection
  arrives from the compose-network gateway address. The gateway container
  reads that address from its default route at startup. Envoy keeps a
  supplied `X-Boulio-Client-IP` only from that address, `127.0.0.1`, or
  `::1`, and only when the value is one IPv4 or IPv6 address with no list
  and no spaces. Any other value is discarded and the peer address is used.
- For every other peer, including another container on the compose network,
  Envoy discards the supplied header and uses the TCP peer. A caller that
  reaches Envoy directly cannot pick a new bucket.

The gateway stays bound to `127.0.0.1`. A process on the host that can
connect to that port is trusted the same way Caddy is, because Docker's
proxy presents both as the compose-network gateway. Do not run an untrusted
process on the host. Until Caddy sets the header, every customer shares that
proxy peer's bucket. That fails closed: it does not let a customer choose a
fresh bucket.

Cloudflare DNS is currently DNS only, so Caddy's TCP peer is the customer.
Use this site block for `api.boulio.app`. Do not trust `CF-Connecting-IP`
while the record is DNS only.

```caddy
api.boulio.app {
	reverse_proxy 127.0.0.1:8000 {
		header_up -X-Forwarded-For
		header_up -X-Real-IP
		header_up -CF-Connecting-IP
		header_up -True-Client-IP
		header_up -X-Client-IP
		header_up -Forwarded
		header_up -Sb-Forwarded-For
		header_up -X-Boulio-Client-IP
		header_up X-Boulio-Client-IP {remote_host}
	}
}
```

Add HSTS only after HTTPS answers correctly. Do not open host port 8000 and
do not change the gateway's loopback publish. A client that bypasses Caddy
and talks to the origin on port 8000 is already rejected because nothing
listens on a public interface.

If the Cloudflare proxy is turned on later, `{remote_host}` becomes a
Cloudflare edge address and many customers share one bucket. Switch only
after both of these are true:

1. The host firewall accepts public 80 and 443 solely from the current
   ranges published at `https://www.cloudflare.com/ips-v4` and
   `https://www.cloudflare.com/ips-v6`. Drop every other source, including
   the previous open policy. Refresh those ranges when Cloudflare publishes
   a change.
2. Caddy copies `CF-Connecting-IP` only for those peers and rejects everyone
   else. A direct connection to the origin IP must not be able to supply
   that header.

```caddy
api.boulio.app {
	@cloudflare remote_ip 173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32
	handle @cloudflare {
		reverse_proxy 127.0.0.1:8000 {
			header_up -X-Forwarded-For
			header_up -X-Real-IP
			header_up -True-Client-IP
			header_up -X-Client-IP
			header_up -Forwarded
			header_up -Sb-Forwarded-For
			header_up -X-Boulio-Client-IP
			header_up X-Boulio-Client-IP {http.request.header.CF-Connecting-IP}
		}
	}
	handle {
		respond "origin access denied" 403
	}
}
```

Replace the `remote_ip` list with the lists fetched from the two Cloudflare
URLs on the day the proxy is enabled. The copy above matches those pages on
December 8, 2026 and will go stale. The firewall rule has to match
that same set. Either control alone is not enough: a Caddy matcher without
the firewall still accepts the connection, and a firewall without the
matcher does not tell Caddy which header is safe.

Applying the GoTrue and Envoy settings recreates the auth service and then
the gateway. It does not publish the API.

```sh
cd deploy/self-hosted
sudo docker compose --env-file .env -f docker-compose.yml up -d --no-deps --force-recreate --wait auth
sudo docker compose --env-file .env -f docker-compose.yml up -d --no-deps --force-recreate --wait gateway
```

`./scripts/check-auth-rate-limit.py --static` checks the committed
configuration. `./scripts/check-auth-rate-limit.py` also calls a loopback
gateway. The live run needs `ENABLE_EMAIL_AUTOCONFIRM=true`,
`SMTP_HOST=127.0.0.1`, and `SMTP_PORT=2525`. Its spoofed-header checks run
from the database container, which is not the trusted proxy peer. Do not run
the live check on production.

Decisions for this limiter:

- Keep the pinned images, the loopback gateway, the anonymous-key check, the
  12-character password rule, SMS disabled, and the Envoy access log that
  omits query strings.
- Improve the previous behavior by setting explicit GoTrue limits, a single
  trusted client address, and a higher login refill for a shared carrier
  address.
- Eliminate the unset rate-limit header, which silently skipped per-client
  limits, and eliminate any use of the first `X-Forwarded-For` value as the
  client identity.

## Database initialization and migrations

The official PostgreSQL image creates the Supabase roles and extensions. The
vendored `postgres/roles.sql` assigns the generated database password to the
roles required by GoTrue, PostgREST, and Edge Runtime; `postgres/jwt.sql`
stores the configured JWT lifetime.

`./scripts/start.sh` uses this order:

1. Validate `.env`.
2. Start PostgreSQL and GoTrue and wait for both health checks. GoTrue creates
   and migrates the `auth` schema, including `auth.users`.
3. Replay every file in `supabase/migrations` in filename order.
4. Record each filename and SHA-256 in the private
   `boulio_deploy.schema_migrations` table.
5. Refuse to continue if an already-applied migration changed on disk.
6. Require
   `20261207_000012_restrict_public_data_request_lookup.sql`, the merged
   public data-request privacy fix.
7. Start PostgREST, Edge Runtime, and Envoy and wait for health checks.
8. Run non-transactional routing and privacy verification.

This replay path is the V1 database. Keep that clean database. Do not import
hosted Supabase data unless a later authorized inspection shows valuable
customer or transaction records. Do not combine a full schema restore with
repository migration replay.

## Lifecycle and verification

From `deploy/self-hosted`:

```sh
# Render and statically validate Compose.
sudo docker compose --env-file .env config --quiet

# Start or converge the stack and apply pending migrations.
./scripts/start.sh

# Verify five healthy services, private ports, routes, and the privacy RPC.
./scripts/verify.sh

# Verify the four Edge Functions without sending a payment or top-up.
./scripts/verify-functions.sh

# Maintenance-window test: restart PostgreSQL and prove data persisted.
./scripts/verify-persistence.sh

# Show status and bounded logs.
sudo docker compose --env-file .env ps
sudo docker compose --env-file .env logs --tail 200

# Stop containers without deleting persistent volumes.
sudo docker compose --env-file .env stop

# Start existing containers.
sudo docker compose --env-file .env start

# Remove containers and the private network, retaining named volumes.
sudo docker compose --env-file .env down
```

Never run `sudo docker compose down --volumes` on a server that contains data.

Verify from a second machine before any reverse proxy is enabled:

```sh
curl --connect-timeout 5 http://<VPS_IPV4>:8000/healthz
curl -g --connect-timeout 5 'http://[<VPS_IPV6>]:8000/healthz'
```

Both commands must fail. On the VPS,
`curl http://127.0.0.1:8000/healthz` must return `ok`.

## Resource envelope

Compose limits total container memory to approximately 5.75 GiB:

- PostgreSQL: 2.5 GiB, 1.5 CPU
- Edge Runtime: 2 GiB, 1.5 CPU
- GoTrue: 512 MiB, 0.4 CPU
- PostgREST: 512 MiB, 0.3 CPU
- Envoy: 256 MiB, 0.3 CPU

This leaves roughly 2.25 GiB for Ubuntu, Docker, the future host reverse proxy,
and filesystem cache on the 8 GiB VPS. Monitor with:

```sh
sudo docker stats --no-stream
free -h
df -h / /var/lib/docker
```

Investigate sustained RAM or disk use above 70%, swap thrashing, health-check
failures, or container restarts. Keep at least 30 GiB free.

## Backup and rollback

`scripts/backup.py` takes an encrypted logical backup of the running database.
The archive contains role definitions and password hashes, the whole `postgres`
database (schemas, table data, owners, and grants), and a copy of `.env` so a
replacement VPS can recover configuration. The encryption key is not inside
the archive. It stays in a mode-0600 file outside the backup directory and in
the operator's password manager.

Ciphertext uses AES-256-CBC with PBKDF2-HMAC-SHA256 (600,000 iterations) and
an HMAC-SHA256 manifest. `check` verifies the HMAC and ciphertext hashes
before decrypting. A backup older than the requested age, a failed HMAC, or a
missing off-site copy exits non-zero.

Retention keeps the seven newest daily snapshots and the four newest weekly
snapshots, both locally and at the off-site destination. The weekly snapshot
is the first successful backup of that ISO week. Later backups in the same
week do not change its manifest or ciphertext. Off-site pruning runs only
after the new copy has been uploaded and its checksums match the manifest,
and it deletes only `daily/` and `weekly/` snapshots inside the dedicated
`boulio-backups` directory.

The off-site destination is `BACKUP_OFFSITE_DEST`. An absolute directory is
copied locally. A remote destination must look like
`user@host:/absolute/path/boulio-backups` and is copied with `scp` using
`BatchMode` and `StrictHostKeyChecking=yes`. The path must contain a
`boulio-backups` directory and must not be `/`, `/tmp`, `/var`, `/home`, or
`/var/backups`. `check` reads the copied manifest and ciphertext checksums.
A missing file, a changed byte, or a manifest that does not match the local
manifest fails the check. The recorded `offsite=copied` status is not treated
as proof that the copy is still there.

Measured on an isolated stack at 11:02 PM America/Chicago on December 8, 2026.
The production container and volume names were not used. The restore target
published no host port. The second copy was a local directory, which is the
script's local destination; a second machine uses the `scp` form above.

| Measurement | Result |
| --- | --- |
| Backup duration | 1.167 seconds |
| Database restore duration | 1.070 seconds |
| Ciphertext size | 249,536 bytes |
| Database archive plaintext | 240,087 bytes |
| Role archive plaintext | 5,797 bytes |
| Environment file | 3,573 bytes |
| Archive entries | 558 |
| Tables compared | 37 |
| Schemas compared | 10, including `auth`, `public`, and `boulio_deploy` |
| Roles compared | 13, including password fingerprints |
| Auth users and marker row | 1 and 1 |
| Off-site copy | copied and hash-checked |
| `wal_level` | `logical` |
| `archive_mode` | `off` |
| `archive_timeout` | `0` |

Eleven retained copies of that ciphertext are 2,744,896 bytes, or 0.002745
decimal GB. That is the current monthly storage footprint.

The recovery point objective is 24 hours, the interval between daily logical
backups. `archive_mode` is off. Physical base backups, WAL archiving, and
point-in-time recovery are not implemented, so this backup does not provide a
15-minute recovery point.

The measured 1.070 seconds is only the time to restore the database archive
into the isolated PostgreSQL instance. It is not the full disaster-recovery
time. A VPS replacement also includes provisioning, checkout, copying the
archive, restoring `.env`, and starting Compose. Those steps were not timed.

`postgres/wal-archive.conf.example` is not mounted. Do not enable
`archive_mode` until an archive destination has been tested. A failing
`archive_command` fills the disk and stalls commits. Leave `wal_level=logical`.

Primary off-site storage costs nothing when the destination is a machine the
operator already controls. If there is no second machine, Cloudflare R2
Standard is the priced fallback. Do not create an account that can bill
without approval. As of December 8, 2026, R2 includes 10 GB-month, 1 million
Class A operations, and 10 million Class B operations, with free egress.
Standard storage is $0.015 per GB-month for a pay-as-you-go subscription
opened before January 1, 2027, through March 15, 2027, and $0.0185 per
GB-month for a subscription opened on or after January 1, 2027. Class A
operations are $4.50 per million and Class B operations are $0.36 per million.
The measured footprint is inside the free storage allowance, so the estimate
is $0 per month. A daily backup plus a daily check is a few Class A and Class
B operations, also inside the free allowance.

Production activation, after this change is reviewed. Do not run it until
then. Nothing in Compose changes for the logical backup.

```sh
umask 077
openssl rand -base64 48 > /home/boulioadmin/.boulio-backup-key
chmod 600 /home/boulioadmin/.boulio-backup-key
```

Copy that key into the password manager before the first backup. Then, as
`boulioadmin`:

```sh
cd /opt/boulio/repository/deploy/self-hosted
export BACKUP_DIR=/var/backups/boulio
export BACKUP_KEY_FILE=/home/boulioadmin/.boulio-backup-key
export BACKUP_OFFSITE_DEST='user@backup-host:/var/backups/boulio-backups'
./scripts/backup.py backup
./scripts/backup.py check --deep --require-offsite --max-age-hours 26
```

Run the unattended backup as root so it does not prompt for a sudo password.
Do not add `boulioadmin` to the `docker` group, do not change the Docker
socket mode, and do not add a sudoers rule. Root already can run Docker and
can read the mode-0600 key. A non-root run with no terminal uses `sudo -n`
and exits immediately when a password would have been required.

After this change is reviewed, install the backup programs as root. This
copies `backup.py` and `backup-alert.sh` to `/usr/local/lib/boulio-backup`,
owned by `root:root` and mode `0755`. The deployment account cannot replace
those files. The timers execute that directory, not the checkout.

```sh
sudo scripts/install-backup.sh
```

Run that installer again only after a later review changes those two
programs. The installed program still reads the deployed checkout through
`BOULIO_DEPLOY_ROOT=/opt/boulio/repository/deploy/self-hosted`. The manifest
records `git rev-parse HEAD` from that checkout and the pinned PostgreSQL
image from its `docker-compose.yml`, and the secrets bundle is that
checkout's `.env`.

Create a dedicated backup key with no passphrase so the timer can use it.
Keep it mode `0600` and owned by root. On the backup host, authorize that
public key only for a dedicated `boulio-backup` account whose writable path
is `/var/backups/boulio-backups`. Confirm the backup host's SSH fingerprint
out of band, then store it for this key. The client refuses an unknown or
changed host key.

```sh
sudo install -d -o root -g root -m 0700 /root/.ssh
sudo ssh-keygen -t ed25519 -f /root/.ssh/boulio-backup -N '' -C boulio-backup
```

On the backup host, read the host key fingerprint from its console:

```sh
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

On the application host, collect the key the network offers and compare that
fingerprint with the console value before installing it. Do not trust the
network copy by itself.

```sh
ssh-keyscan -t ed25519 backup-host > /tmp/boulio-backup-offered
ssh-keygen -lf /tmp/boulio-backup-offered
sudo install -o root -g root -m 0600 /tmp/boulio-backup-offered /root/.ssh/boulio-backup-known_hosts
rm /tmp/boulio-backup-offered
sudo chmod 600 /root/.ssh/boulio-backup
```

`BACKUP_SSH_IDENTITY` and `BACKUP_SSH_KNOWN_HOSTS` select that key and
`IdentitiesOnly=yes`. `StrictHostKeyChecking=yes` and `BatchMode=yes` stay on.

Install the examples in `deploy/self-hosted/examples/` as
`/etc/systemd/system/boulio-backup.service`, `boulio-backup.timer`,
`boulio-backup-check.service`, `boulio-backup-check.timer`, and
`boulio-backup-alert.service`. Their `ExecStart` lines are
`/usr/local/lib/boulio-backup/backup.py` and
`/usr/local/lib/boulio-backup/backup-alert.sh`. They run as root and do not
call sudo. The backup timer runs at 08:15 UTC (2:15 AM America/Chicago). The
check timer runs at 10:15 UTC and uses
`check --deep --require-offsite --max-age-hours 26`. Either failure starts
`boulio-backup-alert.service`. The alert script writes a syslog line with
`logger` and, when `BACKUP_ALERT_EMAIL` is set and `mail` is installed, sends
one sentence that contains no secrets. Then enable the two timers. Do not
enable them until this change is reviewed.

Losing the key makes every archive unreadable. Do not store the key in
`BACKUP_DIR` or in git.

To recover onto a replacement host, check out the commit recorded in the
manifest, restore the key from the password manager, and copy the off-site
`daily/<id>` or `weekly/<week>` directory into `BACKUP_DIR` under that same
name. Restore configuration without printing it:

```sh
./scripts/backup.py restore-secrets --output /opt/boulio/repository/deploy/self-hosted/.env
chmod 600 /opt/boulio/repository/deploy/self-hosted/.env
```

`restore-secrets` refuses to overwrite an existing file. Database rollback
must restore into new clean volumes. Do not mutate a failed database in
place. Keep its volumes stopped and intact for diagnosis. Select new volumes
before restoration:

```sh
cd /opt/boulio/repository/deploy/self-hosted
sudo docker compose --env-file .env down

export RESTORE_ID="$(date -u +%Y%m%dT%H%M%SZ)"
cp --preserve=mode .env ".env.before-rollback-${RESTORE_ID}"
python3 - "$RESTORE_ID" <<'PY'
from pathlib import Path
import sys

restore_id = sys.argv[1]
path = Path(".env")
lines = path.read_text().splitlines()
updates = {
    "POSTGRES_DATA_VOLUME": f"boulio-supabase-postgres-data-restore-{restore_id}",
    "POSTGRES_CONFIG_VOLUME": f"boulio-supabase-postgres-config-restore-{restore_id}",
}
path.write_text("\n".join(
    f"{name}={updates[name]}" if name in updates else line
    for line in lines
    for name in [line.partition("=")[0]]
) + "\n")
PY

./scripts/validate-env.py
sudo docker compose --env-file .env up -d --wait db
./scripts/backup.py restore --target-container boulio-supabase-db --confirm-isolated
```

Restore refuses a target that mounts `boulio-supabase-postgres-data` or
`boulio-supabase-postgres-config`, and it refuses a target that publishes a
host port. The database container name can be `boulio-supabase-db` when those
volume checks pass. `apply-migrations.sh` skips a file whose SHA-256 already
matches `boulio_deploy.schema_migrations`, so starting the reviewed commit
after this restore does not replay a changed migration over the restored
schema. Then run `./scripts/start.sh`. The previous volume names remain in
`.env.before-rollback-*`; that file contains secrets and must retain mode
0600. If any self-hosted writes occurred after cutover, reconcile that write
delta before directing clients back to hosted Supabase.

Configuration-only rollback, when the database does not need to change:

```sh
cd /opt/boulio/repository
git checkout --detach '<previous-reviewed-deployment-commit>'
cd deploy/self-hosted
sudo docker compose --env-file .env pull
sudo docker compose --env-file .env up -d --wait
./scripts/verify.sh
```

New signing keys invalidate hosted sessions, so users must sign in again after
cutover. Never recover or reuse the hosted project's signing secrets.

## Edge Function updates

Edge Runtime loads the existing function directories from the repository.
Do not copy them into `deploy/self-hosted/functions`; those directories are
only mount points. Compose mounts these read-only paths:

- `supabase/functions/create-payment`
- `supabase/functions/stripe-webhook`
- `supabase/functions/fulfill-topup`
- `supabase/functions/admin-fulfillment-action`

The router in `deploy/self-hosted/functions/main` gives each worker only the
environment names read by that function. `JWT_SECRET`, `SUPABASE_DB_URL`, and
`POSTGRES_PASSWORD` stay on the runtime container and are not passed to a
function. Stripe, webhook, DT One, and fulfillment-admin values are separated
by function. `FUNCTIONS_VERIFY_JWT` stays `false` because the Stripe webhook
is unsigned by a user; each function still enforces its own authorization.

On Contabo, check out the reviewed commit and recreate only the function
runtime and gateway. Run these commands as `boulioadmin`. They use `sudo
docker` and do not change Docker group membership or socket permissions.

```sh
cd /opt/boulio/repository
git fetch origin
git checkout --detach '<approved-phase-02d-commit>'
cd deploy/self-hosted
sudo docker compose --env-file .env up -d --no-deps --force-recreate --wait functions
sudo docker compose --env-file .env up -d --no-deps --wait gateway
./scripts/verify-functions.sh
```

`./scripts/verify-functions.sh --isolated-auth` creates and then deletes a
probe user. Use it only on the documented loopback stack with
`ENABLE_EMAIL_AUTOCONFIRM=true` and `SMTP_HOST=127.0.0.1`. Do not use that
flag on Contabo.

## Deliberately deferred

- Public Contabo cutover and hosted customer-data import
- DNS and public HTTPS
- Applying the documented Caddy and Cloudflare origin rules on the production host
- Production SMTP, Stripe, and DT One credentials
- Applying the documented off-site destination and backup schedule on the production host
- Production load testing
- Asymmetric signing keys and opaque `sb_` API keys

These are deployment blockers, not reasons to expose more services or ports.
