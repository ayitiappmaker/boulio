import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isProductMappedForDtone } from '../src/lib/dtoneMapping.ts';
import { getRecipientReceivesLabel } from '../src/lib/topupProductDisplay.ts';
import type { TopUpProduct } from '../src/lib/types.ts';

let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const verifiedMetadata = {
  provider: 'dtone',
  dtone_product_id: '9762',
  operator_id: 1703,
  operator_name: 'Natcom Haiti',
  country_iso_code: 'HTI',
  dtone_product_type: 'FIXED_VALUE_RECHARGE',
  service_name: 'Mobile',
  subservice_name: 'Airtime',
  recipient_receives: '647.21 HTG',
  benefit_amount: 647.21,
  benefit_type: 'CREDITS',
  recipient_currency: 'HTG',
  promotion_bonus: 0,
  supplier_destination_amount: 5,
  supplier_destination_currency: 'USD',
  wholesale_price_usd: 4.63,
  wholesale_fee_usd: 0,
  dtone_retail_price_usd: 5.15,
  required_credit_party_identifier: 'mobile_number',
  availability_zone: 'INTERNATIONAL',
};

const natcomFive: TopUpProduct = {
  id: '11111111-1111-4111-8111-111111111111',
  carrier: 'Natcom',
  productType: 'airtime',
  active: true,
  name: 'Natcom Airtime $5',
  bundleLabel: null,
  amountUsd: 5,
  serviceFeeUsd: 0.99,
  totalUsd: 5.99,
  label: '$5',
  price: 5,
  serviceFee: 0.99,
  externalProvider: 'dtone',
  externalProductId: '9762',
  externalProductMetadata: verifiedMetadata,
};

const numericOnly: TopUpProduct = {
  ...natcomFive,
  externalProductMetadata: {
    benefit_amount: 647.21,
    recipient_currency: 'HTG',
    supplier_destination_amount: 5,
    supplier_destination_currency: 'USD',
  },
};

const otherProduct: TopUpProduct = {
  ...natcomFive,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Digicel Airtime $5',
  carrier: 'Digicel',
  externalProvider: null,
  externalProductId: null,
  externalProductMetadata: null,
};

const recipientLabel = getRecipientReceivesLabel(natcomFive);
const numericLabel = getRecipientReceivesLabel(numericOnly);

check('mapped product is checkout-ready', isUuid(natcomFive.id) && isProductMappedForDtone(natcomFive));
check('recipient label is 647.21 HTG', recipientLabel === '647.21 HTG');
check('numeric HTG benefit is not shown as dollars', numericLabel === '647.21 HTG');
check(
  'usd recipient amount keeps the dollar format',
  getRecipientReceivesLabel({
    ...numericOnly,
    externalProductMetadata: { benefit_amount: 5, recipient_currency: 'USD' },
  }) === '$5 USD credit'
);
check('supplier 5 USD denomination is not the recipient label', recipientLabel !== '$5' && recipientLabel !== '$5.00' && !recipientLabel.includes('USD'));
check('customer total stays 5.99', natcomFive.totalUsd === 5.99 && natcomFive.amountUsd + natcomFive.serviceFeeUsd === 5.99);
check('other product stays unmapped', !isProductMappedForDtone(otherProduct));
check('unmapped airtime has no invented recipient amount', getRecipientReceivesLabel(otherProduct) === 'shown after confirmation');
check('wholesale cost is the verified 4.63 USD', verifiedMetadata.wholesale_price_usd === 4.63 && verifiedMetadata.wholesale_fee_usd === 0);
check('gross profit before processing is 1.36', roundMoney(5.99 - 4.63) === 1.36);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const checkoutSource = readFileSync(join(root, 'src/app/topup.tsx'), 'utf8');
const applySql = readFileSync(join(root, 'supabase/sql/sandbox/natcom-airtime-5-apply.sql'), 'utf8');
const reverseSql = readFileSync(join(root, 'supabase/sql/sandbox/natcom-airtime-5-reverse.sql'), 'utf8');
const migrations = readFileSync(join(root, 'supabase/migrations/20260704_000005_boulio_dtone_mapping.sql'), 'utf8');

check('checkout still requires a mapping', checkoutSource.includes('return isUuid(product.id) && isProductMappedForDtone(product);'));
check('sandbox apply targets only Natcom Airtime $5', applySql.includes("name = 'Natcom Airtime $5'") && applySql.includes("external_product_id = '9762'") && !applySql.includes('Digicel'));
check('sandbox apply preserves the 5.99 price', applySql.includes('service_fee_usd = 0.99') && applySql.includes('total_usd = 5.99'));
check('sandbox apply records HTG benefit and USD denomination separately', applySql.includes("'recipient_receives', '647.21 HTG'") && applySql.includes("'supplier_destination_amount', 5") && applySql.includes("'supplier_destination_currency', 'USD'") && applySql.includes("'wholesale_price_usd', 4.63"));
check('sandbox scripts refuse a non-sandbox database', applySql.includes("current_database() <> 'boulio_sandbox'") && reverseSql.includes("current_database() <> 'boulio_sandbox'"));
check('production mapping migration does not assign 9762', !migrations.includes('9762'));

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}

console.log('natcom airtime mapping checks passed');

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}
