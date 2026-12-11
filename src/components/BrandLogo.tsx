import { Image } from 'expo-image';
import { StyleSheet } from 'react-native';

const logo = require('@/assets/images/branding/boulio-logo.png');

// The uploaded PNG is 1600×845. Both sides are set from that ratio so the header cannot stretch it.
const LOGO_HEIGHT = 40;
const LOGO_WIDTH = LOGO_HEIGHT * (1600 / 845);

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
    width: LOGO_WIDTH,
    height: LOGO_HEIGHT,
    flexGrow: 0,
    flexShrink: 0,
  },
});
