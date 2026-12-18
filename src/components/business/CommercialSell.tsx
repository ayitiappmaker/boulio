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

import { useEffect, useState } from 'react';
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

type Props = {
  account: CommercialAccount;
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

export function CommercialSell({ account }: Props) {
  return (
    <SellWorkspace
      key={`${account.id}:${account.membership_role}`}
      account={account}
    />
  );
}

function SellWorkspace({ account }: Props) {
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

  const selectProduct = (
    product: CommercialCatalogProduct
  ) => {
    setHighlightedIndex(-1);
    setSuggestionsDismissed(false);
    setAmount(product.selling_price_usd.toFixed(2));
    setSelectedId(product.product_id);
    setConfirmed(false);
  };

  const confirm = () => {
    if (canConfirm) setConfirmed(true);
  };

  const handleAmountKey = (event: {
    nativeEvent: { key: string };
    preventDefault?: () => void;
  }) => {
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
          <Text style={s.credit}>— USD</Text>
        </View>
      </View>

      <View style={[
        s.columns,
        wide && s.columnsWide,
      ]}>
      <View style={[
        s.card,
        wide && s.formColumn,
      ]}>
        <Text style={s.reviewTitle}>
          {t.newTransaction}
        </Text>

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
            value={amount}
            placeholder="0.00"
            keyboardType="decimal-pad"
            accessibilityLabel={t.sellingAmount}
            onChangeText={value => {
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

        {!confirmed && (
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

      <View style={[
        s.card,
        wide && s.summaryColumn,
      ]}>
        <Text style={s.reviewTitle}>
          {t.transactionSummary}
        </Text>

        {!selected &&
          !result?.suggestions.length && (
          <Text style={s.muted}>
            {t.emptySummary}
          </Text>
        )}

        {!selected &&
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

        {selected && (
          <View style={s.benefitCard}>
            <Text style={s.muted}>{t.recipientReceives}</Text>
            <Text style={s.benefitValue}>
              {benefitLabel(selected, t)}
            </Text>
          </View>
        )}

        {confirmed && selected && canConfirm && (
          <View style={s.section}>
            <Text style={s.reviewTitle}>
              {t.transactionDetails}
            </Text>

            {[
              [t.recipient, normalizedPhone ?? ''],
              [t.operator, carrier ?? ''],
              [t.sellingPrice,
                money(selected.selling_price_usd)],
              [t.creditDeduction,
                money(selected.purchase_price_usd)],
              [t.grossProfit,
                money(selected.gross_profit_usd)],
              [t.grossMargin,
                `${selected.gross_margin_percent.toFixed(2)}%`],
              ...(typeof selected.operator_gross_profit_usd
                === 'number'
                ? [[
                    t.operatorProfit,
                    money(selected.operator_gross_profit_usd),
                  ]]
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
              disabled
              accessibilityRole="button"
              accessibilityState={{ disabled: true }}
              style={[
                B.primaryButton,
                s.actionButton,
                s.disabled,
              ]}
            >
              <Text style={B.primaryButtonText}>{t.send}</Text>
            </Pressable>

            </View>

            <Text style={s.muted}>
              {t.sendUnavailable}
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
