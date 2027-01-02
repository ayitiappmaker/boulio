# BS03 guest checkout pilot

The public `commercial_create_store_order` RPC is the only guest write entry point. It limits the request to 30 distinct lines, 20 units per line, 200 units per order, and 12 KB of item JSON. It serializes requests per store, limits completed orders to five per phone in ten minutes and 100 per store in one minute, and uses a store-scoped idempotency key. The order function locks product rows and writes the order, snapshots and inventory changes in one transaction.

Before any production pilot, configure an upstream rate limit on **POST `/rest/v1/rpc/commercial_create_store_order`** at the trusted API edge. Rate limit by verified client IP and cap aggregate traffic to the RPC; reject excess traffic before PostgREST. Do not trust a client-supplied forwarding header. Retain existing authentication and API routing rules. This protects against repeated invalid requests, which cannot be reliably limited by phone number in the database. No edge or production configuration is changed by BS03.

The checkout displays a subtotal only. Boulio does not collect payment. The store confirms the order, payment arrangement and any delivery fee directly with the customer. There is no public order lookup endpoint or owner order interface in BS03.
