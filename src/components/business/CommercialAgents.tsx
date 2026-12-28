import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLanguage } from '@/lib/i18n';
import { getCommercialAgents, setCommercialAgentStatus, setCommercialAgentCountry } from '@/lib/commercial';
import type { CommercialAgent } from '@/lib/commercial';
import { createAgentInvitation } from '@/lib/commercialAgentInvitations';
import type { CommercialAgentCountry } from '@/lib/commercialAgentCountry';
import { CommercialAgentCountrySelector } from './CommercialAgentCountrySelector';
import { CommercialAgentExchangeRate } from './CommercialAgentExchangeRate';
import { getCommercialAgentWalletBalances } from '@/lib/commercialAgentWallets';
import type { CommercialAgentWalletBalance } from '@/lib/commercialAgentWallets';
import { getCommercialWalletBalance, formatCommercialCredit } from '@/lib/commercialFunding';
import type { CommercialWalletBalance } from '@/lib/commercialFunding';
import { CommercialAgentCreditTransfer } from './CommercialAgentCreditTransfer';
import { readPendingAgentCredit } from '@/lib/commercialAgentCreditRecovery';
import { BusinessColors as C, BusinessFonts as F } from './businessTheme';

const copy = {
  en: { title: 'Agents', total: 'Total agents', active: 'Active', pending: 'Pending', suspended: 'Suspended', created: 'Created', empty: 'No agents yet.', error: 'Agents could not be loaded.', retry: 'Retry', previous: 'Previous', next: 'Next', page: 'Page', invite: 'Invite an agent', name: 'Agent name', email: 'Email address', send: 'Send invitation', cancel: 'Cancel', sent: 'SMTP accepted the invitation email. Inbox delivery is not confirmed.', failed: 'Email was not accepted. You can retry this address.', unknown: 'Email delivery is uncertain. Wait for the invitation to expire before sending another.', invalid: 'Enter a name and valid email.', invitation: 'Invitations', sending: 'Sending', invited: 'Invited', deliveryFailed: 'Delivery failed', deliveryUnknown: 'Delivery uncertain', expires: 'Expires' },
  ht: { title: 'Ajan', total: 'Tout ajan', active: 'Aktif', pending: 'Annatant', suspended: 'Sispann', created: 'Dat kreyasyon', empty: 'Pa gen ajan ankò.', error: 'Pa kapab chaje ajan yo.', retry: 'Eseye ankò', previous: 'Anvan', next: 'Apre', page: 'Paj', invite: 'Envite yon ajan', name: 'Non ajan', email: 'Adrès imèl', send: 'Voye envitasyon', cancel: 'Anile', sent: 'SMTP aksepte imèl envitasyon an. Livrezon nan bwat resepsyon an pa konfime.', failed: 'Imèl la pa aksepte. Ou ka eseye adrès sa a ankò.', unknown: 'Livrezon imèl la pa sèten. Tann envitasyon an ekspire anvan ou voye yon lòt.', invalid: 'Antre yon non ak yon imèl ki valab.', invitation: 'Envitasyon', sending: 'Ap voye', invited: 'Envite', deliveryFailed: 'Livrezon echwe', deliveryUnknown: 'Livrezon pa sèten', expires: 'Ekspire' },
  fr: { title: 'Agents', total: 'Total des agents', active: 'Actifs', pending: 'En attente', suspended: 'Suspendus', created: 'Créé le', empty: 'Aucun agent pour le moment.', error: 'Impossible de charger les agents.', retry: 'Réessayer', previous: 'Précédent', next: 'Suivant', page: 'Page', invite: 'Inviter un agent', name: 'Nom de l’agent', email: 'Adresse e-mail', send: 'Envoyer l’invitation', cancel: 'Annuler', sent: 'SMTP a accepté l’e-mail. Sa réception n’est pas confirmée.', failed: 'L’e-mail a été refusé. Vous pouvez réessayer.', unknown: 'Livraison incertaine. Attendez l’expiration avant un nouvel envoi.', invalid: 'Saisissez un nom et un e-mail valides.', invitation: 'Invitations', sending: 'Envoi', invited: 'Invité', deliveryFailed: 'Échec de livraison', deliveryUnknown: 'Livraison incertaine', expires: 'Expire le' },
  es: { title: 'Agentes', total: 'Total de agentes', active: 'Activos', pending: 'Pendientes', suspended: 'Suspendidos', created: 'Creado', empty: 'Aún no hay agentes.', error: 'No se pudieron cargar los agentes.', retry: 'Reintentar', previous: 'Anterior', next: 'Siguiente', page: 'Página', invite: 'Invitar a un agente', name: 'Nombre del agente', email: 'Correo electrónico', send: 'Enviar invitación', cancel: 'Cancelar', sent: 'SMTP aceptó el correo. La entrega no está confirmada.', failed: 'El correo fue rechazado. Puedes reintentar.', unknown: 'Entrega incierta. Espera a que venza la invitación.', invalid: 'Introduce un nombre y correo válidos.', invitation: 'Invitaciones', sending: 'Enviando', invited: 'Invitado', deliveryFailed: 'Entrega fallida', deliveryUnknown: 'Entrega incierta', expires: 'Vence' },
  pt: { title: 'Agentes', total: 'Total de agentes', active: 'Ativos', pending: 'Pendentes', suspended: 'Suspensos', created: 'Criado em', empty: 'Ainda não há agentes.', error: 'Não foi possível carregar os agentes.', retry: 'Tentar novamente', previous: 'Anterior', next: 'Próximo', page: 'Página', invite: 'Convidar agente', name: 'Nome do agente', email: 'E-mail', send: 'Enviar convite', cancel: 'Cancelar', sent: 'O SMTP aceitou o e-mail. A entrega não está confirmada.', failed: 'O e-mail foi recusado. Você pode tentar novamente.', unknown: 'Entrega incerta. Aguarde o convite expirar.', invalid: 'Informe um nome e e-mail válidos.', invitation: 'Convites', sending: 'Enviando', invited: 'Convidado', deliveryFailed: 'Falha na entrega', deliveryUnknown: 'Entrega incerta', expires: 'Expira' },
};

