import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { supabase } from '@/lib/supabase';
import { BusinessColors as C } from './businessTheme';

type Funding = { id: string; credit_cents: number; remaining_cents: number; created_at: string };
type RefundRequest = { id: string; funding_id: string; requested_cents: number; reason: string; status: string; reconciliation_status: string; decision_note?: string };
export function CommercialRefundRequests({ accountId }: { accountId: string }) {
  const [fundings, setFundings] = useState<Funding[]>([]);
  const [requests, setRequests] = useState<RefundRequest[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  async function load() {
    setLoading(true);
    const result = await supabase?.rpc('commercial_list_refund_requests', { p_account_id: accountId });
    if (result?.error || !result?.data) setMessage('Refund requests are unavailable.');
    else { setFundings(result.data.fundings ?? []); setRequests(result.data.requests ?? []); }
    setLoading(false);
  }
  useEffect(() => { void load(); }, [accountId]);
  async function submit() {
    if (!selected || reason.trim().length < 10 || !supabase) { setMessage('Choose a funding and enter a reason of at least 10 characters.'); return; }
    setLoading(true);
    const result = await supabase.rpc('commercial_request_funding_refund', { p_account_id: accountId, p_funding_id: selected, p_reason: reason.trim() });
    setMessage(result.error ? 'Refund request could not be submitted.' : 'Refund request submitted for review. No refund has been issued.');
    setSelected(null); setReason(''); await load();
  }
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  return <View style={{ padding: 18, marginVertical: 16, borderWidth: 1, borderColor: C.muted, borderRadius: 14 }}>
    <Text style={{ color: C.white, fontSize: 18, fontWeight: '700' }}>Funding refund requests</Text>
    <Text style={{ color: C.muted }}>Requests are reviewed by an administrator. Approval does not issue a Stripe refund.</Text>
    {loading && <ActivityIndicator />}
    {message ? <Text style={{ color: C.white }}>{message}</Text> : null}
    {fundings.filter(f => f.remaining_cents > 0 && !requests.some(r => r.funding_id === f.id && ['pending','approved'].includes(r.status))).map(f => <Pressable key={f.id} onPress={() => setSelected(f.id)} style={{ paddingVertical: 10 }}>
      <Text style={{ color: C.white }}>{f.created_at.slice(0,10)} · {money(f.remaining_cents)} refundable {selected === f.id ? '✓' : ''}</Text>
    </Pressable>)}
    {selected && <><TextInput value={reason} onChangeText={setReason} placeholder="Reason for refund" multiline maxLength={1000} style={{ color: C.white, borderColor: C.muted, borderWidth: 1, padding: 10 }} /><Pressable onPress={() => void submit()}><Text style={{ color: C.white, padding: 10 }}>Submit refund request</Text></Pressable></>}
    {requests.map(r => <Text key={r.id} style={{ color: C.muted, paddingVertical: 4 }}>{money(r.requested_cents)} · {r.status} · {r.reconciliation_status}{r.decision_note ? ` · ${r.decision_note}` : ''}</Text>)}
    {!loading && fundings.length === 0 && requests.length === 0 && <Text style={{ color: C.muted }}>No eligible funding or refund requests.</Text>}
  </View>;
}
