import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import Constants from 'expo-constants';

import { CompleteProfileForm, type ProfileFormValues } from '@/components/CompleteProfileForm';
import { PrimaryButton } from '@/components/PrimaryButton';
import { TransactionReceipt } from '@/components/TransactionReceipt';
import { Colors, Fonts, Layout, Radius, Spacing, Typography } from '@/constants/theme';
import { copyReceiptText, shareReceiptNative, shareReceiptViaWhatsApp } from '@/lib/shareReceipt';
import { buildTopUpTransactionReceipt } from '@/lib/transactionReceipt';
import { getCurrentSession, signOut, subscribeToSessionChanges } from '@/lib/auth';
import { fetchMyActivity } from '@/lib/activity';
import {
  calendarDate,
  designExampleTransactions,
  formatTransactionClock,
  formatUsd,
  groupTransactionsByDate,
  toCustomerTransactionFromOrder,
  toCustomerTransactionFromRequest,
  type CustomerService,
  type CustomerTransaction,
  type TransactionCardStatus,
  type TransactionFactStatus,
} from '@/lib/customerTransactionStatus';
import type { DataRequestRecord } from '@/lib/dataRequests';
import { setLanguage, supportedLanguages, t, translate, useLanguage, type LanguageCode } from '@/lib/i18n';
import { maskPhoneNumber } from '@/lib/maskPhoneNumber';
import { fetchMyProfile, isProfileRequiredError, upsertMyProfile, type ProfileRecord } from '@/lib/profile';
import { deleteSavedRecipient, fetchSavedRecipients, type SavedRecipientRecord } from '@/lib/savedRecipients';
import { getStoredUserMode, setStoredUserMode } from '@/lib/userMode';
import type { TopUpOrderRecord } from '@/lib/topupOrders';
import type { UserMode } from '@/lib/types';
import type { Session } from '@supabase/supabase-js';

type AccountView =
  | 'home'
  | 'transactions'
  | 'detail'
  | 'contacts'
  | 'settings'
  | 'support'
  | 'privacy'
  | 'information';

const SUPPORT_EMAIL = 'support@boulio.app';
const APP_VERSION = Constants.expoConfig?.version;

const cardIcons = {
  transactions: { ios: 'doc.text', android: 'receipt_long', web: 'receipt_long' },
  contacts: { ios: 'person.crop.circle', android: 'contacts', web: 'contacts' },
  language: { ios: 'globe', android: 'language', web: 'language' },
  support: { ios: 'headphones', android: 'headset_mic', web: 'headset_mic' },
  privacy: { ios: 'checkmark.shield', android: 'shield', web: 'shield' },
} as const;

