import { useState } from 'react';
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
  getCommercialEffectiveExchangeRate,
  setCommercialAgentExchangeRate,
  parseCommercialExchangeRate,
  type CommercialEffectiveExchangeRate,
  type CommercialFxCurrency,
} from '@/lib/commercialExchangeRates';
import {
  BusinessColors as C,
  BusinessFonts as F,
  BusinessStyles,
} from './businessTheme';

const copy = {
  en: {
    title: 'Exchange rate',
    edit: 'Manage exchange rate',
    defaultRate: 'Operator default',
    override: 'Individual agent rate',
    unavailable: 'Not configured',
    save: 'Save individual rate',
    restore: 'Restore default',
    close: 'Close',
    invalid: 'Enter a valid exchange rate.',
    failed: 'Unable to confirm exchange rate. Reopen to refresh.',
    saved: 'Exchange rate updated.',
  },
  ht: {
    title: 'To echanj',
    edit: 'Jere to echanj',
    defaultRate: 'To operatè',
    override: 'To espesyal ajan an',
    unavailable: 'Pa konfigire',
    save: 'Anrejistre to espesyal',
    restore: 'Retounen sou to operatè',
    close: 'Fèmen',
    invalid: 'Antre yon to echanj ki valab.',
    failed: 'Pa kapab konfime to echanj la. Relouvri pou rafrechi.',
    saved: 'To echanj la mete ajou.',
  },
  fr: {
    title: 'Taux de change',
    edit: 'Gérer le taux de change',
    defaultRate: 'Taux opérateur',
    override: 'Taux individuel',
    unavailable: 'Non configuré',
    save: 'Enregistrer le taux individuel',
    restore: 'Rétablir le taux opérateur',
    close: 'Fermer',
    invalid: 'Saisissez un taux valide.',
    failed: 'Taux non confirmé. Rouvrez pour actualiser.',
    saved: 'Taux mis à jour.',
  },
  es: {
    title: 'Tipo de cambio',
    edit: 'Gestionar tipo de cambio',
    defaultRate: 'Tasa del operador',
    override: 'Tasa individual',
    unavailable: 'Sin configurar',
    save: 'Guardar tasa individual',
    restore: 'Restaurar tasa del operador',
    close: 'Cerrar',
    invalid: 'Introduce una tasa válida.',
    failed: 'Tasa no confirmada. Vuelve a abrir para actualizar.',
    saved: 'Tasa actualizada.',
  },
  pt: {
    title: 'Taxa de câmbio',
    edit: 'Gerenciar taxa de câmbio',
    defaultRate: 'Taxa da operadora',
    override: 'Taxa individual',
    unavailable: 'Não configurada',
    save: 'Salvar taxa individual',
    restore: 'Restaurar taxa da operadora',
    close: 'Fechar',
    invalid: 'Informe uma taxa válida.',
    failed: 'Taxa não confirmada. Reabra para atualizar.',
    saved: 'Taxa atualizada.',
  },
};

type Props = {
  accountId: string;
  agentId: string;
  currency: CommercialFxCurrency;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
};

export function CommercialAgentExchangeRate({
  accountId,
  agentId,
  currency,
  disabled,
  onBusyChange,
}: Props) {
  const language = useLanguage();
  const d = copy[language as keyof typeof copy] ?? copy.ht;

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] =
    useState<CommercialEffectiveExchangeRate | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const refresh = async () => {
    const result = await getCommercialEffectiveExchangeRate(
      accountId, agentId,
    );

    if (result.currency !== currency) {
      throw new Error('AGENT_CURRENCY_CHANGED');
    }

    setCurrent(result);
    setDraft(result.rate === null ? '' : String(result.rate));
  };

  const start = async () => {
    if (disabled || busy) return;

    setOpen(true);
    setBusy(true);
    onBusyChange(true);
    setCurrent(null);
    setError('');
    setMessage('');

    try {
      await refresh();
    } catch {
      setError(d.failed);
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  };

  const save = async (restore: boolean) => {
    if (disabled || busy || !current) return;

    const rate = restore
      ? null
      : parseCommercialExchangeRate(draft);

    if (!restore && rate === null) {
      setError(d.invalid);
      return;
    }

    if (restore && current.source !== 'agent_override') return;

    setBusy(true);
    onBusyChange(true);
    setError('');
    setMessage('');

    try {
      const latest = await getCommercialEffectiveExchangeRate(
        accountId, agentId,
      );

      if (latest.currency !== currency) {
        throw new Error('AGENT_CURRENCY_CHANGED');
      }

      await setCommercialAgentExchangeRate(
        accountId,
        agentId,
        rate,
        new Date().toISOString().slice(0, 10),
      );

      await refresh();
      setMessage(d.saved);
    } catch {
      setCurrent(null);
      setError(d.failed);
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  };

  return (
    <View style={styles.container}>
      {!open ? (
        <Pressable
          accessibilityRole="button"
          disabled={disabled || busy}
          onPress={() => void start()}
        >
          <Text style={[
            styles.action,
            disabled && styles.disabled,
          ]}>
            {d.edit}
          </Text>
        </Pressable>
      ) : (
        <>
          <Text style={styles.title}>{d.title}</Text>

          {busy && <ActivityIndicator color={C.primary} />}

          {current && (
            <>
              <Text style={styles.value}>
                {current.rate === null
                  ? d.unavailable
                  : `1 USD = ${current.rate} ${currency}`}
              </Text>

              {current.source !== 'unavailable' && (
                <Text style={styles.muted}>
                  {current.source === 'agent_override'
                    ? d.override
                    : d.defaultRate}
                </Text>
              )}

              <TextInput
                accessibilityLabel={`${d.title} (${currency})`}
                value={draft}
                onChangeText={setDraft}
                keyboardType="decimal-pad"
                editable={!busy && !disabled}
                style={BusinessStyles.input}
              />

              <Pressable
                accessibilityRole="button"
                disabled={busy || disabled}
                onPress={() => void save(false)}
                style={[
                  BusinessStyles.primaryButton,
                  (busy || disabled) && styles.disabled,
                ]}
              >
                <Text style={BusinessStyles.primaryButtonText}>
                  {d.save}
                </Text>
              </Pressable>

              {current.source === 'agent_override' && (
                <Pressable
                  accessibilityRole="button"
                  disabled={busy || disabled}
                  onPress={() => void save(true)}
                  style={[
                    BusinessStyles.secondaryButton,
                    (busy || disabled) && styles.disabled,
                  ]}
                >
                  <Text style={BusinessStyles.secondaryButtonText}>
                    {d.restore}
                  </Text>
                </Pressable>
              )}
            </>
          )}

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

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => {
              setOpen(false);
              setCurrent(null);
              setError('');
              setMessage('');
            }}
          >
            <Text style={styles.muted}>{d.close}</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderTopWidth: 1,
    borderTopColor: C.border,
    paddingTop: 12,
    gap: 10,
  },
  title: {
    color: C.ink,
    fontFamily: F.semiBold,
    fontSize: 15,
  },
  value: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 17,
  },
  muted: {
    color: C.muted,
    fontSize: 13,
  },
  action: {
    color: C.primary,
    fontFamily: F.medium,
    fontSize: 14,
  },
  disabled: {
    opacity: 0.5,
  },
  error: {
    color: '#B91C1C',
    fontSize: 13,
  },
});
