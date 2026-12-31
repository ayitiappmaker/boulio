# BS01 production hosting requirements

The web app remains one Expo static export and one backend. No production configuration is changed by this branch.

1. Publish a wildcard DNS record for `*.boulio.app` pointing to the same web frontend origin as `app.boulio.app`. Keep the existing explicit `api`, `app`, and other service records; explicit records take precedence. Do not route wildcard traffic to the API gateway.
2. Provision a valid wildcard TLS certificate for `*.boulio.app` on the web frontend (DNS validation is required for a wildcard certificate). Keep existing service certificates and routing.
3. On the frontend virtual host, accept only subdomains intended for stores, serve the same Expo web export, and use an SPA fallback to `index.html` for `/`. Preserve the existing `app.boulio.app` routes. Do not forward store hostnames to the Supabase API or restricted function handlers.
4. Export with the existing `EXPO_PUBLIC_SUPABASE_URL` and anon key. The client reads the hostname and calls `commercial_public_store`; that RPC returns only slug, display name, description, and logo URL for a published store on an active operator account. No per-store deployment or new auth configuration is needed.
5. After a separate deployment, verify a valid store hostname, reserved hostname, unpublished store, and suspended account over HTTPS. Keep Caddy's existing API rules unchanged.

The internal `/store/[slug]` route supports previews on `app.boulio.app` and loopback hosts. Store hostnames resolve at their root URL.
