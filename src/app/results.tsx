import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';

import { PrimaryButton } from '@/components/PrimaryButton';
import { ResultCard } from '@/components/ResultCard';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import {
  fetchLotteryResultsFeed,
  getDrawDate,
  LOTTERY_DRAW_TIME_ZONE,
  type LotteryResultsFeed,
  type PublicLotteryResult,
} from '@/lib/publicData';
import { t, useLanguage } from '@/lib/i18n';
import { getDrawsForState } from '@/lib/lotterySessions';
import type { LotteryDraw, LotteryState } from '@/lib/types';
import { trackAnalyticsEvent } from '@/lib/analytics';

type ResultsView = 'home' | 'date' | 'draws' | 'list';
type ListOrigin = 'home' | 'date' | 'draws';

type ListQuery = {
  date: string;
  states: LotteryState[];
  draw: LotteryDraw | 'All';
  origin: ListOrigin;
};

const SUPPORTED_STATES: LotteryState[] = ['Florida', 'New York', 'Georgia', 'New Jersey', 'Tennessee', 'Texas'];
const FEATURED_STATES = SUPPORTED_STATES.slice(0, 3);
const OTHER_STATES = SUPPORTED_STATES.slice(3);
const WEEKDAY_LABELS = {
  ht: ['Dim', 'Len', 'Madi', 'Mèk', 'Jedi', 'Vand', 'Sam'],
} as const;
const HAITIAN_MONTHS = [
  'janvye', 'fevriye', 'mas', 'avril', 'me', 'jen',
  'jiyè', 'out', 'septanm', 'oktòb', 'novanm', 'desanm',
];
const HAITIAN_WEEKDAYS = ['dimanch', 'lendi', 'madi', 'mèkredi', 'jedi', 'vandredi', 'samdi'];

const cardIcons = {
  latest: { ios: 'trophy', android: 'trophy', web: 'trophy' },
  date: { ios: 'calendar', android: 'calendar_today', web: 'calendar_today' },
  draw: { ios: 'mappin.and.ellipse', android: 'location_on', web: 'location_on' },
} as const;

