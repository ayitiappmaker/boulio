#!/bin/sh
set -eu
# This test only targets the dedicated local BS03 validation database.
container=boulio-b2b-test-db
database=b2b_clean_validation
psql_test() { docker exec "$container" psql -U postgres -d "$database" -v ON_ERROR_STOP=1 "$@"; }
fixture=$(psql_test -Atqc "WITH account AS (
  INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status)
  VALUES('operator','BS03 race fixture','race@example.invalid','active') RETURNING id
), store AS (
  INSERT INTO public.commercial_stores(account_id,slug,display_name,is_active)
  SELECT id,'bs03-race-' || substr(replace(gen_random_uuid()::text,'-',''),1,10),'Race Store',true FROM account RETURNING id,slug
), product AS (
  INSERT INTO public.commercial_store_products(store_id,name,category,price_cents,currency,stock_quantity,is_active)
  SELECT id,'Last item','Test',100,'USD',1,true FROM store RETURNING id
) SELECT store.slug || '|' || product.id FROM store,product")
slug=${fixture%%|*}
product=${fixture#*|}
cleanup() {
  psql_test -q -c "DO \$\$ DECLARE v_store uuid; v_account uuid; BEGIN
    SELECT id,account_id INTO v_store,v_account FROM public.commercial_stores WHERE slug='$slug';
    IF v_store IS NOT NULL THEN
      DELETE FROM public.commercial_store_order_items WHERE order_id IN (SELECT id FROM public.commercial_store_orders WHERE store_id=v_store);
      DELETE FROM public.commercial_store_orders WHERE store_id=v_store;
      DELETE FROM public.commercial_store_products WHERE store_id=v_store;
      DELETE FROM public.commercial_stores WHERE id=v_store;
      DELETE FROM public.commercial_accounts WHERE id=v_account;
    END IF;
  END \$\$;" >/dev/null
}
trap cleanup EXIT INT TERM
out1=$(mktemp)
out2=$(mktemp)
trap 'cleanup; rm -f "$out1" "$out2"' EXIT INT TERM
order_sql() {
  psql_test -Atqc "SELECT public.commercial_create_store_order('$slug',jsonb_build_array(jsonb_build_object('product_id','$product','quantity',1,'expected_price_cents',100)),'Race guest','+50912345678',NULL,'pickup',NULL,NULL,gen_random_uuid())->>'order_reference'"
}
order_sql >"$out1" 2>&1 & pid1=$!
order_sql >"$out2" 2>&1 & pid2=$!
status1=0; status2=0
wait "$pid1" || status1=$?
wait "$pid2" || status2=$?
if [ "$status1" -eq 0 ] && [ "$status2" -ne 0 ] && grep -q INSUFFICIENT_INVENTORY "$out2"; then :
elif [ "$status2" -eq 0 ] && [ "$status1" -ne 0 ] && grep -q INSUFFICIENT_INVENTORY "$out1"; then :
else cat "$out1" "$out2"; echo 'concurrent checkout outcome failed' >&2; exit 1; fi
count=$(psql_test -Atqc "SELECT count(*) || '|' || max(p.stock_quantity) FROM public.commercial_store_orders o JOIN public.commercial_store_products p ON p.store_id=o.store_id WHERE o.store_id=(SELECT id FROM public.commercial_stores WHERE slug='$slug')")
[ "$count" = '1|0' ] || { echo "unexpected order count and stock: $count" >&2; exit 1; }
echo 'BS03 concurrent checkout: one order, one stock rejection, stock zero'
