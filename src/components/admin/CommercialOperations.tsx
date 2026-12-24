import SupplierBalanceCard from './SupplierBalanceCard';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Colors } from '@/constants/theme';
import { readAdminCommercial } from '@/lib/adminCommercial';
import CommercialRefundOperations from './CommercialRefundOperations';

const color = Colors.light;
const money = (value: unknown) => `$${(Number(value ?? 0) / 100).toFixed(2)}`;
const card = { borderWidth: 1, borderColor: color.border, borderRadius: 12, padding: 14, marginTop: 12, backgroundColor: color.surface } as const;
const label = { color: color.text, fontSize: 16, fontWeight: '600' as const };
const muted = { color: color.muted, marginTop: 4 };

type Account = { id: string; business_name: string; account_type: string; status: string; commercial_wallets?: Array<{ wallet_type: string; available_cents: number; reserved_cents: number; deficit_cents: number }> };
type ReprocessingLink<T> = T | T[] | null;

type Transaction = {
  reprocessing_as_original?: ReprocessingLink<{
    replacement_transaction_id: string;
  }>;
  reprocessing_as_replacement?: ReprocessingLink<{
    original_transaction_id: string;
  }>;
  id: string; product_name: string; selling_cents: number; status: string; supplier_environment: string; supplier_external_reference: string; failure_code: string | null; supplier_transaction_id: string | null; settlement_ledger_id: string | null; created_at: string; commercial_accounts?: { business_name: string } };

type CommercialSection = 'overview' | 'commercial' | 'finance' | 'system';

const SECTION_TITLES: Record<CommercialSection, string> = {
  overview: 'Commercial operations',
  commercial: 'Commercial Operations',
  finance: 'Finance',
  system: 'System Controls',
};