export default function ResultsScreen() {
  const language = useLanguage();
  const today = getDrawDate();
  const [view, setView] = useState<ResultsView>('home');
  const [feed, setFeed] = useState<LotteryResultsFeed | null>(null);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [listQuery, setListQuery] = useState<ListQuery>({
    date: today,
    states: SUPPORTED_STATES,
    draw: 'All',
    origin: 'home',
  });
  const [draftDate, setDraftDate] = useState(today);
  const [draftStates, setDraftStates] = useState<LotteryState[]>(SUPPORTED_STATES);
  const [visibleMonth, setVisibleMonth] = useState(() => monthKey(today));
  const [otherDrawsOpen, setOtherDrawsOpen] = useState(false);
  const [dateSource, setDateSource] = useState<'home' | 'list'>('home');
  const lastViewedQuery = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    setFeed(null);
    void fetchLotteryResultsFeed({}, listQuery.date).then((nextFeed) => {
      if (active) setFeed(nextFeed);
    }).finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [listQuery.date, refreshRevision]);

  const locale = language === 'ht' ? 'ht-HT' : language;
  const visibleResults = useMemo(
    () => (feed?.results ?? []).filter((result) => (
      result.date === listQuery.date &&
      listQuery.states.includes(result.state) &&
      (listQuery.draw === 'All' || result.draw === listQuery.draw)
    )),
    [feed, listQuery]
  );
  const groupedResults = useMemo(() => groupResultsByDraw(visibleResults), [visibleResults]);
  const selectedStatus = getVisibleStatus(visibleResults);

  useEffect(() => {
    if (view !== 'list') { lastViewedQuery.current = null; return; }
    if (!feed || visibleResults.length === 0) return;
    const key = `${listQuery.date}|${listQuery.states.join(',')}|${listQuery.draw}`;
    if (lastViewedQuery.current === key) return;
    lastViewedQuery.current = key;
    const details = {
      state: listQuery.states.length === 1 ? listQuery.states[0] : 'All',
      draw: listQuery.draw,
      result_count: visibleResults.length,
      result_status: selectedStatus,
    };
    trackAnalyticsEvent('lottery_draw_results_viewed', details);
    if (listQuery.date < getDrawDate()) trackAnalyticsEvent('lottery_historical_results_viewed', details);
  }, [view, feed, visibleResults, listQuery, selectedStatus]);

  function openLatest() {
    const date = getDrawDate();
    setListQuery({ date, states: SUPPORTED_STATES, draw: 'All', origin: 'home' });
    setView('list');
  }

  function openDatePicker(source: 'home' | 'list') {
    const date = source === 'list' ? listQuery.date : getDrawDate();
    setDateSource(source);
    setDraftDate(date);
    setDraftStates(source === 'list' ? listQuery.states : SUPPORTED_STATES);
    setVisibleMonth(monthKey(date));
    setView('date');
  }

  function openDraw(state: LotteryState, draw: LotteryDraw) {
    trackAnalyticsEvent('lottery_state_selected', { state });
    setListQuery({ date: getDrawDate(new Date(), state === 'Texas' || state === 'Tennessee' ? 'America/Chicago' : LOTTERY_DRAW_TIME_ZONE), states: [state], draw, origin: 'draws' });
    setView('list');
  }

  function applyDateSelection() {
    if (draftStates.length === 1) trackAnalyticsEvent('lottery_state_selected', { state: draftStates[0] });
    setListQuery((current) => ({
      date: draftDate,
      states: draftStates,
      draw: dateSource === 'list' ? current.draw : 'All',
      origin: dateSource === 'list' ? current.origin : 'date',
    }));
    setView('list');
  }

  return (
    <ScrollView
      key={view}
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
        setRefreshing(true);
        setRefreshRevision((current) => current + 1);
      }} />}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled">
      <View style={styles.content}>
        {view === 'home' ? (
          <LotteryHome onLatest={openLatest} onDate={() => openDatePicker('home')} onDraws={() => setView('draws')} />
        ) : null}
        {view === 'draws' ? (
          <DrawBrowser
            otherOpen={otherDrawsOpen}
            onBack={() => setView('home')}
            onToggleOther={() => setOtherDrawsOpen((open) => !open)}
            onOpenDraw={openDraw}
          />
        ) : null}
        {view === 'date' ? (
          <DateBrowser
            draftDate={draftDate}
            draftStates={draftStates}
            locale={locale}
            visibleMonth={visibleMonth}
            onBack={() => setView(dateSource === 'list' ? 'list' : 'home')}
            onChangeMonth={setVisibleMonth}
            onSelectDate={setDraftDate}
            onToggleState={(state) => {
              setDraftStates((current) => (
                current.includes(state) ? current.filter((item) => item !== state) : [...current, state]
              ));
            }}
            onViewResults={applyDateSelection}
          />
        ) : null}
        {view === 'list' ? (
          <ResultsList
            dateLabel={formatDrawDate(listQuery.date, locale, true)}
            groupedResults={groupedResults}
            loaded={Boolean(feed)}
            status={selectedStatus}
            unavailableReason={feed?.unavailableReason}
            onBack={() => setView(listQuery.origin)}
            onChangeDate={() => openDatePicker('list')}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

function LotteryHome({
  onLatest,
  onDate,
  onDraws,
}: {
  onLatest: () => void;
  onDate: () => void;
  onDraws: () => void;
}) {
  return (
    <>
      <View style={styles.hero}>
        <View style={styles.heroCopy}>
          <Text accessibilityRole="header" style={styles.title}>{t('lotteryResultsHeading')}</Text>
          <Text style={styles.subtitle}>{t('lotteryResultsInstruction')}</Text>
        </View>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.art}>
          <View style={styles.artWash} />
          <View style={styles.ballGreen}><Text style={styles.ballLight}>3</Text></View>
          <View style={styles.ballYellow}><Text style={styles.ballDark}>4</Text></View>
        </View>
      </View>
      <View style={styles.cardList}>
        <NavigationCard
          description={t('lotteryLatestDetail')}
          icon={cardIcons.latest}
          title={t('lotteryLatestTitle')}
          onPress={onLatest}
        />
        <NavigationCard
          description={t('lotteryChooseDateDetail')}
          icon={cardIcons.date}
          title={t('lotteryChooseDateTitle')}
          onPress={onDate}
        />
        <NavigationCard
          description={t('lotteryChooseDrawDetail')}
          icon={cardIcons.draw}
          title={t('lotteryChooseDrawTitle')}
          onPress={onDraws}
        />
      </View>
      <View style={styles.note}>
        <SymbolView
          name={{ ios: 'info.circle', android: 'info', web: 'info' }}
          size={18}
          tintColor={Colors.light.primary}
          style={styles.noteIcon}
        />
        <Text style={styles.noteText}>{t('lotteryOfficialOnly')}</Text>
      </View>
    </>
  );
}

function DrawBrowser({
  otherOpen,
  onBack,
  onToggleOther,
  onOpenDraw,
}: {
  otherOpen: boolean;
  onBack: () => void;
  onToggleOther: () => void;
  onOpenDraw: (state: LotteryState, draw: LotteryDraw) => void;
}) {
  return (
    <>
      <ScreenHeader title={t('lotteryChooseDrawTitle')} onBack={onBack} />
      <Text style={styles.subtitle}>{t('lotteryChooseDrawSubtitle')}</Text>
      <View style={styles.cardList}>
        {FEATURED_STATES.map((state) => (
          <StateDrawCard key={state} state={state} onOpenDraw={onOpenDraw} />
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: otherOpen }}
          onPress={onToggleOther}
          style={styles.navCard}>
          <View style={styles.iconTile}>
            <SymbolView
              name={{ ios: 'ellipsis', android: 'more_horiz', web: 'more_horiz' }}
              size={22}
              tintColor={Colors.light.primary}
              style={styles.icon}
            />
          </View>
          <View style={styles.navCopy}>
            <Text style={styles.navTitle}>{t('lotteryOtherDraws')}</Text>
            <Text style={styles.navDetail}>{OTHER_STATES.join(', ')}</Text>
          </View>
          <SymbolView
            name={otherOpen
              ? { ios: 'chevron.up', android: 'expand_less', web: 'expand_less' }
              : { ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
            size={22}
            tintColor={Colors.light.textSecondary}
            style={styles.chevron}
          />
        </Pressable>
        {otherOpen ? OTHER_STATES.map((state) => (
          <StateDrawCard key={state} state={state} onOpenDraw={onOpenDraw} />
        )) : null}
      </View>
    </>
  );
}

function StateDrawCard({
  state,
  onOpenDraw,
}: {
  state: LotteryState;
  onOpenDraw: (state: LotteryState, draw: LotteryDraw) => void;
}) {
  return (
    <View style={styles.stateCard}>
      <View style={styles.stateHeading}>
        <View style={styles.iconTile}>
          <SymbolView
            name={{ ios: 'mappin', android: 'location_on', web: 'location_on' }}
            size={22}
            tintColor={Colors.light.primary}
            style={styles.icon}
          />
        </View>
        <Text style={styles.navTitle}>{state}</Text>
      </View>
      {getDrawsForState(state).map((draw) => {
        const daytime = draw === 'Morning' || draw === 'Midday';
        const label = draw === 'Morning' ? t('morningSession') : draw === 'Midday' ? t('lotteryDaytime') : draw === 'Night' ? t('nightSession') : t('lotteryEvening');
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${state}, ${label}`}
            key={draw}
            onPress={() => onOpenDraw(state, draw)}
            style={styles.sessionChoice}>
            <SymbolView
              name={daytime
                ? { ios: 'sun.max', android: 'wb_sunny', web: 'wb_sunny' }
                : { ios: 'moon', android: 'dark_mode', web: 'dark_mode' }}
              size={18}
              tintColor={Colors.light.textSecondary}
              style={styles.sessionIcon}
            />
            <Text style={styles.sessionLabel}>{label}</Text>
            <SymbolView
              name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
              size={20}
              tintColor={Colors.light.textSecondary}
              style={styles.chevron}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

function DateBrowser({
  draftDate,
  draftStates,
  locale,
  visibleMonth,
  onBack,
  onChangeMonth,
  onSelectDate,
  onToggleState,
  onViewResults,
}: {
  draftDate: string;
  draftStates: LotteryState[];
  locale: string;
  visibleMonth: string;
  onBack: () => void;
  onChangeMonth: (month: string) => void;
  onSelectDate: (date: string) => void;
  onToggleState: (state: LotteryState) => void;
  onViewResults: () => void;
}) {
  const today = getDrawDate();
  const [year, month] = visibleMonth.split('-').map(Number);
  const cells = buildMonthCells(year, month);
  const weekdayLabels = locale === 'ht-HT'
    ? WEEKDAY_LABELS.ht
    : Array.from({ length: 7 }, (_, index) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
      .format(new Date(Date.UTC(2024, 0, 7 + index))));

  return (
    <>
      <ScreenHeader title={t('lotteryChooseDateTitle')} onBack={onBack} />
      <View style={styles.shortcutRow}>
        <DateShortcut
          label={t('lotteryToday')}
          selected={draftDate === today}
          onPress={() => {
            onSelectDate(today);
            onChangeMonth(monthKey(today));
          }}
        />
        <DateShortcut
          label={t('lotteryYesterday')}
          selected={draftDate === shiftIsoDate(today, -1)}
          onPress={() => {
            const yesterday = shiftIsoDate(today, -1);
            onSelectDate(yesterday);
            onChangeMonth(monthKey(yesterday));
          }}
        />
      </View>
      <View style={styles.calendarCard}>
        <View style={styles.monthRow}>
          <IconButton
            label={t('previousDay')}
            name={{ ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }}
            onPress={() => onChangeMonth(shiftMonth(visibleMonth, -1))}
          />
          <Text style={styles.monthLabel}>{formatMonth(visibleMonth, locale)}</Text>
          <IconButton
            disabled={visibleMonth >= monthKey(today)}
            label={t('nextDay')}
            name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
            onPress={() => onChangeMonth(shiftMonth(visibleMonth, 1))}
          />
        </View>
        <View style={styles.weekRow}>
          {weekdayLabels.map((label) => (
            <Text key={label} style={styles.weekday}>{label}</Text>
          ))}
        </View>
        <View style={styles.dayGrid}>
          {cells.map((day, index) => {
            if (!day) {
              return <View key={`empty-${index}`} style={styles.dayCell} />;
            }
            const date = isoDate(year, month, day);
            const selected = date === draftDate;
            const disabled = date > today;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={formatDrawDate(date, locale, true)}
                accessibilityState={{ selected, disabled }}
                disabled={disabled}
                key={date}
                onPress={() => onSelectDate(date)}
                style={styles.dayCell}>
                <View style={[styles.dayButton, selected && styles.dayButtonSelected, disabled && styles.dayButtonDisabled]}>
                  <Text style={[styles.dayText, selected && styles.dayTextSelected, disabled && styles.dayTextDisabled]}>{day}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
      <Text style={styles.sectionLabel}>{t('lotteryDrawsForDate')}</Text>
      <View style={styles.cardList}>
        {SUPPORTED_STATES.map((state) => {
          const selected = draftStates.includes(state);
          return (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected }}
              key={state}
              onPress={() => onToggleState(state)}
              style={styles.checkRow}>
              <SymbolView
                name={selected
                  ? { ios: 'checkmark.square.fill', android: 'check_box', web: 'check_box' }
                  : { ios: 'square', android: 'check_box_outline_blank', web: 'check_box_outline_blank' }}
                size={22}
                tintColor={selected ? Colors.light.primary : Colors.light.textSecondary}
                style={styles.icon}
              />
              <View style={styles.iconTile}>
                <SymbolView
                  name={{ ios: 'mappin', android: 'location_on', web: 'location_on' }}
                  size={20}
                  tintColor={Colors.light.primary}
                  style={styles.icon}
                />
              </View>
              <Text style={styles.navTitle}>{state}</Text>
            </Pressable>
          );
        })}
      </View>
      <PrimaryButton disabled={draftStates.length === 0} label={t('lotteryViewResults')} onPress={onViewResults} />
    </>
  );
}

function ResultsList({
  dateLabel,
  groupedResults,
  loaded,
  status,
  unavailableReason,
  onBack,
  onChangeDate,
}: {
  dateLabel: string;
  groupedResults: PublicLotteryResult[][];
  loaded: boolean;
  status: 'sample' | 'stale' | 'source_matched' | 'verified';
  unavailableReason?: 'source';
  onBack: () => void;
  onChangeDate: () => void;
}) {
  return (
    <>
      <ScreenHeader title={t('lotteryResultsScreenTitle')} onBack={onBack} />
      <Pressable accessibilityRole="button" accessibilityLabel={`${t('drawDate')}: ${dateLabel}`} onPress={onChangeDate} style={styles.dateChip}>
        <SymbolView
          name={{ ios: 'calendar', android: 'calendar_today', web: 'calendar_today' }}
          size={18}
          tintColor={Colors.light.primary}
          style={styles.sessionIcon}
        />
        <Text style={styles.dateChipText}>{dateLabel}</Text>
      </Pressable>
      {!loaded ? (
        <View accessibilityLiveRegion="polite" style={styles.loadingState}>
          <ActivityIndicator color={Colors.light.primary} />
          <Text style={styles.emptyBody}>{t('loadingResults')}</Text>
        </View>
      ) : groupedResults.length ? (
        <View style={styles.cardList}>
          {status !== 'verified' ? (
            <View accessibilityLiveRegion="polite" style={[styles.statusCard, styles[`status_${status}`]]}>
              <Text style={styles.statusTitle}>{t(`resultsStatus_${status}`)}</Text>
            </View>
          ) : null}
          {groupedResults.map((drawResults) => (
            <ResultCard key={getDrawGroupKey(drawResults[0])} results={drawResults} />
          ))}
        </View>
      ) : (
        <View accessibilityLiveRegion="polite" style={styles.emptyState}>
          <Text style={styles.emptyTitle}>{t('resultsUnavailable')}</Text>
          <Text style={styles.emptyBody}>{t(unavailableReason ? 'resultsSourceUnavailable' : 'resultsUnavailableDetail')}</Text>
        </View>
      )}
      <Text style={styles.timeZone}>{t('drawTimeZone')}: {LOTTERY_DRAW_TIME_ZONE}</Text>
      <Text style={styles.noteText}>{t('lotteryOfficialOnly')}</Text>
    </>
  );
}

function NavigationCard({
  description,
  icon,
  title,
  onPress,
}: {
  description: string;
  icon: (typeof cardIcons)[keyof typeof cardIcons];
  title: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${description}`}
      onPress={onPress}
      style={styles.navCard}>
      <View style={styles.iconTile}>
        <SymbolView name={icon} size={22} tintColor={Colors.light.primary} style={styles.icon} />
      </View>
      <View style={styles.navCopy}>
        <Text style={styles.navTitle}>{title}</Text>
        <Text style={styles.navDetail}>{description}</Text>
      </View>
      <SymbolView
        name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
        size={22}
        tintColor={Colors.light.textSecondary}
        style={styles.chevron}
      />
    </Pressable>
  );
}

function ScreenHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <View style={styles.headerRow}>
      <IconButton
        label={t('back')}
        name={{ ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }}
        onPress={onBack}
      />
      <Text accessibilityRole="header" style={styles.headerTitle}>{title}</Text>
    </View>
  );
}

function DateShortcut({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.shortcut, selected && styles.shortcutSelected]}>
      <Text style={[styles.shortcutText, selected && styles.shortcutTextSelected]}>{label}</Text>
    </Pressable>
  );
}

function IconButton({
  disabled,
  label,
  name,
  onPress,
}: {
  disabled?: boolean;
  label: string;
  name: { ios: 'chevron.left' | 'chevron.right'; android: 'chevron_left' | 'chevron_right'; web: 'chevron_left' | 'chevron_right' };
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.iconButton, disabled && styles.iconButtonDisabled]}>
      <SymbolView name={name} size={22} tintColor={Colors.light.text} style={styles.icon} />
    </Pressable>
  );
}

