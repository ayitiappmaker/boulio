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
  fetchAdminCommercialRefundExecutions,
  executeAdminCommercialRefund,
  recoverAdminCommercialRefund,
  cancelAdminCommercialRefund,
  type AdminCommercialRefundExecutionListResult,
  type AdminCommercialRefundActionResult,
} from '@/lib/adminFulfillment';

type Props = {
  request: {
    id: string;
    account_id: string;
    funding_id: string;
    status: string;
    requested_cents: number;
    refunded_before_cents: number;
    commercial_credit_fundings?: {
      credit_cents: number;
      status: string;
      stripe_environment: string;
      commercial_funding_refunds?: Array<{
        amount_cents: number;
      }>;
    };
  };
  disabled: boolean;
  onRefresh: () => Promise<void>;
};

type History = Extract<
  AdminCommercialRefundExecutionListResult,
  { ok: true }
>;

const money = (cents: number) =>
  '$' + (cents / 100).toFixed(2);

export default function CommercialRefundOperations({
  request,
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
  const [attempted, setAttempted] = useState<string | null>(null);

  const lock = useRef(false);
  const generation = useRef(0);

  const funding = request.commercial_credit_fundings;
  const total = funding?.credit_cents ?? 0;
  const baseline = request.refunded_before_cents;
  const requested = request.requested_cents;
  const refunds = funding?.commercial_funding_refunds;

  const refunded = Array.isArray(refunds)
    ? refunds.reduce((sum, item) => sum + item.amount_cents, 0)
    : 0;

  const balanceAvailable =
    !!funding &&
    Array.isArray(refunds) &&
    refunds.every(item =>
      Number.isSafeInteger(item.amount_cents) &&
      item.amount_cents > 0
    ) &&
    [total, baseline, requested, refunded].every(value =>
      Number.isSafeInteger(value) && value >= 0
    ) &&
    refunded >= baseline &&
    refunded <= total;

  const remaining = balanceAvailable
    ? Math.max(0, Math.min(
        requested - (refunded - baseline),
        total - refunded
      ))
    : 0;

  const unresolved = history?.unresolved;
  const blocked = disabled || busy || loading;

  const environmentMatches =
    !!unresolved &&
    unresolved.stripe_environment === history?.stripe_environment;

  const canExecute =
    !blocked &&
    !attempted &&
    !!history?.execution_enabled &&
    !unresolved &&
    balanceAvailable &&
    remaining > 0 &&
    request.status === 'approved' &&
    funding?.status === 'credited' &&
    funding.stripe_environment === history.stripe_environment;

  const amountCents = /^\d+(\.\d{1,2})?$/.test(amount.trim())
    ? Math.round(Number(amount) * 100)
    : 0;

  const validReason =
    reason.trim().length >= 5 &&
    reason.trim().length <= 500;

  const validAmount =
    Number.isSafeInteger(amountCents) &&
    amountCents > 0 &&
    amountCents <= remaining;

  async function loadHistory() {
    const current = ++generation.current;
    setLoading(true);
    setHistory(null);

    try {
      const result = await fetchAdminCommercialRefundExecutions(
        request.id
      );

      if (current !== generation.current) return null;

      if (!result.ok || result.request_id !== request.id) {
        setMessage('Refund history unavailable.');
        return null;
      }

      const rows = [
        ...result.history,
        ...(result.unresolved ? [result.unresolved] : []),
      ];

      if (rows.some(row =>
        row.request_id !== request.id ||
        row.account_id !== request.account_id ||
        row.funding_id !== request.funding_id
      )) {
        setMessage('Refund identity mismatch. Execution blocked.');
        return null;
      }

      setHistory(result);
      return result;
    } catch {
      if (current === generation.current) {
        setMessage('Refund history could not be loaded.');
      }
      return null;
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
  }, [request.id, refunded, request.status]);

  function resetForm() {
    setMode(null);
    setAmount('');
    setReason('');
    setConfirmation('');
  }

  async function perform(action: 'execute' | 'recover' | 'cancel') {
    if (lock.current || blocked) return;

    if (action === 'execute' && (
      !canExecute ||
      !validAmount ||
      !validReason ||
      confirmation !== 'REFUND'
    )) return;

    if (action !== 'execute' && (
      !unresolved || !environmentMatches
    )) return;

    if (action === 'cancel' && (
      unresolved?.execution_status !== 'prepared' ||
      !validReason ||
      confirmation !== 'CANCEL'
    )) return;

    if (
      action === 'recover' &&
      unresolved?.execution_status === 'prepared'
    ) return;

    lock.current = true;
    setBusy(true);
    setMessage('');

    let activeExecutionId = attempted;

    try {
      let result: AdminCommercialRefundActionResult;

      if (action === 'execute') {
        if (!globalThis.crypto?.randomUUID) {
          setMessage('Secure execution ID generation unavailable.');
          return;
        }

        const executionId = globalThis.crypto.randomUUID();
        activeExecutionId = executionId;
        setAttempted(executionId);

        result = await executeAdminCommercialRefund({
          requestId: request.id,
          executionId,
          amountCents,
          reason,
        });
      } else if (action === 'cancel' && unresolved) {
        result = await cancelAdminCommercialRefund(
          request.id,
          unresolved.execution_id,
          reason
        );
      } else if (unresolved) {
        result = await recoverAdminCommercialRefund(
          request.id,
          unresolved.execution_id
        );
      } else {
        return;
      }

      if (result.execution_status === 'reconciled') {
        setMessage('Refund successfully reconciled.');
      } else if (result.recovery_required) {
        setMessage(
          'Refund unresolved. Recover the existing execution.'
        );
      } else if (result.execution_status === 'failed') {
        setMessage(
          action === 'cancel' && result.ok
            ? 'Prepared refund canceled.'
            : 'Refund ended without successful execution.'
        );
      } else {
        setMessage(result.code ?? 'Refund requires verification.');
      }

      if (result.audit_warning) {
        setMessage(previous => previous + ' Final audit warning.');
      }

      resetForm();

      await onRefresh();
      const refreshed = await loadHistory();

      if (
        activeExecutionId &&
        refreshed &&
        !refreshed.unresolved &&
        refreshed.history.some(item =>
          item.execution_id === activeExecutionId &&
          ['reconciled', 'failed'].includes(item.execution_status)
        )
      ) {
        setAttempted(null);
      }
    } catch {
      setMessage(
        'Outcome uncertain. Review execution history before continuing.'
      );
      await loadHistory();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <View style={styles.panel}>
      <Text style={styles.heading}>Stripe refunds</Text>

      <Text>Original funded credit: {
        balanceAvailable ? money(total) : 'Unavailable'
      }</Text>

      <Text>Recorded funding refunds: {
        balanceAvailable ? money(refunded) : 'Unavailable'
      }</Text>

      <Text style={styles.heading}>Remaining approved credit: {
        balanceAvailable ? money(remaining) : 'Unavailable'
      }</Text>

      <Text style={styles.muted}>
        Processing fees excluded. Wallet availability, disputes
        and Stripe balance are verified before submission.
      </Text>

      {loading || busy ? <ActivityIndicator /> : null}

      {history && (
        <Text style={styles.muted}>
          Environment: {history.stripe_environment ?? 'Not configured'}
          {' · '}
          {history.execution_enabled
            ? 'Execution enabled'
            : 'Execution disabled'}
        </Text>
      )}

      {!!message && (
        <Text selectable style={styles.notice}>{message}</Text>
      )}

      <RefundButton
        label="Refresh refund history"
        disabled={blocked}
        onPress={() => void loadHistory()}
      />

      {unresolved && (
        <View style={styles.section}>
          <Text style={styles.heading}>Unresolved refund execution</Text>
          <Text>{money(unresolved.amount_cents)}</Text>
          <Text>{unresolved.execution_status}</Text>
          <Text selectable>{unresolved.execution_id}</Text>

          {!environmentMatches ? (
            <Text style={styles.notice}>
              Execution environment does not match the server.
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
      )}

      {canExecute && mode === null && (
        <RefundButton
          label="Issue Stripe refund"
          disabled={false}
          onPress={() => {
            resetForm();
            setMode('execute');
          }}
        />
      )}

      {attempted && !unresolved && (
        <Text selectable style={styles.notice}>
          Submission attempted: {attempted}. Verify the recorded
          outcome before initiating another refund.
        </Text>
      )}

      {mode !== null && (
        <View style={styles.section}>
          <Text style={styles.heading}>
            {mode === 'execute'
              ? 'Confirm financial refund'
              : 'Confirm prepared cancellation'}
          </Text>

          {mode === 'execute' && (
            <>
              <Text>Refund amount (USD)</Text>
              <TextInput
                style={styles.input}
                value={amount}
                onChangeText={setAmount}
                editable={!blocked}
                keyboardType="decimal-pad"
                placeholder="0.00"
              />

              <RefundButton
                label="Use remaining approved credit"
                disabled={blocked}
                onPress={() => setAmount((remaining / 100).toFixed(2))}
              />

              <Text style={styles.notice}>
                This issues a Stripe refund and reverses wallet
                credit. Unresolved executions restrict new spending.
              </Text>
            </>
          )}

          <Text>Reason</Text>
          <TextInput
            style={styles.input}
            value={reason}
            onChangeText={setReason}
            editable={!blocked}
            multiline
            maxLength={500}
            placeholder="Reason (5–500 characters)"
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
              blocked ||
              !validReason ||
              (mode === 'execute'
                ? !canExecute ||
                  !validAmount ||
                  confirmation !== 'REFUND'
                : !environmentMatches ||
                  unresolved?.execution_status !== 'prepared' ||
                  confirmation !== 'CANCEL')
            }
            onPress={() => void perform(mode)}
          />

          <RefundButton
            label="Close"
            disabled={blocked}
            onPress={resetForm}
          />
        </View>
      )}

      {history && (
        <View style={styles.section}>
          <Text style={styles.heading}>Recent refund history</Text>

          {history.history.length === 0 && (
            <Text style={styles.muted}>
              No terminal refund executions.
            </Text>
          )}

          {history.history.map(item => (
            <View key={item.execution_id} style={styles.historyRow}>
              <Text style={styles.heading}>
                {money(item.amount_cents)} · {item.execution_status}
              </Text>
              <Text>{item.stripe_environment} · {item.created_at}</Text>
              <Text selectable>{item.execution_id}</Text>
              {item.stripe_refund_id && (
                <Text selectable>{item.stripe_refund_id}</Text>
              )}
            </View>
          ))}
        </View>
      )}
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
      <Text style={styles.heading}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    padding: 16,
    marginTop: 12,
    gap: 12,
  },
  heading: {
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
  section: {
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
