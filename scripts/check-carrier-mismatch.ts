import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  carrierConfirmationBinding,
  hasUnresolvedCarrierMismatch,
  isCarrierSelectionConfirmed,
} from '../src/lib/carrierDetection.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const container = 'boulio-carrier-mismatch-pg';
const userId = '11111111-1111-4111-8111-111111111111';
let failed = 0;

function check(name: string, passed: boolean) {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
  if (!passed) {
    failed += 1;
  }
}

function canPay(input: {
  phone: string;
  selectedCarrier: 'Digicel' | 'Natcom' | null;
  confirmationPhone?: string;
  confirmationCarrier?: 'Digicel' | 'Natcom';
  productCarrier: 'Digicel' | 'Natcom';
}) {
  const confirmation =
    input.confirmationPhone && input.confirmationCarrier
      ? { phone: input.confirmationPhone, carrier: input.confirmationCarrier }
      : null;
  if (
    !isCarrierSelectionConfirmed({
      phone: input.phone,
      selectedCarrier: input.selectedCarrier,
      confirmation,
    })
  ) {
    return false;
  }
  if (
    hasUnresolvedCarrierMismatch({
      phone: input.phone,
      selectedCarrier: input.selectedCarrier,
      confirmation,
    })
  ) {
    return false;
  }
  return input.selectedCarrier !== null && input.productCarrier === input.selectedCarrier;
}

const digicelBinding = carrierConfirmationBinding('50937000001', 'Digicel');
const natcomOverride = carrierConfirmationBinding('+509 40 00 00 01', 'Digicel');

check('a matching Digicel number and product can continue after confirmation', canPay({
  phone: '50937000001',
  selectedCarrier: 'Digicel',
  confirmationPhone: digicelBinding?.phone,
  confirmationCarrier: 'Digicel',
  productCarrier: 'Digicel',
}));
check('a matching Natcom number and product can continue after confirmation', canPay({
  phone: '40123456',
  selectedCarrier: 'Natcom',
  confirmationPhone: '50940123456',
  confirmationCarrier: 'Natcom',
  productCarrier: 'Natcom',
}));
check('a known mismatch without confirmation cannot continue', !canPay({
  phone: '50940000001',
  selectedCarrier: 'Digicel',
  productCarrier: 'Digicel',
}));
check('a known mismatch with confirmation for that phone and carrier can continue', natcomOverride?.phone === '50940000001' && canPay({
  phone: '+509 40 00 00 01',
  selectedCarrier: 'Digicel',
  confirmationPhone: natcomOverride?.phone,
  confirmationCarrier: 'Digicel',
  productCarrier: 'Digicel',
}));
check('changing the phone clears the previous confirmation', !canPay({
  phone: '50941000001',
  selectedCarrier: 'Digicel',
  confirmationPhone: natcomOverride?.phone,
  confirmationCarrier: 'Digicel',
  productCarrier: 'Digicel',
}));
check('changing the carrier clears the previous confirmation', !canPay({
  phone: '50937000001',
  selectedCarrier: 'Natcom',
  confirmationPhone: '50937000001',
  confirmationCarrier: 'Digicel',
  productCarrier: 'Natcom',
}));
check('a product that disagrees with the confirmed carrier cannot continue', !canPay({
  phone: '50937000001',
  selectedCarrier: 'Digicel',
  confirmationPhone: digicelBinding?.phone,
  confirmationCarrier: 'Digicel',
  productCarrier: 'Natcom',
}));
check('an unknown block can continue after explicit confirmation', canPay({
  phone: '50948123456',
  selectedCarrier: 'Digicel',
  confirmationPhone: '50948123456',
  confirmationCarrier: 'Digicel',
  productCarrier: 'Digicel',
}));
check('carrier selection alone does not create confirmation', carrierConfirmationBinding('50940000001', 'Digicel')?.carrier === 'Digicel' && !canPay({
  phone: '50940000001',
  selectedCarrier: 'Digicel',
  productCarrier: 'Digicel',
}));
check('a suggested Digicel 4932 number cannot pay Natcom without confirmation', !canPay({
  phone: '50949321234',
  selectedCarrier: 'Natcom',
  productCarrier: 'Natcom',
}));

