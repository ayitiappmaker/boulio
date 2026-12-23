import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Colors } from '@/constants/theme';
import { readAdminCommercial } from '@/lib/adminCommercial';

const color = Colors.light;

type Environment = 'preproduction' | 'production';

type Product = {
  id: string;
  supplier_product_id: string;
  carrier: string;
  product_name: string;
  product_type: string;
  supplier_cost_usd: number | string;
  supplier_fee_usd: number | string;
  active: boolean;
};

type Rule = {
  id: string;
  supplier_product_id: string | null;
  pricing_method: string;
  pricing_value: number | string;
};

const card = {
  borderWidth: 1,
  borderColor: color.border,
  borderRadius: 12,
  padding: 14,
  marginTop: 12,
  backgroundColor: color.surface,
} as const;

const muted = {
  color: color.muted,
  marginTop: 4,
};

const input = {
  borderWidth: 1,
  borderColor: color.border,
  borderRadius: 8,
  padding: 10,
  marginTop: 8,
  color: color.text,
};

const money = (value: number) => `$${value.toFixed(2)}`;

function parseMarkup(value: string): number | null {
  if (!/^\d+(\.\d{1,4})?$/.test(value.trim())) return null;

  const amount = Number(value);

  return Number.isFinite(amount) &&
    amount >= 0 &&
    amount <= 99999999.9999
    ? amount
    : null;
}

function calculatePrice(cost: number, rule?: Rule) {
  if (!rule || !Number.isFinite(cost) || cost <= 0) return null;

  const value = Number(rule.pricing_value);
  if (!Number.isFinite(value) || value < 0) return null;

  let price: number;

  switch (rule.pricing_method) {
    case 'percentage_markup':
      price = cost * (1 + value / 100);
      break;
    case 'fixed_markup':
      price = cost + value;
      break;
    case 'fixed_price':
      price = value;
      break;
    default:
      return null;
  }

  price = Math.round((price + Number.EPSILON) * 100) / 100;

  return price >= cost && price > 0 ? price : null;
}

