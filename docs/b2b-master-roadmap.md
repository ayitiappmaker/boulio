# Boulio B2B — Master Roadmap

## Business Vision

One unified platform serving consumers, resellers,
operators and their agents.

## Locked Business Rules

- Consumer accounts access five designated products.
- Commercial accounts access the full product catalog.
- Resellers operate independent single shops.
- Operators manage multiple agents.
- Separate registration workflows.
- Shared login and authentication infrastructure.
- Commercial tenant isolation is mandatory.
- Platform access is free.
- Revenue comes exclusively from transactions.
- No subscriptions or per-agent licensing fees.
- Preserve existing consumer functionality.
- Reuse existing infrastructure.

## Development Roadmap

### B2B-00 — Existing Infrastructure
Status: ESTABLISHED

Preserve existing authentication, product catalog,
DT One integration, payments, fulfillment,
transaction processing and consumer application.

### B2B-01 — Commercial Account Foundation
Status: MERGED

- PR #82.
- Migration 000027.
- Commercial account hierarchy.
- Tenant isolation.
- Baseline commit: 16ad983.

### B2B-02 — Commercial Registration
Status: COMPLETE

- Separate commercial registration workflows.
- Shared authentication.
- Reseller and operator account creation.
- Correct account permissions and routing.
- Migration 000028.
- commercial-registration Edge Function.

Acceptance criteria:
- Reseller registration succeeds.
- Operator registration succeeds.
- Consumer registration remains unaffected.
- Shared authentication remains operational.
- Correct account permissions are enforced.
- Tenant isolation remains enforced.
- Unauthorized privilege escalation is rejected.
- Registration failures leave no incomplete accounts.

### B2B-03 — Commercial Dashboard
Status: IMPLEMENTED — PR PENDING

Simple role-based dashboards with:
- Overview.
- Sell.
- Transaction history.
- Available balance.
- Relevant sales metrics.

### B2B-04 — Commercial Catalog and Sell
Status: IMPLEMENTATION COMPLETE — PENDING PR MERGE

#### Supplier discovery — COMPLETE

- DT One preproduction catalog access verified.
- 66 products discovered: 31 Digicel and 35 Natcom.
- 60 fixed airtime products, 4 fixed bundles and 2 ranged products.
- Supplier purchase costs and recipient benefits available.
- Production catalog and pricing remain unverified.

#### Commercial pricing architecture — APPROVED

- Preserve the existing consumer catalog and checkout.
- Maintain a private commercial supplier catalog.
- Supplier costs and Boulio margins remain confidential.
- Boulio controls wholesale prices.
- Resellers control their customer selling prices.
- Operators control agent and customer pricing.
- Operators control visibility of their own profits to agents.
- Agents use operator-authorized selling prices.
- No fixed markup or commission percentage is assumed.
- Unauthorized pricing fields must never reach the client.

#### Selling workflow — APPROVED

- Enter recipient phone number.
- Detect carrier using existing carrier detection.
- Require explicit carrier selection when unresolved.
- Enter customer selling price in USD.
- Automatically select an unambiguous exact product match.
- Display nearby eligible products sorted by price difference.
- Require explicit selection for ambiguous exact matches.
- Selecting a product adjusts the entered amount.
- Display actual supplier-provided recipient benefits.
- Confirm transaction details before a separate Send action.
- Enter confirms but never sends.
- Changing transaction inputs invalidates confirmation.
- Send remains disabled until financial controls are validated.

#### Implementation sequence — COMPLETE

- B2B-04.12: Private supplier catalog foundation.
- B2B-04.13: Authorized commercial pricing.
- B2B-04.14: Commercial catalog access.
- B2B-04.15: Exact and closest product matching.
- B2B-04.16: Selling interface.
- B2B-04.17: Interface refinement and localization.
- B2B-04.18: Catalog security hardening.
- B2B-04.19: Consolidated final validation.
- B2B-04.20: Sandbox pricing cleanup.

#### Implementation delivered

- Migrations 000030 through 000037.
- Private supplier catalog containing 64 fixed products.
- Configurable wholesale and account pricing.
- Role-authorized catalog access for owners and agents.
- Strict backend benefit sanitization.
- Frontend runtime catalog and financial validation.
- Exact, ambiguous and closest-price product matching.
- Responsive two-column commercial selling interface.
- Fixed +509 prefix and carrier mismatch safeguards.
- Keyboard selection and transaction confirmation.
- Haitian Creole, English, French, Spanish and Portuguese localization.
- Recipient benefits, selling price, credit deduction and gross profit preview.
- Separate Send action remains disabled.

#### Validation evidence — December 18, 2026

