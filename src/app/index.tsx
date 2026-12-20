import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { CommunityProfileCard } from '@/components/CommunityProfileCard';
import { trackAnalyticsEvent } from '@/lib/analytics';
import { getCurrentSession } from '@/lib/auth';
import { communityCopy } from '@/lib/communityCopy';
import { getPublishedFeaturedProfiles } from '@/lib/communityDiscovery';
import { useCommunityAccess } from '@/lib/communityAccess';
import { listPublishedCommunityProfiles } from '@/lib/communityData';
import type { CommunityProfile } from '@/lib/communityDiscovery';
import { type LanguageCode, t, useLanguage } from '@/lib/i18n';
import { maskPhoneNumber } from '@/lib/maskPhoneNumber';
import { fetchSavedRecipients, type SavedRecipientRecord } from '@/lib/savedRecipients';

type HomeDestination = 'airtime' | 'results' | 'community';

const serviceIcons = {
  airtime: { ios: 'iphone', android: 'smartphone', web: 'smartphone' },
  results: { ios: 'list.number', android: 'format_list_numbered', web: 'format_list_numbered' },
  community: { ios: 'person.3', android: 'groups', web: 'groups' },
} as const;

const homeCopy: Record<
  LanguageCode,
  {
    greeting: string;
    returningGreeting: string;
    instruction: string;
    returningInstruction: string;
    savedTitle: string;
    seeAll: string;
    sendAgain: string;
    destinations: Record<HomeDestination, { title: string; description: string; hint: string }>;
  }
> = {
  ht: {
    greeting: 'Byenveni!',
    returningGreeting: 'Byenveni ankò!',
    instruction: 'Kisa ou vle fè jodi a?',
    returningInstruction: 'Kontinye voye minit byen vit.',
    savedTitle: 'Moun mwen deja voye yo',
    seeAll: 'Wè tout',
    sendAgain: 'Voye ankò',
    destinations: {
      airtime: {
        title: 'Voye minit',
        description: 'Digicel ak Natcom',
        hint: 'Ouvri sèvis minit ak done yo',
      },
      results: {
        title: 'Rezilta bolèt',
        description: 'Gade nimewo ki soti yo.',
        hint: 'Ouvri rezilta bolèt yo',
      },
      community: {
        title: 'Kominote',
        description: 'Dekouvri manje, sèvis ak moun nan zòn ou.',
        hint: 'Ouvri kominote a',
      },
    },
  },
  en: {
    greeting: 'Welcome!',
    returningGreeting: 'Welcome back!',
    instruction: 'What would you like to do today?',
    returningInstruction: 'Continue sending minutes quickly.',
    savedTitle: 'People you already send to',
    seeAll: 'See all',
    sendAgain: 'Send again',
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
      community: {
        title: 'Community',
        description: 'Discover local food, services and people.',
        hint: 'Open Community',
      },
    },
  },
  fr: {
    greeting: 'Bienvenue !',
    returningGreeting: 'Bon retour !',
    instruction: 'Que souhaitez-vous faire aujourd’hui ?',
    returningInstruction: 'Continuez à envoyer des minutes rapidement.',
    savedTitle: 'Les personnes à qui vous envoyez déjà',
    seeAll: 'Voir tout',
    sendAgain: 'Envoyer à nouveau',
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
      community: {
        title: 'Communauté',
        description: 'Découvrez les plats, services et personnes près de chez vous.',
        hint: 'Ouvrir la communauté',
      },
    },
  },
  es: {
    greeting: '¡Te damos la bienvenida!',
    returningGreeting: '¡Qué bueno tenerte de vuelta!',
    instruction: '¿Qué quieres hacer hoy?',
    returningInstruction: 'Sigue enviando minutos rápidamente.',
    savedTitle: 'Personas a las que ya envías',
    seeAll: 'Ver todo',
    sendAgain: 'Enviar de nuevo',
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
      community: {
        title: 'Comunidad',
        description: 'Descubre comida, servicios y personas cerca de ti.',
        hint: 'Abrir la comunidad',
      },
    },
  },
  pt: {
    greeting: 'Boas-vindas!',
    returningGreeting: 'Que bom ter você de volta!',
    instruction: 'O que você quer fazer hoje?',
    returningInstruction: 'Continue enviando minutos rapidamente.',
    savedTitle: 'Pessoas para quem você já envia',
    seeAll: 'Ver tudo',
    sendAgain: 'Enviar de novo',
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
      community: {
        title: 'Comunidade',
        description: 'Descubra comida, serviços e pessoas perto de você.',
        hint: 'Abrir a comunidade',
      },
    },
  },
};

