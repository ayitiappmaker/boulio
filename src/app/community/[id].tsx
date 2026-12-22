import { Image as HeroImage } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, Modal, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HorizontalCarousel } from '@/components/HorizontalCarousel';

import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { communityCopy, localizeCommunityProfile } from '@/lib/communityCopy';
import { getCommunityProfileActions, getCommunityProfileById,
  type CommunityProfile } from '@/lib/communityDiscovery';
import { useLanguage } from '@/lib/i18n';
import { getPublishedCommunityProfile } from '@/lib/communityData';
import { checkCommunityAvailability, useCommunityAccess } from '@/lib/communityAccess';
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
  const [selectedPhoto, setSelectedPhoto] = useState<number | null>(null);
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
  const gallery = profile?.publicationStatus === 'published'
    ? profile.galleryImages ?? []
    : [];

  useEffect(() => {
    setSelectedPhoto(null);
  }, [id]);

  useEffect(() => {
    if (profile?.publicationStatus === 'published') trackAnalyticsEvent('community_profile_viewed');
  }, [profile?.id, profile?.publicationStatus]);

  async function openContact(event: 'community_call_clicked' | 'community_whatsapp_clicked' |
    'community_website_clicked' | 'community_share_clicked', destination: string) {
    if (!await checkCommunityAvailability()) {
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
    <>
    <ScrollView style={styles.shell} contentContainerStyle={styles.container}>
      <View style={styles.content}>
        {!profile ? (
        <Pressable accessibilityRole="button" accessibilityLabel={copy.profile.back} onPress={goBack} style={styles.backButton}>
          <SymbolView name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }} size={21}
            tintColor={Colors.light.primary} style={styles.backIcon} />
          <Text style={styles.backText}>{copy.profile.back}</Text>
        </Pressable>
        ) : null}

        {loadState === 'loading' && !profile ? <ActivityIndicator accessibilityLabel={copy.loading} color={Colors.light.primary} /> : null}
        {loadState === 'error' ? <Text style={styles.body}>{copy.loadError}</Text> : null}
        {profile ? (
          <>
            <View style={styles.heroFrame}>
              <ProfilePhoto profile={profile} />

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={copy.profile.back}
                onPress={goBack}
                style={[styles.heroControl, styles.heroBack]}>
                <SymbolView
                  name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }}
                  size={21}
                  tintColor={Colors.light.text}
                  style={styles.backIcon}
                />
              </Pressable>

              {actions?.share ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={copy.profile.share}
                  onPress={() => {
                    void openContact('community_share_clicked', actions.share!);
                  }}
                  style={[styles.heroControl, styles.heroShare]}>
                  <SymbolView
                    name={{ ios: 'square.and.arrow.up', android: 'share', web: 'share' }}
                    size={21}
                    tintColor={Colors.light.primary}
                    style={styles.backIcon}
                  />
                </Pressable>
              ) : null}
            </View>

            <View style={styles.profilePanel}>
            <View style={styles.hero}>
              <View style={styles.nameRow}>
                <Text accessibilityRole="header" style={styles.name}>{profile.businessName || profile.name}</Text>
                {profile.publicationStatus === 'demo' ? <Text style={styles.demoBadge}>{copy.demoBadge}</Text> : null}
              </View>
              {profile.businessName && profile.businessName !== profile.name ? (
                <Text style={styles.businessName}>{profile.name}</Text>
              ) : null}
              <Text style={styles.category}>{profile.subcategory}</Text>
              <View style={styles.locationRow}>
                  <SymbolView
                    name={{ ios: 'mappin', android: 'location_on', web: 'location_on' }}
                    size={18}
                    tintColor={Colors.light.primary}
                    style={styles.locationIcon}
                  />
                  <Text style={styles.location}>{profile.city}, {profile.state}</Text>
                </View>
            </View>

            {profile.publicationStatus === 'demo' ? <Text style={styles.demoNotice}>{copy.demoNotice}</Text> : null}

            {actions && (actions.call || actions.whatsapp) ? (
              <View style={styles.actions}>
                {actions.call ? <Action primary label={copy.profile.call} icon={{ ios: 'phone', android: 'call', web: 'call' }}
                  onPress={() => { void openContact('community_call_clicked', actions.call!); }} /> : null}
                {actions.whatsapp ? <Action label={copy.profile.whatsapp}
                  icon={{ ios: 'message', android: 'chat', web: 'chat' }}
                  onPress={() => { void openContact('community_whatsapp_clicked', actions.whatsapp!); }} /> : null}
              </View>
            ) : null}

            <Section title={copy.profile.about}>
              <Text style={styles.body}>{profile.about || profile.description}</Text>
            </Section>

            {profile.services?.length ? (
              <Section title={copy.profile.services}>
                <View style={styles.serviceGrid}>
                {profile.services.map((service, index) => (
                  <View key={`${service.name}-${index}`} style={styles.serviceRow}>
                    <SymbolView
                      name={{ ios: 'briefcase', android: 'work', web: 'work' }}
                      size={18}
                      tintColor={Colors.light.primary}
                      style={styles.serviceIcon}
                    />
                    <View style={styles.serviceDetails}>
                      <Text style={styles.serviceName}>{service.name}</Text>
                    {service.price ? <Text style={styles.price}>{service.price}</Text> : null}
                    </View>
                  </View>
                ))}
                </View>
              </Section>
            ) : null}

            {profile.publicationStatus === 'published' &&
              !!profile.galleryImages?.length && (
                <Section title={copy.profile.gallery}>
                  <HorizontalCarousel
                    contentContainerStyle={styles.galleryContent}
                    leftLabel={copy.profile.galleryPrevious}
                    rightLabel={copy.profile.galleryNext}
                  >
                    {profile.galleryImages.map((image, index) => (
                      <GalleryPhoto
                        key={`${image.id}-${image.uri}`}
                        uri={image.uri}
                        label={`${copy.profile.galleryImage} ${index + 1}`}
                        unavailable={copy.profile.galleryUnavailable}
                        onPress={() => setSelectedPhoto(index)}
                      />
                    ))}
                  </HorizontalCarousel>
                </Section>
              )}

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

    {selectedPhoto !== null && gallery[selectedPhoto] ? (
      <GalleryViewer
        images={gallery}
        index={selectedPhoto}
        onSelect={setSelectedPhoto}
        onClose={() => setSelectedPhoto(null)}
        copy={copy}
      />
    ) : null}
    </>
  );
}

