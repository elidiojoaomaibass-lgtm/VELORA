import type { VercelRequest, VercelResponse } from '@vercel/node';

function getPagaJaBaseUrl(): string {
  const raw = (process.env.PAGAJA_BASE_URL || 'https://pagaja.site').replace(/[\r\n'"]/g, '').trim();
  try {
    return raw ? new URL(raw).origin : 'https://pagaja.site';
  } catch {
    return 'https://pagaja.site';
  }
}

const PAGAJA_BASE_URL = getPagaJaBaseUrl();

let cachedAccessToken: string | null = null;

async function getPagaJaAccessToken(forceRefresh = false): Promise<string> {
  const envToken = (process.env.PAGAJA_ACCESS_TOKEN || '').trim();
  if (envToken && !forceRefresh) return envToken;
  if (cachedAccessToken && !forceRefresh) return cachedAccessToken;

  const clientId = (process.env.PAGAJA_CLIENT_ID || '').trim();
  const clientSecret = (process.env.PAGAJA_CLIENT_SECRET || '').trim();

  if (!clientId || !clientSecret) {
    throw new Error('Credenciais PagaJa (PAGAJA_CLIENT_ID / PAGAJA_CLIENT_SECRET) não configuradas no servidor.');
  }

  const res = await fetch(`${PAGAJA_BASE_URL}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(data?.error || data?.message || 'Falha ao autenticar na PagaJa.');
  }

  cachedAccessToken = String(data.access_token);
  return cachedAccessToken;
}

async function pagajaFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getPagaJaAccessToken(false);
  let res = await fetch(`${PAGAJA_BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
    },
  });

  if (res.status === 401 && process.env.PAGAJA_CLIENT_ID && process.env.PAGAJA_CLIENT_SECRET) {
    const freshToken = await getPagaJaAccessToken(true);
    res = await fetch(`${PAGAJA_BASE_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(init.headers || {}),
        Authorization: `Bearer ${freshToken}`,
      },
    });
  }
  return res;
}

/**
 * Serverless Handler for PagaJa (PayNow) API v1
 * Route: /api/pagaja
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    // GET /api/pagaja?reference=XXX -> checks confirmed orders via GET /api/v1/orders
    if (req.method === 'GET') {
      const reference = String(req.query.reference || '').trim();
      if (!reference) {
        return res.status(400).json({ success: false, error: 'reference é obrigatório.' });
      }
      const orderRes = await pagajaFetch('/api/v1/orders?limit=50', { method: 'GET' });
      const orderData: any = await orderRes.json().catch(() => ({}));
      if (!orderRes.ok || orderData?.success === false) {
        return res.status(orderRes.status).json(orderData);
      }
      const orders: any[] = Array.isArray(orderData?.orders) ? orderData.orders : [];
      const found = orders.find((o) => String(o?.id || '') === reference);
      return res.status(200).json({
        success: true,
        paid: Boolean(found && String(found.status || '').toLowerCase() === 'paid'),
        order: found || null,
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const {
      amount,
      currency = 'MZN',
      description,
      customer_name,
      customer_email,
      customer_phone,
      payment_method = 'emola',
    } = body;

    const numericAmount = Number(amount);
    if (!numericAmount || numericAmount < 50) {
      return res.status(400).json({
        success: false,
        error: 'O valor mínimo na PagaJa é 50 MZN.',
      });
    }

    let cleanPhone = String(customer_phone || '').replace(/\D/g, '');
    if (cleanPhone.startsWith('258') && cleanPhone.length > 9) {
      cleanPhone = cleanPhone.substring(3);
    }
    cleanPhone = cleanPhone.slice(-9);

    const payload: Record<string, any> = {
      amount: numericAmount,
      currency,
      description: String(description || 'Pagamento VELORA'),
      customer_name: String(customer_name || 'Cliente').trim() || 'Cliente',
      customer_email: String(customer_email || 'cliente@velora.mz').trim() || 'cliente@velora.mz',
      payment_method,
    };
    if (cleanPhone) {
      payload.customer_phone = cleanPhone;
    }

    const chargeRes = await pagajaFetch('/api/v1/charges', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    const rawText = await chargeRes.text().catch(() => '');
    let chargeData: any = {};
    try {
      chargeData = rawText ? JSON.parse(rawText) : {};
    } catch {
      chargeData = { success: false, error: rawText };
    }

    console.log('[PagaJa] Charge:', chargeRes.status, JSON.stringify(chargeData));
    return res.status(chargeRes.status).json(chargeData);
  } catch (err: any) {
    const causeMsg = err?.cause?.code || err?.cause?.message || '';
    const fullMsg = causeMsg ? `${err?.message || 'Erro de rede'} (${causeMsg})` : (err?.message || 'Erro interno ao processar pagamento na PagaJa.');
    console.error('[PagaJa] Erro:', err);
    return res.status(500).json({
      success: false,
      error: fullMsg,
    });
  }
}
