import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { PrimaryButton } from '@/components/PrimaryButton';
import { SectionCard } from '@/components/SectionCard';
import { TransactionReceipt } from '@/components/TransactionReceipt';
import { Colors, Spacing } from '@/constants/theme';
import { getCurrentSession } from '@/lib/auth';
import { t, useLanguage } from '@/lib/i18n';
import { copyReceiptText, shareReceiptNative, shareReceiptViaWhatsApp } from '@/lib/shareReceipt';
import {
  buildTopUpTransactionReceipt,
  selectAuthenticatedOrderForReceipt,
} from '@/lib/transactionReceipt';
import { fetchMyTopUpOrders, type TopUpOrderRecord } from '@/lib/topupOrders';

type RouteParams = {
  orderId?: string | string[];
  order_id?: string | string[];
  target_id?: string | string[];
  session_id?: string | string[];
};

export default function CheckoutSuccessScreen() {
  const router = useRouter();
  const language = useLanguage();
  const params = useLocalSearchParams<RouteParams>();
  const preferredOrderId =
    firstParam(params.orderId) ?? firstParam(params.order_id) ?? firstParam(params.target_id);
  const [loading, setLoading] = useState(true);
  const [order, setOrder] = useState<TopUpOrderRecord | null>(null);
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);

  useEffect(() => {
    let active = true;

    void loadOrder(preferredOrderId)
      .then((nextOrder) => {
        if (active) {
          setOrder(nextOrder);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [preferredOrderId]);

  const receipt = useMemo(
    () => (order ? buildTopUpTransactionReceipt(order) : null),
    [order]
  );

  const handleWhatsApp = async () => {
    if (!receipt) {
      return;
    }
    setShareBusy(true);
    setShareMessage(null);
    try {
      await shareReceiptViaWhatsApp(receipt, language);
    } catch {
      setShareMessage(t('receiptShareFailed'));
    } finally {
      setShareBusy(false);
    }
  };

  const handleNativeShare = async () => {
    if (!receipt) {
      return;
    }
    setShareBusy(true);
    setShareMessage(null);
    try {
      await shareReceiptNative(receipt, language);
    } catch {
      setShareMessage(t('receiptShareFailed'));
    } finally {
      setShareBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!receipt) {
      return;
    }
    setShareBusy(true);
    try {
      await copyReceiptText(receipt, language);
      setShareMessage(t('receiptCopied'));
    } catch {
      setShareMessage(t('receiptShareFailed'));
    } finally {
      setShareBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
      {loading ? (
        <SectionCard title={t('receiptViewTitle')} subtitle={t('loadingYourTopUpOrders')}>
          <Text style={styles.body}>{t('loadingYourTopUpOrders')}</Text>
        </SectionCard>
      ) : receipt ? (
        <SectionCard title={t('receiptViewTitle')}>
          <TransactionReceipt
            receipt={receipt}
            language={language}
            shareMessage={shareMessage}
            shareBusy={shareBusy}
            onShareWhatsApp={() => void handleWhatsApp()}
            onShareNative={() => void handleNativeShare()}
            onCopy={() => void handleCopy()}
            onDone={() => router.replace('/')}
          />
        </SectionCard>
      ) : (
        <SectionCard title={t('receiptUnavailableTitle')} subtitle={t('receiptUnavailableDetail')}>
          <Text style={styles.body}>{t('receiptUnavailableBody')}</Text>
          <View style={styles.actions}>
            <PrimaryButton label={t('receiptDone')} onPress={() => router.replace('/')} />
            <PrimaryButton
              label={t('viewOrderStatus')}
              onPress={() => router.push('/account')}
              variant="secondary"
            />
          </View>
        </SectionCard>
      )}
    </ScrollView>
  );
}

async function loadOrder(preferredId: string | null): Promise<TopUpOrderRecord | null> {
  const session = await getCurrentSession();
  if (!session?.user?.id) {
    return null;
  }

  const orders = await fetchMyTopUpOrders().catch(() => []);
  if (orders.length === 0) {
    return null;
  }

  // An explicitly requested order ID must never fall back to another order.
  if (preferredId) {
    return selectAuthenticatedOrderForReceipt(orders, preferredId);
  }

  // Without a requested ID, only show a receipt for the newest server-confirmed paid/refunded order.
  const confirmed = orders.find((nextOrder) => buildTopUpTransactionReceipt(nextOrder));
  return confirmed ?? null;
}

function firstParam(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.xxl,
    gap: Spacing.md,
    backgroundColor: Colors.light.background,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    color: Colors.light.text,
  },
  actions: {
    gap: Spacing.sm,
    paddingTop: Spacing.md,
  },
});