const topup = readFileSync(join(root, 'src/app/topup.tsx'), 'utf8');
const orders = readFileSync(join(root, 'src/lib/topupOrders.ts'), 'utf8');
const migration = readFileSync(join(root, 'supabase/migrations/20261210_000019_boulio_carrier_mismatch_confirmation.sql'), 'utf8');
const fulfillment = readFileSync(join(root, 'supabase/functions/fulfill-topup/index.ts'), 'utf8');
check('selecting a carrier clears confirmation', topup.includes('setSendCarrier(carrier);\n    setSendCarrierManual(true);\n    setSendCarrierConfirmation(null);'));
check('explicit confirmation is a separate action', /setSendCarrierConfirmation\(\s*carrierConfirmationBinding\(sendPhoneNumber, confirmedSendCarrier\)\s*\)/.test(topup));
check('continue and pay stay disabled until confirmation', topup.includes('!sendCarrierConfirmed') && topup.split('unresolvedSendCarrierMismatch').length >= 5);
check('order creation receives the confirmation flag', orders.includes('p_carrier_confirmed: input.carrierConfirmed === true'));
check('confirmation is not stored on the order', !migration.includes('alter table') && !migration.includes('add column') && migration.includes('CARRIER_MISMATCH_UNCONFIRMED'));
check('supplier fulfillment is unchanged', !fulfillment.includes('CARRIER_MISMATCH_UNCONFIRMED'));

await runDatabaseChecks();

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('carrier mismatch checks passed');

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function psql(sql: string) {
  return spawnSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-tA'],
    { input: sql, encoding: 'utf8' }
  );
}

async function runDatabaseChecks() {
  spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  const started = spawnSync(
    'docker',
    ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=boulio_sandbox', 'postgres:17-alpine'],
    { encoding: 'utf8' }
  );
  if (started.status !== 0) {
    check('isolated database started', false);
    return;
  }

  try {
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const probe = psql('select 1');
      if (probe.status === 0 && probe.stdout.trim() === '1') {
        ready = true;
        break;
      }
      await delay(250);
    }
    check('isolated database accepted connections', ready);
    if (!ready) {
      return;
    }

    const bootstrap = spawnSync(
      'docker',
      ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-q'],
      { input: readFileSync(join(root, 'supabase/tests/standalone_postgres_bootstrap.sql')), encoding: 'utf8' }
    );
    if (bootstrap.status !== 0) {
      console.error(bootstrap.stderr);
      check('auth test bootstrap', false);
      return;
    }

    const migrations = spawnSync('bash', ['-lc', 'ls supabase/migrations/*.sql | sort'], { cwd: root, encoding: 'utf8' });
    for (const file of migrations.stdout.trim().split('\n')) {
      const applied = spawnSync(
        'docker',
        ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'boulio_sandbox', '-v', 'ON_ERROR_STOP=1', '-q'],
        { input: readFileSync(join(root, file)), encoding: 'utf8' }
      );
      if (applied.status !== 0) {
        console.error(file);
        console.error(applied.stderr);
        check(`migration ${file}`, false);
        return;
      }
    }
    check('carrier mismatch migration applies', true);

    const fixtures = psql(`
      insert into auth.users (id) values ('${userId}');
    `);
    check('test customer installed', fixtures.status === 0);
    const digicelId = psql("select id from public.topup_products where name = 'Digicel Airtime $5'").stdout.trim();
    const natcomId = psql("select id from public.topup_products where name = 'Natcom Airtime $5'").stdout.trim();
    check('both carrier products exist', digicelId.length > 0 && natcomId.length > 0);

    const historical = psql(`
      insert into public.topup_orders (
        user_id, carrier, product_type, product_name, recipient_phone, recipient_name,
        amount_usd, service_fee_usd, total_usd, status, payment_status, supplier_status
      ) values (
        '${userId}', 'Natcom', 'airtime', 'Natcom Airtime $5', '50937000001', 'Historical',
        5.00, 0.99, 5.99, 'paid', 'paid', 'successful'
      )
      returning payment_status || '|' || supplier_status || '|' || recipient_phone;
    `);
    const before = historical.stdout.split('\n').map((line) => line.trim()).find((line) => line.startsWith('paid|')) ?? '';

    const matchedDigicel = order(digicelId, '50937000001', false);
    const matchedNatcom = order(natcomId, '50940000001', false);
    const blocked = order(digicelId, '50940000001', false);
    const directBlocked = directInsert(digicelId, '50940000001', '');
    const wrongBinding = directInsert(digicelId, '50940000001', '50940000001|Natcom');
    const confirmed = order(digicelId, '50940000001', true);
    const boundDirect = directInsert(digicelId, '50940000001', '50940000001|Digicel');
    const unknownPrefix = order(digicelId, '50948123456', false);
    const legacySignature = psql(`
      do $$ begin
        perform set_config('request.jwt.claim.sub', '${userId}', false);
        perform set_config('request.jwt.claim.role', 'authenticated', false);
      end $$;
      set role authenticated;
      select carrier from public.create_topup_order('${natcomId}', '50940000002', null, '+15551234567', null);
    `);
    const afterResult = psql(`
      select payment_status || '|' || supplier_status || '|' || recipient_phone
      from public.topup_orders
      where recipient_name = 'Historical'
    `);
    const after = afterResult.stdout.split('\n').map((line) => line.trim()).find((line) => line.startsWith('paid|')) ?? '';

    check('backend allows a matching Digicel order', matchedDigicel.ok && matchedDigicel.carrier === 'Digicel');
    check('backend allows a matching Natcom order', matchedNatcom.ok && matchedNatcom.carrier === 'Natcom');
    check('backend rejects an unresolved known mismatch', !blocked.ok && blocked.error.includes('CARRIER_MISMATCH_UNCONFIRMED'));
    if (!directBlocked.ok && !directBlocked.error.includes('CARRIER_MISMATCH_UNCONFIRMED')) {
      console.error(directBlocked.error);
    }
    if (!wrongBinding.ok && !wrongBinding.error.includes('CARRIER_MISMATCH_UNCONFIRMED')) {
      console.error(wrongBinding.error);
    }
    if (!boundDirect.ok) {
      console.error(boundDirect.error);
    }
    if (before !== after) {
      console.error(`historical before=${before} after=${after} insert=${historical.stderr}`);
    }
    check('a direct insert cannot bypass the unresolved mismatch', !directBlocked.ok && directBlocked.error.includes('CARRIER_MISMATCH_UNCONFIRMED'));
    check('confirmation is bound to the selected carrier', !wrongBinding.ok && wrongBinding.error.includes('CARRIER_MISMATCH_UNCONFIRMED'));
    check('backend allows a known mismatch after explicit confirmation', confirmed.ok && confirmed.carrier === 'Digicel' && confirmed.phone === '50940000001');
    check('a direct insert accepts confirmation bound to that phone and carrier', boundDirect.ok);
    check('backend allows an unknown prefix', unknownPrefix.ok && unknownPrefix.carrier === 'Digicel');
    check('the existing five-argument order call still creates a matching order', legacySignature.status === 0 && legacySignature.stdout.includes('Natcom'));
    check('historical orders stay unchanged', before === 'paid|successful|50937000001' && after === before);
  } finally {
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  }
}

