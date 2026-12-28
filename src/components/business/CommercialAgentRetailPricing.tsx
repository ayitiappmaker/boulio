import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { useLanguage } from '@/lib/i18n';
import {
  getCommercialAgents,
  type CommercialAgent,
} from '@/lib/commercial';
import {
  getOwnerPricing,
  parseOwnerMarkup,
  parseOwnerFixedPrice,
  type OwnerPricingProduct,
} from '@/lib/commercialOwnerPricing';
import {
  getAgentRetailPricing,
  setAgentRetailPrice,
  removeAgentRetailOverride,
  resolveAgentRetailRule,
  previewAgentRetailPrice,
  type AgentRetailRule,
} from '@/lib/commercialAgentRetailPricing';
import {
  getAgentWholesalePricing,
  resolveAgentWholesaleRule,
  previewAgentWholesalePrice,
  type AgentWholesaleRule,
} from '@/lib/commercialAgentWholesalePricing';
import {
  BusinessColors as C,
  BusinessFonts as F,
  BusinessStyles,
} from './businessTheme';

const copy = {
  en: {
    title: 'Agent retail pricing',
    help: 'Configure the prices your agents charge customers.',
    pending: 'Configuration only. Not yet applied to sales. All-agent previews use global wholesale pricing; individual costs may differ.',
    target: 'Pricing applies to',
    all: 'All agents',
    defaultMarkup: 'Default markup (%)',
    products: 'Product pricing',
    cost: 'Agent cost',
    price: 'Customer price',
    fixed: 'Fixed price (USD)',
    inherited: 'Inherited',
    configured: 'Configured',
    unavailable: 'Unavailable',
    save: 'Save',
    reset: 'Remove override',
    search: 'Search products',
    previous: 'Previous',
    next: 'Next',
    retry: 'Retry',
    saved: 'Pricing saved.',
    removed: 'Override removed.',
    failed: 'Pricing could not be updated. Reload and retry.',
    loadError: 'Pricing could not be loaded.',
    invalid: 'Enter a valid price or markup.',
    belowCost: 'Price cannot be below the applicable agent cost.',
    empty: 'No matching products.',
    noAgents: 'No active agents on this page.',
  },
  ht: {
    title: 'Pri vant ajan',
    help: 'Fikse pri ajan ou yo chaje kliyan.',
    pending: 'Konfigirasyon sèlman. Li poko aplike nan lavant. Aperçu pou tout ajan itilize pri an gwo jeneral; pri chak ajan ka diferan.',
    target: 'Pri sa yo aplike pou',
    all: 'Tout ajan',
    defaultMarkup: 'Maj pa defo (%)',
    products: 'Pri pwodwi',
    cost: 'Pri ajan peye',
    price: 'Pri kliyan',
    fixed: 'Pri fiks (USD)',
    inherited: 'Erite',
    configured: 'Konfigire',
    unavailable: 'Pa disponib',
    save: 'Anrejistre',
    reset: 'Retire pri espesyal',
    search: 'Chèche pwodwi',
    previous: 'Anvan',
    next: 'Apre',
    retry: 'Eseye ankò',
    saved: 'Pri a anrejistre.',
    removed: 'Pri espesyal la retire.',
    failed: 'Pa kapab mete pri a ajou. Rechaje epi eseye ankò.',
    loadError: 'Pa kapab chaje pri yo.',
    invalid: 'Antre yon pri oswa yon maj ki valab.',
    belowCost: 'Pri a pa ka pi ba pase pri ajan an peye.',
    empty: 'Pa gen pwodwi ki koresponn.',
    noAgents: 'Pa gen ajan aktif sou paj sa a.',
  },
  fr: {
    title: 'Prix de vente des agents',
    help: 'Configurez les prix facturés aux clients par vos agents.',
    pending: 'Configuration uniquement. Non appliquée aux ventes. Les aperçus globaux utilisent les prix de gros généraux; les coûts individuels peuvent varier.',
    target: 'Tarification applicable à',
    all: 'Tous les agents',
    defaultMarkup: 'Marge par défaut (%)',
    products: 'Prix des produits',
    cost: 'Coût agent',
    price: 'Prix client',
    fixed: 'Prix fixe (USD)',
    inherited: 'Hérité',
    configured: 'Configuré',
    unavailable: 'Indisponible',
    save: 'Enregistrer',
    reset: 'Supprimer le prix spécial',
    search: 'Rechercher des produits',
    previous: 'Précédent',
    next: 'Suivant',
    retry: 'Réessayer',
    saved: 'Prix enregistré.',
    removed: 'Prix spécial supprimé.',
    failed: 'Modification impossible. Rechargez et réessayez.',
    loadError: 'Impossible de charger les prix.',
    invalid: 'Saisissez un prix ou une marge valide.',
    belowCost: 'Le prix ne peut être inférieur au coût applicable à l’agent.',
    empty: 'Aucun produit correspondant.',
    noAgents: 'Aucun agent actif sur cette page.',
  },
  es: {
    title: 'Precios de venta de agentes',
    help: 'Configura los precios que tus agentes cobran a los clientes.',
    pending: 'Solo configuración. Aún no se aplica a las ventas. Las vistas globales usan precios mayoristas generales; los costos individuales pueden variar.',
    target: 'Precios aplicables a',
    all: 'Todos los agentes',
    defaultMarkup: 'Recargo predeterminado (%)',
    products: 'Precios de productos',
    cost: 'Costo del agente',
    price: 'Precio al cliente',
    fixed: 'Precio fijo (USD)',
    inherited: 'Heredado',
    configured: 'Configurado',
    unavailable: 'No disponible',
    save: 'Guardar',
    reset: 'Eliminar precio especial',
    search: 'Buscar productos',
    previous: 'Anterior',
    next: 'Siguiente',
    retry: 'Reintentar',
    saved: 'Precio guardado.',
    removed: 'Precio especial eliminado.',
    failed: 'No se pudo actualizar. Recarga y reintenta.',
    loadError: 'No se pudieron cargar los precios.',
    invalid: 'Introduce un precio o recargo válido.',
    belowCost: 'El precio no puede ser inferior al costo del agente.',
    empty: 'No hay productos coincidentes.',
    noAgents: 'No hay agentes activos en esta página.',
  },
  pt: {
    title: 'Preços de venda dos agentes',
    help: 'Configure os preços que seus agentes cobram dos clientes.',
    pending: 'Apenas configuração. Ainda não aplicada às vendas. As prévias globais usam preços gerais de atacado; os custos individuais podem variar.',
    target: 'Preços aplicáveis a',
    all: 'Todos os agentes',
    defaultMarkup: 'Acréscimo padrão (%)',
    products: 'Preços dos produtos',
    cost: 'Custo do agente',
    price: 'Preço ao cliente',
    fixed: 'Preço fixo (USD)',
    inherited: 'Herdado',
    configured: 'Configurado',
    unavailable: 'Indisponível',
    save: 'Salvar',
    reset: 'Remover preço especial',
    search: 'Buscar produtos',
    previous: 'Anterior',
    next: 'Próximo',
    retry: 'Tentar novamente',
    saved: 'Preço salvo.',
    removed: 'Preço especial removido.',
    failed: 'Não foi possível atualizar. Recarregue e tente novamente.',
    loadError: 'Não foi possível carregar os preços.',
    invalid: 'Informe um preço ou acréscimo válido.',
    belowCost: 'O preço não pode ser inferior ao custo do agente.',
    empty: 'Nenhum produto correspondente.',
    noAgents: 'Nenhum agente ativo nesta página.',
  },
};

