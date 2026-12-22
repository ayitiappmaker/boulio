import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, Fonts, Radius, Spacing } from '@/constants/theme';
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
      accessibilityLabel={latest ? `${labels.title}. ${latest.state}. ${latest.draw}. ${latest.date}` : `${labels.title}. ${labels.unavailable}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.header}>
        <View style={styles.logo}>
          <View style={[styles.logoBall, styles.logoGreen]}>
            <Text style={styles.logoWhite}>3</Text>
          </View>
          <View style={[styles.logoBall, styles.logoYellow]}>
            <Text style={styles.logoDark}>4</Text>
          </View>
        </View>

        <View style={styles.heading}>
          <Text style={styles.title}>{labels.title}</Text>
          <Text style={styles.meta}>
             {latest ? `${latest.state} · ${latest.draw}` : labels.unavailable}
          </Text>
        </View>

        <Text style={styles.arrow}>›</Text>
      </View>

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

          return (
            <View key={game} style={styles.game}>
              <View style={[
                styles.gameLabel,
                isPick4 && styles.gameLabelYellow,
              ]}>
                <Text style={[
                  styles.gameLabelText,
                  isPick4 && styles.gameLabelDark,
                ]}>
                  {game}
                </Text>
              </View>

              {digits ? (
                <View style={styles.numbers}>
                  {digits.split('').map((digit, index) => (
                    <View key={index} style={styles.ball}>
                      <Text style={styles.digit}>{digit}</Text>
                    </View>
                  ))}
                </View>
              ) : (
                <View style={styles.numbers}>
                  {Array.from(
                    { length: isPick4 ? 4 : 3 },
                    (_, index) => (
                      <View key={index} style={styles.ball}>
                        <Text style={styles.digit}>–</Text>
                      </View>
                    )
                  )}
                </View>
              )}
            </View>
          );
        })}
      </View>

      {latest && <Text style={styles.date}>{latest.date}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.primarySoft,
    gap: Spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  logo: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  logoBall: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoGreen: {
    backgroundColor: Colors.light.primary,
    zIndex: 1,
  },
  logoYellow: {
    backgroundColor: Colors.light.brandYellow,
    marginLeft: -7,
  },
  logoWhite: {
    fontFamily: Fonts.bold,
    fontSize: 22,
    color: '#FFFFFF',
  },
  logoDark: {
    fontFamily: Fonts.bold,
    fontSize: 22,
    color: Colors.light.text,
  },
  heading: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontFamily: Fonts.bold,
    fontSize: 18,
    color: Colors.light.text,
  },
  meta: {
    fontFamily: Fonts.medium,
    fontSize: 13,
    color: Colors.light.textSecondary,
  },
  arrow: {
    fontSize: 28,
    color: Colors.light.primary,
  },
  games: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  game: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    gap: Spacing.xs,
  },
  gameLabel: {
    backgroundColor: Colors.light.primary,
    borderRadius: Radius.round,
    paddingHorizontal: 18,
    paddingVertical: 5,
  },
  gameLabelYellow: {
    backgroundColor: Colors.light.brandYellow,
  },
  gameLabelText: {
    fontFamily: Fonts.semiBold,
    fontSize: 13,
    color: '#FFFFFF',
  },
  gameLabelDark: {
    color: Colors.light.text,
  },
  numbers: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 4,
  },
  ball: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  digit: {
    fontFamily: Fonts.bold,
    fontSize: 17,
    color: Colors.light.text,
  },
  unavailable: {
    fontFamily: Fonts.regular,
    fontSize: 12,
    color: Colors.light.textSecondary,
    minHeight: 28,
    textAlign: 'center',
  },
  date: {
    fontFamily: Fonts.regular,
    fontSize: 11,
    textAlign: 'center',
    color: Colors.light.textSecondary,
  },
  pressed: {
    opacity: 0.8,
  },
});
