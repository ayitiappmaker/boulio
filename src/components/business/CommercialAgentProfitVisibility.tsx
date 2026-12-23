import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View
} from 'react-native';

import { useLanguage } from '@/lib/i18n';
import {
  getAgentProfitVisibility,
  setAgentProfitVisibility
} from '@/lib/commercialOwnerPricing';

import { BusinessColors as C } from './businessTheme';

const translations = {
  en: {
    title: 'Agent financial visibility',
    description: 'Allow agents to see purchase prices, gross profit and gross margins.',
    enabled: 'Financial information visible',
    disabled: 'Financial information hidden',
    error: 'Visibility could not be loaded or updated.',
    retry: 'Retry',
    saved: 'Visibility updated.'
  },
  ht: {
    title: 'Enfòmasyon finansye ajan yo',
    description: 'Pèmèt ajan yo wè pri acha, pwofi brit ak maj pwofi.',
    enabled: 'Enfòmasyon finansye vizib',
    disabled: 'Enfòmasyon finansye kache',
    error: 'Pa kapab chaje oswa mete paramèt la ajou.',
    retry: 'Eseye ankò',
    saved: 'Paramèt la mete ajou.'
  },
  fr: {
    title: 'Visibilité financière des agents',
    description: 'Autorisez les agents à voir les prix d’achat, les bénéfices et les marges brutes.',
    enabled: 'Informations financières visibles',
    disabled: 'Informations financières masquées',
    error: 'Impossible de charger ou modifier ce paramètre.',
    retry: 'Réessayer',
    saved: 'Paramètre mis à jour.'
  },
  es: {
    title: 'Visibilidad financiera de agentes',
    description: 'Permite a los agentes ver precios de compra, ganancias y márgenes brutos.',
    enabled: 'Información financiera visible',
    disabled: 'Información financiera oculta',
    error: 'No se pudo cargar o actualizar la configuración.',
    retry: 'Reintentar',
    saved: 'Configuración actualizada.'
  },
  pt: {
    title: 'Visibilidade financeira dos agentes',
    description: 'Permita que os agentes vejam preços de compra, lucros e margens brutas.',
    enabled: 'Informações financeiras visíveis',
    disabled: 'Informações financeiras ocultas',
    error: 'Não foi possível carregar ou atualizar a configuração.',
    retry: 'Tentar novamente',
    saved: 'Configuração atualizada.'
  }
};

export function CommercialAgentProfitVisibility({
  accountId
}: {
  accountId: string;
}) {
  const language = useLanguage();
  const d = translations[language as keyof typeof translations]
    ?? translations.ht;

  const [visible, setVisible] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);

  const lock = useRef(false);

  const load = useCallback(async () => {
    if (lock.current) return;

    lock.current = true;
    setBusy(true);
    setError(false);
    setSaved(false);

    try {
      setVisible(await getAgentProfitVisibility(accountId));
    } catch {
      setVisible(null);
      setError(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [accountId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function update(next: boolean) {
    if (lock.current || visible === null) return;

    lock.current = true;
    setBusy(true);
    setError(false);
    setSaved(false);

    try {
      const confirmed = await setAgentProfitVisibility(
        accountId,
        next
      );

      setVisible(confirmed);
      setSaved(true);
    } catch {
      setVisible(null);
      setError(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <View style={styles.panel}>
      <View style={styles.row}>
        <View style={styles.content}>
          <Text style={styles.title}>{d.title}</Text>
          <Text style={styles.description}>
            {d.description}
          </Text>
        </View>

        {busy ? (
          <ActivityIndicator color={C.primary} />
        ) : visible !== null ? (
          <Switch
            accessibilityLabel={d.title}
            value={visible}
            onValueChange={next => void update(next)}
            disabled={busy}
            trackColor={{ false: '#CBD5E1', true: C.primary }}
          />
        ) : null}
      </View>

      {visible !== null && (
        <Text style={styles.status}>
          {visible ? d.enabled : d.disabled}
        </Text>
      )}

      {saved && (
        <Text accessibilityRole="alert" style={styles.status}>
          {d.saved}
        </Text>
      )}

      {error && (
        <View style={styles.feedback}>
          <Text accessibilityRole="alert" style={styles.error}>
            {d.error}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void load()}
          >
            <Text style={styles.retry}>{d.retry}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: '#FFFFFF',
    borderColor: '#E5E7EB',
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 8
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16
  },
  content: {
    flex: 1
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
    color: '#111827'
  },
  description: {
    fontSize: 13,
    color: '#6B7280',
    marginTop: 4
  },
  status: {
    fontSize: 12,
    color: '#6B7280'
  },
  feedback: {
    gap: 8
  },
  error: {
    fontSize: 13,
    color: '#B91C1C'
  },
  retry: {
    fontSize: 13,
    fontWeight: '600',
    color: C.primary
  }
});