function order(productId: string, phone: string, confirmed: boolean) {
  const result = psql(`
    do $$ begin
      perform set_config('request.jwt.claim.sub', '${userId}', false);
      perform set_config('request.jwt.claim.role', 'authenticated', false);
    end $$;
    set role authenticated;
    select carrier || '|' || recipient_phone
    from public.create_topup_order('${productId}', '${phone}', null, '+15551234567', null, ${confirmed});
  `);
  if (result.status !== 0) {
    psql(`
      set role postgres;
      update public.topup_orders
      set status = 'cancelled', payment_status = 'failed'
      where user_id = '${userId}' and recipient_name <> 'Historical';
    `);
    return { ok: false, error: result.stderr, carrier: '', phone: '' };
  }
  const [carrier, storedPhone] = result.stdout.trim().split('\n').filter(Boolean).at(-1)?.split('|') ?? ['', ''];
  psql(`
    set role postgres;
    update public.topup_orders
    set status = 'cancelled', payment_status = 'failed'
    where user_id = '${userId}' and recipient_name <> 'Historical';
  `);
  return { ok: true, error: '', carrier, phone: storedPhone };
}

function directInsert(productId: string, phone: string, confirmation: string) {
  const result = psql(`
    begin;
    select set_config('request.jwt.claim.sub', '${userId}', true);
    select set_config('request.jwt.claim.role', 'authenticated', true);
    select set_config('boulio.carrier_confirmation', '${confirmation}', true);
    set role authenticated;
    insert into public.topup_orders (
      user_id, product_id, carrier, product_type, product_name, recipient_phone, recipient_name,
      sender_phone, amount_usd, service_fee_usd, total_usd
    ) values (
      '${userId}', '${productId}', 'Digicel', 'airtime', 'Digicel Airtime $5', '${phone}', 'Direct',
      '+15551234567', 5.00, 0.99, 5.99
    )
    returning carrier;
    commit;
  `);
  psql(`
    set role postgres;
    update public.topup_orders
    set status = 'cancelled', payment_status = 'failed'
    where user_id = '${userId}' and recipient_name <> 'Historical';
  `);
  if (result.status !== 0) {
    return { ok: false, error: result.stderr };
  }
  return { ok: true, error: '' };
}
