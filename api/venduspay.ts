import type { VercelRequest, VercelResponse } from '@vercel/node';

const VENDUSPAY_BASE_URL =
  (process.env.VENDUSPAY_BASE_URL || 'https://game.makavisual.online/api/api/v1').replace(/[\r\n'"]/g, '').trim().replace(/\/+$/, '');

function getVendusHeaders(): Record<string, string> {
  const apiKey = (process.env.VENDUSPAY_API_KEY || '').replace(/[\r\n'"]/g, '').trim();
  const clientId = (process.env.VENDUSPAY_CLIENT_ID || '260000486').replace(/[\r\n'"]/g, '').trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  if (clientId) headers['X-Client-Id'] = clientId;
  return headers;
}

/**
 * Serverless Handler for VendusPay API (M-Pesa / e-Mola Push C2B & Status Polling)
 * Route: /api/venduspay
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const apiKey = (process.env.VENDUSPAY_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      error: 'Chave VendusPay (VENDUSPAY_API_KEY) não configurada no servidor.',
    });
  }

  try {
    // GET /api/venduspay?partner_transaction_id=XXX&payment_type=push -> check status
    if (req.method === 'GET') {
      const partnerId = String(req.query.partner_transaction_id || '').trim();
      const paymentType = String(req.query.payment_type || 'push').trim();
      if (!partnerId) {
        return res.status(400).json({ error: 'partner_transaction_id é obrigatório.' });
      }
      const statusUrl = `${VENDUSPAY_BASE_URL}/payments/status?partner_transaction_id=${encodeURIComponent(
        partnerId
      )}&payment_type=${encodeURIComponent(paymentType)}`;

      const r = await fetch(statusUrl, {
        method: 'GET',
        headers: getVendusHeaders(),
        signal: AbortSignal.timeout(30000),
      });
      const text = await r.text().catch(() => '');
      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return res.status(r.status).json(data);
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { action, method, amount, phone, partner_transaction_id, store_account_number } = body;

    if (action === 'status') {
      if (!partner_transaction_id) {
        return res.status(400).json({ error: 'partner_transaction_id é obrigatório.' });
      }
      const statusUrl = `${VENDUSPAY_BASE_URL}/payments/status?partner_transaction_id=${encodeURIComponent(
        String(partner_transaction_id)
      )}&payment_type=push`;
      const r = await fetch(statusUrl, {
        method: 'GET',
        headers: getVendusHeaders(),
        signal: AbortSignal.timeout(30000),
      });
      const text = await r.text().catch(() => '');
      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return res.status(r.status).json(data);
    }

    // Create Push Payment (C2B)
    let cleanPhone = String(phone || '').replace(/\D/g, '');
    if (cleanPhone.startsWith('258') && cleanPhone.length > 9) {
      cleanPhone = cleanPhone.substring(3);
    }
    cleanPhone = cleanPhone.slice(-9);

    if (!cleanPhone || cleanPhone.length < 9) {
      return res.status(422).json({ error: 'Número de telemóvel inválido. Introduza 9 dígitos.' });
    }

    const numericAmount = Number(amount);
    if (!numericAmount || numericAmount < 10) {
      return res.status(422).json({
        error: 'O valor mínimo na VendusPay é 10 MT.',
      });
    }

    const payload: Record<string, any> = {
      amount: String(numericAmount),
      payment_method: method === 'mpesa' ? 'mpesa' : 'emola',
      payment_type: 'push',
      transaction_type: 'C2B',
      client_account_number: cleanPhone,
    };
    const targetStoreAccount = store_account_number || (process.env.VENDUSPAY_STORE_ACCOUNT_NUMBER || '').trim();
    if (targetStoreAccount) {
      payload.store_account_number = String(targetStoreAccount);
    }

    const paymentRes = await fetch(`${VENDUSPAY_BASE_URL}/payments`, {
      method: 'POST',
      headers: getVendusHeaders(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90000),
    });

    const rawText = await paymentRes.text().catch(() => '');
    let paymentData: any = {};
    try {
      paymentData = rawText ? JSON.parse(rawText) : {};
    } catch {
      paymentData = { raw: rawText };
    }

    console.log('[VendusPay] Create Payment:', paymentRes.status, JSON.stringify(paymentData));
    return res.status(paymentRes.status).json(paymentData);
  } catch (err: any) {
    console.error('[VendusPay] Erro:', err);
    return res.status(500).json({
      error: err?.message || 'Erro interno no servidor de pagamentos VendusPay.',
    });
  }
}
