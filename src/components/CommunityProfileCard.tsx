import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';
import type { CommunityProfile } from '@/lib/communityDiscovery';

export function CommunityProfileCard({ profile, category, demoLabel, onPress }: {
  profile: CommunityProfile;
  category: string;
  demoLabel: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${profile.businessName || profile.name}${profile.businessName ? `. ${profile.name}` : ''}. ${category}. ${profile.city}, ${profile.state}${profile.publicationStatus === 'demo' ? `. ${demoLabel}` : ''}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      <View style={styles.photo}>
        {profile.photoUri ? (
          <Image source={{ uri: profile.photoUri }} style={styles.photoImage} accessibilityLabel={profile.name} />
        ) : (
          <SymbolView name={{ ios: 'person.crop.square', android: 'person', web: 'person' }}
            size={30} tintColor={Colors.light.primary} style={styles.photoIcon} />
        )}
      </View>
      <View style={styles.content}>
        <View style={styles.titleRow}>
          <Text style={styles.name}>{profile.businessName || profile.name}</Text>
          {profile.publicationStatus === 'demo' ? <Text style={styles.demoBadge}>{demoLabel}</Text> : null}
        </View>
        <Text style={styles.category}>{profile.subcategory}</Text>
        <View style={styles.locationRow}>
          <SymbolView
            name={{ ios: 'mappin', android: 'location_on', web: 'location_on' }}
            size={15}
            tintColor={Colors.light.primary}
            style={styles.locationIcon}
          />
          <Text numberOfLines={1} style={styles.location}>
            {profile.city}, {profile.state}
          </Text>
        </View>

        {profile.services?.length ? (
          <View style={styles.serviceTags}>
            {profile.services.slice(0, 3).map((service, index) => (
              <View
                key={`${service.name}-${index}`}
                style={styles.serviceTag}>
                <Text numberOfLines={1} style={styles.serviceTagText}>
                  {service.name}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
      <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
        size={18} tintColor={Colors.light.textSecondary} style={styles.chevron} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 128,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.surface,
  },
  photo: {
    width: 104,
    height: 104,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: Radius.md,
    backgroundColor: Colors.light.primarySoft,
  },
  photoImage: { width: '100%', height: '100%' },
  photoIcon: { width: 30, height: 30 },
  content: { flex: 1, minWidth: 0, gap: 5 },
  titleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.xs },
  name: { fontFamily: Fonts.bold, fontSize: 17, lineHeight: 23, color: Colors.light.text },
  demoBadge: {
    fontFamily: Fonts.medium,
    fontSize: 11,
    lineHeight: 16,
    color: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: Radius.round,
  },
  category: { fontFamily: Fonts.medium, fontSize: 13, lineHeight: 18, color: Colors.light.primary },
  description: { fontFamily: Fonts.regular, fontSize: 14, lineHeight: 20, color: Colors.light.textSecondary },
  location: { fontFamily: Fonts.regular, fontSize: 13, lineHeight: 18, color: Colors.light.textSecondary },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  locationIcon: {
    width: 15,
    height: 15,
  },
  serviceTags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 2,
  },
  serviceTag: {
    maxWidth: '100%',
    backgroundColor: Colors.light.surfaceMuted,
    borderRadius: Radius.round,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  serviceTagText: {
    fontFamily: Fonts.medium,
    fontSize: 11,
    lineHeight: 15,
    color: Colors.light.text,
  },
  chevron: { width: 18, height: 18, flexShrink: 0 },
  pressed: { opacity: 0.72 },
});