export default function CommercialOperations({
  section,
}: {
  section: CommercialSection;
}) {
  const { width } = useWindowDimensions();
  const compactAccounts = width < 1100;

  const [overview, setOverview] = useState<Record<string, number> | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [unresolved, setUnresolved] = useState<Transaction[]>([]);
  const [detail, setDetail] = useState<{ fundings: any[]; transactions: Transaction[] } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [historyTab, setHistoryTab] =
    useState<'funding' | 'transactions'>('funding');

  const [inspectedTransaction, setInspectedTransaction] =
    useState<string | null>(null);

  const [historySearch, setHistorySearch] = useState('');
  const [advancedHistoryFilters, setAdvancedHistoryFilters] =
    useState(false);
  const [historyStatus, setHistoryStatus] = useState('');
  const [historyEnvironment, setHistoryEnvironment] = useState('');
  const [historyStart, setHistoryStart] = useState('');
  const [historyEnd, setHistoryEnd] = useState('');

  function resetHistoryFilters() {
    setAdvancedHistoryFilters(false);
    setHistorySearch('');
    setHistoryStatus('');
    setHistoryEnvironment('');
    setHistoryStart('');
    setHistoryEnd('');
    setInspectedTransaction(null);
  }

  const activeHistory = historyTab === 'funding'
    ? detail?.fundings ?? []
    : detail?.transactions ?? [];

  const historyStatuses = Array.from(new Set<string>(
    activeHistory.map(item => item.status)
      .filter(value => typeof value === 'string' && value)
  )).sort();

  const historyEnvironments = Array.from(new Set<string>(
    activeHistory.map(item => historyTab === 'funding'
      ? item.stripe_environment : item.supplier_environment)
      .filter(value => typeof value === 'string' && value)
  )).sort();

  const dateFilterValid =
    (!historyStart || validHistoryDate(historyStart)) &&
    (!historyEnd || validHistoryDate(historyEnd)) &&
    (!historyStart || !historyEnd || historyStart <= historyEnd);

  function matchesHistory(item: Record<string, any>) {
    if (!dateFilterValid) return false;

    const environment = historyTab === 'funding'
      ? item.stripe_environment : item.supplier_environment;

    if (historyStatus && item.status !== historyStatus) return false;
    if (historyEnvironment && environment !== historyEnvironment) return false;

    if (historyStart || historyEnd) {
      const date = new Date(item.created_at);
      if (Number.isNaN(date.getTime())) return false;

      const day = date.toISOString().slice(0, 10);

      if (historyStart && day < historyStart) return false;
      if (historyEnd && day > historyEnd) return false;
    }

    const query = historySearch.trim().toLowerCase();

    return !query || [
      item.id,
      item.product_name,
      item.status,
      item.supplier_external_reference,
      item.supplier_transaction_id,
      item.stripe_payment_intent_id,
      item.failure_code,
      environment,
    ].some(value =>
      String(value ?? '').toLowerCase().includes(query)
    );
  }

  const filteredFundings =
    (detail?.fundings ?? []).filter(matchesHistory);

  const filteredTransactions =
    (detail?.transactions ?? []).filter(matchesHistory);

  const filteredCount = historyTab === 'funding'
    ? filteredFundings.length : filteredTransactions.length;

  const selectedAccount = accounts.find(
    account => account.id === selected
  );

  const selectedWallet = selectedAccount?.commercial_wallets?.find(
    wallet => wallet.wallet_type === 'business'
  );
  const [search, setSearch] = useState('');
  const [transactionSearch, setTransactionSearch] = useState('');
  const [accountPage, setAccountPage] = useState(0);
  const [transactionPage, setTransactionPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [controls, setControls] = useState<Record<string, boolean> | null>(null);
  const [shutdownTarget, setShutdownTarget] = useState<string | null>(null);
  const [shutdownReason, setShutdownReason] = useState('');
  const [shutdownConfirmation, setShutdownConfirmation] = useState('');
  const [shutdownBusy, setShutdownBusy] = useState(false);
  const [refunds, setRefunds] = useState<any[]>([]);
  const [decisionNotes, setDecisionNotes] = useState<Record<string,string>>({});
  const [deciding, setDeciding] = useState<string | null>(null);
  const [recoveryId, setRecoveryId] = useState<string | null>(null);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  async function load() {
    setLoading(true); setError(null);
    try {
      const [summary, listed, queue, refundQueue, capabilityState] = await Promise.all([
        readAdminCommercial('commercial_overview'),
        readAdminCommercial('commercial_accounts', { search, page: accountPage }),
        readAdminCommercial('commercial_unresolved', { search: transactionSearch, page: transactionPage }),
        readAdminCommercial('commercial_refund_queue'),
        readAdminCommercial('commercial_controls'),
      ]);
      setOverview(summary.overview); setAccounts(listed.accounts); setUnresolved(queue.transactions); setRefunds(refundQueue.requests); setControls(capabilityState.controls);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Commercial operations unavailable'); }
    setLoading(false);
  }
  useEffect(() => { void load(); }, [accountPage, transactionPage]);
  async function openAccount(id: string) {
    setSelected(id); setDetail(null);
    try { const result = await readAdminCommercial('commercial_account_detail', { account_id: id }); setDetail({ fundings: result.fundings, transactions: result.transactions }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Account detail unavailable'); }
  }
  async function shutdown() {
    if (!shutdownTarget) return;
    setShutdownBusy(true); setRecoveryMessage(null);
    try {
      const result = await readAdminCommercial('commercial_shutdown', { capability: shutdownTarget, shutdown_reason: shutdownReason, confirmation: shutdownConfirmation });
      setControls(result.current);
      setRecoveryMessage(result.changed ? 'Commercial capability shutdown recorded.' : 'Capability was already disabled. Shutdown recorded.');
      setShutdownTarget(null); setShutdownReason(''); setShutdownConfirmation('');
      await load();
    } catch (cause) { setRecoveryMessage(cause instanceof Error ? cause.message : 'Shutdown failed.'); }
    setShutdownBusy(false);
  }
  async function decideRefund(id: string, decision: 'approved' | 'rejected') {
    setDeciding(id); setRecoveryMessage(null);
    try {
      await readAdminCommercial('commercial_refund_decide', { request_id: id, decision, decision_note: decisionNotes[id] ?? '' });
      setRecoveryMessage(`Refund request ${decision}. No Stripe refund was issued.`);
      await load();
    } catch (cause) { setRecoveryMessage(cause instanceof Error ? cause.message : 'Decision failed.'); }
    setDeciding(null);
  }
  const recoveryLock = useRef(false);
  const [reprocessingReasons, setReprocessingReasons] =
    useState<Record<string, string>>({});
  const [reprocessingConfirmations, setReprocessingConfirmations] =
    useState<Record<string, boolean>>({});
  const [reprocessingResults, setReprocessingResults] =
    useState<Record<string, string>>({});
  const reprocessingRequests = useRef<
    Record<string, { requestId: string; reason: string }>
  >({});

  function firstLink<T>(link?: ReprocessingLink<T>): T | null {
    return Array.isArray(link) ? link[0] ?? null : link ?? null;
  }

  function replacementId(item: Transaction) {
    return firstLink(item.reprocessing_as_original)
      ?.replacement_transaction_id ??
      reprocessingResults[item.id] ??
      null;
  }

  function originalId(item: Transaction) {
    return firstLink(item.reprocessing_as_replacement)
      ?.original_transaction_id ?? null;
  }

  function canReprocess(item: Transaction) {
    return !replacementId(item) &&
      !originalId(item) &&
      item.status === 'failed' &&
      item.failure_code === 'SUPPLIER_REJECTED' &&
      Boolean(item.supplier_transaction_id) &&
      Boolean(item.settlement_ledger_id) &&
      ['preproduction', 'production'].includes(
        item.supplier_environment
      );
  }

  async function reprocess(item: Transaction) {
    if (recoveryLock.current || recoveryId !== null) return;

    const reason = (reprocessingReasons[item.id] ?? '').trim();

    if (
      !canReprocess(item) ||
      reason.length < 5 ||
      reason.length > 1000 ||
      !reprocessingConfirmations[item.id] ||
      reprocessingResults[item.id]
    ) return;

    let request = reprocessingRequests.current[item.id];

    if (request && request.reason !== reason) {
      setRecoveryMessage(
        'Retry using the original reason for this request.'
      );
      return;
    }

    if (!request) {
      if (!globalThis.crypto?.randomUUID) {
        setRecoveryMessage('Secure request ID unavailable.');
        return;
      }

      request = {
        requestId: globalThis.crypto.randomUUID(),
        reason,
      };

      reprocessingRequests.current[item.id] = request;
    }

    recoveryLock.current = true;
    setRecoveryId(item.id);
    setRecoveryMessage(null);

    try {
      const result = await readAdminCommercial(
        'commercial_reprocess',
        {
          transaction_id: item.id,
          request_id: request.requestId,
          reprocessing_reason: request.reason,
        }
      );

      if (typeof result.transaction_id !== 'string') {
        throw new Error('Replacement outcome unavailable');
      }

      setReprocessingResults(previous => ({
        ...previous,
        [item.id]: result.transaction_id,
      }));

      setRecoveryMessage(
        `Replacement ${result.transaction_id}: ${result.status}.`
      );
    } catch (cause) {
      setRecoveryMessage(
        cause instanceof Error
          ? `Reprocessing: ${cause.message}. Inspect the transaction before retrying.`
          : 'Reprocessing outcome unavailable.'
      );
    } finally {
      setReprocessingConfirmations(previous => ({
        ...previous,
        [item.id]: false,
      }));

      try {
        await load();
        if (selected) await openAccount(selected);
      } finally {
        recoveryLock.current = false;
        setRecoveryId(null);
      }
    }
  }

  async function recover(transaction: Transaction) {
    if (recoveryLock.current || recoveryId !== null) return;

    if (
      !['processing', 'unresolved'].includes(transaction.status) ||
      !['preproduction', 'production'].includes(transaction.supplier_environment)
    ) {
      setRecoveryMessage('Transaction is not eligible for reconciliation.');
      return;
    }

    recoveryLock.current = true;
    setRecoveryId(transaction.id);
    setRecoveryMessage(null);
    try {
      const result = await readAdminCommercial('commercial_recover', { transaction_id: transaction.id });
      setRecoveryMessage(result.reconciliation_required ? 'Supplier status remains pending; no settlement was recorded.' : `Reconciliation finished: ${result.status}.`);
    } catch (cause) {
      setRecoveryMessage(cause instanceof Error ? `Reconciliation failed: ${cause.message}` : 'Reconciliation failed.');
    } finally {
      try {
        await load();
        if (selected) await openAccount(selected);
      } finally {
        recoveryLock.current = false;
        setRecoveryId(null);
      }
    }
  }
  const transactionCard = (item: Transaction) => <View key={item.id} style={card}>
    <Text style={label}>{item.id}</Text>
    <Text style={muted}>{item.commercial_accounts?.business_name ? `${item.commercial_accounts.business_name} · ` : ''}{item.product_name} · {money(item.selling_cents)}</Text>
    <Text style={muted}>Supplier reference: {item.supplier_external_reference}</Text>
    <Text style={muted}>Supplier: {item.supplier_transaction_id ?? 'Pending'} · Settlement: {item.settlement_ledger_id ? 'Recorded' : 'Pending'} · {item.status}</Text>
    {item.failure_code && <Text style={muted}>Failure: {item.failure_code}</Text>}
    <Text style={muted}>{item.created_at}</Text>

    {replacementId(item) && (
      <Text style={muted}>
        Replacement transaction: {replacementId(item)}
      </Text>
    )}

    {originalId(item) && (
      <Text style={muted}>
        Original transaction: {originalId(item)}
      </Text>
    )}

    {canReprocess(item) && !reprocessingResults[item.id] && (
      <View style={{
        borderTopWidth: 1,
        borderColor: color.border,
        paddingTop: 12,
        marginTop: 12,
        gap: 8,
      }}>
        <Text style={label}>Transaction reprocessing</Text>

        <Text style={muted}>
          Submit a replacement purchase only after the supplier
          rejection and financial eligibility are verified.
          Available business credit will be used.
        </Text>

        <Text style={muted}>
          Environment: {item.supplier_environment}
        </Text>

        <TextInput
          accessibilityLabel="Reprocessing reason"
          placeholder="Enter administrator reason"
          value={reprocessingReasons[item.id] ?? ''}
          editable={
            recoveryId === null &&
            !reprocessingRequests.current[item.id]
          }
          maxLength={1000}
          multiline
          onChangeText={reason => {
            setReprocessingReasons(previous => ({
              ...previous,
              [item.id]: reason,
            }));
            setReprocessingConfirmations(previous => ({
              ...previous,
              [item.id]: false,
            }));
          }}
          style={{
            borderWidth: 1,
            borderColor: color.border,
            borderRadius: 8,
            padding: 10,
            minHeight: 64,
            color: color.text,
          }}
        />

        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{
            checked: Boolean(reprocessingConfirmations[item.id]),
            disabled: recoveryId !== null,
          }}
          disabled={recoveryId !== null}
          onPress={() => setReprocessingConfirmations(previous => ({
            ...previous,
            [item.id]: !previous[item.id],
          }))}
          style={{ paddingVertical: 8 }}
        >
          <Text style={{ color: color.text }}>
            {reprocessingConfirmations[item.id] ? '[x]' : '[ ]'}
            {' '}I authorize using available business credit
            for this replacement purchase.
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          disabled={
            recoveryId !== null ||
            !reprocessingConfirmations[item.id] ||
            (reprocessingReasons[item.id] ?? '').trim().length < 5
          }
          onPress={() => void reprocess(item)}
          style={{
            alignSelf: 'flex-start',
            backgroundColor: color.primary,
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderRadius: 8,
            opacity:
              recoveryId !== null ||
              !reprocessingConfirmations[item.id] ||
              (reprocessingReasons[item.id] ?? '').trim().length < 5
                ? 0.5 : 1,
          }}
        >
          <Text style={{ color: '#FFFFFF', fontWeight: '600' }}>
            {recoveryId === item.id
              ? 'Reprocessing...'
              : 'Reprocess transaction'}
          </Text>
        </Pressable>
      </View>
    )}
    {['processing', 'unresolved'].includes(item.status) &&
      ['preproduction', 'production'].includes(item.supplier_environment) && (
        <View style={{
          borderTopWidth: 1,
          borderColor: color.border,
          paddingTop: 12,
          marginTop: 12,
          gap: 8,
        }}>
          <Text style={label}>Supplier reconciliation</Text>

          <Text style={muted}>
            Check the existing DT One transaction and reconcile its
            confirmed outcome. This does not submit another purchase.
          </Text>

          <Text style={muted}>
            Environment: {item.supplier_environment}
          </Text>

          <Pressable
            accessibilityRole="button"
            disabled={recoveryId !== null}
            onPress={() => void recover(item)}
            style={{
              alignSelf: 'flex-start',
              backgroundColor: color.primary,
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: 8,
              opacity: recoveryId !== null ? 0.5 : 1,
            }}
          >
            <Text style={{
              color: '#FFFFFF',
              fontWeight: '600',
            }}>
              {recoveryId === item.id
                ? 'Reconciling...'
                : 'Check status & reconcile'}
            </Text>
          </Pressable>
        </View>
      )}
  </View>;
  return <View>
    <View style={section === 'commercial' ? {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    } : undefined}>
      <Text style={{
        color: color.text,
        fontSize: section === 'commercial' ? 22 : 24,
        fontWeight: '700',
      }}>
        {SECTION_TITLES[section]}
      </Text>

      <Pressable disabled={loading} onPress={() => void load()}>
        <Text style={{
          color: color.primary,
          marginTop: section === 'commercial' ? 0 : 8,
        }}>
          Refresh
        </Text>
      </Pressable>
    </View>
    {loading && <ActivityIndicator style={{ marginTop: 18 }} />}
    {error && <Text style={{ color: color.danger, marginTop: 12 }}>{error}</Text>}
    {recoveryMessage && <Text style={{ color: color.text, marginTop: 12 }}>{recoveryMessage}</Text>}
    {(section === 'overview' || section === 'finance') && overview && <>
      {section === 'overview' && <>
        <Text style={{ ...muted, marginTop: 12 }}>
          Commercial business performance
        </Text>

        <View style={metricGrid}>
          <Metric label="Total accounts" value={overview.total_accounts} />
          <Metric label="Active operators" value={overview.active_operators} />
          <Metric label="Active resellers" value={overview.active_resellers} />
        </View>
      </>}

      <Text style={{ ...label, marginTop: 24 }}>
        Commercial wallet balances
      </Text>

      <View style={metricGrid}>
        <Metric label="Available credit" value={money(overview.available_cents)} />
        <Metric label="Reserved credit" value={money(overview.reserved_cents)} />
        <Metric label="Outstanding deficit" value={money(overview.deficit_cents)} />
      </View>

      {section === 'overview' && <View style={{ ...card, marginTop: 24 }}>
        <Text style={label}>Requires attention</Text>

        <SummaryRow
          label="Unresolved commercial transactions"
          value={overview.unresolved_count}
        />

        <SummaryRow
          label="Pending refund requests in loaded queue"
          value={loading || error
            ? 'Unavailable'
            : refunds.filter(item => item.status === 'pending').length}
        />

        <SummaryRow
          label="Commercial capabilities enabled"
          value={loading || error || !controls
            ? 'Unavailable'
            : `${['catalog', 'funding', 'sales', 'supplier_submission']
                .filter(key => controls[key] === true).length} of 4`}
        />
      </View>}
    </>}
    {section === 'system' && <View style={card}>
      <Text style={label}>Emergency commercial controls</Text>
      {!controls && !loading && <Text style={muted}>Control status unavailable.</Text>}
      {controls && <>
        {(['catalog','funding','sales','supplier_submission'] as const).map(capability => <View key={capability} style={{ marginTop: 10 }}>
          <Text style={muted}>{capability.replace('_',' ')}: {controls[capability] ? 'Enabled' : 'Disabled'}</Text>
          <Pressable onPress={() => setShutdownTarget(capability)}><Text style={{ color: color.danger }}>Shut down {capability.replace('_',' ')}</Text></Pressable>
        </View>)}
        <Pressable onPress={() => setShutdownTarget('all')}><Text style={{ color: color.danger, marginTop: 14, fontWeight: '700' }}>Emergency shutdown all</Text></Pressable>
      </>}
      {shutdownTarget && <View style={card}>
        <Text style={label}>Confirm shutdown: {shutdownTarget.replace('_',' ')}</Text>
        <Text style={muted}>This disables capability only. Enter a reason and type SHUT DOWN {shutdownTarget.toUpperCase().replace('_',' ')}.</Text>
        <TextInput value={shutdownReason} onChangeText={setShutdownReason} placeholder="Administrator reason (at least 10 characters)" maxLength={1000} style={{ borderWidth: 1, borderColor: color.border, padding: 10, marginTop: 8, color: color.text }} />
        <TextInput value={shutdownConfirmation} onChangeText={setShutdownConfirmation} placeholder="Type confirmation phrase" style={{ borderWidth: 1, borderColor: color.border, padding: 10, marginTop: 8, color: color.text }} />
        <Pressable disabled={shutdownBusy || shutdownReason.trim().length < 10 || shutdownConfirmation !== `SHUT DOWN ${shutdownTarget.toUpperCase().replace('_',' ')}`} onPress={() => void shutdown()}><Text style={{ color: color.danger, marginTop: 10 }}>Confirm shutdown</Text></Pressable>
        <Pressable onPress={() => { setShutdownTarget(null); setShutdownReason(''); setShutdownConfirmation(''); }}><Text style={muted}>Cancel</Text></Pressable>
      </View>}
    </View>}
    {section === 'commercial' && !selected && <View style={card}>
      <Text style={{ ...label, fontSize: 18 }}>
        Commercial accounts
      </Text>

      <Text style={muted}>
        Manage registered business accounts
      </Text>

      <View style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginTop: 16,
      }}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search business name..."
          placeholderTextColor={color.muted}
          onSubmitEditing={() => {
            setAccountPage(0);
            void load();
          }}
          style={{
            flex: 1,
            minWidth: 0,
            borderWidth: 1,
            borderColor: color.border,
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 10,
            color: color.text,
          }}
        />

        <Pressable
          disabled={loading}
          onPress={() => {
            setAccountPage(0);
            void load();
          }}
          style={{
            backgroundColor: color.primary,
            borderRadius: 8,
            paddingHorizontal: 18,
            paddingVertical: 12,
          }}
        >
          <Text style={{ color: '#FFFFFF', fontWeight: '600' }}>
            Search
          </Text>
        </Pressable>
      </View>

      <View style={{
        borderWidth: 1,
        borderColor: color.border,
        borderRadius: 8,
        overflow: 'hidden',
        marginTop: 18,
      }}>
        {!compactAccounts && (
          <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: '#F5F7F9',
            paddingHorizontal: 12,
            paddingVertical: 13,
            gap: 12,
          }}>
            <AccountCell heading weight={2.6}>Business</AccountCell>
            <AccountCell heading weight={1}>Type</AccountCell>
            <AccountCell heading weight={1.2}>Status</AccountCell>
            <AccountCell heading right>Available</AccountCell>
            <AccountCell heading right>Reserved</AccountCell>
            <AccountCell heading right>Deficit</AccountCell>
            <View style={{ width: 16 }} />
          </View>
        )}

        {!loading && accounts.length === 0 && (
          <Text style={{ ...muted, padding: 16 }}>
            No accounts found.
          </Text>
        )}

        {accounts.map(account => {
          const wallet = account.commercial_wallets?.find(
            item => item.wallet_type === 'business'
          );

          const balances = [
            ['Available', wallet?.available_cents],
            ['Reserved', wallet?.reserved_cents],
            ['Deficit', wallet?.deficit_cents],
          ] as const;

          const statusColor =
            account.status === 'active' ? '#15803D' :
            account.status === 'pending' ? '#B45309' :
            '#64748B';

          const status = (
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
            }}>
              <View style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: statusColor,
              }} />
              <Text style={{
                color: statusColor,
                fontSize: 13,
                fontWeight: '500',
                textTransform: 'capitalize',
              }}>
                {account.status}
              </Text>
            </View>
          );

          return (
            <Pressable
              key={account.id}
              accessibilityRole="button"
              accessibilityState={{
                selected: selected === account.id,
              }}
              onPress={() => void openAccount(account.id)}
              style={({ pressed }) => ({
                backgroundColor:
                  pressed || selected === account.id
                    ? color.primarySoft
                    : color.surface,
                borderTopWidth: 1,
                borderTopColor: color.border,
                paddingHorizontal: 12,
                paddingVertical: 12,
                minHeight: 54,
                justifyContent: 'center',
              })}
            >
              {compactAccounts ? (
                <View style={{ gap: 10 }}>
                  <View style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                  }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{
                        color: color.text,
                        fontWeight: '600',
                        fontSize: 14,
                      }}>
                        {account.business_name}
                      </Text>
                      <Text style={muted}>
                        {account.account_type}
                      </Text>
                    </View>
                    {status}
                    <Text style={{ color: color.muted }}>›</Text>
                  </View>

                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {balances.map(([name, amount]) => (
                      <View key={name} style={{ flex: 1 }}>
                        <Text style={{
                          color: color.muted,
                          fontSize: 11,
                        }}>{name}</Text>
                        <Text style={{
                          color: color.text,
                          fontWeight: '600',
                          fontSize: 13,
                        }}>
                          {amount == null ? '—' : money(amount)}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : (
                <View style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                }}>
                  <AccountCell weight={2.6} strong>
                    {account.business_name}
                  </AccountCell>

                  <AccountCell weight={1}>
                    {account.account_type}
                  </AccountCell>

                  <View style={{ flex: 1.2, minWidth: 0 }}>
                    {status}
                  </View>

                  {balances.map(([name, amount]) => (
                    <AccountCell key={name} right>
                      {amount == null ? '—' : money(amount)}
                    </AccountCell>
                  ))}

                  <Text style={{
                    width: 16,
                    textAlign: 'right',
                    color: color.muted,
                    fontSize: 18,
                  }}>›</Text>
                </View>
              )}
            </Pressable>
          );
        })}
      </View>

      <View style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 12,
        marginTop: 14,
      }}>
        <Text style={muted}>
          Showing {accounts.length} accounts
        </Text>

        <View style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
        }}>
          <Pressable
            disabled={loading || accountPage === 0}
            onPress={() => setAccountPage(accountPage - 1)}
          >
            <Text style={{
              color: accountPage === 0
                ? color.muted : color.primary,
            }}>‹ Previous</Text>
          </Pressable>

          <Text style={{ color: color.text, fontWeight: '600' }}>
            {accountPage + 1}
          </Text>

          <Pressable
            disabled={loading || accounts.length < 25}
            onPress={() => setAccountPage(accountPage + 1)}
          >
            <Text style={{
              color: accounts.length < 25
                ? color.muted : color.primary,
            }}>Next ›</Text>
          </Pressable>
        </View>
      </View>

      <Text style={{ ...muted, fontSize: 12, marginTop: 12 }}>
        — indicates unavailable wallet information.
      </Text>
    </View>}
    {section === 'commercial' && selected && (
      <View style={{ gap: 8, marginTop: 12 }}>
        <View style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
        }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to commercial accounts"
          disabled={recoveryId !== null}
          onPress={() => {
            setSelected(null);
            setDetail(null);
            setHistoryTab('funding');
            resetHistoryFilters();
          }}
          style={{
            padding: 10,
            borderWidth: 1,
            borderColor: color.border,
            borderRadius: 8,
          }}
        >
          <Text style={{
            color: color.primary,
            fontWeight: '600',
            fontSize: 20,
          }}>
            ←
          </Text>
        </Pressable>

        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{
            color: color.text,
            fontSize: 22,
            fontWeight: '700',
          }}>
            {selectedAccount?.business_name ?? 'Account details'}
          </Text>

          {selectedAccount && (
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
            }}>
              <View style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor:
                  selectedAccount.status === 'active'
                    ? '#15803D' : '#64748B',
              }} />
              <Text style={{
                color: color.muted,
                textTransform: 'capitalize',
              }}>
                {selectedAccount.status} · {selectedAccount.account_type}
              </Text>
            </View>
          )}
        </View>
        </View>

        <View style={[metricGrid, { marginTop: 0, gap: 8 }]}>
          <Metric
            compact
            label="Available credit"
            value={selectedWallet?.available_cents == null
              ? '—' : money(selectedWallet.available_cents)}
          />
          <Metric
            compact
            label="Reserved credit"
            value={selectedWallet?.reserved_cents == null
              ? '—' : money(selectedWallet.reserved_cents)}
          />
          <Metric
            compact
            label="Outstanding deficit"
            value={selectedWallet?.deficit_cents == null
              ? '—' : money(selectedWallet.deficit_cents)}
          />
        </View>

        <View style={{
          flexDirection: 'row',
          borderBottomWidth: 1,
          borderBottomColor: color.border,
          gap: 20,
        }}>
          {([
            ['funding', 'Funding history'],
            ['transactions', 'Transactions'],
          ] as const).map(([key, title]) => (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{
                selected: historyTab === key,
              }}
              disabled={recoveryId !== null}
              onPress={() => {
                setHistoryTab(key);
                resetHistoryFilters();
              }}
              style={{
                paddingVertical: 9,
                borderBottomWidth: 2,
                borderBottomColor: historyTab === key
                  ? color.primary : 'transparent',
              }}
            >
              <Text style={{
                color: historyTab === key
                  ? color.primary : color.muted,
                fontWeight: '600',
              }}>
                {title}
              </Text>
            </Pressable>
          ))}
        </View>

        <View style={[card, { marginTop: 0, padding: 10 }]}>
          {!detail && (
            error ? (
              <Text style={{ color: color.danger }}>
                Account history unavailable. {error}
              </Text>
            ) : <ActivityIndicator />
          )}

          {detail && (
            <View style={{ gap: 8, marginBottom: 12 }}>
              <View style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
              }}>
                <TextInput
                  accessibilityLabel="Search history"
                  value={historySearch}
                  editable={recoveryId === null}
                  onChangeText={value => {
                    setHistorySearch(value);
                    setInspectedTransaction(null);
                  }}
                  placeholder="Search records..."
                  placeholderTextColor={color.muted}
                  style={[
                    historyFilterInput,
                    { flexGrow: 1, flexBasis: 160, minWidth: 120 },
                  ]}
                />

                <HistoryFilterOptions
                  title=""
                  value={historyStatus}
                  options={historyStatuses}
                  disabled={recoveryId !== null}
                  onChange={value => {
                    setHistoryStatus(value);
                    setInspectedTransaction(null);
                  }}
                />

                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    expanded: advancedHistoryFilters,
                  }}
                  disabled={recoveryId !== null}
                  onPress={() => setAdvancedHistoryFilters(
                    !advancedHistoryFilters
                  )}
                  style={{
                    borderWidth: 1,
                    borderColor: color.border,
                    borderRadius: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                  }}
                >
                  <Text style={{
                    color: color.primary,
                    fontSize: 13,
                    fontWeight: '600',
                  }}>
                    Filters{historyEnvironment || historyStart || historyEnd
                      ? ' •' : ''} {advancedHistoryFilters ? '▴' : '▾'}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  disabled={recoveryId !== null}
                  onPress={resetHistoryFilters}
                  style={{ padding: 8 }}
                >
                  <Text style={{
                    color: color.primary,
                    fontSize: 13,
                    fontWeight: '600',
                  }}>
                    Reset
                  </Text>
                </Pressable>
              </View>

              {advancedHistoryFilters && (
                <View style={{
                  backgroundColor: '#F4F6F8',
                  borderRadius: 8,
                  padding: 12,
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 12,
                }}>
                  <HistoryFilterOptions
                    title="Environment"
                    value={historyEnvironment}
                    options={historyEnvironments}
                    disabled={recoveryId !== null}
                    onChange={value => {
                      setHistoryEnvironment(value);
                      setInspectedTransaction(null);
                    }}
                  />

                  <View style={{
                    flexGrow: 1,
                    flexBasis: 150,
                    gap: 4,
                  }}>
                    <Text style={muted}>Start date (UTC)</Text>
                    <TextInput
                      accessibilityLabel="Start date"
                      value={historyStart}
                      editable={recoveryId === null}
                      onChangeText={value => {
                        setHistoryStart(value);
                        setInspectedTransaction(null);
                      }}
                      placeholder="YYYY-MM-DD"
                      placeholderTextColor={color.muted}
                      maxLength={10}
                      style={historyFilterInput}
                    />
                  </View>

                  <View style={{
                    flexGrow: 1,
                    flexBasis: 150,
                    gap: 4,
                  }}>
                    <Text style={muted}>End date (UTC)</Text>
                    <TextInput
                      accessibilityLabel="End date"
                      value={historyEnd}
                      editable={recoveryId === null}
                      onChangeText={value => {
                        setHistoryEnd(value);
                        setInspectedTransaction(null);
                      }}
                      placeholder="YYYY-MM-DD"
                      placeholderTextColor={color.muted}
                      maxLength={10}
                      style={historyFilterInput}
                    />
                  </View>
                </View>
              )}

              {!dateFilterValid && (
                <Text style={{ color: color.danger }}>
                  Enter valid dates in YYYY-MM-DD format.
                  Start date must not follow end date.
                </Text>
              )}

              {dateFilterValid &&
                activeHistory.length > 0 &&
                filteredCount === 0 && (
                  <Text style={muted}>
                    No records match your filters.
                  </Text>
                )}
            </View>
          )}

          {detail && historyTab === 'funding' && <>

            {detail.fundings.length === 0 && (
              <Text style={muted}>No funding history.</Text>
            )}

            {filteredFundings.length > 0 && (
              <View style={historyTable}>
                {!compactAccounts && (
                  <View style={historyHeader}>
                    <AccountCell heading weight={2}>Date</AccountCell>
                    <AccountCell heading>Status</AccountCell>
                    <AccountCell heading>Environment</AccountCell>
                    <AccountCell heading right>Amount</AccountCell>
                  </View>
                )}

                {filteredFundings.map(item => (
                  <View
                    key={item.id}
                    style={[
                      historyRow,
                      compactAccounts && {
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        gap: 6,
                      },
                    ]}
                  >
                    <AccountCell weight={2}>
                      {historyDate(item.created_at)}
                    </AccountCell>

                    <View style={{ flex: 1 }}>
                      <HistoryStatus status={item.status} />
                    </View>

                    <AccountCell>
                      {historyLabel(item.stripe_environment)}
                    </AccountCell>

                    <AccountCell right strong>
                      {item.credit_cents == null
                        ? '—' : money(item.credit_cents)}
                    </AccountCell>
                  </View>
                ))}
              </View>
            )}
          </>}

          {detail && historyTab === 'transactions' && <>

            {detail.transactions.length === 0 && (
              <Text style={muted}>No transactions.</Text>
            )}

            {filteredTransactions.length > 0 && (
              <View style={historyTable}>
                {!compactAccounts && (
                  <View style={historyHeader}>
                    <AccountCell heading weight={2}>Date</AccountCell>
                    <AccountCell heading weight={2}>Product</AccountCell>
                    <AccountCell heading>Status</AccountCell>
                    <AccountCell heading>Settlement</AccountCell>
                    <AccountCell heading right>Amount</AccountCell>
                    <AccountCell heading right>Action</AccountCell>
                  </View>
                )}

                {filteredTransactions.map(item => (
                  <View key={item.id}>
                    <View style={[
                      historyRow,
                      compactAccounts && {
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        gap: 6,
                      },
                    ]}>
                      <AccountCell weight={2}>
                        {historyDate(item.created_at)}
                      </AccountCell>

                      <AccountCell weight={2} strong>
                        {item.product_name ?? 'Unavailable'}
                      </AccountCell>

                      <View style={{ flex: 1 }}>
                        <HistoryStatus status={item.status} />
                      </View>

                      <AccountCell>
                        {item.settlement_ledger_id
                          ? 'Recorded' : 'Pending'}
                      </AccountCell>

                      <AccountCell right strong>
                        {item.selling_cents == null
                          ? '—' : money(item.selling_cents)}
                      </AccountCell>

                      <Pressable
                        accessibilityRole="button"
                        disabled={recoveryId !== null}
                        onPress={() => setInspectedTransaction(
                          inspectedTransaction === item.id
                            ? null : item.id
                        )}
                        style={{ flex: 1, paddingVertical: 8 }}
                      >
                        <Text style={{
                          color: color.primary,
                          fontWeight: '600',
                          textAlign: 'right',
                        }}>
                          {inspectedTransaction === item.id
                            ? 'Close' : 'Inspect'}
                        </Text>
                      </Pressable>
                    </View>

                    {inspectedTransaction === item.id && (
                      <View style={{ padding: 12 }}>
                        {transactionCard(item)}
                      </View>
                    )}
                  </View>
                ))}
              </View>
            )}
          </>}

          {detail && (
            <Text style={{
              ...muted,
              fontSize: 12,
              marginTop: 12,
            }}>
              Showing {filteredCount} of {activeHistory.length} loaded records
            </Text>
          )}
        </View>
      </View>
    )}

    {section === 'finance' && <SupplierBalanceCard />}

    {section === 'finance' && <View style={card}><Text style={label}>Funding refund requests</Text>
      {!loading && refunds.length === 0 && <Text style={muted}>No refund requests.</Text>}
      {refunds.map(item => <View key={item.id} style={card}>
        <Text style={label}>{item.commercial_accounts?.business_name} · {money(item.requested_cents)}</Text>
        <Text style={muted}>Funding {item.funding_id} · {item.commercial_credit_fundings?.status} · Original credit {money(item.commercial_credit_fundings?.credit_cents)}</Text>
        <Text style={muted}>Request: {item.status} · Reconciliation: {item.reconciliation_status}</Text>
        <Text style={muted}>Reason: {item.reason}</Text>
        {item.decision_note && <Text style={muted}>Decision: {item.decision_note}</Text>}

        {item.status === 'approved' && (
          <CommercialRefundOperations
            key={item.id}
            request={item}
            disabled={loading || deciding !== null}
            onRefresh={load}
          />
        )}

        {item.status === 'pending' && <><TextInput value={decisionNotes[item.id] ?? ''} onChangeText={value => setDecisionNotes({ ...decisionNotes, [item.id]: value })} placeholder="Decision note (required)" maxLength={1000} style={{ borderWidth: 1, borderColor: color.border, padding: 10, marginTop: 8, color: color.text }} />
        <Pressable disabled={deciding !== null} onPress={() => void decideRefund(item.id, 'approved')}><Text style={{ color: color.primary, marginTop: 8 }}>Approve refund request</Text></Pressable>
        <Pressable disabled={deciding !== null} onPress={() => void decideRefund(item.id, 'rejected')}><Text style={{ color: color.danger, marginTop: 8 }}>Reject</Text></Pressable></>}
      </View>)}
    </View>}
    {section === 'commercial' && !selected && <View style={card}><Text style={label}>Unresolved transactions</Text>
      <TextInput value={transactionSearch} onChangeText={setTransactionSearch} placeholder="Search transaction reference" style={{ borderWidth: 1, borderColor: color.border, padding: 10, marginTop: 10, color: color.text }} />
      <Pressable onPress={() => { setTransactionPage(0); void load(); }}><Text style={{ color: color.primary, marginTop: 8 }}>Search</Text></Pressable>
      {!loading && unresolved.length === 0 && <Text style={muted}>No unresolved transactions.</Text>}
      {unresolved.map(transactionCard)}
      <Pressable disabled={transactionPage === 0} onPress={() => setTransactionPage(transactionPage - 1)}><Text style={muted}>Previous</Text></Pressable>
      <Pressable disabled={unresolved.length < 25} onPress={() => setTransactionPage(transactionPage + 1)}><Text style={muted}>Next</Text></Pressable>
    </View>}
  </View>;
}


