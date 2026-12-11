import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const container = 'boulio-sandbox-catalog-pg';
let failed = 0;

function check(name: string, condition: boolean) {
  if (!condition) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

const productionExample = readFileSync(join(root, 'deploy/self-hosted/.env.example'), 'utf8');
const sandboxExample = readFileSync(join(root, 'deploy/self-hosted/.env.sandbox.example'), 'utf8');
const compose = readFileSync(join(root, 'deploy/self-hosted/docker-compose.yml'), 'utf8');
const override = readFileSync(join(root, 'deploy/self-hosted/docker-compose.sandbox.yml'), 'utf8');
const validator = readFileSync(join(root, 'deploy/self-hosted/scripts/validate-env.py'), 'utf8');
const gitignore = readFileSync(join(root, '.gitignore'), 'utf8');

check('production example keeps anonymous authentication off', productionExample.includes('ENABLE_ANONYMOUS_USERS=false'));
check(
  'sandbox example enables anonymous authentication on loopback',
  sandboxExample.includes('ENABLE_ANONYMOUS_USERS=true') &&
    sandboxExample.includes('SUPABASE_PUBLIC_URL=http://127.0.0.1:8010') &&
    sandboxExample.includes('GATEWAY_PORT=8010') &&
    sandboxExample.includes('POSTGRES_DATA_VOLUME=boulio-sandbox-postgres-data') &&
    sandboxExample.includes('POSTGRES_CONFIG_VOLUME=boulio-sandbox-postgres-config')
);
check(
  'sandbox example pins Stripe test mode and DT One preproduction',
  sandboxExample.includes('STRIPE_EXPECTED_LIVEMODE=false') &&
    sandboxExample.includes('DTONE_API_BASE_URL=https://preprod-dvs-api.dtone.com/v1') &&
    sandboxExample.includes('DTONE_TRANSACTIONS_PATH=/sync/transactions') &&
    sandboxExample.includes('DTONE_TRANSACTION_LOOKUP_PATH=/transactions') &&
    sandboxExample.includes('STRIPE_SECRET_KEY=\n') &&
    sandboxExample.includes('DTONE_API_USERNAME=\n') &&
    sandboxExample.includes('DTONE_API_PASSWORD=\n')
);
const sandboxValues = sandboxExample
  .split('\n')
  .filter((line) => line.trim() && !line.trim().startsWith('#'))
  .join('\n');
check(
  'sandbox example contains no Stripe or webhook secret',
  !/sk_(test|live)_|rk_(test|live)_|pk_(test|live)_|whsec_/.test(sandboxValues)
);
check(
  'compose keeps anonymous authentication off unless the env enables it',
  compose.includes('GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED: ${ENABLE_ANONYMOUS_USERS:-false}') &&
    compose.includes('GOTRUE_RATE_LIMIT_ANONYMOUS_USERS: "30"') &&
    !compose.includes('0.0.0.0:')
);
check(
  'sandbox compose override does not reuse production names or publish a public port',
  override.includes('container_name: boulio-sandbox-db') &&
    override.includes('container_name: boulio-sandbox-gateway') &&
    override.includes('name: boulio-sandbox-backend') &&
    override.includes('name: boulio-sandbox-deno-cache') &&
    override.includes('/boulio_sandbox') &&
    !override.includes('0.0.0.0') &&
    !override.includes('boulio-supabase-')
);
check(
  'production validation accepts explicit anonymous authentication and sandbox still requires it',
  validator.includes('ENABLE_ANONYMOUS_USERS must be true, false, or empty.') &&
    validator.includes('values.get("ENABLE_ANONYMOUS_USERS", "false")') &&
    validator.includes('Sandbox requires ENABLE_ANONYMOUS_USERS=true.') &&
    !validator.includes('ENABLE_ANONYMOUS_USERS must stay false outside the sandbox.')
);
check('sandbox env template is committable and the filled file is not', gitignore.includes('!.env.sandbox.example') && gitignore.includes('.env.*'));

const onlyActive = readFileSync(join(root, 'supabase/sql/sandbox/natcom-airtime-5-only-active.sql'), 'utf8');
const mapping = readFileSync(join(root, 'supabase/sql/sandbox/natcom-airtime-5-apply.sql'), 'utf8');
check('sandbox catalog scripts refuse every database except boulio_sandbox', onlyActive.includes("current_database() <> 'boulio_sandbox'") && mapping.includes("current_database() <> 'boulio_sandbox'"));
check(
  'function shared mountpoint exists for the read-only functions volume',
  existsSync(join(root, 'deploy/self-hosted/functions/_shared'))
);

spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
const started = spawnSync(
  'docker',
  ['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=sandbox', '-e', 'POSTGRES_DB=postgres', 'postgres:17-alpine'],
  { encoding: 'utf8' }
);
check('catalog database started', started.status === 0);

function psql(database: string, sql: string, file?: string) {
  const args = ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-q'];
  return spawnSync('docker', args, { input: file ? readFileSync(file) : sql, encoding: 'utf8' });
}

function psqlValue(database: string, sql: string) {
  const result = spawnSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-tA'],
    { input: sql, encoding: 'utf8' }
  );
  return { status: result.status, value: result.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '', error: result.stderr };
}

