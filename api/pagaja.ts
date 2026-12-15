import type { VercelRequest, VercelResponse } from '@vercel/node';
import https from 'node:https';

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

function httpsRequestRaw(
  urlStr: string,
  options: { method: string; headers: Record<string, string>; body?: string; timeoutMs?: number }
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: `${u.pathname}${u.search}`,
        method: options.method,
        headers: options.headers,
        family: 4,
        timeout: options.timeoutMs ?? 120000,
      },
      (resp) => {
        const chunks: Buffer[] = [];
        resp.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        resp.on('end', () => {
          resolve({
            status: resp.statusCode || 500,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function httpsRequestWithRetry(
  urlStr: string,
  options: { method: string; headers: Record<string, string>; body?: string; timeoutMs?: number },
  canRetryOnNetwork = false
): Promise<{ status: number; text: string }> {
  try {
    return await httpsRequestRaw(urlStr, options);
  } catch (err: any) {
    const code = err?.code || '';
    if (canRetryOnNetwork && (code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'ENOTFOUND')) {
      return await httpsRequestRaw(urlStr, options);
    }
    throw err;
  }
}

async function getPagaJaAccessToken(forceRefresh = false): Promise<string> {
  const envToken = (process.env.PAGAJA_ACCESS_TOKEN || '').trim();
  if (envToken && !forceRefresh) return envToken;
  if (cachedAccessToken && !forceRefresh) return cachedAccessToken;

  const clientId = (process.env.PAGAJA_CLIENT_ID || '').trim();
  const clientSecret = (process.env.PAGAJA_CLIENT_SECRET || '').trim();

  if (!clientId || !clientSecret) {
    throw new Error('Credenciais PagaJa (PAGAJA_CLIENT_ID / PAGAJA_CLIENT_SECRET) não configuradas no servidor.');
  }

  const res = await httpsRequestWithRetry(
    `${PAGAJA_BASE_URL}/api/v1/oauth/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
    },
    true
  );

  let data: any = {};
  try { data = res.text ? JSON.parse(res.text) : {}; } catch {}
  if (res.status < 200 || res.status >= 300 || !data?.access_token) {
    throw new Error(data?.error || data?.message || 'Falha ao autenticar na PagaJa.');
  }

  cachedAccessToken = String(data.access_token);
  return cachedAccessToken;
}

async function pagajaFetch(
  path: string,
  init: { method: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; text: string }> {
  const token = await getPagaJaAccessToken(false);
  const isGet = init.method.toUpperCase() === 'GET';
  let res = await httpsRequestWithRetry(
    `${PAGAJA_BASE_URL}${path}`,
    {
      method: init.method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(init.headers || {}),
        Authorization: `Bearer ${token}`,
      },
      body: init.body,
    },
    isGet
  );

  if (res.status === 401 && process.env.PAGAJA_CLIENT_ID && process.env.PAGAJA_CLIENT_SECRET) {
    const freshToken = await getPagaJaAccessToken(true);
    res = await httpsRequestWithRetry(
      `${PAGAJA_BASE_URL}${path}`,
      {
        method: init.method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(init.headers || {}),
          Authorization: `Bearer ${freshToken}`,
        },
        body: init.body,
      },
      isGet
    );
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
      const phoneFilter = String(req.query.phone || '').replace(/\D/g, '').slice(-9);
      const amountFilter = req.query.amount ? Number(req.query.amount) : null;
      const sinceFilter = String(req.query.since || '').trim();
      if (!reference && !phoneFilter) {
        return res.status(400).json({ success: false, error: 'reference ou phone é obrigatório.' });
      }
      // Do not pass client `since` to PagaJa API to avoid client clock skew hiding newly paid orders
      const orderRes = await pagajaFetch('/api/v1/orders?limit=50', { method: 'GET' });
      let orderData: any = {};
      try { orderData = orderRes.text ? JSON.parse(orderRes.text) : {}; } catch {}
      if (orderRes.status < 200 || orderRes.status >= 300 || orderData?.success === false) {
        return res.status(orderRes.status).json(orderData);
      }
      const orders: any[] = Array.isArray(orderData?.orders) ? orderData.orders : [];
      const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
      const found = orders.find((o) => {
        if (reference && String(o?.id || '') === reference) return true;
        if (!reference && phoneFilter) {
          const oPhone = String(o?.customer?.phone || '').replace(/\D/g, '').slice(-9);
          const oAmount = Number(o?.amount || 0);
          const oTime = o?.created_at ? new Date(o.created_at).getTime() : Date.now();
          return oPhone === phoneFilter && (amountFilter === null || oAmount === amountFilter) && oTime >= tenMinutesAgo;
        }
        return false;
      });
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

    const rawText = chargeRes.text || '';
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
