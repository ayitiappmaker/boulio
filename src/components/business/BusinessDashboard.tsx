import {
  getCommercialEffectiveExchangeRate,
  type CommercialEffectiveExchangeRate,
} from '@/lib/commercialExchangeRates';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  Platform,
  type ViewStyle,
  Modal,
  TextInput,
} from 'react-native';

import { BusinessLayout } from './BusinessLayout';
import { CommercialSell } from './CommercialSell';
import { CommercialBusinessSettings } from './CommercialBusinessSettings';
import { CommercialStoreProducts } from './CommercialStoreProducts';
import { CommercialStoreOrders } from './CommercialStoreOrders';
import { CommercialTransactionHistory } from './CommercialTransactionHistory';
import { CommercialAgents } from './CommercialAgents';
import { CommercialAddCredit } from './CommercialAddCredit';
import { CommercialRefundRequests } from './CommercialRefundRequests';
import {
  getCommercialWalletBalance,
  formatCommercialCredit,
  type CommercialWalletBalance,
} from '@/lib/commercialFunding';
import {
  getCommercialDashboardReport,
  type CommercialDashboardReport,
} from '@/lib/commercialDashboardReporting';
import { SymbolView } from 'expo-symbols';
import {
  BusinessColors as C,
  BusinessFonts as F,
} from './businessTheme';

import { useLanguage } from '@/lib/i18n';
import { useCommercialCopy } from '@/lib/commercialI18n';
import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  getActiveAgentCount,
  type CommercialAccount,
} from '@/lib/commercial';