function GalleryPhoto({ uri, label, unavailable, onPress }: {
  uri: string;
  label: string;
  unavailable: string;
  onPress: () => void;
}) {
  const [failed, setFailed] = useState(false);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: failed }}
      disabled={failed}
      onPress={onPress}
      style={styles.galleryFrame}>
      {failed ? (
        <Text style={styles.galleryUnavailable}>
          {unavailable}
        </Text>
      ) : (
        <Image
          source={{ uri }}
          style={styles.galleryImage}
          resizeMode="contain"
          accessible
          accessibilityLabel={label}
          onError={() => setFailed(true)}
        />
      )}
    </Pressable>
  );
}

function GalleryViewer({
  images, index, onSelect, onClose, copy,
}: {
  images: NonNullable<CommunityProfile['galleryImages']>;
  index: number;
  onSelect: (index: number) => void;
  onClose: () => void;
  copy: (typeof communityCopy)[keyof typeof communityCopy];
}) {
  const insets = useSafeAreaInsets();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const image = images[index];

  function navigation(direction: -1 | 1) {
    const next = index + direction;
    const disabled = next < 0 || next >= images.length;

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={direction === -1
          ? copy.profile.galleryPrevious
          : copy.profile.galleryNext}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => onSelect(next)}
        style={[styles.viewerControl, disabled && styles.viewerDisabled]}>
        <SymbolView
          name={direction === -1
            ? { ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }
            : { ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
          size={26}
          tintColor="#FFFFFF"
          style={styles.viewerIcon}
        />
      </Pressable>
    );
  }

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={onClose}>
      <View style={[
        styles.viewer,
        {
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 16,
        },
      ]}>
        <View style={styles.viewerHeader}>
          <View style={styles.viewerControl} />
          <Text style={styles.viewerCounter}>
            {index + 1} / {images.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.close}
            onPress={onClose}
            style={styles.viewerControl}>
            <Text style={styles.viewerClose}>×</Text>
          </Pressable>
        </View>

        <View style={styles.viewerStage}>
          {failedUri === image.uri ? (
            <Text style={styles.viewerCounter}>
              {copy.profile.galleryUnavailable}
            </Text>
          ) : (
            <Image
              key={image.uri}
              source={{ uri: image.uri }}
              resizeMode="contain"
              accessibilityLabel={`${copy.profile.galleryImage} ${index + 1}`}
              onError={() => setFailedUri(image.uri)}
              style={styles.viewerImage}
            />
          )}
        </View>

        <View style={styles.viewerNavigation}>
          {navigation(-1)}
          {navigation(1)}
        </View>

        <View style={styles.viewerThumbnails}>
          {images.map((item, position) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${copy.profile.galleryImage} ${position + 1}`}
              accessibilityState={{ selected: position === index }}
              onPress={() => onSelect(position)}
              style={[
                styles.viewerThumbnail,
                position === index && styles.viewerThumbnailSelected,
              ]}>
              <Image
                source={{ uri: item.uri }}
                resizeMode="cover"
                style={styles.viewerThumbnailImage}
              />
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  );
}

function ProfilePhoto({ profile }: { profile: CommunityProfile }) {
  return <View style={styles.photo}>
    {profile.photoUri && profile.publicationStatus === 'published' ? (
      <HeroImage
        contentFit="cover"
        contentPosition="top center"
        source={{ uri: profile.photoUri }}
        style={styles.photoImage} accessibilityLabel={profile.name} />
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

function Action({ label, icon, onPress, primary = false }: {
  label: string;
  icon: { ios: 'phone' | 'message' | 'square.and.arrow.up'; android: 'call' | 'chat' | 'share'; web: 'call' | 'chat' | 'share' };
  onPress: () => void;
  primary?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[
    styles.actionButton,
    primary && styles.actionPrimary,
  ]}>
    <SymbolView name={icon} size={21} tintColor={primary ? Colors.light.background : Colors.light.primary}
      style={styles.actionIcon} />
    <Text style={[
      styles.actionText,
      primary && styles.actionPrimaryText,
    ]}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  viewer: {
    flex: 1,
    backgroundColor: '#111111',
    paddingHorizontal: 16,
    gap: 12,
  },
  viewerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  viewerControl: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerCounter: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    color: '#FFFFFF',
  },
  viewerClose: {
    fontSize: 32,
    color: '#FFFFFF',
  },
  viewerStage: {
    flex: 1,
    minHeight: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerImage: {
    width: '100%',
    height: '100%',
  },
  viewerNavigation: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  viewerIcon: {
    width: 26,
    height: 26,
  },
  viewerDisabled: {
    opacity: 0.3,
  },
  viewerThumbnails: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 6,
  },
  viewerThumbnail: {
    width: 52,
    height: 52,
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: 8,
    padding: 2,
    overflow: 'hidden',
  },
  viewerThumbnailSelected: {
    borderColor: '#FFFFFF',
  },
  viewerThumbnailImage: {
    width: '100%',
    height: '100%',
    borderRadius: 4,
  },
  shell: { flex: 1, backgroundColor: Colors.light.background },
  container: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm, paddingBottom: 16 },
  content: { width: '100%', maxWidth: Layout.readingMaxWidth, alignSelf: 'center', gap: Spacing.lg },
  backButton: { minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  backIcon: { width: 21, height: 21 },
  backText: { fontFamily: Fonts.medium, fontSize: 15, color: Colors.light.primary },
  heroFrame: {
    position: 'relative',
    width: '100%',
  },
  heroControl: {
    position: 'absolute',
    top: 12,
    width: 44,
    height: 44,
    borderRadius: Radius.round,
    backgroundColor: Colors.light.surface,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  heroBack: {
    left: 12,
  },
  heroShare: {
    right: 12,
  },
  profilePanel: {
    marginTop: -40,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    backgroundColor: Colors.light.surface,
    paddingHorizontal: Spacing.md,
    paddingTop: Spacing.md,
    gap: 10,
    zIndex: 1,
  },
  hero: { alignItems: 'stretch', gap: Spacing.xs },
  photo: { width: '100%', aspectRatio: 1.5, maxHeight: 260, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, backgroundColor: Colors.light.primarySoft },
  photoImage: {
    width: '100%',
    height: '100%',
  },
  photoIcon: { width: 66, height: 66 },
  galleryContent: {
    flexDirection: 'row',
    gap: Spacing.sm,
    paddingVertical: 2,
  },
  galleryFrame: {
    width: 240,
    height: 200,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.background,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryImage: {
    width: '100%',
    height: '100%',
  },
  galleryUnavailable: {
    fontFamily: Fonts.regular,
    fontSize: 13,
    color: Colors.light.textSecondary,
    textAlign: 'center',
    padding: Spacing.sm,
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', flexWrap: 'wrap', gap: Spacing.xs },
  name: { ...Typography.display, fontFamily: Fonts.extraBold, color: Colors.light.text, textAlign: 'left', marginTop: Spacing.sm },
  demoBadge: { fontFamily: Fonts.medium, fontSize: 11, lineHeight: 16, color: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft, paddingHorizontal: 7, paddingVertical: 2, borderRadius: Radius.round },
  businessName: { fontFamily: Fonts.medium, fontSize: 16, lineHeight: 23, color: Colors.light.textSecondary, textAlign: 'left' },
  category: { fontFamily: Fonts.medium, fontSize: 14, lineHeight: 21, color: Colors.light.primary, textAlign: 'left' },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  locationIcon: {
    width: 18,
    height: 18,
  },
  location: { fontFamily: Fonts.regular, fontSize: 14, lineHeight: 21, color: Colors.light.textSecondary },
  demoNotice: { fontFamily: Fonts.medium, fontSize: 13, lineHeight: 19, color: Colors.light.primary, textAlign: 'center' },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  actionButton: {
    flexGrow: 1,
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.surface,
  },
  actionPrimary: {
    backgroundColor: Colors.light.primary,
  },
  actionIcon: { width: 19, height: 19 },
  actionText: {
    fontFamily: Fonts.semiBold,
    fontSize: 13,
    color: Colors.light.primary,
  },
  actionPrimaryText: {
    color: Colors.light.background,
  },
  section: { gap: 6, borderTopWidth: 1, borderColor: Colors.light.border, paddingTop: 10 },
  sectionTitle: { fontFamily: Fonts.semiBold, fontSize: 18, lineHeight: 26, color: Colors.light.text },
  body: { fontFamily: Fonts.regular, fontSize: 15, lineHeight: 23, color: Colors.light.textSecondary },
  serviceGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 8,
  },
  serviceRow: {
    width: '48%',
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: 12,
    backgroundColor: Colors.light.surface,
  },
  serviceIcon: { width: 18, height: 18 },
  serviceDetails: { flex: 1, minWidth: 0 },
  serviceName: {
    fontFamily: Fonts.medium,
    fontSize: 13,
    lineHeight: 19,
    color: Colors.light.text,
  },
  price: { fontFamily: Fonts.medium, fontSize: 14, color: Colors.light.primary },
  website: { fontFamily: Fonts.medium, fontSize: 15, lineHeight: 23, color: Colors.light.primary },
  footer: { gap: 6, borderTopWidth: 1, borderColor: Colors.light.border, paddingTop: 10 },
  independentNotice: { fontFamily: Fonts.regular, fontSize: 13, lineHeight: 20, color: Colors.light.textSecondary },
  reportButton: { minHeight: Layout.minTouchTarget, justifyContent: 'center', alignSelf: 'flex-start' },
  reportText: { fontFamily: Fonts.medium, fontSize: 14, color: Colors.light.textTertiary },
  reportUnavailable: { fontFamily: Fonts.regular, fontSize: 12, lineHeight: 18, color: Colors.light.textTertiary },
  missing: { gap: Spacing.xs, paddingTop: Spacing.xl },
  missingTitle: { fontFamily: Fonts.semiBold, fontSize: 20, lineHeight: 28, color: Colors.light.text },
});
