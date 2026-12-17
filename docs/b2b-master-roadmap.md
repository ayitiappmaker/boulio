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
Status: PLANNED

- Full authorized commercial catalog.
- Recipient phone number.
- Mobile operator identification.
- Manual amount entry.
- Automatic exact or closest catalog product matching.
- Recipient value displayed in HTG for Haiti.
- Actual supplier product values.
- Clear selling price and credit deduction.
- Explicit Send action.
- No unnecessary checkout steps.

Closest-match pricing and tie-breaking rules
require approval before implementation.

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

Current phase: B2B-03 — Implementation complete; PR pending.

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

Commit B2B-03 and create the pull request.

After approval and merge, proceed to:

B2B-04 — Commercial Catalog and Sell.

### Scope restrictions

No live credit funding or commercial sales until
financial integrity controls are implemented and validated.
