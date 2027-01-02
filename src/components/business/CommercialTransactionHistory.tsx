import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  getCommercialReceipt,
  getCommercialReceiptProductLabel,
  type CommercialReceipt,
} from '@/lib/commercialReceipt';
import { printCommercialReceipt, type ReceiptPaperWidth } from '@/lib/commercialReceiptPrint';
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

const receiptCopy = {
  en: { view: 'View receipt', title: 'Receipt', close: 'Close', error: 'Receipt unavailable.', total: 'Total' },
  ht: { view: 'Gade resi', title: 'Resi', close: 'Fèmen', error: 'Resi a pa disponib.', total: 'Total' },
  fr: { view: 'Voir le reçu', title: 'Reçu', close: 'Fermer', error: 'Reçu indisponible.', total: 'Total' },
  es: { view: 'Ver recibo', title: 'Recibo', close: 'Cerrar', error: 'Recibo no disponible.', total: 'Total' },
  pt: { view: 'Ver recibo', title: 'Recibo', close: 'Fechar', error: 'Recibo indisponível.', total: 'Total' },
};

const printCopy = {
  en: { print: 'Print receipt', paper: 'Paper width', error: 'Unable to open printing.' },
  ht: { print: 'Enprime resi', paper: 'Lajè papye', error: 'Enpresyon pa disponib.' },
  fr: { print: 'Imprimer le reçu', paper: 'Largeur du papier', error: 'Impression indisponible.' },
  es: { print: 'Imprimir recibo', paper: 'Ancho del papel', error: 'Impresión no disponible.' },
  pt: { print: 'Imprimir recibo', paper: 'Largura do papel', error: 'Impressão indisponível.' },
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
  const r = receiptCopy[locale];
  const pr = printCopy[locale];
  const [paperWidth, setPaperWidth] = useState<ReceiptPaperWidth>(58);
  const [printError, setPrintError] = useState(false);
  const [receipt, setReceipt] = useState<CommercialReceipt | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState(false);

  const printReceipt = () => {
    if (!receipt) return;
    setPrintError(false);

    try {
      printCommercialReceipt(receipt, paperWidth, {
        title: r.title,
        reference: d.reference,
        date: d.date,
        operator: d.operator,
        product: d.product,
        recipient: d.recipient,
        status: d.status,
        completed: statusCopy[locale].completed,
        total: r.total,
      }, locale);
    } catch {
      setPrintError(true);
    }
  };

  const openReceipt = async (transactionId: string) => {
    if (receiptLoading) return;
    setReceipt(null);
    setReceiptError(false);
    setPrintError(false);
    setReceiptLoading(true);
    setReceiptOpen(true);

    try {
      setReceipt(await getCommercialReceipt(accountId, transactionId));
    } catch {
      setReceiptError(true);
    } finally {
      setReceiptLoading(false);
    }
  };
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
    <Modal
      visible={receiptOpen}
      transparent
      animationType="fade"
      onRequestClose={() => setReceiptOpen(false)}
    >
      <View style={styles.receiptOverlay}>
        <View style={styles.receiptPanel}>
          <Text style={styles.title}>{r.title}</Text>
          {receiptLoading ? <ActivityIndicator color={C.primary} /> : null}
          {receiptError ? <Text style={styles.muted}>{r.error}</Text> : null}
          {!receiptLoading && receipt ? (
            <ScrollView>
              <Text style={styles.receiptBusiness}>{receipt.business_name}</Text>
              {([
                [d.reference, String(receipt.transaction_reference)],
                [d.date, new Date(receipt.completed_at).toLocaleString(locale)],
                [d.operator, receipt.carrier],
                [d.product, getCommercialReceiptProductLabel(receipt, locale)],
                [d.recipient, receipt.recipient_phone],
                [d.status, statusCopy[locale].completed],
              ] as [string, string][]).map(([label, value]) => (
                <View key={label} style={styles.receiptField}>
                  <Text style={styles.fieldLabel}>{label}</Text>
                  <Text style={styles.fieldValue}>{value}</Text>
                </View>
              ))}
              <View style={styles.receiptTotal}>
                <Text style={styles.fieldLabel}>{r.total}</Text>
                <Text style={styles.receiptAmount}>
                  {receipt.currency} {receipt.selling_amount.toFixed(2)}
                </Text>
              </View>
            </ScrollView>
          ) : null}
          {!receiptLoading && receipt ? (
            <View style={{ gap: 10 }}>
              <Text style={styles.fieldLabel}>{pr.paper}</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {([58, 80] as const).map(width => (
                  <Pressable
                    key={width}
                    accessibilityRole="button"
                    accessibilityState={{ selected: paperWidth === width }}
                    onPress={() => setPaperWidth(width)}
                    style={[
                      styles.button,
                      paperWidth !== width && styles.disabled,
                    ]}
                  >
                    <Text style={styles.buttonText}>{width} mm</Text>
                  </Pressable>
                ))}
              </View>
              {printError ? <Text style={styles.muted}>{pr.error}</Text> : null}
              <Pressable
                accessibilityRole="button"
                onPress={printReceipt}
                style={styles.button}
              >
                <Text style={styles.buttonText}>{pr.print}</Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => setReceiptOpen(false)}
            style={styles.button}
          >
            <Text style={styles.buttonText}>{r.close}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
    <Text style={styles.title}>{d.title}</Text>
    {loading ? <ActivityIndicator accessibilityLabel={d.title} color={C.primary} /> : null}
    {!loading && error ? <View style={styles.message}><Text style={styles.muted}>{d.error}</Text><Pressable onPress={() => void load(cursors[page])} accessibilityRole="button" style={styles.button}><Text style={styles.buttonText}>{d.retry}</Text></Pressable></View> : null}
    {!loading && !error && rows.length === 0 ? <Text style={styles.muted}>{d.empty}</Text> : null}
    {!loading && !error && rows.map(row => <View key={row.transaction_id} style={styles.card}>
      <Text style={styles.reference}>{d.reference}: {row.transaction_reference}</Text>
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
      {row.status === 'completed' ? (
        <Pressable
          accessibilityRole="button"
          disabled={receiptLoading}
          onPress={() => void openReceipt(row.transaction_id)}
          style={[styles.button, { alignSelf: 'flex-start' }]}
        >
          <Text style={styles.buttonText}>{r.view}</Text>
        </Pressable>
      ) : null}
    </View>)}
    {!loading && !error && (page > 0 || nextCursor) ? <View style={styles.pagination}>
      <Pressable onPress={() => changePage(-1)} disabled={page === 0} accessibilityRole="button" style={[styles.button, page === 0 && styles.disabled]}><Text style={styles.buttonText}>{d.previous}</Text></Pressable>
      <Text style={styles.muted}>{d.page} {page + 1}</Text>
      <Pressable onPress={() => changePage(1)} disabled={!nextCursor} accessibilityRole="button" style={[styles.button, !nextCursor && styles.disabled]}><Text style={styles.buttonText}>{d.next}</Text></Pressable>
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  receiptOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  receiptPanel: { width: '100%', maxWidth: 440, maxHeight: '90%', backgroundColor: C.white, borderRadius: 18, padding: 24, gap: 18 },
  receiptBusiness: { color: C.ink, fontFamily: F.semiBold, fontSize: 20, marginBottom: 16 },
  receiptField: { gap: 4, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border },
  receiptTotal: { paddingVertical: 20, gap: 6 },
  receiptAmount: { color: C.ink, fontFamily: F.semiBold, fontSize: 30 },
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
