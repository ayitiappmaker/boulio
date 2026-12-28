import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  useWindowDimensions,
  Platform,
} from 'react-native';

import { useEffect, useRef, useState } from 'react';
import { getCurrentSession } from '@/lib/auth';
import { useLanguage } from '@/lib/i18n';
import { getCommercialReceipt, type CommercialReceipt } from '@/lib/commercialReceipt';
import { printCommercialReceipt, type ReceiptPaperWidth } from '@/lib/commercialReceiptPrint';
import {
  createSaleRequestId,
  executeCommercialSale,
  loadPendingSale,
  restoreCommercialSale,
  acknowledgeRecoveredSale,
  deferUnconfirmedSale,
  type CommercialRecoveredSale,
  usdToCents,
  type CommercialSaleRequest,
  type CommercialSaleResult,
} from '@/lib/commercialSale';
import { useCommercialSellCopy } from '@/lib/commercialSellI18n';

import {
  BusinessColors as C,
  BusinessFonts as F,
  BusinessStyles as B,
} from './businessTheme';

import {
  getCommercialCatalog,
  type CommercialAccount,
  type CommercialCatalogProduct,
} from '@/lib/commercial';

import {
  matchCommercialProducts,
  type CommercialCarrier,
} from '@/lib/commercialProductMatching';

import {
  detectHaitiCarrierFromPhone,
  normalizeHaitiPhoneForDisplay,
  isValidHaitiMobilePhone,
  carrierConfirmationBinding,
  hasUnresolvedCarrierMismatch,
  type CarrierConfirmation,
} from '@/lib/carrierDetection';

import {
  formatCommercialCredit,
  type CommercialWalletBalance,
} from '@/lib/commercialFunding';

const salePrintCopy = {
  en: { print: 'Print receipt', title: 'Receipt', reference: 'Reference', date: 'Date and time', operator: 'Operator', product: 'Product', recipient: 'Recipient', status: 'Status', completed: 'Completed', total: 'Total', error: 'Receipt unavailable.', retry: 'Retry' },
  ht: { print: 'Enprime resi', title: 'Resi', reference: 'Referans', date: 'Dat ak lè', operator: 'Operatè', product: 'Pwodwi', recipient: 'Moun k ap resevwa', status: 'Estati', completed: 'Fini', total: 'Total', error: 'Resi a pa disponib.', retry: 'Eseye ankò' },
  fr: { print: 'Imprimer le reçu', title: 'Reçu', reference: 'Référence', date: 'Date et heure', operator: 'Opérateur', product: 'Produit', recipient: 'Destinataire', status: 'Statut', completed: 'Terminée', total: 'Total', error: 'Reçu indisponible.', retry: 'Réessayer' },
  es: { print: 'Imprimir recibo', title: 'Recibo', reference: 'Referencia', date: 'Fecha y hora', operator: 'Operador', product: 'Producto', recipient: 'Destinatario', status: 'Estado', completed: 'Completada', total: 'Total', error: 'Recibo no disponible.', retry: 'Reintentar' },
  pt: { print: 'Imprimir recibo', title: 'Recibo', reference: 'Referência', date: 'Data e hora', operator: 'Operadora', product: 'Produto', recipient: 'Destinatário', status: 'Status', completed: 'Concluída', total: 'Total', error: 'Recibo indisponível.', retry: 'Tentar novamente' },
};

type Props = {
  account: CommercialAccount;
  wallet: CommercialWalletBalance | null;
  onRefreshWallet: () => Promise<void>;
};

const money = (value: number) =>
  `$${value.toFixed(2)}`;

function benefitLabel(
  product: CommercialCatalogProduct,
  t: ReturnType<typeof useCommercialSellCopy>
) {
  return product.recipient_benefits.map(benefit => {
    const value = benefit.amount.total_including_tax;
    const unit = benefit.unit === 'MINUTES'
      ? t.minutes
      : benefit.unit;

    if (value === -1) {
      return `${t.unlimited} ${unit}`;
    }

    return `${value.toLocaleString()} ${unit}`;
  }).join(' · ');
}

export function CommercialSell({
  account, wallet, onRefreshWallet,
}: Props) {
  return (
    <SellWorkspace
      key={`${account.id}:${account.membership_role}`}
      account={account}
      wallet={wallet}
      onRefreshWallet={onRefreshWallet}
    />
  );
}

