import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLanguage } from '@/lib/i18n';
import { formatCommercialCredit } from '@/lib/commercialFunding';
import {
  createAgentCreditOperationId,
  parseAgentCreditAmount,
  transferCommercialAgentCredit,
} from '@/lib/commercialAgentWallets';
import type {
  AgentCreditDirection,
  AgentCreditTransfer,
  CommercialAgentWalletBalance,
} from '@/lib/commercialAgentWallets';
import {
  readPendingAgentCredit,
  savePendingAgentCredit,
  clearPendingAgentCredit,
} from '@/lib/commercialAgentCreditRecovery';
import { BusinessColors as C, BusinessFonts as F } from './businessTheme';

const copy = {
  en: {
    allocate: 'Allocate credit', reclaim: 'Reclaim credit',
    amount: 'Amount (USD)', operator: 'Operator balance after transfer',
    agent: 'Agent balance after transfer', confirm: 'Confirm transfer',
    cancel: 'Cancel', retry: 'Retry same transfer',
    invalid: 'Enter a valid amount within available credit.',
    success: 'Credit transferred successfully.',
    failed: 'Transfer rejected. Refresh balances and try again.',
    uncertain: 'Transfer not confirmed. Retry the same transfer without changing the amount.',
  },
  ht: {
    allocate: 'Bay kredi', reclaim: 'Reprann kredi',
    amount: 'Montan (USD)', operator: 'Balans operatè apre transfè',
    agent: 'Balans ajan apre transfè', confirm: 'Konfime transfè',
    cancel: 'Anile', retry: 'Eseye menm transfè a ankò',
    invalid: 'Antre yon montan ki valab selon kredi disponib.',
    success: 'Transfè kredi a reyisi.',
    failed: 'Transfè a rejte. Rafrechi balans yo epi eseye ankò.',
    uncertain: 'Transfè a poko konfime. Eseye menm transfè a ankò san chanje montan an.',
  },
  fr: {
    allocate: 'Attribuer du crédit', reclaim: 'Récupérer du crédit',
    amount: 'Montant (USD)', operator: 'Solde opérateur après transfert',
    agent: 'Solde agent après transfert', confirm: 'Confirmer le transfert',
    cancel: 'Annuler', retry: 'Réessayer le même transfert',
    invalid: 'Saisissez un montant valide selon le crédit disponible.',
    success: 'Crédit transféré avec succès.',
    failed: 'Transfert refusé. Actualisez les soldes et réessayez.',
    uncertain: 'Transfert non confirmé. Réessayez le même transfert sans modifier le montant.',
  },
  es: {
    allocate: 'Asignar crédito', reclaim: 'Recuperar crédito',
    amount: 'Importe (USD)', operator: 'Saldo del operador después',
    agent: 'Saldo del agente después', confirm: 'Confirmar transferencia',
    cancel: 'Cancelar', retry: 'Reintentar la misma transferencia',
    invalid: 'Introduce un importe válido según el crédito disponible.',
    success: 'Crédito transferido correctamente.',
    failed: 'Transferencia rechazada. Actualiza los saldos.',
    uncertain: 'Transferencia sin confirmar. Reintenta sin cambiar el importe.',
  },
  pt: {
    allocate: 'Atribuir crédito', reclaim: 'Recuperar crédito',
    amount: 'Valor (USD)', operator: 'Saldo do operador após transferência',
    agent: 'Saldo do agente após transferência', confirm: 'Confirmar transferência',
    cancel: 'Cancelar', retry: 'Repetir a mesma transferência',
    invalid: 'Informe um valor válido dentro do crédito disponível.',
    success: 'Crédito transferido com sucesso.',
    failed: 'Transferência recusada. Atualize os saldos.',
    uncertain: 'Transferência não confirmada. Tente novamente sem alterar o valor.',
  },
};

