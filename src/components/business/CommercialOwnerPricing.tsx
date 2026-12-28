import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View
} from 'react-native';

import { useLanguage } from '@/lib/i18n';
import {
  getOwnerPricing,
  setOwnerMarkup,
  removeOwnerOverride,
  parseOwnerMarkup,
  parseOwnerFixedPrice,
  setOwnerFixedPrice,
  type OwnerPricing
} from '@/lib/commercialOwnerPricing';

import {
  BusinessColors as C,
  BusinessFonts as F
} from './businessTheme';

const translations = {
  en: {
    title: 'Pricing & Profit',
    description: 'Manage your customer selling prices.',
    markup: 'Default markup (%)',
    override: 'Fixed selling price (USD)',
    invalidPrice: 'Enter a valid selling price.',
    belowCost: 'Selling price cannot be below purchase cost.',
    purchase: 'Purchase price',
    selling: 'Selling price',
    profit: 'Gross profit',
    save: 'Save markup',
    restore: 'Restore default',
    refresh: 'Refresh pricing',
    search: 'Search products',
    inherited: 'Default pricing',
    custom: 'Custom pricing',
    unavailable: 'Not configured',
    empty: 'No eligible products available.',
    saved: 'Pricing updated.',
    error: 'Pricing could not be updated or loaded.',
    invalid: 'Enter a valid markup percentage.',
    defaultRequired: 'Configure default pricing first.'
  },
  ht: {
    title: 'Pri ak pwofi',
    description: 'Jere pri ou vann bay kliyan yo.',
    markup: 'Maj pa defo (%)',
    override: 'Pri vant fiks (USD)',
    invalidPrice: 'Antre yon pri vant ki valab.',
    belowCost: 'Pri vant lan pa ka pi ba pase pri acha a.',
    purchase: 'Pri acha',
    selling: 'Pri vant',
    profit: 'Pwofi brit',
    save: 'Anrejistre maj',
    restore: 'Retabli pri pa defo',
    refresh: 'Rafrechi pri yo',
    search: 'Chèche pwodwi',
    inherited: 'Pri pa defo',
    custom: 'Pri pèsonalize',
    unavailable: 'Poko konfigire',
    empty: 'Pa gen pwodwi disponib.',
    saved: 'Pri yo mete ajou.',
    error: 'Pa kapab chaje oswa mete pri yo ajou.',
    invalid: 'Antre yon pousantaj maj ki valab.',
    defaultRequired: 'Konfigire pri pa defo anvan.'
  },
  fr: {
    title: 'Prix et bénéfices',
    description: 'Gérez vos prix de vente.',
    markup: 'Majoration par défaut (%)',
    override: 'Prix de vente fixe (USD)',
    invalidPrice: 'Saisissez un prix de vente valide.',
    belowCost: 'Le prix de vente ne peut pas être inférieur au prix d’achat.',
    purchase: "Prix d’achat",
    selling: 'Prix de vente',
    profit: 'Bénéfice brut',
    save: 'Enregistrer',
    restore: 'Rétablir le prix par défaut',
    refresh: 'Actualiser les prix',
    search: 'Rechercher des produits',
    inherited: 'Prix par défaut',
    custom: 'Prix personnalisé',
    unavailable: 'Non configuré',
    empty: 'Aucun produit disponible.',
    saved: 'Prix mis à jour.',
    error: 'Impossible de charger ou modifier les prix.',
    invalid: 'Saisissez un pourcentage valide.',
    defaultRequired: 'Configurez le prix par défaut.'
  },
  es: {
    title: 'Precios y ganancias',
    description: 'Gestiona tus precios de venta.',
    markup: 'Recargo predeterminado (%)',
    override: 'Precio de venta fijo (USD)',
    invalidPrice: 'Introduce un precio de venta válido.',
    belowCost: 'El precio de venta no puede ser inferior al precio de compra.',
    purchase: 'Precio de compra',
    selling: 'Precio de venta',
    profit: 'Ganancia bruta',
    save: 'Guardar recargo',
    restore: 'Restaurar precio predeterminado',
    refresh: 'Actualizar precios',
    search: 'Buscar productos',
    inherited: 'Precio predeterminado',
    custom: 'Precio personalizado',
    unavailable: 'Sin configurar',
    empty: 'No hay productos disponibles.',
    saved: 'Precios actualizados.',
    error: 'No se pudieron cargar o actualizar los precios.',
    invalid: 'Introduce un porcentaje válido.',
    defaultRequired: 'Configura primero el precio predeterminado.'
  },
  pt: {
    title: 'Preços e lucros',
    description: 'Gerencie seus preços de venda.',
    markup: 'Acréscimo padrão (%)',
    override: 'Preço de venda fixo (USD)',
    invalidPrice: 'Informe um preço de venda válido.',
    belowCost: 'O preço de venda não pode ser inferior ao preço de compra.',
    purchase: 'Preço de compra',
    selling: 'Preço de venda',
    profit: 'Lucro bruto',
    save: 'Salvar acréscimo',
    restore: 'Restaurar preço padrão',
    refresh: 'Atualizar preços',
    search: 'Buscar produtos',
    inherited: 'Preço padrão',
    custom: 'Preço personalizado',
    unavailable: 'Não configurado',
    empty: 'Nenhum produto disponível.',
    saved: 'Preços atualizados.',
    error: 'Não foi possível carregar ou atualizar os preços.',
    invalid: 'Informe um percentual válido.',
    defaultRequired: 'Configure primeiro o preço padrão.'
  }
};