function SellWorkspace({
  account, wallet, onRefreshWallet,
}: Props) {
  const t = useCommercialSellCopy();

  const [focusedField, setFocusedField] =
    useState<'phone' | 'amount' | null>(null);
  const { width } = useWindowDimensions();
  const wide = width >= 1100;

  const [showAll, setShowAll] = useState(false);
  const [highlightedIndex, setHighlightedIndex] =
    useState(-1);
  const [suggestionsDismissed, setSuggestionsDismissed] =
    useState(false);
  const [products, setProducts] =
    useState<CommercialCatalogProduct[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);

  const [phone, setPhone] = useState('');
  const [carrierConfirmation, setCarrierConfirmation] =
    useState<CarrierConfirmation | null>(null);

  const fullPhone = `+509${phone}`;
  const validPhone = isValidHaitiMobilePhone(fullPhone);
  const detectedCarrier =
    detectHaitiCarrierFromPhone(fullPhone);
  const [carrier, setCarrier] =
    useState<CommercialCarrier | null>(null);

  const [productType, setProductType] =
    useState<'airtime' | 'data'>('airtime');

  const [amount, setAmount] = useState('');

  const [selectedId, setSelectedId] =
    useState<string | null>(null);

  const [confirmed, setConfirmed] = useState(false);

  const [saleUserId, setSaleUserId] =
    useState<string | null>(null);

  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [pendingSale, setPendingSale] =
    useState<CommercialSaleRequest | null>(null);

  const [saleResult, setSaleResult] =
    useState<CommercialSaleResult | null>(null);

  const printLanguage = useLanguage();
  const printLocale = printLanguage in salePrintCopy
    ? printLanguage as keyof typeof salePrintCopy
    : 'ht';
  const printLabels = salePrintCopy[printLocale];

  const [paperWidth, setPaperWidth] =
    useState<ReceiptPaperWidth>(58);
  const [printableReceipt, setPrintableReceipt] =
    useState<CommercialReceipt | null>(null);
  const [receiptError, setReceiptError] = useState(false);
  const [receiptRetry, setReceiptRetry] = useState(0);

  const completedTransactionId =
    saleResult?.status === 'completed'
      ? saleResult.transaction_id
      : null;

  useEffect(() => {
    let active = true;
    setPrintableReceipt(null);
    setReceiptError(false);

    if (completedTransactionId) {
      getCommercialReceipt(account.id, completedTransactionId)
        .then(receipt => {
          if (active) setPrintableReceipt(receipt);
        })
        .catch(() => {
          if (active) setReceiptError(true);
        });
    }

    return () => { active = false; };
  }, [account.id, completedTransactionId, receiptRetry]);

  const readyReceipt =
    printableReceipt?.transaction_id === completedTransactionId
      ? printableReceipt
      : null;

  const printSuccessfulSale = () => {
    if (!readyReceipt) return;
    setReceiptError(false);

    try {
      printCommercialReceipt(
        readyReceipt,
        paperWidth,
        printLabels,
        printLocale,
      );
    } catch {
      setReceiptError(true);
    }
  };

  const [saleError, setSaleError] =
    useState<'disabled' | 'duplicate' | 'uncertain' | null>(null);

  const [submittedSale, setSubmittedSale] =
    useState<CommercialSaleRequest | null>(null);

  const [submittedBenefit, setSubmittedBenefit] =
    useState<string | null>(null);

  const [submittedService, setSubmittedService] =
    useState<'airtime' | 'data' | null>(null);

  const [recoveredSale, setRecoveredSale] =
    useState<CommercialRecoveredSale | null>(null);

  const [recoveryVersion, setRecoveryVersion] = useState(0);

  const submissionLock = useRef(false);

  useEffect(() => {
    let active = true;

    setStorageReady(false);
    setStorageError(false);

    async function restoreSale() {
      try {
        const session = await getCurrentSession();

        if (!session) {
          throw new Error('AUTHENTICATION_REQUIRED');
        }

        const restored = await restoreCommercialSale(
          session.user.id,
          account.id
        );

        if (!active) return;

        setSaleUserId(session.user.id);
        setPendingSale(restored.localRequest);
        setRecoveredSale(restored.recoveredSale);
        setSaleResult(restored.recoveredSale);
        setSaleError(
          restored.outstanding && !restored.recoveredSale
            ? 'uncertain'
            : null
        );

        setStorageReady(true);

        if (restored.recoveredSale) {
          try {
            await onRefreshWallet();
          } catch {
            // Wallet refresh cannot change the sale outcome.
          }
        }
      } catch {
        if (active) {
          setStorageError(true);
        }
      }
    }

    void restoreSale();

    return () => {
      active = false;
    };
  }, [account.id, recoveryVersion]);

  useEffect(() => {
    let active = true;

    setLoading(true);
    setError(false);
    setProducts([]);
    setSelectedId(null);
    setConfirmed(false);

    getCommercialCatalog(account.id)
      .then(result => {
        if (!active) return;

        if (
          result.membership_role !== account.membership_role
        ) {
          throw new Error('ROLE_MISMATCH');
        }

        setProducts(result.products);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [account.id, account.membership_role, reload]);

  const invalidate = () => {
    setHighlightedIndex(-1);
    setSuggestionsDismissed(false);
    setShowAll(false);
    setSelectedId(null);
    setConfirmed(false);
  };

  const changePhone = (value: string) => {
    if (saleLocked || submissionLock.current) return;
    let digits = value.replace(/[^0-9]/g, '');

    if (digits.length === 11 && digits.startsWith('509')) {
      digits = digits.slice(3);
    }

    if (digits.length > 8) return;

    setPhone(digits);
    setCarrier(
      detectHaitiCarrierFromPhone(`+509${digits}`)
    );
    setCarrierConfirmation(null);
    invalidate();
  };

  const result = carrier
    ? matchCommercialProducts(
        products,
        carrier,
        amount,
        productType
      )
    : null;

  const selected =
    result?.selected ??
    result?.suggestions.find(
      product =>
        product.product_id === selectedId &&
        product.selling_price_usd.toFixed(2) === amount
    ) ??
    null;

  const suggestions = result?.suggestions ?? [];

  const visibleSuggestions =
    showAll || result?.status === 'ambiguous'
      ? suggestions
      : suggestions.slice(0, 5);

  const normalizedPhone =
    normalizeHaitiPhoneForDisplay(fullPhone);

  const unresolvedMismatch =
    hasUnresolvedCarrierMismatch({
      phone: fullPhone,
      selectedCarrier: carrier,
      confirmation: carrierConfirmation,
    });

  const canConfirm =
    !loading &&
    !error &&
    validPhone &&
    !!normalizedPhone &&
    !unresolvedMismatch &&
    !!carrier &&
    !!selected;

  let purchaseCents: number | null = null;
  let sellingCents: number | null = null;

  if (selected) {
    try {
      purchaseCents = selected.purchase_price_usd === null
        ? null
        : usdToCents(selected.purchase_price_usd);
      sellingCents = usdToCents(selected.selling_price_usd);
    } catch {
      purchaseCents = null;
      sellingCents = null;
    }
  }

  const validWallet =
    wallet?.account_id === account.id &&
    wallet.membership_role === account.membership_role;

  const restrictedAgentPricing =
    account.membership_role === 'agent' &&
    selected?.purchase_price_usd === null;

  const sufficientCredit =
    validWallet &&
    (
      purchaseCents !== null
        ? wallet.available_cents >= purchaseCents
        : restrictedAgentPricing &&
          wallet.available_cents > 0
    );

  const eligibleSeller =
    account.membership_role === 'owner' ||
    account.membership_role === 'agent';

  const canSend =
    eligibleSeller &&
    validWallet &&
    !wallet.spending_restricted &&
    confirmed &&
    canConfirm &&
    storageReady &&
    !storageError &&
    !!saleUserId &&
    !pendingSale &&
    !saleResult &&
    !saleError &&
    !submitting &&
    sufficientCredit &&
    sellingCents !== null &&
    (
      purchaseCents !== null
        ? sellingCents >= purchaseCents
        : restrictedAgentPricing
    );

  const saleLocked =
    !storageReady ||
    submitting ||
    !!pendingSale ||
    !!saleResult ||
    !!saleError ||
    storageError;

  const sendSale = async () => {
    if (
      submissionLock.current ||
      !canSend ||
      !saleUserId ||
      !selected ||
      !carrier ||
      (purchaseCents === null && !restrictedAgentPricing) ||
      sellingCents === null
    ) {
      return;
    }

    submissionLock.current = true;
    setSubmitting(true);

    let request: CommercialSaleRequest | null = null;

    try {
      request = {
        account_id: account.id,
        request_id: createSaleRequestId(),
        product_id: selected.product_id,
        recipient_phone: fullPhone,
        confirmed_carrier: carrier,
        recipient_confirmed: true,
        expected_purchase_cents: purchaseCents,
        expected_selling_cents: sellingCents,
      };

      setSubmittedBenefit(benefitLabel(selected, t));
      setSubmittedService(selected.product_type);
      setSubmittedSale(request);
      setPendingSale(request);

      const result = await executeCommercialSale(
        saleUserId,
        request
      );

      setSaleResult(result);

      if (!result.reconciliation_required) {
        try {
          const remaining = await loadPendingSale(
            saleUserId,
            account.id
          );

          setPendingSale(remaining);
        } catch {
          setStorageError(true);
        }
      }
    } catch (error) {
      const disabled =
        error instanceof Error &&
        error.message === 'COMMERCIAL_SALES_NOT_ENABLED';

      const duplicate =
        error instanceof Error &&
        error.message === 'COMMERCIAL_DUPLICATE_PENDING_PURCHASE';

      setSaleError(
        disabled ? 'disabled' :
        duplicate ? 'duplicate' : 'uncertain'
      );

      try {
        const outstanding = await loadPendingSale(
          saleUserId,
          account.id
        );

        if ((disabled || duplicate) && !outstanding) {
          // Verified rejection before execution.
          setPendingSale(null);
          setConfirmed(false);
        } else {
          // Preserve uncertain outcomes and existing requests.
          setPendingSale(outstanding ?? request);
          setSaleError('uncertain');
        }
      } catch {
        setStorageError(true);
        setPendingSale(request);
        setSaleError('uncertain');
      }
    } finally {
      try {
        await onRefreshWallet();
      } catch {
        // Wallet refresh cannot change the sale outcome.
      }

      setSubmitting(false);
      submissionLock.current = false;
    }
  };

  const startNewSale = async () => {
    if (
      submissionLock.current ||
      storageError ||
      !storageReady ||
      (!saleResult && !pendingSale) ||
      !saleUserId
    ) {
      return;
    }

    submissionLock.current = true;
    setStorageReady(false);

    try {
      if (pendingSale) {
        if (saleResult) {
          await acknowledgeRecoveredSale(
            saleUserId,
            pendingSale
          );
        } else {
          await deferUnconfirmedSale(
            saleUserId,
            pendingSale
          );
        }
      }

      setPendingSale(null);
      setRecoveredSale(null);
      setSubmittedBenefit(null);
      setSubmittedService(null);
      setSubmittedSale(null);
      setSaleResult(null);
      setSaleError(null);
      setPhone('');
      setCarrier(null);
      setCarrierConfirmation(null);
      setAmount('');
      invalidate();

      setRecoveryVersion(value => value + 1);
    } catch {
      setStorageError(true);
    } finally {
      submissionLock.current = false;
    }
  };

  const selectProduct = (
    product: CommercialCatalogProduct
  ) => {
    if (saleLocked || submissionLock.current) return;
    setHighlightedIndex(-1);
    setSuggestionsDismissed(false);
    setAmount(product.selling_price_usd.toFixed(2));
    setSelectedId(product.product_id);
    setConfirmed(false);
  };

  const confirm = () => {
    if (
      canConfirm &&
      !saleLocked &&
      !submissionLock.current
    ) {
      setConfirmed(true);
    }
  };

  const handleAmountKey = (event: {
    nativeEvent: { key: string };
    preventDefault?: () => void;
  }) => {
    if (saleLocked || submissionLock.current) {
      event.preventDefault?.();
      return;
    }

    const key = event.nativeEvent.key;

    if (key === 'Escape') {
      event.preventDefault?.();
      setSuggestionsDismissed(true);
      setHighlightedIndex(-1);
      return;
    }

    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (selected || !visibleSuggestions.length) return;

      event.preventDefault?.();
      setSuggestionsDismissed(false);

      setHighlightedIndex(current => {
        if (current < 0) {
          return key === 'ArrowDown'
            ? 0
            : visibleSuggestions.length - 1;
        }

        const next = current +
          (key === 'ArrowDown' ? 1 : -1);

        return Math.max(
          0,
          Math.min(visibleSuggestions.length - 1, next)
        );
      });

      return;
    }

    if (key === 'Enter') {
      event.preventDefault?.();

      if (selected) {
        confirm();
        return;
      }

      if (
        !suggestionsDismissed &&
        highlightedIndex >= 0 &&
        visibleSuggestions[highlightedIndex]
      ) {
        selectProduct(
          visibleSuggestions[highlightedIndex]
        );
      }
    }
  };

  return (
    <View style={s.workspace}>
      <View style={s.header}>
        <Text style={s.title}>{t.sellTopup}</Text>

        <View>
          <Text style={s.muted}>{t.availableCredit}</Text>
          <Text style={s.credit}>
            {wallet?.account_id === account.id &&
             wallet.membership_role === account.membership_role
              ? formatCommercialCredit(wallet.available_cents)
              : '—'} USD
          </Text>
        </View>
      </View>

      <View style={[
        s.columns,
        wide && s.columnsWide,
        (!!saleResult || !!pendingSale || !!saleError) &&
          !submitting && s.receiptLayout,
      ]}>
      <View style={[
        s.card,
        wide && s.formColumn,
        (!!saleResult || !!pendingSale || !!saleError) &&
          !submitting && s.hiddenForm,
      ]}>
        <Text style={s.reviewTitle}>
          {t.newTransaction}
        </Text>

        <View
          pointerEvents={saleLocked ? 'none' : 'auto'}
          accessibilityElementsHidden={saleLocked}
          importantForAccessibility={
            saleLocked ? 'no-hide-descendants' : 'auto'
          }
          style={[
            s.section,
            saleLocked && s.disabled,
          ]}
        >

        {loading && (
          <ActivityIndicator color={C.primary} />
        )}

        {error && (
          <View style={s.section}>
            <Text style={s.error}>
              {t.catalogUnavailable}
            </Text>
            <Pressable
              style={B.secondaryButton}
              onPress={() => setReload(value => value + 1)}
            >
              <Text style={B.secondaryButtonText}>
                {t.retry}
              </Text>
            </Pressable>
          </View>
        )}

        {!loading && !error && !products.length && (
          <Text style={s.muted}>
            {t.noProducts}
          </Text>
        )}

        <Text style={s.label}>{t.recipientPhone}</Text>

        <View style={[
          s.phoneField,
          focusedField === 'phone' && s.focusedField,
        ]}>
          <Text style={s.phonePrefix}>+509</Text>

          <TextInput
            style={[
              s.phoneInput,
              Platform.OS === 'web' && s.webInput,
            ]}
            onFocus={() => setFocusedField('phone')}
            onBlur={() => setFocusedField(null)}
            value={
              phone.length > 4
                ? `${phone.slice(0, 4)} ${phone.slice(4)}`
                : phone
            }
            editable={!saleLocked}
            onChangeText={changePhone}
            placeholder="XXXX XXXX"
            keyboardType="phone-pad"
            accessibilityLabel={t.recipientPhone}
          />
        </View>

        {phone.length > 0 && !validPhone && (
          <Text style={s.muted}>
            {t.invalidPhone}
          </Text>
        )}

        <Text style={s.label}>{t.mobileOperator}</Text>

        <View style={s.row}>
          {(['Digicel', 'Natcom'] as const).map(item => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityState={{
                selected: carrier === item,
              }}
              style={[
                s.option,
                carrier === item && s.selectedOption,
              ]}
              onPress={() => {
                if (saleLocked || submissionLock.current) return;
                setCarrier(item);
                setCarrierConfirmation(null);
                invalidate();
              }}
            >
              <Text style={[
                s.optionText,
                carrier === item && s.selectedText,
              ]}>
                {item}
              </Text>
            </Pressable>
          ))}
        </View>

        {validPhone && !detectedCarrier && (
          <Text style={s.muted}>
            {t.unknownCarrier}
          </Text>
        )}

        {unresolvedMismatch && carrier && (
          <View style={s.warningCard}>
            <Text style={s.warningText}>
              {t.carrierMismatch
                .replace('{detected}', detectedCarrier ?? '')
                .replace('{selected}', carrier)}
            </Text>

            <Pressable
              accessibilityRole="button"
              style={B.secondaryButton}
              onPress={() => {
                if (saleLocked || submissionLock.current) return;
                setCarrierConfirmation(
                  carrierConfirmationBinding(
                    fullPhone,
                    carrier
                  )
                );
                setConfirmed(false);
              }}
            >
              <Text style={B.secondaryButtonText}>
                {t.confirmCarrier.replace('{carrier}', carrier)}
              </Text>
            </Pressable>
          </View>
        )}

        <Text style={s.label}>{t.service}</Text>

        <View style={s.row}>
          {(['airtime', 'data'] as const).map(item => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityState={{
                selected: productType === item,
              }}
              style={[
                s.option,
                productType === item && s.selectedOption,
              ]}
              onPress={() => {
                if (saleLocked || submissionLock.current) return;
                setProductType(item);
                invalidate();
              }}
            >
              <Text style={[
                s.optionText,
                productType === item && s.selectedText,
              ]}>
                {item === 'airtime' ? t.airtime : t.data}
              </Text>
            </Pressable>
          ))}
        </View>

        <Text style={s.label}>
          {t.sellingAmount}
        </Text>

        <View style={[
          s.amountField,
          focusedField === 'amount' && s.focusedField,
        ]}>
          <Text style={s.amountText}>$</Text>

          <TextInput
            style={[
              s.amountInput,
              Platform.OS === 'web' && s.webInput,
            ]}
            onFocus={() => setFocusedField('amount')}
            onBlur={() => setFocusedField(null)}
            editable={!saleLocked}
            value={amount}
            placeholder="0.00"
            keyboardType="decimal-pad"
            accessibilityLabel={t.sellingAmount}
            onChangeText={value => {
              if (saleLocked || submissionLock.current) return;
              setAmount(value);
              invalidate();
            }}
            onKeyPress={
              Platform.OS === 'web'
                ? handleAmountKey
                : undefined
            }
            onSubmitEditing={
              Platform.OS === 'web'
                ? undefined
                : confirm
            }
          />
        </View>

        {!confirmed && !saleLocked && (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !canConfirm }}
            disabled={!canConfirm}
            style={[
              B.primaryButton,
              !canConfirm && s.disabled,
            ]}
            onPress={confirm}
          >
            <Text style={B.primaryButtonText}>
              {t.confirm}
            </Text>
          </Pressable>
        )}

        </View>
      </View>

      <View style={[
        s.card,
        wide && s.summaryColumn,
        (!!saleResult || !!pendingSale || !!saleError) &&
          !submitting && s.receiptColumn,
      ]}>
        <Text style={s.reviewTitle}>
          {t.transactionSummary}
        </Text>

        {!storageReady && !storageError && (
          <ActivityIndicator color={C.primary} />
        )}

        {submitting && (
          <View style={s.section}>
            <ActivityIndicator color={C.primary} />
            <Text style={s.label}>{t.sending}</Text>
          </View>
        )}

        {!submitting && storageError && (
          <Text style={s.error}>
            {t.saleStorageUnavailable}
          </Text>
        )}

        {!submitting && (saleResult || saleError || pendingSale) && (
          <View style={s.section}>
            <View style={[
              s.warningCard,
              saleResult?.status === 'completed' &&
                s.successCard,
              saleResult?.status === 'failed' &&
                s.failedCard,
            ]}>
              {saleResult?.status === 'completed' && (
                <View style={s.successIcon}>
                  <Text style={s.successCheck}>✓</Text>
                </View>
              )}

              <Text style={[
                s.label,
                saleResult?.status === 'completed' &&
                  s.successTitle,
                saleResult?.status === 'failed' &&
                  s.error,
              ]}>
                {saleResult?.status === 'completed'
                  ? t.saleCompleted
                  : saleResult?.status === 'failed'
                    ? t.saleFailed
                    : saleError === 'disabled'
                      ? t.salesDisabled
                      : saleError === 'duplicate'
                        ? t.duplicatePendingPurchase
                        : t.salePending}
              </Text>

              {(saleResult
                ? saleResult.reconciliation_required
                : !!pendingSale) && (
                <Text style={s.warningText}>
                  {t.contactSaleSupport}
                </Text>
              )}

              {saleResult?.status === 'completed' &&
                submittedSale && (
                  <View style={s.section}>
                    {submittedBenefit && (
                      <Text style={s.receiptBenefit}>
                        {submittedBenefit}
                      </Text>
                    )}

                    <Text style={s.successRecipient}>
                      {submittedSale.recipient_phone.replace(
                        /^\\+509(\\d{4})(\\d{4})$/,
                        '+509 $1 $2'
                      )}
                    </Text>

                    <Text style={s.successRecipient}>
                      {submittedSale.confirmed_carrier}
                      {submittedService &&
                        ` · ${submittedService === 'airtime'
                          ? t.airtime : t.data}`}
                    </Text>

                    {[
                      [
                        t.sellingPrice,
                        money(
                          submittedSale.expected_selling_cents / 100
                        ),
                      ],
                      ...(submittedSale.expected_purchase_cents !== null
                        ? [
                            [
                              t.creditDeduction,
                              money(
                                submittedSale.expected_purchase_cents / 100
                              ),
                            ],
                            [
                              t.grossProfit,
                              money(
                                (
                                  submittedSale.expected_selling_cents -
                                  submittedSale.expected_purchase_cents
                                ) / 100
                              ),
                            ],
                          ]
                        : []),
                    ].map(([label, value]) => (
                      <View key={label} style={s.detail}>
                        <Text style={s.muted}>{label}</Text>
                        <Text style={[
                          s.label,
                          label === t.grossProfit &&
                            s.profitValue,
                        ]}>
                          {value}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}

              {recoveredSale && (
                <View style={s.section}>
                  <Text style={s.receiptBenefit}>
                    {recoveredSale.product_name}
                  </Text>
                  <Text style={s.muted}>
                    {recoveredSale.carrier}
                  </Text>

                  {[
                    [
                      t.sellingPrice,
                      money(recoveredSale.selling_cents / 100),
                    ],
                    ...(recoveredSale.purchase_cents !== null
                      ? [
                          [
                            t.creditDeduction,
                            money(recoveredSale.purchase_cents / 100),
                          ],
                          [
                            t.grossProfit,
                            money(
                              (recoveredSale.selling_cents -
                                recoveredSale.purchase_cents) / 100
                            ),
                          ],
                        ]
                      : []),
                  ].filter(() =>
                    recoveredSale.status === 'completed'
                  ).map(([label, value]) => (
                    <View key={label} style={s.detail}>
                      <Text style={s.muted}>{label}</Text>
                      <Text style={s.label}>{value}</Text>
                    </View>
                  ))}
                </View>
              )}

              {pendingSale &&
                (!recoveredSale ||
                  recoveredSale.request_id === pendingSale.request_id) && (
                <Text style={s.muted}>
                  {pendingSale.recipient_phone}
                  {' · '}
                  {pendingSale.confirmed_carrier}
                </Text>
              )}

              {(saleResult || pendingSale) && (
                <View style={s.section}>
                  <Text style={s.muted}>
                    {t.transactionReference}
                  </Text>
                  <Text selectable style={s.label}>
                    {saleResult?.transaction_id ??
                      pendingSale?.request_id}
                  </Text>
                </View>
              )}
            </View>

            {(saleError === 'disabled' || saleError === 'duplicate') &&
              !pendingSale &&
              !storageError && (
                <Pressable
                  accessibilityRole="button"
                  style={B.secondaryButton}
                  onPress={() => {
                    if (submissionLock.current) return;
                    setSaleError(null);
                    setConfirmed(false);
                  }}
                >
                  <Text style={B.secondaryButtonText}>
                    {t.edit}
                  </Text>
                </Pressable>
              )}

            {saleResult?.status === 'completed' && Platform.OS === 'web' && (
              <View style={s.section}>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  {([58, 80] as const).map(width => (
                    <Pressable
                      key={width}
                      accessibilityRole="button"
                      accessibilityState={{ selected: paperWidth === width }}
                      onPress={() => setPaperWidth(width)}
                      style={[
                        B.secondaryButton,
                        { opacity: paperWidth === width ? 1 : 0.55 },
                      ]}
                    >
                      <Text style={B.secondaryButtonText}>{width} mm</Text>
                    </Pressable>
                  ))}
                </View>

                {receiptError && (
                  <View style={s.section}>
                    <Text style={s.error}>{printLabels.error}</Text>
                    {!readyReceipt && (
                      <Pressable
                        accessibilityRole="button"
                        style={B.secondaryButton}
                        onPress={() => setReceiptRetry(value => value + 1)}
                      >
                        <Text style={B.secondaryButtonText}>
                          {printLabels.retry}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}

                <Pressable
                  accessibilityRole="button"
                  disabled={!readyReceipt}
                  onPress={printSuccessfulSale}
                  style={[
                    B.secondaryButton,
                    { opacity: readyReceipt ? 1 : 0.5 },
                  ]}
                >
                  <Text style={B.secondaryButtonText}>
                    {printLabels.print}
                  </Text>
                </Pressable>
              </View>
            )}

            {(saleResult || pendingSale) &&
              storageReady &&
              !storageError && (
                <Pressable
                  accessibilityRole="button"
                  style={B.primaryButton}
                  onPress={startNewSale}
                >
                  <Text style={B.primaryButtonText}>
                    {t.startNewTransaction}
                  </Text>
                </Pressable>
              )}
          </View>
        )}

        {!saleLocked &&
          !selected &&
          !result?.suggestions.length && (
          <Text style={s.muted}>
            {t.emptySummary}
          </Text>
        )}

        {!saleLocked &&
          !selected &&
          !suggestionsDismissed &&
          result &&
          result.suggestions.length > 0 && (
            <View style={s.section}>
              <Text style={s.label}>
                {result.status === 'ambiguous'
                  ? t.chooseProduct
                  : t.closestProducts}
              </Text>

              {visibleSuggestions.map((product, index) => (
                <Pressable
                  key={product.product_id}
                  accessibilityRole="button"
                  accessibilityState={{
                    selected: highlightedIndex === index,
                  }}
                  style={[
                    s.suggestion,
                    highlightedIndex === index &&
                      s.highlightedSuggestion,
                  ]}
                  onFocus={() => setHighlightedIndex(index)}
                  onPress={() => selectProduct(product)}
                >
                  <View style={s.description}>
                    <Text style={s.label}>
                      {benefitLabel(product, t)}
                    </Text>
                    {product.product_type === 'data' &&
                      product.product_name.trim() !==
                      benefitLabel(product, t).trim() && (
                      <Text style={s.muted}>
                        {product.product_name}
                      </Text>
                    )}
                  </View>

                  <Text style={s.price}>
                    {money(product.selling_price_usd)}
                  </Text>
                </Pressable>
              ))}

              {result.status !== 'ambiguous' &&
                result.suggestions.length > 5 && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setHighlightedIndex(-1);
                    setShowAll(value => !value);
                  }}
                  style={B.secondaryButton}
                >
                  <Text style={B.secondaryButtonText}>
                    {showAll
                      ? t.showLess
                      : t.seeMore}
                  </Text>
                </Pressable>
              )}
            </View>
          )}

        {saleResult?.status !== 'completed' &&
          selected && (
          <View style={s.benefitCard}>
            <Text style={s.muted}>{t.recipientReceives}</Text>
            <Text style={s.benefitValue}>
              {benefitLabel(selected, t)}
            </Text>
          </View>
        )}

        {confirmed && selected && canConfirm && !saleLocked && (
          <View style={s.section}>
            <Text style={s.reviewTitle}>
              {t.transactionDetails}
            </Text>

            {[
              [t.recipient, normalizedPhone ?? ''],
              [t.operator, carrier ?? ''],
              [t.sellingPrice,
                money(selected.selling_price_usd)],
              ...(selected.purchase_price_usd !== null
                ? [[t.creditDeduction,
                    money(selected.purchase_price_usd)]]
                : []),
              ...(selected.gross_profit_usd !== null
                ? [[t.grossProfit,
                    money(selected.gross_profit_usd)]]
                : []),
              ...(selected.gross_margin_percent !== null
                ? [[t.grossMargin,
                    `${selected.gross_margin_percent.toFixed(2)}%`]]
                : []),

            ].map(([label, value]) => (
              <View key={label} style={s.detail}>
                <Text style={s.muted}>{label}</Text>
                <Text style={[
                  s.label,
                  (label === t.grossProfit ||
                    label === t.grossMargin) &&
                    s.profitValue,
                ]}>
                  {value}
                </Text>
              </View>
            ))}

            <View style={s.row}>
            <Pressable
              style={[B.secondaryButton, s.actionButton]}
              onPress={() => setConfirmed(false)}
            >
              <Text style={B.secondaryButtonText}>{t.edit}</Text>
            </Pressable>

            <Pressable
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend }}
              onPress={() => void sendSale()}
              style={[
                B.primaryButton,
                s.actionButton,
                !canSend && s.disabled,
              ]}
            >
              <Text style={B.primaryButtonText}>{t.send}</Text>
            </Pressable>

            </View>

            <Text style={s.muted}>
              {!eligibleSeller ||
                (validWallet && wallet.spending_restricted)
                ? t.sendUnavailable
                : validWallet && !sufficientCredit
                  ? t.insufficientCredit
                  : t.confirmSaleDetails}
            </Text>
          </View>
        )}
      </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  columns: {
    gap: 18,
  },
  columnsWide: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  formColumn: {
    flex: 1,
    minWidth: 0,
  },
  summaryColumn: {
    flex: 1,
    minWidth: 0,
  },
  workspace: {
    width: '100%',
    gap: 20,
  },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  title: {
    fontFamily: F.semiBold,
    fontSize: 30,
    color: C.ink,
  },
  credit: {
    fontFamily: F.semiBold,
    fontSize: 24,
    color: C.primary,
  },
  card: {
    padding: 18,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 18,
    backgroundColor: C.white,
    gap: 14,
  },
  section: {
    gap: 10,
  },
  label: {
    fontFamily: F.medium,
    fontSize: 15,
    color: C.ink,
  },
  muted: {
    fontFamily: F.regular,
    fontSize: 14,
    color: C.muted,
  },
  error: {
    fontFamily: F.medium,
    color: C.danger,
  },
  row: {
    flexDirection: 'row',
    gap: 10,
  },
  option: {
    flex: 1,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    padding: 11,
    alignItems: 'center',
  },
  selectedOption: {
    borderColor: C.primary,
    backgroundColor: C.surface,
  },
  optionText: {
    fontFamily: F.medium,
    color: C.ink,
  },
  selectedText: {
    color: C.primary,
  },
  phoneField: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 14,
    minHeight: 52,
    backgroundColor: C.white,
  },
  phonePrefix: {
    fontFamily: F.medium,
    fontSize: 16,
    color: C.ink,
    paddingHorizontal: 16,
    borderRightWidth: 1,
    borderRightColor: C.border,
  },
  phoneInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    paddingHorizontal: 12,
    fontFamily: F.regular,
    fontSize: 16,
    color: C.ink,
  },
  receiptLayout: {
    flexDirection: 'column',
    width: '100%',
    alignItems: 'center',
  },
  receiptColumn: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
  hiddenForm: {
    display: 'none',
  },
  receiptBenefit: {
    fontFamily: F.semiBold,
    fontSize: 36,
    color: C.primary,
    textAlign: 'center',
  },
  successCard: {
    backgroundColor: '#F0F8F4',
    borderColor: '#B7D9C8',
    padding: 20,
    gap: 16,
  },
  successIcon: {
    alignSelf: 'center',
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: C.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successCheck: {
    color: C.white,
    fontSize: 32,
    fontWeight: '600',
  },
  successTitle: {
    fontFamily: F.semiBold,
    fontSize: 22,
    color: C.primary,
    textAlign: 'center',
  },
  successRecipient: {
    fontFamily: F.medium,
    fontSize: 16,
    color: C.ink,
    textAlign: 'center',
  },
  failedCard: {
    backgroundColor: '#FFF4F4',
    borderColor: '#E8B4B4',
  },
  warningCard: {
    borderWidth: 1,
    borderColor: '#e8c477',
    backgroundColor: '#fff8e8',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  warningText: {
    fontFamily: F.medium,
    fontSize: 14,
    color: '#805b10',
  },
  amountField: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 14,
    paddingHorizontal: 16,
  },
  amountText: {
    fontFamily: F.medium,
    fontSize: 32,
    color: C.ink,
  },
  amountInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 58,
    fontFamily: F.medium,
    fontSize: 32,
    color: C.ink,
  },
  highlightedSuggestion: {
    borderColor: C.primary,
    backgroundColor: C.surface,
  },
  suggestion: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    padding: 14,
  },
  description: {
    flex: 1,
    gap: 3,
  },
  price: {
    fontFamily: F.semiBold,
    fontSize: 18,
    color: C.primary,
  },
  benefitCard: {
    backgroundColor: C.surface,
    borderRadius: 14,
    padding: 18,
    gap: 5,
  },
  benefitValue: {
    fontFamily: F.semiBold,
    fontSize: 28,
    color: C.primary,
  },
  reviewTitle: {
    fontFamily: F.semiBold,
    fontSize: 20,
    color: C.ink,
  },
  detail: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  focusedField: {
    borderColor: C.primary,
    shadowColor: C.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.25,
    shadowRadius: 3,
  },
  webInput: {
    outlineStyle: 'none',
  } as any,
  actionButton: {
    flex: 1,
  },
  profitValue: {
    color: C.primary,
    fontFamily: F.semiBold,
    fontSize: 18,
  },
  disabled: {
    opacity: 0.4,
  },
});
