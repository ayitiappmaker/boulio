import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { HorizontalCarousel } from '@/components/HorizontalCarousel';
import { CommunityProfileCard } from '@/components/CommunityProfileCard';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { communityCopy, localizeCommunityProfile } from '@/lib/communityCopy';
import { changeCommunityCategory, communityCategories, communityCategoryIcons,
  communitySubcategories, filterCommunityProfiles, getCommunityProfiles,
  type CommunityCategory, type CommunitySubcategory } from '@/lib/communityDiscovery';
import { useLanguage } from '@/lib/i18n';
import { listPublishedCommunityProfiles } from '@/lib/communityData';
import type { CommunityProfile } from '@/lib/communityDiscovery';
import { useCommunityAccess } from '@/lib/communityAccess';

export default function CommunityScreen() {
  const access = useCommunityAccess();
  if (access === 'checking') return <View style={styles.shell}><ActivityIndicator color={Colors.light.primary} /></View>;
  return access === 'allowed' ? <DiscoveryScreen /> : <Redirect href="/" />;
}

const shortCategoryLabels = {
  ht: {
    all: 'Tout', food: 'Manje', barbers: 'Kwafè',
    beauty: 'Bote', automotive: 'Machin',
    professional: 'Pwofesyonèl', other: 'Lòt sèvis',
  },
  en: {
    all: 'All', food: 'Food', barbers: 'Barbers',
    beauty: 'Beauty', automotive: 'Auto',
    professional: 'Professional', other: 'Other',
  },
  fr: {
    all: 'Tout', food: 'Cuisine', barbers: 'Coiffure',
    beauty: 'Beauté', automotive: 'Auto',
    professional: 'Services pro', other: 'Autres',
  },
  es: {
    all: 'Todos', food: 'Comida', barbers: 'Barberos',
    beauty: 'Belleza', automotive: 'Autos',
    professional: 'Profesionales', other: 'Otros',
  },
  pt: {
    all: 'Todos', food: 'Comida', barbers: 'Barbeiros',
    beauty: 'Beleza', automotive: 'Autos',
    professional: 'Profissionais', other: 'Outros',
  },
};

const scrollLabels = {
  ht: { left: 'Ale agoch', right: 'Ale adwat' },
  en: { left: 'Scroll left', right: 'Scroll right' },
  fr: { left: 'Défiler à gauche', right: 'Défiler à droite' },
  es: { left: 'Desplazar a la izquierda', right: 'Desplazar a la derecha' },
  pt: { left: 'Rolar para a esquerda', right: 'Rolar para a direita' },
};