const metricGrid = {
  flexDirection: 'row',
  flexWrap: 'wrap',
  gap: 12,
  marginTop: 12,
} as const;

function Metric({
  label: metricLabel,
  value,
  compact = false,
}: {
  label: string;
  value: string | number;
  compact?: boolean;
}) {
  return (
    <View style={{
      flexGrow: 1,
      flexBasis: compact ? 100 : 180,
      minWidth: 0,
      borderWidth: 1,
      borderColor: color.border,
      borderRadius: 12,
      backgroundColor: color.surface,
      padding: compact ? 12 : 18,
      gap: compact ? 4 : 10,
    }}>
      <Text style={{ color: color.muted, fontSize: 13 }}>
        {metricLabel}
      </Text>
      <Text style={{
        color: color.text,
        fontSize: compact ? 22 : 28,
        fontWeight: '700',
      }}>
        {value ?? 'Unavailable'}
      </Text>
    </View>
  );
}

function SummaryRow({
  label: rowLabel,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <View style={{
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      paddingVertical: 16,
      borderBottomWidth: 1,
      borderBottomColor: color.border,
    }}>
      <Text style={{ color: color.text, flex: 1 }}>
        {rowLabel}
      </Text>
      <Text style={{
        color: color.text,
        fontWeight: '600',
      }}>
        {value ?? 'Unavailable'}
      </Text>
    </View>
  );
}


