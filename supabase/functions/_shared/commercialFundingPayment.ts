import { stripeKeyMatchesExpectedMode } from './paymentIntegrity.ts';

type FundingPaymentInput = {
  baseUrl: string;
  serviceRoleKey: string;
  stripeSecretKey: string;
  environment: 'test' | 'live';
  fundingId: string;
  userId: string;
};

type FundingRow = {
  id: string;
  account_id: string;
  created_by: string;
  credit_cents: number;
  fee_cents: number;
  total_cents: number;
  currency: string;
  status: string;
  stripe_environment: string;
  stripe_payment_intent_id: string | null;
  created_at: string;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function prepareCommercialFundingPayment(
  input: FundingPaymentInput
) {
  const fail = (httpStatus: number, code: string) => ({
    httpStatus,
    body: { ok: false, code },
  });

  if (
    (
      input.environment !== 'test' &&
      input.environment !== 'live'
    ) ||
    !stripeKeyMatchesExpectedMode(
      input.stripeSecretKey,
      input.environment === 'live'
    )
  ) {
    return fail(403, 'COMMERCIAL_FUNDING_NOT_ENABLED');
  }

  if (
    !UUID_PATTERN.test(input.fundingId) ||
    !UUID_PATTERN.test(input.userId)
  ) {
    return fail(400, 'INVALID_FUNDING_REQUEST');
  }

  const baseUrl = input.baseUrl.replace(/\/$/, '');

  const headers = {
    apikey: input.serviceRoleKey,
    Authorization: `Bearer ${input.serviceRoleKey}`,
    'Content-Type': 'application/json',
  };

  const authorizePayment = async () => {
    const response = await fetch(
      `${baseUrl}/rest/v1/rpc/commercial_funding_payment_authorized`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          p_environment: input.environment,
        }),
      }
    );

    if (!response.ok) {
      return fail(503, 'FUNDING_AUTHORIZATION_UNAVAILABLE');
    }

    const authorized = await response.json();

    if (authorized === true) return null;

    if (authorized === false) {
      return fail(403, 'COMMERCIAL_FUNDING_NOT_ENABLED');
    }

    return fail(503, 'FUNDING_AUTHORIZATION_UNAVAILABLE');
  };

  try {
    const query = new URLSearchParams({
      id: `eq.${input.fundingId}`,
      created_by: `eq.${input.userId}`,
      select: [
        'id',
        'account_id',
        'created_by',
        'credit_cents',
        'fee_cents',
        'total_cents',
        'currency',
        'status',
        'stripe_environment',
        'stripe_payment_intent_id',
        'created_at',
      ].join(','),
      limit: '1',
    });

    const response = await fetch(
      `${baseUrl}/rest/v1/commercial_credit_fundings?${query}`,
      { headers }
    );

    if (!response.ok) {
      return fail(503, 'FUNDING_LOOKUP_UNAVAILABLE');
    }

    const rows = await response.json() as FundingRow[];
    const funding = rows[0];

    if (!funding) {
      return fail(403, 'FUNDING_ACCESS_DENIED');
    }

    if (
      funding.stripe_environment !== input.environment ||
      funding.currency !== 'USD' ||
      funding.fee_cents !== 0 ||
      funding.total_cents !== funding.credit_cents ||
      !Number.isSafeInteger(funding.total_cents) ||
      funding.total_cents <= 0
    ) {
      return fail(409, 'INVALID_FUNDING_RECORD');
    }

    const membershipQuery = new URLSearchParams({
      account_id: `eq.${funding.account_id}`,
      user_id: `eq.${input.userId}`,
      role: 'eq.owner',
      status: 'eq.active',
      select: 'id',
      limit: '1',
    });

    const accountQuery = new URLSearchParams({
      id: `eq.${funding.account_id}`,
      status: 'eq.active',
      select: 'id',
      limit: '1',
    });

    const [membershipResponse, accountResponse] =
      await Promise.all([
        fetch(
          `${baseUrl}/rest/v1/commercial_memberships?${membershipQuery}`,
          { headers }
        ),
        fetch(
          `${baseUrl}/rest/v1/commercial_accounts?${accountQuery}`,
          { headers }
        ),
      ]);

    if (!membershipResponse.ok || !accountResponse.ok) {
      return fail(503, 'FUNDING_AUTHORIZATION_UNAVAILABLE');
    }

    const memberships = await membershipResponse.json();
    const accounts = await accountResponse.json();

    if (memberships.length !== 1 || accounts.length !== 1) {
      return fail(403, 'COMMERCIAL_OWNER_REQUIRED');
    }

    if (funding.status === 'credited') {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          code: 'FUNDING_ALREADY_CREDITED',
        },
      };
    }

    if (funding.status !== 'pending') {
      return fail(409, 'FUNDING_NOT_PENDING');
    }

    const stripeHeaders = {
      Authorization: `Bearer ${input.stripeSecretKey}`,
    };

    let stripeResponse: Response;

    if (funding.stripe_payment_intent_id) {
      stripeResponse = await fetch(
        'https://api.stripe.com/v1/payment_intents/' +
          encodeURIComponent(funding.stripe_payment_intent_id),
        { headers: stripeHeaders }
      );
    } else {
      const createdAt = Date.parse(funding.created_at);
      const age = Date.now() - createdAt;

      // Fail closed before Stripe's idempotency retention
      // window can expire for an unbound funding request.
      if (
        !Number.isFinite(age) ||
        age < 0 ||
        age >= 23 * 60 * 60 * 1000
      ) {
        return fail(409, 'FUNDING_RECONCILIATION_REQUIRED');
      }

      const authorization = await authorizePayment();

      if (authorization) return authorization;

      const params = new URLSearchParams({
        amount: String(funding.total_cents),
        currency: 'usd',
        'payment_method_types[]': 'card',
        'metadata[target_type]': 'commercial_funding',
        'metadata[target_id]': funding.id,
        'metadata[account_id]': funding.account_id,
        'metadata[user_id]': funding.created_by,
        'metadata[environment]': input.environment,
      });

      stripeResponse = await fetch(
        'https://api.stripe.com/v1/payment_intents',
        {
          method: 'POST',
          headers: {
            ...stripeHeaders,
            'Content-Type':
              'application/x-www-form-urlencoded',
            'Idempotency-Key':
              `commercial-funding-v1-${funding.id}`,
          },
          body: params.toString(),
        }
      );
    }

    if (!stripeResponse.ok) {
      return fail(503, 'STRIPE_PAYMENT_UNAVAILABLE');
    }

    const intent = await stripeResponse.json();

    if (
      typeof intent.id !== 'string' ||
      !/^pi_[A-Za-z0-9]+$/.test(intent.id) ||
      (
        funding.stripe_payment_intent_id &&
        intent.id !== funding.stripe_payment_intent_id
      ) ||
      intent.livemode !== (input.environment === 'live') ||
      intent.amount !== funding.total_cents ||
      intent.currency !== 'usd' ||
      intent.metadata?.target_type !== 'commercial_funding' ||
      intent.metadata?.target_id !== funding.id ||
      intent.metadata?.account_id !== funding.account_id ||
      intent.metadata?.user_id !== funding.created_by ||
      intent.metadata?.environment !== input.environment
    ) {
      return fail(409, 'FUNDING_PAYMENT_MISMATCH');
    }

    const binding = await fetch(
      `${baseUrl}/rest/v1/rpc/commercial_bind_funding_intent`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          p_funding_id: funding.id,
          p_user_id: input.userId,
          p_payment_intent_id: intent.id,
        }),
      }
    );

    if (!binding.ok) {
      return fail(503, 'FUNDING_BINDING_UNAVAILABLE');
    }

    if (
      intent.status === 'succeeded' ||
      intent.status === 'processing'
    ) {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          code: 'FUNDING_PAYMENT_PROCESSING',
          payment_intent_id: intent.id,
        },
      };
    }

    if (
      ![
        'requires_payment_method',
        'requires_confirmation',
        'requires_action',
      ].includes(intent.status) ||
      typeof intent.client_secret !== 'string' ||
      !intent.client_secret.startsWith(`${intent.id}_secret_`)
    ) {
      return fail(409, 'FUNDING_PAYMENT_NOT_AVAILABLE');
    }

    const authorization = await authorizePayment();

    if (authorization) return authorization;

    return {
      httpStatus: 200,
      body: {
        ok: true,
        code: 'FUNDING_PAYMENT_READY',
        payment_intent_id: intent.id,
        client_secret: intent.client_secret,
        credit_cents: funding.credit_cents,
        fee_cents: funding.fee_cents,
        total_cents: funding.total_cents,
        currency: 'USD',
      },
    };
  } catch {
    return fail(503, 'COMMERCIAL_PAYMENT_UNAVAILABLE');
  }
}