const MONTHS: Record<LanguageCode, string[]> = {
  ht: ['janvye', 'fevriye', 'mas', 'avril', 'me', 'jen', 'jiyè', 'out', 'septanm', 'oktòb', 'novanm', 'desanm'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  pt: ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'],
};

const DESIGN_RECIPIENTS: SavedRecipientRecord[] = [
  {
    id: 'example-contact-1',
    userId: null,
    name: 'Egzanp 1',
    carrier: 'Digicel',
    phoneNumber: '+509 0000 0001',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: null,
  },
  {
    id: 'example-contact-2',
    userId: null,
    name: 'Egzanp 2',
    carrier: 'Natcom',
    phoneNumber: '+509 0000 0002',
    createdAt: '2026-01-02T00:00:00Z',
    updatedAt: null,
  },
];

export default function AccountScreen() {
  'use no memo';
  const router = useRouter();
  const params = useLocalSearchParams<{ section?: string | string[]; examples?: string | string[]; screen?: string | string[] }>();
  const requestedSection = firstParam(params.section);
  const requestedScreen = firstParam(params.screen);
  const exampleMode = __DEV__ && firstParam(params.examples) === 'design';
  useLanguage();

  const [view, setView] = useState<AccountView>(requestedSection === 'contacts' ? 'contacts' : 'home');
  const [session, setSession] = useState<Session | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [signOutLoading, setSignOutLoading] = useState(false);
  const [orders, setOrders] = useState<TopUpOrderRecord[]>([]);
  const [requests, setRequests] = useState<DataRequestRecord[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [savedRecipients, setSavedRecipients] = useState<SavedRecipientRecord[]>([]);
  const [exampleRecipients, setExampleRecipients] = useState(DESIGN_RECIPIENTS);
  const [savedRecipientsLoading, setSavedRecipientsLoading] = useState(false);
  const [savedRecipientsError, setSavedRecipientsError] = useState<string | null>(null);
  const [recipientActionError, setRecipientActionError] = useState<string | null>(null);
  const [deletingRecipientId, setDeletingRecipientId] = useState<string | null>(null);
  const [selectedTransaction, setSelectedTransaction] = useState<CustomerTransaction | null>(null);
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

  const registered = Boolean(session && !session.user.is_anonymous);
  const transactions = exampleMode
    ? designExampleTransactions()
    : [
        ...orders.map(toCustomerTransactionFromOrder),
        ...requests.map(toCustomerTransactionFromRequest),
      ];
  const visibleRecipients = exampleMode ? exampleRecipients : savedRecipients;

  useEffect(() => {
    if (requestedSection === 'contacts') {
      setView('contacts');
    }
  }, [requestedSection]);

  useEffect(() => {
    if (!exampleMode || !isAccountView(requestedScreen) || requestedScreen === 'information') {
      return;
    }
    setView(requestedScreen);
    if (requestedScreen === 'detail') {
      setSelectedTransaction(designExampleTransactions()[0] ?? null);
    }
  }, [exampleMode, requestedScreen]);

  const refreshActivity = useCallback(() => {
    if (exampleMode) {
      setActivityLoading(false);
      setActivityError(null);
      return undefined;
    }

    if (!session) {
      setOrders([]);
      setRequests([]);
      setActivityError(null);
      setActivityLoading(false);
      return undefined;
    }

    let active = true;
    setActivityLoading(true);
    setActivityError(null);

    void fetchMyActivity()
      .then((nextActivity) => {
        if (!active) return;
        setOrders(nextActivity.topUpOrders);
        setRequests(nextActivity.dataRequests);
        setActivityError(null);
      })
      .catch(() => {
        if (!active) return;
        setOrders([]);
        setRequests([]);
        setActivityError(t('activityLoadFailed'));
      })
      .finally(() => {
        if (active) setActivityLoading(false);
      });

    return () => {
      active = false;
    };
  }, [exampleMode, session]);

  useEffect(() => {
    let active = true;
    void getCurrentSession()
      .then((nextSession) => {
        if (active) setSession(nextSession);
      })
      .catch(() => {
        if (active) setSession(null);
      })
      .finally(() => {
        if (active) setLoadingSession(false);
      });

    const unsubscribe = subscribeToSessionChanges(setSession);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useFocusEffect(useCallback(() => refreshActivity(), [refreshActivity]));

  useEffect(() => {
    let active = true;
    if (exampleMode || !session) {
      void Promise.resolve().then(() => {
        if (!active) return;
        if (!exampleMode) setSavedRecipients([]);
        setSavedRecipientsError(null);
        setRecipientActionError(null);
        setSavedRecipientsLoading(false);
      });
      return () => {
        active = false;
      };
    }

    void Promise.resolve()
      .then(() => {
        if (active) setSavedRecipientsLoading(true);
        return fetchSavedRecipients();
      })
      .then((nextRecipients) => {
        if (!active) return;
        setSavedRecipients(nextRecipients);
        setSavedRecipientsError(null);
      })
      .catch(() => {
        if (!active) return;
        setSavedRecipients([]);
        setSavedRecipientsError(t('savedRecipientsLoadFailed'));
      })
      .finally(() => {
        if (active) setSavedRecipientsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [exampleMode, session]);

  useEffect(() => {
    let active = true;
    if (!registered) {
      void Promise.resolve().then(() => {
        if (!active) return;
        setProfile(null);
        setProfileLoading(false);
        setProfileEditing(false);
      });
      return () => {
        active = false;
      };
    }

    void Promise.resolve()
      .then(() => {
        if (active) setProfileLoading(true);
        return fetchMyProfile();
      })
      .then((nextProfile) => {
        if (!active) return;
        setProfile(nextProfile);
        setProfileForm(profileToFormValues(nextProfile));
        setStoredUserMode(nextProfile?.userMode ?? getStoredUserMode());
        setProfileEditing(!nextProfile || !isProfileCompleteRecord(nextProfile));
      })
      .catch(() => {
        if (!active) return;
        setProfile(null);
        setProfileEditing(true);
      })
      .finally(() => {
        if (active) setProfileLoading(false);
      });

    return () => {
      active = false;
    };
  }, [registered]);

  const openTransaction = (transaction: CustomerTransaction) => {
    setSelectedTransaction(transaction);
    setView('detail');
  };

  const handleDeleteRecipient = async (recipientId: string) => {
    setRecipientActionError(null);
    if (exampleMode) {
      setExampleRecipients((current) => current.filter((recipient) => recipient.id !== recipientId));
      return;
    }

    setDeletingRecipientId(recipientId);
    try {
      await deleteSavedRecipient(recipientId);
      setSavedRecipients((current) => current.filter((recipient) => recipient.id !== recipientId));
    } catch {
      setRecipientActionError(t('recipientDeleteFailed'));
    } finally {
      setDeletingRecipientId(null);
    }
  };

  const handleSignOut = async () => {
    setSignOutLoading(true);
    try {
      await signOut();
      setSession(null);
      setProfile(null);
      setOrders([]);
      setRequests([]);
      setSavedRecipients([]);
      setView('home');
    } catch {
      // Keep the registered tools available if sign-out fails.
    } finally {
      setSignOutLoading(false);
    }
  };

  const handleProfileSave = async () => {
    if (!registered) return;
    if (!profileForm.fullName.trim() || !profileForm.phoneNumber.trim() || !profileForm.country.trim()) {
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
      setProfileError(
        isProfileRequiredError(error) || !(error instanceof Error)
          ? t('profileRequiredForService')
          : error.message
      );
    } finally {
      setProfileSaving(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
      <View style={styles.content}>
        {exampleMode ? <Text style={styles.exampleBanner}>{t('accountExampleBanner')}</Text> : null}
        {view === 'home' ? (
          <AccountHome
            registered={registered}
            onTransactions={() => setView('transactions')}
            onContacts={() => setView('contacts')}
            onSettings={() => setView('settings')}
            onSupport={() => setView('support')}
            onPrivacy={() => setView('privacy')}
            onInformation={() => setView('information')}
          />
        ) : null}
        {view === 'transactions' ? (
          <TransactionHistory
            loading={!exampleMode && (loadingSession || activityLoading)}
            error={exampleMode ? null : activityError}
            transactions={transactions}
            onBack={() => setView('home')}
            onOpen={openTransaction}
          />
        ) : null}
        {view === 'detail' && selectedTransaction ? (
          <TransactionDetail
            transaction={selectedTransaction}
            order={
              selectedTransaction.source === 'topup_order'
                ? orders.find((item) => `topup-${item.id}` === selectedTransaction.id) ?? null
                : null
            }
            onBack={() => setView('transactions')}
          />
        ) : null}
        {view === 'contacts' ? (
          <ContactsView
            loading={!exampleMode && (loadingSession || savedRecipientsLoading)}
            error={exampleMode ? null : savedRecipientsError}
            actionError={recipientActionError}
            recipients={visibleRecipients}
            deletingRecipientId={deletingRecipientId}
            onBack={() => setView('home')}
            onAdd={() => router.push({ pathname: '/topup', params: { mode: 'airtime' } })}
            onResend={(recipientId) => router.push({ pathname: '/topup', params: { mode: 'airtime', recipient: recipientId } })}
            onDelete={handleDeleteRecipient}
          />
        ) : null}
        {view === 'settings' ? <SettingsView onBack={() => setView('home')} /> : null}
        {view === 'support' ? <SupportView onBack={() => setView('home')} /> : null}
        {view === 'privacy' ? <PrivacyView onBack={() => setView('home')} /> : null}
        {view === 'information' && registered ? (
          <InformationView
            email={session?.user.email ?? null}
            loading={profileLoading}
            editing={profileEditing || !isProfileCompleteRecord(profile)}
            form={profileForm}
            message={profileMessage}
            error={profileError}
            profile={profile}
            saving={profileSaving}
            signOutLoading={signOutLoading}
            onBack={() => setView('home')}
            onChange={(patch) => setProfileForm((current) => ({ ...current, ...patch }))}
            onEdit={() => {
              setProfileForm(profileToFormValues(profile));
              setProfileEditing(true);
            }}
            onSave={handleProfileSave}
            onSignOut={handleSignOut}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

function AccountHome({
  registered,
  onTransactions,
  onContacts,
  onSettings,
  onSupport,
  onPrivacy,
  onInformation,
}: {
  registered: boolean;
  onTransactions: () => void;
  onContacts: () => void;
  onSettings: () => void;
  onSupport: () => void;
  onPrivacy: () => void;
  onInformation: () => void;
}) {
  'use no memo';
  return (
    <>
      <View style={styles.hero}>
        <View style={styles.heroCopy}>
          <Text accessibilityRole="header" style={styles.title}>{t('account')}</Text>
          <Text style={styles.subtitle}>{t('accountServiceSubtitle')}</Text>
        </View>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.art}>
          <View style={styles.artWash} />
          <View style={styles.personBadge}>
            <SymbolView
              name={{ ios: 'person.fill', android: 'person', web: 'person' }}
              size={28}
              tintColor={Colors.light.primary}
              style={styles.personIcon}
            />
          </View>
          <View style={styles.accentDot} />
        </View>
      </View>
      <View style={styles.cardList}>
        <NavigationCard description={t('accountTransactionsDetail')} icon={cardIcons.transactions} title={t('accountTransactionsTitle')} onPress={onTransactions} />
        <NavigationCard description={t('accountContactsDetail')} icon={cardIcons.contacts} title={t('accountContactsTitle')} onPress={onContacts} />
        <NavigationCard description={t('accountLanguageCardDetail')} icon={cardIcons.language} title={t('language')} onPress={onSettings} />
        <NavigationCard description={t('accountSupportDetail')} icon={cardIcons.support} title={t('accountSupportTitle')} onPress={onSupport} />
        <NavigationCard description={t('accountPrivacyDetail')} icon={cardIcons.privacy} title={t('accountPrivacyTitle')} onPress={onPrivacy} />
        {registered ? (
          <NavigationCard
            description={t('accountOverviewDetail')}
            icon={cardIcons.contacts}
            title={t('accountRegisteredTools')}
            onPress={onInformation}
          />
        ) : null}
      </View>
    </>
  );
}

function TransactionHistory({
  loading,
  error,
  transactions,
  onBack,
  onOpen,
}: {
  loading: boolean;
  error: string | null;
  transactions: CustomerTransaction[];
  onBack: () => void;
  onOpen: (transaction: CustomerTransaction) => void;
}) {
  'use no memo';
  const language = useLanguage();
  const groups = groupTransactionsByDate(transactions);
  const locale = language === 'ht' ? 'ht-HT' : language;

  return (
    <>
      <ScreenHeader title={t('accountTransactionsTitle')} onBack={onBack} />
      <Text style={styles.subtitle}>{t('accountTransactionsSubtitle')}</Text>
      {loading ? <LoadingState label={t('loadingActivity')} /> : null}
      {!loading && error ? <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text> : null}
      {!loading && !error && transactions.length === 0 ? (
        <Text style={styles.emptyText}>{t('accountNoTransactions')}</Text>
      ) : null}
      {!loading && !error ? groups.map((group) => (
        <View key={group.key} style={styles.group}>
          <Text style={styles.groupLabel}>
            {group.kind === 'today'
              ? t('lotteryToday')
              : group.kind === 'yesterday'
                ? t('lotteryYesterday')
                : formatHistoricalDate(group.key, language)}
          </Text>
          {group.items.map((transaction) => (
            <Pressable
              accessibilityRole="button"
              key={transaction.id}
              onPress={() => onOpen(transaction)}
              style={styles.transactionCard}>
              <View style={styles.transactionTop}>
                <Text style={styles.transactionTitle}>{serviceLabel(transaction.service)}</Text>
                <Text style={styles.transactionAmount}>{formatUsd(transaction.totalUsd)}</Text>
              </View>
              <Text style={styles.transactionMeta}>{transaction.carrier} · {maskPhoneNumber(transaction.recipientPhone)}</Text>
              <View style={styles.transactionBottom}>
                <Text style={[styles.transactionStatus, statusTone(transaction.status.card)]}>{cardStatusLabel(transaction.status.card)}</Text>
                <Text style={styles.transactionTime}>{formatTransactionClock(transaction.createdAt, locale)}</Text>
              </View>
            </Pressable>
          ))}
        </View>
      )) : null}
    </>
  );
}

function TransactionDetail({
  transaction,
  order,
  onBack,
}: {
  transaction: CustomerTransaction;
  order: TopUpOrderRecord | null;
  onBack: () => void;
}) {
  'use no memo';
  const language = useLanguage();
  const locale = language === 'ht' ? 'ht-HT' : language;
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const receipt = order
    ? buildTopUpTransactionReceipt(order, { airtimeLabel: transaction.benefit })
    : transaction.source === 'topup_order'
      ? buildTopUpTransactionReceipt({
          id: transaction.reference,
          carrier: transaction.carrier as TopUpOrderRecord['carrier'],
          productName: transaction.benefit,
          recipientPhone: transaction.recipientPhone,
          amountUsd: transaction.amountUsd,
          serviceFeeUsd: transaction.serviceFeeUsd,
          totalUsd: transaction.totalUsd,
          status:
            transaction.status.card === 'refunded'
              ? 'refunded'
              : transaction.status.delivery === 'successful'
                ? 'completed'
                : transaction.status.delivery === 'failed'
                  ? 'failed'
                  : transaction.status.payment === 'received'
                    ? 'paid'
                    : 'pending_payment',
          paymentStatus:
            transaction.status.payment === 'refunded'
              ? 'refunded'
              : transaction.status.payment === 'received'
                ? 'paid'
                : transaction.status.payment === 'failed'
                  ? 'failed'
                  : 'pending',
          supplierStatus:
            transaction.status.delivery === 'successful'
              ? 'successful'
              : transaction.status.delivery === 'failed'
                ? 'failed'
                : transaction.status.delivery === 'processing'
                  ? 'processing'
                  : 'not_sent',
          createdAt: transaction.createdAt,
        })
      : null;

  if (receipt) {
    return (
      <>
        <ScreenHeader title={t('receiptViewTitle')} onBack={onBack} />
        <TransactionReceipt
          receipt={receipt}
          language={language}
          shareMessage={shareMessage}
          shareBusy={shareBusy}
          onShareWhatsApp={() => {
            void (async () => {
              setShareBusy(true);
              setShareMessage(null);
              try {
                await shareReceiptViaWhatsApp(receipt, language);
              } catch {
                setShareMessage(t('receiptShareFailed'));
              } finally {
                setShareBusy(false);
              }
            })();
          }}
          onShareNative={() => {
            void (async () => {
              setShareBusy(true);
              setShareMessage(null);
              try {
                await shareReceiptNative(receipt, language);
              } catch {
                setShareMessage(t('receiptShareFailed'));
              } finally {
                setShareBusy(false);
              }
            })();
          }}
          onCopy={() => {
            void (async () => {
              setShareBusy(true);
              try {
                await copyReceiptText(receipt, language);
                setShareMessage(t('receiptCopied'));
              } catch {
                setShareMessage(t('receiptShareFailed'));
              } finally {
                setShareBusy(false);
              }
            })();
          }}
          onDone={onBack}
        />
      </>
    );
  }

  const rows = [
    { label: t('accountTransactionReference'), value: transaction.reference },
    { label: t('accountPaymentAmount'), value: formatUsd(transaction.totalUsd) },
    transaction.serviceFeeUsd > 0 ? { label: t('amount'), value: formatUsd(transaction.amountUsd) } : null,
    transaction.serviceFeeUsd > 0 ? { label: t('serviceFee'), value: formatUsd(transaction.serviceFeeUsd) } : null,
    { label: t('carrier'), value: transaction.carrier },
    { label: t('accountRecipientNumber'), value: maskPhoneNumber(transaction.recipientPhone) },
    { label: t('accountRecipientBenefit'), value: transaction.benefit },
    { label: t('accountPaymentStatus'), value: paymentStatusLabel(transaction.status.payment) },
    { label: t('accountDeliveryStatus'), value: deliveryStatusLabel(transaction.status.delivery) },
    {
      label: t('accountTransactionWhen'),
      value: `${formatHistoricalDate(calendarDate(transaction.createdAt), language)} · ${formatTransactionClock(transaction.createdAt, locale)}`,
    },
  ].filter((row): row is { label: string; value: string } => Boolean(row?.value));

  return (
    <>
      <ScreenHeader title={serviceLabel(transaction.service)} onBack={onBack} />
      <View style={styles.detailCard}>
        {rows.map((row) => (
          <View key={row.label} style={styles.detailRow}>
            <Text style={styles.detailLabel}>{row.label}</Text>
            <Text selectable style={styles.detailValue}>{row.value}</Text>
          </View>
        ))}
      </View>
    </>
  );
}

function ContactsView({
  loading,
  error,
  actionError,
  recipients,
  deletingRecipientId,
  onBack,
  onAdd,
  onResend,
  onDelete,
}: {
  loading: boolean;
  error: string | null;
  actionError: string | null;
  recipients: SavedRecipientRecord[];
  deletingRecipientId: string | null;
  onBack: () => void;
  onAdd: () => void;
  onResend: (recipientId: string) => void;
  onDelete: (recipientId: string) => void;
}) {
  'use no memo';
  return (
    <>
      <ScreenHeader title={t('accountContactsTitle')} onBack={onBack} />
      <Text style={styles.subtitle}>{t('accountContactsSubtitle')}</Text>
      {loading ? <LoadingState label={t('loadingSavedRecipients')} /> : null}
      {!loading && error ? <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text> : null}
      {actionError ? <Text accessibilityRole="alert" style={styles.errorText}>{actionError}</Text> : null}
      {!loading && !error && recipients.length === 0 ? (
        <Text style={styles.emptyText}>{t('accountNoContacts')}</Text>
      ) : null}
      {!loading && !error ? (
        <View style={styles.cardList}>
          {recipients.map((recipient) => {
            const maskedPhone = maskPhoneNumber(recipient.phoneNumber);
            return (
              <View key={recipient.id} style={styles.recipientCard}>
                <View style={styles.recipientMain}>
                  <View style={styles.iconTile}>
                    <SymbolView
                      name={{ ios: 'person', android: 'person', web: 'person' }}
                      size={22}
                      tintColor={Colors.light.primary}
                      style={styles.icon}
                    />
                  </View>
                  <View style={styles.navCopy}>
                    <Text style={styles.navTitle}>{recipient.name}</Text>
                    <Text style={styles.navDetail}>{maskedPhone}</Text>
                    <Text style={styles.navDetail}>{recipient.carrier}</Text>
                  </View>
                </View>
                <View style={styles.recipientActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${t('accountSendAgain')}. ${recipient.name}. ${recipient.carrier}. ${maskedPhone}`}
                    onPress={() => onResend(recipient.id)}
                    style={styles.actionButton}>
                    <Text style={styles.actionButtonText}>{t('accountSendAgain')}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={deletingRecipientId === recipient.id}
                    onPress={() => onDelete(recipient.id)}
                    style={styles.actionButton}>
                    <Text style={styles.deleteText}>
                      {deletingRecipientId === recipient.id ? t('loadingSavedRecipients') : t('deleteRecipient')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
          <PrimaryButton label={t('accountAddContact')} onPress={onAdd} />
        </View>
      ) : null}
    </>
  );
}

function SettingsView({ onBack }: { onBack: () => void }) {
  'use no memo';
  const language = useLanguage();
  const title = translate(language, 'accountSettingsTitle');
  const subtitle = translate(language, 'accountSettingsSubtitle');
  const about = translate(language, 'accountAbout');
  const versionLabel = translate(language, 'accountVersion');

  return (
    <>
      <ScreenHeader title={title} onBack={onBack} />
      <Text style={styles.subtitle}>{subtitle}</Text>
      <View style={styles.cardList}>
        {supportedLanguages.map((option) => {
          const selected = option.code === language;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              key={option.code}
              onPress={() => setLanguage(option.code)}
              style={[styles.languageRow, selected && styles.languageRowSelected]}>
              <Text style={[styles.navTitle, selected && styles.languageLabelSelected]}>{option.label}</Text>
              {selected ? (
                <SymbolView
                  name={{ ios: 'checkmark', android: 'check', web: 'check' }}
                  size={20}
                  tintColor={Colors.light.primary}
                  style={styles.icon}
                />
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <View style={styles.aboutCard}>
        <Text style={styles.navTitle}>{about}</Text>
        {APP_VERSION ? <Text style={styles.navDetail}>{versionLabel} {APP_VERSION}</Text> : null}
      </View>
    </>
  );
}

function SupportView({ onBack }: { onBack: () => void }) {
  'use no memo';
  return (
    <>
      <ScreenHeader title={t('accountSupportTitle')} onBack={onBack} />
      <Text style={styles.subtitle}>{t('accountSupportDetail')}</Text>
      <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)} style={styles.aboutCard}>
        <Text style={styles.detailLabel}>{t('accountSupportEmail')}</Text>
        <Text selectable style={styles.navTitle}>{SUPPORT_EMAIL}</Text>
      </Pressable>
    </>
  );
}

function PrivacyView({ onBack }: { onBack: () => void }) {
  'use no memo';
  return (
    <>
      <ScreenHeader title={t('accountPrivacyTitle')} onBack={onBack} />
      <Text style={styles.subtitle}>{t('accountPrivacyDetail')}</Text>
      <View style={styles.aboutCard}>
        <Text style={styles.navDetail}>{t('accountPrivacyUnavailable')}</Text>
      </View>
      <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)} style={styles.aboutCard}>
        <Text style={styles.detailLabel}>{t('accountSupportEmail')}</Text>
        <Text selectable style={styles.navTitle}>{SUPPORT_EMAIL}</Text>
      </Pressable>
    </>
  );
}

function InformationView({
  email,
  loading,
  editing,
  form,
  message,
  error,
  profile,
  saving,
  signOutLoading,
  onBack,
  onChange,
  onEdit,
  onSave,
  onSignOut,
}: {
  email: string | null;
  loading: boolean;
  editing: boolean;
  form: ProfileFormValues;
  message: string | null;
  error: string | null;
  profile: ProfileRecord | null;
  saving: boolean;
  signOutLoading: boolean;
  onBack: () => void;
  onChange: (patch: Partial<ProfileFormValues>) => void;
  onEdit: () => void;
  onSave: () => void;
  onSignOut: () => void;
}) {
  'use no memo';
  return (
    <>
      <ScreenHeader title={t('myInformation')} onBack={onBack} />
      {loading ? <LoadingState label={t('loadingProfile')} /> : null}
      {!loading && editing ? (
        <View style={styles.cardList}>
          {message ? <Text style={styles.successText}>{message}</Text> : null}
          {error ? <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text> : null}
          <CompleteProfileForm
            helper={t('profileRequiredForService')}
            saving={saving}
            submitLabel={t('saveProfile')}
            values={form}
            onChange={onChange}
            onSave={onSave}
          />
        </View>
      ) : null}
      {!loading && !editing ? (
        <View style={styles.detailCard}>
          {message ? <Text style={styles.successText}>{message}</Text> : null}
          {email ? <DetailLine label={t('email')} value={email} /> : null}
          <DetailLine label={t('fullName')} value={profile?.fullName || '—'} />
          <DetailLine label={t('phoneNumber')} value={profile?.phoneNumber || '—'} />
          <DetailLine label={t('country')} value={profile?.country || '—'} />
          <PrimaryButton label={t('editProfile')} onPress={onEdit} />
        </View>
      ) : null}
      <Pressable accessibilityRole="button" disabled={signOutLoading} onPress={onSignOut} style={styles.actionButton}>
        <Text style={styles.deleteText}>{t('signOut')}</Text>
      </Pressable>
    </>
  );
}

function DetailLine({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

function NavigationCard({
  title,
  description,
  icon,
  onPress,
}: {
  title: string;
  description: string;
  icon: (typeof cardIcons)[keyof typeof cardIcons];
  onPress: () => void;
}) {
  'use no memo';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}. ${description}`} onPress={onPress} style={styles.navCard}>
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
  'use no memo';
  return (
    <View style={styles.headerRow}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('back')} onPress={onBack} style={styles.iconButton}>
        <SymbolView
          name={{ ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }}
          size={24}
          tintColor={Colors.light.text}
          style={styles.icon}
        />
      </Pressable>
      <Text accessibilityRole="header" style={styles.headerTitle}>{title}</Text>
    </View>
  );
}

function LoadingState({ label }: { label: string }) {
  return (
    <View accessibilityLiveRegion="polite" style={styles.loadingRow}>
      <ActivityIndicator color={Colors.light.primary} />
      <Text style={styles.subtitle}>{label}</Text>
    </View>
  );
}

function serviceLabel(service: CustomerService) {

  'use no memo';
  if (service === 'airtime') return t('accountServiceAirtime');
  if (service === 'data') return t('accountServiceData');
  return t('dataRequest');
}

function cardStatusLabel(status: TransactionCardStatus) {

  'use no memo';
  switch (status) {
    case 'payment_pending':
      return t('accountPaymentPending');
    case 'payment_received':
      return t('accountPaymentReceived');
    case 'payment_failed':
      return t('accountPaymentFailed');
    case 'delivery_processing':
      return t('accountDeliveryProcessing');
    case 'delivery_successful':
      return t('accountDeliverySuccessful');
    case 'delivery_failed':
      return t('accountDeliveryFailed');
    case 'refunded':
      return t('accountRefunded');
    case 'cancelled':
      return t('accountCancelled');
    case 'expired':
      return t('accountExpired');
  }
}

function paymentStatusLabel(status: TransactionFactStatus) {

  'use no memo';
  switch (status) {
    case 'received':
      return t('accountPaymentReceived');
    case 'failed':
      return t('accountPaymentFailed');
    case 'refunded':
      return t('accountRefunded');
    default:
      return t('accountPaymentPending');
  }
}

function deliveryStatusLabel(status: TransactionFactStatus) {

  'use no memo';
  switch (status) {
    case 'processing':
      return t('accountDeliveryProcessing');
    case 'successful':
      return t('accountDeliverySuccessful');
    case 'failed':
      return t('accountDeliveryFailed');
    case 'refunded':
      return t('accountRefunded');
    case 'cancelled':
      return t('accountCancelled');
    case 'expired':
      return t('accountExpired');
    default:
      return t('accountDeliveryNotStarted');
  }
}

function statusTone(status: TransactionCardStatus) {

  'use no memo';
  if (status === 'delivery_successful') return styles.statusSuccess;
  if (status === 'delivery_failed' || status === 'payment_failed') return styles.statusDanger;
  if (status === 'refunded' || status === 'cancelled' || status === 'expired') return styles.statusNeutral;
  return styles.statusPending;
}

function formatHistoricalDate(isoDate: string, language: LanguageCode) {

  'use no memo';
  const [year, month, day] = isoDate.split('-').map(Number);
  const monthName = MONTHS[language][month - 1] ?? '';
  if (language === 'en') return `${monthName} ${day}, ${year}`;
  return `${day} ${monthName} ${year}`;
}

function firstParam(value: string | string[] | undefined) {

  'use no memo';
  return Array.isArray(value) ? value[0] : value;
}

function isAccountView(value: string | undefined): value is AccountView {
  return value === 'home'
    || value === 'transactions'
    || value === 'detail'
    || value === 'contacts'
    || value === 'settings'
    || value === 'support'
    || value === 'privacy'
    || value === 'information';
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

  'use no memo';
  return Boolean(profile?.fullName.trim() && profile.phoneNumber.trim() && profile.country.trim() && profile.userMode);
}

const styles = StyleSheet.create({
  page: {
    flexGrow: 1,
    width: '100%',
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: 96,
    backgroundColor: Colors.light.background,
  },
  content: {
    width: '100%',
    maxWidth: Layout.contentMaxWidth,
    alignSelf: 'center',
    gap: Spacing.md,
  },
  exampleBanner: {
    fontFamily: Fonts.medium,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.light.text,
    backgroundColor: '#FBF6E4',
    borderColor: '#F0E4B8',
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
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
    width: 92,
    height: 92,
    flexShrink: 0,
  },
  artWash: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: Colors.light.primarySoft,
  },
  personBadge: {
    position: 'absolute',
    top: 22,
    left: 22,
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.background,
  },
  personIcon: {
    width: 28,
    height: 28,
  },
  accentDot: {
    position: 'absolute',
    right: 8,
    bottom: 10,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: Colors.light.brandYellow,
    borderWidth: 2,
    borderColor: Colors.light.background,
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
  loadingRow: {
    minHeight: 96,
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: Spacing.sm,
  },
  emptyText: {
    fontFamily: Fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: Colors.light.textSecondary,
  },
  errorText: {
    fontFamily: Fonts.medium,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.danger,
  },
  successText: {
    fontFamily: Fonts.medium,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.success,
  },
  group: {
    gap: Spacing.sm,
  },
  groupLabel: {
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  transactionCard: {
    minHeight: Layout.minTouchTarget,
    gap: 4,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  transactionTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  transactionTitle: {
    flex: 1,
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    color: Colors.light.text,
  },
  transactionAmount: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    color: Colors.light.text,
  },
  transactionMeta: {
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  transactionBottom: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  transactionStatus: {
    flex: 1,
    fontFamily: Fonts.medium,
    fontSize: 14,
    lineHeight: 20,
  },
  transactionTime: {
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: Colors.light.textSecondary,
  },
  statusSuccess: {
    color: Colors.light.primary,
  },
  statusDanger: {
    color: Colors.light.danger,
  },
  statusPending: {
    color: '#8A6A12',
  },
  statusNeutral: {
    color: Colors.light.textSecondary,
  },
  detailCard: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  detailRow: {
    gap: 2,
    minWidth: 0,
  },
  detailLabel: {
    fontFamily: Fonts.medium,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.light.textSecondary,
  },
  detailValue: {
    fontFamily: Fonts.medium,
    fontSize: 16,
    lineHeight: 22,
    color: Colors.light.text,
  },
  recipientCard: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  recipientMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minWidth: 0,
  },
  recipientActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  actionButton: {
    minHeight: Layout.minTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
  },
  actionButtonText: {
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.primary,
  },
  deleteText: {
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.light.danger,
  },
  languageRow: {
    minHeight: Layout.minTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
  languageRowSelected: {
    backgroundColor: Colors.light.primarySoft,
    borderColor: '#D5E6E0',
  },
  languageLabelSelected: {
    color: Colors.light.primary,
  },
  aboutCard: {
    gap: 4,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.surface,
  },
});