function AccountCell({
  children,
  weight = 1,
  heading = false,
  right = false,
  strong = false,
}: {
  children: string;
  weight?: number;
  heading?: boolean;
  right?: boolean;
  strong?: boolean;
}) {
  return (
    <Text style={{
      flex: weight,
      minWidth: 0,
      color: heading ? color.muted : color.text,
      fontSize: heading ? 12 : 13,
      fontWeight: heading || strong ? '600' : '400',
      textAlign: right ? 'right' : 'left',
      fontVariant: right ? ['tabular-nums'] : undefined,
    }}>
      {children}
    </Text>
  );
}


const historyTable = {
  borderWidth: 1,
  borderColor: color.border,
  borderRadius: 8,
  overflow: 'hidden',
  marginTop: 12,
} as const;

const historyHeader = {
  flexDirection: 'row',
  alignItems: 'center',
  backgroundColor: '#F4F6F8',
  paddingHorizontal: 14,
  paddingVertical: 12,
  gap: 12,
} as const;

const historyRow = {
  flexDirection: 'row',
  alignItems: 'center',
  paddingHorizontal: 14,
  paddingVertical: 12,
  minHeight: 54,
  borderTopWidth: 1,
  borderTopColor: color.border,
  gap: 12,
} as const;

function historyDate(value: string) {
  if (!value) return 'Unavailable';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return 'Unavailable';

  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC';
}

