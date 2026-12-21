import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Colors, Fonts, Spacing } from '@/constants/theme';
import { t } from '@/lib/i18n';
import { formatLotteryDigits } from '@/lib/lotteryNumbers';
import type { PublicLotteryResult } from '@/lib/publicData';

type Props = {
  results: PublicLotteryResult[];
  onPress: () => void;
};

export function HomeLotteryPreview({ results, onPress }: Props) {
  if (results.length === 0) return null;

  return (
    <View style={styles.section}>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={styles.heading}>
        <Text style={styles.title}>{t('lotteryResultsHeading')}</Text>
        <Text style={styles.arrow}>›</Text>
      </Pressable>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.list}>
        {results.slice(0, 12).map((result) => {
          const digits = formatLotteryDigits(
            result.game,
            result.winningNumbers,
          );

          if (!digits) return null;

          return (
            <Pressable
              key={`${result.state}-${result.draw}-${result.game}-${result.date}`}
              accessibilityRole="button"
              accessibilityLabel={`${result.state}, ${result.draw}, ${result.game}, ${digits.split('').join(' ')}`}
              onPress={onPress}
              style={styles.card}>
              <Text style={styles.state}>{result.state}</Text>
              <Text style={styles.meta}>
                {result.draw} · {result.game}
              </Text>
              <View style={styles.numbers}>
                {digits.split('').map((digit, index) => (
                  <View key={index} style={styles.ball}>
                    <Text style={styles.digit}>{digit}</Text>
                  </View>
                ))}
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.sm,
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
  },
  title: {
    fontFamily: Fonts.semiBold,
    fontSize: 17,
    color: Colors.light.text,
  },
  arrow: {
    fontSize: 26,
    color: Colors.light.primary,
  },
  list: {
    gap: Spacing.sm,
  },
  card: {
    minWidth: 152,
    padding: 12,
    gap: 6,
    borderRadius: 12,
    backgroundColor: Colors.light.surfaceMuted,
  },
  state: {
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    color: Colors.light.text,
  },
  meta: {
    fontFamily: Fonts.regular,
    fontSize: 12,
    color: Colors.light.textSecondary,
  },
  numbers: {
    flexDirection: 'row',
    gap: 5,
    marginTop: 4,
  },
  ball: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.primary,
  },
  digit: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    color: '#FFFFFF',
  },
});
