import { StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';
import { t } from '@/lib/i18n';
import type { PublicLotteryResult } from '@/lib/publicData';

type ResultCardProps = {
  results: PublicLotteryResult[];
};

export function ResultCard({ results }: ResultCardProps) {
  const [firstResult] = results;
  const pick3 = results.find((result) => result.game === 'Pick 3');
  const pick4 = results.find((result) => result.game === 'Pick 4');

  if (!firstResult) {
    return null;
  }

  const morning = firstResult.draw === 'Midday';
  const sessionLabel = morning ? t('lotteryMorning') : t('lotteryEvening');

  return (
    <View style={styles.card}>
      <View style={styles.iconTile}>
        <SymbolView
          name={{ ios: 'mappin', android: 'location_on', web: 'location_on' }}
          size={22}
          tintColor={Colors.light.primary}
          style={styles.icon}
        />
      </View>
      <View style={styles.copy}>
        <Text style={styles.state}>{firstResult.state}</Text>
        <View style={styles.sessionRow}>
          <SymbolView
            name={morning
              ? { ios: 'sun.max', android: 'wb_sunny', web: 'wb_sunny' }
              : { ios: 'moon', android: 'dark_mode', web: 'dark_mode' }}
            size={14}
            tintColor={Colors.light.textSecondary}
            style={styles.sessionIcon}
          />
          <Text style={styles.session}>{sessionLabel}</Text>
        </View>
      </View>
      <View style={styles.pills}>
        {pick3 ? <NumberPill game="Pick 3" numbers={pick3.winningNumbers} tone="green" /> : null}
        {pick4 ? <NumberPill game="Pick 4" numbers={pick4.winningNumbers} tone="yellow" /> : null}
      </View>
    </View>
  );
}

function NumberPill({
  game,
  numbers,
  tone,
}: {
  game: 'Pick 3' | 'Pick 4';
  numbers: string[];
  tone: 'green' | 'yellow';
}) {
  const value = formatWinningNumbers(numbers);
  return (
    <View
      accessibilityLabel={`${game}: ${numbers.join(', ')}`}
      style={[styles.pill, tone === 'yellow' && styles.pillYellow]}>
      <Text style={[styles.pillLabel, tone === 'yellow' && styles.pillLabelDark]}>{game}</Text>
      <Text selectable style={[styles.pillValue, tone === 'yellow' && styles.pillLabelDark]}>{value}</Text>
    </View>
  );
}

function formatWinningNumbers(numbers: string[]) {
  const tokens = numbers.map((number) => number.trim()).filter(Boolean);
  if (tokens.length > 1 && tokens.every((token) => token.length === 1)) {
    return tokens.join('');
  }
  return tokens.join(' ');
}

const styles = StyleSheet.create({
  card: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.sm,
  },
  iconTile: {
    width: 44,
    height: 44,
    flexShrink: 0,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.primarySoft,
  },
  icon: {
    width: 22,
    height: 22,
  },
  copy: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 72,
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
    width: 14,
    height: 14,
  },
  session: {
    fontFamily: Fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  pills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    flexShrink: 1,
    justifyContent: 'flex-end',
    gap: 6,
    maxWidth: '58%',
  },
  pill: {
    minWidth: 64,
    borderRadius: 12,
    backgroundColor: Colors.light.primary,
    paddingHorizontal: 8,
    paddingVertical: 6,
    alignItems: 'center',
  },
  pillYellow: {
    backgroundColor: Colors.light.brandYellow,
  },
  pillLabel: {
    fontFamily: Fonts.medium,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    color: '#FFFFFF',
  },
  pillLabelDark: {
    color: Colors.light.text,
  },
  pillValue: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '600',
    color: '#FFFFFF',
  },
});
