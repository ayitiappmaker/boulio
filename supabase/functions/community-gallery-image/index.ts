declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};

const headers = {
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'apikey, authorization',
};

function empty(status: number) {
  return new Response(null, { status, headers });
}

export async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return empty(204);
  if (req.method !== 'GET') return empty(405);

  const imageId = new URL(req.url).pathname.split('/').pop();

  if (
    !imageId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(imageId)
  ) {
    return empty(404);
  }

  const base = Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!base || !key) return empty(503);

  try {
    const response = await fetch(
      `${base}/rest/v1/rpc/community_get_public_gallery_image`,
      {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          p_image_id: imageId,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!response.ok) return empty(503);

    const rows = await response.json();

    if (!Array.isArray(rows) || rows.length === 0) {
      return empty(404);
    }

    const image = rows[0];

    if (
      image.content_type !== 'image/jpeg' ||
      typeof image.image_data !== 'string' ||
      image.image_data.length > 512002 ||
      !/^\\x(?:[0-9a-fA-F]{2})+$/.test(image.image_data)
    ) {
      return empty(404);
    }

    const hex = image.image_data.slice(2);
    const bytes = new Uint8Array(hex.length / 2);

    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }

    if (
      bytes.length < 4 ||
      bytes[0] !== 0xff ||
      bytes[1] !== 0xd8 ||
      bytes[bytes.length - 2] !== 0xff ||
      bytes[bytes.length - 1] !== 0xd9
    ) {
      return empty(404);
    }

    return new Response(bytes, {
      status: 200,
      headers: {
        ...headers,
        'Content-Type': 'image/jpeg',
        'Content-Length': String(bytes.length),
      },
    });
  } catch {
    return empty(503);
  }
}

if ((import.meta as ImportMeta & { main?: boolean }).main) {
  Deno.serve(handle);
}
