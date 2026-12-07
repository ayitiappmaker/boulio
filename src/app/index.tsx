import { useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Colors, Layout, Radius, SHADOW, Spacing, Typography } from '@/constants/theme';
import { trackAnalyticsEvent } from '@/lib/analytics';
import { type LanguageCode, useLanguage } from '@/lib/i18n';

type ServiceKind = 'phone' | 'data';

const homeCopy: Record<
  LanguageCode,
  {
    eyebrow: string;
    title: string;
    description: string;
    services: Record<ServiceKind, { title: string; description: string; action: string }>;
  }
> = {
  ht: {
    eyebrow: 'Rete konekte',
    title: 'Kredi ak done,\nfèt senp.',
    description: 'Chwazi sa ou bezwen pou yon nimewo Digicel oswa Natcom ann Ayiti.',
    services: {
      phone: {
        title: 'Kredi Telefòn',
        description: 'Voye kredi sou yon nimewo Digicel oswa Natcom.',
        action: 'Chwazi kredi',
      },
      data: {
        title: 'Pake Entènèt',
        description: 'Chwazi yon pake done pou WhatsApp, TikTok, ak plis.',
        action: 'Chwazi done',
      },
    },
  },
  en: {
    eyebrow: 'Stay connected',
    title: 'Credit and data,\nmade simple.',
    description: 'Choose what you need for a Digicel or Natcom number in Haiti.',
    services: {
      phone: {
        title: 'Phone Credit',
        description: 'Send credit to a Digicel or Natcom number.',
        action: 'Choose credit',
      },
      data: {
        title: 'Data Bundle',
        description: 'Choose data for WhatsApp, TikTok, and more.',
        action: 'Choose data',
      },
    },
  },
  fr: {
    eyebrow: 'Restez connecté',
    title: 'Crédit et données,\nen toute simplicité.',
    description: 'Choisissez ce qu’il vous faut pour un numéro Digicel ou Natcom en Haïti.',
    services: {
      phone: {
        title: 'Crédit téléphonique',
        description: 'Envoyez du crédit vers un numéro Digicel ou Natcom.',
        action: 'Choisir le crédit',
      },
      data: {
        title: 'Forfait de données',
        description: 'Choisissez des données pour WhatsApp, TikTok et plus.',
        action: 'Choisir les données',
      },
    },
  },
  es: {
    eyebrow: 'Mantente conectado',
    title: 'Saldo y datos,\nsin complicaciones.',
    description: 'Elige lo que necesitas para un número Digicel o Natcom en Haití.',
    services: {
      phone: {
        title: 'Saldo telefónico',
        description: 'Envía saldo a un número Digicel o Natcom.',
        action: 'Elegir saldo',
      },
      data: {
        title: 'Paquete de datos',
        description: 'Elige datos para WhatsApp, TikTok y más.',
        action: 'Elegir datos',
      },
    },
  },
  pt: {
    eyebrow: 'Fique conectado',
    title: 'Crédito e dados,\nsem complicação.',
    description: 'Escolha o que precisa para um número Digicel ou Natcom no Haiti.',
    services: {
      phone: {
        title: 'Crédito de telefone',
        description: 'Envie crédito para um número Digicel ou Natcom.',
        action: 'Escolher crédito',
      },
      data: {
        title: 'Pacote de dados',
        description: 'Escolha dados para WhatsApp, TikTok e muito mais.',
        action: 'Escolher dados',
      },
    },
  },
};

export default function HomeScreen() {
  const router = useRouter();
  const language = useLanguage();
  const { width } = useWindowDimensions();
  const copy = homeCopy[language];
  const twoColumns = width >= Layout.desktopBreakpoint;
  const compact = width < 280;
  const narrow = width < 360;

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="automatic">
      <View style={styles.content}>
        <View style={styles.hero}>
          <Text style={styles.eyebrow}>{copy.eyebrow}</Text>
          <Text style={[styles.headline, narrow && styles.headlineNarrow, compact && styles.headlineCompact]}>
            {copy.title}
          </Text>
          <Text style={styles.supportingCopy}>{copy.description}</Text>
        </View>

        <View style={[styles.serviceList, twoColumns && styles.serviceListWide]}>
          {(['phone', 'data'] as const).map((kind) => (
          <ServiceCard
            key={kind}
            kind={kind}
            title={copy.services[kind].title}
            description={copy.services[kind].description}
            action={copy.services[kind].action}
            wide={twoColumns}
            compact={compact}
            onPress={() => {
              trackAnalyticsEvent(kind === 'phone' ? 'home_phone_credit_clicked' : 'home_data_bundle_clicked');
              router.push({
                pathname: '/topup',
                params: { mode: kind === 'phone' ? 'airtime' : 'data' },
              });
            }}
          />
        ))}
        </View>
      </View>
    </ScrollView>
  );
}