export default function HomeScreen() {
  const router = useRouter();
  const communityAccess = useCommunityAccess();
  const language = useLanguage();
  const { width } = useWindowDimensions();
  const copy = homeCopy[language];
  const twoColumns = width >= Layout.desktopBreakpoint;
  const [savedRecipients, setSavedRecipients] = useState<SavedRecipientRecord[]>([]);
  const [savedRecipientsLoading, setSavedRecipientsLoading] = useState(true);
  const [savedRecipientsError, setSavedRecipientsError] = useState<string | null>(null);
  const [communityProfiles, setCommunityProfiles] = useState<CommunityProfile[]>([]);
  const visibleRecipients = savedRecipients;
  const hasSavedRecipients = !savedRecipientsLoading && !savedRecipientsError && visibleRecipients.length > 0;
  const destinations: HomeDestination[] = communityAccess === 'allowed' ? ['airtime', 'results', 'community'] : ['airtime', 'results'];
  const featuredProfiles = getPublishedFeaturedProfiles(communityProfiles);

  useFocusEffect(useCallback(() => {
    if (communityAccess !== 'allowed') { setCommunityProfiles([]); return; }
    let active = true;
    listPublishedCommunityProfiles().then((items) => { if (active) setCommunityProfiles(items); })
      .catch(() => { if (active) setCommunityProfiles([]); });
    return () => { active = false; };
  }, [communityAccess]));

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setSavedRecipientsLoading(true);

      void (async () => {
        try {
          const session = await getCurrentSession();
          if (!session?.user?.id) {
            if (active) {
              setSavedRecipients([]);
              setSavedRecipientsError(null);
            }
            return;
          }

          const nextRecipients = await fetchSavedRecipients();
          if (active) {
            setSavedRecipients(nextRecipients);
            setSavedRecipientsError(null);
          }
        } catch {
          if (active) {
            setSavedRecipients([]);
            setSavedRecipientsError(t('savedRecipientsLoadFailed'));
          }
        } finally {
          if (active) {
            setSavedRecipientsLoading(false);
          }
        }
      })();

      return () => {
        active = false;
      };
    }, [])
  );

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="automatic">
      <View style={styles.content}>
        <View style={styles.intro}>
          <Text accessibilityRole="header" style={styles.greeting}>
            {hasSavedRecipients ? copy.returningGreeting : copy.greeting}
          </Text>
          <Text style={styles.instruction}>
            {hasSavedRecipients ? copy.returningInstruction : copy.instruction}
          </Text>
        </View>

        {savedRecipientsLoading && visibleRecipients.length === 0 ? (
          <ActivityIndicator accessibilityLabel={t('loadingSavedRecipients')} color={Colors.light.primary} />
        ) : null}

        {savedRecipientsError ? (
          <Text accessibilityRole="alert" style={styles.errorText}>
            {savedRecipientsError}
          </Text>
        ) : null}

        {hasSavedRecipients ? (
          <View style={styles.savedSection}>
            <View style={styles.savedHeader}>
              <Text style={styles.savedTitle}>{copy.savedTitle}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={copy.seeAll}
                onPress={() => router.push({ pathname: '/account', params: { section: 'contacts' } })}
                style={({ pressed }) => [styles.seeAllButton, pressed && styles.pressed]}>
                <Text style={styles.seeAllText}>{copy.seeAll}</Text>
                <SymbolView
                  name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
                  size={16}
                  tintColor={Colors.light.primary}
                  style={styles.seeAllIcon}
                />
              </Pressable>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.recipientList}>
              {visibleRecipients.map((recipient) => {
                const maskedPhone = maskPhoneNumber(recipient.phoneNumber);
                return (
                  <View key={recipient.id} style={styles.recipientCard}>
                    <View style={styles.recipientAvatar}>
                      <SymbolView
                        name={{ ios: 'person', android: 'person', web: 'person' }}
                        size={22}
                        tintColor={Colors.light.primary}
                        style={styles.recipientIcon}
                      />
                    </View>
                    <Text style={styles.recipientName}>{recipient.name}</Text>
                    <Text style={styles.recipientMeta}>{maskedPhone}</Text>
                    <Text style={styles.recipientMeta}>{recipient.carrier}</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${copy.sendAgain}. ${recipient.name}. ${recipient.carrier}. ${maskedPhone}`}
                      onPress={() => {
                        router.push({
                          pathname: '/topup',
                          params: { mode: 'airtime', recipient: recipient.id },
                        });
                      }}
                      style={({ pressed }) => [styles.sendAgainButton, pressed && styles.pressed]}>
                      <Text style={styles.sendAgainText}>{copy.sendAgain}</Text>
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        <View style={[styles.destinationList, twoColumns && styles.destinationListWide]}>
          {destinations.map((destination) => (
            <DestinationCard
              key={destination}
              {...copy.destinations[destination]}
              icon={serviceIcons[destination]}
              wide={twoColumns}
              onPress={() => {
                if (destination === 'airtime') {
                  trackAnalyticsEvent('home_phone_credit_clicked');
                  router.push({ pathname: '/topup', params: { mode: 'airtime' } });
                  return;
                }
                if (destination === 'community') {
                  router.push('/community');
                  return;
                }
                router.push('/results');
              }}
            />
          ))}
        </View>
        {communityAccess === 'allowed' && featuredProfiles.length > 0 ? (
          <View style={styles.featuredSection}>
            <Text style={styles.savedTitle}>{communityCopy[language].featured}</Text>
            {featuredProfiles.map((profile) => (
              <CommunityProfileCard key={profile.id} profile={{ ...profile, subcategory: communityCopy[language].subcategories[profile.subcategoryKey] }}
                category={communityCopy[language].categories[profile.category]}
                demoLabel={communityCopy[language].demoBadge} onPress={() => router.push({
                  pathname: '/community/[id]', params: { id: profile.id },
                })} />
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

function DestinationCard({
  title,
  description,
  hint,
  icon,
  wide,
  onPress,
}: {
  title: string;
  description: string;
  hint: string;
  icon: { ios: 'iphone' | 'list.number' | 'person.3'; android: 'smartphone' | 'format_list_numbered' | 'groups'; web: 'smartphone' | 'format_list_numbered' | 'groups' };
  wide: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${description}`}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [styles.destinationCard, wide && styles.destinationCardWide, pressed && styles.pressed]}>
      <View style={styles.destinationIconTile}>
        <SymbolView name={icon} size={24} tintColor={Colors.light.primary} style={styles.destinationIcon} />
      </View>
      <View style={styles.destinationText}>
        <Text style={styles.destinationTitle}>{title}</Text>
        <Text style={styles.destinationDescription}>{description}</Text>
      </View>
      <SymbolView
        name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
        size={22}
        tintColor={Colors.light.textSecondary}
        style={styles.chevron}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.xxxl,
    backgroundColor: Colors.light.background,
  },
  content: {
    width: '100%',
    maxWidth: Layout.contentMaxWidth,
    alignSelf: 'center',
    gap: Spacing.xl,
  },
  intro: {
    maxWidth: Layout.readingMaxWidth,
    gap: Spacing.xs,
  },
  greeting: {
    ...Typography.display,
    fontFamily: Fonts.semiBold,
    fontWeight: '600',
    color: Colors.light.text,
  },
  instruction: {
    ...Typography.body,
    fontFamily: Fonts.regular,
    fontWeight: '400',
    maxWidth: Layout.readingMaxWidth,
    color: Colors.light.textSecondary,
  },
  errorText: {
    ...Typography.body,
    fontFamily: Fonts.regular,
    color: Colors.light.accentRed,
  },
  savedSection: {
    gap: Spacing.md,
  },
  featuredSection: { gap: Spacing.sm },
  savedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    flexWrap: 'wrap',
  },
  savedTitle: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 140,
    fontFamily: Fonts.medium,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '500',
    color: Colors.light.text,
  },
  seeAllButton: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  seeAllText: {
    fontFamily: Fonts.medium,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '500',
    color: Colors.light.primary,
  },
  seeAllIcon: {
    width: 16,
    height: 16,
  },
  recipientList: {
    gap: Spacing.sm,
    paddingRight: Spacing.xs,
  },
  recipientCard: {
    width: 168,
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  recipientAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.surfaceMuted,
  },
  recipientIcon: {
    width: 22,
    height: 22,
  },
  recipientName: {
    fontFamily: Fonts.medium,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '500',
    textAlign: 'center',
    color: Colors.light.text,
  },
  recipientMeta: {
    fontFamily: Fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400',
    textAlign: 'center',
    color: Colors.light.textSecondary,
  },
  sendAgainButton: {
    minHeight: 40,
    marginTop: Spacing.xs,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
    borderRadius: Radius.round,
    borderWidth: 1,
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.surface,
  },
  sendAgainText: {
    fontFamily: Fonts.medium,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '500',
    textAlign: 'center',
    color: Colors.light.primary,
  },
  destinationList: {
    gap: Spacing.md,
  },
  destinationListWide: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  destinationCard: {
    minHeight: 96,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  destinationCardWide: {
    flex: 1,
  },
  destinationIconTile: {
    width: 48,
    height: 48,
    flexShrink: 0,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.surfaceMuted,
  },
  destinationIcon: {
    width: 24,
    height: 24,
  },
  destinationText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  destinationTitle: {
    fontFamily: Fonts.medium,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '500',
    color: Colors.light.text,
  },
  destinationDescription: {
    fontFamily: Fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '400',
    color: Colors.light.textSecondary,
  },
  chevron: {
    width: 22,
    height: 22,
    flexShrink: 0,
  },
  pressed: {
    opacity: 0.72,
  },
});
