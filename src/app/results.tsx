import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { ResultCard } from '@/components/ResultCard';
import { Colors, Fonts, Layout, Spacing } from '@/constants/theme';
import { trackAnalyticsEvent } from '@/lib/analytics';
import { t, useLanguage } from '@/lib/i18n';
import { filterScheduledDraws } from '@/lib/lotteryDisplaySchedule';
import { getDrawsForState } from '@/lib/lotterySessions';
import { fetchLotteryResultsFeed, getDrawDate, type LotteryResultsFeed, type PublicLotteryResult } from '@/lib/publicData';
import type { LotteryDraw, LotteryState } from '@/lib/types';

const STATES: LotteryState[] = ['Florida', 'New York', 'Georgia', 'New Jersey', 'Tennessee', 'Texas'];
const DRAWS: LotteryDraw[] = ['Morning', 'Midday', 'Evening', 'Night'];
const HAITIAN_MONTHS = ['janvye', 'fevriye', 'mas', 'avril', 'me', 'jen', 'jiyè', 'out', 'septanm', 'oktòb', 'novanm', 'desanm'];
const HAITIAN_WEEKDAYS = ['dimanch', 'lendi', 'madi', 'mèkredi', 'jedi', 'vandredi', 'samdi'];

function scheduledDraws(state: LotteryState, date: string) {
  return filterScheduledDraws(state, date, getDrawsForState(state));
}

function drawLabel(draw: LotteryDraw) {
  return draw === 'Morning' ? t('morningSession') : draw === 'Midday' ? t('lotteryDaytime') : draw === 'Evening' ? t('lotteryEvening') : t('nightSession');
}

function formatDate(date: string, language: string) {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day, 12));
  if (language === 'ht') return `${HAITIAN_WEEKDAYS[value.getUTCDay()]} ${day} ${HAITIAN_MONTHS[month - 1]} ${year}`;
  return new Intl.DateTimeFormat(language, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(value);
}