const lifecycleCopy = {
  en: { activate: 'Activate', suspend: 'Suspend', reactivate: 'Reactivate', updated: 'Agent status updated.', failed: 'Could not update agent status.' },
  ht: { activate: 'Aktive', suspend: 'Sispann', reactivate: 'Reaktive', updated: 'Estati ajan an mete ajou.', failed: 'Pa kapab mete estati ajan an ajou.' },
  fr: { activate: 'Activer', suspend: 'Suspendre', reactivate: 'Réactiver', updated: 'Statut de l’agent mis à jour.', failed: 'Impossible de modifier le statut.' },
  es: { activate: 'Activar', suspend: 'Suspender', reactivate: 'Reactivar', updated: 'Estado del agente actualizado.', failed: 'No se pudo actualizar el estado.' },
  pt: { activate: 'Ativar', suspend: 'Suspender', reactivate: 'Reativar', updated: 'Estado do agente atualizado.', failed: 'Não foi possível atualizar o estado.' },
};

const countryCopy = {
  en: { edit: 'Change country', save: 'Save', updated: 'Agent country updated.', failed: 'Could not update agent country.' },
  ht: { edit: 'Chanje peyi', save: 'Anrejistre', updated: 'Peyi ajan an mete ajou.', failed: 'Pa kapab mete peyi ajan an ajou.' },
  fr: { edit: 'Changer le pays', save: 'Enregistrer', updated: 'Pays de l’agent mis à jour.', failed: 'Impossible de modifier le pays.' },
  es: { edit: 'Cambiar país', save: 'Guardar', updated: 'País del agente actualizado.', failed: 'No se pudo actualizar el país.' },
  pt: { edit: 'Alterar país', save: 'Salvar', updated: 'País do agente atualizado.', failed: 'Não foi possível atualizar o país.' },
};

const walletCopy = {
  en: { operator: 'Operator balance', available: 'Available credit', reserved: 'Reserved credit', deficit: 'Outstanding deficit' },
  ht: { operator: 'Balans operatè', available: 'Kredi disponib', reserved: 'Kredi rezève', deficit: 'Defisi' },
  fr: { operator: 'Solde opérateur', available: 'Crédit disponible', reserved: 'Crédit réservé', deficit: 'Déficit' },
  es: { operator: 'Saldo del operador', available: 'Crédito disponible', reserved: 'Crédito reservado', deficit: 'Déficit pendiente' },
  pt: { operator: 'Saldo do operador', available: 'Crédito disponível', reserved: 'Crédito reservado', deficit: 'Déficit pendente' },
};

type AgentPage = Awaited<ReturnType<typeof getCommercialAgents>> & {
  operatorWallet: CommercialWalletBalance;
  agentWallets: CommercialAgentWalletBalance[];
};

