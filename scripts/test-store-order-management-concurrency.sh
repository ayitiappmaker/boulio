#!/bin/sh
set -eu
container=boulio-b2b-test-db
database=b2b_clean_validation
psql_test() { docker exec "$container" psql -U postgres -d "$database" -v ON_ERROR_STOP=1 "$@"; }
ids=$(psql_test -Atqc "SELECT gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()")
old_ifs=$IFS; IFS='|'; set -- $ids; IFS=$old_ifs
owner=$1; account=$2; store=$3; product=$4
slug=bs04-race-$(printf '%s' "$owner" | cut -c1-8)
psql_test -q -c "INSERT INTO auth.users(id) VALUES('$owner');
INSERT INTO public.commercial_accounts(id,account_type,business_name,contact_email,status) VALUES('$account','operator','BS04 race','race@example.invalid','active');
INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type) VALUES('$account','$owner','owner','active','operator');
INSERT INTO public.commercial_stores(id,account_id,slug,display_name,is_active) VALUES('$store','$account','$slug','Race store',true);
INSERT INTO public.commercial_store_products(id,store_id,name,category,price_cents,currency,stock_quantity,is_active) VALUES('$product','$store','Race item','Test',100,'USD',10,true);" >/dev/null
cleanup() {
  psql_test -q -c "DELETE FROM public.commercial_store_order_status_history WHERE order_id IN (SELECT id FROM public.commercial_store_orders WHERE store_id='$store');
DELETE FROM public.commercial_store_order_items WHERE order_id IN (SELECT id FROM public.commercial_store_orders WHERE store_id='$store');
DELETE FROM public.commercial_store_orders WHERE store_id='$store';
DELETE FROM public.commercial_store_products WHERE store_id='$store';
DELETE FROM public.commercial_stores WHERE id='$store';
DELETE FROM public.commercial_memberships WHERE account_id='$account';
DELETE FROM public.commercial_accounts WHERE id='$account';
DELETE FROM auth.users WHERE id='$owner';" >/dev/null
}
out1=$(mktemp); out2=$(mktemp)
trap 'cleanup; rm -f "$out1" "$out2"' EXIT INT TERM
create_order() {
  psql_test -Atqc "SELECT public.commercial_create_store_order('$slug',jsonb_build_array(jsonb_build_object('product_id','$product','quantity',1,'expected_price_cents',100)),'Race guest','+50912345678',NULL,'pickup',NULL,NULL,gen_random_uuid())->>'order_reference'"
}
ref1=$(create_order); ref2=$(create_order)
order1=$(psql_test -Atqc "SELECT id FROM public.commercial_store_orders WHERE order_reference='$ref1'")
order2=$(psql_test -Atqc "SELECT id FROM public.commercial_store_orders WHERE order_reference='$ref2'")
transition() {
  psql_test -Atqc "SELECT set_config('request.jwt.claim.sub','$owner',false); SELECT public.commercial_transition_store_order('$account','$1','$2',$3)->>'status'"
}
transition "$order1" cancelled "'Race cancellation'" >"$out1" 2>&1 & pid1=$!
transition "$order1" cancelled "'Race cancellation'" >"$out2" 2>&1 & pid2=$!
wait "$pid1" && wait "$pid2" || { cat "$out1" "$out2"; exit 1; }
result=$(psql_test -Atqc "SELECT p.stock_quantity || '|' || o.status || '|' || (SELECT count(*) FROM public.commercial_store_order_status_history WHERE order_id=o.id AND new_status='cancelled') FROM public.commercial_store_orders o JOIN public.commercial_store_products p ON p.store_id=o.store_id WHERE o.id='$order1'")
[ "$result" = '9|cancelled|1' ] || { echo "duplicate cancellation failed: $result" >&2; exit 1; }
transition "$order2" confirmed NULL >/dev/null
transition "$order2" ready NULL >/dev/null
transition "$order2" completed NULL >"$out1" 2>&1 & pid1=$!
transition "$order2" cancelled "'Race cancellation'" >"$out2" 2>&1 & pid2=$!
status1=0; status2=0
wait "$pid1" || status1=$?
wait "$pid2" || status2=$?
if [ "$status1" -eq 0 ] && [ "$status2" -ne 0 ] && grep -q INVALID_ORDER_TRANSITION "$out2"; then :
elif [ "$status2" -eq 0 ] && [ "$status1" -ne 0 ] && grep -q INVALID_ORDER_TRANSITION "$out1"; then :
else cat "$out1" "$out2"; echo 'conflicting transition outcome failed' >&2; exit 1; fi
result=$(psql_test -Atqc "SELECT o.status || '|' || p.stock_quantity || '|' || (SELECT count(*) FROM public.commercial_store_order_status_history WHERE order_id=o.id AND new_status IN ('completed','cancelled')) FROM public.commercial_store_orders o JOIN public.commercial_store_products p ON p.store_id=o.store_id WHERE o.id='$order2'")
case "$result" in completed\|9\|1|cancelled\|10\|1) :;; *) echo "conflicting transition state failed: $result" >&2; exit 1;; esac
echo 'BS04 concurrency: duplicate cancellation restored once; conflicting terminal action serialized'