const labels = {
  en: {
    lastThirtyDays: "Last 30 days",
    lastMonth: "Last month",
    quickPeriods: "Quick periods",
    daysSelected: "Days selected",
    today: "Today",
    yesterday: "Yesterday",
    thisMonth: "This month",
    customPeriod: "Custom period",
    startDate: "Start date",
    endDate: "End date",
    apply: "Apply",
    cancel: "Cancel",
    invalidPeriod: "Enter a valid date range",
    revenue: "Total revenue",
    grossProfit: "Gross profit",
    profitMargin: "Profit margin",
    salesPerformance: "Sales performance",
    deliveryPerformance: "Delivery performance",
    successful: "Successful",
    pending: "Pending",
    failed: "Failed",
    noFinancialData: "No financial data available",
    product: "Product",
    amount: "Amount",
    profit: "Profit",
    status: "Status",
    reportingPeriod: "Reporting period",
    lastSevenDays: "Last 7 days",
    agentPerformance: "Agent performance",
    overview: 'Overview',
    sell: 'Sell',
    transactions: 'Transactions',
    agents: 'Agents',
    settings: 'Settings', products: 'Products', orders: 'Orders',
    welcome: 'Welcome',
    summary: 'Here is your business activity overview.',
    credit: 'Available credit',
    addCredit: 'Add credit',
    sales: "Today's sales",
    earnings: "Today's earnings",
    activeAgents: 'Active agents',
    quickActions: 'Quick actions',
    sellTopup: 'Sell top-up',
    manageAgents: 'Manage agents',
    recent: 'Recent transactions',
    unavailable: 'Not available yet',
    comingSoon: 'Coming soon',
  },
  ht: {
    lastThirtyDays: "30 dènye jou yo",
    lastMonth: "Mwa pase",
    quickPeriods: "Peryòd rapid",
    daysSelected: "Jou chwazi",
    today: "Jodi a",
    yesterday: "Yè",
    thisMonth: "Mwa sa a",
    customPeriod: "Peryòd pèsonalize",
    startDate: "Dat kòmansman",
    endDate: "Dat fen",
    apply: "Aplike",
    cancel: "Anile",
    invalidPeriod: "Antre yon peryòd ki valab",
    revenue: "Revni total",
    grossProfit: "Benefis brit",
    profitMargin: "Maj benefis",
    salesPerformance: "Pèfòmans lavant",
    deliveryPerformance: "Pèfòmans tranzaksyon yo",
    successful: "Voye avèk siksè",
    pending: "An atant",
    failed: "Echwe",
    noFinancialData: "Done finansye poko disponib",
    product: "Pwodwi",
    amount: "Montan",
    profit: "Benefis",
    status: "Estati",
    reportingPeriod: "Peryòd rapò",
    lastSevenDays: "7 dènye jou yo",
    agentPerformance: "Pèfòmans ajan yo",
    overview: 'Apèsi',
    sell: 'Vann',
    transactions: 'Tranzaksyon',
    agents: 'Ajan',
    settings: 'Paramèt', products: 'Pwodwi', orders: 'Kòmand',
    welcome: 'Byenveni',
    summary: 'Men rezime aktivite biznis ou.',
    credit: 'Kredi disponib',
    addCredit: 'Ajoute kredi',
    sales: 'Vant jodi a',
    earnings: 'Benefis jodi a',
    activeAgents: 'Ajan aktif',
    quickActions: 'Aksyon rapid',
    sellTopup: 'Vann rechaj',
    manageAgents: 'Jere ajan',
    recent: 'Dènye tranzaksyon yo',
    unavailable: 'Poko disponib',
    comingSoon: 'Ap vini',
  },
  fr: {
    lastThirtyDays: "30 derniers jours",
    lastMonth: "Mois dernier",
    quickPeriods: "Périodes rapides",
    daysSelected: "Jours sélectionnés",
    today: "Aujourd’hui",
    yesterday: "Hier",
    thisMonth: "Ce mois-ci",
    customPeriod: "Période personnalisée",
    startDate: "Date de début",
    endDate: "Date de fin",
    apply: "Appliquer",
    cancel: "Annuler",
    invalidPeriod: "Saisissez une période valide",
    revenue: "Chiffre d’affaires",
    grossProfit: "Bénéfice brut",
    profitMargin: "Marge bénéficiaire",
    salesPerformance: "Performance des ventes",
    deliveryPerformance: "Performance des transactions",
    successful: "Réussies",
    pending: "En attente",
    failed: "Échouées",
    noFinancialData: "Données financières indisponibles",
    product: "Produit",
    amount: "Montant",
    profit: "Bénéfice",
    status: "Statut",
    reportingPeriod: "Période du rapport",
    lastSevenDays: "7 derniers jours",
    agentPerformance: "Performance des agents",
    overview: 'Vue générale',
    sell: 'Vendre',
    transactions: 'Transactions',
    agents: 'Agents',
    settings: 'Paramètres', products: 'Produits', orders: 'Commandes',
    welcome: 'Bienvenue',
    summary: 'Voici un aperçu de votre activité.',
    credit: 'Crédit disponible',
    addCredit: 'Ajouter du crédit',
    sales: 'Ventes du jour',
    earnings: 'Bénéfices du jour',
    activeAgents: 'Agents actifs',
    quickActions: 'Actions rapides',
    sellTopup: 'Vendre une recharge',
    manageAgents: 'Gérer les agents',
    recent: 'Transactions récentes',
    unavailable: 'Pas encore disponible',
    comingSoon: 'Bientôt disponible',
  },
  es: {
    lastThirtyDays: "Últimos 30 días",
    lastMonth: "Mes pasado",
    quickPeriods: "Períodos rápidos",
    daysSelected: "Días seleccionados",
    today: "Hoy",
    yesterday: "Ayer",
    thisMonth: "Este mes",
    customPeriod: "Período personalizado",
    startDate: "Fecha de inicio",
    endDate: "Fecha de fin",
    apply: "Aplicar",
    cancel: "Cancelar",
    invalidPeriod: "Introduce un período válido",
    revenue: "Ingresos totales",
    grossProfit: "Beneficio bruto",
    profitMargin: "Margen de beneficio",
    salesPerformance: "Rendimiento de ventas",
    deliveryPerformance: "Rendimiento de transacciones",
    successful: "Exitosas",
    pending: "Pendientes",
    failed: "Fallidas",
    noFinancialData: "Datos financieros no disponibles",
    product: "Producto",
    amount: "Importe",
    profit: "Beneficio",
    status: "Estado",
    reportingPeriod: "Período del informe",
    lastSevenDays: "Últimos 7 días",
    agentPerformance: "Rendimiento de agentes",
    overview: 'Resumen',
    sell: 'Vender',
    transactions: 'Transacciones',
    agents: 'Agentes',
    settings: 'Configuración', products: 'Productos', orders: 'Pedidos',
    welcome: 'Bienvenido',
    summary: 'Este es el resumen de tu negocio.',
    credit: 'Crédito disponible',
    addCredit: 'Agregar crédito',
    sales: 'Ventas de hoy',
    earnings: 'Ganancias de hoy',
    activeAgents: 'Agentes activos',
    quickActions: 'Acciones rápidas',
    sellTopup: 'Vender recarga',
    manageAgents: 'Gestionar agentes',
    recent: 'Transacciones recientes',
    unavailable: 'Aún no disponible',
    comingSoon: 'Próximamente',
  },
  pt: {
    lastThirtyDays: "Últimos 30 dias",
    lastMonth: "Mês passado",
    quickPeriods: "Períodos rápidos",
    daysSelected: "Dias selecionados",
    today: "Hoje",
    yesterday: "Ontem",
    thisMonth: "Este mês",
    customPeriod: "Período personalizado",
    startDate: "Data inicial",
    endDate: "Data final",
    apply: "Aplicar",
    cancel: "Cancelar",
    invalidPeriod: "Informe um período válido",
    revenue: "Receita total",
    grossProfit: "Lucro bruto",
    profitMargin: "Margem de lucro",
    salesPerformance: "Desempenho das vendas",
    deliveryPerformance: "Desempenho das transações",
    successful: "Concluídas",
    pending: "Pendentes",
    failed: "Falhas",
    noFinancialData: "Dados financeiros indisponíveis",
    product: "Produto",
    amount: "Valor",
    profit: "Lucro",
    status: "Status",
    reportingPeriod: "Período do relatório",
    lastSevenDays: "Últimos 7 dias",
    agentPerformance: "Desempenho dos agentes",
    overview: 'Visão geral',
    sell: 'Vender',
    transactions: 'Transações',
    agents: 'Agentes',
    settings: 'Configurações', products: 'Produtos', orders: 'Pedidos',
    welcome: 'Bem-vindo',
    summary: 'Veja o resumo das atividades do seu negócio.',
    credit: 'Crédito disponível',
    addCredit: 'Adicionar crédito',
    sales: 'Vendas de hoje',
    earnings: 'Ganhos de hoje',
    activeAgents: 'Agentes ativos',
    quickActions: 'Ações rápidas',
    sellTopup: 'Vender recarga',
    manageAgents: 'Gerenciar agentes',
    recent: 'Transações recentes',
    unavailable: 'Ainda não disponível',
    comingSoon: 'Em breve',
  },
};

type ReportingPeriod =
  | 'today'
  | 'yesterday'
  | 'last7'
  | 'last30'
  | 'month'
  | 'lastMonth'
  | 'custom';

type DateRange = {
  start: string;
  end: string;
};