function groupResultsByDraw(results: PublicLotteryResult[]) {
  const groups = new Map<string, PublicLotteryResult[]>();
  results.forEach((result) => {
    const key = getDrawGroupKey(result);
    groups.set(key, [...(groups.get(key) ?? []), result]);
  });
  return Array.from(groups.values())
    .map((group) => [...group].sort((left, right) => getGameOrder(left.game) - getGameOrder(right.game)))
    .sort((left, right) => {
      const stateOrder = SUPPORTED_STATES.indexOf(left[0].state) - SUPPORTED_STATES.indexOf(right[0].state);
      if (stateOrder !== 0) return stateOrder;
      return getDrawOrder(left[0].draw) - getDrawOrder(right[0].draw);
    });
}

function getDrawGroupKey(result: PublicLotteryResult) {
  return `${result.state}-${result.date}-${result.draw}`;
}

function getVisibleStatus(results: PublicLotteryResult[]): PublicLotteryResult['trustStatus'] {
  if (results.some((result) => result.trustStatus === 'sample')) return 'sample';
  if (results.some((result) => result.trustStatus === 'stale')) return 'stale';
  if (results.some((result) => result.trustStatus === 'source_matched')) return 'source_matched';
  return 'verified';
}

function getGameOrder(game: PublicLotteryResult['game']) {
  if (game === 'Pick 3') return 0;
  if (game === 'Pick 4') return 1;
  return 2;
}

