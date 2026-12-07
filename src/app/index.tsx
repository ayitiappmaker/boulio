import { useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { trackAnalyticsEvent } from '@/lib/analytics';
import { type LanguageCode, useLanguage } from '@/lib/i18n';

type HomeDestination = 'airtime' | 'results';

const homeCopy: Record<
  LanguageCode,
  {
    greeting: string;
    instruction: string;
    destinations: Record<HomeDestination, { title: string; description: string; hint: string }>;
  }
> = {
  ht: {
    greeting: 'Bonjou!',
    instruction: 'Kisa ou vle fè jodi a?',
    destinations: {
      airtime: {
        title: 'Kredi ak done',
        description: 'Voye kredi telefòn oswa chwazi yon pake entènèt.',
        hint: 'Ouvri sèvis kredi ak done yo',
      },
      results: {
        title: 'Rezilta lotri',
        description: 'Gade dènye rezilta tiraj yo.',
        hint: 'Ouvri rezilta lotri yo',
      },
    },
  },
  en: {
    greeting: 'Hello!',
    instruction: 'What would you like to do today?',
    destinations: {
      airtime: {
        title: 'Phone credit and data',
        description: 'Send phone credit or choose a data bundle.',
        hint: 'Open phone credit and data services',
      },
      results: {
        title: 'Lottery results',
        description: 'See the latest draw results.',
        hint: 'Open lottery results',
      },
    },
  },
  fr: {
    greeting: 'Bonjour !',
    instruction: 'Que souhaitez-vous faire aujourd’hui ?',
    destinations: {
      airtime: {
        title: 'Crédit et données',
        description: 'Envoyez du crédit ou choisissez un forfait de données.',
        hint: 'Ouvrir les services de crédit et de données',
      },
      results: {
        title: 'Résultats de loterie',
        description: 'Consultez les derniers résultats des tirages.',
        hint: 'Ouvrir les résultats de loterie',
      },
    },
  },
  es: {
    greeting: '¡Hola!',
    instruction: '¿Qué quieres hacer hoy?',
    destinations: {
      airtime: {
        title: 'Saldo y datos',
        description: 'Envía saldo o elige un paquete de datos.',
        hint: 'Abrir los servicios de saldo y datos',
      },
      results: {
        title: 'Resultados de lotería',
        description: 'Consulta los últimos resultados de los sorteos.',
        hint: 'Abrir los resultados de lotería',
      },
    },
  },
  pt: {
    greeting: 'Olá!',
    instruction: 'O que você quer fazer hoje?',
    destinations: {
      airtime: {
        title: 'Crédito e dados',
        description: 'Envie crédito ou escolha um pacote de dados.',
        hint: 'Abrir os serviços de crédito e dados',
      },
      results: {
        title: 'Resultados da loteria',
        description: 'Veja os resultados mais recentes dos sorteios.',
        hint: 'Abrir os resultados da loteria',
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

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="automatic">
      <View style={styles.content}>
        <View style={styles.intro}>
          <Text accessibilityRole="header" style={styles.wordmark}>
            boulio.
          </Text>
          <Text accessibilityRole="header" style={styles.greeting}>
            {copy.greeting}
          </Text>
          <Text style={styles.instruction}>{copy.instruction}</Text>
        </View>

        <View style={[styles.destinationList, twoColumns && styles.destinationListWide]}>
          {(['airtime', 'results'] as const).map((destination) => (
            <DestinationCard
              key={destination}
              {...copy.destinations[destination]}
              wide={twoColumns}
              onPress={() => {
                if (destination === 'airtime') {
                  trackAnalyticsEvent('home_phone_credit_clicked');
                  router.push({ pathname: '/topup', params: { mode: 'airtime' } });
                  return;
                }

                router.push('/results');
              }}
            />
          ))}
        </View>
      </View>
    </ScrollView>
  );
}

function DestinationCard({
  title,
  description,
  hint,
  wide,
  onPress,
}: {
  title: string;
  description: string;
  hint: string;
  wide: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${description}`}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed, hovered }) => [
        styles.destinationCard,
        wide && styles.destinationCardWide,
        hovered && styles.hovered,
        pressed && styles.pressed,
      ]}>
      <View style={styles.destinationText}>
        <Text style={styles.destinationTitle}>{title}</Text>
        <Text style={styles.destinationDescription}>{description}</Text>
      </View>
      <Text accessibilityElementsHidden importantForAccessibility="no" style={styles.chevron}>
        ›
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.xxl,
    paddingBottom: Spacing.xxxl,
    backgroundColor: Colors.light.background,
  },
  content: {
    width: '100%',
    maxWidth: Layout.contentMaxWidth,
    alignSelf: 'center',
    gap: Spacing.xxxl,
  },
  intro: {
    maxWidth: Layout.readingMaxWidth,
    gap: Spacing.md,
  },
  wordmark: {
    fontFamily: Fonts.extraBold,
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '800',
    color: Colors.light.gold,
  },
  greeting: {
    ...Typography.display,
    fontFamily: Fonts.extraBold,
    color: Colors.light.text,
  },
  instruction: {
    ...Typography.body,
    fontFamily: Fonts.regular,
    maxWidth: Layout.readingMaxWidth,
    color: Colors.light.textSecondary,
  },
  destinationList: {
    gap: Spacing.md,
  },
  destinationListWide: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  destinationCard: {
    minHeight: 132,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.lg,
    paddingHorizontal: Spacing.xl,
    paddingVertical: Spacing.lg,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  destinationCardWide: {
    flex: 1,
  },
  destinationText: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.xs,
  },
  destinationTitle: {
    ...Typography.title,
    fontFamily: Fonts.bold,
    color: Colors.light.text,
  },
  destinationDescription: {
    ...Typography.body,
    fontFamily: Fonts.regular,
    color: Colors.light.textSecondary,
  },
  chevron: {
    fontFamily: Fonts.regular,
    flexShrink: 0,
    fontSize: 30,
    lineHeight: 34,
    color: Colors.light.textSecondary,
  },
  hovered: {
    borderColor: '#CBD2DC',
  },
  pressed: {
    opacity: 0.72,
    transform: [{ scale: 0.99 }],
  },
});
