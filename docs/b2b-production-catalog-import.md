# Manual DT One production catalog import

Run this on the Boulio VPS after the current branch and commercial migrations are deployed. The script reads the existing Compose configuration in `deploy/self-hosted/.env` in memory. It does not print DT One credentials or change the running containers.

```sh
cd /opt/boulio/repository
python3 scripts/import-commercial-dtone-production.py
```

Review the dry-run JSON: retrieved count, Digicel and Natcom counts, supported inactive products, unsupported products and invalid products. The default expected counts are 36 Digicel and 35 Natcom. A changed count or any invalid target product blocks the import. Investigate the catalog change before deliberately setting new `--expected-digicel` or `--expected-natcom` values.

After review, run the write step from the same checkout:

```sh
python3 scripts/import-commercial-dtone-production.py --apply
```

The script requests only `GET /v1/products` with Haiti and Mobile filters. It follows pages of 50 through the short final page, checks the supplier total when supplied, and rejects duplicate IDs. It imports supported fixed recharge products only. Ranged recharge and other unsupported products appear in the report and are not converted to fixed products.

The database write runs in one transaction. It upserts by supplier, environment and supplier product ID, forces imported rows inactive, and stores the supplier product response hash as `verification_reference` with `verified_at`. Existing verification invalidation remains active. A repeated import with identical product data leaves one row per supplier product ID. No catalog, funding, sales or supplier submission capability is enabled.
