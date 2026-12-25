import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { Colors, Fonts } from '@/constants/theme';
import { t } from '@/lib/i18n';
import { formatLotteryDigits } from '@/lib/lotteryNumbers';
import type { PublicLotteryResult } from '@/lib/publicData';
import type { LotteryDraw, LotteryGame, LotteryState } from '@/lib/types';

type Props = { state: LotteryState; draws: LotteryDraw[]; results: PublicLotteryResult[]; showHeadings?: boolean };

function sessionLabel(draw: LotteryDraw) {
  return draw === 'Morning' ? t('morningSession') : draw === 'Midday' ? t('lotteryDaytime') : draw === 'Evening' ? t('lotteryEvening') : t('nightSession');
}

export function ResultCard({ state, draws, results, showHeadings = true }: Props) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  const circleSize = largeText ? Math.ceil(26 * Math.min(fontScale, 2)) : 26;

  return <View style={styles.card}>
    <View style={styles.header}>
      <Text style={styles.state}>{state}</Text>
      {!largeText && showHeadings ? <View style={styles.headerGames}><Text style={styles.gameHeading}>Pick 3</Text><Text style={styles.gameHeading}>Pick 4</Text></View> : null}
    </View>
    {draws.map((draw) => {
      const daytime = draw === 'Morning' || draw === 'Midday';
      return <View key={draw} style={[styles.row, largeText && styles.rowLarge]}>
        <View style={styles.session}>
          <SymbolView name={daytime ? { ios: 'sun.max', android: 'wb_sunny', web: 'wb_sunny' } : { ios: 'moon', android: 'dark_mode', web: 'dark_mode' }} size={17} tintColor={Colors.light.textSecondary} style={styles.icon} />
          <Text style={styles.sessionLabel}>{sessionLabel(draw)}</Text>
        </View>
        <View style={[styles.games, largeText && styles.gamesLarge]}>
          <Digits game="Pick 3" result={results.find((item) => item.draw === draw && item.game === 'Pick 3')} size={circleSize} showLabel={largeText} />
          <Digits game="Pick 4" result={results.find((item) => item.draw === draw && item.game === 'Pick 4')} size={circleSize} showLabel={largeText} />
        </View>
      </View>;
    })}
  </View>;
}

function Digits({ game, result, size, showLabel }: { game: LotteryGame; result?: PublicLotteryResult; size: number; showLabel: boolean }) {
  const value = result ? formatLotteryDigits(game, result.winningNumbers) : null;
  const digits = value?.split('') ?? Array.from({ length: game === 'Pick 3' ? 3 : 4 }, () => '–');
  const gold = game === 'Pick 4';
  return <View accessibilityLabel={`${game}: ${value ?? t('resultsUnavailable')}`} style={styles.digitGroup}>
    {showLabel ? <Text style={styles.smallGameLabel}>{game}</Text> : null}
    <View style={styles.digitRow}>{digits.map((digit, index) => <View key={index} style={[styles.circle, gold ? styles.goldCircle : styles.greenCircle, { width: size, minHeight: size, borderRadius: size / 2 }]}><Text style={[styles.digitText, gold && styles.goldText]}>{digit}</Text></View>)}</View>
  </View>;
}

const styles = StyleSheet.create({
  card: { width: '100%', minWidth: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Colors.light.border, paddingVertical: 8, gap: 3 },
  header: { flexDirection: 'row', alignItems: 'center', paddingBottom: 3, minHeight: 26 },
  state: { flex: 1, fontFamily: Fonts.semiBold, fontSize: 16, lineHeight: 22, color: Colors.light.text },
  headerGames: { width: 198, flexDirection: 'row', justifyContent: 'space-between' },
  gameHeading: { width: 88, fontFamily: Fonts.regular, fontSize: 13, color: Colors.light.textSecondary, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 32, gap: 4 },
  rowLarge: { flexWrap: 'wrap', alignItems: 'flex-start', paddingVertical: 4 },
  session: { flex: 1, minWidth: 75, flexDirection: 'row', alignItems: 'center', gap: 5 },
  icon: { width: 17, height: 17, flexShrink: 0 },
  sessionLabel: { flexShrink: 1, fontFamily: Fonts.regular, fontSize: 14, color: Colors.light.textSecondary },
  games: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  gamesLarge: { width: '100%', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 },
  digitGroup: { alignItems: 'center', gap: 4 },
  smallGameLabel: { fontFamily: Fonts.medium, fontSize: 12, color: Colors.light.textSecondary },
  digitRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  circle: { alignItems: 'center', justifyContent: 'center' },
  greenCircle: { backgroundColor: Colors.light.primarySoft },
  goldCircle: { backgroundColor: '#FFF5D4' },
  digitText: { fontFamily: Fonts.medium, fontSize: 15, color: Colors.light.text },
  goldText: { color: Colors.light.text },
});
