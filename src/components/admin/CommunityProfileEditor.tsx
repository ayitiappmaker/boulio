import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Colors } from '@/constants/theme';
import {
  communityCategories,
  communitySubcategories,
} from '@/lib/communityDiscovery';

import type {
  CommunityAdminProfileInput,
  CommunityAdminCategory,
  CommunityAdminLanguage,
} from '@/lib/adminCommunity';

const color = Colors.light;

const categories = communityCategories.filter(
  (value): value is CommunityAdminCategory => value !== 'all'
);

const languages: CommunityAdminLanguage[] = [
  'ht', 'en', 'fr', 'es', 'pt',
];

type TextField =
  | 'professional_name'
  | 'business_name'
  | 'city'
  | 'state'
  | 'service_description'
  | 'service_area'
  | 'about'
  | 'phone_number'
  | 'whatsapp_number'
  | 'website_url'
  | 'share_url';

const fields: {
  key: TextField;
  label: string;
  required?: boolean;
  multiline?: boolean;
}[] = [
  { key: 'professional_name', label: 'Professional name', required: true },
  { key: 'business_name', label: 'Business name' },
  { key: 'city', label: 'City', required: true },
  { key: 'state', label: 'State (two letters)', required: true },
  { key: 'service_description', label: 'Service description', required: true, multiline: true },
  { key: 'service_area', label: 'Service area' },
  { key: 'about', label: 'About', multiline: true },
  { key: 'phone_number', label: 'Phone number' },
  { key: 'whatsapp_number', label: 'WhatsApp number' },
  { key: 'website_url', label: 'Website URL (HTTPS)' },
  { key: 'share_url', label: 'Share URL (HTTPS)' },
];

type Props = {
  initial?: CommunityAdminProfileInput;
  busy: boolean;
  onSave: (profile: CommunityAdminProfileInput) => Promise<void>;
  onCancel: () => void;
};

