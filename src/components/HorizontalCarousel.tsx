import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { Colors, Radius, Spacing } from '@/constants/theme';

export function HorizontalCarousel({
  children,
  contentContainerStyle,
  leftLabel,
  rightLabel,
  hideArrows = false,
}: {
  children: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  leftLabel: string;
  rightLabel: string;
  hideArrows?: boolean;
}) {
  const scrollRef = useRef<ScrollView>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [contentWidth, setContentWidth] = useState(0);
  const [offset, setOffset] = useState(0);

  const maxOffset = Math.max(0, contentWidth - viewportWidth);
  const overflowing = viewportWidth > 0 && maxOffset > 2;
  const showArrows = !hideArrows && Platform.OS === 'web' && overflowing;
  const canGoLeft = offset > 2;
  const canGoRight = offset < maxOffset - 2;

  function move(direction: -1 | 1) {
    const distance = Math.max(100, viewportWidth * 0.75);
    const next = Math.max(
      0,
      Math.min(maxOffset, offset + direction * distance)
    );

    scrollRef.current?.scrollTo({
      x: next,
      animated: true,
    });
  }

  function arrow(direction: -1 | 1) {
    const enabled = direction === -1 ? canGoLeft : canGoRight;

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          direction === -1 ? leftLabel : rightLabel
        }
        accessibilityState={{ disabled: !enabled }}
        disabled={!enabled}
        onPress={() => move(direction)}
        style={[
          styles.arrow,
          !enabled && styles.arrowDisabled,
        ]}>
        <SymbolView
          name={direction === -1
            ? {
                ios: 'chevron.left',
                android: 'chevron_left',
                web: 'chevron_left',
              }
            : {
                ios: 'chevron.right',
                android: 'chevron_right',
                web: 'chevron_right',
              }}
          size={20}
          tintColor={Colors.light.primary}
          style={styles.icon}
        />
      </Pressable>
    );
  }

  return (
    <View style={styles.container}>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        onLayout={(event) =>
          setViewportWidth(event.nativeEvent.layout.width)
        }
        onContentSizeChange={(width) =>
          setContentWidth(width)
        }
        onScroll={(event) =>
          setOffset(event.nativeEvent.contentOffset.x)
        }
        contentContainerStyle={contentContainerStyle}>
        {children}
      </ScrollView>

      {showArrows ? (
        <View style={styles.navigation}>
          {arrow(-1)}
          {arrow(1)}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    minWidth: 0,
  },
  navigation: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: Spacing.xs,
    marginTop: Spacing.xs,
  },
  arrow: {
    width: 44,
    height: 44,
    borderRadius: Radius.round,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrowDisabled: {
    opacity: 0.3,
  },
  icon: {
    width: 20,
    height: 20,
  },
});