function getDrawOrder(draw: LotteryDraw) {
  return draw === 'Morning' ? 0 : draw === 'Midday' ? 1 : draw === 'Evening' ? 2 : 3;
}

function formatDrawDate(date: string, locale: string, withWeekday: boolean) {
  const [year, month, day] = date.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day, 12));
  if (locale === 'ht-HT') {
    const weekday = withWeekday ? `${capitalize(HAITIAN_WEEKDAYS[utc.getUTCDay()])} ` : '';
    return `${weekday}${day} ${HAITIAN_MONTHS[month - 1]} ${year}`;
  }
  return new Intl.DateTimeFormat(locale, {
    weekday: withWeekday ? 'long' : undefined,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(utc);
}

function formatMonth(monthValue: string, locale: string) {
  const [year, month] = monthValue.split('-').map(Number);
  if (locale === 'ht-HT') {
    return `${capitalize(HAITIAN_MONTHS[month - 1])} ${year}`;
  }
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, month - 1, 1, 12)));
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function monthKey(date: string) {
  return date.slice(0, 7);
}

function shiftIsoDate(date: string, amount: number) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10);
}

function shiftMonth(monthValue: string, amount: number) {
  const [year, month] = monthValue.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + amount, 1));
  const nextMonth = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${nextMonth}`;
}

function isoDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function buildMonthCells(year: number, month: number) {
  const startWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: Array<number | null> = Array.from({ length: startWeekday }, () => null);
  for (let day = 1; day <= days; day += 1) cells.push(day);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

const styles = StyleSheet.create({
  page: {
    flexGrow: 1,
    backgroundColor: Colors.light.background,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: 96,
  },
  content: {
    width: '100%',
    maxWidth: Layout.contentMaxWidth,
    alignSelf: 'center',
    gap: Spacing.md,
  },
  hero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minWidth: 0,
  },
  heroCopy: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.xs,
  },
  title: {
    ...Typography.display,
    fontFamily: Fonts.semiBold,
    fontWeight: '600',
    color: Colors.light.text,
  },
  subtitle: {
    ...Typography.body,
    fontFamily: Fonts.regular,
    color: Colors.light.textSecondary,
  },
  art: {
    width: 108,
    height: 96,
    flexShrink: 0,
  },
  artWash: {
    position: 'absolute',
    top: 8,
    right: 0,
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: Colors.light.primarySoft,
  },
  ballGreen: {
    position: 'absolute',
    top: 6,
    left: 0,
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 3,
    borderColor: Colors.light.background,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.primary,
  },
  ballYellow: {
    position: 'absolute',
    top: 32,
    right: 6,
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 3,
    borderColor: Colors.light.background,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.brandYellow,
  },
  ballLight: {
    fontFamily: Fonts.semiBold,
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  ballDark: {
    fontFamily: Fonts.semiBold,
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '600',
    color: Colors.light.text,
  },
  cardList: {
    gap: Spacing.sm,
  },
  navCard: {
    minHeight: 76,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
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
  navCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  navTitle: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    color: Colors.light.text,
  },
  navDetail: {
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  chevron: {
    width: 22,
    height: 22,
    flexShrink: 0,
  },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.xs,
    paddingRight: Spacing.sm,
  },
  noteIcon: {
    width: 18,
    height: 18,
    marginTop: 2,
  },
  noteText: {
    flex: 1,
    fontFamily: Fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    minWidth: 0,
  },
  headerTitle: {
    flex: 1,
    minWidth: 0,
    fontFamily: Fonts.semiBold,
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '600',
    color: Colors.light.text,
  },
  iconButton: {
    width: Layout.minTouchTarget,
    minHeight: Layout.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButtonDisabled: {
    opacity: 0.35,
  },
  stateCard: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    padding: Spacing.sm,
    gap: Spacing.xs,
  },
  stateHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.xs,
    paddingTop: Spacing.xs,
  },
  sessionChoice: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.md,
  },
  sessionIcon: {
    width: 18,
    height: 18,
  },
  sessionLabel: {
    flex: 1,
    fontFamily: Fonts.regular,
    fontSize: 16,
    lineHeight: 22,
    color: Colors.light.text,
  },
  shortcutRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  shortcut: {
    flex: 1,
    minHeight: Layout.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.round,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    paddingHorizontal: Spacing.md,
  },
  shortcutSelected: {
    borderColor: Colors.light.primary,
    backgroundColor: Colors.light.primarySoft,
  },
  shortcutText: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
  shortcutTextSelected: {
    color: Colors.light.primary,
  },
  calendarCard: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    padding: Spacing.md,
    gap: Spacing.sm,
  },
  monthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  monthLabel: {
    flex: 1,
    textAlign: 'center',
    fontFamily: Fonts.semiBold,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '600',
    color: Colors.light.text,
  },
  weekRow: {
    flexDirection: 'row',
  },
  weekday: {
    flex: 1,
    textAlign: 'center',
    fontFamily: Fonts.medium,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    color: Colors.light.textSecondary,
  },
  dayGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCell: {
    width: '14.285%',
    minHeight: Layout.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayButtonSelected: {
    backgroundColor: Colors.light.primary,
  },
  dayButtonDisabled: {
    opacity: 0.35,
  },
  dayText: {
    fontFamily: Fonts.medium,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '500',
    color: Colors.light.text,
  },
  dayTextSelected: {
    color: '#FFFFFF',
  },
  dayTextDisabled: {
    color: Colors.light.textSecondary,
  },
  sectionLabel: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    color: Colors.light.text,
  },
  checkRow: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  dateChip: {
    alignSelf: 'flex-start',
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.round,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  dateChipText: {
    fontFamily: Fonts.medium,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '500',
    color: Colors.light.text,
  },
  loadingState: {
    minHeight: 180,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
  },
  emptyState: {
    minHeight: 160,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
    padding: Spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
  },
  emptyTitle: {
    fontFamily: Fonts.semiBold,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '600',
    color: Colors.light.text,
    textAlign: 'center',
  },
  emptyBody: {
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
    textAlign: 'center',
  },
  statusCard: {
    borderRadius: Radius.md,
    borderWidth: 1,
    padding: Spacing.md,
  },
  status_stale: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FDE68A',
  },
  status_source_matched: {
    backgroundColor: '#FBF6E4',
    borderColor: '#F0E4B8',
  },
  status_sample: {
    backgroundColor: '#FFF7ED',
    borderColor: '#FED7AA',
  },
  statusTitle: {
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
  timeZone: {
    fontFamily: Fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
  },
});