function monthTitle(date: string, language: string) {
  const [year, month] = date.split('-').map(Number);
  if (language === 'ht') return `${HAITIAN_MONTHS[month - 1]} ${year}`;
  return new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function shiftMonth(date: string, offset: number) {
  const [year, month] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1 + offset, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
}

function calendarCells(month: string) {
  const [year, index] = month.split('-').map(Number);
  const blanks = new Date(Date.UTC(year, index - 1, 1)).getUTCDay();
  const length = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return [...Array.from({ length: blanks }, () => null), ...Array.from({ length }, (_, i) => i + 1)];
}

export default function ResultsScreen() {
  const language = useLanguage();
  const { width: windowWidth } = useWindowDimensions();
  const contentWidth = Math.min(Math.max(windowWidth - 32, 0), Layout.contentMaxWidth);
  const [date, setDate] = useState(getDrawDate);
  const [search, setSearch] = useState('');
  const [draw, setDraw] = useState<LotteryDraw | 'All'>('All');
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [drawMenuOpen, setDrawMenuOpen] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() => getDrawDate().slice(0, 7));
  const [feed, setFeed] = useState<LotteryResultsFeed | null>(null);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const lastViewedQuery = useRef<string | null>(null);
  const lastSelectedState = useRef<LotteryState | null>(null);

  useEffect(() => {
    let active = true;
    setFeed(null);
    void fetchLotteryResultsFeed({}, date).then((next) => {
      if (active) setFeed(next);
    }).catch(() => {
      if (active) setFeed({ results: [], status: 'unavailable', source: null, updatedAt: null, unavailableReason: 'source' });
    }).finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [date, refreshRevision]);

  const states = useMemo(() => STATES.filter((state) =>
    scheduledDraws(state, date).length > 0 && state.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
  ), [date, search]);
  const results = useMemo(() => (feed?.results ?? []).filter((result) =>
    result.date === date && states.includes(result.state) && (draw === 'All' || result.draw === draw)
  ), [feed, date, states, draw]);
  const visibleStates = states.filter((state) => draw === 'All' || scheduledDraws(state, date).includes(draw));
  const status: PublicLotteryResult['trustStatus'] = results.some((result) => result.trustStatus === 'sample') ? 'sample'
    : results.some((result) => result.trustStatus === 'stale') ? 'stale'
      : results.some((result) => result.trustStatus === 'source_matched') ? 'source_matched' : 'verified';

  useEffect(() => {
    const exact = STATES.find((state) => state.toLocaleLowerCase() === search.trim().toLocaleLowerCase()) ?? null;
    if (exact && lastSelectedState.current !== exact) trackAnalyticsEvent('lottery_state_selected', { state: exact });
    lastSelectedState.current = exact;
  }, [search]);

  useEffect(() => {
    if (!feed || results.length === 0) return;
    const key = `${date}|${visibleStates.join(',')}|${draw}`;
    if (lastViewedQuery.current === key) return;
    lastViewedQuery.current = key;
    const detail = { state: visibleStates.length === 1 ? visibleStates[0] : 'All', draw, result_count: results.length, result_status: status };
    trackAnalyticsEvent('lottery_draw_results_viewed', detail);
    if (date < getDrawDate()) trackAnalyticsEvent('lottery_historical_results_viewed', detail);
  }, [date, search, draw, feed, results, visibleStates, status]);

  const selectDate = (next: string) => {
    if (next !== date) { setDate(next); lastViewedQuery.current = null; }
    setCalendarOpen(false);
  };
  const selectDraw = (next: LotteryDraw | 'All') => {
    if (next !== draw) { setDraw(next); lastViewedQuery.current = null; }
    setDrawMenuOpen(false);
  };
  const today = getDrawDate();
  const [calendarYear, calendarMonth] = visibleMonth.split('-').map(Number);

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" refreshControl={
      <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); setRefreshRevision((value) => value + 1); }} />
    }>
      <View style={[styles.content, { width: contentWidth }]}>
        <Text accessibilityRole="header" style={styles.title}>{t('lotteryResultsHeading')}</Text>
        <View style={styles.filterRow}>
          <View style={styles.searchBox}>
            <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={20} tintColor={Colors.light.textSecondary} style={styles.searchIcon} />
            <TextInput accessibilityLabel={t('lotterySearchState')} placeholder={t('lotterySearchState')} placeholderTextColor={Colors.light.textSecondary} value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false} style={styles.searchInput} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t('lotteryChooseDateTitle')} accessibilityState={{ selected: date !== today }} onPress={() => { setVisibleMonth(date.slice(0, 7)); setCalendarOpen(true); }} style={[styles.filterButton, date !== today && styles.filterButtonActive]}>
            <SymbolView name={{ ios: 'calendar', android: 'calendar_today', web: 'calendar_today' }} size={22} tintColor={date !== today ? '#FFFFFF' : Colors.light.primary} style={styles.filterIcon} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('filters')} accessibilityState={{ selected: draw !== 'All' }} onPress={() => setDrawMenuOpen(true)} style={[styles.filterButton, draw !== 'All' && styles.filterButtonActive]}>
            <SymbolView name={{ ios: 'slider.horizontal.3', android: 'tune', web: 'tune' }} size={22} tintColor={draw !== 'All' ? '#FFFFFF' : Colors.light.primary} style={styles.filterIcon} />
          </Pressable>
        </View>
        <View style={styles.metaRow}>
          <Text style={styles.dateText}>{formatDate(date, language)}</Text>
          <Text style={styles.countText}>{visibleStates.length} {t('lotteryStatesUnit')}</Text>
        </View>
        {draw !== 'All' ? <Pressable accessibilityRole="button" accessibilityLabel={`${drawLabel(draw)}, ${t('clearFilter')}`} onPress={() => selectDraw('All')} style={styles.drawChip}>
          <Text style={styles.drawChipText}>{drawLabel(draw)}  ×</Text>
        </Pressable> : null}
        {!feed ? <View accessibilityLiveRegion="polite" style={styles.message}><ActivityIndicator color={Colors.light.primary} /><Text style={styles.messageText}>{t('loadingResults')}</Text></View>
          : feed.unavailableReason ? <View accessibilityLiveRegion="polite" style={styles.message}><Text style={styles.messageText}>{t('resultsSourceUnavailable')}</Text></View>
            : visibleStates.length === 0 ? <View accessibilityLiveRegion="polite" style={styles.message}><Text style={styles.messageText}>{t('noResultsMatchCurrentFilters')}</Text></View>
              : <>
                {results.length === 0 ? <Text accessibilityLiveRegion="polite" style={styles.messageText}>{t('resultsUnavailable')}</Text> : null}
                {status !== 'verified' && results.length > 0 ? <Text style={styles.statusText}>{t(`resultsStatus_${status}`)}</Text> : null}
                {visibleStates.map((state, index) => <ResultCard key={state} showHeadings={index === 0} state={state} draws={scheduledDraws(state, date).filter((slot) => draw === 'All' || slot === draw)} results={results.filter((result) => result.state === state)} />)}
              </>}
      </View>
      <Modal visible={calendarOpen} transparent animationType="fade" onRequestClose={() => setCalendarOpen(false)}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityLabel={t('back')} onPress={() => setCalendarOpen(false)} />
          <View style={styles.calendar}>
            <View style={styles.calendarHeader}>
              <Pressable accessibilityRole="button" accessibilityLabel={t('back')} onPress={() => setVisibleMonth(shiftMonth(visibleMonth, -1))} style={styles.calendarArrow}><Text style={styles.arrowText}>‹</Text></Pressable>
              <Text style={styles.calendarTitle}>{monthTitle(visibleMonth, language)}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t('next')} onPress={() => setVisibleMonth(shiftMonth(visibleMonth, 1))} style={styles.calendarArrow}><Text style={styles.arrowText}>›</Text></Pressable>
            </View>
            <View style={styles.calendarGrid}>{calendarCells(visibleMonth).map((day, index) => {
              const value = day ? `${calendarYear}-${String(calendarMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}` : '';
              return <Pressable key={`${index}-${value}`} accessibilityRole={day ? 'button' : undefined} accessibilityLabel={day ? formatDate(value, language) : undefined} accessibilityState={{ selected: value === date, disabled: !day || value > today }} disabled={!day || value > today} onPress={() => selectDate(value)} style={[styles.calendarDay, value === date && styles.calendarDaySelected]}><Text style={[styles.calendarDayText, value === date && styles.calendarDayTextSelected]}>{day ?? ''}</Text></Pressable>;
            })}</View>
          </View>
        </View>
      </Modal>
      <Modal visible={drawMenuOpen} transparent animationType="fade" onRequestClose={() => setDrawMenuOpen(false)}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityLabel={t('back')} onPress={() => setDrawMenuOpen(false)} />
          <View style={styles.drawMenu}>{(['All', ...DRAWS] as const).map((option) => <Pressable key={option} accessibilityRole="button" accessibilityState={{ selected: option === draw }} onPress={() => selectDraw(option)} style={[styles.drawOption, option === draw && styles.drawOptionSelected]}><Text style={[styles.drawOptionText, option === draw && styles.drawOptionTextSelected]}>{option === 'All' ? t('all') : drawLabel(option)}</Text></Pressable>)}</View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, backgroundColor: Colors.light.background, paddingHorizontal: 16, paddingTop: Spacing.sm, paddingBottom: 96 },
  content: { alignSelf: 'stretch', minWidth: 0, maxWidth: Layout.contentMaxWidth, gap: 8 },
  title: { fontFamily: Fonts.semiBold, fontWeight: '600', fontSize: 22, lineHeight: 28, color: Colors.light.text, marginBottom: 2 },
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  searchBox: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, height: 44, borderRadius: 10, backgroundColor: Colors.light.surfaceMuted, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 7 },
  searchIcon: { width: 20, height: 20, flexShrink: 0 },
  searchInput: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, height: 44, padding: 0, fontFamily: Fonts.regular, fontSize: 16, color: Colors.light.text },
  filterButton: { width: 44, height: 44, borderRadius: 10, backgroundColor: Colors.light.surfaceMuted, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  filterButtonActive: { backgroundColor: Colors.light.primary },
  filterIcon: { width: 22, height: 22 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 28 },
  dateText: { flex: 1, fontFamily: Fonts.regular, fontSize: 14, color: Colors.light.textSecondary },
  countText: { fontFamily: Fonts.regular, fontSize: 14, color: Colors.light.textSecondary },
  drawChip: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, backgroundColor: Colors.light.primarySoft },
  drawChipText: { fontFamily: Fonts.medium, fontSize: 14, color: Colors.light.primary },
  message: { minHeight: 90, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 18 },
  messageText: { fontFamily: Fonts.regular, fontSize: 14, lineHeight: 20, color: Colors.light.textSecondary, textAlign: 'center' },
  statusText: { fontFamily: Fonts.regular, fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary },
  modalBackdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(9,35,28,0.35)', padding: 16 },
  calendar: { width: '100%', maxWidth: 360, borderRadius: 18, padding: 16, backgroundColor: '#FFFFFF', gap: 12 },
  calendarHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  calendarTitle: { fontFamily: Fonts.semiBold, fontSize: 18, color: Colors.light.text },
  calendarArrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  arrowText: { fontSize: 30, color: Colors.light.primary },
  calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calendarDay: { width: '14.2857%', minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  calendarDaySelected: { borderRadius: 22, backgroundColor: Colors.light.primary },
  calendarDayText: { fontFamily: Fonts.medium, fontSize: 15, color: Colors.light.text },
  calendarDayTextSelected: { color: '#FFFFFF' },
  drawMenu: { width: '100%', maxWidth: 280, borderRadius: 18, backgroundColor: '#FFFFFF', padding: 8 },
  drawOption: { minHeight: 44, borderRadius: 12, justifyContent: 'center', paddingHorizontal: 14 },
  drawOptionSelected: { backgroundColor: Colors.light.primarySoft },
  drawOptionText: { fontFamily: Fonts.medium, fontSize: 16, color: Colors.light.text },
  drawOptionTextSelected: { color: Colors.light.primary },
});
