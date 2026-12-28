import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLanguage } from '@/lib/i18n';
import {
  getCommercialExchangeRates,
  setCommercialExchangeRate,
  parseCommercialExchangeRate,
  type CommercialExchangeRate,
  type CommercialFxCurrency,
} from '@/lib/commercialExchangeRates';
import {
  BusinessColors as C,
  BusinessFonts as F,
  BusinessStyles,
} from './businessTheme';

const copy = {
  en: {
    title: 'Exchange rates',
    help: 'Local currency units per 1 USD.',
    missing: 'Not configured',
    edit: 'Edit',
    save: 'Save',
    cancel: 'Cancel',
    date: 'Effective date (YYYY-MM-DD)',
    invalid: 'Enter a valid rate and date.',
    failed: 'Unable to load exchange rates.',
    saveFailed: 'Rate save could not be confirmed. Refresh before retrying.',
    saved: 'Rate saved.',
    retry: 'Refresh',
  },
  ht: {
    title: 'To echanj',
    help: 'Kantite lajan lokal pou 1 USD.',
    missing: 'Pa konfigire',
    edit: 'Modifye',
    save: 'Anrejistre',
    cancel: 'Anile',
    date: 'Dat aplikasyon (YYYY-MM-DD)',
    invalid: 'Antre yon to ak yon dat ki valab.',
    failed: 'Pa kapab chaje to echanj yo.',
    saveFailed: 'Pa kapab konfime anrejistreman an. Rafrechi anvan ou eseye ankò.',
    saved: 'To a anrejistre.',
    retry: 'Rafrechi',
  },
  fr: {
    title: 'Taux de change',
    help: 'Unités de monnaie locale pour 1 USD.',
    missing: 'Non configuré',
    edit: 'Modifier',
    save: 'Enregistrer',
    cancel: 'Annuler',
    date: 'Date d’effet (YYYY-MM-DD)',
    invalid: 'Saisissez un taux et une date valides.',
    failed: 'Impossible de charger les taux.',
    saveFailed: 'Enregistrement non confirmé. Actualisez avant de réessayer.',
    saved: 'Taux enregistré.',
    retry: 'Actualiser',
  },
  es: {
    title: 'Tipos de cambio',
    help: 'Unidades de moneda local por 1 USD.',
    missing: 'Sin configurar',
    edit: 'Editar',
    save: 'Guardar',
    cancel: 'Cancelar',
    date: 'Fecha de vigencia (YYYY-MM-DD)',
    invalid: 'Introduce una tasa y fecha válidas.',
    failed: 'No se pudieron cargar las tasas.',
    saveFailed: 'Guardado no confirmado. Actualiza antes de reintentar.',
    saved: 'Tasa guardada.',
    retry: 'Actualizar',
  },
  pt: {
    title: 'Taxas de câmbio',
    help: 'Unidades de moeda local por 1 USD.',
    missing: 'Não configurado',
    edit: 'Editar',
    save: 'Salvar',
    cancel: 'Cancelar',
    date: 'Data de vigência (YYYY-MM-DD)',
    invalid: 'Informe uma taxa e data válidas.',
    failed: 'Não foi possível carregar as taxas.',
    saveFailed: 'Salvamento não confirmado. Atualize antes de tentar novamente.',
    saved: 'Taxa salva.',
    retry: 'Atualizar',
  },
};

export function CommercialExchangeRates({
  accountId,
}: {
  accountId: string;
}) {
  const language = useLanguage();
  const d = copy[language as keyof typeof copy] ?? copy.ht;

  const [rates, setRates] =
    useState<CommercialExchangeRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] =
    useState<CommercialFxCurrency | null>(null);
  const [draft, setDraft] = useState('');
  const [date, setDate] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      setRates(await getCommercialExchangeRates(accountId));
    } catch {
      setRates([]);
      setError(d.failed);
    } finally {
      setLoading(false);
    }
  }, [accountId, d.failed]);

  useEffect(() => {
    void load();
  }, [load]);

  const startEdit = (row: CommercialExchangeRate) => {
    setEditing(row.currency);
    setDraft(row.rate === null ? '' : String(row.rate));
    setDate(new Date().toISOString().slice(0, 10));
    setError('');
    setMessage('');
  };

  const save = async () => {
    if (!editing || saving || loading) return;

    const rate = parseCommercialExchangeRate(draft);
    const parsedDate = new Date(`${date}T00:00:00Z`);

    if (
      rate === null ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== date
    ) {
      setError(d.invalid);
      return;
    }

    setSaving(true);
    setError('');
    setMessage('');

    try {
      await setCommercialExchangeRate(
        accountId, editing, rate, date,
      );
      setEditing(null);
      setMessage(d.saved);
      await load();
    } catch {
      setEditing(null);
      setRates([]);
      setError(d.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{d.title}</Text>
      <Text style={styles.muted}>{d.help}</Text>

      {loading && <ActivityIndicator color={C.primary} />}

      {!loading && rates.map(row => (
        <View key={row.currency} style={styles.row}>
          <View style={styles.header}>
            <View style={styles.details}>
              <Text style={styles.currency}>{row.currency}</Text>
              <Text style={styles.muted}>
                {row.rate === null
                  ? d.missing
                  : `1 USD = ${row.rate} ${row.currency}`}
              </Text>
              {!!row.effective_date && (
                <Text style={styles.muted}>
                  {row.effective_date}
                </Text>
              )}
            </View>

            {editing !== row.currency && (
              <Pressable
                accessibilityRole="button"
                disabled={saving || editing !== null}
                onPress={() => startEdit(row)}
              >
                <Text style={styles.action}>{d.edit}</Text>
              </Pressable>
            )}
          </View>

          {editing === row.currency && (
            <View style={styles.editor}>
              <TextInput
                accessibilityLabel={row.currency}
                value={draft}
                onChangeText={setDraft}
                keyboardType="decimal-pad"
                editable={!saving}
                style={BusinessStyles.input}
              />
              <Text style={styles.muted}>{d.date}</Text>
              <TextInput
                accessibilityLabel={d.date}
                value={date}
                onChangeText={setDate}
                editable={!saving}
                style={BusinessStyles.input}
              />
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => void save()}
                style={BusinessStyles.primaryButton}
              >
                <Text style={BusinessStyles.primaryButtonText}>
                  {d.save}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => {
                  setEditing(null);
                  setError('');
                }}
                style={BusinessStyles.secondaryButton}
              >
                <Text style={BusinessStyles.secondaryButtonText}>
                  {d.cancel}
                </Text>
              </Pressable>
            </View>
          )}
        </View>
      ))}

      {!!error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}

      {!!message && (
        <Text accessibilityRole="alert" style={styles.action}>
          {message}
        </Text>
      )}

      {!loading && !saving && rates.length === 0 && (
        <Pressable
          onPress={() => void load()}
          style={BusinessStyles.secondaryButton}
        >
          <Text style={BusinessStyles.secondaryButtonText}>
            {d.retry}
          </Text>
        </Pressable>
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
    gap: 16,
  },
  title: {
    color: C.ink,
    fontFamily: F.semiBold,
    fontSize: 20,
  },
  muted: {
    color: C.muted,
    fontSize: 13,
  },
  row: {
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    paddingBottom: 14,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  details: {
    flex: 1,
    gap: 4,
  },
  currency: {
    color: C.ink,
    fontFamily: F.semiBold,
    fontSize: 16,
  },
  action: {
    color: C.primary,
    fontFamily: F.medium,
    fontSize: 14,
  },
  editor: {
    gap: 10,
  },
  error: {
    color: '#B91C1C',
    fontSize: 14,
  },
});
