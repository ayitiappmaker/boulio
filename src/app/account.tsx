import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { ChipSelector } from '@/components/ChipSelector';
import { CompleteProfileForm, type ProfileFormValues } from '@/components/CompleteProfileForm';
import { PrimaryButton } from '@/components/PrimaryButton';
import { SectionCard } from '@/components/SectionCard';
import { Colors, Layout, Radius, Spacing } from '@/constants/theme';
import { getCurrentSession, signOut, subscribeToSessionChanges } from '@/lib/auth';
import { fetchMyActivity } from '@/lib/activity';
import { deleteSavedRecipient, fetchSavedRecipients, type SavedRecipientRecord } from '@/lib/savedRecipients';
import type { DataRequestRecord } from '@/lib/dataRequests';
import { getFulfillmentStatusLabel, getTopUpOrderCustomerSummary } from '@/lib/fulfillment';
import { getLanguage, supportedLanguages, setLanguage, t, useLanguage } from '@/lib/i18n';
import { fetchMyProfile, isProfileRequiredError, upsertMyProfile, type ProfileRecord } from '@/lib/profile';
import { getStoredUserMode, setStoredUserMode, subscribeToUserModeChanges } from '@/lib/userMode';
import type { TopUpOrderRecord } from '@/lib/topupOrders';
import type { Session } from '@supabase/supabase-js';
import type { UserMode } from '@/lib/types';

type AccountSection = 'account' | 'activity' | 'contacts' | 'information' | 'language' | 'help';

