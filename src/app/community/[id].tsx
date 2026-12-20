import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { communityCopy, localizeCommunityProfile } from '@/lib/communityCopy';
import { COMMUNITY_DEMO_ENABLED, getCommunityProfileActions, getCommunityProfileById,
  type CommunityProfile } from '@/lib/communityDiscovery';
import { useLanguage } from '@/lib/i18n';
import { getPublishedCommunityProfile } from '@/lib/communityData';
import { checkCommunityBetaEligibility, useCommunityAccess } from '@/lib/communityAccess';
import { trackAnalyticsEvent } from '@/lib/analytics';

export default function CommunityProfileScreen() {
  const access = useCommunityAccess();
  if (access === 'checking') return <View style={styles.shell}><ActivityIndicator color={Colors.light.primary} /></View>;
  return access === 'allowed' ? <ProfilePage /> : <Redirect href="/" />;
}

function ProfilePage() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string | string[] }>();
  const language = useLanguage();
  const copy = communityCopy[language];
  const [published, setPublished] = useState<CommunityProfile | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let active = true;
    if (typeof id !== 'string' || id.startsWith('demo-')) { setLoadState('ready'); return; }
    getPublishedCommunityProfile(id).then((item) => {
      if (active) { setPublished(item); setLoadState('ready'); }
    }).catch(() => { if (active) setLoadState('error'); });
    return () => { active = false; };
  }, [id]);
  const source = getCommunityProfileById(id) ?? published;
  const profile = source ? (source.publicationStatus === 'demo' ? localizeCommunityProfile(source, language) :
    { ...source, subcategory: copy.subcategories[source.subcategoryKey] }) : null;
  const actions = profile ? getCommunityProfileActions(profile) : null;

  useEffect(() => {
    if (profile?.publicationStatus === 'published') trackAnalyticsEvent('community_profile_viewed');
  }, [profile?.id, profile?.publicationStatus]);

  async function openContact(event: 'community_call_clicked' | 'community_whatsapp_clicked' |
    'community_website_clicked' | 'community_share_clicked', destination: string) {
    if (!COMMUNITY_DEMO_ENABLED && !await checkCommunityBetaEligibility()) {
      router.replace('/');
      return;
    }
    trackAnalyticsEvent(event);
    if (event === 'community_share_clicked') await Share.share({ message: destination });
    else await Linking.openURL(destination);
  }

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/community');
  }

  return (
    <ScrollView style={styles.shell} contentContainerStyle={styles.container}>
      <View style={styles.content}>
        <Pressable accessibilityRole="button" accessibilityLabel={copy.profile.back} onPress={goBack} style={styles.backButton}>
          <SymbolView name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }} size={21}
            tintColor={Colors.light.primary} style={styles.backIcon} />
          <Text style={styles.backText}>{copy.profile.back}</Text>
        </Pressable>

        {loadState === 'loading' && !profile ? <ActivityIndicator accessibilityLabel={copy.loading} color={Colors.light.primary} /> : null}
        {loadState === 'error' ? <Text style={styles.body}>{copy.loadError}</Text> : null}
        {profile ? (
          <>
            <View style={styles.hero}>
              <ProfilePhoto profile={profile} />
              <View style={styles.nameRow}>
                <Text accessibilityRole="header" style={styles.name}>{profile.name}</Text>
                {profile.publicationStatus === 'demo' ? <Text style={styles.demoBadge}>{copy.demoBadge}</Text> : null}
              </View>
              {profile.businessName && profile.businessName !== profile.name ? (
                <Text style={styles.businessName}>{profile.businessName}</Text>
              ) : null}
              <Text style={styles.category}>{copy.categories[profile.category]} · {profile.subcategory}</Text>
              <Text style={styles.location}>{profile.city}, {profile.state}</Text>
            </View>

            {profile.publicationStatus === 'demo' ? <Text style={styles.demoNotice}>{copy.demoNotice}</Text> : null}

            {actions && (actions.call || actions.whatsapp || actions.share) ? (
              <View style={styles.actions}>
                {actions.call ? <Action label={copy.profile.call} icon={{ ios: 'phone', android: 'call', web: 'call' }}
                  onPress={() => { void openContact('community_call_clicked', actions.call!); }} /> : null}
                {actions.whatsapp ? <Action label={copy.profile.whatsapp}
                  icon={{ ios: 'message', android: 'chat', web: 'chat' }}
                  onPress={() => { void openContact('community_whatsapp_clicked', actions.whatsapp!); }} /> : null}
                {actions.share ? <Action label={copy.profile.share}
                  icon={{ ios: 'square.and.arrow.up', android: 'share', web: 'share' }}
                  onPress={() => { void openContact('community_share_clicked', actions.share!); }} /> : null}
              </View>
            ) : null}

            <Section title={copy.profile.about}>
              <Text style={styles.body}>{profile.about || profile.description}</Text>
            </Section>

            {profile.services?.length ? (
              <Section title={copy.profile.services}>
                {profile.services.map((service, index) => (
                  <View key={`${service.name}-${index}`} style={styles.serviceRow}>
                    <Text style={styles.serviceName}>{service.name}</Text>
                    {service.price ? <Text style={styles.price}>{service.price}</Text> : null}
                  </View>
                ))}
              </Section>
            ) : null}

            <Section title={copy.profile.serviceArea}>
              <Text style={styles.body}>{profile.serviceArea || `${profile.city}, ${profile.state}`}</Text>
            </Section>

            {profile.languagesSpoken?.length ? (
              <Section title={copy.profile.languages}>
                <Text style={styles.body}>{profile.languagesSpoken.map((item) => copy.profile.languageNames[item]).join(' · ')}</Text>
              </Section>
            ) : null}

            {actions?.website ? (
              <Section title={copy.profile.website}>
                <Pressable accessibilityRole="link" onPress={() => { void openContact('community_website_clicked', actions.website!); }}>
                  <Text style={styles.website}>{actions.website}</Text>
                </Pressable>
              </Section>
            ) : null}

            <View style={styles.footer}>
              <Text style={styles.independentNotice}>{copy.profile.independentNotice}</Text>
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: true }} disabled style={styles.reportButton}>
                <Text style={styles.reportText}>{copy.profile.report}</Text>
              </Pressable>
              <Text style={styles.reportUnavailable}>{copy.profile.reportUnavailable}</Text>
            </View>
          </>
        ) : loadState === 'ready' ? (
          <View style={styles.missing}>
            <Text accessibilityRole="header" style={styles.missingTitle}>{copy.profile.missingTitle}</Text>
            <Text style={styles.body}>{copy.profile.missingDetail}</Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

function ProfilePhoto({ profile }: { profile: CommunityProfile }) {
  return <View style={styles.photo}>
    {profile.photoUri && profile.publicationStatus === 'published' ? (
      <Image source={{ uri: profile.photoUri }} style={styles.photoImage} accessibilityLabel={profile.name} />
    ) : (
      <SymbolView name={{ ios: 'person.crop.square', android: 'person', web: 'person' }} size={66}
        tintColor={Colors.light.primary} style={styles.photoIcon} />
    )}
  </View>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
    {children}
  </View>;
}

function Action({ label, icon, onPress }: {
  label: string;
  icon: { ios: 'phone' | 'message' | 'square.and.arrow.up'; android: 'call' | 'chat' | 'share'; web: 'call' | 'chat' | 'share' };
  onPress: () => void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.actionButton}>
    <SymbolView name={icon} size={21} tintColor={Colors.light.background} style={styles.actionIcon} />
    <Text style={styles.actionText}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: Colors.light.background },
  container: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm, paddingBottom: Spacing.xxxl },
  content: { width: '100%', maxWidth: Layout.readingMaxWidth, alignSelf: 'center', gap: Spacing.lg },
  backButton: { minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  backIcon: { width: 21, height: 21 },
  backText: { fontFamily: Fonts.medium, fontSize: 15, color: Colors.light.primary },
  hero: { alignItems: 'center', gap: Spacing.xs },
  photo: { width: 132, height: 132, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    borderRadius: Radius.lg, backgroundColor: Colors.light.primarySoft },
  photoImage: { width: '100%', height: '100%' },
  photoIcon: { width: 66, height: 66 },
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: Spacing.xs },
  name: { ...Typography.display, fontFamily: Fonts.semiBold, color: Colors.light.text, textAlign: 'center' },
  demoBadge: { fontFamily: Fonts.medium, fontSize: 11, lineHeight: 16, color: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft, paddingHorizontal: 7, paddingVertical: 2, borderRadius: Radius.round },
  businessName: { fontFamily: Fonts.medium, fontSize: 16, lineHeight: 23, color: Colors.light.textSecondary, textAlign: 'center' },
  category: { fontFamily: Fonts.medium, fontSize: 14, lineHeight: 21, color: Colors.light.primary, textAlign: 'center' },
  location: { fontFamily: Fonts.regular, fontSize: 14, lineHeight: 21, color: Colors.light.textSecondary },
  demoNotice: { fontFamily: Fonts.medium, fontSize: 13, lineHeight: 19, color: Colors.light.primary, textAlign: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: Spacing.xs },
  actionButton: { minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', gap: Spacing.xs,
    paddingHorizontal: Spacing.md, borderRadius: Radius.control, backgroundColor: Colors.light.primary },
  actionIcon: { width: 21, height: 21 },
  actionText: { fontFamily: Fonts.semiBold, fontSize: 14, color: Colors.light.background },
  section: { gap: Spacing.xs, borderTopWidth: 1, borderColor: Colors.light.border, paddingTop: Spacing.md },
  sectionTitle: { fontFamily: Fonts.semiBold, fontSize: 18, lineHeight: 26, color: Colors.light.text },
  body: { fontFamily: Fonts.regular, fontSize: 15, lineHeight: 23, color: Colors.light.textSecondary },
  serviceRow: { minHeight: 36, flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.sm, alignItems: 'center' },
  serviceName: { flex: 1, fontFamily: Fonts.medium, fontSize: 15, lineHeight: 22, color: Colors.light.text },
  price: { fontFamily: Fonts.medium, fontSize: 14, color: Colors.light.primary },
  website: { fontFamily: Fonts.medium, fontSize: 15, lineHeight: 23, color: Colors.light.primary },
  footer: { gap: Spacing.xs, borderTopWidth: 1, borderColor: Colors.light.border, paddingTop: Spacing.md },
  independentNotice: { fontFamily: Fonts.regular, fontSize: 13, lineHeight: 20, color: Colors.light.textSecondary },
  reportButton: { minHeight: Layout.minTouchTarget, justifyContent: 'center', alignSelf: 'flex-start' },
  reportText: { fontFamily: Fonts.medium, fontSize: 14, color: Colors.light.textTertiary },
  reportUnavailable: { fontFamily: Fonts.regular, fontSize: 12, lineHeight: 18, color: Colors.light.textTertiary },
  missing: { gap: Spacing.xs, paddingTop: Spacing.xl },
  missingTitle: { fontFamily: Fonts.semiBold, fontSize: 20, lineHeight: 28, color: Colors.light.text },
});