function ServiceCard({
  kind,
  title,
  description,
  action,
  wide,
  compact,
  onPress,
}: {
  kind: ServiceKind;
  title: string;
  description: string;
  action: string;
  wide: boolean;
  compact: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${description}`}
      accessibilityHint={action}
      onPress={onPress}
      style={({ pressed, hovered }) => [
        styles.serviceCard,
        wide && styles.serviceCardWide,
        compact && styles.serviceCardCompact,
        hovered && styles.hovered,
        pressed && styles.pressed,
      ]}>
      <ServiceIcon kind={kind} />
      <View style={styles.serviceText}>
        <Text style={styles.serviceTitle}>{title}</Text>
        <Text style={styles.serviceDescription}>{description}</Text>
        <View style={styles.actionRow}>
          <Text style={styles.actionText}>{action}</Text>
          <Text accessibilityElementsHidden importantForAccessibility="no" style={styles.actionArrow}>
            →
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

function ServiceIcon({ kind }: { kind: ServiceKind }) {
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.iconWell}>
      {kind === 'phone' ? (
        <View style={styles.phoneIcon}>
          <View style={styles.phoneSpeaker} />
          <View style={styles.phoneButton} />
        </View>
      ) : null}
      {kind === 'data' ? (
        <View style={styles.signalIcon}>
          <View style={[styles.signalBar, styles.signalBarOne]} />
          <View style={[styles.signalBar, styles.signalBarTwo]} />
          <View style={[styles.signalBar, styles.signalBarThree]} />
          <View style={[styles.signalBar, styles.signalBarFour]} />
        </View>
      ) : null}
      <View style={styles.iconBadge}>
        <Text style={styles.iconBadgeText}>{kind === 'phone' ? '$' : 'GB'}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.xl,
    paddingBottom: Spacing.xxxl,
    backgroundColor: Colors.light.background,
  },
  content: {
    width: '100%',
    maxWidth: Layout.contentMaxWidth,
    alignSelf: 'center',
    gap: Spacing.xxl,
  },
  hero: {
    maxWidth: Layout.readingMaxWidth,
    gap: Spacing.sm,
  },
  eyebrow: {
    ...Typography.label,
    color: Colors.light.gold,
    textTransform: 'uppercase',
    letterSpacing: 1.2,
  },
  headline: {
    ...Typography.display,
    color: Colors.light.text,
  },
  headlineNarrow: {
    fontSize: 34,
    lineHeight: 40,
  },
  headlineCompact: {
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.5,
  },
  supportingCopy: {
    ...Typography.body,
    maxWidth: Layout.readingMaxWidth,
    color: Colors.light.textSecondary,
  },
  serviceList: {
    gap: Spacing.md,
  },
  serviceListWide: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  serviceCard: {
    minHeight: 164,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.lg,
    padding: Spacing.lg,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    ...SHADOW,
  },
  serviceCardWide: {
    flex: 1,
  },
  serviceCardCompact: {
    flexDirection: 'column',
  },
  iconWell: {
    width: 72,
    height: 72,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    backgroundColor: Colors.light.primarySoft,
  },
  phoneIcon: {
    width: 24,
    height: 40,
    borderRadius: 6,
    borderWidth: 3,
    borderColor: Colors.light.primary,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 5,
  },
  phoneSpeaker: { width: 8, height: 2, borderRadius: 1, backgroundColor: Colors.light.primary },
  phoneButton: { width: 7, height: 3, borderRadius: 2, backgroundColor: Colors.light.primary },
  signalIcon: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 4,
  },
  signalBar: { width: 6, borderRadius: 3, backgroundColor: Colors.light.primary },
  signalBarOne: { height: 14 },
  signalBarTwo: { height: 23 },
  signalBarThree: { height: 32 },
  signalBarFour: { height: 42 },
  iconBadge: {
    position: 'absolute',
    right: -5,
    bottom: -5,
    minWidth: 28,
    height: 28,
    paddingHorizontal: 5,
    borderRadius: Radius.round,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.gold,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  iconBadgeText: { fontSize: 16, lineHeight: 18, fontWeight: '700', color: '#FFFFFF' },
  serviceText: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.xs,
  },
  serviceTitle: {
    ...Typography.title,
    color: Colors.light.text,
  },
  serviceDescription: {
    ...Typography.body,
    color: Colors.light.textSecondary,
  },
  actionRow: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingTop: Spacing.xs,
    alignSelf: 'flex-start',
  },
  actionText: {
    ...Typography.label,
    color: Colors.light.text,
  },
  actionArrow: {
    fontSize: 20,
    lineHeight: 22,
    color: Colors.light.gold,
  },
  hovered: {
    borderColor: '#CBD2DC',
  },
  pressed: {
    opacity: 0.72,
    transform: [{ scale: 0.99 }],
  },
});