export default function AccountScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ section?: string | string[] }>();
  const requestedSection = Array.isArray(params.section) ? params.section[0] : params.section;
  useLanguage();
  const { width } = useWindowDimensions();
  const isDesktop = width >= Layout.desktopBreakpoint;

  const [activeSection, setActiveSection] = useState<AccountSection>(
    requestedSection === 'contacts' ? 'contacts' : 'account'
  );

  useEffect(() => {
    if (requestedSection === 'contacts') {
      setActiveSection('contacts');
    }
  }, [requestedSection]);
  const [session, setSession] = useState<Session | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [signOutLoading, setSignOutLoading] = useState(false);
  const [activityTopUpOrders, setActivityTopUpOrders] = useState<TopUpOrderRecord[]>([]);
  const [activityDataRequests, setActivityDataRequests] = useState<DataRequestRecord[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [savedRecipients, setSavedRecipients] = useState<SavedRecipientRecord[]>([]);
  const [savedRecipientsLoading, setSavedRecipientsLoading] = useState(false);
  const [savedRecipientsError, setSavedRecipientsError] = useState<string | null>(null);
  const [recipientActionError, setRecipientActionError] = useState<string | null>(null);
  const [deletingRecipientId, setDeletingRecipientId] = useState<string | null>(null);
  const [userMode, setUserMode] = useState<UserMode>(() => getStoredUserMode());
  const [profile, setProfile] = useState<ProfileRecord | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileEditing, setProfileEditing] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileForm, setProfileForm] = useState<ProfileFormValues>({
    fullName: '',
    phoneNumber: '',
    country: '',
    userMode: 'haiti_user',
  });

  const refreshActivity = useCallback(() => {
    if (!session) {
      setActivityTopUpOrders([]);
      setActivityDataRequests([]);
      setActivityError(null);
      setActivityLoading(false);
      return undefined;
    }

    let active = true;
    setActivityLoading(true);
    setActivityError(null);

    void fetchMyActivity()
      .then((nextActivity) => {
        if (active) {
          setActivityTopUpOrders(nextActivity.topUpOrders);
          setActivityDataRequests(nextActivity.dataRequests);
          setActivityError(null);
        }
      })
      .catch(() => {
        if (active) {
          setActivityTopUpOrders([]);
          setActivityDataRequests([]);
          setActivityError(t('activityLoadFailed'));
        }
      })
      .finally(() => {
        if (active) {
          setActivityLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [session]);

  useEffect(() => {
    let active = true;

    void getCurrentSession()
      .then((nextSession) => {
        if (active) {
          setSession(nextSession);
        }
      })
      .catch(() => {
        if (active) {
          setSession(null);
        }
      })
      .finally(() => {
        if (active) {
          setLoadingSession(false);
        }
      });

    const unsubscribe = subscribeToSessionChanges((nextSession) => {
      setSession(nextSession);
    });
    const unsubscribeMode = subscribeToUserModeChanges(setUserMode);

    return () => {
      active = false;
      unsubscribe();
      unsubscribeMode();
    };
  }, []);

  useEffect(() => {
    let active = true;

    if (!session || session.user.is_anonymous) {
      void Promise.resolve().then(() => {
        if (!active) return;
        setProfile(null);
        setProfileLoading(false);
        setProfileEditing(false);
        setProfileMessage(null);
        setProfileError(null);
        setProfileForm({
          fullName: '',
          phoneNumber: '',
          country: '',
          userMode: 'haiti_user',
        });
      });
      return () => { active = false; };
    }

    void Promise.resolve()
      .then(() => {
        if (active) setProfileLoading(true);
        return fetchMyProfile();
      })
      .then((nextProfile) => {
        if (!active) {
          return;
        }

        setProfile(nextProfile);
        setProfileForm(profileToFormValues(nextProfile));
        setStoredUserMode(nextProfile?.userMode ?? getStoredUserMode());
        setProfileEditing(!nextProfile || !isProfileCompleteRecord(nextProfile));
      })
      .catch(() => {
        if (active) {
          setProfile(null);
          setProfileForm({
            fullName: '',
            phoneNumber: '',
            country: '',
            userMode: getStoredUserMode(),
          });
          setProfileEditing(true);
        }
      })
      .finally(() => {
        if (active) {
          setProfileLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [session]);

  useFocusEffect(
    useCallback(() => {
      return refreshActivity();
    }, [refreshActivity])
  );

  useEffect(() => {
    let active = true;

    if (!session) {
      void Promise.resolve().then(() => {
        if (!active) return;
        setSavedRecipients([]);
        setSavedRecipientsError(null);
        setRecipientActionError(null);
        setSavedRecipientsLoading(false);
      });
      return () => { active = false; };
    }

    void Promise.resolve()
      .then(() => {
        if (active) setSavedRecipientsLoading(true);
        return fetchSavedRecipients();
      })
      .then((nextRecipients) => {
        if (active) {
          setSavedRecipients(nextRecipients);
          setSavedRecipientsError(null);
        }
      })
      .catch(() => {
        if (active) {
          setSavedRecipients([]);
          setSavedRecipientsError(t('savedRecipientsLoadFailed'));
        }
      })
      .finally(() => {
        if (active) {
          setSavedRecipientsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [session]);

  const handleSignOut = async () => {
    setSignOutLoading(true);

    try {
      await signOut();
      setSession(null);
      setProfile(null);
      setProfileEditing(false);
      setProfileMessage(null);
      setProfileError(null);
      setProfileForm({
        fullName: '',
        phoneNumber: '',
        country: '',
        userMode: 'haiti_user',
      });
      setActivityTopUpOrders([]);
      setActivityDataRequests([]);
      setActivityError(null);
      setSavedRecipients([]);
      setSavedRecipientsError(null);
      setRecipientActionError(null);
      setActiveSection('account');
    } catch {
      // Keep sign-out failures quiet; the account screen remains usable.
    } finally {
      setSignOutLoading(false);
    }
  };

  const handleDeleteRecipient = async (recipientId: string) => {
    setDeletingRecipientId(recipientId);

    setRecipientActionError(null);

    try {
      await deleteSavedRecipient(recipientId);
      setSavedRecipients((currentRecipients) => currentRecipients.filter((recipient) => recipient.id !== recipientId));
    } catch {
      setRecipientActionError(t('recipientDeleteFailed'));
    } finally {
      setDeletingRecipientId(null);
    }
  };

  const handleProfileSave = async () => {
    if (session?.user.is_anonymous) {
      setProfileError(t('guestAccountBody'));
      return;
    }

    if (
      !profileForm.fullName.trim() ||
      !profileForm.phoneNumber.trim() ||
      !profileForm.country.trim() ||
      !profileForm.userMode
    ) {
      setProfileError(t('profileRequiredForService'));
      return;
    }

    setProfileSaving(true);
    setProfileError(null);
    setProfileMessage(null);

    try {
      const nextProfile = await upsertMyProfile(profileForm);
      setProfile(nextProfile);
      setProfileForm(profileToFormValues(nextProfile));
      setStoredUserMode(nextProfile.userMode ?? getStoredUserMode());
      setProfileEditing(false);
      setProfileMessage(t('profileSaved'));
    } catch (error) {
      if (isProfileRequiredError(error)) {
        setProfileError(t('profileRequiredForService'));
      } else {
        setProfileError(error instanceof Error ? error.message : t('profileRequiredForService'));
      }
    } finally {
      setProfileSaving(false);
    }
  };

  const openProfileEditor = () => {
    setProfileForm(profileToFormValues(profile));
    setProfileEditing(true);
    setProfileMessage(null);
    setProfileError(null);
  };

  const navigation: { key: AccountSection; label: string }[] = [
    { key: 'account', label: t('myAccount') },
    { key: 'activity', label: t('myActivity') },
    { key: 'contacts', label: t('myContacts') },
    { key: 'information', label: t('myInformation') },
    { key: 'language', label: t('language') },
    { key: 'help', label: t('help') },
  ];

  return (
    <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>{t('myAccount')}</Text>
        <Text style={styles.subtitle}>{t('accountSubtitle')}</Text>
      </View>

      <View style={[styles.workspace, isDesktop && styles.workspaceDesktop]}>
        <View
          style={[
            styles.navigation,
            isDesktop && styles.navigationDesktop,
            isDesktop && styles.navigationContentDesktop,
          ]}>
          {navigation.map((item) => {
            const selected = activeSection === item.key;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected }}
                key={item.key}
                onPress={() => setActiveSection(item.key)}
                style={[
                  styles.navigationItem,
                  isDesktop && styles.navigationItemDesktop,
                  selected && styles.navigationItemSelected,
                ]}>
                <Text style={[styles.navigationLabel, selected && styles.navigationLabelSelected]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
          {session ? (
            <Pressable
              accessibilityRole="button"
              disabled={signOutLoading}
              onPress={handleSignOut}
              style={[styles.navigationItem, isDesktop && styles.navigationItemDesktop]}>
              <Text style={styles.signOutLabel}>{t('signOut')}</Text>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.panel}>
          {activeSection === 'account' ? (
            <SectionCard title={t('myAccount')} subtitle={t('accountOverviewDetail')}>
              {loadingSession ? (
                <View accessibilityLiveRegion="polite" style={styles.loadingRow}>
                  <ActivityIndicator color={Colors.light.primary} />
                  <Text style={styles.helper}>{t('checkingSession')}</Text>
                </View>
              ) : session ? (
                <View style={styles.profileSummary}>
                  <SummaryRow label={t('email')} value={session.user.email ?? t('noEmailOnFile')} />
                  {profile?.fullName ? <SummaryRow label={t('fullName')} value={profile.fullName} /> : null}
                  <PrimaryButton label={t('myInformation')} onPress={() => setActiveSection('information')} style={styles.actionButton} />
                </View>
              ) : (
                <View style={styles.emptyState}>
                  <Text style={styles.sectionTitle}>{t('accountSignedOut')}</Text>
                  <Text style={styles.helper}>{t('accountSignedOutDetail')}</Text>
                </View>
              )}
            </SectionCard>
          ) : null}

          {activeSection === 'activity' ? (
            <SectionCard title={t('myActivity')} subtitle={t('recentActivity')}>
              {!session ? (
                <EmptyState title={t('accountSignedOut')} body={t('signInToViewActivity')} />
              ) : activityLoading ? (
                <EmptyState title={t('myActivity')} body={t('loadingActivity')} />
              ) : activityError ? (
                <EmptyState title={t('myActivity')} body={activityError} />
              ) : activityTopUpOrders.length === 0 && activityDataRequests.length === 0 ? (
                <EmptyState title={t('myActivity')} body={t('noActivityYet')} />
              ) : (
                <View style={styles.activityList}>
                  {[...mapTopUpActivity(activityTopUpOrders), ...mapDataRequestActivity(activityDataRequests)]
                    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
                    .map((item) =>
                      item.kind === 'topup_order' ? (
                        <View key={item.id} style={styles.orderCard}>
                          <View style={styles.orderCardHeader}>
                            <View style={styles.orderCardHeaderCopy}>
                              <Text style={styles.activityType}>{item.typeLabel}</Text>
                              <Text style={styles.orderCardProduct}>{item.productName}</Text>
                            </View>
                            <View style={[styles.statusChip, statusToneStyles[item.statusTone]]}>
                              <Text style={[styles.statusChipText, statusToneTextStyles[item.statusTone]]}>{item.statusLabel}</Text>
                            </View>
                          </View>
                          <Text style={styles.orderCardSummary}>{item.statusDetail}</Text>
                          <View style={styles.orderDetailGrid}>
                            {item.detailRows.map((detail) => (
                              <View key={`${item.id}-${detail.label}`} style={styles.orderDetailItem}>
                                <Text style={styles.orderDetailLabel}>{detail.label}</Text>
                                <Text style={styles.orderDetailValue}>{detail.value}</Text>
                              </View>
                            ))}
                          </View>
                        </View>
                      ) : (
                        <View key={item.id} style={styles.activityRow}>
                          <View style={styles.activityRowMain}>
                            <View style={styles.activityRowTop}>
                              <Text style={styles.activityType}>{item.typeLabel}</Text>
                              <Text style={styles.activityAmount}>{formatMoney(item.totalUsd)}</Text>
                            </View>
                            <Text style={styles.activitySubtitle}>{item.recipientPhone}</Text>
                            <Text style={styles.activityDetail}>{item.productName}</Text>
                            <View style={styles.activityMetaRow}>
                              <Text style={styles.activityDate}>{formatDate(item.createdAt)}</Text>
                              <Text style={styles.activityStatus}>{item.statusLabel}</Text>
                            </View>
                          </View>
                        </View>
                      )
                    )}
                </View>
              )}
            </SectionCard>
          ) : null}

          {activeSection === 'contacts' ? (
            <SectionCard title={t('myContacts')} subtitle={t('savedRecipientsDetail')}>
              {savedRecipientsError ? (
                <Text accessibilityRole="alert" style={styles.errorText}>{savedRecipientsError}</Text>
              ) : null}
              {recipientActionError ? (
                <Text accessibilityRole="alert" style={styles.errorText}>{recipientActionError}</Text>
              ) : null}
              {savedRecipientsLoading ? (
                <EmptyState title={t('myContacts')} body={t('loadingSavedRecipients')} />
              ) : savedRecipientsError ? null : savedRecipients.length === 0 ? (
                <View style={styles.emptyState}>
                  <Text style={styles.sectionTitle}>{t('noSavedRecipients')}</Text>
                  <Text style={styles.helper}>{session ? t('addRecipient') : t('guestAccountBody')}</Text>
                  {session ? (
                    <PrimaryButton
                      label={t('addRecipient')}
                      onPress={() => router.push('/topup')}
                      style={styles.actionButton}
                    />
                  ) : null}
                </View>
              ) : (
                <View style={styles.list}>
                  {savedRecipients.map((recipient) => (
                    <View key={recipient.id} style={styles.recipientRow}>
                      <View style={styles.rowMain}>
                        <Text style={styles.rowTitle}>{recipient.name}</Text>
                        <Text style={styles.rowSubtitle}>{recipient.carrier} · {recipient.phoneNumber}</Text>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        disabled={deletingRecipientId === recipient.id}
                        onPress={() => handleDeleteRecipient(recipient.id)}
                        style={styles.deleteButton}>
                        <Text style={styles.deleteButtonText}>
                          {deletingRecipientId === recipient.id ? t('loadingSavedRecipients') : t('deleteRecipient')}
                        </Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              )}
            </SectionCard>
          ) : null}

          {activeSection === 'information' ? (
            <SectionCard
              title={t('myInformation')}
              subtitle={session?.user.is_anonymous ? t('guestAccountBody') : t('completeProfileToContinue')}>
              {!session ? (
                <View style={styles.emptyState}>
                  <Text style={styles.sectionTitle}>{t('guestAccountTitle')}</Text>
                  <Text style={styles.helper}>{t('guestAccountBody')}</Text>
                </View>
              ) : session.user.is_anonymous ? (
                <View style={styles.emptyState}>
                  <Text style={styles.sectionTitle}>{t('guestAccountTitle')}</Text>
                  <Text style={styles.helper}>{t('guestAccountBody')}</Text>
                </View>
              ) : profileLoading ? (
                <EmptyState title={t('myInformation')} body={t('loadingProfile')} />
              ) : profileEditing || !isProfileCompleteRecord(profile) ? (
                <View style={styles.stack}>
                  {profileMessage ? <Text style={styles.successText}>{profileMessage}</Text> : null}
                  {profileError ? <Text style={styles.errorText}>{profileError}</Text> : null}
                  <CompleteProfileForm
                    values={profileForm}
                    onChange={(patch) => setProfileForm((current) => ({ ...current, ...patch }))}
                    onSave={handleProfileSave}
                    saving={profileSaving}
                    submitLabel={t('saveProfile')}
                    helper={t('profileRequiredForService')}
                  />
                  {isProfileCompleteRecord(profile) ? (
                    <Pressable accessibilityRole="button" onPress={() => setProfileEditing(false)} style={styles.profileCancelButton}>
                      <Text style={styles.profileCancelText}>{t('cancel')}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                <View style={styles.profileSummary}>
                  {profileMessage ? <Text style={styles.successText}>{profileMessage}</Text> : null}
                  <SummaryRow label={t('fullName')} value={profile?.fullName || '—'} />
                  <SummaryRow label={t('phoneNumber')} value={profile?.phoneNumber || '—'} />
                  <SummaryRow label={t('country')} value={profile?.country || '—'} />
                  <SummaryRow label={t('currentMode')} value={modeLabel(profile?.userMode ?? userMode)} />
                  <PrimaryButton label={t('editProfile')} onPress={openProfileEditor} style={styles.actionButton} />
                </View>
              )}
            </SectionCard>
          ) : null}

          {activeSection === 'language' ? (
            <SectionCard title={t('language')} subtitle={t('languageDetail')}>
              <ChipSelector
                value={getLanguage()}
                options={supportedLanguages.map((languageOption) => languageOption.code)}
                onChange={setLanguage}
                renderLabel={languageLabel}
              />
            </SectionCard>
          ) : null}

          {activeSection === 'help' ? (
            <SectionCard title={t('help')} subtitle={t('supportQuestionsFeedback')}>
              <View style={styles.supportCard}>
                <Text selectable style={styles.rowTitle}>support@boulio.app</Text>
              </View>
            </SectionCard>
          ) : null}
        </View>
      </View>
    </ScrollView>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <View style={styles.emptyState}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <Text style={styles.helper}>{body}</Text>
    </View>
  );
}

function profileToFormValues(profile: ProfileRecord | null): ProfileFormValues {
  return {
    fullName: profile?.fullName ?? '',
    phoneNumber: profile?.phoneNumber ?? '',
    country: profile?.country ?? '',
    userMode: profile?.userMode ?? 'haiti_user',
  };
}

function isProfileCompleteRecord(profile: ProfileRecord | null) {
  return Boolean(
    profile?.fullName.trim() &&
      profile?.phoneNumber.trim() &&
      profile?.country.trim() &&
      profile?.userMode
  );
}

type ActivityRowItem = {
  id: string;
  kind: 'topup_order' | 'data_request';
  typeLabel: string;
  recipientPhone: string;
  productName: string;
  totalUsd: number;
  statusLabel: string;
  statusDetail: string;
  statusTone: 'neutral' | 'success' | 'warning' | 'danger';
  detailRows: { label: string; value: string }[];
  createdAt: string;
};

function mapTopUpActivity(orders: TopUpOrderRecord[]): ActivityRowItem[] {
  return orders.map((order) => {
    const summary = getTopUpOrderCustomerSummary({
      status: order.status,
      paymentStatus: order.paymentStatus,
      supplierStatus: order.supplierStatus,
    });

    return {
      id: `topup-${order.id}`,
      kind: 'topup_order',
      typeLabel: t('topUpOrder'),
      recipientPhone: order.recipientPhone,
      productName: order.productName,
      totalUsd: order.totalUsd,
      statusDetail: summary.detail,
      statusLabel: summary.label,
      statusTone: summary.tone,
      detailRows: [
        { label: t('carrier'), value: order.carrier },
        { label: t('product'), value: order.productName },
        { label: t('recipientPhone'), value: order.recipientPhone },
        { label: t('amount'), value: formatMoney(order.amountUsd) },
        { label: t('serviceFee'), value: formatMoney(order.serviceFeeUsd) },
        { label: t('total'), value: formatMoney(order.totalUsd) },
        { label: t('orderDate'), value: formatDate(order.createdAt) },
        { label: t('status'), value: summary.label },
      ],
      createdAt: order.createdAt,
    };
  });
}

function mapDataRequestActivity(requests: DataRequestRecord[]): ActivityRowItem[] {
  return requests.map((request) => ({
    id: `request-${request.id}`,
    kind: 'data_request',
    typeLabel: t('dataRequest'),
    recipientPhone: request.recipientPhone,
    productName: request.bundleLabel ?? request.productName,
    totalUsd: request.totalUsd,
    statusLabel: getFulfillmentStatusLabel({
      targetType: 'data_request',
      publicStatus: request.publicStatus,
      internalStatus: request.internalStatus,
      paymentStatus: request.paymentStatus,
      fulfillmentStatus: request.fulfillmentStatus,
    }),
    statusDetail: '',
    statusTone: 'neutral',
    detailRows: [],
    createdAt: request.createdAt,
  }));
}

function formatDate(value: string) {
  return value.slice(0, 10);
}

function formatMoney(value: number) {
  return `$${value.toFixed(2)}`;
}

function languageLabel(code: string) {
  return supportedLanguages.find((language) => language.code === code)?.label ?? code;
}

function modeLabel(mode: UserMode) {
  return mode === 'diaspora_supporter' ? t('diasporaSupporter') : t('haitiUser');
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.summaryRow}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={styles.summaryValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 1120,
    alignSelf: 'center',
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.xl,
    paddingBottom: 96,
    gap: Spacing.xl,
    backgroundColor: Colors.light.background,
  },
  header: {
    gap: Spacing.xs,
  },
  title: {
    fontSize: 32,
    lineHeight: 39,
    fontWeight: '700',
    color: Colors.light.text,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    color: Colors.light.textSecondary,
  },
  workspace: {
    gap: Spacing.lg,
  },
  workspaceDesktop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.xl,
    width: '100%',
  },
  navigation: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  navigationDesktop: {
    width: 240,
    flexShrink: 0,
  },
  navigationContentDesktop: {
    flexDirection: 'column',
  },
  navigationItem: {
    flexGrow: 1,
    flexBasis: 140,
    minHeight: Layout.minTouchTarget,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    justifyContent: 'center',
  },
  navigationItemSelected: {
    backgroundColor: Colors.light.surfaceMuted,
  },
  navigationItemDesktop: {
    width: '100%',
    flexBasis: 'auto',
    flexGrow: 0,
  },
  navigationLabel: {
    fontSize: 16,
    lineHeight: 23,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  navigationLabelSelected: {
    color: Colors.light.primary,
    fontWeight: '700',
  },
  signOutLabel: {
    fontSize: 16,
    lineHeight: 23,
    color: Colors.light.danger,
    fontWeight: '600',
  },
  panel: {
    flex: 1,
    minWidth: 0,
  },
  loadingRow: {
    minHeight: 120,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
  },
  block: {
    gap: Spacing.sm,
  },
  stack: {
    gap: Spacing.sm,
  },
  label: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: Colors.light.textSecondary,
  },
  value: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '600',
    color: Colors.light.text,
  },
  helper: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  successText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.success,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.danger,
    fontWeight: '600',
  },
  profileSummary: {
    gap: Spacing.sm,
  },
  summaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: Colors.light.border,
  },
  summaryLabel: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    flexShrink: 1,
  },
  summaryValue: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.text,
    fontWeight: '600',
    textAlign: 'right',
    flexShrink: 1,
  },
  authCard: {
    gap: Spacing.sm,
    paddingVertical: Spacing.sm,
    paddingHorizontal: 0,
    borderRadius: Radius.lg,
  },
  sectionTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    color: Colors.light.text,
  },
  email: {
    fontSize: 15,
    lineHeight: 22,
    color: Colors.light.text,
    fontWeight: '600',
  },
  actionButton: {
    marginTop: 2,
    width: 'auto',
    alignSelf: 'flex-start',
    minWidth: 136,
    minHeight: Layout.minTouchTarget,
    paddingVertical: 10,
    paddingHorizontal: Spacing.md,
  },
  list: {
    gap: Spacing.sm,
  },
  activityList: {
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
  },
  orderCard: {
    paddingVertical: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.light.border,
    gap: Spacing.sm,
  },
  orderCardHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  orderCardHeaderCopy: {
    flex: 1,
    gap: 2,
  },
  orderCardProduct: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  orderCardSummary: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  orderDetailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  orderDetailItem: {
    minWidth: 140,
    flexGrow: 1,
    gap: 2,
    paddingVertical: 4,
  },
  orderDetailLabel: {
    fontSize: 11,
    lineHeight: 14,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    color: Colors.light.textSecondary,
    fontWeight: '700',
  },
  orderDetailValue: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.text,
    fontWeight: '600',
  },
  activityRow: {
    paddingVertical: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.light.border,
  },
  activityRowMain: {
    gap: 4,
  },
  activityRowTop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  activityType: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
  activityAmount: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
  activitySubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  activityDetail: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  activityMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  activityDate: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
  },
  activityStatus: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.primary,
    fontWeight: '600',
    textTransform: 'capitalize',
  },
  statusChip: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusChipText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  noticeCard: {
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.surfaceMuted,
    borderWidth: 1,
    borderColor: Colors.light.border,
    gap: 4,
  },
  noticeTitle: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.text,
  },
  noticeBody: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  emptyState: {
    paddingVertical: Spacing.sm,
    gap: 6,
  },
  mockRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.surface,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  rowMain: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '600',
    color: Colors.light.text,
  },
  rowSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  recipientRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.light.surface,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  deleteButton: {
    minHeight: Layout.minTouchTarget,
    paddingHorizontal: Spacing.sm,
    justifyContent: 'center',
  },
  deleteButtonText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.danger,
    fontWeight: '600',
  },
  rowDetail: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
  },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: Colors.light.surfaceMuted,
    color: Colors.light.text,
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    overflow: 'hidden',
  },
  successBadge: {
    backgroundColor: Colors.light.surfaceMuted,
    color: Colors.light.success,
  },
  pendingBadge: {
    backgroundColor: Colors.light.surfaceMuted,
    color: Colors.light.textSecondary,
  },
  settingsCard: {
    gap: 6,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingVertical: 2,
  },
  supportCard: {
    gap: 4,
  },
  profileCancelButton: {
    alignSelf: 'flex-start',
    paddingVertical: 8,
    paddingHorizontal: 0,
  },
  profileCancelText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
});

const statusToneStyles = {
  neutral: {
    backgroundColor: Colors.light.surfaceMuted,
    borderColor: Colors.light.border,
  },
  success: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  warning: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FDE68A',
  },
  danger: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
} as const;

const statusToneTextStyles = {
  neutral: {
    color: Colors.light.textSecondary,
  },
  success: {
    color: '#15803D',
  },
  warning: {
    color: '#B45309',
  },
  danger: {
    color: '#B91C1C',
  },
} as const;
