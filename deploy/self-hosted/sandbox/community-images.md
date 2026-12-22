# Community Profile Images — Sandbox Configuration

## Database configuration

Apply migrations 000082 and 000083 before configuring
sandbox image delivery.

Run from the repository root:

    docker exec -i boulio-sandbox-db \
      psql -U postgres -d boulio_sandbox \
      -X -v ON_ERROR_STOP=1 \
      < deploy/self-hosted/sandbox/community-image-url-support.sql

The script is reapplicable and restricted to boulio_sandbox.

## Runtime environment

Sandbox-only environment variables:

    COMMUNITY_SANDBOX_HTTP_ENABLED=true
    COMMUNITY_PUBLIC_IMAGE_BASE_URL=http://localhost:8010/functions/v1/community-profile-image

Required function directories:

- supabase/functions/admin-community-action
- supabase/functions/community-profile-image
- supabase/functions/_shared

Mount these directories under /home/deno/functions
using the existing sandbox Compose override.

Ensure destination directories exist before mounting
into a read-only parent directory.

Recreate the functions container after changing its
environment or mounts.

## Production requirements

- Keep COMMUNITY_SANDBOX_HTTP_ENABLED=false.
- Configure an HTTPS public image delivery URL.
- Never apply the sandbox URL support SQL to production.
- Keep community activation disabled until authorized.

## Vendored dependency

JPEG encoding and decoding use the local jpeg-js vendor
files, including the retained LICENSE and VERSION files.

## Completed sandbox validation

- Administrator upload, replacement and removal.
- Image sanitization and persistence.
- Public image delivery.
- Activation-controlled public visibility.
- Archived-profile interface protection.
- Archived-profile backend mutation protection.
- Archived-image public access returns HTTP 404.
- Sandbox SQL reapplication.
- Community activation restored to disabled.


## Community gallery configuration

Apply migrations 000084 through 000087 in order.

Gallery limits:

- Maximum five additional images per profile.
- JPEG only after image sanitization.
- Maximum 256000 bytes per image.
- Separate storage from the main profile image.

Additional required function directory:

    supabase/functions/community-gallery-image

Mount it read-only at:

    /home/deno/functions/community-gallery-image

Create the destination directory before mounting into
the read-only runtime parent.

Gallery delivery URLs are derived from image identifiers.
No additional sandbox URL support SQL is required.

## Sandbox runtime isolation

The sandbox Compose override must preserve:

- Functions container: boulio-sandbox-functions
- Backend network: boulio-sandbox-backend
- Deno cache volume: boulio-sandbox-deno-cache

Use the boulio-sandbox Compose project and .env.sandbox.
Recreate only the functions service when updating mounts.

## Gallery sandbox validation

- Five-image limit and concurrent upload protection.
- Upload, replacement, removal and atomic reordering.
- Cross-profile mutation protection.
- Archived-profile mutation protection.
- Activation and publication-controlled public access.
- Consent-controlled public access.
- Public JPEG delivery through the gateway.
- Administrator gallery management in the browser.
- Public carousel and full-screen image viewer.

## Current sandbox activation

Community activation is temporarily enabled for visual
acceptance testing.

The Ramsha Corp test profile contains synthetic gallery
images under sandbox-only publication authorization.

Remove synthetic gallery data and restore the intended
sandbox activation state when acceptance testing ends.

This authorization does not permit production activation.
Native mobile validation remains pending.
