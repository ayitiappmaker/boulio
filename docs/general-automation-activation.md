# General automatic fulfillment activation

Both emergency flags remain `disabled` by default. The existing UUID allowlists remain the default authorization mode (`allowlist`). Setting a mode to `general` alone does not activate a worker.

For a reviewed activation, set `BOULIO_AUTOMATION_GENERAL_CUTOFF` to an explicit UTC timestamp **after deployment and before enabling**. Only orders created and confirmed paid at or after this timestamp qualify in general mode. This excludes historical orders paid earlier, including unresolved supplier transactions. The fulfillment intent also must have been created after the cutoff. Orders paid before the cutoff remain manual recovery cases. Do not move the cutoff backward to catch them.

```dotenv
BOULIO_AUTOMATION_GENERAL_CUTOFF=YYYY-MM-DDTHH:MM:SSZ
BOULIO_AUTO_FULFILLMENT_MODE=general
BOULIO_AUTO_RECONCILE_MODE=general
BOULIO_AUTO_FULFILLMENT=enabled
BOULIO_AUTO_RECONCILE=enabled
```

Reconciliation only checks the status of an existing supplier reference; it never resends airtime. The existing paid/refunded, supplier status, attempt, timing, claim, and idempotency checks still apply. General fulfillment still blocks refunds and non-ready orders. To stop immediately, set both enable flags to `disabled` and apply the established configuration reload; retain the cutoff. Manual status checks and recovery remain available. To use individual authorization again, set each mode to `allowlist` and supply the approved order UUIDs. Both the main worker and `fulfill-topup` must receive the same settings.
