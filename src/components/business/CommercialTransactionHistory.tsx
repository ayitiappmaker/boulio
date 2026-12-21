import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '@/lib/i18n';
import { formatCommercialCredit } from '@/lib/commercialFunding';
import { getCommercialTransactionHistory } from '@/lib/commercialTransactionHistory';
import type { CommercialTransactionHistoryRow, TransactionHistoryCursor } from '@/lib/commercialTransactionHistoryPage';
import { BusinessColors as C, BusinessFonts as F } from './businessTheme';

const copy = {
  en: { title: 'Transactions', reference: 'Reference', date: 'Date and time', operator: 'Operator', product: 'Service / product', recipient: 'Recipient', amount: 'Selling amount', status: 'Status', empty: 'No transactions yet.', error: 'Transaction history is unavailable.', retry: 'Retry', previous: 'Previous', next: 'Next', page: 'Page' },
  ht: { title: 'Tranzaksyon', reference: 'Referans', date: 'Dat ak lè', operator: 'Operatè', product: 'Sèvis / pwodwi', recipient: 'Moun k ap resevwa', amount: 'Montan vant', status: 'Estati', empty: 'Pa gen tranzaksyon ankò.', error: 'Istwa tranzaksyon yo pa disponib.', retry: 'Eseye ankò', previous: 'Anvan', next: 'Apre', page: 'Paj' },
  fr: { title: 'Transactions', reference: 'Référence', date: 'Date et heure', operator: 'Opérateur', product: 'Service / produit', recipient: 'Destinataire', amount: 'Montant de vente', status: 'Statut', empty: 'Aucune transaction pour le moment.', error: 'Historique des transactions indisponible.', retry: 'Réessayer', previous: 'Précédent', next: 'Suivant', page: 'Page' },
  es: { title: 'Transacciones', reference: 'Referencia', date: 'Fecha y hora', operator: 'Operador', product: 'Servicio / producto', recipient: 'Destinatario', amount: 'Importe de venta', status: 'Estado', empty: 'Aún no hay transacciones.', error: 'Historial de transacciones no disponible.', retry: 'Reintentar', previous: 'Anterior', next: 'Siguiente', page: 'Página' },
  pt: { title: 'Transações', reference: 'Referência', date: 'Data e hora', operator: 'Operadora', product: 'Serviço / produto', recipient: 'Destinatário', amount: 'Valor da venda', status: 'Status', empty: 'Ainda não há transações.', error: 'Histórico de transações indisponível.', retry: 'Tentar novamente', previous: 'Anterior', next: 'Próximo', page: 'Página' },
};

const statusCopy: Record<string, Record<string, string>> = {
  en: { reserved: 'Reserved', processing: 'Processing', completed: 'Completed', failed: 'Failed', unresolved: 'Needs review' },
  ht: { reserved: 'Rezève', processing: 'An tretman', completed: 'Fini', failed: 'Echwe', unresolved: 'Bezwen revizyon' },
  fr: { reserved: 'Réservée', processing: 'En cours', completed: 'Terminée', failed: 'Échouée', unresolved: 'À vérifier' },
  es: { reserved: 'Reservada', processing: 'En proceso', completed: 'Completada', failed: 'Fallida', unresolved: 'Requiere revisión' },
  pt: { reserved: 'Reservada', processing: 'Em andamento', completed: 'Concluída', failed: 'Falhou', unresolved: 'Requer revisão' },
};

export function CommercialTransactionHistory({ accountId }: { accountId: string }) {
  const language = useLanguage();
  const locale = language in copy ? language as keyof typeof copy : 'ht';
  const d = copy[locale];
  const [cursors, setCursors] = useState<(TransactionHistoryCursor | null)[]>([null]);
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<CommercialTransactionHistoryRow[]>([]);
  const [nextCursor, setNextCursor] = useState<TransactionHistoryCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async (cursor: TransactionHistoryCursor | null) => {
    setLoading(true);
    setError(false);
    try {
      const result = await getCommercialTransactionHistory(accountId, cursor);
      setRows(result.items);
      setNextCursor(result.nextCursor);
    } catch {
      setRows([]);
      setNextCursor(null);
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => { void load(cursors[page]); }, [load, cursors, page]);

  const changePage = (direction: -1 | 1) => {
    if (direction === 1 && nextCursor) {
      setCursors(previous => [...previous.slice(0, page + 1), nextCursor]);
      setPage(page + 1);
    } else if (direction === -1 && page > 0) {
      setPage(page - 1);
    }
  };

  return <View style={styles.container}>
    <Text style={styles.title}>{d.title}</Text>
    {loading ? <ActivityIndicator accessibilityLabel={d.title} color={C.primary} /> : null}
    {!loading && error ? <View style={styles.message}><Text style={styles.muted}>{d.error}</Text><Pressable onPress={() => void load(cursors[page])} accessibilityRole="button" style={styles.button}><Text style={styles.buttonText}>{d.retry}</Text></Pressable></View> : null}
    {!loading && !error && rows.length === 0 ? <Text style={styles.muted}>{d.empty}</Text> : null}
    {!loading && !error && rows.map(row => <View key={row.transaction_id} style={styles.card}>
      <Text style={styles.reference}>{d.reference}: {row.transaction_id}</Text>
      <View style={styles.fields}>
        {([
          [d.date, new Date(row.created_at).toLocaleString(locale)],
          [d.operator, row.carrier],
          [d.product, row.product_name],
          [d.recipient, row.recipient_phone_masked],
          [d.amount, formatCommercialCredit(row.selling_cents)],
          [d.status, statusCopy[locale][row.status] ?? row.status],
        ] as [string, string][]).map(([label, value]) => <View key={label} style={styles.field}><Text style={styles.fieldLabel}>{label}</Text><Text style={styles.fieldValue}>{value}</Text></View>)}
      </View>
    </View>)}
    {!loading && !error && (page > 0 || nextCursor) ? <View style={styles.pagination}>
      <Pressable onPress={() => changePage(-1)} disabled={page === 0} accessibilityRole="button" style={[styles.button, page === 0 && styles.disabled]}><Text style={styles.buttonText}>{d.previous}</Text></Pressable>
      <Text style={styles.muted}>{d.page} {page + 1}</Text>
      <Pressable onPress={() => changePage(1)} disabled={!nextCursor} accessibilityRole="button" style={[styles.button, !nextCursor && styles.disabled]}><Text style={styles.buttonText}>{d.next}</Text></Pressable>
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingVertical: 24, gap: 18 },
  title: { color: C.ink, fontFamily: F.semiBold, fontSize: 28 },
  muted: { color: C.muted, fontFamily: F.regular, fontSize: 15 },
  message: { gap: 12, alignItems: 'flex-start' },
  card: { backgroundColor: C.white, borderColor: C.border, borderWidth: 1, borderRadius: 16, padding: 18, gap: 16 },
  reference: { color: C.ink, fontFamily: F.medium, fontSize: 14 },
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  field: { minWidth: 145, flexGrow: 1, flexBasis: 180, gap: 4 },
  fieldLabel: { color: C.muted, fontFamily: F.regular, fontSize: 13 },
  fieldValue: { color: C.ink, fontFamily: F.medium, fontSize: 15 },
  pagination: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 },
  button: { backgroundColor: C.primary, borderRadius: 100, paddingHorizontal: 18, paddingVertical: 11 },
  buttonText: { color: C.white, fontFamily: F.medium, fontSize: 14 },
  disabled: { opacity: 0.5 },
});
