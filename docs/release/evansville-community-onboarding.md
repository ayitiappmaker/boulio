# Evansville Community pilot onboarding

Community remains disabled in production. Use the existing restricted database administration process; do not add providers through a mobile client or public API.

## Provider checklist

1. **Collect and verify:** Confirm professional and business names, category, subcategory, city, state, service description, service area, and any optional services or prices. Do not infer missing details.
2. **Confirm destinations:** Ask which business phone number, WhatsApp number, website, and public profile URL may be shown. Test each supplied destination. Leave absent or placeholder values null; the app hides those actions.
3. **Approve the photograph:** Obtain the provider's permission for the specific image and its intended use. Confirm that the hosted image matches the approved original. Do not use placeholder photography for real providers.
4. **Record consent privately:** Document the provider's permission, scope, and time in the restricted `community_profile_consents` table and retain the underlying evidence in the existing administrative records. Do not expose consent records through the listing API.
5. **Prepare a draft:** Insert the profile with `publication_status = 'draft'`. Review spelling, contact destinations, image, and localization. An anonymous or authenticated consumer must see zero rows for the draft.
6. **Publish only after approval:** Record consent first, then change the status to `published`. Verify the published-only read path, direct profile URL, discovery filters, home featured card, image, and available contact actions in English and Haitian Creole.
7. **Correct or remove on request:** Update a listing through the restricted administrative process. To withdraw publication, set `publication_status = 'archived'` promptly and verify it disappears from consumer reads. Archive before removing a consent record. Keep any legally required consent evidence under restricted access.

