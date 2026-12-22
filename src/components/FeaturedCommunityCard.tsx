import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';
import type { CommunityProfile } from '@/lib/communityDiscovery';

export function FeaturedCommunityCard({
  profile,
  category,
  onPress,
}: {
  profile: CommunityProfile;
  category: string;
  onPress: () => void;
}) {
  const name = profile.businessName || profile.name;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}. ${category}. ${profile.city}, ${profile.state}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        pressed && styles.pressed,
      ]}>
      <View style={styles.photo}>
        {profile.photoUri ? (
          <Image
            source={{ uri: profile.photoUri }}
            style={styles.image}
            resizeMode="cover"
          />
        ) : (
          <SymbolView
            name={{
              ios: 'person.crop.square',
              android: 'person',
              web: 'person',
            }}
            size={42}
            tintColor={Colors.light.primary}
            style={styles.placeholder}
          />
        )}
      </View>

      <View style={styles.content}>
        <View style={styles.categoryPill}>
          <Text numberOfLines={1} style={styles.category}>
            {category}
          </Text>
        </View>

        <Text numberOfLines={2} style={styles.name}>
          {name}
        </Text>

        <View style={styles.locationRow}>
          <SymbolView
            name={{
              ios: 'mappin',
              android: 'location_on',
              web: 'location_on',
            }}
            size={14}
            tintColor={Colors.light.textSecondary}
            style={styles.pin}
          />
          <Text numberOfLines={1} style={styles.location}>
            {profile.city}, {profile.state}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: 168,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    overflow: 'hidden',
  },
  photo: {
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.primarySoft,
  },
  image: {
    width: '100%',
    height: '100%',
  },
  placeholder: {
    width: 42,
    height: 42,
  },
  content: {
    padding: Spacing.sm,
    gap: 6,
  },
  categoryPill: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    marginTop: -22,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.round,
    backgroundColor: Colors.light.primary,
  },
  category: {
    fontFamily: Fonts.medium,
    fontSize: 11,
    color: '#FFFFFF',
  },
  name: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    lineHeight: 20,
    color: Colors.light.text,
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  pin: {
    width: 14,
    height: 14,
  },
  location: {
    flex: 1,
    fontFamily: Fonts.regular,
    fontSize: 12,
    color: Colors.light.textSecondary,
  },
  pressed: {
    opacity: 0.75,
  },
});