function historyLabel(value: string) {
  if (!value) return 'Unavailable';

  return value.replace(/_/g, ' ')
    .replace(/^./, character => character.toUpperCase());
}

function HistoryStatus({ status }: { status: string }) {
  const tone =
    ['credited', 'completed', 'succeeded'].includes(status)
      ? '#15803D'
      : ['failed', 'rejected', 'refunded'].includes(status)
        ? '#B91C1C'
        : ['pending', 'processing', 'unresolved', 'reserved'].includes(status)
          ? '#B45309'
          : '#64748B';

  return (
    <View style={{
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    }}>
      <View style={{
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: tone,
      }} />
      <Text style={{ color: tone, fontSize: 13 }}>
        {historyLabel(status)}
      </Text>
    </View>
  );
}


const historyFilterInput = {
  borderWidth: 1,
  borderColor: color.border,
  borderRadius: 8,
  paddingHorizontal: 12,
  paddingVertical: 10,
  color: color.text,
  backgroundColor: color.surface,
  fontSize: 14,
} as const;

function validHistoryDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const date = new Date(value + 'T00:00:00Z');

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

function HistoryFilterOptions({
  title,
  value,
  options,
  disabled,
  onChange,
}: {
  title: string;
  value: string;
  options: string[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <View style={{ gap: 6 }}>
      {!!title && (
        <Text style={{ color: color.muted, fontSize: 12 }}>
          {title}
        </Text>
      )}

      <View style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
      }}>
        {['', ...options].map(option => (
          <Pressable
            key={option}
            accessibilityRole="button"
            accessibilityState={{ selected: value === option }}
            disabled={disabled}
            onPress={() => onChange(option)}
            style={{
              borderWidth: 1,
              borderColor: value === option
                ? color.primary : color.border,
              backgroundColor: value === option
                ? '#EAF5F0' : color.surface,
              borderRadius: 6,
              paddingHorizontal: 12,
              paddingVertical: 8,
            }}
          >
            <Text style={{
              color: value === option
                ? color.primary : color.muted,
              fontSize: 13,
              fontWeight: value === option ? '600' : '400',
            }}>
              {option ? historyLabel(option) : 'All'}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
