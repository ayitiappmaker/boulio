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
Status: IN PROGRESS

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
Status: PLANNED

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

Repository: ayitiappmaker/boulio
Workspace: ~/Projects/boulio-b2b
Branch: feat/b2b-commercial-registration
Baseline: 16ad983
Last merged PR: #82
Current phase: B2B-02

Existing local implementation:
- supabase/functions/commercial-registration/
- supabase/migrations/20261217_000028_boulio_commercial_registration.sql

Known blocker:
The existing local sandbox mounts Edge Functions
from ~/Projects/boulio instead of the B2B workspace.
The commercial-registration function is missing
from the running container.

Migration 000028 application remains unverified.

Next action:
Correct the sandbox function mount and resume
targeted commercial registration validation.

## Operating Methodology

Observe -> Prioritize -> Build -> Test ->
Measure -> Decide -> Repeat.

- One phase at a time.
- One execution step at a time.
- Define acceptance criteria before implementation.
- Reuse existing infrastructure.
- Avoid unnecessary audits and regression tests.
- Do not reopen completed work without evidence.
- Use KEEP / IMPROVE / KILL / DEFER decisions.
- Independently review pull requests.
- No merge or deployment without owner approval.
- No unauthorized live financial transactions.
- Update this roadmap after each completed phase.

## Roadmap Recovery Note

This roadmap was reconstructed and approved on
December 17, 2026, after the previous conversation
became unavailable.

Phase identifiers are newly established.
Planned phases do not imply that all functionality
must be built from scratch.