export function CommercialAgentRetailPricing({
  accountId,
}: {
  accountId: string;
}) {
  const language = useLanguage();
  const { width } = useWindowDimensions();
  const desktop = width >= 1200;

  const compactLabels = {
    en: { product: 'Product', edit: 'Edit', cancel: 'Cancel', reset: 'Reset' },
    ht: { product: 'Pwodwi', edit: 'Modifye', cancel: 'Anile', reset: 'Retabli' },
    fr: { product: 'Produit', edit: 'Modifier', cancel: 'Annuler', reset: 'Rétablir' },
    es: { product: 'Producto', edit: 'Editar', cancel: 'Cancelar', reset: 'Restaurar' },
    pt: { product: 'Produto', edit: 'Editar', cancel: 'Cancelar', reset: 'Restaurar' },
  };

  const labels = compactLabels[
    language as keyof typeof compactLabels
  ] ?? compactLabels.ht;

  const [editingProduct, setEditingProduct] =
    useState<string | null>(null);
  const d = copy[language as keyof typeof copy] ?? copy.ht;

  const [rules, setRules] = useState<AgentRetailRule[]>([]);
  const [wholesaleRules, setWholesaleRules] =
    useState<AgentWholesaleRule[]>([]);
  const [products, setProducts] = useState<OwnerPricingProduct[]>([]);
  const [agents, setAgents] = useState<CommercialAgent[]>([]);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [markup, setMarkup] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const lock = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setReady(false);
    setError('');

    try {
      const [retail, wholesale, catalog, agentPage] = await Promise.all([
        getAgentRetailPricing(accountId),
        getAgentWholesalePricing(accountId),
        getOwnerPricing(accountId),
        getCommercialAgents(accountId, page),
      ]);

      if (
        retail.supplier_environment !== catalog.supplier_environment ||
        wholesale.supplier_environment !==
        catalog.supplier_environment
      ) {
        throw new Error('ENVIRONMENT_MISMATCH');
      }

      const activeAgents = agentPage.items.filter(
        agent => agent.status === 'active'
      );

      setRules(retail.rules);
      setWholesaleRules(wholesale.rules);
      setProducts(catalog.products);
      setAgents(activeAgents);
      setTotal(agentPage.total);
      setAgentId(current =>
        current !== null &&
        !activeAgents.some(agent => agent.id === current)
          ? null
          : current
      );
      setReady(true);
    } catch {
      setError(d.loadError);
    } finally {
      setLoading(false);
    }
  }, [accountId, page, d.loadError]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const ownDefault = rules.find(rule =>
      rule.agent_id === agentId &&
      rule.supplier_product_id === null &&
      rule.pricing_method === 'percentage_markup'
    );

    setMarkup(
      ownDefault ? String(ownDefault.pricing_value) : ''
    );
    setDrafts({});
    setEditingProduct(null);
  }, [rules, agentId]);

  const ownRule = (productId: string | null) =>
    rules.find(rule =>
      rule.agent_id === agentId &&
      rule.supplier_product_id === productId
    );

  const change = async (
    productId: string | null,
    remove = false,
  ) => {
    if (lock.current || !ready || loading) return;

    lock.current = true;
    setBusy(true);
    setError('');
    setMessage('');

    try {
      if (remove) {
        await removeAgentRetailOverride(
          accountId, agentId, productId
        );
      } else {
        const value = productId === null
          ? parseOwnerMarkup(markup)
          : parseOwnerFixedPrice(drafts[productId] ?? '');

        await setAgentRetailPrice(
          accountId, agentId, productId, value
        );
      }

      await load();
      setEditingProduct(null);
      setMessage(remove ? d.removed : d.saved);
    } catch (e) {
      const code = e instanceof Error ? e.message : '';

      setError(
        code === 'PRICE_BELOW_COST'
          ? d.belowCost
          : [
              'INVALID_MARKUP',
              'INVALID_FIXED_PRICE',
              'INVALID_PRICING_VALUE',
            ].includes(code)
            ? d.invalid
            : d.failed
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const money = (value: number | null) =>
    value === null
      ? d.unavailable
      : `$${value.toFixed(2)}`;

  const disabled = busy || loading || !ready;

  const visibleProducts = products.filter(product =>
    `${product.product_name} ${product.carrier}`
      .toLowerCase()
      .includes(search.trim().toLowerCase())
  );

  const action = (
    label: string,
    onPress: () => void,
    secondary = false,
    blocked = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || blocked}
      onPress={onPress}
      style={[
        secondary ? styles.secondary : styles.primary,
        (disabled || blocked) && styles.disabled,
      ]}
    >
      <Text style={secondary
        ? styles.secondaryText
        : styles.primaryText}
      >
        {label}
      </Text>
    </Pressable>
  );

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>{d.title}</Text>
      <Text style={styles.muted}>{d.help}</Text>
      <Text style={styles.notice}>{d.pending}</Text>

      {loading && <ActivityIndicator color={C.primary} />}

      {!loading && !ready && (
        <Pressable
          onPress={() => void load()}
          style={styles.secondary}
        >
          <Text style={styles.secondaryText}>{d.retry}</Text>
        </Pressable>
      )}

      {ready && (
        <>
          <View style={styles.panel}>
            <Text style={styles.label}>{d.target}</Text>

            <View style={styles.row}>
              {[{ id: null, display_name: d.all }, ...agents]
                .map(agent => (
                  <Pressable
                    key={agent.id ?? 'all'}
                    accessibilityRole="button"
                    accessibilityState={{
                      selected: agentId === agent.id,
                    }}
                    disabled={disabled}
                    onPress={() => {
                      setAgentId(agent.id);
                      setError('');
                      setMessage('');
                    }}
                    style={[
                      styles.chip,
                      agentId === agent.id && styles.selected,
                    ]}
                  >
                    <Text style={[
                      styles.secondaryText,
                      agentId === agent.id && styles.primaryText,
                    ]}>
                      {agent.display_name}
                    </Text>
                  </Pressable>
                ))}
            </View>

            {agents.length === 0 && (
              <Text style={styles.muted}>{d.noAgents}</Text>
            )}

            {total > 25 && (
              <View style={styles.row}>
                {action(
                  d.previous,
                  () => setPage(p => p - 1),
                  true,
                  page === 0
                )}
                <Text style={styles.muted}>
                  {page + 1} / {Math.ceil(total / 25)}
                </Text>
                {action(
                  d.next,
                  () => setPage(p => p + 1),
                  true,
                  (page + 1) * 25 >= total
                )}
              </View>
            )}

            <Text style={styles.label}>{d.defaultMarkup}</Text>
            <View style={styles.row}>
              <TextInput
                accessibilityLabel={d.defaultMarkup}
                value={markup}
                onChangeText={setMarkup}
                editable={!disabled}
                keyboardType="decimal-pad"
                placeholder="0"
                style={[BusinessStyles.input, styles.priceInput]}
              />
              {action(d.save, () => void change(null))}
              {agentId !== null && ownRule(null) &&
                action(
                  d.reset,
                  () => void change(null, true),
                  true
                )}
            </View>
          </View>

          <Text style={styles.heading}>{d.products}</Text>

          <TextInput
            accessibilityLabel={d.search}
            placeholder={d.search}
            value={search}
            onChangeText={setSearch}
            style={BusinessStyles.input}
          />

          {visibleProducts.length === 0 && (
            <Text style={styles.muted}>{d.empty}</Text>
          )}

          {desktop && visibleProducts.length > 0 && (
            <View style={styles.tableHeader}>
              <Text style={[styles.label, styles.productCell]}>
                {labels.product}
              </Text>
              <Text style={[styles.label, styles.moneyCell]}>
                {d.cost}
              </Text>
              <Text style={[styles.label, styles.moneyCell]}>
                {d.price}
              </Text>
              <Text style={[styles.label, styles.actionsCell]}>
                {d.fixed}
              </Text>
            </View>
          )}

          {visibleProducts.map(product => {
            const rule = ownRule(product.product_id);

            const effective = resolveAgentRetailRule(
              rules, agentId, product.product_id
            );

            const agentCost = previewAgentWholesalePrice(
              product.purchase_price_usd,
              resolveAgentWholesaleRule(
                wholesaleRules, agentId, product.product_id
              )
            );

            const price = previewAgentRetailPrice(
              agentCost,
              effective
            );

            const editing =
              editingProduct === product.product_id;

            return (
              <View
                key={product.product_id}
                style={styles.productRow}
              >
                <View style={
                  desktop ? styles.tableRow : styles.mobileRow
                }>
                  <View style={
                    desktop ? styles.productCell : undefined
                  }>
                    <Text style={styles.productName}>
                      {product.carrier} — {product.product_name}
                    </Text>
                  </View>

                  {[
                    [d.cost, money(agentCost)],
                    [d.price, money(price)],
                  ].map(([label, value]) => (
                    <View
                      key={label}
                      style={
                        desktop ? styles.moneyCell : styles.mobileValue
                      }
                    >
                      {!desktop && (
                        <Text style={styles.muted}>{label}</Text>
                      )}
                      <Text style={
                        label === d.price ? styles.price : styles.productName
                      }>
                        {value}
                      </Text>
                    </View>
                  ))}

                  <View style={[
                    styles.row,
                    desktop && styles.actionsCell,
                  ]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.productName}>
                        {effective
                          ? effective.pricing_method === 'percentage_markup'
                            ? `${effective.pricing_value}%`
                            : effective.pricing_method === 'fixed_markup'
                              ? `+ $${effective.pricing_value.toFixed(2)}`
                              : money(effective.pricing_value)
                          : d.unavailable}
                      </Text>
                      {effective && (
                        <Text style={styles.muted}>
                          {rule ? d.configured : d.inherited}
                        </Text>
                      )}
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        `${labels.edit}: ${product.product_name}`
                      }
                      disabled={disabled}
                      onPress={() => {
                        setDrafts({
                          [product.product_id]:
                            rule?.pricing_method === 'fixed_price'
                              ? rule.pricing_value.toFixed(2)
                              : price === null ? '' : price.toFixed(2),
                        });
                        setEditingProduct(
                          editing ? null : product.product_id
                        );
                      }}
                      style={styles.iconButton}
                    >
                      <Text style={styles.iconText}>✎</Text>
                    </Pressable>
                  </View>
                </View>

                {editing && (
                  <View style={styles.editor}>
                    <Text style={styles.label}>{d.fixed}</Text>

                    <TextInput
                      accessibilityLabel={
                        `${d.fixed}: ${product.product_name}`
                      }
                      placeholder="0.00"
                      keyboardType="decimal-pad"
                      editable={!disabled}
                      value={drafts[product.product_id] ?? ''}
                      onChangeText={value =>
                        setDrafts(current => ({
                          ...current,
                          [product.product_id]: value,
                        }))
                      }
                      style={styles.compactInput}
                    />

                    {action(
                      d.save,
                      () => void change(product.product_id),
                      false,
                      agentCost === null
                    )}

                    {rule && action(
                      labels.reset,
                      () => void change(product.product_id, true),
                      true
                    )}

                    {action(
                      labels.cancel,
                      () => setEditingProduct(null),
                      true
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </>
      )}

      {!!error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}

      {!!message && (
        <Text accessibilityRole="alert" style={styles.price}>
          {message}
        </Text>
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
    gap: 18,
  },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    gap: 12,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  productRow: {
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    gap: 10,
  },
  mobileRow: { gap: 8 },
  mobileValue: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  productCell: { flex: 2.5, minWidth: 0 },
  moneyCell: { flex: 1, minWidth: 75 },
  actionsCell: { flex: 1.5, minWidth: 130 },
  productName: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 15,
  },
  editor: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingVertical: 8,
    gap: 8,
  },
  compactInput: {
    width: 100,
    minHeight: 40,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    color: C.ink,
    fontFamily: F.medium,
  },
  iconButton: {
    minWidth: 36,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconText: {
    color: C.muted,
    fontSize: 22,
  },
  heading: {
    color: C.ink,
    fontFamily: F.semiBold,
    fontSize: 20,
  },
  panel: {
    backgroundColor: C.white,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
  },
  label: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 15,
  },
  muted: {
    color: C.muted,
    fontFamily: F.regular,
    fontSize: 14,
  },
  notice: {
    color: C.muted,
    backgroundColor: C.surface,
    padding: 12,
    borderRadius: 8,
    fontFamily: F.medium,
    fontSize: 13,
  },
  price: {
    color: C.primary,
    fontFamily: F.semiBold,
    fontSize: 15,
  },
  priceInput: {
    minWidth: 120,
    flex: 1,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.white,
  },
  selected: {
    backgroundColor: C.primary,
    borderColor: C.primary,
  },
  primary: {
    backgroundColor: C.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  secondary: {
    backgroundColor: C.secondary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  primaryText: {
    color: C.white,
    fontFamily: F.medium,
    fontSize: 14,
  },
  secondaryText: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 14,
  },
  error: {
    color: C.danger,
    fontFamily: F.medium,
    fontSize: 14,
  },
  disabled: { opacity: 0.5 },
});
