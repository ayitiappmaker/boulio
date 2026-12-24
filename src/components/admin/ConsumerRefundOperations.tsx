import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  fetchAdminRefundExecutions,
  executeAdminRefund,
  recoverAdminRefund,
  cancelAdminRefund,
  isRefundInformationAvailable,
  type AdminFulfillmentOrderRecord,
  type AdminRefundExecutionListResult,
} from '@/lib/adminFulfillment';

type Props = {
  order: AdminFulfillmentOrderRecord;
  disabled: boolean;
  onRefresh: () => Promise<void>;
};

type History = Extract<
  AdminRefundExecutionListResult,
  { ok: true }
>;

function money(cents: number) {
  return '$' + (cents / 100).toFixed(2);
}

export default function ConsumerRefundOperations({
  order,
  disabled,
  onRefresh,
}: Props) {
  const [history, setHistory] = useState<History | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<'execute' | 'cancel' | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [uncertain, setUncertain] = useState(false);

  const lock = useRef(false);
  const generation = useRef(0);

  const total = Math.round(order.totalUsd * 100);
  const refunded = Math.round(
    (order.refundedAmountUsd ?? 0) * 100
  );

  const remaining = Math.max(0, total - refunded);

  const amountCents = /^\d+(\.\d{1,2})?$/.test(amount.trim())
    ? Math.round(Number(amount) * 100)
    : 0;

  const validReason =
    reason.trim().length >= 5 &&
    reason.trim().length <= 500;

  const unresolved = history?.unresolved[0];

  const environmentMatches =
    !!unresolved &&
    unresolved.stripe_environment === history?.stripe_environment;

  const blocked = disabled || busy || loading;

  const canExecute =
    !blocked &&
    !uncertain &&
    !!history?.execution_enabled &&
    history.unresolved.length === 0 &&
    isRefundInformationAvailable(order) &&
    !order.refundConflict &&
    ['paid', 'partially_refunded'].includes(order.paymentStatus) &&
    !['processing', 'pending'].includes(order.supplierStatus ?? '') &&
    Number.isSafeInteger(remaining) &&
    remaining > 0;

  async function loadHistory() {
    const current = ++generation.current;
    setLoading(true);
    setHistory(null);

    try {
      const result = await fetchAdminRefundExecutions(order.id);

      if (current !== generation.current) return false;

      if (!result.ok || result.order_id !== order.id) {
        setMessage('Refund history unavailable. Refresh before continuing.');
        return false;
      }

      setHistory(result);
      return true;
    } catch {
      if (current === generation.current) {
        setMessage('Refund history could not be loaded.');
      }
      return false;
    } finally {
      if (current === generation.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadHistory();

    return () => {
      generation.current += 1;
    };
  }, [order.id, order.refundedAmountUsd, order.paymentStatus]);

  function resetForm() {
    setMode(null);
    setReason('');
    setConfirmation('');
    setAmount('');
  }

  async function perform(action: 'execute' | 'recover' | 'cancel') {
    if (lock.current || blocked) return;

    if (action === 'execute' && (
      !canExecute ||
      !validReason ||
      confirmation !== 'REFUND' ||
      !Number.isSafeInteger(amountCents) ||
      amountCents <= 0 ||
      amountCents > remaining
    )) return;

    if (action !== 'execute' && (
      !unresolved || !environmentMatches
    )) return;

    if (action === 'cancel' && (
      unresolved?.execution_status !== 'prepared' ||
      !validReason ||
      confirmation !== 'CANCEL'
    )) return;

    if (action === 'recover' &&
        unresolved?.execution_status === 'prepared') return;

    lock.current = true;
    setBusy(true);
    setMessage('');

    try {
      let result: Record<string, unknown>;

      if (action === 'execute') {
        if (!globalThis.crypto?.randomUUID) {
          setMessage('Secure request generation unavailable.');
          return;
        }

        const requestId = globalThis.crypto.randomUUID();

        setUncertain(true);

        result = await executeAdminRefund({
          orderId: order.id,
          requestId,
          amountCents,
          reason,
        });
      } else if (action === 'cancel' && unresolved) {
        result = await cancelAdminRefund(
          order.id, unresolved.request_id, reason
        );
      } else if (unresolved) {
        result = await recoverAdminRefund(
          order.id, unresolved.request_id
        );
      } else {
        return;
      }

      const status = result.execution_status;

      if (status === 'reconciled') {
        setMessage('Refund successfully reconciled.');
      } else if (result.recovery_required === true) {
        setMessage('Refund unresolved. Recover the existing request; do not submit again.');
      } else if (status === 'failed') {
        setMessage(
          action === 'cancel' && result.ok === true
            ? 'Prepared refund canceled.'
            : 'Refund execution ended without a successful refund.'
        );
      } else {
        setMessage(
          String(result.code ?? 'Refund status requires verification.')
        );
      }

      if (result.audit_warning === true) {
        setMessage(previous => previous + ' Final audit warning.');
      }

      resetForm();

      await onRefresh();
      await loadHistory();
    } catch {
      setMessage('Outcome uncertain. Refresh refund history before continuing.');
      await loadHistory();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <View style={styles.panel}>
      <Text style={styles.heading}>Stripe refunds</Text>

      <View style={styles.summary}>
        <Text>Original payment: {money(total)}</Text>
        <Text>
          Recorded refund: {
            isRefundInformationAvailable(order)
              ? money(refunded)
              : 'Unavailable'
          }
        </Text>
        <Text style={styles.strong}>
          Remaining recorded balance: {
            isRefundInformationAvailable(order)
              ? money(remaining)
              : 'Unavailable'
          }
        </Text>
      </View>

      <Text style={styles.muted}>
        Stripe verifies the actual refundable balance before submission.
      </Text>

      {loading || busy ? <ActivityIndicator /> : null}

      {history ? (
        <Text style={styles.muted}>
          Environment: {history.stripe_environment ?? 'Not configured'}
          {' · '}
          {history.execution_enabled
            ? 'Execution enabled'
            : 'Execution disabled'}
        </Text>
      ) : null}

      {message ? (
        <Text selectable style={styles.notice}>{message}</Text>
      ) : null}

      <RefundButton
        label="Refresh refund history"
        disabled={blocked}
        onPress={() => void loadHistory()}
      />

      {unresolved ? (
        <View style={styles.request}>
          <Text style={styles.strong}>Unresolved refund request</Text>
          <Text>{money(unresolved.amount_cents)}</Text>
          <Text>{unresolved.execution_status.replace(/_/g, ' ')}</Text>
          <Text selectable>{unresolved.request_id}</Text>
          <Text>{unresolved.reason}</Text>

          {!environmentMatches ? (
            <Text style={styles.notice}>
              Request environment does not match the server.
            </Text>
          ) : unresolved.execution_status === 'prepared' ? (
            <RefundButton
              label="Cancel prepared refund"
              disabled={blocked}
              onPress={() => {
                resetForm();
                setMode('cancel');
              }}
            />
          ) : (
            <RefundButton
              label="Recover existing refund"
              disabled={blocked}
              onPress={() => void perform('recover')}
            />
          )}
        </View>
      ) : null}

      {canExecute && mode === null ? (
        <RefundButton
          label="Issue Stripe refund"
          disabled={false}
          onPress={() => {
            resetForm();
            setMode('execute');
          }}
        />
      ) : null}

      {uncertain && !unresolved ? (
        <Text style={styles.notice}>
          A submission was attempted in this session.
          Review the recorded outcome and refresh the transaction
          before initiating another refund.
        </Text>
      ) : null}

      {mode !== null ? (
        <View style={styles.request}>
          <Text style={styles.strong}>
            {mode === 'execute'
              ? 'Confirm financial refund'
              : 'Confirm prepared request cancellation'}
          </Text>

          {mode === 'execute' ? (
            <>
              <Text>Refund amount (USD)</Text>
              <TextInput
                style={styles.input}
                value={amount}
                onChangeText={setAmount}
                keyboardType="decimal-pad"
                editable={!blocked}
                placeholder="0.00"
              />
              <RefundButton
                label="Use full remaining balance"
                disabled={blocked}
                onPress={() => setAmount((remaining / 100).toFixed(2))}
              />
              <Text style={styles.notice}>
                This issues an actual Stripe refund when execution is enabled.
              </Text>
            </>
          ) : null}

          <Text>Reason</Text>
          <TextInput
            style={styles.input}
            value={reason}
            onChangeText={setReason}
            editable={!blocked}
            maxLength={500}
            multiline
            placeholder="Enter reason (5–500 characters)"
          />

          <Text>
            Type {mode === 'execute' ? 'REFUND' : 'CANCEL'} to confirm
          </Text>

          <TextInput
            style={styles.input}
            value={confirmation}
            onChangeText={setConfirmation}
            editable={!blocked}
            autoCapitalize="characters"
            autoCorrect={false}
          />

          <RefundButton
            label={mode === 'execute'
              ? 'Confirm refund'
              : 'Confirm cancellation'}
            disabled={
              blocked || !validReason ||
              (mode === 'execute'
                ? !canExecute ||
                  confirmation !== 'REFUND' ||
                  !Number.isSafeInteger(amountCents) ||
                  amountCents <= 0 ||
                  amountCents > remaining
                : confirmation !== 'CANCEL' ||
                  !environmentMatches ||
                  unresolved?.execution_status !== 'prepared')
            }
            onPress={() => void perform(mode)}
          />

          <RefundButton
            label="Close"
            disabled={blocked}
            onPress={resetForm}
          />
        </View>
      ) : null}

      {history ? (
        <View style={styles.summary}>
          <Text style={styles.strong}>Recent refund history</Text>

          {history.history.length === 0 ? (
            <Text style={styles.muted}>No terminal refund requests.</Text>
          ) : history.history.map(item => (
            <View key={item.request_id} style={styles.historyRow}>
              <Text style={styles.strong}>
                {money(item.amount_cents)} · {item.execution_status}
              </Text>
              <Text>{item.stripe_environment} · {item.created_at}</Text>
              <Text>{item.reason}</Text>
              <Text selectable>{item.request_id}</Text>
              {item.stripe_refund_id ? (
                <Text selectable>{item.stripe_refund_id}</Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function RefundButton({
  label,
  disabled,
  onPress,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, disabled && styles.disabled]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    padding: 16,
    gap: 12,
  },
  heading: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
  },
  summary: {
    gap: 6,
  },
  strong: {
    fontWeight: '600',
    color: '#111827',
  },
  muted: {
    fontSize: 12,
    color: '#6B7280',
  },
  notice: {
    color: '#92400E',
    backgroundColor: '#FFFBEB',
    padding: 10,
    borderRadius: 6,
  },
  request: {
    padding: 12,
    gap: 10,
    backgroundColor: '#F9FAFB',
    borderRadius: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 6,
    padding: 10,
    backgroundColor: '#FFFFFF',
    color: '#111827',
  },
  button: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: '#FFFFFF',
  },
  buttonText: {
    fontWeight: '600',
    color: '#111827',
  },
  disabled: {
    opacity: 0.45,
  },
  historyRow: {
    borderTopWidth: 1,
    borderColor: '#E5E7EB',
    paddingVertical: 10,
    gap: 4,
  },
});
