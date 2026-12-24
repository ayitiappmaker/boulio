import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { supabase } from '@/lib/supabase';
import { useLanguage } from '@/lib/i18n';
import { BusinessColors as C, BusinessFonts as F, BusinessStyles } from './businessTheme';

type Funding = { id: string; credit_cents: number; remaining_cents: number; created_at: string };
type RefundRequest = { id: string; funding_id: string; requested_cents: number; refunded_cents?: number; remaining_cents?: number; reason: string; status: string; reconciliation_status: string; decision_note?: string };

const labels = {
  en: { title: 'Funding refund requests', help: 'An administrator reviews requests. Approval does not issue a Stripe refund.', unavailable: 'Refund requests are unavailable.', invalid: 'Choose a funding and enter a reason of at least 10 characters.', failed: 'Refund request could not be submitted.', submitted: 'Refund request submitted for review. No refund has been issued.', refundable: 'refundable', reason: 'Reason for refund', submit: 'Submit refund request', empty: 'No eligible funding or refund requests.', pending: 'Pending', approved: 'Approved', rejected: 'Rejected', reconciled: 'Reconciled', not_reconciled: 'Not reconciled', partially_reconciled: 'Partially refunded', requested_amount: 'Requested', refunded_amount: 'Refunded', remaining_amount: 'Remaining' },
  ht: { title: 'Demann ranbousman kredi', help: 'Yon administratè ap egzamine demann yo. Apwobasyon pa fè yon ranbousman Stripe.', unavailable: 'Demann ranbousman yo pa disponib.', invalid: 'Chwazi yon finansman epi bay yon rezon ki gen omwen 10 karaktè.', failed: 'Nou pa kapab soumèt demann ranbousman an.', submitted: 'Demann ranbousman an voye pou egzamen. Pa gen ranbousman ki fèt.', refundable: 'ki ka ranbouse', reason: 'Rezon ranbousman an', submit: 'Voye demann ranbousman', empty: 'Pa gen finansman oswa demann ranbousman ki kalifye.', pending: 'An atant', approved: 'Apwouve', rejected: 'Rejte', reconciled: 'Rekonsilye', not_reconciled: 'Poko rekonsilye', partially_reconciled: 'Ranbousman pasyèl', requested_amount: 'Montan demann lan', refunded_amount: 'Montan ki ranbouse', remaining_amount: 'Montan ki rete' },
  fr: { title: 'Demandes de remboursement de crédit', help: 'Un administrateur examine les demandes. L’approbation ne déclenche pas de remboursement Stripe.', unavailable: 'Demandes indisponibles.', invalid: 'Choisissez un financement et indiquez une raison d’au moins 10 caractères.', failed: 'Impossible de soumettre la demande.', submitted: 'Demande soumise pour examen. Aucun remboursement n’a été effectué.', refundable: 'remboursables', reason: 'Motif du remboursement', submit: 'Soumettre la demande', empty: 'Aucun financement ou demande admissible.', pending: 'En attente', approved: 'Approuvée', rejected: 'Rejetée', reconciled: 'Rapprochée', not_reconciled: 'Non rapprochée', partially_reconciled: 'Partiellement remboursée', requested_amount: 'Montant demandé', refunded_amount: 'Montant remboursé', remaining_amount: 'Montant restant' },
  es: { title: 'Solicitudes de reembolso de crédito', help: 'Un administrador revisa las solicitudes. La aprobación no emite un reembolso de Stripe.', unavailable: 'Solicitudes no disponibles.', invalid: 'Elige una financiación e indica un motivo de al menos 10 caracteres.', failed: 'No se pudo enviar la solicitud.', submitted: 'Solicitud enviada para revisión. No se ha emitido un reembolso.', refundable: 'reembolsables', reason: 'Motivo del reembolso', submit: 'Enviar solicitud', empty: 'No hay financiación ni solicitudes elegibles.', pending: 'Pendiente', approved: 'Aprobada', rejected: 'Rechazada', reconciled: 'Conciliada', not_reconciled: 'Sin conciliar', partially_reconciled: 'Reembolso parcial', requested_amount: 'Solicitado', refunded_amount: 'Reembolsado', remaining_amount: 'Restante' },
  pt: { title: 'Pedidos de reembolso de crédito', help: 'Um administrador analisa os pedidos. A aprovação não emite um reembolso Stripe.', unavailable: 'Pedidos indisponíveis.', invalid: 'Escolha um financiamento e informe um motivo com pelo menos 10 caracteres.', failed: 'Não foi possível enviar o pedido.', submitted: 'Pedido enviado para análise. Nenhum reembolso foi emitido.', refundable: 'reembolsáveis', reason: 'Motivo do reembolso', submit: 'Enviar pedido', empty: 'Nenhum financiamento ou pedido elegível.', pending: 'Pendente', approved: 'Aprovado', rejected: 'Rejeitado', reconciled: 'Conciliado', not_reconciled: 'Não conciliado', partially_reconciled: 'Reembolso parcial', requested_amount: 'Solicitado', refunded_amount: 'Reembolsado', remaining_amount: 'Restante' },
};