function DiscoveryScreen() {
  const router = useRouter();
  const { height } = useWindowDimensions();
  const language = useLanguage();
  const copy = communityCopy[language];
  const citySearchLabel = {
    ht: 'Chèche yon vil...',
    en: 'Search cities...',
    fr: 'Rechercher une ville...',
    es: 'Buscar una ciudad...',
    pt: 'Pesquisar uma cidade...',
  }[language];
  const [city, setCity] = useState('all');
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [citySearch, setCitySearch] = useState('');
  const [category, setCategory] = useState<CommunityCategory>('all');
  const [subcategory, setSubcategory] = useState<CommunitySubcategory>('all');
  const [draftCategory, setDraftCategory] = useState<CommunityCategory>('all');
  const [draftSubcategory, setDraftSubcategory] = useState<CommunitySubcategory>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [published, setPublished] = useState<CommunityProfile[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let active = true;
    listPublishedCommunityProfiles().then((items) => {
      if (active) { setPublished(items); setLoadState('ready'); }
    }).catch(() => { if (active) setLoadState('error'); });
    return () => { active = false; };
  }, []);
  const profiles = useMemo(() => (loadState === 'ready' && published.length === 0 ? getCommunityProfiles() : published).map((profile) =>
    profile.publicationStatus === 'demo' ? localizeCommunityProfile(profile, language) :
      { ...profile, subcategory: copy.subcategories[profile.subcategoryKey] }), [published, loadState, language, copy]);
  const cities = useMemo(() => ['all', ...new Set(profiles.map((profile) => profile.city))], [profiles]);
  const visibleProfiles = useMemo(() => filterCommunityProfiles(profiles, { city, category, subcategory, search }),
    [profiles, city, category, subcategory, search]);
  const selectedFilter = subcategory !== 'all' ? copy.subcategories[subcategory]
    : category !== 'all' ? copy.categories[category] : null;

  function openFilters() {
    setDraftCategory(category);
    setDraftSubcategory(subcategory);
    setFiltersOpen(true);
  }

  function chooseCategory(nextCategory: CommunityCategory) {
    const next = changeCommunityCategory(nextCategory);
    setDraftCategory(next.category);
    setDraftSubcategory(next.subcategory);
  }

  return (
    <View style={styles.shell}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.container}>
        <View style={styles.content}>
          <View style={styles.intro}>
            <Text accessibilityRole="header" style={styles.heading}>{copy.heading}</Text>

          </View>

          {profiles.some((profile) => profile.publicationStatus === 'demo') ? <Text style={styles.demoNotice}>{copy.demoNotice}</Text> : null}

          <View style={styles.controls}>

            <View style={styles.searchRow}>
              <View style={styles.searchBox}>
                <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }}
                  size={20} tintColor={Colors.light.textSecondary} style={styles.controlIcon} />
                <TextInput value={search} onChangeText={setSearch} placeholder={copy.search}
                  placeholderTextColor={Colors.light.textTertiary} accessibilityLabel={copy.search}
                  autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={styles.searchInput} />
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={copy.filters} onPress={openFilters}
                style={[styles.filterButton, selectedFilter && styles.filterButtonActive]}>
                <SymbolView name={{ ios: 'slider.horizontal.3', android: 'tune', web: 'tune' }} size={20}
                  tintColor={selectedFilter ? Colors.light.background : Colors.light.primary} style={styles.controlIcon} />

              </Pressable>
            </View>
              <Pressable accessibilityRole="button" accessibilityLabel={`${copy.city}: ${city === 'all' ? copy.allCities : city}`}
              onPress={() => { setCitySearch(''); setCityPickerOpen(true); }} style={styles.cityButton}>
              <SymbolView name={{ ios: 'mappin', android: 'location_on', web: 'location_on' }}
                size={19} tintColor={Colors.light.primary} style={styles.controlIcon} />
              <Text style={styles.cityText} numberOfLines={1}>{city === 'all' ? copy.allCities : city}</Text>
              <SymbolView name={{ ios: 'chevron.down', android: 'keyboard_arrow_down', web: 'keyboard_arrow_down' }}
                size={18} tintColor={Colors.light.textSecondary} style={styles.controlIcon} />
            </Pressable>
          </View>
          <HorizontalCarousel
            leftLabel={scrollLabels[language].left}
            rightLabel={scrollLabels[language].right}
            hideArrows
              contentContainerStyle={styles.categoryTiles}>
            {communityCategories.map((item) => {
              const selected = category === item;

              return (
                <Pressable
                  key={item}
                  accessibilityRole="button"
                  accessibilityLabel={shortCategoryLabels[language][item]}
                  accessibilityState={{ selected }}
                  onPress={() => {
                    const next = changeCommunityCategory(item);
                    setCategory(next.category);
                    setSubcategory(next.subcategory);
                  }}
                  style={styles.categoryTile}>
                  <View style={[
                    styles.categoryIconBox,
                    selected && styles.categoryIconBoxSelected,
                  ]}>
                    <SymbolView
                      name={communityCategoryIcons[item]}
                      size={23}
                      tintColor={
                        selected ? Colors.light.primary : Colors.light.textSecondary
                      }
                      style={styles.categoryTileIcon}
                    />
                  </View>
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.categoryTileLabel,
                      selected && styles.categoryTileLabelSelected,
                    ]}>
                    {shortCategoryLabels[language][item]}
                  </Text>
                  <View style={[styles.categoryUnderline, selected && styles.categoryUnderlineSelected]} />
                </Pressable>
              );
            })}
          </HorizontalCarousel>
            <View style={styles.categoryDivider} />

          {selectedFilter ? <Text style={styles.selectedFilter}>{copy.filters}: {selectedFilter}</Text> : null}

          {loadState === 'loading' ? <ActivityIndicator accessibilityLabel={copy.loading} color={Colors.light.primary} /> : null}
          {loadState === 'error' ? <Text style={styles.emptyDetail}>{copy.loadError}</Text> : null}
          {visibleProfiles.length ? (
            <View style={styles.list}>
              {visibleProfiles.map((profile) => (
                <CommunityProfileCard key={profile.id} profile={profile} category={copy.categories[profile.category]}
                  demoLabel={copy.demoBadge} onPress={() => router.push({
                    pathname: '/community/[id]', params: { id: profile.id },
                  })} />
              ))}
            </View>
          ) : loadState === 'ready' ? (
            <View style={styles.empty}>
              <SymbolView name={{ ios: 'person.2.slash', android: 'person_search', web: 'person_search' }}
                size={32} tintColor={Colors.light.primary} style={styles.emptyIcon} />
              <Text style={styles.emptyTitle}>{copy.emptyTitle}</Text>
              <Text style={styles.emptyDetail}>{copy.emptyDetail}</Text>
              <Pressable accessibilityRole="button" onPress={() => { setCity('all'); setCategory('all'); setSubcategory('all'); setSearch(''); }}
                style={styles.clearButton}>
                <Text style={styles.clearText}>{copy.clearFilters}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </ScrollView>

      <Modal visible={filtersOpen} transparent animationType="slide" onRequestClose={() => setFiltersOpen(false)}>
        <View style={styles.sheetBackdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel={copy.close}
            onPress={() => setFiltersOpen(false)} style={StyleSheet.absoluteFill} />
          <View style={[styles.sheet, { maxHeight: height * 0.82 }]}>
            <View style={styles.sheetHeader}>
              <Text accessibilityRole="header" style={styles.modalTitle}>{copy.filters}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={copy.close}
                onPress={() => setFiltersOpen(false)} style={styles.sheetClose}>
                <SymbolView name={{ ios: 'xmark', android: 'close', web: 'close' }} size={22}
                  tintColor={Colors.light.textSecondary} style={styles.sheetCloseIcon} />
              </Pressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>
              <Text style={styles.sheetSectionTitle}>{copy.categoryLabel}</Text>
              {communityCategories.map((item) => (
                <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: draftCategory === item }}
                  accessibilityLabel={copy.categories[item]} onPress={() => chooseCategory(item)} style={styles.filterOption}>
                  <SymbolView name={communityCategoryIcons[item]} size={21} tintColor={Colors.light.primary} style={styles.optionIcon} />
                  <Text style={styles.filterOptionText}>{copy.categories[item]}</Text>
                  {draftCategory === item ? <Text style={styles.optionCheck}>✓</Text> : null}
                </Pressable>
              ))}
              {draftCategory !== 'all' ? (
                <>
                  <Text style={styles.sheetSectionTitle}>{copy.subcategoryLabel}</Text>
                  {(['all', ...communitySubcategories[draftCategory]] as CommunitySubcategory[]).map((item) => (
                    <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: draftSubcategory === item }}
                      accessibilityLabel={copy.subcategories[item]} onPress={() => setDraftSubcategory(item)}
                      style={styles.filterOption}>
                      <Text style={styles.filterOptionText}>{copy.subcategories[item]}</Text>
                      {draftSubcategory === item ? <Text style={styles.optionCheck}>✓</Text> : null}
                    </Pressable>
                  ))}
                </>
              ) : null}
            </ScrollView>
            <View style={styles.sheetActions}>
              <Pressable accessibilityRole="button" onPress={() => { setDraftCategory('all'); setDraftSubcategory('all'); }}
                style={styles.resetButton}><Text style={styles.resetText}>{copy.reset}</Text></Pressable>
              <Pressable accessibilityRole="button" onPress={() => {
                setCategory(draftCategory); setSubcategory(draftSubcategory); setFiltersOpen(false);
              }} style={styles.showButton}><Text style={styles.showText}>{copy.showResults}</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={cityPickerOpen} transparent animationType="fade"
        onRequestClose={() => setCityPickerOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: height * 0.8 }]}>
            <View style={styles.cityModalHeader}>
              <Text accessibilityRole="header" style={styles.modalTitle}>{copy.city}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={copy.close}
                onPress={() => setCityPickerOpen(false)} style={styles.sheetClose}>
                <SymbolView name={{ ios: 'xmark', android: 'close', web: 'close' }}
                  size={22} tintColor={Colors.light.textSecondary}
                  style={styles.sheetCloseIcon} />
              </Pressable>
            </View>

            <View style={styles.citySearchBox}>
              <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }}
                size={20} tintColor={Colors.light.textSecondary}
                style={styles.controlIcon} />
              <TextInput
                value={citySearch}
                onChangeText={setCitySearch}
                placeholder={citySearchLabel}
                accessibilityLabel={citySearchLabel}
                placeholderTextColor={Colors.light.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.searchInput}
              />
            </View>

            <ScrollView keyboardShouldPersistTaps="handled"
              style={styles.cityOptions}>
              {cities.filter((option) =>
                option === 'all' ||
                option.toLocaleLowerCase().includes(citySearch.trim().toLocaleLowerCase())
              ).map((option) => (
                <Pressable key={option} accessibilityRole="button"
                  accessibilityState={{ selected: city === option }}
                  onPress={() => {
                    setCity(option);
                    setCityPickerOpen(false);
                  }}
                  style={styles.modalOption}>
                  <Text style={[styles.modalOptionText,
                    city === option && styles.modalOptionSelected]}>
                    {option === 'all' ? copy.allCities : option}
                  </Text>
                  {city === option ? <Text style={styles.optionCheck}>✓</Text> : null}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: Colors.light.background },
  container: { flexGrow: 1, paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm, paddingBottom: Spacing.xxxl },
  content: { width: '100%', maxWidth: Layout.contentMaxWidth, alignSelf: 'center', gap: Spacing.sm },
  intro: { gap: Spacing.xs },
  heading: { fontSize: 22, lineHeight: 28, fontFamily: Fonts.semiBold, color: Colors.light.text },
  subheading: { ...Typography.body, fontFamily: Fonts.regular, color: Colors.light.textSecondary },
  demoNotice: { fontFamily: Fonts.medium, fontSize: 13, lineHeight: 19, color: Colors.light.primary },
  controls: { gap: Spacing.sm },
  cityButton: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  cityText: { flexShrink: 1, fontFamily: Fonts.medium, fontSize: 15, lineHeight: 21, color: Colors.light.text },
  controlIcon: { width: 20, height: 20, flexShrink: 0 },
  searchRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, backgroundColor: Colors.light.surfaceMuted },
  searchBox: { flex: 1, minWidth: 0, minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', gap: Spacing.xs,
    paddingHorizontal: Spacing.md, borderRadius: Radius.control, backgroundColor: Colors.light.surfaceMuted },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: Spacing.sm, fontFamily: Fonts.regular,
    fontSize: 15, lineHeight: 21, color: Colors.light.text },
  filterButton: { minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    width: Layout.minTouchTarget, borderRadius: 10, backgroundColor: 'transparent' },
  filterButtonActive: { backgroundColor: Colors.light.primary },
  filterButtonText: { fontFamily: Fonts.medium, fontSize: 13, color: Colors.light.primary },
  filterButtonTextActive: { color: Colors.light.background },
  categoryTiles: {
    gap: Spacing.sm,
    paddingVertical: Spacing.xs,
    paddingRight: Spacing.xs,
  },
  categoryTile: {
    width: 76,
    alignItems: 'center',
    gap: 3,
    paddingBottom: 4,
  },
  categoryUnderline: {
    width: 24,
    height: 2,
    backgroundColor: 'transparent',
  },
  categoryUnderlineSelected: {
    backgroundColor: Colors.light.primary,
  },
  categoryIconBox: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  categoryIconBoxSelected: {
    backgroundColor: 'transparent',
  },
  categoryTileIcon: {
    width: 23,
    height: 23,
  },
  categoryTileLabel: {
    fontFamily: Fonts.medium,
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
    color: Colors.light.textSecondary,
  },
  categoryTileLabelSelected: {
    color: Colors.light.primary,
    fontFamily: Fonts.semiBold,
  },
  categoryDivider: { height: StyleSheet.hairlineWidth, backgroundColor: Colors.light.border },
  selectedFilter: { fontFamily: Fonts.medium, fontSize: 13, lineHeight: 19, color: Colors.light.primary },
  sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(15, 23, 42, 0.3)' },
  sheet: { width: '100%', backgroundColor: Colors.light.surface, borderTopLeftRadius: Radius.lg,
    borderTopRightRadius: Radius.lg, paddingTop: Spacing.md, paddingBottom: Spacing.xl },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg, paddingBottom: Spacing.xs },
  sheetClose: { width: Layout.minTouchTarget, height: Layout.minTouchTarget,
    alignItems: 'center', justifyContent: 'center' },
  sheetCloseIcon: { width: 22, height: 22 },
  sheetContent: { paddingHorizontal: Spacing.lg, paddingBottom: Spacing.md },
  sheetSectionTitle: { fontFamily: Fonts.semiBold, fontSize: 15, lineHeight: 22,
    color: Colors.light.text, marginTop: Spacing.sm, marginBottom: Spacing.xs },
  filterOption: { minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    borderBottomWidth: 1, borderColor: Colors.light.border },
  optionIcon: { width: 21, height: 21 },
  filterOptionText: { flex: 1, fontFamily: Fonts.medium, fontSize: 15, lineHeight: 21, color: Colors.light.text },
  optionCheck: { fontFamily: Fonts.semiBold, fontSize: 18, color: Colors.light.primary },
  sheetActions: { flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm, borderTopWidth: 1, borderColor: Colors.light.border },
  resetButton: { minHeight: Layout.minTouchTarget, minWidth: 82, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: Colors.light.primary, borderRadius: Radius.control, paddingHorizontal: Spacing.sm },
  resetText: { fontFamily: Fonts.medium, fontSize: 14, color: Colors.light.primary },
  showButton: { flex: 1, minHeight: Layout.minTouchTarget, alignItems: 'center', justifyContent: 'center',
    borderRadius: Radius.control, backgroundColor: Colors.light.primary, paddingHorizontal: Spacing.sm },
  showText: { fontFamily: Fonts.semiBold, fontSize: 14, color: Colors.light.background },
  list: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: Spacing.lg },
  empty: { alignItems: 'center', padding: Spacing.xl, gap: Spacing.xs, borderWidth: 1,
    borderColor: Colors.light.border, borderRadius: Radius.lg },
  emptyIcon: { width: 32, height: 32, marginBottom: Spacing.xs },
  emptyTitle: { fontFamily: Fonts.semiBold, fontSize: 17, lineHeight: 24, color: Colors.light.text, textAlign: 'center' },
  emptyDetail: { fontFamily: Fonts.regular, fontSize: 14, lineHeight: 21, color: Colors.light.textSecondary, textAlign: 'center' },
  clearButton: { minHeight: Layout.minTouchTarget, justifyContent: 'center', marginTop: Spacing.xs },
  clearText: { fontFamily: Fonts.medium, fontSize: 14, lineHeight: 20, color: Colors.light.primary },
  modalBackdrop: { flex: 1, justifyContent: 'center', padding: Spacing.lg, backgroundColor: 'rgba(15, 23, 42, 0.3)' },
  modalCard: { width: '100%', maxWidth: 440, alignSelf: 'center', padding: Spacing.lg, gap: Spacing.sm,
    borderRadius: Radius.lg, backgroundColor: Colors.light.surface },
  modalTitle: { fontFamily: Fonts.semiBold, fontSize: 20, lineHeight: 27, color: Colors.light.text },
  cityModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  citySearchBox: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: Colors.light.surfaceMuted,
  },
  cityOptions: {
    flexGrow: 0,
    flexShrink: 1,
  },
  modalOption: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: Spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.light.border,
  },
  modalOptionText: { fontFamily: Fonts.medium, fontSize: 16, lineHeight: 22, color: Colors.light.text },
  modalOptionSelected: { color: Colors.light.primary },
  modalClose: { minHeight: Layout.minTouchTarget, justifyContent: 'center', alignSelf: 'flex-end' },
  modalCloseText: { fontFamily: Fonts.medium, fontSize: 15, lineHeight: 21, color: Colors.light.primary },
});
