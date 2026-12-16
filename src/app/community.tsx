import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Redirect } from 'expo-router';
import { SymbolView } from 'expo-symbols';

import { CommunityProfileCard } from '@/components/CommunityProfileCard';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { communityCopy, localizeCommunityProfile } from '@/lib/communityCopy';
import { COMMUNITY_DEMO_ENABLED, communityCategories, communityCategoryIcons, filterCommunityProfiles, getCommunityProfiles,
  type CommunityCategory, type CommunityProfile } from '@/lib/communityDiscovery';
import { useLanguage } from '@/lib/i18n';

export default function CommunityScreen() {
  return COMMUNITY_DEMO_ENABLED ? <DiscoveryScreen /> : <Redirect href="/" />;
}

function DiscoveryScreen() {
  const { width } = useWindowDimensions();
  const language = useLanguage();
  const copy = communityCopy[language];
  const [city, setCity] = useState('all');
  const [cityPickerOpen, setCityPickerOpen] = useState(false);
  const [category, setCategory] = useState<CommunityCategory>('all');
  const [search, setSearch] = useState('');
  const [selectedProfile, setSelectedProfile] = useState<CommunityProfile | null>(null);
  const profiles = useMemo(() => getCommunityProfiles().map((profile) => localizeCommunityProfile(profile, language)), [language]);
  const cities = useMemo(() => ['all', ...new Set(profiles.map((profile) => profile.city))], [profiles]);
  const visibleProfiles = useMemo(() => filterCommunityProfiles(profiles, { city, category, search }),
    [profiles, city, category, search]);
  const categoryColumns = width < 360 ? 2 : 3;
  const categoryWidth = (Math.min(width - Spacing.lg * 2, Layout.contentMaxWidth)
    - Spacing.xs * (categoryColumns - 1)) / categoryColumns;

  return (
    <View style={styles.shell}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.container}>
        <View style={styles.content}>
          <View style={styles.intro}>
            <Text accessibilityRole="header" style={styles.heading}>{copy.heading}</Text>
            <Text style={styles.subheading}>{copy.intro}</Text>
          </View>

          <Text style={styles.demoNotice}>{copy.demoNotice}</Text>

          <View style={styles.controls}>
            <Pressable accessibilityRole="button" accessibilityLabel={`${copy.city}: ${city === 'all' ? copy.allCities : city}`}
              onPress={() => setCityPickerOpen(true)} style={styles.cityButton}>
              <SymbolView name={{ ios: 'mappin', android: 'location_on', web: 'location_on' }}
                size={19} tintColor={Colors.light.primary} style={styles.controlIcon} />
              <Text style={styles.cityText} numberOfLines={1}>{city === 'all' ? copy.allCities : city}</Text>
              <SymbolView name={{ ios: 'chevron.down', android: 'keyboard_arrow_down', web: 'keyboard_arrow_down' }}
                size={18} tintColor={Colors.light.textSecondary} style={styles.controlIcon} />
            </Pressable>
            <View style={styles.searchBox}>
              <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }}
                size={20} tintColor={Colors.light.textSecondary} style={styles.controlIcon} />
              <TextInput value={search} onChangeText={setSearch} placeholder={copy.search}
                placeholderTextColor={Colors.light.textTertiary} accessibilityLabel={copy.search}
                autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={styles.searchInput} />
            </View>
          </View>

          <View style={styles.categoryGrid}>
            {communityCategories.map((item) => (
              <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: category === item }}
                accessibilityLabel={copy.categories[item]} onPress={() => setCategory(item)}
                style={[styles.categoryTile, { width: categoryWidth }, category === item && styles.categoryTileActive]}>
                <SymbolView name={communityCategoryIcons[item]} size={23}
                  tintColor={category === item ? Colors.light.background : Colors.light.primary}
                  style={styles.categoryIcon} />
                <Text style={[styles.categoryText, category === item && styles.categoryTextActive]}>
                  {copy.categories[item]}
                </Text>
              </Pressable>
            ))}
          </View>

          {visibleProfiles.length ? (
            <View style={styles.list}>
              {visibleProfiles.map((profile) => (
                <CommunityProfileCard key={profile.id} profile={profile} category={copy.categories[profile.category]}
                  demoLabel={copy.demoBadge} onPress={() => setSelectedProfile(profile)} />
              ))}
            </View>
          ) : (
            <View style={styles.empty}>
              <SymbolView name={{ ios: 'person.2.slash', android: 'person_search', web: 'person_search' }}
                size={32} tintColor={Colors.light.primary} style={styles.emptyIcon} />
              <Text style={styles.emptyTitle}>{copy.emptyTitle}</Text>
              <Text style={styles.emptyDetail}>{copy.emptyDetail}</Text>
              <Pressable accessibilityRole="button" onPress={() => { setCity('all'); setCategory('all'); setSearch(''); }}
                style={styles.clearButton}>
                <Text style={styles.clearText}>{copy.clearFilters}</Text>
              </Pressable>
            </View>
          )}
        </View>
      </ScrollView>

      <Modal visible={cityPickerOpen} transparent animationType="fade" onRequestClose={() => setCityPickerOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{copy.city}</Text>
            {cities.map((option) => (
              <Pressable key={option} accessibilityRole="button" accessibilityState={{ selected: city === option }}
                onPress={() => { setCity(option); setCityPickerOpen(false); }} style={styles.modalOption}>
                <Text style={[styles.modalOptionText, city === option && styles.modalOptionSelected]}>
                  {option === 'all' ? copy.allCities : option}
                </Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" onPress={() => setCityPickerOpen(false)} style={styles.modalClose}>
              <Text style={styles.modalCloseText}>{copy.close}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={selectedProfile !== null} transparent animationType="fade" onRequestClose={() => setSelectedProfile(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            {selectedProfile ? (
              <>
                <Text style={styles.demoNotice}>{copy.demoNotice}</Text>
                <Text style={styles.modalTitle}>{selectedProfile.name}</Text>
                <Text style={styles.detailCategory}>{copy.categories[selectedProfile.category]} · {selectedProfile.subcategory}</Text>
                <Text style={styles.detailText}>{selectedProfile.description}</Text>
                <Text style={styles.detailText}>{selectedProfile.city}, {selectedProfile.state}</Text>
              </>
            ) : null}
            <Pressable accessibilityRole="button" onPress={() => setSelectedProfile(null)} style={styles.modalClose}>
              <Text style={styles.modalCloseText}>{copy.close}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: Colors.light.background },
  container: { flexGrow: 1, paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.xxxl },
  content: { width: '100%', maxWidth: Layout.contentMaxWidth, alignSelf: 'center', gap: Spacing.lg },
  intro: { gap: Spacing.xs },
  heading: { ...Typography.display, fontFamily: Fonts.semiBold, color: Colors.light.text },
  subheading: { ...Typography.body, fontFamily: Fonts.regular, color: Colors.light.textSecondary },
  demoNotice: { fontFamily: Fonts.medium, fontSize: 13, lineHeight: 19, color: Colors.light.primary },
  controls: { gap: Spacing.sm },
  cityButton: { minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', gap: Spacing.xs,
    paddingHorizontal: Spacing.md, borderRadius: Radius.control, backgroundColor: Colors.light.surfaceMuted },
  cityText: { flex: 1, fontFamily: Fonts.medium, fontSize: 15, lineHeight: 21, color: Colors.light.text },
  controlIcon: { width: 20, height: 20, flexShrink: 0 },
  searchBox: { minHeight: Layout.minTouchTarget, flexDirection: 'row', alignItems: 'center', gap: Spacing.xs,
    paddingHorizontal: Spacing.md, borderRadius: Radius.control, backgroundColor: Colors.light.surfaceMuted },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: Spacing.sm, fontFamily: Fonts.regular,
    fontSize: 15, lineHeight: 21, color: Colors.light.text },
  categoryGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: Spacing.xs },
  categoryTile: { minHeight: 90, alignItems: 'center', justifyContent: 'center', gap: 4,
    paddingHorizontal: 4, paddingVertical: Spacing.sm, borderRadius: Radius.control,
    backgroundColor: Colors.light.primarySoft },
  categoryTileActive: { backgroundColor: Colors.light.primary },
  categoryIcon: { width: 23, height: 23 },
  categoryText: { fontFamily: Fonts.medium, fontSize: 12, lineHeight: 16, color: Colors.light.primary,
    textAlign: 'center', flexShrink: 1 },
  categoryTextActive: { color: Colors.light.background },
  list: { gap: Spacing.sm },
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
  modalOption: { minHeight: Layout.minTouchTarget, justifyContent: 'center', paddingHorizontal: Spacing.sm },
  modalOptionText: { fontFamily: Fonts.medium, fontSize: 16, lineHeight: 22, color: Colors.light.text },
  modalOptionSelected: { color: Colors.light.primary },
  modalClose: { minHeight: Layout.minTouchTarget, justifyContent: 'center', alignSelf: 'flex-end' },
  modalCloseText: { fontFamily: Fonts.medium, fontSize: 15, lineHeight: 21, color: Colors.light.primary },
  detailCategory: { fontFamily: Fonts.medium, fontSize: 14, lineHeight: 20, color: Colors.light.primary },
  detailText: { fontFamily: Fonts.regular, fontSize: 15, lineHeight: 22, color: Colors.light.textSecondary },
});