function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function presetRange(
  period: Exclude<ReportingPeriod, 'custom'>
): DateRange {
  const today = new Date();
  const start = new Date(today);
  const end = new Date(today);

  switch (period) {
    case 'yesterday':
      start.setDate(start.getDate() - 1);
      end.setDate(end.getDate() - 1);
      break;

    case 'last7':
      start.setDate(start.getDate() - 6);
      break;

    case 'last30':
      start.setDate(start.getDate() - 29);
      break;

    case 'month':
      start.setDate(1);
      break;

    case 'lastMonth':
      start.setDate(1);
      start.setMonth(start.getMonth() - 1);
      end.setDate(0);
      break;
  }

  return {
    start: localDate(start),
    end: localDate(end),
  };
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const date = new Date(value + 'T00:00:00Z');

  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

type Props = {
  account: CommercialAccount;
  onSignOut: () => void;
  onSwitchBusiness?: () => void;
  onBusinessNameChange: (businessName: string) => void;
};

export function BusinessDashboard({
  account,
  onSignOut,
  onSwitchBusiness,
  onBusinessNameChange,
}: Props) {
  const [activeSection, setActiveSection] =
    useState<'overview' | 'sell' | 'transactions' | 'agents' | 'settings' | 'products' | 'orders'>('overview');

  const [wallet, setWallet] =
    useState<CommercialWalletBalance | null>(null);

  const [creditOpen, setCreditOpen] = useState(false);

  const [exchangeRate, setExchangeRate] =
    useState<CommercialEffectiveExchangeRate | null>(null);

  useEffect(() => {
    setExchangeRate(null);

    if (
      account.membership_role !== 'agent' ||
      !account.agent_id ||
      !account.agent_operating_currency ||
      account.agent_operating_currency === 'USD' ||
      activeSection !== 'overview'
    ) return;

    const agentId = account.agent_id;
    const currency = account.agent_operating_currency;

    let stopped = false;
    let pending = false;

    const refreshRate = async () => {
      if (stopped || pending) return;

      if (
        Platform.OS === 'web' &&
        typeof document !== 'undefined' &&
        document.visibilityState !== 'visible'
      ) return;

      pending = true;

      try {
        const result = await getCommercialEffectiveExchangeRate(
          account.id, agentId,
        );

        if (!stopped) {
          setExchangeRate(
            result.currency === currency ? result : null
          );
        }
      } catch {
        if (!stopped) setExchangeRate(null);
      } finally {
        pending = false;
      }
    };

    void refreshRate();

    const interval = setInterval(() => {
      void refreshRate();
    }, 30000);

    const onVisibilityChange = () => {
      void refreshRate();
    };

    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener(
        'visibilitychange', onVisibilityChange,
      );
    }

    return () => {
      stopped = true;
      clearInterval(interval);

      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        document.removeEventListener(
          'visibilitychange', onVisibilityChange,
        );
      }
    };
  }, [
    account.id,
    account.agent_id,
    account.agent_operating_currency,
    account.membership_role,
    activeSection,
  ]);


  const walletRequestVersion = useRef(0);
  const walletPolling = useRef(false);

  const refreshWallet = useCallback(async () => {
    const version = ++walletRequestVersion.current;

    try {
      const balance = await getCommercialWalletBalance(account.id);

      if (version === walletRequestVersion.current) {
        setWallet(balance);
      }
    } catch {
      if (version === walletRequestVersion.current) {
        setWallet(null);
      }
    }
  }, [account.id]);

  useEffect(() => {
    setWallet(null);
    setCreditOpen(false);
    void refreshWallet();

    return () => {
      walletRequestVersion.current += 1;
    };
  }, [refreshWallet]);

  useEffect(() => {
    if (
      Platform.OS !== 'web' ||
      account.membership_role !== 'agent' ||
      typeof document === 'undefined' ||
      !['overview', 'sell'].includes(activeSection)
    ) return;

    let stopped = false;

    const refreshVisibleWallet = async () => {
      if (
        stopped ||
        document.visibilityState !== 'visible' ||
        walletPolling.current
      ) return;

      walletPolling.current = true;

      try {
        await refreshWallet();
      } finally {
        walletPolling.current = false;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshVisibleWallet();
      }
    };

    const interval = setInterval(() => {
      void refreshVisibleWallet();
    }, 10000);

    document.addEventListener(
      'visibilitychange',
      onVisibilityChange
    );

    return () => {
      stopped = true;
      clearInterval(interval);
      document.removeEventListener(
        'visibilitychange',
        onVisibilityChange
      );
    };
  }, [
    account.membership_role,
    activeSection,
    refreshWallet,
  ]);

  const language = useLanguage();
  const copy = useCommercialCopy();
  const d = labels[language as keyof typeof labels] ?? labels.ht;
  const { width } = useWindowDimensions();

  const localCurrency =
    account.membership_role === 'agent' &&
    exchangeRate?.agent_id === account.agent_id &&
    exchangeRate?.currency === account.agent_operating_currency &&
    exchangeRate?.currency !== 'USD' &&
    exchangeRate?.rate != null &&
    wallet?.account_id === account.id &&
    wallet?.membership_role === 'agent'
      ? exchangeRate
      : null;

  const localBalance = localCurrency && wallet
    ? new Intl.NumberFormat(
        ({
          HTG: 'fr-HT',
          DOP: 'es-DO',
          BRL: 'pt-BR',
          CLP: 'es-CL',
          CAD: 'en-CA',
        } as Record<string, string>)[localCurrency.currency] ?? 'en-US',
        {
          style: 'currency',
          currency: localCurrency.currency,
          currencyDisplay: 'code',
        },
      ).format(
        wallet.available_cents / 100 * localCurrency.rate!
      )
    : null;


  const [range, setRange] =
    useState<DateRange>(() => presetRange('last7'));

  const [periodOpen, setPeriodOpen] = useState(false);

  const [draftPeriod, setDraftPeriod] =
    useState<ReportingPeriod>('last7');

  const [appliedPeriod, setAppliedPeriod] =
    useState<ReportingPeriod>('last7');

  const [startDate, setStartDate] = useState(range.start);
  const [endDate, setEndDate] = useState(range.end);
  const [dateError, setDateError] = useState(false);

  const todayDate = localDate(new Date());

  const periodOptions: {
    key: Exclude<ReportingPeriod, 'custom'>;
    label: string;
  }[] = [
    { key: 'today', label: d.today },
    { key: 'yesterday', label: d.yesterday },
    { key: 'last7', label: d.lastSevenDays },
    { key: 'last30', label: d.lastThirtyDays },
    { key: 'month', label: d.thisMonth },
    { key: 'lastMonth', label: d.lastMonth },
  ];

  const periodLabel = `${range.start} – ${range.end}`;

  const validRange =
    validDate(startDate) &&
    validDate(endDate) &&
    startDate <= endDate &&
    endDate <= todayDate;

  const selectedDays = validRange
    ? Math.round(
        (
          Date.parse(endDate + 'T00:00:00Z') -
          Date.parse(startDate + 'T00:00:00Z')
        ) / 86400000
      ) + 1
    : 0;

  const selectPreset = (
    key: Exclude<ReportingPeriod, 'custom'>
  ) => {
    const next = presetRange(key);

    setDraftPeriod(key);
    setStartDate(next.start);
    setEndDate(next.end);
    setDateError(false);
  };

  const changeDate = (
    field: 'start' | 'end',
    value: string
  ) => {
    setDraftPeriod('custom');
    setDateError(false);

    if (field === 'start') {
      setStartDate(value);
    } else {
      setEndDate(value);
    }
  };

  const compact = width < 800;
  const wideCharts = width >= 1200;
  const owner = account.membership_role === 'owner';
  const agent = account.membership_role === 'agent';
  const canViewReport = owner || agent;

  const operatorOwner =
    owner && account.account_type === 'operator';

  const [agentCount, setAgentCount] = useState<{
    accountId: string;
    value: number;
  } | null>(null);

  useEffect(() => {
    let active = true;

    setAgentCount(null);

    if (operatorOwner) {
      void getActiveAgentCount(account.id)
        .then(value => {
          if (active) {
            setAgentCount({
              accountId: account.id,
              value,
            });
          }
        })
        .catch(() => {
          if (active) setAgentCount(null);
        });
    }

    return () => {
      active = false;
    };
  }, [account.id, operatorOwner]);

  const visibleAgentCount =
    operatorOwner && agentCount?.accountId === account.id
      ? agentCount.value
      : null;

  const reportScope = JSON.stringify([
    account.id,
    account.membership_role,
    account.agent_id ?? null,
  ]);
  const [report, setReport] = useState<{
    scope: string;
    data: CommercialDashboardReport;
  } | null>(null);

  useEffect(() => {
    let active = true;
    setReport(null);

    if (canViewReport && activeSection === 'overview') {
      void getCommercialDashboardReport(
        account.id,
        range.start,
        range.end,
        agent ? 'agent' : 'owner',
      )
        .then(value => {
          if (active) setReport({ scope: reportScope, data: value });
        })
        .catch(() => {
          if (active) setReport(null);
        });
    }

    return () => {
      active = false;
    };
  }, [account.id, reportScope, canViewReport, agent, activeSection, range.start, range.end]);

  const currentReport =
    canViewReport &&
    report?.scope === reportScope &&
    report.data.account_id === account.id
      ? report.data
      : null;

  const salesSeries = currentReport?.sales_series ?? [];
  const recentTransactions =
    currentReport?.recent_transactions ?? [];

  const transactionStatusLabels: Record<string, string> = {
    completed: d.successful,
    reserved: d.pending,
    processing: d.pending,
    unresolved: d.pending,
    failed: d.failed,
  };

  const chartMax = Math.max(
    1,
    ...salesSeries.map(row => row.revenue_cents),
  );

  const navigation = [
    { label: d.sell, ios: 'iphone' as const, web: 'smartphone' as const },
    { label: d.transactions, ios: 'receipt' as const, web: 'receipt_long' as const },
    ...(operatorOwner ? [
      ...(Platform.OS === 'web' ? [
        { label: d.products, ios: 'square.grid.2x2' as const, web: 'inventory_2' as const },
        { label: d.orders, ios: 'shippingbox' as const, web: 'orders' as const },
      ] : []),
      { label: d.agents, ios: 'person.2' as const, web: 'groups' as const },
    ] : []),
    ...(owner ? [
      { label: d.settings, ios: 'gearshape' as const, web: 'settings' as const },
    ] : []),
  ];

  const metrics = [
    { label: d.revenue, ios: 'banknote' as const, web: 'payments' as const, value: currentReport
      ? formatCommercialCredit(currentReport.revenue_cents)
      : '—' },
    { label: d.grossProfit, ios: 'chart.line.uptrend.xyaxis' as const, web: 'trending_up' as const, value: currentReport
      ? formatCommercialCredit(currentReport.gross_profit_cents)
      : '—' },
    { label: d.profitMargin, ios: 'percent' as const, web: 'percent' as const, value:
      currentReport?.profit_margin_percent != null
        ? `${currentReport.profit_margin_percent.toFixed(2)}%`
        : '—%' },
    { label: d.transactions, ios: 'receipt' as const, web: 'receipt_long' as const, value: currentReport
      ? String(currentReport.total_transactions)
      : '—' },
    ...(operatorOwner ? [
      {
        label: d.activeAgents,
        ios: 'person.2' as const,
        web: 'groups' as const,
        value: visibleAgentCount === null
          ? '—'
          : String(visibleAgentCount),
      },
    ] : []),
  ];

  return (
    <BusinessLayout>
      <View style={[
        s.workspace,
        compact && s.workspaceCompact,
      ]}>

        <View style={[
          s.sidebar,
          compact && s.sidebarCompact,
          !compact && s.sidebarDesktop,
        ]}>
          <View style={s.identity}>
            <Text style={s.businessName}>
              {account.agent_display_name || account.business_name}
            </Text>

            <Text style={s.muted}>
              {account.membership_role === 'agent'
                ? copy.agentRole
                : account.account_type === 'retailer'
                  ? copy.reseller
                  : copy.operator}
            </Text>
            {account.membership_role === 'agent' && (
              <Text style={s.muted}>
                {account.business_name}
              </Text>
            )}
          </View>

          <View style={[
            s.navigation,
            compact && s.navigationCompact,
          ]}>
            <Pressable
              onPress={() => setActiveSection('overview')}
              accessibilityRole="button"
              accessibilityState={{
                selected: activeSection === 'overview',
              }}
              style={
                activeSection === 'overview'
                  ? s.activeNav
                  : s.navItem
              }
            >
              <SymbolView
                name={{
                  ios: 'square.grid.2x2',
                  android: 'dashboard',
                  web: 'dashboard',
                }}
                size={20}
                tintColor={
                  activeSection === 'overview'
                    ? C.primary
                    : C.muted
                }
              />
              <Text style={
                activeSection === 'overview'
                  ? s.activeNavText
                  : s.navText
              }>
                {d.overview}
              </Text>
            </Pressable>

            {navigation.map(item => (
              <Pressable
                key={item.label}
                disabled={item.label !== d.sell && item.label !== d.transactions && item.label !== d.agents && item.label !== d.settings && item.label !== d.products && item.label !== d.orders}
                onPress={() => {
                  if (item.label === d.sell) {
                    setActiveSection('sell');
                  } else if (item.label === d.transactions) {
                    setActiveSection('transactions');
                  } else if (item.label === d.products && operatorOwner && Platform.OS === 'web') {
                    setActiveSection('products');
                  } else if (item.label === d.orders && operatorOwner && Platform.OS === 'web') {
                    setActiveSection('orders');
                  } else if (item.label === d.agents && operatorOwner) {
                    setActiveSection('agents');
                  } else if (item.label === d.settings && owner) {
                    setActiveSection('settings');
                  }
                }}
                accessibilityRole="button"
                accessibilityState={{
                  disabled: item.label !== d.sell && item.label !== d.transactions && item.label !== d.agents && item.label !== d.settings && item.label !== d.products && item.label !== d.orders,
                  selected:
                    (item.label === d.sell && activeSection === 'sell') ||
                    (item.label === d.transactions && activeSection === 'transactions') ||
                    (item.label === d.agents && activeSection === 'agents') ||
                    (item.label === d.settings && activeSection === 'settings') ||
                    (item.label === d.products && activeSection === 'products') ||
                    (item.label === d.orders && activeSection === 'orders'),
                }}
                style={
                  (item.label === d.sell && activeSection === 'sell') ||
                  (item.label === d.transactions && activeSection === 'transactions') ||
                  (item.label === d.agents && activeSection === 'agents') ||
                  (item.label === d.settings && activeSection === 'settings') ||
                    (item.label === d.products && activeSection === 'products') ||
                    (item.label === d.orders && activeSection === 'orders')
                    ? s.activeNav
                    : s.navItem
                }
              >
                <SymbolView
                  name={{
                    ios: item.ios,
                    android: item.web,
                    web: item.web,
                  }}
                  size={20}
                  tintColor={
                    (item.label === d.sell && activeSection === 'sell') ||
                    (item.label === d.transactions && activeSection === 'transactions') ||
                    (item.label === d.agents && activeSection === 'agents') ||
                    (item.label === d.settings && activeSection === 'settings') ||
                    (item.label === d.products && activeSection === 'products') ||
                    (item.label === d.orders && activeSection === 'orders')
                      ? C.primary
                      : C.muted
                  }
                />
                <Text style={
                  (item.label === d.sell && activeSection === 'sell') ||
                  (item.label === d.transactions && activeSection === 'transactions') ||
                  (item.label === d.agents && activeSection === 'agents') ||
                  (item.label === d.settings && activeSection === 'settings') ||
                    (item.label === d.products && activeSection === 'products') ||
                    (item.label === d.orders && activeSection === 'orders')
                    ? s.activeNavText
                    : s.navText
                }>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={s.accountActions}>
            {onSwitchBusiness && (
              <Pressable
                onPress={onSwitchBusiness}
                accessibilityRole="button"
                style={s.navItem}
              >
                <Text style={s.link}>
                  {copy.switchBusiness}
                </Text>
              </Pressable>
            )}

            <Pressable
              onPress={onSignOut}
              accessibilityRole="button"
              style={s.navItem}
            >
              <SymbolView
                name={{
                  ios: 'rectangle.portrait.and.arrow.right',
                  android: 'logout',
                  web: 'logout',
                }}
                size={20}
                tintColor={C.primary}
              />
              <Text style={s.link}>
                {copy.signOut}
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={[
          s.content,
          compact && s.contentCompact,
        ]}>

          {activeSection === 'sell' ? (
            <CommercialSell
              account={account}
              onRefreshWallet={refreshWallet}
              wallet={
                wallet?.account_id === account.id
                  ? wallet
                  : null
              }
            />
          ) : activeSection === 'transactions' ? (
            <CommercialTransactionHistory key={account.id} accountId={account.id} />
          ) : activeSection === 'agents' && operatorOwner ? (
            <CommercialAgents key={account.id} accountId={account.id} />
          ) : activeSection === 'products' && operatorOwner && Platform.OS === 'web' ? (
            <CommercialStoreProducts key={account.id} accountId={account.id} />
          ) : activeSection === 'orders' && operatorOwner && Platform.OS === 'web' ? (
            <CommercialStoreOrders key={account.id} accountId={account.id} />
          ) : activeSection === 'settings' && owner ? (
            <CommercialBusinessSettings key={account.id} accountId={account.id} onSaved={onBusinessNameChange} />
          ) : (
            <>
          <View style={s.heading}>
            <Text style={s.title}>
              {d.welcome}, {account.agent_display_name || account.business_name}
            </Text>

            <Text style={s.muted}>
              {d.summary}
            </Text>
          </View>

          {creditOpen &&
            Platform.OS === 'web' &&
            wallet?.account_id === account.id &&
            wallet.can_fund && (
              <CommercialAddCredit
                key={account.id}
                accountId={account.id}
                language={language}
                availableCents={wallet.available_cents}
                onClose={() => {
                  setCreditOpen(false);
                  void refreshWallet();
                }}
                onRefresh={refreshWallet}
              />
          )}

          <View style={s.balanceCard}>
            <View style={s.horizontal}>
              <Text style={s.balanceLabel}>{d.credit}</Text>
              <SymbolView
                name={{
                  ios: 'wallet.bifold',
                  android: 'account_balance_wallet',
                  web: 'account_balance_wallet',
                }}
                size={30}
                tintColor={C.white}
              />
            </View>

            <View style={s.balanceBottom}>
              <View>
                <Text style={s.balanceValue}>
                  {localBalance
                    ? `≈ ${localBalance}`
                    : wallet?.account_id === account.id
                      ? `${formatCommercialCredit(wallet.available_cents)} ${account.currency}`
                      : `— ${account.currency}`}
                </Text>

                {localBalance && localCurrency && wallet && (
                  <>
                    <Text style={s.balanceLabel}>
                      {formatCommercialCredit(wallet.available_cents)} USD
                    </Text>
                    <Text style={s.balanceLabel}>
                      1 USD = {localCurrency.rate} {localCurrency.currency}
                    </Text>
                  </>
                )}
                {account.membership_role === 'agent' &&
                  account.agent_country &&
                  account.agent_operating_currency && (
                    <Text style={s.balanceLabel}>
                      {account.agent_country} · {account.agent_operating_currency}
                    </Text>
                  )}
                {wallet?.account_id !== account.id && (
                  <Text style={s.balanceLabel}>{d.unavailable}</Text>
                )}
              </View>

              {owner && (
                <Pressable
                  disabled={
                    Platform.OS !== 'web' ||
                    wallet?.account_id !== account.id ||
                    !wallet?.can_fund
                  }
                  onPress={() => setCreditOpen(true)}
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled:
                      Platform.OS !== 'web' ||
                      wallet?.account_id !== account.id ||
                      !wallet?.can_fund,
                  }}
                  style={s.balanceButton}
                >
                  <Text style={s.balanceButtonText}>
                    + {d.addCredit}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>

          {owner && <CommercialRefundRequests accountId={account.id} />}

          <View style={s.horizontal}>
            <Text style={s.muted}>{d.reportingPeriod}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={d.reportingPeriod}
              onPress={() => {
                setStartDate(range.start);
                setEndDate(range.end);
                setDraftPeriod(appliedPeriod);
                setDateError(false);
                setPeriodOpen(true);
              }}
              style={s.period}
            >
              <Text style={s.navText}>{periodLabel}</Text>
              <SymbolView
                name={{
                  ios: 'calendar',
                  android: 'calendar_today',
                  web: 'calendar_today',
                }}
                size={18}
                tintColor={C.muted}
              />
            </Pressable>
          </View>

          <Modal
            transparent
            visible={periodOpen}
            animationType="fade"
            onRequestClose={() => setPeriodOpen(false)}
          >
            <View style={s.modalBackdrop}>
              <View style={s.periodModal}>
                <View style={s.legendItem}>
                  <SymbolView
                    name={{
                      ios: 'calendar',
                      android: 'calendar_today',
                      web: 'calendar_today',
                    }}
                    size={24}
                    tintColor={C.primary}
                  />
                  <Text style={s.sectionTitle}>
                    {d.reportingPeriod}
                  </Text>
                </View>

                <View style={s.dateFields}>
                  {([
                    {
                      key: 'start',
                      label: d.startDate,
                      value: startDate,
                      max: endDate || todayDate,
                      min: undefined,
                    },
                    {
                      key: 'end',
                      label: d.endDate,
                      value: endDate,
                      max: todayDate,
                      min: startDate || undefined,
                    },
                  ] as const).map(field => (
                    <View key={field.key} style={s.dateField}>
                      <Text style={s.muted}>{field.label}</Text>

                      {Platform.OS === 'web'
                        ? createElement('input', {
                            type: 'date',
                            value: field.value,
                            min: field.min,
                            max: field.max,
                            'aria-label': field.label,
                            onChange: (
                              event: {
                                target: { value: string };
                              }
                            ) => changeDate(
                              field.key,
                              event.target.value
                            ),
                            style: {
                              width: '100%',
                              minWidth: 0,
                              height: 48,
                              boxSizing: 'border-box',
                              border: `1px solid ${C.border}`,
                              borderRadius: 10,
                              padding: '0 12px',
                              backgroundColor: C.white,
                              color: C.ink,
                              fontFamily: 'Outfit, sans-serif',
                              fontSize: 16,
                            },
                          })
                        : (
                          <TextInput
                            accessibilityLabel={field.label}
                            placeholder="YYYY-MM-DD"
                            value={field.value}
                            maxLength={10}
                            onChangeText={value =>
                              changeDate(field.key, value)
                            }
                            style={s.dateInput}
                          />
                        )}
                    </View>
                  ))}
                </View>

                <View style={s.periodDivider} />

                <Text style={s.muted}>{d.quickPeriods}</Text>

                <View style={s.presetGrid}>
                  {periodOptions.map(item => (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      accessibilityState={{
                        selected: draftPeriod === item.key,
                      }}
                      style={[
                        s.presetButton,
                        draftPeriod === item.key &&
                          s.selectedPreset,
                      ]}
                      onPress={() => selectPreset(item.key)}
                    >
                      <Text style={[
                        s.navText,
                        draftPeriod === item.key && {
                          color: C.primary,
                        },
                      ]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {dateError && (
                  <Text
                    accessibilityRole="alert"
                    style={{ color: C.danger }}
                  >
                    {d.invalidPeriod}
                  </Text>
                )}

                <View style={s.periodDivider} />

                <Text style={s.smallMuted}>
                  {selectedDays} {d.daysSelected}
                </Text>

                <View style={s.periodActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setPeriodOpen(false)}
                    style={s.cancelPeriod}
                  >
                    <Text style={s.link}>{d.cancel}</Text>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    style={s.applyPeriodWide}
                    onPress={() => {
                      if (!validRange) {
                        setDateError(true);
                        return;
                      }

                      setRange({
                        start: startDate,
                        end: endDate,
                      });

                      setAppliedPeriod(draftPeriod);
                      setPeriodOpen(false);
                    }}
                  >
                    <Text style={s.applyPeriodText}>
                      {d.apply}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </View>
          </Modal>

          <View style={s.metrics}>
            {metrics.map(item => (
              <View key={item.label} style={s.metricCard}>
                <View style={s.horizontal}>
                  <Text style={s.muted}>{item.label}</Text>
                  <SymbolView
                    name={{
                      ios: item.ios,
                      android: item.web,
                      web: item.web,
                    }}
                    size={24}
                    tintColor={C.primary}
                  />
                </View>
                <Text style={s.metricValue}>{item.value}</Text>
                <Text style={s.smallMuted}>
                  {item.value === '—' || item.value === '—%'
                    ? d.unavailable
                    : copy.activeAccount}
                </Text>
              </View>
            ))}
          </View>

          <View style={[s.chartRow, wideCharts && s.chartRowWide]}>
          <View style={[s.section, wideCharts && s.salesPanel]}>
            <Text style={s.sectionTitle}>
              {d.salesPerformance}
            </Text>

            <View style={s.legend}>
              <View style={s.legendItem}>
                <View style={[s.dot, { backgroundColor: C.primary }]} />
                <Text style={s.smallMuted}>{d.revenue}</Text>
              </View>
              <View style={s.legendItem}>
                <View style={[s.dot, { backgroundColor: '#D8B574' }]} />
                <Text style={s.smallMuted}>{d.grossProfit}</Text>
              </View>
            </View>

            <View style={s.chart}>
              {[0, 1, 2, 3, 4].map(line => (
                <View key={line} style={s.gridLine} />
              ))}
              {salesSeries.length > 0 ? (
                <View style={s.chartBars}>
                  {salesSeries.map(row => (
                    <View
                      key={row.bucket_start}
                      style={s.chartGroup}
                      accessibilityLabel={
                        `${new Date(row.bucket_start).toLocaleDateString(language)}: ` +
                        `${d.revenue} ${formatCommercialCredit(row.revenue_cents)}, ` +
                        `${d.grossProfit} ${formatCommercialCredit(row.gross_profit_cents)}`
                      }
                    >
                      <View style={[
                        s.chartBar,
                        {
                          backgroundColor: C.primary,
                          height: 140 * row.revenue_cents / chartMax,
                        },
                      ]} />
                      <View style={[
                        s.chartBar,
                        {
                          backgroundColor: '#D8B574',
                          height: 140 * row.gross_profit_cents / chartMax,
                        },
                      ]} />
                    </View>
                  ))}
                </View>
              ) : (
                <View style={s.chartEmpty}>
                  <Text style={s.muted}>{d.noFinancialData}</Text>
                </View>
              )}
            </View>
          </View>

          <View style={[s.section, wideCharts && s.deliveryPanel]}>
            <Text style={s.sectionTitle}>
              {d.deliveryPerformance}
            </Text>

            <View style={[s.deliveryContent, wideCharts && s.deliveryCompact]}>
              <View style={s.donut}>
                <Text style={s.metricValue}>
                  {currentReport?.delivery_success_percent != null
                    ? `${currentReport.delivery_success_percent.toFixed(2)}%`
                    : '—%'}
                </Text>
                <Text style={s.smallMuted}>{d.successful}</Text>
              </View>

              <View style={s.deliveryLegend}>
                {[
                  { label: d.successful, color: C.primary,
                    value: currentReport?.completed_transactions },
                  { label: d.pending, color: '#D8B574',
                    value: currentReport?.pending_transactions },
                  { label: d.failed, color: C.danger,
                    value: currentReport?.failed_transactions },
                ].map(item => (
                  <View key={item.label} style={s.horizontal}>
                    <View style={s.legendItem}>
                      <View style={[
                        s.dot,
                        { backgroundColor: item.color },
                      ]} />
                      <Text style={s.muted}>{item.label}</Text>
                    </View>
                    <Text style={s.navText}>{item.value ?? "—"}</Text>
                  </View>
                ))}
              </View>
            </View>
          </View>

          </View>

          <View style={s.section}>
            <Text style={s.sectionTitle}>{d.recent}</Text>

            <View style={s.tableHeader}>
              {[d.product, d.amount, d.profit, d.status].map(label => (
                <Text key={label} style={s.tableCell}>{label}</Text>
              ))}
            </View>

            {recentTransactions.length > 0 ? (
              recentTransactions.map(row => (
                <View key={row.transaction_id} style={s.transactionRow}>
                  <Text style={s.tableCell}>{row.product_name}</Text>
                  <Text style={s.tableCell}>
                    {formatCommercialCredit(row.selling_cents)}
                  </Text>
                  <Text style={s.tableCell}>
                    {row.gross_profit_cents === null
                      ? '—'
                      : formatCommercialCredit(row.gross_profit_cents)}
                  </Text>
                  <Text style={s.tableCell}>
                    {transactionStatusLabels[row.status] ?? row.status}
                  </Text>
                </View>
              ))
            ) : (
              <View style={s.empty}>
                <Text style={s.muted}>{d.unavailable}</Text>
              </View>
            )}
          </View>

          {operatorOwner && (
            <View style={s.section}>
              <Text style={s.sectionTitle}>{d.agentPerformance}</Text>
              <View style={s.empty}>
                <Text style={s.muted}>{d.unavailable}</Text>
              </View>
            </View>
          )}

        </>
          )}
        </View>
      </View>
    </BusinessLayout>
  );
}

const s = StyleSheet.create({
  dateFields: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  dateField: {
    flexGrow: 1,
    flexBasis: 180,
    minWidth: 0,
    gap: 8,
  },
  periodDivider: {
    borderBottomWidth: 1,
    borderColor: C.border,
    marginVertical: 4,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetButton: {
    backgroundColor: C.secondary,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  selectedPreset: {
    backgroundColor: '#e6f1eb',
    borderColor: C.primary,
    borderWidth: 1,
  },
  periodActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 12,
  },
  cancelPeriod: {
    padding: 14,
  },
  applyPeriodWide: {
    minWidth: 120,
    minHeight: 48,
    borderRadius: 100,
    backgroundColor: C.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(20,44,36,0.35)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  periodModal: {
    width: '100%',
    maxWidth: 540,
    backgroundColor: C.white,
    borderRadius: 20,
    padding: 22,
    gap: 12,
  },
  periodOption: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    borderRadius: 10,
    gap: 10,
  },
  selectedPeriod: {
    backgroundColor: C.surface,
  },
  dateInput: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    color: C.ink,
    fontFamily: F.regular,
    fontSize: 16,
  },
  applyPeriod: {
    minHeight: 48,
    backgroundColor: C.primary,
    borderRadius: 100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyPeriodText: {
    color: C.white,
    fontFamily: F.medium,
    fontSize: 16,
  },
  sidebarDesktop: {
    alignSelf: 'flex-start',
    ...(Platform.OS === 'web'
      ? { position: 'sticky', top: 0 } as unknown as ViewStyle
      : {}),
  },
  chartRow: {
    gap: 16,
  },
  chartRowWide: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  salesPanel: {
    flex: 1.85,
    minWidth: 0,
  },
  deliveryPanel: {
    flex: 1,
    minWidth: 0,
  },
  deliveryCompact: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 16,
  },
  horizontal: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  balanceBottom: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  period: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    backgroundColor: C.white,
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 20,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  chart: {
    height: 180,
    justifyContent: 'space-between',
    position: 'relative',
  },
  gridLine: {
    borderBottomWidth: 1,
    borderColor: C.border,
    borderStyle: 'dashed',
  },
  chartBars: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 150,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
  },
  chartGroup: {
    flex: 1,
    maxWidth: 56,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 2,
  },
  chartBar: {
    flex: 1,
    maxWidth: 22,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  transactionRow: {
    flexDirection: 'row',
    padding: 12,
    gap: 8,
    borderBottomWidth: 1,
    borderColor: C.border,
  },
  chartEmpty: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deliveryContent: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 30,
  },
  donut: {
    width: 150,
    height: 150,
    borderRadius: 75,
    borderWidth: 14,
    borderColor: C.border,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 4,
  },
  deliveryLegend: {
    flexGrow: 1,
    minWidth: 0,
    gap: 20,
  },
  tableHeader: {
    flexDirection: 'row',
    backgroundColor: C.surface,
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  tableCell: {
    flex: 1,
    fontFamily: F.medium,
    fontSize: 13,
    color: C.muted,
  },

  workspace: {
    width: '100%',
    maxWidth: 1440,
    alignSelf: 'center',
    flexGrow: 1,
    flexDirection: 'row',
    borderTopWidth: 1,
    borderColor: C.border,
    backgroundColor: C.white,
  },
  workspaceCompact: {
    flexDirection: 'column',
  },
  sidebar: {
    width: 236,
    padding: 22,
    gap: 26,
    borderRightWidth: 1,
    borderColor: C.border,
  },
  sidebarCompact: {
    width: '100%',
    padding: 16,
    gap: 14,
    borderRightWidth: 0,
    borderBottomWidth: 1,
  },
  identity: {
    gap: 5,
    paddingHorizontal: 10,
  },
  businessName: {
    fontFamily: F.semiBold,
    fontSize: 18,
    color: C.ink,
  },
  navigation: {
    gap: 6,
  },
  navigationCompact: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  activeNav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: C.surface,
    borderRadius: 12,
    padding: 14,
  },
  activeNavText: {
    color: C.primary,
    fontFamily: F.semiBold,
    fontSize: 15,
  },
  navItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 12,
  },
  navText: {
    color: C.muted,
    fontFamily: F.medium,
    fontSize: 15,
  },
  accountActions: {
    borderTopWidth: 1,
    borderColor: C.border,
    paddingTop: 10,
  },
  link: {
    color: C.primary,
    fontFamily: F.medium,
    fontSize: 15,
  },
  content: {
    flex: 1,
    minWidth: 0,
    backgroundColor: '#f6f8f7',
    padding: 24,
    gap: 18,
  },
  contentCompact: {
    padding: 16,
    gap: 16,
  },
  heading: {
    gap: 8,
  },
  title: {
    fontFamily: F.medium,
    fontSize: 32,
    color: C.ink,
    letterSpacing: -0.7,
  },
  muted: {
    fontFamily: F.regular,
    fontSize: 15,
    color: C.muted,
  },
  smallMuted: {
    fontFamily: F.regular,
    fontSize: 12,
    color: C.muted,
  },
  balanceCard: {
    backgroundColor: C.primary,
    borderRadius: 18,
    padding: 20,
    gap: 8,
  },
  balanceLabel: {
    fontFamily: F.regular,
    color: '#dce5df',
    fontSize: 15,
  },
  balanceValue: {
    color: C.white,
    fontFamily: F.semiBold,
    fontSize: 40,
  },
  balanceButton: {
    alignSelf: 'flex-start',
    backgroundColor: C.white,
    borderRadius: 100,
    paddingVertical: 12,
    paddingHorizontal: 20,
    opacity: 0.75,
  },
  balanceButtonText: {
    color: C.primary,
    fontFamily: F.medium,
    fontSize: 14,
  },
  metrics: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  metricCard: {
    flexGrow: 1,
    flexBasis: 170,
    backgroundColor: C.white,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: C.border,
    padding: 16,
    gap: 8,
  },
  metricValue: {
    fontFamily: F.semiBold,
    fontSize: 28,
    color: C.ink,
  },
  section: {
    backgroundColor: C.white,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 18,
    padding: 18,
    gap: 14,
  },
  sectionTitle: {
    fontFamily: F.semiBold,
    fontSize: 19,
    color: C.ink,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  actionCard: {
    flexGrow: 1,
    flexBasis: 140,
    minHeight: 90,
    backgroundColor: C.surface,
    borderRadius: 14,
    padding: 16,
    justifyContent: 'center',
    gap: 8,
  },
  actionTitle: {
    fontFamily: F.medium,
    fontSize: 15,
    color: C.primary,
  },
  empty: {
    alignItems: 'center',
    paddingVertical: 24,
  },
});
