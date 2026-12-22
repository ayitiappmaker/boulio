import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '@/lib/i18n';
import { getCommercialAgents } from '@/lib/commercial';
import type { CommercialAgent } from '@/lib/commercial';
import { BusinessColors as C, BusinessFonts as F } from './businessTheme';

const copy = {
  en: { title: 'Agents', total: 'Total agents', active: 'Active', pending: 'Pending', suspended: 'Suspended', created: 'Created', empty: 'No agents yet.', error: 'Agents could not be loaded.', retry: 'Retry', previous: 'Previous', next: 'Next', page: 'Page' },
  ht: { title: 'Ajan', total: 'Tout ajan', active: 'Aktif', pending: 'Annatant', suspended: 'Sispann', created: 'Dat kreyasyon', empty: 'Pa gen ajan ankò.', error: 'Pa kapab chaje ajan yo.', retry: 'Eseye ankò', previous: 'Anvan', next: 'Apre', page: 'Paj' },
  fr: { title: 'Agents', total: 'Total des agents', active: 'Actifs', pending: 'En attente', suspended: 'Suspendus', created: 'Créé le', empty: 'Aucun agent pour le moment.', error: 'Impossible de charger les agents.', retry: 'Réessayer', previous: 'Précédent', next: 'Suivant', page: 'Page' },
  es: { title: 'Agentes', total: 'Total de agentes', active: 'Activos', pending: 'Pendientes', suspended: 'Suspendidos', created: 'Creado', empty: 'Aún no hay agentes.', error: 'No se pudieron cargar los agentes.', retry: 'Reintentar', previous: 'Anterior', next: 'Siguiente', page: 'Página' },
  pt: { title: 'Agentes', total: 'Total de agentes', active: 'Ativos', pending: 'Pendentes', suspended: 'Suspensos', created: 'Criado em', empty: 'Ainda não há agentes.', error: 'Não foi possível carregar os agentes.', retry: 'Tentar novamente', previous: 'Anterior', next: 'Próximo', page: 'Página' },
};

type AgentPage = Awaited<ReturnType<typeof getCommercialAgents>>;

export function CommercialAgents({ accountId }: { accountId: string }) {
  const language = useLanguage();
  const locale = language in copy ? language as keyof typeof copy : 'ht';
  const d = copy[locale];
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<AgentPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try { setResult(await getCommercialAgents(accountId, page)); }
    catch { setResult(null); setError(true); }
    finally { setLoading(false); }
  }, [accountId, page]);
  useEffect(() => { void load(); }, [load]);

  const statusLabel = (status: CommercialAgent['status']) => d[status];

  return <View style={s.container}>
    <Text style={s.title}>{d.title}</Text>
    {loading && <ActivityIndicator accessibilityLabel={d.title} color={C.primary} />}
    {!loading && error && <View style={s.message}>
      <Text accessibilityRole="alert" style={s.muted}>{d.error}</Text>
      <Pressable accessibilityRole="button" onPress={() => void load()} style={s.button}><Text style={s.buttonText}>{d.retry}</Text></Pressable>
    </View>}
    {!loading && result && <>
      <View style={s.counts}>
        {([[d.total, result.total], [d.active, result.active], [d.pending, result.pending], [d.suspended, result.suspended]] as const).map(([label, value]) =>
          <View key={label} style={s.countCard}><Text style={s.muted}>{label}</Text><Text style={s.countValue}>{value}</Text></View>)}
      </View>
      {result.items.length === 0 && <Text style={s.muted}>{d.empty}</Text>}
      {result.items.map(agent => <View key={agent.id} style={s.agentCard}>
        <Text style={s.name}>{agent.display_name}</Text>
        <Text style={s.muted}>{statusLabel(agent.status)}</Text>
        <Text style={s.muted}>{d.created}: {new Date(agent.created_at).toLocaleDateString(locale)}</Text>
      </View>)}
      {(page > 0 || (page + 1) * 25 < result.total) && <View style={s.pagination}>
        <Pressable accessibilityRole="button" disabled={page === 0} onPress={() => setPage(page - 1)} style={[s.button, page === 0 && s.disabled]}><Text style={s.buttonText}>{d.previous}</Text></Pressable>
        <Text style={s.muted}>{d.page} {page + 1}</Text>
        <Pressable accessibilityRole="button" disabled={(page + 1) * 25 >= result.total} onPress={() => setPage(page + 1)} style={[s.button, (page + 1) * 25 >= result.total && s.disabled]}><Text style={s.buttonText}>{d.next}</Text></Pressable>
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
  disabled: { opacity: 0.5 },
});
