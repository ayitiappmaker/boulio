# Beta create-payment access

This release adds an exact-path, instance-wide Envoy backstop of **60 requests per minute** for `/functions/v1/create-payment`. The bucket is shared by all customers, not a per-customer allowance. The payment function accepts only owned `topup_order` targets during beta; `data_request` payment targets return `PAYMENT_TARGET_DISABLED` before lookup or Stripe calls. Data-request lookup and review elsewhere remain available. Customer authentication, database order ownership, stored order total, Stripe idempotency, and webhook handling remain in place. Automatic fulfillment and reconciliation remain disabled.

## Production Caddy change — separate owner-approved step

The live `/etc/caddy/Caddyfile` has a `@beta_payment` matcher for `POST /functions/v1/create-payment`. Keep its existing `remote_ip` Cloudflare source ranges, the `method POST` and exact `path` lines, its existing `handle @beta_payment` proxy/header-sanitization block, the `@stripe_webhook` block, and the final deny response. Replace **only** the two fixed `header CF-Connecting-IP <client IP>` lines inside `@beta_payment` with:

```caddy
header CF-Connecting-IP *
```

This requires a Cloudflare-supplied client IP header from a trusted Cloudflare source, while allowing beta customers on changing mobile networks. The origin firewall must continue accepting HTTPS only from current Cloudflare ranges. Do not expose `/functions/v1/*` broadly or trust a direct client-supplied `CF-Connecting-IP` header. The exact-path Caddy rule does not alter other restricted endpoints.

After the reviewed repository revision is deployed with automation flags still disabled, back up the live Caddyfile, make the one-line matcher replacement, validate the Caddyfile, and reload **only Caddy**. No Caddy change is part of this PR.

```sh
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.pre-beta-payment-access
sudoedit /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

## Acceptance and rollback

Use synthetic requests only before owner approval for a paid transaction. A public GET remains a Caddy 503 because the beta matcher is POST-only. A public POST with an invalid target and no bearer credential must reach the function and fail without Stripe activity. A `data_request` target must return 403 `PAYMENT_TARGET_DISABLED`. Verify a valid authenticated top-up customer can request only their own order in an isolated database; compare Stripe's synthetic amount and idempotency key with the server-stored order. Confirm the 61st rapid request to the isolated Envoy payment route is 429 with `x-local-rate-limit: true`, while unrelated function routes retain their existing routing. Check that no payment or supplier transaction occurred during these probes.

For immediate Caddy rollback, restore the saved Caddyfile, validate, and reload Caddy:

```sh
sudo cp /etc/caddy/Caddyfile.pre-beta-payment-access /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

If the repository revision must be rolled back, restore the previous application and Envoy revision through the established release procedure, leaving the Caddy beta restriction in place. Keep both automatic fulfillment and reconciliation flags disabled throughout.
