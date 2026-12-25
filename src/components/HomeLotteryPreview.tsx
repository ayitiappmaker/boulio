import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, Fonts } from '@/constants/theme';
import { useLanguage } from '@/lib/i18n';
import { formatLotteryDigits } from '@/lib/lotteryNumbers';
import type { PublicLotteryResult } from '@/lib/publicData';

type Props = {
  results: PublicLotteryResult[];
  onPress: () => void;
};

const copy = {
  ht: { title: 'Dènye rezilta', unavailable: 'Pa disponib' },
  en: { title: 'Latest results', unavailable: 'Unavailable' },
  fr: { title: 'Derniers résultats', unavailable: 'Indisponible' },
  es: { title: 'Últimos resultados', unavailable: 'No disponible' },
  pt: { title: 'Últimos resultados', unavailable: 'Indisponível' },
};

export function HomeLotteryPreview({ results, onPress }: Props) {
  const language = useLanguage();
  const labels = copy[language];
  const latest = results[0];

  const matching = !latest ? [] : results.filter(
    (result) =>
      result.state === latest.state &&
      result.draw === latest.draw &&
      result.date === latest.date
  );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        latest
          ? `${labels.title}. ${latest.state}. ${latest.draw}. ${latest.date}`
          : `${labels.title}. ${labels.unavailable}`
      }
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        pressed && styles.pressed,
      ]}>
      <View style={styles.header}>
        <Text style={styles.title}>{labels.title}</Text>
        <Text style={styles.arrow}>›</Text>
      </View>

      <Text style={styles.meta}>
        {latest
          ? `${latest.state} · ${latest.draw} · ${latest.date}`
          : labels.unavailable}
      </Text>

      <View style={styles.games}>
        {(['Pick 3', 'Pick 4'] as const).map((game) => {
          const result = matching.find(
            (item) => item.game === game
          );

          const digits = result
            ? formatLotteryDigits(
                result.game,
                result.winningNumbers
              )
            : null;

          const isPick4 = game === 'Pick 4';

          const values = digits
            ? digits.split('')
            : Array.from(
                { length: isPick4 ? 4 : 3 },
                () => '–'
              );

          return (
            <View key={game} style={styles.game}>
              <Text style={styles.gameLabel}>{game}</Text>

              <View style={styles.numbers}>
                {values.map((digit, index) => (
                  <View
                    key={index}
                    style={[
                      styles.ball,
                      isPick4 && styles.ballYellow,
                    ]}>
                    <Text style={styles.digit}>{digit}</Text>
                  </View>
                ))}
              </View>
            </View>
          );
        })}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.light.border,
    gap: 4,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    flex: 1,
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    lineHeight: 20,
    color: Colors.light.text,
  },
  meta: {
    fontFamily: Fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
  },
  arrow: {
    fontSize: 22,
    lineHeight: 24,
    color: Colors.light.primary,
  },
  games: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 12,
    rowGap: 8,
    marginTop: 4,
  },
  game: {
    flexGrow: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  gameLabel: {
    fontFamily: Fonts.medium,
    fontSize: 12,
    color: Colors.light.textSecondary,
  },
  numbers: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  ball: {
    minWidth: 23,
    minHeight: 23,
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderRadius: 20,
    backgroundColor: Colors.light.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ballYellow: {
    backgroundColor: '#FFF5D4',
  },
  digit: {
    fontFamily: Fonts.medium,
    fontSize: 14,
    color: Colors.light.text,
  },
  pressed: {
    opacity: 0.75,
  },
});