export function CommercialRefundRequests({ accountId }: { accountId: string }) {
  const language = useLanguage();
  const t = labels[language as keyof typeof labels] ?? labels.ht;
  const [fundings, setFundings] = useState<Funding[]>([]);
  const [requests, setRequests] = useState<RefundRequest[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<keyof typeof labels.en | ''>('');
  async function load() {
    setLoading(true);
    const result = await supabase?.rpc('commercial_list_refund_requests', { p_account_id: accountId });
    if (result?.error || !result?.data) setMessage('unavailable');
    else { setFundings(result.data.fundings ?? []); setRequests(result.data.requests ?? []); }
    setLoading(false);
  }
  useEffect(() => { void load(); }, [accountId]);
  async function submit() {
    if (!selected || reason.trim().length < 10 || !supabase) { setMessage('invalid'); return; }
    setLoading(true);
    const result = await supabase.rpc('commercial_request_funding_refund', { p_account_id: accountId, p_funding_id: selected, p_reason: reason.trim() });
    setMessage(result.error ? 'failed' : 'submitted');
    setSelected(null); setReason(''); await load();
  }
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const status = (value: string) => t[value as keyof typeof t] ?? value;
  return <View style={{ padding: 18, marginVertical: 16, borderWidth: 1, borderColor: C.border, backgroundColor: C.white, borderRadius: 14, gap: 8 }}>
    <Text style={{ color: C.ink, fontFamily: F.semiBold, fontSize: 18 }}>{t.title}</Text>
    <Text style={{ color: C.muted, fontFamily: F.regular }}>{t.help}</Text>
    {loading && <ActivityIndicator color={C.primary} />}
    {message ? <Text accessibilityRole="alert" style={{ color: message === 'submitted' ? C.primary : C.danger }}>{t[message]}</Text> : null}
    {fundings.filter(f => f.remaining_cents > 0 && !requests.some(r => r.funding_id === f.id && ['pending','approved'].includes(r.status))).map(f => <Pressable accessibilityRole="button" key={f.id} onPress={() => setSelected(f.id)} style={{ paddingVertical: 10 }}>
      <Text style={{ color: C.ink }}>{f.created_at.slice(0,10)} · {money(f.remaining_cents)} {t.refundable} {selected === f.id ? '✓' : ''}</Text>
    </Pressable>)}
    {selected && <><TextInput accessibilityLabel={t.reason} value={reason} onChangeText={setReason} placeholder={t.reason} placeholderTextColor={C.muted} multiline maxLength={1000} style={{ color: C.ink, borderColor: C.border, borderWidth: 1, borderRadius: 10, padding: 10 }} /><Pressable accessibilityRole="button" onPress={() => void submit()} style={BusinessStyles.primaryButton}><Text style={BusinessStyles.primaryButtonText}>{t.submit}</Text></Pressable></>}
    {requests.map(r => {
      const amountsValid =
        typeof r.refunded_cents === 'number' &&
        typeof r.remaining_cents === 'number' &&
        Number.isSafeInteger(r.requested_cents) &&
        Number.isSafeInteger(r.refunded_cents) &&
        Number.isSafeInteger(r.remaining_cents) &&
        r.requested_cents > 0 &&
        r.refunded_cents >= 0 &&
        r.remaining_cents >= 0 &&
        r.refunded_cents + r.remaining_cents === r.requested_cents;

      return (
        <View key={r.id} style={{
          borderTopWidth: 1,
          borderColor: C.border,
          paddingVertical: 12,
          gap: 6,
        }}>
          <Text style={{ color: C.ink, fontFamily: F.semiBold }}>
            {status(r.status)} · {status(r.reconciliation_status)}
          </Text>
          <Text style={{ color: C.ink }}>
            {t.requested_amount}: {money(r.requested_cents)}
          </Text>
          {amountsValid &&
            r.refunded_cents !== undefined &&
            r.remaining_cents !== undefined && <>
            <Text style={{ color: C.ink }}>
              {t.refunded_amount}: {money(r.refunded_cents)}
            </Text>
            <Text style={{ color: C.ink }}>
              {t.remaining_amount}: {money(r.remaining_cents)}
            </Text>
          </>}
          {r.decision_note ? (
            <Text style={{ color: C.muted }}>{r.decision_note}</Text>
          ) : null}
        </View>
      );
    })}
    {!loading && fundings.length === 0 && requests.length === 0 && <Text style={{ color: C.muted }}>{t.empty}</Text>}
  </View>;
}
