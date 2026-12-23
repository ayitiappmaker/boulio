import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { Colors } from '@/constants/theme';
import { readAdminCommercial } from '@/lib/adminCommercial';
import CommercialPricing from './CommercialPricing';

const color = Colors.light;
const money = (value: unknown) => `$${(Number(value ?? 0) / 100).toFixed(2)}`;
const card = { borderWidth: 1, borderColor: color.border, borderRadius: 12, padding: 14, marginTop: 12, backgroundColor: color.surface } as const;
const label = { color: color.text, fontSize: 16, fontWeight: '600' as const };
const muted = { color: color.muted, marginTop: 4 };

type Account = { id: string; business_name: string; account_type: string; status: string; commercial_wallets?: Array<{ wallet_type: string; available_cents: number; reserved_cents: number; deficit_cents: number }> };
type Transaction = { id: string; product_name: string; selling_cents: number; status: string; supplier_environment: string; supplier_external_reference: string; failure_code: string | null; supplier_transaction_id: string | null; settlement_ledger_id: string | null; created_at: string; commercial_accounts?: { business_name: string } };

export default function CommercialOperations() {
  const [overview, setOverview] = useState<Record<string, number> | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [unresolved, setUnresolved] = useState<Transaction[]>([]);
  const [detail, setDetail] = useState<{ fundings: any[]; transactions: Transaction[] } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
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
  async function recover(transaction: Transaction) {
    setRecoveryId(transaction.id); setRecoveryMessage(null);
    try {
      const result = await readAdminCommercial('commercial_recover', { transaction_id: transaction.id });
      setRecoveryMessage(result.reconciliation_required ? 'Supplier status remains pending; no settlement was recorded.' : `Reconciliation finished: ${result.status}.`);
    } catch (cause) {
      setRecoveryMessage(cause instanceof Error ? `Reconciliation failed: ${cause.message}` : 'Reconciliation failed.');
    } finally {
      await load();
      if (selected) await openAccount(selected);
      setRecoveryId(null);
    }
  }
  const transactionCard = (item: Transaction) => <View key={item.id} style={card}>
    <Text style={label}>{item.id}</Text>
    <Text style={muted}>{item.commercial_accounts?.business_name ? `${item.commercial_accounts.business_name} · ` : ''}{item.product_name} · {money(item.selling_cents)}</Text>
    <Text style={muted}>Supplier reference: {item.supplier_external_reference}</Text>
    <Text style={muted}>Supplier: {item.supplier_transaction_id ?? 'Pending'} · Settlement: {item.settlement_ledger_id ? 'Recorded' : 'Pending'} · {item.status}</Text>
    {item.failure_code && <Text style={muted}>Failure: {item.failure_code}</Text>}
    <Text style={muted}>{item.created_at}</Text>
    {['processing', 'unresolved'].includes(item.status) && item.supplier_environment === 'preproduction' &&
      <Pressable disabled={recoveryId !== null} onPress={() => void recover(item)}><Text style={{ color: color.primary, marginTop: 8 }}>Check Status / Reconcile</Text></Pressable>}
  </View>;
  return <View style={{ marginTop: 28 }}>
    <Text style={{ color: color.text, fontSize: 24, fontWeight: '700' }}>Commercial Operations</Text>
    <Text style={muted}>Business accounts, pricing and commercial operations</Text>

    <CommercialPricing />
    {loading && <ActivityIndicator style={{ marginTop: 18 }} />}
    {error && <Text style={{ color: color.danger, marginTop: 12 }}>{error}</Text>}
    {recoveryMessage && <Text style={{ color: color.text, marginTop: 12 }}>{recoveryMessage}</Text>}
    {overview && <View style={card}>
      <Text style={label}>Overview</Text>
      <Text style={muted}>Accounts {overview.total_accounts} · Active resellers {overview.active_resellers} · Active operators {overview.active_operators}</Text>
      <Text style={muted}>Available {money(overview.available_cents)} · Reserved {money(overview.reserved_cents)} · Deficit {money(overview.deficit_cents)}</Text>
      <Text style={muted}>Unresolved transactions {overview.unresolved_count}</Text>
    </View>}
    <View style={card}>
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
    </View>
    <View style={card}>
      <Text style={label}>Commercial accounts</Text>
      <TextInput value={search} onChangeText={setSearch} placeholder="Search business name" style={{ borderWidth: 1, borderColor: color.border, padding: 10, marginTop: 10, color: color.text }} />
      <Pressable onPress={() => { setAccountPage(0); void load(); }}><Text style={{ color: color.primary, marginTop: 8 }}>Search</Text></Pressable>
      {!loading && accounts.length === 0 && <Text style={muted}>No accounts found.</Text>}
      {accounts.map(account => { const wallet = account.commercial_wallets?.find(item => item.wallet_type === 'business'); return <Pressable key={account.id} onPress={() => void openAccount(account.id)} style={card}>
        <Text style={label}>{account.business_name}</Text><Text style={muted}>{account.account_type} · {account.status}</Text>
        <Text style={muted}>Available {money(wallet?.available_cents)} · Reserved {money(wallet?.reserved_cents)} · Deficit {money(wallet?.deficit_cents)}</Text>
      </Pressable>; })}
      <Pressable disabled={accountPage === 0} onPress={() => setAccountPage(accountPage - 1)}><Text style={muted}>Previous</Text></Pressable>
      <Pressable disabled={accounts.length < 25} onPress={() => setAccountPage(accountPage + 1)}><Text style={muted}>Next</Text></Pressable>
    </View>
    {selected && <View style={card}><Text style={label}>Account history</Text>
      {!detail && <ActivityIndicator />}
      {detail && <><Text style={label}>Funding</Text>{detail.fundings.length === 0 && <Text style={muted}>No funding history.</Text>}
        {detail.fundings.map(item => <Text key={item.id} style={muted}>{item.created_at} · {item.status} · {money(item.credit_cents)} · {item.stripe_environment}</Text>)}
        <Text style={label}>Recent transactions</Text>{detail.transactions.length === 0 && <Text style={muted}>No transactions.</Text>}
        {detail.transactions.map(transactionCard)}
      </>}
    </View>}
    <View style={card}><Text style={label}>Funding refund requests</Text>
      {!loading && refunds.length === 0 && <Text style={muted}>No refund requests.</Text>}
      {refunds.map(item => <View key={item.id} style={card}>
        <Text style={label}>{item.commercial_accounts?.business_name} · {money(item.requested_cents)}</Text>
        <Text style={muted}>Funding {item.funding_id} · {item.commercial_credit_fundings?.status} · Original credit {money(item.commercial_credit_fundings?.credit_cents)}</Text>
        <Text style={muted}>Request: {item.status} · Reconciliation: {item.reconciliation_status}</Text>
        <Text style={muted}>Reason: {item.reason}</Text>
        {item.decision_note && <Text style={muted}>Decision: {item.decision_note}</Text>}
        {item.status === 'pending' && <><TextInput value={decisionNotes[item.id] ?? ''} onChangeText={value => setDecisionNotes({ ...decisionNotes, [item.id]: value })} placeholder="Decision note (required)" maxLength={1000} style={{ borderWidth: 1, borderColor: color.border, padding: 10, marginTop: 8, color: color.text }} />
        <Pressable disabled={deciding !== null} onPress={() => void decideRefund(item.id, 'approved')}><Text style={{ color: color.primary, marginTop: 8 }}>Approve for manual refund</Text></Pressable>
        <Pressable disabled={deciding !== null} onPress={() => void decideRefund(item.id, 'rejected')}><Text style={{ color: color.danger, marginTop: 8 }}>Reject</Text></Pressable></>}
      </View>)}
    </View>
    <View style={card}><Text style={label}>Unresolved transactions</Text>
      <TextInput value={transactionSearch} onChangeText={setTransactionSearch} placeholder="Search transaction reference" style={{ borderWidth: 1, borderColor: color.border, padding: 10, marginTop: 10, color: color.text }} />
      <Pressable onPress={() => { setTransactionPage(0); void load(); }}><Text style={{ color: color.primary, marginTop: 8 }}>Search</Text></Pressable>
      {!loading && unresolved.length === 0 && <Text style={muted}>No unresolved transactions.</Text>}
      {unresolved.map(transactionCard)}
      <Pressable disabled={transactionPage === 0} onPress={() => setTransactionPage(transactionPage - 1)}><Text style={muted}>Previous</Text></Pressable>
      <Pressable disabled={unresolved.length < 25} onPress={() => setTransactionPage(transactionPage + 1)}><Text style={muted}>Next</Text></Pressable>
    </View>
  </View>;
}
