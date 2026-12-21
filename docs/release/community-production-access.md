# Community production release runbook

## Operating model

Community is an administrator-managed public business directory.

- Guests and authenticated consumers can browse published profiles.
- Consumers cannot create, edit, publish or archive listings.
- Administrators manage profiles, consent and global activation.
- Community remains disabled until explicit owner approval.
- Public-display consent is required before public activation.
- Restricted-beta consent does not authorize public display.

## Production baseline

The following Community migrations were previously applied:

- 20261217_000029_boulio_community_profiles.sql
- 20261218_000068_boulio_community_beta_access.sql

The following privilege correction was applied directly:

- 20261220_000077_boulio_community_privilege_hardening.sql

Ramsha Corp was onboarded with restricted-beta consent.
Its public-display authorization must be recorded separately.

Verify actual schema state and migration ledger entries.
Do not assume previously executed SQL was recorded in the ledger.
Do not reapply completed migrations blindly.

## Pending migration order

Apply only the following reviewed Community migrations:

1. 20261220_000078_boulio_community_activation.sql
2. 20261220_000079_boulio_community_guest_access.sql
3. 20261221_000080_boulio_community_public_consent.sql

Before execution:

- Obtain owner approval.
- Pin the reviewed release commit.
- Confirm the production database and migration ledger.
- Verify exact migration filenames and SHA-256 digests.
- Create and verify the existing encrypted backup.
- Confirm the expected production profile and consent state.

Record each migration filename and digest in
boulio_deploy.schema_migrations within its migration transaction.

Do not run apply-migrations.sh without reviewing all pending files.
Unrelated commercial migrations are outside this release scope.

Stop immediately if a migration fails.

## Database verification

Confirm:

- Community activation defaults to false.
- Missing activation configuration fails closed.
- Anonymous and authenticated consumers cannot read profiles
  while Community is disabled.
- Consumer roles have no profile write, truncate, trigger
  or references privileges.
- Consent records remain private.
- Activation controls cannot be modified by consumer roles.
- Existing restricted consent does not become public consent.
- Activation rejects published profiles without public consent.

Retain legacy beta tables and functions unless a separate
approved cleanup requires their removal.

## Application deployment

Deploy the reviewed Community administrator function and
consumer application using the existing release procedures.

Verify:

- Administrator authentication and authorization.
- Public activation RPC availability.
- Community hidden while disabled.
- Direct profile access blocked while disabled.
- Existing airtime, lottery and commercial services unaffected.
- Native runtime compatibility before any EAS update.

The legacy beta flag, beta channel and individual tester
enrollment are no longer Community authorization requirements.

Application deployment does not authorize Community activation.

## Controlled public activation

After separate owner approval:

1. Review the production Ramsha Corp listing.
2. Record explicit production public-display consent.
3. Confirm every published listing has public-display consent.
4. Enable Community through the administrator interface.
5. Verify guest discovery without login.
6. Verify authenticated consumer discovery.
7. Verify profile navigation, search and category filters.
8. Verify contact destinations and privacy-safe analytics.
9. Confirm consumers cannot manage business listings.

Contact analytics represent tap intent, not completed contact
or customer acquisition.

Never copy synthetic sandbox consent into production.

## Immediate disable

Disable Community through the administrator interface.

The database read policy must deny subsequent consumer
profile reads immediately.

The application hides Community when activation is rechecked.
Previously rendered content may remain visible until refresh
or navigation.

Verify:

- Community navigation disappears.
- Homepage featured profiles disappear.
- Direct profile URLs cannot retrieve published profiles.
- Airtime and lottery services remain available.

If the administrator interface is unavailable, use the existing
restricted database administration path to disable the
community_activation_controls singleton.

## Rollback

Disable Community before application rollback.

Keep the restrictive database read policy in place.
Do not restore unrestricted published-only access.

Use the existing reviewed application rollback procedure.

Failed migration transactions must roll back automatically.
For committed schema failures, use the verified database
recovery procedure and reconcile subsequent writes.

Do not drop Community tables or restore the database blindly.

## Market validation

After controlled activation, measure:

- Community visits.
- Profile views.
- Search and filter engagement.
- Contact tap intent.
- Actual business inquiries where independently confirmed.

Do not introduce paid promotions, self-service listings,
subscriptions or location targeting before market evidence
supports those additions.
