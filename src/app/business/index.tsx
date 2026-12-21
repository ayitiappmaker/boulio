import { useCallback, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';

import {
  BusinessColors,
  BusinessFonts,
  BusinessStyles,
} from '@/components/business/businessTheme';
import { useCommercialCopy } from '@/lib/commercialI18n';
import { BusinessLayout } from '@/components/business/BusinessLayout';
import {
  BusinessDashboard,
} from '@/components/business/BusinessDashboard';

import { PrimaryButton } from '@/components/PrimaryButton';
import { Radius, Spacing } from '@/constants/theme';
import { getCurrentSession, signOut } from '@/lib/auth';
import {
  getCommercialAccounts,
  type CommercialAccount,
} from '@/lib/commercial';

export default function BusinessPortalScreen() {
  const router = useRouter();
  const copy = useCommercialCopy();

  const [accounts, setAccounts] =
    useState<CommercialAccount[]>([]);

  const [selectedId, setSelectedId] =
    useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError('');
    setAccounts([]);
    setSelectedId(null);

    try {
      const session = await getCurrentSession();

      if (!session) {
        router.replace('/business/login');
        return;
      }

      const available = await getCommercialAccounts();

      setAccounts(available);

      if (available.length === 1) {
        setSelectedId(available[0].id);
      }
    } catch {
      setError(copy.loadError);
    } finally {
      setLoading(false);
    }
  }, [router, copy]);

  useFocusEffect(
    useCallback(() => {
      void loadAccounts();
    }, [loadAccounts])
  );

  const handleSignOut = async () => {
    setLoading(true);
    setError('');

    try {
      await signOut();
      setAccounts([]);
      setSelectedId(null);
      router.replace('/business/login');
    } catch {
      setError(copy.signOutError);
      setLoading(false);
    }
  };

  const account = accounts.find(
    (item) => item.id === selectedId
  );

  if (!loading && !error && account) {
    return (
      <BusinessDashboard
        account={account}
        onBusinessNameChange={(businessName) => setAccounts(current => current.map(item =>
          item.id === account.id ? { ...item, business_name: businessName } : item
        ))}
        onSignOut={() => void handleSignOut()}
        onSwitchBusiness={
          accounts.length > 1
            ? () => setSelectedId(null)
            : undefined
        }
      />
    );
  }

  return (
    <BusinessLayout contentContainerStyle={styles.container}>
      <View style={styles.sheet}>
        <Text style={styles.eyebrow}>{copy.business}</Text>

        {loading ? (
          <ActivityIndicator color={BusinessColors.primary} />
        ) : error ? (
          <>
            <Text style={styles.error}>{error}</Text>

            <PrimaryButton
              label={copy.retry}
              onPress={() => void loadAccounts()}
            />
          </>
        ) : accounts.length === 0 ? (
          <>
            <Text style={styles.title}>
              {copy.noActiveAccount}
            </Text>

            <Text style={styles.subtitle}>
              {copy.createBusiness}
            </Text>

            <PrimaryButton
              label={copy.createAccount}
              onPress={() => router.replace('/business/register')}
            />
          </>
        ) : !account ? (
          <>
            <Text style={styles.title}>
              {copy.selectBusiness}
            </Text>

            {accounts.map((item) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                onPress={() => setSelectedId(item.id)}
                style={styles.card}
              >
                <Text style={styles.cardTitle}>
                  {item.business_name}
                </Text>

                <Text style={styles.subtitle}>
                  {item.account_type === 'retailer'
                    ? copy.reseller
                    : copy.operator}
                </Text>
              </Pressable>
            ))}
          </>
        ) : (
          <>
            <Text style={styles.title}>
              {account.business_name}
            </Text>

            <Text style={styles.active}>
              {copy.activeAccount}
            </Text>

            <View style={styles.card}>
              <Text style={styles.subtitle}>{copy.accountType}</Text>

              <Text style={styles.cardTitle}>
                {account.account_type === 'retailer'
                  ? copy.reseller
                  : copy.operator}
              </Text>

              <Text style={styles.subtitle}>
                {copy.currency}: {account.currency}
              </Text>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>
                {copy.accountReady}
              </Text>

              <Text style={styles.subtitle}>
                {copy.salesUnavailable}
              </Text>
            </View>

            {accounts.length > 1 && (
              <Pressable
                accessibilityRole="button"
                onPress={() => setSelectedId(null)}
              >
                <Text style={styles.link}>
                  {copy.switchBusiness}
                </Text>
              </Pressable>
            )}
          </>
        )}

        {!loading && (
          <Pressable
            accessibilityRole="button"
            onPress={() => void handleSignOut()}
          >
            <Text style={styles.link}>{copy.signOut}</Text>
          </Pressable>
        )}
      </View>
    </BusinessLayout>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    backgroundColor: BusinessColors.white,
    padding: Spacing.lg,
  },
  sheet: {
    width: '100%',
    maxWidth: 390,
    alignSelf: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.xl,
  },
  eyebrow: {
    fontSize: 12,
    fontFamily: BusinessFonts.bold,
    letterSpacing: 2,
    textAlign: 'center',
    color: BusinessColors.primary,
  },
  title: BusinessStyles.title,
  subtitle: BusinessStyles.subtitle,
  active: {
    fontSize: 14,
    fontFamily: BusinessFonts.semiBold,
    color: BusinessColors.primary,
  },
  card: {
    padding: Spacing.lg,
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: BusinessColors.border,
    backgroundColor: BusinessColors.white,
  },
  cardTitle: {
    fontSize: 18,
    fontFamily: BusinessFonts.semiBold,
    color: BusinessColors.ink,
  },
  error: {
    fontFamily: BusinessFonts.regular,
    color: BusinessColors.danger,
    fontSize: 14,
  },
  link: {
    color: BusinessColors.primary,
    textAlign: 'center',
    fontFamily: BusinessFonts.semiBold,
    paddingVertical: 12,
  },
});