if (started.status === 0) {
  let ready = false;
  let stable = 0;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const probe = psqlValue('postgres', 'select 1');
    stable = probe.status === 0 && probe.value === '1' ? stable + 1 : 0;
    if (stable >= 3) {
      ready = true;
      break;
    }
    spawnSync('sleep', ['0.4']);
  }
  check('catalog database accepted connections', ready);

  if (ready) {
    const created = psql('postgres', 'create database boulio_sandbox;');
    check('boulio_sandbox database can be created beside postgres', created.status === 0);
    const bootstrap = psql('boulio_sandbox', '', join(root, 'supabase/tests/standalone_postgres_bootstrap.sql'));
    check('sandbox auth bootstrap applies', bootstrap.status === 0);
    const migrations = spawnSync('bash', ['-lc', 'ls supabase/migrations/*.sql | sort'], { cwd: root, encoding: 'utf8' });
    let migrationsOk = bootstrap.status === 0;
    for (const file of migrations.stdout.trim().split('\n')) {
      const applied = psql('boulio_sandbox', '', join(root, file));
      if (applied.status !== 0) {
        migrationsOk = false;
        console.error(applied.stderr);
        break;
      }
    }
    check('migrations through 000017 apply to boulio_sandbox', migrationsOk && migrations.stdout.includes('20261209_000017_boulio_unpaid_order_limit.sql'));

    const mapped = psql('boulio_sandbox', '', join(root, 'supabase/sql/sandbox/natcom-airtime-5-apply.sql'));
    const limited = psql('boulio_sandbox', '', join(root, 'supabase/sql/sandbox/natcom-airtime-5-only-active.sql'));
    const catalog = psqlValue(
      'boulio_sandbox',
      `select count(*)::text || '|' || min(name) || '|' || min(external_product_id) || '|' || min(external_product_metadata->>'recipient_receives') || '|' || (min(total_usd) = 5.99)::text
       from public.topup_products where active`
    );
    check(
      'only the verified Natcom sandbox product stays active',
      mapped.status === 0 && limited.status === 0 && catalog.value === '1|Natcom Airtime $5|9762|647.21 HTG|true'
    );

    const refusedMapping = psql('postgres', '', join(root, 'supabase/sql/sandbox/natcom-airtime-5-apply.sql'));
    const refusedLimit = psql('postgres', '', join(root, 'supabase/sql/sandbox/natcom-airtime-5-only-active.sql'));
    check(
      'sandbox catalog scripts do not run against another database',
      refusedMapping.status !== 0 &&
        refusedMapping.stderr.includes('boulio_sandbox') &&
        refusedLimit.status !== 0 &&
        refusedLimit.stderr.includes('boulio_sandbox')
    );
  }
  spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
}

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('sandbox environment checks passed');