export default function CommercialPricing() {
  const [environment, setEnvironment] =
    useState<Environment>('preproduction');

  const [loadedEnvironment, setLoadedEnvironment] =
    useState<Environment | null>(null);

  const [products, setProducts] = useState<Product[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [defaultMarkup, setDefaultMarkup] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const operationLock = useRef(false);

  async function refresh(target: Environment) {
    const result = await readAdminCommercial(
      'commercial_pricing',
      { supplier_environment: target },
    );

    if (
      result.supplier_environment !== target ||
      !Array.isArray(result.products) ||
      !Array.isArray(result.rules)
    ) {
      throw new Error('Invalid pricing response');
    }

    const nextRules: Rule[] = result.rules;
    const defaultRule = nextRules.find(
      rule => rule.supplier_product_id === null,
    );

    setProducts(result.products);
    setRules(nextRules);
    setDefaultMarkup(
      defaultRule?.pricing_method === 'percentage_markup'
        ? String(defaultRule.pricing_value)
        : '',
    );
    setDrafts({});
    setLoadedEnvironment(target);
  }

  async function load(target: Environment) {
    if (operationLock.current) return;

    operationLock.current = true;
    setBusy(true);
    setEnvironment(target);
    setLoadedEnvironment(null);
    setProducts([]);
    setRules([]);
    setDrafts({});
    setDefaultMarkup('');
    setMessage('');
    setError('');

    try {
      await refresh(target);
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message
        : 'Pricing unavailable');
    } finally {
      operationLock.current = false;
      setBusy(false);
    }
  }

  async function save(productId: string | null, value: string) {
    const markup = parseMarkup(value);

    if (
      operationLock.current ||
      loadedEnvironment !== environment ||
      markup === null
    ) return;

    operationLock.current = true;
    setBusy(true);
    setError('');
    setMessage('');

    try {
      await readAdminCommercial(
        'commercial_set_wholesale_markup',
        {
          supplier_environment: environment,
          supplier_product_id: productId,
          markup,
        },
      );

      setMessage('Markup saved.');
      setLoadedEnvironment(null);
      await refresh(environment);
    } catch (cause) {
      setLoadedEnvironment(null);
      setError(
        (cause instanceof Error ? cause.message : 'Pricing update failed') +
        '. Reload pricing before retrying.',
      );
    } finally {
      operationLock.current = false;
      setBusy(false);
    }
  }

  async function removeOverride(productId: string) {
    if (
      operationLock.current ||
      loadedEnvironment !== environment
    ) return;

    operationLock.current = true;
    setBusy(true);
    setError('');
    setMessage('');

    try {
      await readAdminCommercial(
        'commercial_remove_wholesale_override',
        {
          supplier_environment: environment,
          supplier_product_id: productId,
        },
      );

      setMessage('Product override removed.');
      setLoadedEnvironment(null);
      await refresh(environment);
    } catch (cause) {
      setLoadedEnvironment(null);
      setError(
        (cause instanceof Error ? cause.message : 'Override removal failed') +
        '. Reload pricing before retrying.',
      );
    } finally {
      operationLock.current = false;
      setBusy(false);
    }
  }

  const defaultRule = rules.find(
    rule => rule.supplier_product_id === null,
  );

  const ready = loadedEnvironment === environment && !busy;

  const visibleProducts = products.filter(product =>
    `${product.carrier} ${product.product_name} ${product.supplier_product_id}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );

  return (
    <View style={card}>
      <Text style={{
        color: color.text,
        fontSize: 18,
        fontWeight: '700',
      }}>
        Wholesale pricing
      </Text>

      <Text style={muted}>
        Manage Boulio markup on supplier costs, including supplier fees.
        Pricing changes do not activate sales.
      </Text>

      <View style={{ flexDirection: 'row', gap: 12, marginTop: 12 }}>
        {(['preproduction', 'production'] as const).map(target => (
          <Pressable
            key={target}
            disabled={busy}
            onPress={() => void load(target)}
            style={{
              padding: 10,
              borderWidth: 1,
              borderRadius: 8,
              borderColor: environment === target
                ? color.primary
                : color.border,
            }}
          >
            <Text style={{ color: color.text }}>
              {target === 'production' ? 'Production' : 'Preproduction'}
            </Text>
          </Pressable>
        ))}
      </View>

      <Pressable
        disabled={busy}
        onPress={() => void load(environment)}
      >
        <Text style={{ color: color.primary, marginTop: 12 }}>
          Load / refresh pricing
        </Text>
      </Pressable>

      {busy && <ActivityIndicator style={{ marginTop: 12 }} />}

      {!!error && <Text style={{ color: color.danger }}>{error}</Text>}
      {!!message && <Text style={muted}>{message}</Text>}

      {loadedEnvironment === environment && (
        <>
          <View style={card}>
            <Text style={{ color: color.text, fontWeight: '700' }}>
              Default wholesale markup (%)
            </Text>

            <Text style={muted}>
              Current rule: {defaultRule
                ? `${defaultRule.pricing_method}: ${defaultRule.pricing_value}`
                : 'Not configured'}
            </Text>

            <TextInput
              value={defaultMarkup}
              onChangeText={setDefaultMarkup}
              keyboardType="decimal-pad"
              editable={ready}
              placeholder="Enter markup percentage"
              style={input}
            />

            <Pressable
              disabled={!ready || parseMarkup(defaultMarkup) === null}
              onPress={() => void save(null, defaultMarkup)}
            >
              <Text style={{
                color: color.primary,
                marginTop: 12,
                opacity: ready && parseMarkup(defaultMarkup) !== null
                  ? 1 : 0.4,
              }}>
                Save {environment} default markup
              </Text>
            </Pressable>
          </View>

          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search carrier, product or supplier ID"
            style={input}
          />

          <Text style={muted}>
            {visibleProducts.length} products
          </Text>

          {visibleProducts.map(product => {
            const override = rules.find(
              rule => rule.supplier_product_id === product.id,
            );

            const effectiveRule = override ?? defaultRule;

            const cost = Number(product.supplier_cost_usd) +
              Number(product.supplier_fee_usd);

            const currentPrice = calculatePrice(cost, effectiveRule);

            const draft = drafts[product.id] ??
              (effectiveRule?.pricing_method === 'percentage_markup'
                ? String(effectiveRule.pricing_value)
                : '');

            const proposedMarkup = parseMarkup(draft);

            const preview = proposedMarkup === null
              ? null
              : calculatePrice(cost, {
                  id: '',
                  supplier_product_id: product.id,
                  pricing_method: 'percentage_markup',
                  pricing_value: proposedMarkup,
                });

            return (
              <View key={product.id} style={card}>
                <Text style={{
                  color: color.text,
                  fontWeight: '700',
                }}>
                  {product.carrier} · {product.product_name}
                </Text>

                <Text style={muted}>
                  {product.active ? 'Active' : 'Inactive'}
                  {' · '}
                  {override ? 'Product override' : 'Default pricing'}
                </Text>

                <Text style={muted}>
                  Supplier cost: {money(cost)}
                </Text>

                <Text style={muted}>
                  Current wholesale: {currentPrice === null
                    ? 'Unavailable'
                    : money(currentPrice)}
                </Text>

                <TextInput
                  value={draft}
                  editable={ready}
                  keyboardType="decimal-pad"
                  onChangeText={value => setDrafts(previous => ({
                    ...previous,
                    [product.id]: value,
                  }))}
                  placeholder="Product markup %"
                  style={input}
                />

                {preview !== null && (
                  <>
                    <Text style={muted}>
                      Proposed wholesale: {money(preview)}
                    </Text>
                    <Text style={muted}>
                      Gross profit: {money(preview - cost)}
                    </Text>
                  </>
                )}

                <Pressable
                  disabled={!ready || proposedMarkup === null}
                  onPress={() => void save(product.id, draft)}
                >
                  <Text style={{
                    color: color.primary,
                    marginTop: 10,
                    opacity: ready && proposedMarkup !== null ? 1 : 0.4,
                  }}>
                    Save product override
                  </Text>
                </Pressable>

                {override && (
                  <Pressable
                    disabled={!ready || !defaultRule}
                    onPress={() => void removeOverride(product.id)}
                  >
                    <Text style={{
                      color: color.danger,
                      marginTop: 10,
                      opacity: ready && defaultRule ? 1 : 0.4,
                    }}>
                      Restore default pricing
                    </Text>
                  </Pressable>
                )}
              </View>
            );
          })}
        </>
      )}
    </View>
  );
}