export default function CommunityProfileEditor({
  initial,
  busy,
  onSave,
  onCancel,
}: Props) {
  const { width } = useWindowDimensions();
  const compact = width < 1000;

  const [form, setForm] = useState<CommunityAdminProfileInput>({
    professional_name: initial?.professional_name ?? '',
    business_name: initial?.business_name ?? null,
    category: initial?.category ?? 'professional',
    subcategory: initial?.subcategory ?? 'tax_services',
    city: initial?.city ?? '',
    state: initial?.state ?? '',
    service_description: initial?.service_description ?? '',
    service_area: initial?.service_area ?? null,
    about: initial?.about ?? null,
    phone_number: initial?.phone_number ?? null,
    whatsapp_number: initial?.whatsapp_number ?? null,
    website_url: initial?.website_url ?? null,
    share_url: initial?.share_url ?? null,
    services: initial?.services ?? [],
    languages_spoken: initial?.languages_spoken ?? [],
  });

  const [error, setError] = useState<string | null>(null);

  function changeCategory(category: CommunityAdminCategory) {
    setForm(previous => ({
      ...previous,
      category,
      subcategory: communitySubcategories[category][0] ?? '',
    }));
  }

  function toggleLanguage(language: CommunityAdminLanguage) {
    setForm(previous => {
      const current = previous.languages_spoken ?? [];

      return {
        ...previous,
        languages_spoken: current.includes(language)
          ? current.filter(value => value !== language)
          : [...current, language],
      };
    });
  }

  function updateService(
    index: number,
    field: 'name' | 'price',
    value: string,
  ) {
    setForm(previous => ({
      ...previous,
      services: (previous.services ?? []).map(
        (service, position) =>
          position === index
            ? { ...service, [field]: value }
            : service
      ),
    }));
  }

  async function save() {
    setError(null);

    const normalized = { ...form };

    for (const field of fields) {
      const value = (form[field.key] ?? '').trim();

      if (field.required && !value) {
        setError(`${field.label} is required.`);
        return;
      }

      Object.assign(normalized, {
        [field.key]: field.required ? value : value || null,
      });
    }

    normalized.state = normalized.state.toUpperCase();

    if (!/^[A-Z]{2}$/.test(normalized.state)) {
      setError('Enter a valid two-letter state code.');
      return;
    }

    normalized.services = (form.services ?? []).map(service => ({
      name: service.name.trim(),
      price: service.price?.trim() || null,
    }));

    if (normalized.services.some(service => !service.name)) {
      setError('Every service must have a name.');
      return;
    }

    await onSave(normalized);
  }

  return (
    <View style={styles.card}>
      <View style={styles.editorHeader}>
        <Text style={styles.title}>
          {initial ? 'Edit profile' : 'Create profile'}
        </Text>
        <View style={styles.editorActions}>
          <Pressable
        disabled={busy}
        onPress={() => void save()}
        style={styles.saveButton}
      >
        <Text style={styles.saveText}>
          {busy ? 'Saving...' : 'Save profile'}
        </Text>
      </Pressable>

      <Pressable
        disabled={busy}
        onPress={onCancel}
        style={styles.cancelButton}
      >
        <Text style={styles.text}>Cancel</Text>
      </Pressable>
        </View>
      </View>

      {error && <Text style={styles.error}>{error}</Text>}

      <Text style={styles.sectionTitle}>
        Business information
      </Text>

      <View style={[styles.fieldGrid,
        compact && styles.fieldGridCompact]}>
        <View style={styles.selectorColumn}>
          <Text style={styles.label}>Category</Text>

      <View style={styles.options}>
        {categories.map(category => (
          <Pressable
            key={category}
            disabled={busy}
            onPress={() => changeCategory(category)}
            style={[
              styles.option,
              form.category === category && styles.selected,
            ]}
          >
            <Text style={styles.text}>{category}</Text>
          </Pressable>
        ))}
      </View>
        </View>
        <View style={styles.selectorColumn}>
          <Text style={styles.label}>Subcategory</Text>

      <View style={styles.options}>
        {communitySubcategories[form.category].map(subcategory => (
          <Pressable
            key={subcategory}
            disabled={busy}
            onPress={() => setForm(previous => ({
              ...previous,
              subcategory,
            }))}
            style={[
              styles.option,
              form.subcategory === subcategory && styles.selected,
            ]}
          >
            <Text style={styles.text}>
              {subcategory.replace(/_/g, ' ')}
            </Text>
          </Pressable>
        ))}
      </View>
        </View>
      </View>

      <View style={styles.fieldGrid}>
{fields.filter(field => ['professional_name', 'business_name', 'city', 'state', 'service_description'].includes(field.key)).map(field => (
        <View key={field.key} style={[
            styles.fieldColumn,
            (compact || field.multiline) && styles.fieldFull,
          ]}>
          <Text style={styles.label}>
            {field.label}{field.required ? ' *' : ''}
          </Text>

          <TextInput
            editable={!busy}
            value={form[field.key] ?? ''}
            multiline={field.multiline}
            onChangeText={value => setForm(previous => ({
              ...previous,
              [field.key]: value,
            }))}
            style={[
              styles.input,
              field.multiline && styles.multiline,
            ]}
          />
        </View>
      ))}
</View>

      <Text style={styles.sectionTitle}>Contact information</Text>

      <View style={styles.fieldGrid}>
{fields.filter(field => ['phone_number', 'whatsapp_number', 'website_url', 'share_url', 'service_area'].includes(field.key)).map(field => (
        <View key={field.key} style={[
            styles.fieldColumn,
            (compact || field.multiline) && styles.fieldFull,
          ]}>
          <Text style={styles.label}>
            {field.label}{field.required ? ' *' : ''}
          </Text>

          <TextInput
            editable={!busy}
            value={form[field.key] ?? ''}
            multiline={field.multiline}
            onChangeText={value => setForm(previous => ({
              ...previous,
              [field.key]: value,
            }))}
            style={[
              styles.input,
              field.multiline && styles.multiline,
            ]}
          />
        </View>
      ))}
</View>

      <Text style={styles.sectionTitle}>Additional information</Text>

      <View style={styles.fieldGrid}>
{fields.filter(field => ['about'].includes(field.key)).map(field => (
        <View key={field.key} style={[
            styles.fieldColumn,
            (compact || field.multiline) && styles.fieldFull,
          ]}>
          <Text style={styles.label}>
            {field.label}{field.required ? ' *' : ''}
          </Text>

          <TextInput
            editable={!busy}
            value={form[field.key] ?? ''}
            multiline={field.multiline}
            onChangeText={value => setForm(previous => ({
              ...previous,
              [field.key]: value,
            }))}
            style={[
              styles.input,
              field.multiline && styles.multiline,
            ]}
          />
        </View>
      ))}
</View>

      <Text style={styles.label}>Languages spoken</Text>

      <View style={styles.options}>
        {languages.map(language => (
          <Pressable
            key={language}
            disabled={busy}
            onPress={() => toggleLanguage(language)}
            style={[
              styles.option,
              form.languages_spoken?.includes(language)
                && styles.selected,
            ]}
          >
            <Text style={styles.text}>{language.toUpperCase()}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.label}>Services</Text>

      {(form.services ?? []).map((service, index) => (
        <View key={index} style={[
          styles.service,
          !compact && styles.serviceDesktop,
        ]}>
          <TextInput
            editable={!busy}
            value={service.name}
            placeholder="Service name"
            placeholderTextColor={color.muted}
            onChangeText={value => updateService(index, 'name', value)}
            style={[styles.input, !compact && styles.serviceInput]}
          />

          <TextInput
            editable={!busy}
            value={service.price ?? ''}
            placeholder="Price (optional)"
            placeholderTextColor={color.muted}
            onChangeText={value => updateService(index, 'price', value)}
            style={[styles.input, !compact && styles.serviceInput]}
          />

          <Pressable
            disabled={busy}
            onPress={() => setForm(previous => ({
              ...previous,
              services: (previous.services ?? []).filter(
                (_, position) => position !== index
              ),
            }))}
          >
            <Text style={styles.error}>Remove service</Text>
          </Pressable>
        </View>
      ))}

      <Pressable
        disabled={busy || (form.services?.length ?? 0) >= 30}
        onPress={() => setForm(previous => ({
          ...previous,
          services: [
            ...(previous.services ?? []),
            { name: '', price: null },
          ],
        }))}
        style={styles.button}
      >
        <Text style={styles.action}>Add service</Text>
      </Pressable>


    </View>
  );
}

const styles = StyleSheet.create({
  editorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 12,
  },
  editorActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  saveButton: {
    backgroundColor: color.primary,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  saveText: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  cancelButton: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  sectionTitle: {
    color: color.text,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 14,
    marginBottom: 6,
    paddingTop: 10,
    borderTopWidth: 1,
    borderColor: color.border,
  },
  fieldGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 4,
  },
  fieldGridCompact: {
    flexDirection: 'column',
  },
  fieldColumn: {
    width: '49%',
    minWidth: 0,
  },
  fieldFull: {
    width: '100%',
  },
  selectorColumn: {
    flex: 1,
    minWidth: 0,
    paddingRight: 8,
  },
  serviceDesktop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  serviceInput: {
    flex: 1,
    minWidth: 0,
  },

  card: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.surface,
    borderRadius: 12,
    padding: 14,
    marginTop: 12,
  },
  title: {
    color: color.text,
    fontSize: 18,
    fontWeight: '700',
  },
  label: {
    color: color.text,
    fontWeight: '600',
    marginTop: 6,
    marginBottom: 4,
  },
  text: {
    color: color.text,
  },
  input: {
    color: color.text,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    padding: 8,
    marginBottom: 4,
  },
  multiline: {
    minHeight: 64,
    textAlignVertical: 'top',
  },
  options: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  option: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    padding: 8,
  },
  selected: {
    borderColor: color.primary,
    borderWidth: 2,
  },
  service: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    padding: 8,
    marginTop: 8,
  },
  error: {
    color: color.danger,
    marginVertical: 8,
  },
  button: {
    paddingVertical: 12,
  },
  action: {
    color: color.primary,
    fontWeight: '600',
  },
});