export function CommercialAgents({ accountId }: { accountId: string }) {
  const language = useLanguage();
  const locale = language in copy ? language as keyof typeof copy : 'ht';
  const d = copy[locale];
  const lifecycle = lifecycleCopy[locale];
  const wallet = walletCopy[locale];
  const countryText = countryCopy[locale];
  const [editingCountry, setEditingCountry] = useState<string | null>(null);
  const [draftCountry, setDraftCountry] = useState<CommercialAgentCountry>('US');
  const [updatingAgent, setUpdatingAgent] = useState<string | null>(null);
  const [transferringAgent, setTransferringAgent] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<AgentPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState<CommercialAgentCountry>('US');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const agents = await getCommercialAgents(accountId, page);
      const [operatorWallet, agentWallets] = await Promise.all([
        getCommercialWalletBalance(accountId),
        getCommercialAgentWalletBalances(
          accountId, agents.items.map(agent => agent.id)
        ),
      ]);
      if (operatorWallet.membership_role !== 'owner') {
        throw new Error('COMMERCIAL_ACCESS_DENIED');
      }
      setResult({ ...agents, operatorWallet, agentWallets });
    }
    catch { setResult(null); setError(true); }
    finally { setLoading(false); }
  }, [accountId, page]);
  useEffect(() => { void load(); }, [load]);

  const statusLabel = (status: CommercialAgent['status']) => d[status];

  const lifecycleBlocked = (agentId: string): boolean => {
    try {
      return readPendingAgentCredit(accountId, agentId) !== null;
    } catch {
      return true;
    }
  };

  const updateAgent = async (agent: CommercialAgent) => {
    if (
      updatingAgent ||
      submitting ||
      transferringAgent ||
      lifecycleBlocked(agent.id)
    ) return;

    const target = agent.status === 'active' ? 'suspended' : 'active';
    setUpdatingAgent(agent.id);
    setNotice('');

    try {
      await setCommercialAgentStatus(accountId, agent.id, target);
      setNotice(lifecycle.updated);
    } catch {
      setNotice(lifecycle.failed);
    } finally {
      await load();
      setUpdatingAgent(null);
    }
  };

  const saveAgentCountry = async (agent: CommercialAgent) => {
    if (
      updatingAgent ||
      submitting ||
      transferringAgent ||
      lifecycleBlocked(agent.id) ||
      editingCountry !== agent.id ||
      draftCountry === agent.country
    ) return;

    setUpdatingAgent(agent.id);
    setNotice('');

    try {
      await setCommercialAgentCountry(accountId, agent.id, draftCountry);
      setEditingCountry(null);
      setNotice(countryText.updated);
    } catch {
      setNotice(countryText.failed);
    } finally {
      await load();
      setUpdatingAgent(null);
    }
  };

  const submit = async () => {
    if (submitting || updatingAgent || transferringAgent) return;
    if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setNotice(d.invalid); return; }
    setSubmitting(true); setNotice('');
    try {
      await createAgentInvitation(accountId, name.trim(), email.trim().toLowerCase(), country);
      setNotice(d.sent); setFormOpen(false); setName(''); setEmail(''); setCountry('US');
    } catch (failure) {
      setNotice(failure instanceof Error && failure.message === 'DELIVERY_UNKNOWN' ? d.unknown
        : failure instanceof Error && failure.message === 'DELIVERY_FAILED' ? d.failed : d.error);
    } finally { setSubmitting(false); void load(); }
  };

  return <View style={s.container}>
    <Text style={s.title}>{d.title}</Text>
    <Pressable accessibilityRole="button" onPress={() => { setFormOpen(!formOpen); setNotice(''); }} style={s.button}><Text style={s.buttonText}>{formOpen ? d.cancel : d.invite}</Text></Pressable>
    {formOpen && <View style={s.agentCard}>
      <Text style={s.muted}>{d.name}</Text><TextInput accessibilityLabel={d.name} value={name} onChangeText={setName} editable={!submitting} style={s.input} />
      <Text style={s.muted}>{d.email}</Text><TextInput accessibilityLabel={d.email} value={email} onChangeText={setEmail} editable={!submitting} autoCapitalize="none" keyboardType="email-address" style={s.input} />
      <CommercialAgentCountrySelector
        value={country}
        onChange={setCountry}
        disabled={submitting}
      />
      <Pressable accessibilityRole="button" disabled={submitting} onPress={() => void submit()} style={[s.button, submitting && s.disabled]}><Text style={s.buttonText}>{d.send}</Text></Pressable>
    </View>}
    {!!notice && <Text accessibilityRole="alert" style={s.muted}>{notice}</Text>}
    {loading && <ActivityIndicator accessibilityLabel={d.title} color={C.primary} />}
    {!loading && error && <View style={s.message}>
      <Text accessibilityRole="alert" style={s.muted}>{d.error}</Text>
      <Pressable accessibilityRole="button" onPress={() => void load()} style={s.button}><Text style={s.buttonText}>{d.retry}</Text></Pressable>
    </View>}
    {!loading && result && <>
      <View style={s.agentCard}>
        <Text style={s.name}>{wallet.operator}</Text>
        <Text style={s.countValue}>
          {formatCommercialCredit(result.operatorWallet.available_cents)}
        </Text>
        <Text style={s.muted}>{wallet.available}</Text>
      </View>
      <View style={s.counts}>
        {([[d.total, result.total + result.pendingInvitationCount], [d.active, result.active], [d.pending, result.pending + result.pendingInvitationCount], [d.suspended, result.suspended]] as const).map(([label, value]) =>
          <View key={label} style={s.countCard}><Text style={s.muted}>{label}</Text><Text style={s.countValue}>{value}</Text></View>)}
      </View>
      {result.items.length === 0 && <Text style={s.muted}>{d.empty}</Text>}
      {result.items.map(agent => {
        const balance = result.agentWallets.find(
          item => item.agent_id === agent.id
        )!;
        return <View key={agent.id} style={s.agentCard}>
        <Text style={s.name}>{agent.display_name}</Text>
        <Text style={s.muted}>{statusLabel(agent.status)}</Text>
          <Text style={s.muted}>{agent.country} · {agent.operating_currency}</Text>
          {editingCountry === agent.id ? (
            <View style={{ gap: 8 }}>
              <CommercialAgentCountrySelector
                value={draftCountry}
                onChange={setDraftCountry}
                disabled={updatingAgent !== null || submitting || transferringAgent !== null}
              />
              <View style={s.counts}>
                <Pressable
                  accessibilityRole="button"
                  disabled={updatingAgent !== null || submitting || transferringAgent !== null || lifecycleBlocked(agent.id) || draftCountry === agent.country}
                  onPress={() => void saveAgentCountry(agent)}
                  style={[s.button, (updatingAgent !== null || submitting || transferringAgent !== null || lifecycleBlocked(agent.id) || draftCountry === agent.country) && s.disabled]}
                >
                  <Text style={s.buttonText}>{countryText.save}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={updatingAgent !== null}
                  onPress={() => setEditingCountry(null)}
                  style={[s.button, updatingAgent !== null && s.disabled]}
                >
                  <Text style={s.buttonText}>{d.cancel}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              disabled={updatingAgent !== null || submitting || transferringAgent !== null || lifecycleBlocked(agent.id)}
              onPress={() => {
                setDraftCountry(agent.country);
                setEditingCountry(agent.id);
                setNotice('');
              }}
              style={[s.button, s.lifecycleButton, (updatingAgent !== null || submitting || transferringAgent !== null || lifecycleBlocked(agent.id)) && s.disabled]}
            >
              <Text style={s.buttonText}>{countryText.edit}</Text>
            </Pressable>
          )}
          <View style={s.counts}>
            <View style={s.countCard}>
              <Text style={s.muted}>{wallet.available}</Text>
              <Text style={s.countValue}>
                {formatCommercialCredit(balance.available_cents)}
              </Text>
            </View>
            {balance.reserved_cents > 0 && (
              <View style={s.countCard}>
                <Text style={s.muted}>{wallet.reserved}</Text>
                <Text style={s.countValue}>
                  {formatCommercialCredit(balance.reserved_cents)}
                </Text>
              </View>
            )}
          </View>
          {agent.operating_currency !== 'USD' && (
            <CommercialAgentExchangeRate
              key={`${accountId}:${agent.id}:${agent.operating_currency}`}
              accountId={accountId}
              agentId={agent.id}
              currency={agent.operating_currency}
              disabled={
                submitting ||
                updatingAgent !== null ||
                transferringAgent !== null ||
                editingCountry !== null ||
                lifecycleBlocked(agent.id)
              }
              onBusyChange={busy => {
                setUpdatingAgent(current =>
                  busy ? agent.id : current === agent.id ? null : current
                );
              }}
            />
          )}

          <CommercialAgentCreditTransfer
            key={`${accountId}:${agent.id}`}
            accountId={accountId}
            agentId={agent.id}
            agentStatus={agent.status}
            operatorAvailableCents={result.operatorWallet.available_cents}
            operatorDeficitCents={result.operatorWallet.deficit_cents}
            balance={balance}
            disabled={
              submitting ||
              updatingAgent !== null ||
              (transferringAgent !== null && transferringAgent !== agent.id)
            }
            onBusyChange={busy => {
              setTransferringAgent(current =>
                busy ? agent.id : current === agent.id ? null : current
              );
            }}
            onComplete={async message => {
              setNotice(message);
              await load();
            }}
          />
          {balance.deficit_cents > 0 &&
            <Text style={s.deficit}>
              {wallet.deficit}: {formatCommercialCredit(balance.deficit_cents)}
            </Text>
          }
        <Text style={s.muted}>{d.created}: {new Date(agent.created_at).toLocaleDateString(locale)}</Text>
        <Pressable
          accessibilityRole="button"
          disabled={
            updatingAgent !== null ||
            submitting ||
            transferringAgent !== null ||
            lifecycleBlocked(agent.id)
          }
          onPress={() => void updateAgent(agent)}
          style={[
            s.button,
            s.lifecycleButton,
            agent.status === 'active' && s.suspendButton,
            (
              updatingAgent !== null ||
              submitting ||
              transferringAgent !== null ||
              lifecycleBlocked(agent.id)
            ) && s.disabled,
          ]}
        >
          {updatingAgent === agent.id
            ? <ActivityIndicator color={C.white} />
            : <Text style={s.buttonText}>
                {agent.status === 'pending' ? lifecycle.activate
                  : agent.status === 'active' ? lifecycle.suspend
                  : lifecycle.reactivate}
              </Text>}
        </Pressable>
      </View>;
      })}
      {result.invitations.map(invitation => <View key={invitation.id} style={s.agentCard}>
        <Text style={s.name}>{invitation.display_name}</Text>
        <Text style={s.muted}>{invitation.recipient_email}</Text>
        <Text style={s.muted}>{invitation.country} · {invitation.operating_currency}</Text>
        <Text style={s.muted}>{d.invitation}: {invitation.delivery_status === 'sent' ? d.invited : invitation.delivery_status === 'sending' ? d.sending : invitation.delivery_status === 'unknown' ? d.deliveryUnknown : d.deliveryFailed}</Text>
        <Text style={s.muted}>{d.expires}: {new Date(invitation.expires_at).toLocaleDateString(locale)}</Text>
      </View>)}
      {(page > 0 || (page + 1) * 25 < result.total) && <View style={s.pagination}>
        <Pressable accessibilityRole="button" disabled={page === 0 || transferringAgent !== null} onPress={() => setPage(page - 1)} style={[s.button, page === 0 && s.disabled]}><Text style={s.buttonText}>{d.previous}</Text></Pressable>
        <Text style={s.muted}>{d.page} {page + 1}</Text>
        <Pressable accessibilityRole="button" disabled={(page + 1) * 25 >= result.total || transferringAgent !== null} onPress={() => setPage(page + 1)} style={[s.button, (page + 1) * 25 >= result.total && s.disabled]}><Text style={s.buttonText}>{d.next}</Text></Pressable>
      </View>}
    </>}
  </View>;
}