type Props = {
  accountId: string;
  agentId: string;
  agentStatus: 'active' | 'pending' | 'suspended';
  operatorAvailableCents: number;
  operatorDeficitCents: number;
  balance: CommercialAgentWalletBalance;
  disabled?: boolean;
  onBusyChange: (busy: boolean) => void;
  onComplete: (notice: string) => Promise<void>;
};

export function CommercialAgentCreditTransfer({
  accountId,
  agentId,
  agentStatus,
  operatorAvailableCents,
  operatorDeficitCents,
  balance,
  disabled = false,
  onBusyChange,
  onComplete,
}: Props) {
  const language = useLanguage();
  const locale = language in copy ? language as keyof typeof copy : 'ht';
  const d = copy[locale];

  const [direction, setDirection] = useState<AgentCreditDirection | null>(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef<AgentCreditTransfer | null>(null);
  const inFlight = useRef(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);

  useEffect(() => {
    setRecoveryReady(false);
    setStorageBlocked(false);
    pending.current = null;
    setDirection(null);
    setAmount('');
    setUncertain(false);
    setNotice('');

    try {
      const recovered = readPendingAgentCredit(accountId, agentId);

      if (recovered) {
        pending.current = recovered;
        setDirection(recovered.direction);
        setAmount((recovered.amountCents / 100).toFixed(2));
        setUncertain(true);
        setNotice(d.uncertain);
      }
    } catch {
      setStorageBlocked(true);
      setNotice(d.failed);
    } finally {
      setRecoveryReady(true);
    }
  }, [accountId, agentId]);

  const recoveryBlocked = storageBlocked || !recoveryReady;

  const hasDeficit =
    operatorDeficitCents > 0 || balance.deficit_cents > 0;

  const canAllocate =
    agentStatus === 'active' &&
    operatorAvailableCents > 0 &&
    !hasDeficit;

  const canReclaim =
    agentStatus !== 'pending' &&
    balance.available_cents > 0 &&
    !hasDeficit;

  const cents = parseAgentCreditAmount(amount);
  const limit = direction === 'allocate'
    ? operatorAvailableCents
    : balance.available_cents;

  const valid =
    cents !== null &&
    cents <= limit &&
    (direction === 'allocate' ? canAllocate : canReclaim);

  const delta = valid && cents !== null
    ? (direction === 'allocate' ? cents : -cents)
    : 0;

  const open = (next: AgentCreditDirection) => {
    if (busy || uncertain || disabled || recoveryBlocked) return;
    pending.current = null;
    setDirection(next);
    setAmount('');
    setNotice('');
  };

  const cancel = () => {
    if (busy || uncertain) return;
    pending.current = null;
    setDirection(null);
    setAmount('');
    setNotice('');
  };

  const submit = async () => {
    if (inFlight.current || disabled || recoveryBlocked) return;

    if (!pending.current && (!valid || cents === null || !direction)) {
      setNotice(d.invalid);
      return;
    }

    if (!pending.current) {
      try {
        pending.current = {
          accountId,
          agentId,
          operationId: createAgentCreditOperationId(),
          direction: direction!,
          amountCents: cents!,
        };
      } catch {
        setNotice(d.failed);
        return;
      }
    }

    try {
      savePendingAgentCredit(pending.current);
    } catch {
      setStorageBlocked(true);
      setNotice(d.failed);
      return;
    }

    inFlight.current = true;
    setBusy(true);
    onBusyChange(true);
    setNotice('');

    let confirmed = false;

    try {
      await transferCommercialAgentCredit(pending.current);
      confirmed = true;
    } catch (error) {
      const code = error instanceof Error ? error.message : '';

      const rejected = [
        'INSUFFICIENT_AVAILABLE_CREDIT',
        'OUTSTANDING_WALLET_DEFICIT',
        'COMMERCIAL_ACCESS_DENIED',
        'COMMERCIAL_AGENT_UNAVAILABLE',
        'FINANCIAL_IDEMPOTENCY_CONFLICT',
      ].includes(code);

      if (rejected && !uncertain) {
        try {
          clearPendingAgentCredit(pending.current!);
          pending.current = null;
          setNotice(d.failed);
        } catch {
          setUncertain(true);
          setNotice(d.uncertain);
        }
      } else {
        setUncertain(true);
        setNotice(d.uncertain);
      }
    } finally {
      if (confirmed) {
        try {
          clearPendingAgentCredit(pending.current!);
          pending.current = null;
          setUncertain(false);
          setDirection(null);
          setAmount('');
        } catch {
          setUncertain(true);
          setNotice(d.uncertain);
          confirmed = false;
        }
      }

      inFlight.current = false;
      setBusy(false);

      try {
        if (confirmed) await onComplete(d.success);
      } finally {
        onBusyChange(false);
      }
    }
  };

  return <View style={s.container}>
    {storageBlocked && !direction &&
      <Text accessibilityRole="alert" style={s.muted}>{notice}</Text>
    }
    <View style={s.actions}>
      <Pressable
        accessibilityRole="button"
        disabled={!canAllocate || busy || uncertain || disabled || recoveryBlocked}
        onPress={() => open('allocate')}
        style={[s.button, (!canAllocate || busy || uncertain || disabled || recoveryBlocked) && s.disabled]}
      >
        <Text style={s.buttonText}>{d.allocate}</Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        disabled={!canReclaim || busy || uncertain || disabled || recoveryBlocked}
        onPress={() => open('reclaim')}
        style={[s.outline, (!canReclaim || busy || uncertain || disabled || recoveryBlocked) && s.disabled]}
      >
        <Text style={s.outlineText}>{d.reclaim}</Text>
      </Pressable>
    </View>

    {direction && <View style={s.form}>
      <Text style={s.heading}>
        {direction === 'allocate' ? d.allocate : d.reclaim}
      </Text>

      <Text style={s.muted}>{d.amount}</Text>
      <TextInput
        accessibilityLabel={d.amount}
        value={amount}
        onChangeText={setAmount}
        editable={!busy && !uncertain && !disabled}
        keyboardType="decimal-pad"
        placeholder="0.00"
        style={s.input}
      />

      {valid && !uncertain && <>
        <Text style={s.muted}>{d.operator}</Text>
        <Text style={s.value}>
          {formatCommercialCredit(operatorAvailableCents - delta)}
        </Text>
        <Text style={s.muted}>{d.agent}</Text>
        <Text style={s.value}>
          {formatCommercialCredit(balance.available_cents + delta)}
        </Text>
      </>}

      {!!notice && <Text accessibilityRole="alert" style={s.muted}>
        {notice}
      </Text>}

      <View style={s.actions}>
        <Pressable
          accessibilityRole="button"
          disabled={busy || disabled || recoveryBlocked || (!valid && !uncertain)}
          onPress={() => void submit()}
          style={[s.button, (busy || disabled || recoveryBlocked || (!valid && !uncertain)) && s.disabled]}
        >
          {busy
            ? <ActivityIndicator color={C.white} />
            : <Text style={s.buttonText}>
                {uncertain ? d.retry : d.confirm}
              </Text>}
        </Pressable>

        {!uncertain && <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={cancel}
          style={s.outline}
        >
          <Text style={s.outlineText}>{d.cancel}</Text>
        </Pressable>}
      </View>
    </View>}
  </View>;
}

const s = StyleSheet.create({
  container: { gap: 12, marginTop: 10 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  button: {
    backgroundColor: C.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  buttonText: { color: C.white, fontFamily: F.medium, fontSize: 14 },
  outline: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  outlineText: { color: C.primary, fontFamily: F.medium, fontSize: 14 },
  disabled: { opacity: 0.45 },
  form: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    padding: 16,
    gap: 10,
  },
  heading: { color: C.ink, fontFamily: F.semiBold, fontSize: 16 },
  muted: { color: C.muted, fontFamily: F.regular, fontSize: 14 },
  value: { color: C.ink, fontFamily: F.semiBold, fontSize: 18 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    color: C.ink,
    fontSize: 16,
  },
});
