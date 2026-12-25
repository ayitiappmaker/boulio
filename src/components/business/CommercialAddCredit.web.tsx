import { useEffect, useRef, useState } from 'react';
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
import {
  getCommercialFundingUserId,
  getCommercialFundingStatus,
  getCommercialPendingFunding,
  createCommercialFunding,
  prepareCommercialFunding,
  parseFundingAmount,
  formatCommercialCredit,
} from '@/lib/commercialFunding';

import {
  loadFundingRecovery,
  saveFundingRecovery,
  clearFundingRecovery,
  type FundingRecovery,
} from '@/lib/commercialFundingRecovery';

const key = readExpoPublicEnv(
  'EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY'
);

const stripePromise = (
  key.startsWith('pk_test_') ||
  key.startsWith('pk_live_')
)
  ? loadStripe(key)
  : null;

const translations = {
  en: {
    title: 'Add credit',
    amount: 'Credit amount',
    custom: 'Custom amount ($25–$500)',
    fee: 'Funding fee',
    total: 'Total payment',
    continue: 'Continue to payment',
    pay: 'Add credit',
    cancel: 'Close',
    loading: 'Please wait…',
    error: 'Unable to complete payment. Please try again.',
    pending: 'A funding request is awaiting verification.',
    secure: 'Secure payment powered by Stripe',
    unavailable: 'Payment is currently unavailable.',
    invalid: 'Enter an amount between $25 and $500.',
    confirmed: 'Credit funding confirmed.',
  },
  ht: {
    title: 'Ajoute kredi',
    amount: 'Kantite kredi',
    custom: 'Lòt kantite ($25–$500)',
    fee: 'Frè',
    total: 'Total pou peye',
    continue: 'Kontinye pou peye',
    pay: 'Ajoute kredi',
    cancel: 'Fèmen',
    loading: 'Tanpri tann…',
    error: 'Peman an pa fèt. Tanpri eseye ankò.',
    pending: 'Gen yon demann kredi k ap tann verifikasyon.',
    secure: 'Peman sekirize ak Stripe',
    unavailable: 'Peman pa disponib kounye a.',
    invalid: 'Antre yon kantite ant $25 ak $500.',
    confirmed: 'Kredi a konfime.',
  },
  fr: {
    title: 'Ajouter du crédit',
    amount: 'Montant du crédit',
    custom: 'Autre montant ($25–$500)',
    fee: 'Frais',
    total: 'Total à payer',
    continue: 'Continuer vers le paiement',
    pay: 'Ajouter du crédit',
    cancel: 'Fermer',
    loading: 'Veuillez patienter…',
    error: 'Impossible de terminer le paiement. Réessayez.',
    pending: 'Une demande de crédit est en attente de vérification.',
    secure: 'Paiement sécurisé par Stripe',
    unavailable: 'Paiement actuellement indisponible.',
    invalid: 'Saisissez un montant entre $25 et $500.',
    confirmed: 'Crédit confirmé.',
  },
  es: {
    title: 'Agregar crédito',
    amount: 'Monto del crédito',
    custom: 'Otro monto ($25–$500)',
    fee: 'Comisión',
    total: 'Total a pagar',
    continue: 'Continuar al pago',
    pay: 'Agregar crédito',
    cancel: 'Cerrar',
    loading: 'Espere…',
    error: 'No se pudo completar el pago. Inténtelo de nuevo.',
    pending: 'Hay una solicitud de crédito pendiente de verificación.',
    secure: 'Pago seguro con Stripe',
    unavailable: 'Pago no disponible actualmente.',
    invalid: 'Ingrese un monto entre $25 y $500.',
    confirmed: 'Crédito confirmado.',
  },
  pt: {
    title: 'Adicionar crédito',
    amount: 'Valor do crédito',
    custom: 'Outro valor ($25–$500)',
    fee: 'Taxa',
    total: 'Total a pagar',
    continue: 'Continuar para pagamento',
    pay: 'Adicionar crédito',
    cancel: 'Fechar',
    loading: 'Aguarde…',
    error: 'Não foi possível concluir o pagamento. Tente novamente.',
    pending: 'Há uma solicitação de crédito aguardando verificação.',
    secure: 'Pagamento seguro com Stripe',
    unavailable: 'Pagamento indisponível no momento.',
    invalid: 'Insira um valor entre $25 e $500.',
    confirmed: 'Crédito confirmado.',
  },
};

type Copy = typeof translations.en;

type Props = {
  accountId: string;
  language: string;
  availableCents: number;
  onClose: () => void;
  onRefresh: () => void;
};

const primary: React.CSSProperties = {
  width: '100%',
  padding: '14px',
  background: '#116149',
  color: '#fff',
  border: 0,
  borderRadius: 8,
  fontSize: 15,
  fontWeight: 600,
  cursor: 'pointer',
};

