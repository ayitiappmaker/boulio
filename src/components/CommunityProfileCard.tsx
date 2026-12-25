import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { Colors, Fonts, Radius } from '@/constants/theme';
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
        <Text style={styles.location}>
            {profile.city}, {profile.state}
          </Text>
        </View>
      </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '48%',
    minWidth: 0,
    gap: 7,
  },
  photo: {
    width: '100%',
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: 10,
    backgroundColor: Colors.light.primarySoft,
  },
  photoImage: {
    width: '100%',
    height: '100%',
  },
  photoIcon: { width: 30, height: 30 },
  content: { minWidth: 0, gap: 2 },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
  },
  name: {
    fontFamily: Fonts.medium,
    fontSize: 15,
    lineHeight: 20,
    color: Colors.light.text,
  },
  demoBadge: {
    fontFamily: Fonts.medium,
    fontSize: 11,
    color: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.round,
  },
  category: {
    fontFamily: Fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  location: {
    fontFamily: Fonts.regular,
    fontSize: 12,
    lineHeight: 17,
    color: Colors.light.textSecondary,
  },
  pressed: { opacity: 0.72 },
});
