import { useRouter } from 'expo-router';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Colors, Layout, Radius, Spacing } from '@/constants/theme';
import { t, useLanguage } from '@/lib/i18n';

export default function RegistrationChoiceScreen() {
  const router = useRouter();
  useLanguage();

  return (
    <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.sheet}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('back')} onPress={() => {
          if (Platform.OS === 'web' && typeof window !== 'undefined') window.history.back();
          else router.back();
        }} style={styles.back}>
          <Text style={styles.backText}>{t('backWithArrow')}</Text>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>{t('chooseAccount')}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('personalAccount')}
          onPress={() => {
            if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.assign('/login?mode=signUp');
            else router.push({ pathname: '/login', params: { mode: 'signUp' } });
          }}
          style={({ pressed }) => [styles.option, pressed && styles.optionPressed]}
        >
          <Text style={styles.optionTitle}>{t('personalAccount')}</Text>
          <Text style={styles.description}>{t('personalAccountDescription')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('businessAccount')}
          onPress={() => {
            if (Platform.OS === 'web' && typeof window !== 'undefined') window.location.assign('/business/register');
            else router.push('/business/register');
          }}
          style={({ pressed }) => [styles.option, pressed && styles.optionPressed]}
        >
          <Text style={styles.optionTitle}>{t('businessAccount')}</Text>
          <Text style={styles.description}>{t('businessAccountDescription')}</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.xl,
    backgroundColor: Colors.light.background,
  },
  sheet: {
    width: '100%',
    maxWidth: Layout.readingMaxWidth,
    alignSelf: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.xxl,
  },
  back: { minHeight: Layout.minTouchTarget, justifyContent: 'center', alignSelf: 'flex-start' },
  backText: { color: Colors.light.primary, fontSize: 15, fontWeight: '600' },
  title: { color: Colors.light.text, fontSize: 24, lineHeight: 30, fontWeight: '600', marginBottom: Spacing.sm },
  option: {
    minHeight: 96,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: Radius.md,
    backgroundColor: Colors.light.surface,
    padding: Spacing.lg,
    gap: Spacing.xs,
    justifyContent: 'center',
  },
  optionPressed: { borderColor: Colors.light.primary, backgroundColor: Colors.light.primarySoft },
  optionTitle: { color: Colors.light.text, fontSize: 18, lineHeight: 24, fontWeight: '600' },
  description: { color: Colors.light.textSecondary, fontSize: 14, lineHeight: 20 },
});
