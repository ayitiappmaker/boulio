import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { Colors, Fonts, Radius } from '@/constants/theme';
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
        <Text numberOfLines={2} style={styles.name}>
          {name}
        </Text>

        <Text numberOfLines={1} style={styles.category}>
          {category}
        </Text>

        <Text numberOfLines={1} style={styles.location}>
          {profile.city}, {profile.state}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '100%',
    minWidth: 0,
  },
  photo: {
    aspectRatio: 1,
    borderRadius: Radius.sm,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.surfaceMuted,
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
    paddingTop: 7,
    gap: 2,
  },
  name: {
    fontFamily: Fonts.medium,
    fontSize: 15,
    lineHeight: 20,
    color: Colors.light.text,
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
  pressed: {
    opacity: 0.75,
  },
});