const s = StyleSheet.create({
  container: { flex: 1, paddingVertical: 24, gap: 18 },
  title: { color: C.ink, fontFamily: F.semiBold, fontSize: 28 },
  muted: { color: C.muted, fontFamily: F.regular, fontSize: 15 },
  message: { gap: 12, alignItems: 'flex-start' },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  countCard: { flexGrow: 1, flexBasis: 145, backgroundColor: C.white, borderColor: C.border, borderWidth: 1, borderRadius: 16, padding: 16, gap: 6 },
  countValue: { color: C.ink, fontFamily: F.semiBold, fontSize: 24 },
  agentCard: { backgroundColor: C.white, borderColor: C.border, borderWidth: 1, borderRadius: 16, padding: 18, gap: 6 },
  name: { color: C.ink, fontFamily: F.medium, fontSize: 17 },
  pagination: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 },
  button: { backgroundColor: C.primary, borderRadius: 100, paddingHorizontal: 18, paddingVertical: 11 },
  buttonText: { color: C.white, fontFamily: F.medium, fontSize: 14 },
  lifecycleButton: { alignSelf: 'flex-start', marginTop: 8 },
  suspendButton: { backgroundColor: '#B91C1C' },
  deficit: { color: '#B91C1C', fontFamily: F.medium, fontSize: 14 },
  disabled: { opacity: 0.5 },
  input: { minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 12, color: C.ink },
});
