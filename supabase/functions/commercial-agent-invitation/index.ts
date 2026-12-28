import nodemailer from 'npm:nodemailer@6.10.1';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

function hex(bytes: Uint8Array) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
async function digest(token: string) { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))); }

type Delivery = { status: 'accepted' | 'failed' | 'unknown'; category?: string; attempts: number };

function smtpFailure(error: unknown): { status: 'failed' | 'unknown'; category: string; retry: boolean } {
  const e = error as { code?: string; command?: string; message?: string };
  if (e?.code === 'EAUTH') return { status: 'failed', category: 'authentication', retry: false };
  if (e?.command === 'CONN' && ['ETIMEDOUT', 'ESOCKET', 'ECONNECTION'].includes(e?.code ?? '')) {
    if (/cert|tls|ssl/i.test(e?.message ?? '')) return { status: 'failed', category: 'tls', retry: false };
    return { status: 'failed', category: e.code === 'ETIMEDOUT' ? 'timeout' : 'connection', retry: true };
  }
  return { status: 'unknown', category: 'delivery_unknown', retry: false };
}

async function sendInvitation(email: string, name: string, token: string): Promise<Delivery> {
  const host = Deno.env.get('COMMERCIAL_INVITE_SMTP_HOST')?.trim();
  const port = Number(Deno.env.get('COMMERCIAL_INVITE_SMTP_PORT'));
  const mode = Deno.env.get('COMMERCIAL_INVITE_SMTP_MODE');
  const user = Deno.env.get('COMMERCIAL_INVITE_SMTP_USER')?.trim();
  const password = Deno.env.get('COMMERCIAL_INVITE_SMTP_PASSWORD');
  const sender = Deno.env.get('COMMERCIAL_INVITE_SMTP_SENDER')?.trim();
  const origin = Deno.env.get('COMMERCIAL_INVITE_WEB_ORIGIN')?.trim();
  const local = origin === 'http://localhost:8082' && host === 'boulio-sandbox-mailpit';
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !sender ||
      !origin || (origin !== 'https://app.boulio.app' && !local) ||
      !['implicit', 'starttls', 'local-plain'].includes(mode ?? '') ||
      (mode === 'local-plain' && !local) || (mode !== 'local-plain' && (!user || !password))) {
    return { status: 'failed', category: 'configuration', attempts: 0 };
  }
  const link = `${origin}/business/invite#token=${token}`;
  for (let attempts = 1; attempts <= 2; attempts++) {
    const transport = nodemailer.createTransport({
      host, port, secure: mode === 'implicit', requireTLS: mode === 'starttls',
      tls: { rejectUnauthorized: true, servername: host },
      auth: mode === 'local-plain' ? undefined : { user, pass: password },
      connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
    });
    try {
      const result = await transport.sendMail({
        from: sender, to: email, subject: 'Boulio — envitasyon ajan',
        text: `Bonjou ${name},\n\nOu resevwa yon envitasyon pou vin ajan. Louvri lyen sa a pou kreye oswa itilize kont pa ou:\n${link}\n\nEnvitasyon an ekspire nan 7 jou.\n`,
      });
      if (result.accepted.length !== 1 || result.rejected.length) {
        return { status: 'failed', category: 'recipient_rejected', attempts };
      }
      return { status: 'accepted', attempts };
    } catch (error) {
      const failure = smtpFailure(error);
      if (!failure.retry || attempts === 2) return { status: failure.status, category: failure.category, attempts };
    } finally { transport.close(); }
  }
  return { status: 'unknown', category: 'delivery_unknown', attempts: 2 };
}

async function rpc(base: string, key: string, name: string, body: unknown) {
  return fetch(`${base}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return json(405, { ok: false, code: 'METHOD_NOT_ALLOWED' });
  const base = Deno.env.get('SUPABASE_URL')?.replace(/\/+$/, '');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!base || !key) return json(503, { ok: false, code: 'SERVICE_UNAVAILABLE' });
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return json(401, { ok: false, code: 'AUTHENTICATION_REQUIRED' });
  try {
    const auth = await fetch(`${base}/auth/v1/user`, {
      headers: { apikey: key, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
    });
    if (!auth.ok) return json(auth.status === 401 || auth.status === 403 ? 401 : 503, { ok: false, code: 'INVALID_SESSION' });
    const user = await auth.json();
    if (!uuid.test(user?.id ?? '')) return json(401, { ok: false, code: 'INVALID_SESSION' });
    let body: Record<string, unknown>;
    try { body = await request.json(); } catch { return json(400, { ok: false, code: 'INVALID_REQUEST' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { ok: false, code: 'INVALID_REQUEST' });

    if (body.action === 'create') {
      const country = body.country === undefined ? 'US' : body.country;
      if (typeof country !== 'string' ||
          !['US', 'HT', 'DO', 'BR', 'CL', 'CA'].includes(country)) {
        return json(400, { ok: false, code: 'INVALID_AGENT_COUNTRY' });
      }
      if (Object.keys(body).some(k => !['action','account_id','email','name','country'].includes(k)) ||
          typeof body.account_id !== 'string' || !uuid.test(body.account_id) ||
          typeof body.email !== 'string' || !emailPattern.test(body.email.trim()) || body.email.length > 254 ||
          typeof body.name !== 'string' || !body.name.trim() || body.name.length > 120) {
        return json(400, { ok: false, code: 'INVALID_INVITATION' });
      }
      const random = new Uint8Array(32); crypto.getRandomValues(random);
      const invitationToken = hex(random);
      const tokenDigest = await digest(invitationToken);
      const created = await rpc(base, key, 'commercial_create_agent_invitation', {
        p_owner_id: user.id, p_account_id: body.account_id, p_email: body.email, p_name: body.name,
        p_token_digest: tokenDigest,
        p_country: country,
      });
      if (!created.ok) return json(created.status === 403 ? 403 : created.status === 409 ? 409 : 400, { ok: false, code: 'INVITATION_UNAVAILABLE' });
      const invitationId = await created.json();
      const delivery = await sendInvitation(body.email.trim().toLowerCase(), body.name.trim(), invitationToken);
      const state = delivery.status === 'accepted' ? 'sent' : delivery.status === 'unknown' ? 'unknown' : 'failed';
      const recorded = await rpc(base, key, 'commercial_set_agent_invitation_delivery', { p_invitation_id: invitationId, p_status: state });
      if (!recorded.ok) return json(503, { ok: false, code: 'DELIVERY_STATE_UNKNOWN' });
      return json(delivery.status === 'accepted' ? 200 : 503, {
        ok: delivery.status === 'accepted', delivery: delivery.status === 'accepted' ? 'smtp_accepted' : delivery.status === 'unknown' ? 'delivery_unknown' : 'failed',
        category: delivery.category ?? null,
      });
    }
    if (body.action === 'accept') {
      if (Object.keys(body).some(k => !['action','token'].includes(k)) || typeof body.token !== 'string' || !/^[0-9a-f]{64}$/.test(body.token)) {
        return json(400, { ok: false, code: 'INVALID_INVITATION' });
      }
      const accepted = await rpc(base, key, 'commercial_accept_agent_invitation', {
        p_user_id: user.id, p_token_digest: await digest(body.token),
      });
      if (!accepted.ok) return json(403, { ok: false, code: 'INVITATION_UNAVAILABLE' });
      return json(200, { ok: true, account_id: await accepted.json(), status: 'pending' });
    }
    return json(400, { ok: false, code: 'INVALID_ACTION' });
  } catch {
    return json(503, { ok: false, code: 'SERVICE_UNAVAILABLE' });
  }
});
