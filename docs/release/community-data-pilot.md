# Community pilot listing workflow

The Community route remains disabled in production. Do not publish or activate it until the pilot, consent process, and migration have been independently approved.

Use the existing restricted database administration process with a server-side privileged role. Consumers have published-only SELECT access to `community_profiles`; they have no write access or access to `community_profile_consents`.

For each real provider:

1. Verify the provider's identity, listing content, contact destinations, and permission to publish the photograph and contact details.
2. Create the profile with `publication_status = 'draft'`. Do not insert demonstration profiles into the database.
3. Record the consent evidence reference and consent timestamp in `community_profile_consents`. Keep the underlying consent evidence in the restricted administrative system.
4. Review the public listing, then set `publication_status = 'published'`. The database rejects publication without a consent record.
5. To withdraw consent, archive the profile first, then remove or supersede the private consent record according to retention requirements.

The app reads up to 200 published listings for the initial pilot and applies search, city, category, and subcategory filters locally. Increase that limit or add pagination before a larger rollout. Only configured HTTPS URLs and valid phone destinations produce contact actions. Public sharing requires a real `share_url`; the app does not invent one. Error states do not substitute demonstration listings for failed reads; development examples remain visibly labeled and unavailable in production.
