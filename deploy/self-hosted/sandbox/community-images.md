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