- Wholesale pricing: 8/8 checks passed.
- Account pricing: 10/10 checks passed.
- Pricing access restrictions: 4/4 checks passed.
- Owner and agent authorization: 13/13 checks passed.
- Product matching: 12/12 checks passed.
- Benefit sanitization: 9/9 checks passed.
- Authenticated catalog security: 5/5 checks passed.
- Frontend catalog validation: 23/23 checks passed.
- Total automated validation: 84/84 checks passed.
- Supplier benefit compatibility: 64/64 products.
- Browser selling workflow and final interaction checks passed.
- No new TypeScript errors.
- Two pre-existing admin fulfillment TypeScript errors remain.
- Tracked diff whitespace validation passed.

#### Sandbox cleanup — COMPLETE

- Removed seven temporary account pricing rules.
- Removed one temporary wholesale pricing rule.
- Preserved all 64 imported supplier products.
- All imported products inactive.
- No permanent commercial pricing configured.
- Commercial catalog access remains sandbox-only.
- No production deployment or live financial transactions.

#### Remaining dependencies

- B2B-05 credit ledger and financial integrity controls.
- Approved commercial pricing configuration.
- Production supplier catalog and pricing verification.
- Trusted production catalog environment configuration.
- Transaction execution and immutable price snapshots.
- Ranged-product execution deferred.

#### Scope boundaries

- Fixed-value products first.
- Preserve ranged-product discovery; defer ranged execution.
- No confidential supplier pricing in public metadata.
- No live transactions or credit deductions.
- No changes to consumer checkout.
- Financial execution belongs to B2B-05.

### B2B-05 — Credit and Financial Controls
Status: PLANNED

- Commercial balances.
- Credit deductions.
- Atomic financial operations.
- Insufficient balance protection.
- Duplicate transaction protection.
- Financial audit records.

Credit integrity must be validated before
commercial sales are enabled.

### B2B-06 — Operator and Agent Management
Status: PLANNED

- Agent registration.
- Agent permissions.
- Agent management.
- Individual agent balances.
- Operator-to-agent credit distribution.
- Sales controls.
- Agent performance visibility.

### B2B-07 — Transaction History and Receipts
Status: PLANNED

- Role-specific transaction history.
- Transaction details.
- Receipts.
- Transaction status.
- Commercial earnings visibility.

### B2B-08 — Platform Administration
Status: PLANNED

- DT One supplier balance.
- Operator balances.
- Reseller balances.
- Commercial account management.
- Transaction oversight.
- Commercial account controls.

### B2B-09 — Business Directory
Status: PLANNED

- US-based business profiles.
- Commercial profile management.
- Business logo and photos.
- Business contact information.
- City, state and category discovery.
- Public listings in the consumer application.

### B2B-10 — Transaction Pricing and Profitability
Status: PLANNED

- Supplier product costs.
- Consumer and commercial pricing.
- Commercial earnings.
- Boulio net transaction margin.
- Protection against unprofitable transactions.
- Transaction profitability reporting.

No subscriptions or licensing infrastructure.
Exact margin distribution requires approval.

### B2B-11 — Commercial Pilot and Launch
Status: PLANNED

Validate complete commercial workflows with
real businesses before broader activation.

## Visual Design Rules

- Approve new screen designs before implementation.
- Keep commercial dashboards simple.
- Reuse layouts across commercial account types.
- Show only role-authorized navigation.
- Preserve the existing consumer interface.
- Build only verified missing functionality.

## Current Development Checkpoint

Updated: December 17, 2026

Current phase: B2B-04 — Implementation complete; PR pending.

### Completed phases

- B2B-00 — Initial assessment.
- B2B-01 — Commercial foundation.
- B2B-02 — Commercial onboarding (PR #84 merged).

### B2B-03 implemented

- Responsive commercial dashboard.
- Authenticated membership role retrieval.
- Reseller and operator-specific navigation.
- Persistent desktop sidebar.
- Compact available credit card.
- Revenue, gross profit, profit margin and transaction metrics.
- Sales and delivery performance empty states.
- Recent transaction table.
- Operator reporting interface.
- Owner-authorized active agent count.
- Calendar-based reporting date range.
- Six reporting presets.
- Custom date validation.
- Five-language interface.

### Validation

- Reseller desktop dashboard visually accepted.
- Operator desktop dashboard visually accepted.
- Persistent sidebar and compact charts confirmed.
- Operator active agent count retrieved successfully.
- Default reporting date range confirmed.
- No dashboard TypeScript errors.
- Git diff validation passed for tracked changes.

### Known limitations and deferred work

- Financial balances, revenue and profit queries.
- Actual chart data and transaction history.
- Authoritative reporting timezone.
- Comprehensive date range interaction testing.
- Mobile dashboard acceptance.
- Independent agent-level permission testing.
- Cross-device authentication context.
- Remaining commercial authentication error improvements.
- Two pre-existing admin fulfillment TypeScript errors.
- Separate public website navigation commit and production URL.

### Next action

Commit B2B-04 and create the pull request.

After approval and merge, proceed to:

B2B-05 — Credit and Financial Controls.

The next bottleneck is enabling safe commercial credit
funding and transaction execution.

### Scope restrictions

No live credit funding or commercial sales until
financial integrity controls are implemented and validated.
