# Community restricted beta runbook

Community is disabled in production until an owner-approved cutover. Migration `20261217_000029_boulio_community_profiles.sql` is unchanged; this PR adds only `20261218_000068_boulio_community_beta_access.sql` for authorization.

## Migration order

Production reported 22 applied migrations through `000026`. The repository also contains unrelated later migrations. **Do not run `apply-migrations.sh` without confirming every pending file:** it applies all of them.

1. Pin the reviewed commit, confirm the production database and migration ledger, and verify the SHA-256 of both Community migration files. Check that `000029` and `000068` are absent and that no Community table exists unexpectedly.
2. Create and verify the existing encrypted off-site backup. Confirm there are no published Community rows before the beta policy is installed.
3. With separate owner approval, apply only `000029` and record its filename and digest in `boulio_deploy.schema_migrations` in the same database transaction. Keep the profile table empty or draft-only.
4. Apply only `000068` and its ledger entry in a second transaction. Verify the allowlist is empty, `community_beta_eligible()` is executable only by `authenticated`, and direct `anon` and unlisted `authenticated` reads return no profiles.
5. Confirm `authenticated` has no profile write privilege, and neither `anon` nor `authenticated` can read `community_beta_testers` or `community_profile_consents`.

Keep the migration ledger digests aligned with the exact reviewed files. A later full deployment script will still see unrelated pending migrations and needs its own review before execution.

If either transaction fails, stop. Never expose a published row under `000029` before `000068` is active. Do not copy sandbox consent into production.

## Beta activation after approval

1. Enroll specific **non-anonymous** Supabase Auth user IDs through the existing restricted database administration path. Only `service_role` can manage `community_beta_testers`; do not put its credential in a mobile client. A tester is active only while its row has `enabled = true`.
2. Record production-specific provider consent privately. Create and review a draft profile, then publish it only after the restricted read policy and tester access are verified.
3. Set the public build/update flag `EXPO_PUBLIC_COMMUNITY_BETA_ENABLED=true` in the existing EAS production environment. The app additionally requires the native build channel to be `beta` and a successful server eligibility RPC. The flag does not grant database access.
4. Confirm the Android runtime fingerprint matches the installed beta build. Publish the reviewed JavaScript update to the `beta` channel with `--environment production` only after approval. A native incompatibility requires a new build. Do not publish the update to the `production` channel.
5. Validate an enrolled tester, an unlisted signed-in user, an anonymous user, direct REST reads, and the six privacy-safe Community events. Contact events represent tap intent only.

## Immediate disable and rollback

Set `enabled = false` for affected tester rows (or all rows for a global stop) through the restricted administration path. The database policy checks the live table on each request, so even an already issued JWT loses direct REST access immediately. The app hides Community when it next rechecks on auth change or foreground; a currently displayed screen may remain until that check. Publish a reviewed beta OTA with the flag off or republish the previous beta update to remove the UI on the next update cycle.

Keep the restrictive policy and empty allowlist if the beta is paused. Do **not** restore the old published-only policy, which would make published listings readable to all consumers. A failed migration transaction rolls back automatically. If a committed schema change must be undone, use the existing verified clean-volume database restore procedure and reconcile later writes; do not drop Community tables in place.
