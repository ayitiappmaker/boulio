const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function errorResponse(status: number, code: string, message: string) {
  return jsonResponse(status, {
    ok: false,
    code,
    message,
  });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  if (request.method !== 'POST') {
    return errorResponse(
      405, 'METHOD_NOT_ALLOWED', 'Use POST.'
    );
  }

  const baseUrl = Deno.env.get('SUPABASE_URL')
    ?.trim().replace(/\/+$/, '');

  const serviceRoleKey =
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();

  if (!baseUrl || !serviceRoleKey) {
    return errorResponse(
      503, 'SERVICE_UNAVAILABLE',
      'Registration is temporarily unavailable.'
    );
  }

  const authorization = request.headers.get('Authorization');
  const accessToken = authorization
    ?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();

  if (!accessToken) {
    return errorResponse(
      401, 'AUTHENTICATION_REQUIRED',
      'Sign in before registering a business.'
    );
  }

  try {
    const authResponse = await fetch(
      `${baseUrl}/auth/v1/user`,
      {
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(10000),
      }
    );

    if (!authResponse.ok) {
      if (authResponse.status === 401 ||
          authResponse.status === 403) {
        return errorResponse(
          401, 'INVALID_SESSION',
          'Please sign in again.'
        );
      }

      return errorResponse(
        503, 'AUTHENTICATION_UNAVAILABLE',
        'Authentication is temporarily unavailable.'
      );
    }

    const user = await authResponse.json();

    if (typeof user?.id !== 'string' ||
        !uuidPattern.test(user.id)) {
      return errorResponse(
        401, 'INVALID_SESSION',
        'Please sign in again.'
      );
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return errorResponse(
        400, 'INVALID_REQUEST', 'Invalid JSON request.'
      );
    }

    if (!body || typeof body !== 'object' ||
        Array.isArray(body)) {
      return errorResponse(
        400, 'INVALID_REQUEST', 'Invalid registration request.'
      );
    }

    const allowedFields = new Set([
      'request_id',
      'account_type',
      'business_name',
      'contact_email',
      'contact_phone',
      'business_address',
      'city',
      'state',
      'postal_code',
    ]);

    if (Object.keys(body).some(
      (key) => !allowedFields.has(key)
    )) {
      return errorResponse(
        400, 'INVALID_FIELDS',
        'Unsupported registration fields.'
      );
    }

    if (typeof body.request_id !== 'string' ||
        !uuidPattern.test(body.request_id)) {
      return errorResponse(
        400, 'INVALID_REQUEST_ID',
        'A valid registration request ID is required.'
      );
    }

    if (!['retailer', 'operator'].includes(
      body.account_type
    )) {
      return errorResponse(
        400, 'INVALID_ACCOUNT_TYPE',
        'Choose retailer or operator.'
      );
    }

    const requiredFields = {
      business_name: 200,
      contact_email: 254,
    };

    const optionalFields = {
      contact_phone: 40,
      business_address: 300,
      city: 100,
      state: 100,
      postal_code: 20,
    };

    for (const [field, limit] of Object.entries(requiredFields)) {
      const value = body[field];

      if (typeof value !== 'string' ||
          !value.trim() ||
          value.trim().length > limit) {
        return errorResponse(
          400, 'INVALID_CONTACT_INFORMATION',
          `Invalid ${field}.`
        );
      }
    }

    for (const [field, limit] of Object.entries(optionalFields)) {
      const value = body[field];

      if (value !== null && value !== undefined &&
          (typeof value !== 'string' ||
           value.trim().length > limit)) {
        return errorResponse(
          400, 'INVALID_CONTACT_INFORMATION',
          `Invalid ${field}.`
        );
      }
    }

    const rpcResponse = await fetch(
      `${baseUrl}/rest/v1/rpc/register_commercial_account`,
      {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          p_user_id: user.id,
          p_request_id: body.request_id,
          p_account_type: body.account_type,
          p_business_name: body.business_name,
          p_contact_email: body.contact_email,
          p_contact_phone: body.contact_phone ?? null,
          p_business_address: body.business_address ?? null,
          p_city: body.city ?? null,
          p_state: body.state ?? null,
          p_postal_code: body.postal_code ?? null,
        }),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!rpcResponse.ok) {
      const error = await rpcResponse.json().catch(() => null);

      if (error?.code === '22023') {
        if (error.message === 'Registration request conflict') {
          return errorResponse(
            409, 'REGISTRATION_CONFLICT',
            'This registration request ID is already in use.'
          );
        }

        return errorResponse(
          400, 'INVALID_REGISTRATION',
          'Check your business registration information.'
        );
      }

      return errorResponse(
        503, 'REGISTRATION_UNAVAILABLE',
        'Registration could not be completed. Retry using the same request ID.'
      );
    }

    const accountId = await rpcResponse.json();

    if (typeof accountId !== 'string' ||
        !uuidPattern.test(accountId)) {
      return errorResponse(
        503, 'REGISTRATION_UNCONFIRMED',
        'Retry using the same registration request ID.'
      );
    }

    return jsonResponse(200, {
      ok: true,
      code: 'REGISTRATION_ACCEPTED',
      account_id: accountId,
      message: 'Business registration received.',
    });

  } catch {
    return errorResponse(
      503, 'SERVICE_UNAVAILABLE',
      'Registration is temporarily unavailable. Retry using the same request ID.'
    );
  }
});
