import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

export const ADMIN_SECTIONS = [
  { key: 'overview', label: 'Overview' },
  { key: 'consumer', label: 'Consumer' },
  { key: 'commercial', label: 'Commercial' },
  { key: 'pricing', label: 'Pricing' },
  { key: 'community', label: 'Community' },
  { key: 'finance', label: 'Finance' },
  { key: 'system', label: 'System controls' },
  { key: 'audit', label: 'Audit logs' },
] as const;

export type AdminSection =
  (typeof ADMIN_SECTIONS)[number]['key'];

type Props = {
  active: AdminSection;
  onChange: (section: AdminSection) => void;
  compact: boolean;
  disabled?: boolean;
};

export default function AdminNavigation({
  active,
  onChange,
  compact,
  disabled = false,
}: Props) {
  return (
    <View style={[
      styles.container,
      compact ? styles.compact : styles.desktop,
    ]}>
      <View style={styles.brand}>
        <Text style={styles.brandName}>Boulio</Text>
        <Text style={styles.brandSubtitle}>
          Administration
        </Text>
      </View>

      <ScrollView
        horizontal={compact}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          styles.menu,
          compact && styles.compactMenu,
        ]}
      >
        {ADMIN_SECTIONS.map(section => (
          <Pressable
            key={section.key}
            accessibilityRole="button"
            accessibilityState={{
              selected: active === section.key,
              disabled,
            }}
            disabled={disabled}
            onPress={() => onChange(section.key)}
            style={({ pressed }) => [
              styles.item,
              active === section.key && styles.selected,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[
              styles.itemText,
              active === section.key && styles.selectedText,
            ]}>
              {section.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#152438',
  },
  desktop: {
    width: 224,
    flexShrink: 0,
  },
  compact: {
    width: '100%',
  },
  brand: {
    paddingHorizontal: 20,
    paddingVertical: 18,
  },
  brandName: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '700',
  },
  brandSubtitle: {
    color: '#94A3B8',
    fontSize: 12,
    marginTop: 3,
  },
  menu: {
    paddingHorizontal: 12,
    paddingBottom: 16,
    gap: 5,
  },
  compactMenu: {
    flexDirection: 'row',
  },
  item: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 7,
    minHeight: 44,
    justifyContent: 'center',
  },
  selected: {
    backgroundColor: '#2D4259',
  },
  pressed: {
    opacity: 0.75,
  },
  itemText: {
    color: '#CBD5E1',
    fontSize: 14,
    fontWeight: '500',
  },
  selectedText: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
});
