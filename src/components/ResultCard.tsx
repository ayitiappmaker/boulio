import { StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';
import { t } from '@/lib/i18n';
import { formatLotteryDigits } from '@/lib/lotteryNumbers';
import type { PublicLotteryResult } from '@/lib/publicData';
import type { LotteryGame } from '@/lib/types';

type ResultCardProps = {
  results: PublicLotteryResult[];
};

const DAYTIME_SURFACE = Colors.light.primarySoft;
const EVENING_SURFACE = '#FBF6E4';

export function ResultCard({ results }: ResultCardProps) {
  const [firstResult] = results;
  const pick3 = results.find((result) => result.game === 'Pick 3');
  const pick4 = results.find((result) => result.game === 'Pick 4');

  if (!firstResult) {
    return null;
  }

  const daytime = firstResult.draw === 'Morning' || firstResult.draw === 'Midday';
  const sessionLabel = firstResult.draw === 'Morning' ? t('morningSession')
    : firstResult.draw === 'Midday' ? t('lotteryDaytime')
      : firstResult.draw === 'Night' ? t('nightSession') : t('lotteryEvening');

  return (
    <View style={[styles.card, daytime ? styles.dayCard : styles.eveningCard]}>
      <View style={styles.copy}>
        <Text style={styles.state}>{firstResult.state}</Text>
        <View style={styles.sessionRow}>
          <SymbolView
            name={daytime
              ? { ios: 'sun.max', android: 'wb_sunny', web: 'wb_sunny' }
              : { ios: 'moon', android: 'dark_mode', web: 'dark_mode' }}
            size={16}
            tintColor={Colors.light.textSecondary}
            style={styles.sessionIcon}
          />
          <Text style={styles.session}>{sessionLabel}</Text>
        </View>
      </View>
      <View style={styles.numbers}>
        <ResultNumber game="Pick 3" numbers={pick3?.winningNumbers} />
        <ResultNumber game="Pick 4" numbers={pick4?.winningNumbers} />
      </View>
    </View>
  );
}

function ResultNumber({ game, numbers }: { game: LotteryGame; numbers?: string[] }) {
  const value = numbers ? formatLotteryDigits(game, numbers) : null;
  if (!value) {
    return null;
  }

  return (
    <View accessibilityLabel={`${game}: ${value}`} style={styles.numberBox}>
      <Text style={styles.gameLabel}>{game}</Text>
      <Text selectable style={styles.numberValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 76,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  dayCard: {
    backgroundColor: DAYTIME_SURFACE,
    borderColor: '#D5E6E0',
  },
  eveningCard: {
    backgroundColor: EVENING_SURFACE,
    borderColor: '#F0E4B8',
  },
  copy: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 112,
    minWidth: 96,
    gap: 2,
  },
  state: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    color: Colors.light.text,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  sessionIcon: {
    width: 16,
    height: 16,
  },
  session: {
    flexShrink: 1,
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  numbers: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 150,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: Spacing.xs,
  },
  numberBox: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 72,
    minWidth: 68,
    borderRadius: 12,
    backgroundColor: Colors.light.primary,
    paddingHorizontal: 8,
    paddingVertical: 6,
    alignItems: 'center',
  },
  gameLabel: {
    fontFamily: Fonts.medium,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    color: '#FFFFFF',
  },
  numberValue: {
    fontFamily: Fonts.semiBold,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '600',
    color: '#FFFFFF',
    letterSpacing: 0.4,
  },
});