function CardPayment({
  copy,
  cents,
  onSubmitted,
  onBeforeSubmit,
  onSubmissionFinished,
  onSubmissionUncertain,
}: {
  copy: Copy;
  cents: number;
  onSubmitted: () => void;
  onBeforeSubmit: () => void;
  onSubmissionFinished: () => void;
  onSubmissionUncertain: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();

    if (!stripe || !elements || locked.current) return;

    locked.current = true;
    setBusy(true);
    setError('');

    try {
      onBeforeSubmit();

      const result = await stripe.confirmPayment({
        elements,
        redirect: 'if_required',
        confirmParams: {
          return_url:
            window.location.origin + window.location.pathname,
        },
      });

      if (result.error) {
        setError(result.error.message || copy.error);
        onSubmissionUncertain();
      } else if (
        result.paymentIntent?.status === 'succeeded' ||
        result.paymentIntent?.status === 'processing'
      ) {
        onSubmitted();
      } else {
        setError(copy.error);
        onSubmissionUncertain();
      }
    } catch {
      setError(copy.error);
      onSubmissionUncertain();
    } finally {
      locked.current = false;
      setBusy(false);
      onSubmissionFinished();
    }
  }

  return (
    <form onSubmit={submit}>
      <PaymentElement />
      {error && (
        <p role="alert" style={{ color: '#B42318' }}>
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={!stripe || !elements || busy}
        style={{
          ...primary,
          marginTop: 20,
          opacity: busy || !stripe ? 0.6 : 1,
        }}
      >
        {busy
          ? copy.loading
          : `${copy.pay} ${formatCommercialCredit(cents)}`}
      </button>
    </form>
  );
}

export function CommercialAddCredit({
  accountId,
  language,
  availableCents,
  onClose,
  onRefresh,
}: Props) {
  const copy =
    translations[language as keyof typeof translations] ??
    translations.ht;

  const [amount, setAmount] = useState('100');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const request = useRef<FundingRecovery | null>(null);
  const identity = useRef<string | null>(null);
  const [recovering, setRecovering] = useState(true);
  const [recoveryLocked, setRecoveryLocked] = useState(false);
  const [paymentBusy, setPaymentBusy] = useState(false);

  const locked = useRef(false);

  const cents = parseFundingAmount(amount);

  function persist(record: FundingRecovery) {
    if (!identity.current) {
      throw new Error('FUNDING_AUTH_REQUIRED');
    }

    saveFundingRecovery(identity.current, accountId, record);
    request.current = record;
    setRecoveryLocked(true);
  }

  useEffect(() => {
    let active = true;

    async function recover() {
      try {
        const userId = await getCommercialFundingUserId();
        if (!active) return;

        identity.current = userId;

        let saved = loadFundingRecovery(userId, accountId);

        if (!saved) {
          const existing = await getCommercialPendingFunding(
            accountId
          );

          if (!active) return;

          if (!existing) return;

          saved = {
            requestId: existing.request_id,
            fundingId: existing.funding_id,
            cents: existing.credit_cents,
            submissionStarted: existing.payment_bound,
          };

          saveFundingRecovery(userId, accountId, saved);
        }

        request.current = saved;
        setRecoveryLocked(true);
        setAmount(String(saved.cents / 100));

        if (!saved.fundingId) return;

        const status = await getCommercialFundingStatus(
          accountId,
          saved.fundingId
        );

        if (!active) return;

        if (status.credit_cents !== saved.cents) {
          throw new Error('FUNDING_AMOUNT_MISMATCH');
        }

        if (status.status === 'credited') {
          clearFundingRecovery(userId, accountId);
          request.current = null;
          setConfirmed(true);
          onRefresh();
        } else if (status.status === 'canceled') {
          clearFundingRecovery(userId, accountId);
          request.current = null;
          setRecoveryLocked(false);
        } else if (saved.submissionStarted) {
          setPending(true);
        }
      } catch {
        if (active) {
          identity.current = null;
          setRecoveryLocked(true);
          setError(copy.error);
        }
      } finally {
        if (active) setRecovering(false);
      }
    }

    void recover();

    return () => {
      active = false;
    };
  }, [accountId, onRefresh, copy.error]);

  useEffect(() => {
    if (!pending) return;

    let active = true;
    let checking = false;

    async function checkStatus() {
      const saved = request.current;
      const userId = identity.current;

      if (
        !active ||
        checking ||
        locked.current ||
        !saved?.fundingId ||
        !userId
      ) return;

      checking = true;

      try {
        const status = await getCommercialFundingStatus(
          accountId,
          saved.fundingId
        );

        if (!active) return;

        if (locked.current) return;

        if (status.credit_cents !== saved.cents) {
          throw new Error('FUNDING_AMOUNT_MISMATCH');
        }

        if (status.status === 'credited') {
          clearFundingRecovery(userId, accountId);
          request.current = null;
          setPending(false);
          setConfirmed(true);
          setError('');
          onRefresh();
        } else if (status.status === 'canceled') {
          clearFundingRecovery(userId, accountId);
          request.current = null;
          setPending(false);
          setRecoveryLocked(false);
        }
      } catch {
        // Preserve the unresolved request for subsequent recovery.
      } finally {
        checking = false;
      }
    }

    void checkStatus();
    const timer = window.setInterval(checkStatus, 3000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pending, accountId, onRefresh]);

  async function recoverPayment() {
    const saved = request.current;


    if (
      locked.current ||
      paymentBusy ||
      !identity.current ||
      !saved?.fundingId
    ) return;

    locked.current = true;
    setBusy(true);
    setError('');

    try {
      const status = await getCommercialFundingStatus(
        accountId,
        saved.fundingId
      );

      if (status.credit_cents !== saved.cents) {
        throw new Error('FUNDING_AMOUNT_MISMATCH');
      }

      if (status.status === 'credited') {
        clearFundingRecovery(identity.current, accountId);
        request.current = null;
        setPending(false);
        setConfirmed(true);
        onRefresh();
        return;
      }

      if (status.status === 'canceled') {
        clearFundingRecovery(identity.current, accountId);
        request.current = null;
        setPending(false);
        setRecoveryLocked(false);
        return;
      }

      const payment = await prepareCommercialFunding(
        saved.fundingId,
        saved.cents
      );

      if (payment.code === 'FUNDING_ALREADY_CREDITED') {
        clearFundingRecovery(identity.current, accountId);
        request.current = null;
        setPending(false);
        setConfirmed(true);
        onRefresh();
      } else if (
        payment.code === 'FUNDING_PAYMENT_PROCESSING'
      ) {
        setPending(true);
      } else if (payment.client_secret) {
        persist({
          ...saved,
          submissionStarted: false,
        });

        setClientSecret(payment.client_secret);
        setPending(false);
      } else {
        setError(copy.error);
      }
    } catch {
      setError(copy.error);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function prepare() {
    if (
      locked.current ||
      !stripePromise ||
      recovering ||
      !identity.current ||
      pending ||
      confirmed
    ) return;

    if (cents === null) {
      setError(copy.invalid);
      return;
    }

    locked.current = true;
    setBusy(true);
    setError('');

    try {
      const saved = loadFundingRecovery(
        identity.current,
        accountId
      );

      if (saved) request.current = saved;

      if (!request.current) {
        persist({
          requestId: crypto.randomUUID(),
          fundingId: null,
          cents,
          submissionStarted: false,
        });
      }

      let current = request.current!;

      if (current.cents !== cents) {
        throw new Error('FUNDING_AMOUNT_MISMATCH');
      }

      if (current.submissionStarted) {
        setPending(true);
        return;
      }

      if (!current.fundingId) {
        const fundingId = await createCommercialFunding(
          accountId,
          current.requestId,
          current.cents
        );

        current = { ...current, fundingId };
        persist(current);
      }

      const payment = await prepareCommercialFunding(
        current.fundingId!,
        current.cents
      );

      if (payment.code === 'FUNDING_ALREADY_CREDITED') {
        clearFundingRecovery(identity.current, accountId);
        request.current = null;
        setConfirmed(true);
        onRefresh();
      } else if (payment.code === 'FUNDING_PAYMENT_PROCESSING') {
        persist({ ...current, submissionStarted: true });
        setPending(true);
      } else if (payment.client_secret) {
        setClientSecret(payment.client_secret);
      } else {
        setError(copy.error);
      }
    } catch {
      setError(copy.error);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(15,23,42,0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        boxSizing: 'border-box',
        overflowY: 'auto',
      }}
    >
      <div
        style={{
          background: '#fff',
          borderRadius: 16,
          width: '100%',
          maxWidth: 480,
          maxHeight: '100%',
          minHeight: 0,
          flexShrink: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          padding: 24,
          color: '#172B24',
          fontFamily: 'system-ui, sans-serif',
          boxSizing: 'border-box',
        }}
      >
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <h2 style={{ margin: 0 }}>{copy.title}</h2>
          <button
            type="button"
            disabled={busy || paymentBusy || recovering}
            onClick={onClose}
            aria-label={copy.cancel}
            style={{
              background: 'transparent',
              border: 0,
              fontSize: 24,
              cursor: 'pointer',
            }}
          >
            ×
          </button>
        </div>

        <div style={{
          background: '#EDF6F1',
          padding: 16,
          borderRadius: 10,
          margin: '18px 0',
          fontSize: 24,
          fontWeight: 600,
          color: '#116149',
        }}>
          {formatCommercialCredit(availableCents)} USD
        </div>

        {!stripePromise ? (
          <p role="alert">{copy.unavailable}</p>
        ) : confirmed ? (
          <p role="status">{copy.confirmed}</p>
        ) : pending ? (
          <>
            <div style={{
              background: '#F6F8F7',
              border: '1px solid #DDE5E1',
              borderRadius: 10,
              padding: 16,
              marginBottom: 16,
            }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 12,
              }}>
                <span>{copy.amount}</span>
                <strong>
                  {formatCommercialCredit(
                    request.current?.cents ?? 0
                  )}
                </strong>
              </div>

              <p role="status" style={{
                marginBottom: 0,
                lineHeight: 1.5,
              }}>
                {copy.pending}
              </p>
            </div>

            {error && (
              <p role="alert" style={{ color: '#B42318' }}>
                {error}
              </p>
            )}

            <button
              type="button"
              disabled={busy || paymentBusy}
              onClick={recoverPayment}
              style={{
                ...primary,
                opacity: busy || paymentBusy ? 0.6 : 1,
              }}
            >
              {busy ? copy.loading : ({
                en: 'Check payment status',
                ht: 'Verifye estati peman an',
                fr: 'Vérifier le paiement',
                es: 'Verificar el pago',
                pt: 'Verificar pagamento',
              }[language] || 'Verifye estati peman an')}
            </button>
          </>
        ) : (
          <>
            <label>{copy.amount}</label>

            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: 8,
              margin: '12px 0',
            }}>
              {[25, 50, 100, 250].map(value => (
                <button
                  key={value}
                  type="button"
                  disabled={busy || recovering || recoveryLocked || !!clientSecret}
                  onClick={() => setAmount(String(value))}
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    border: `1px solid ${
                      amount === String(value)
                        ? '#116149'
                        : '#D5DED9'
                    }`,
                    background:
                      amount === String(value)
                        ? '#EDF6F1'
                        : '#fff',
                    color: '#116149',
                    cursor: 'pointer',
                  }}
                >
                  ${value}
                </button>
              ))}
            </div>

            <input
              aria-label={copy.custom}
              placeholder={copy.custom}
              inputMode="decimal"
              value={amount}
              disabled={busy || recovering || recoveryLocked || !!clientSecret}
              onChange={event => setAmount(event.target.value)}
              style={{
                width: '100%',
                padding: 12,
                border: '1px solid #D5DED9',
                borderRadius: 8,
                boxSizing: 'border-box',
                fontSize: 16,
              }}
            />

            <div style={{
              margin: '20px 0',
              borderTop: '1px solid #E5E7EB',
              paddingTop: 12,
            }}>
              {[
                [copy.amount, formatCommercialCredit(cents ?? 0)],
                [copy.fee, '$0.00'],
                [copy.total, formatCommercialCredit(cents ?? 0)],
              ].map(([label, value]) => (
                <div key={label} style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '5px 0',
                }}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              ))}
            </div>

            {error && (
              <p role="alert" style={{ color: '#B42318' }}>
                {error}
              </p>
            )}

            {clientSecret && cents !== null ? (
              <Elements
                stripe={stripePromise}
                options={{
                  clientSecret,
                  locale:
                    language === 'fr' ? 'fr' :
                    language === 'es' ? 'es' :
                    language === 'pt' ? 'pt' : 'en',
                  appearance: {
                    theme: 'stripe',
                    variables: {
                      colorPrimary: '#116149',
                      borderRadius: '8px',
                    },
                  },
                }}
              >
                <CardPayment
                  copy={copy}
                  cents={cents}
                  onBeforeSubmit={() => {
                    const saved = request.current;

                    if (
                      !saved?.fundingId ||
                      saved.submissionStarted
                    ) {
                      throw new Error('FUNDING_SUBMISSION_BLOCKED');
                    }

                    persist({
                      ...saved,
                      submissionStarted: true,
                    });

                    setPaymentBusy(true);
                  }}
                  onSubmissionFinished={() => {
                    setPaymentBusy(false);
                  }}
                  onSubmissionUncertain={() => {
                    setClientSecret('');
                    setPending(true);
                  }}
                  onSubmitted={() => {
                    setClientSecret('');
                    setPending(true);
                  }}
                />
              </Elements>
            ) : (
              <button
                type="button"
                disabled={busy || recovering || !identity.current || cents === null}
                onClick={prepare}
                style={{
                  ...primary,
                  opacity: busy || cents === null ? 0.6 : 1,
                }}
              >
                {busy ? copy.loading : copy.continue}
              </button>
            )}
          </>
        )}

        <p style={{
          textAlign: 'center',
          fontSize: 12,
          color: '#64748B',
          marginTop: 18,
        }}>
          {copy.secure}
        </p>
      </div>
    </div>
  );
}
