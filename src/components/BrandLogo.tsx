import { Image } from 'expo-image';
import { StyleSheet } from 'react-native';

const logo = require('@/assets/images/branding/boulio-logo.png');

export function BrandLogo() {
  return (
    <Image
      accessibilityLabel="Boulio"
      accessible
      contentFit="contain"
      source={logo}
      style={styles.logo}
    />
  );
}

const styles = StyleSheet.create({
  logo: {
    height: 44,
    aspectRatio: 1600 / 845,
  },
});