export function CommercialOwnerPricing({
  accountId
}: {
  accountId: string;
}) {
  const language = useLanguage();
  const { width } = useWindowDimensions();
  const desktop = width >= 1200;
  const d = translations[language as keyof typeof translations]
    ?? translations.ht;

  const [pricing, setPricing] = useState<OwnerPricing | null>(null);
  const [defaultMarkup, setDefaultMarkup] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [editingProduct, setEditingProduct] =
    useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const compactLabels = {
    en: { product: 'Product', save: 'Save', edit: 'Edit', cancel: 'Cancel', reset: 'Reset', markup: 'Markup' },
    ht: { product: 'Pwodwi', save: 'Anrejistre', edit: 'Modifye', cancel: 'Anile', reset: 'Retabli', markup: 'Maj' },
    fr: { product: 'Produit', save: 'Enregistrer', edit: 'Modifier', cancel: 'Annuler', reset: 'Rétablir', markup: 'Majoration' },
    es: { product: 'Producto', save: 'Guardar', edit: 'Editar', cancel: 'Cancelar', reset: 'Restaurar', markup: 'Recargo' },
    pt: { product: 'Produto', save: 'Salvar', edit: 'Editar', cancel: 'Cancelar', reset: 'Restaurar', markup: 'Acréscimo' }
  };

  const labels = compactLabels[
    language as keyof typeof compactLabels
  ] ?? compactLabels.ht;

  const lock = useRef(false);

  const refresh = useCallback(async () => {
    const result = await getOwnerPricing(accountId);

    const defaultRule = result.rules.find(
      r => r.supplier_product_id === null
    );

    setPricing(result);

    setDefaultMarkup(
      defaultRule?.pricing_method === 'percentage_markup'
        ? String(defaultRule.pricing_value)
        : ''
    );

    setDrafts(Object.fromEntries(
      result.products.map(product => {
        const rule = result.rules.find(
          r => r.supplier_product_id === product.product_id
        );

        const price = rule?.pricing_method === 'fixed_price'
          ? rule.pricing_value
          : product.selling_price_usd;

        return [
          product.product_id,
          price === null ? '' : price.toFixed(2)
        ];
      })
    ));
  }, [accountId]);

  const run = useCallback(async (
    operation?: () => Promise<void>
  ) => {
    if (lock.current) return;

    lock.current = true;
    setBusy(true);
    setError('');
    setMessage('');

    try {
      if (operation) await operation();

      await refresh();

      if (operation) {
        setMessage(d.saved);
        setEditingProduct(null);
      }
    } catch (e) {
      setPricing(null);

      setError(
        e instanceof Error &&
        e.message === 'DEFAULT_PRICING_REQUIRED'
          ? d.defaultRequired
          : e instanceof Error &&
              e.message === 'PRICE_BELOW_COST'
            ? d.belowCost
            : d.error
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [refresh, d.saved, d.error, d.defaultRequired, d.belowCost]);

  useEffect(() => {
    void run();
  }, [run]);

  const save = (productId: string | null, input: string) => {
    if (lock.current) return;

    let markup: number;

    try {
      markup = parseOwnerMarkup(input);
    } catch {
      setError(d.invalid);
      setMessage('');
      return;
    }

    void run(() =>
      setOwnerMarkup(accountId, productId, markup)
    );
  };

  const saveFixedPrice = (
    productId: string,
    input: string,
    purchasePrice: number | null
  ) => {
    if (lock.current) return;

    let price: number;

    try {
      price = parseOwnerFixedPrice(input);
    } catch {
      setError(d.invalidPrice);
      setMessage('');
      return;
    }

    if (purchasePrice === null) {
      setError(d.error);
      setMessage('');
      return;
    }

    if (price < purchasePrice) {
      setError(d.belowCost);
      setMessage('');
      return;
    }

    void run(() =>
      setOwnerFixedPrice(accountId, productId, price)
    );
  };

  const money = (value: number | null) =>
    value === null
      ? d.unavailable
      : '$' + value.toFixed(2);

  const ruleLabel = (rule: OwnerPricing['rules'][number]) => {
    if (rule.pricing_method === 'percentage_markup') {
      return `${rule.pricing_value}%`;
    }

    if (rule.pricing_method === 'fixed_markup') {
      return `+ $${rule.pricing_value.toFixed(2)}`;
    }

    return `$${rule.pricing_value.toFixed(2)}`;
  };

  const defaultRule = pricing?.rules.find(
    r => r.supplier_product_id === null
  );

  const products = pricing?.products.filter(p =>
    `${p.carrier} ${p.product_name}`
      .toLowerCase()
      .includes(search.trim().toLowerCase())
  ) ?? [];

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <Text style={[styles.heading, { flex: 1 }]}>
          {d.title}
        </Text>

        <Pressable
          disabled={busy}
          onPress={() => void run()}
          accessibilityRole="button"
          accessibilityLabel={d.refresh}
          style={styles.iconButton}
        >
          <Text style={styles.iconText}>↻</Text>
        </Pressable>
      </View>

      {busy && <ActivityIndicator color={C.primary} />}

      {!!error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}

      {!!message && (
        <Text accessibilityRole="alert" style={styles.success}>
          {message}
        </Text>
      )}

      {pricing && (
        <>
          <View style={styles.toolbar}>
            <View style={{ flex: 1, minWidth: 130 }}>
              <Text style={styles.value}>{d.markup}</Text>
              <Text style={styles.muted}>
                {defaultRule
                  ? ruleLabel(defaultRule)
                  : d.unavailable}
              </Text>
            </View>

            <TextInput
              accessibilityLabel={d.markup}
              placeholder="%"
              value={defaultMarkup}
              onChangeText={setDefaultMarkup}
              editable={!busy}
              keyboardType="decimal-pad"
              style={styles.markupInput}
            />

            <Pressable
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={`${labels.save}: ${d.markup}`}
              onPress={() => save(null, defaultMarkup)}
              style={styles.primary}
            >
              <Text style={styles.buttonText}>{labels.save}</Text>
            </Pressable>
          </View>

          <View style={styles.searchBox}>
            <Text style={styles.searchIcon}>⌕</Text>
            <TextInput
              accessibilityLabel={d.search}
              placeholder={d.search}
              value={search}
              onChangeText={setSearch}
              style={styles.searchInput}
            />
          </View>

          {products.length === 0 && (
            <Text style={styles.muted}>{d.empty}</Text>
          )}

          {desktop && products.length > 0 && (
            <View style={styles.tableHeader}>
              <Text style={[styles.label, styles.productCell]}>
                {labels.product}
              </Text>
              {[d.purchase, d.selling, d.profit].map(label => (
                <Text key={label} style={[styles.label, styles.moneyCell]}>
                  {label}
                </Text>
              ))}
              <Text style={[styles.label, styles.actionsCell]}>
                {d.override}
              </Text>
            </View>
          )}

          {products.map(product => {
            const rule = pricing.rules.find(
              r => r.supplier_product_id === product.product_id
            );

            const effectiveRule = rule ?? defaultRule;
            const editing = editingProduct === product.product_id;

            return (
              <View key={product.product_id} style={styles.productRow}>
                <View style={desktop ? styles.tableRow : styles.mobileRow}>
                  <View style={desktop ? styles.productCell : undefined}>
                    <Text style={styles.productName}>
                      {product.carrier} — {product.product_name}
                    </Text>
                  </View>

                  {[
                    [d.purchase, money(product.purchase_price_usd)],
                    [d.selling, money(product.selling_price_usd)],
                    [d.profit, money(product.gross_profit_usd)]
                  ].map(([label, value]) => (
                    <View
                      key={label}
                      style={desktop ? styles.moneyCell : styles.row}
                    >
                      {!desktop && (
                        <Text style={styles.label}>{label}</Text>
                      )}
                      <Text style={[
                        styles.value,
                        label === d.profit && styles.success
                      ]}>
                        {value}
                      </Text>
                    </View>
                  ))}

                  <View style={[
                    styles.toolbar,
                    desktop && styles.actionsCell
                  ]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.value}>
                        {effectiveRule
                          ? ruleLabel(effectiveRule)
                          : d.unavailable}
                      </Text>
                      <Text style={styles.muted}>
                        {rule ? d.custom : d.inherited}
                      </Text>
                    </View>

                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`${labels.edit}: ${product.product_name}`}
                      onPress={() => setEditingProduct(
                        editing ? null : product.product_id
                      )}
                      style={styles.iconButton}
                    >
                      <Text style={styles.iconText}>✎</Text>
                    </Pressable>
                  </View>
                </View>

                {editing && (
                  <View style={styles.editor}>
                    <Text style={styles.label}>{d.override}</Text>

                    <TextInput
                      accessibilityLabel={`${product.product_name} ${d.override}`}
                      placeholder="0.00"
                      value={drafts[product.product_id] ?? ''}
                      onChangeText={value => setDrafts(previous => ({
                        ...previous,
                        [product.product_id]: value
                      }))}
                      editable={!busy}
                      keyboardType="decimal-pad"
                      style={styles.markupInput}
                    />

                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      onPress={() => saveFixedPrice(
                        product.product_id,
                        drafts[product.product_id] ?? '',
                        product.purchase_price_usd
                      )}
                      style={styles.primary}
                    >
                      <Text style={styles.buttonText}>
                        {labels.save}
                      </Text>
                    </Pressable>

                    {rule && (
                      <Pressable
                        disabled={busy}
                        accessibilityRole="button"
                        accessibilityLabel={d.restore}
                        onPress={() => void run(() =>
                          removeOwnerOverride(
                            accountId,
                            product.product_id
                          )
                        )}
                        style={styles.secondary}
                      >
                        <Text style={styles.value}>{labels.reset}</Text>
                      </Pressable>
                    )}

                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      onPress={() => setEditingProduct(null)}
                      style={styles.secondary}
                    >
                      <Text style={styles.value}>{labels.cancel}</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            );
          })}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: C.white,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 16,
    padding: 20,
    gap: 18
  },
  heading: {
    color: C.ink,
    fontFamily: F.semiBold,
    fontSize: 24
  },
  toolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10
  },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    gap: 12
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  productRow: {
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    gap: 10
  },
  mobileRow: {
    gap: 8
  },
  productCell: {
    flex: 2.5,
    minWidth: 0
  },
  moneyCell: {
    flex: 1,
    minWidth: 75
  },
  actionsCell: {
    flex: 1.5,
    minWidth: 130
  },
  editor: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    backgroundColor: C.white,
    paddingVertical: 8,
    gap: 8
  },
  markupInput: {
    width: 82,
    minHeight: 40,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    color: C.ink,
    fontFamily: F.medium
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    gap: 8
  },
  searchInput: {
    flex: 1,
    minHeight: 46,
    color: C.ink,
    fontFamily: F.regular
  },
  searchIcon: {
    color: C.muted,
    fontSize: 24
  },
  iconButton: {
    minWidth: 36,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  iconText: {
    color: C.muted,
    fontSize: 22
  },
  primary: {
    backgroundColor: C.primary,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 8
  },
  secondary: {
    borderWidth: 1,
    borderColor: C.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8
  },
  buttonText: {
    color: C.white,
    fontFamily: F.medium,
    fontSize: 14
  },
  productName: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 15
  },
  label: {
    color: C.muted,
    fontFamily: F.medium,
    fontSize: 14
  },
  muted: {
    color: C.muted,
    fontFamily: F.regular,
    fontSize: 12
  },
  value: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 15
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8
  },
  error: {
    color: C.danger,
    fontFamily: F.medium
  },
  success: {
    color: C.primary,
    fontFamily: F.medium
  }
});
