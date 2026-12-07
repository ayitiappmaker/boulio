import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ResultCard } from '@/components/ResultCard';
import { Colors, Layout, Radius, Spacing } from '@/constants/theme';
import {
  fetchLotteryResultsFeed,
  getDrawDate,
  LOTTERY_DRAW_TIME_ZONE,
  type LotteryResultsFeed,
  type PublicLotteryResult,
} from '@/lib/publicData';
import { t, useLanguage } from '@/lib/i18n';
import type { LotteryDraw, LotteryState } from '@/lib/types';

type StateFilter = LotteryState | 'All';
type DrawFilter = LotteryDraw | 'All';

export default function ResultsScreen() {
  const language = useLanguage();

  const [stateFilter, setStateFilter] = useState<StateFilter>('All');
  const [drawFilter, setDrawFilter] = useState<DrawFilter>('All');
  const [selectedDate, setSelectedDate] = useState(() => getDrawDate());
  const [feed, setFeed] = useState<LotteryResultsFeed | null>(null);

  useEffect(() => {
    let active = true;
    void fetchLotteryResultsFeed().then((nextFeed) => {
      if (active) setFeed(nextFeed);
    });

    return () => { active = false; };
  }, []);

  const states = useMemo(
    () => [...new Set((feed?.results ?? []).map((result) => result.state))],
    [feed]
  );
  const visibleResults = useMemo(
    () => (feed?.results ?? []).filter((result) => (
      result.date === selectedDate &&
      (stateFilter === 'All' || result.state === stateFilter) &&
      (drawFilter === 'All' || result.draw === drawFilter)
    )),
    [drawFilter, feed, selectedDate, stateFilter]
  );
  const groupedResults = useMemo(() => groupResultsByDraw(visibleResults), [visibleResults]);
  const locale = language === 'ht' ? 'ht-HT' : language;
  const formattedDate = formatDrawDate(selectedDate, locale);
  const selectedStatus = getVisibleStatus(visibleResults);
  const selectedSources = getSources(visibleResults);
  const selectedUpdatedAt = getLatestUpdate(visibleResults);

  return (
    <ScrollView contentContainerStyle={styles.page} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <View style={styles.content}>
        <View style={styles.hero}>
          <Text accessibilityRole="header" style={styles.title}>{t('lotteryResultsHeading')}</Text>
          <Text style={styles.subtitle}>{t('lotteryResultsInstruction')}</Text>
        </View>

        <View accessibilityLabel={`${t('drawDate')}: ${formattedDate}`} style={styles.dateCard}>
          <Text style={styles.eyebrow}>{t('drawDate')}</Text>
          <View style={styles.dateCopy}>
            <Text style={styles.dateValue}>{formattedDate}</Text>
            <Text style={styles.timeZone}>{t('drawTimeZone')}: {LOTTERY_DRAW_TIME_ZONE}</Text>
          </View>
          <View style={styles.dateSelector}>
            <DateStepButton
              label={t('previousDay')}
              symbol="−"
              onPress={() => setSelectedDate((date) => shiftIsoDate(date, -1))}
            />
            <DateStepButton
              disabled={selectedDate >= getDrawDate()}
              label={t('nextDay')}
              symbol="+"
              onPress={() => setSelectedDate((date) => shiftIsoDate(date, 1))}
            />
          </View>
          {selectedDate !== getDrawDate() ? (
            <Pressable accessibilityRole="button" onPress={() => setSelectedDate(getDrawDate())} style={styles.todayButton}>
              <Text style={styles.todayButtonText}>{t('goToToday')}</Text>
            </Pressable>
          ) : null}
        </View>

        {states.length > 1 ? (
          <View style={styles.selectorSection}>
            <Text style={styles.eyebrow}>{t('selectState')}</Text>
            <ScrollView horizontal contentContainerStyle={styles.stateRow} showsHorizontalScrollIndicator={false}>
              {(['All', ...states] as StateFilter[]).map((state) => {
                const selected = stateFilter === state;
                return (
                  <Pressable
                    key={state}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setStateFilter(state)}
                    style={[styles.statePill, selected && styles.statePillSelected]}>
                    <Text style={[styles.stateLabel, selected && styles.stateLabelSelected]}>
                      {state === 'All' ? t('all') : state}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        <View style={styles.filterGroup}>
          <Text style={styles.eyebrow}>{t('drawSession')}</Text>
          <View style={styles.sessionRow}>
            {(['All', 'Midday', 'Evening'] as DrawFilter[]).map((draw) => {
              const selected = drawFilter === draw;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  key={draw}
                  onPress={() => setDrawFilter(draw)}
                  style={[styles.sessionButton, selected && styles.sessionButtonSelected]}>
                  <Text style={[styles.sessionLabel, selected && styles.sessionLabelSelected]}>
                    {getDrawLabel(draw)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {!feed ? (
          <View accessibilityLiveRegion="polite" style={styles.loadingState}>
            <ActivityIndicator color={Colors.light.primary} />
            <Text style={styles.emptyBody}>{t('loadingResults')}</Text>
          </View>
        ) : groupedResults.length ? (
          <View style={styles.resultsSection}>
            <View accessibilityLiveRegion="polite" style={[styles.statusCard, styles[`status_${selectedStatus}`]]}>
              <Text style={styles.statusTitle}>{t(`resultsStatus_${selectedStatus}`)}</Text>
              {selectedSources.length ? (
                <Text style={styles.statusMeta}>{t('source')}: {selectedSources.join(', ')}</Text>
              ) : null}
              {selectedUpdatedAt ? (
                <Text style={styles.statusMeta}>
                  {t('lastUpdated')}: {formatTimestamp(selectedUpdatedAt, locale)}
                </Text>
              ) : null}
            </View>
            <View style={styles.list}>
              {groupedResults.map((drawResults) => (
                <ResultCard key={getDrawGroupKey(drawResults[0])} results={drawResults} />
              ))}
            </View>
          </View>
        ) : (
          <View accessibilityLiveRegion="polite" style={styles.emptyState}>
            <View style={styles.emptyIndicator} />
            <Text style={styles.emptyTitle}>{t('resultsUnavailable')}</Text>
            <Text style={styles.emptyBody}>{t('resultsUnavailableDetail')}</Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

function DateStepButton({
  disabled,
  label,
  onPress,
  symbol,
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  symbol: string;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.dateStepButton, disabled && styles.dateStepButtonDisabled]}>
      <Text style={styles.dateStepSymbol}>{symbol}</Text>
    </Pressable>
  );
}

function groupResultsByDraw(results: PublicLotteryResult[]) {
  const groups = new Map<string, PublicLotteryResult[]>();
  results.forEach((result) => {
    const key = getDrawGroupKey(result);
    groups.set(key, [...(groups.get(key) ?? []), result]);
  });
  return Array.from(groups.values()).map((group) =>
    [...group].sort((left, right) => getGameOrder(left.game) - getGameOrder(right.game))
  );
}

function getDrawGroupKey(result: PublicLotteryResult) {
  return `${result.state}-${result.date}-${result.draw}`;
}

function getVisibleStatus(results: PublicLotteryResult[]) {
  if (results.some((result) => result.trustStatus === 'sample')) return 'sample';
  if (results.some((result) => result.trustStatus === 'stale')) return 'stale';
  return 'verified';
}

function getSources(results: PublicLotteryResult[]) {
  return [...new Set(results.map((result) => result.source).filter(Boolean))];
}

function getLatestUpdate(results: PublicLotteryResult[]) {
  return results
    .map((result) => result.publishedAt)
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null;
}

function formatDrawDate(date: string, locale: string) {
  const [year, month, day] = date.split('-').map(Number);
  if (locale === 'ht-HT') {
    const months = [
      'janvye', 'fevriye', 'mas', 'avril', 'me', 'jen',
      'jiyè', 'out', 'septanm', 'oktòb', 'novanm', 'desanm',
    ];
    return `${day} ${months[month - 1]} ${year}`;
  }
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' })
    .format(new Date(Date.UTC(year, month - 1, day, 12)));
}

function formatTimestamp(timestamp: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: LOTTERY_DRAW_TIME_ZONE,
  }).format(new Date(timestamp));
}

function shiftIsoDate(date: string, amount: number) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10);
}

function getGameOrder(game: PublicLotteryResult['game']) {
  if (game === 'Pick 3') return 0;
  if (game === 'Pick 4') return 1;
  return 2;
}

function getDrawLabel(draw: DrawFilter) {
  if (draw === 'Midday') return t('middaySession');
  if (draw === 'Evening') return t('eveningSession');
  return t('all');
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, backgroundColor: Colors.light.background, paddingHorizontal: Spacing.lg, paddingTop: Spacing.xl, paddingBottom: 96 },
  content: { width: '100%', maxWidth: Layout.contentMaxWidth, alignSelf: 'center', gap: Spacing.xl },
  hero: { gap: 5 },
  title: { fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: -0.5, color: Colors.light.text },
  subtitle: { fontSize: 16, lineHeight: 24, color: Colors.light.textSecondary },
  dateCard: { borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.surface, padding: Spacing.lg, gap: Spacing.sm },
  dateSelector: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  dateStepButton: { width: Layout.minTouchTarget, minHeight: Layout.minTouchTarget, borderRadius: Radius.round, borderWidth: 1, borderColor: Colors.light.border, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.light.surfaceMuted },
  dateStepButtonDisabled: { opacity: 0.35 },
  dateStepSymbol: { fontSize: 24, lineHeight: 28, color: Colors.light.text, fontWeight: '600' },
  dateCopy: { alignItems: 'center', gap: 2 },
  dateValue: { fontSize: 18, lineHeight: 25, fontWeight: '700', color: Colors.light.text, textAlign: 'center' },
  timeZone: { fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary, textAlign: 'center' },
  todayButton: { alignSelf: 'center', minHeight: Layout.minTouchTarget, justifyContent: 'center', paddingHorizontal: Spacing.md },
  todayButtonText: { color: Colors.light.primary, fontSize: 14, lineHeight: 20, fontWeight: '700' },
  selectorSection: { gap: Spacing.sm },
  eyebrow: { fontSize: 12, lineHeight: 16, fontWeight: '700', color: Colors.light.textSecondary, textTransform: 'uppercase', letterSpacing: 0.8 },
  stateRow: { gap: Spacing.xs, paddingRight: Spacing.lg },
  statePill: { minHeight: Layout.minTouchTarget, borderRadius: 999, borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.surface, paddingHorizontal: Spacing.md, alignItems: 'center', justifyContent: 'center' },
  statePillSelected: { borderColor: Colors.light.primary, backgroundColor: Colors.light.primary },
  stateLabel: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: Colors.light.textSecondary },
  stateLabelSelected: { color: Colors.light.surface },
  filterGroup: { gap: Spacing.xs },
  sessionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  sessionButton: { minHeight: Layout.minTouchTarget, borderRadius: Radius.round, borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.surface, paddingHorizontal: Spacing.md, alignItems: 'center', justifyContent: 'center' },
  sessionButtonSelected: { borderColor: Colors.light.primary, backgroundColor: Colors.light.primary },
  sessionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: Colors.light.textSecondary },
  sessionLabelSelected: { color: Colors.light.surface },
  resultsSection: { gap: Spacing.md },
  statusCard: { borderRadius: Radius.md, borderWidth: 1, padding: Spacing.md, gap: 3 },
  status_verified: { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0' },
  status_stale: { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' },
  status_sample: { backgroundColor: '#FFF7ED', borderColor: '#FED7AA' },
  statusTitle: { fontSize: 14, lineHeight: 20, color: Colors.light.text, fontWeight: '700' },
  statusMeta: { fontSize: 12, lineHeight: 18, color: Colors.light.textSecondary },
  list: { gap: Spacing.md },
  loadingState: { minHeight: 180, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm },
  emptyState: { minHeight: 220, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.surface, padding: Spacing.xl, alignItems: 'center', justifyContent: 'center', gap: 7 },
  emptyIndicator: { width: 28, height: 3, borderRadius: 2, backgroundColor: Colors.light.gold, marginBottom: 5 },
  emptyTitle: { fontSize: 18, lineHeight: 24, fontWeight: '700', color: Colors.light.text, textAlign: 'center' },
  emptyBody: { fontSize: 14, lineHeight: 20, color: Colors.light.textSecondary, textAlign: 'center' },
});
