import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';
const supabaseServiceKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.VITE_SUPABASE_SERVICE_ROLE_KEY ||
  supabaseAnonKey;

let supabaseAdmin: any = null;
if (supabaseUrl && (supabaseServiceKey || supabaseAnonKey)) {
  try {
    supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey || supabaseAnonKey);
  } catch (e) {
    console.warn('Supabase init failed in b2c.ts:', e);
  }
}

const ERROR_DESCRIPTIONS: Record<string, string> = {
  'INS-0': 'Sucesso',
  'INS-2': 'API Key ou credenciais inválidas',
  'INS-6': 'Transação falhou no provedor M-Pesa',
  'INS-10': 'Transação duplicada (referência já processada)',
  'INS-13': 'Shortcode inválido ou inativo',
  'INS-15': 'Valor inválido para envio (mínimo 1 MZN)',
  'INS-2006': 'Saldo insuficiente na carteira do gateway',
  'INS-2051': 'MSISDN (número de telefone) inválido',
};

async function getAccessToken(clientId: string, clientSecret: string): Promise<string> {
  const oauthUrl = process.env.PAYMENT_OAUTH_URL || '';
  if (!oauthUrl) {
    throw new Error('Gateway B2C não configurado (PAYMENT_OAUTH_URL em falta).');
  }
  const tokenRes = await fetch(oauthUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    const errorMsg = tokenData.message || tokenData.error_description || tokenData.error || 'Falha ao autenticar com o gateway de pagamento';
    throw new Error(errorMsg);
  }

  return tokenData.access_token;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // CORS configuration
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const clientId =
    process.env.PAYMENT_CLIENT_ID ||
    process.env.VITE_PAYMENT_CLIENT_ID ||
    '';

  const clientSecret =
    process.env.PAYMENT_CLIENT_SECRET ||
    process.env.VITE_PAYMENT_CLIENT_SECRET ||
    '';

  const defaultWalletUuid =
    process.env.PAYMENT_WALLET_ID ||
    process.env.VITE_PAYMENT_WALLET_ID ||
    '807267';

  try {
    const query = req.query || {};
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const action = (query.action as string) || body.action || (req.method === 'GET' ? 'balance' : 'payout');
    const apiBaseUrl = (process.env.PAYMENT_API_BASE_URL || '').replace(/\/$/, '');
    if (!apiBaseUrl) {
      return res.status(503).json({ error: 'Gateway B2C não configurado (PAYMENT_API_BASE_URL em falta).' });
    }

    // ── 1. CONSULTAR CARTEIRA / SALDO (POST /v1/wallets/mpesa/get/{walletId}) ──
    if (action === 'balance') {
      const walletUuid = (query.wallet_uuid as string) || body.wallet_uuid || defaultWalletUuid;
      const token = await getAccessToken(clientId, clientSecret);

      const balanceRes = await fetch(`${apiBaseUrl}/wallets/mpesa/get/${walletUuid}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
        }),
      });

      const balanceData = await balanceRes.json().catch(() => ({}));
      return res.status(balanceRes.status || 200).json(balanceData);
    }

    // ── 2. LISTAR TRANSAÇÕES (POST /v1/payments/mpesa/get/all/paginate/{qtd}) ──
    if (action === 'transactions') {
      const token = await getAccessToken(clientId, clientSecret);
      const perPage = (query.per_page as string) || body.per_page || '15';

      const txRes = await fetch(`${apiBaseUrl}/payments/mpesa/get/all/paginate/${perPage}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
        }),
      });

      const txData = await txRes.json().catch(() => ({}));
      return res.status(txRes.status || 200).json(txData);
    }

    // ── 3. PAGAMENTO B2C (POST /v1/b2c/mpesa-payment/{wallet_id}) ──
    if (action === 'payout' || req.method === 'POST') {
      let { amount, phone, reference, wallet_uuid, recipient_name, user_email } = body;

      // Se o phone não foi enviado mas temos o user_email, buscar no banco de dados
      if (!phone && user_email && supabaseAdmin) {
        try {
          const { data: settings } = await supabaseAdmin
            .from('user_settings')
            .select('phone_number')
            .eq('user_email', user_email)
            .maybeSingle();
          if (settings?.phone_number) {
            phone = String(settings.phone_number).replace(/\D/g, '').slice(-9);
          }
        } catch (lookupErr) {
          console.warn('Erro ao buscar phone de user_settings:', lookupErr);
        }
      }

      // Fallback final: variável de ambiente B2C_DEFAULT_PHONE
      if (!phone) {
        const envPhone = process.env.B2C_DEFAULT_PHONE || process.env.VITE_B2C_DEFAULT_PHONE;
        if (envPhone) {
          phone = String(envPhone).replace(/\D/g, '').slice(-9);
          console.log('Usando B2C_DEFAULT_PHONE como fallback:', phone);
        }
      }

      const numAmount = Number(amount);
      if (!numAmount || isNaN(numAmount) || numAmount < 1) {
        return res.status(400).json({
          success: false,
          error: 'Valor inválido. O valor mínimo para saque B2C é de 1 MZN.',
          code: 'INS-15',
        });
      }

      if (!phone) {
        return res.status(400).json({
          success: false,
          error: 'Número de telefone do destinatário é obrigatório.',
          code: 'INS-2051',
        });
      }

      // Sanitize phone to 9 digits (format: 842848202 / 856195186)
      let cleanPhone = String(phone).replace(/\D/g, '');
      if (cleanPhone.startsWith('258') && cleanPhone.length > 9) {
        cleanPhone = cleanPhone.substring(3);
      }
      cleanPhone = cleanPhone.slice(-9);

      if (cleanPhone.length !== 9) {
        return res.status(400).json({
          success: false,
          error: 'Número de telefone deve conter 9 dígitos válidos de Moçambique.',
          code: 'INS-2051',
        });
      }

      const wallet = wallet_uuid || defaultWalletUuid;
      const ref = (reference || `B2C_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20);

      // Taxa B2C: 7% (mínimo 10 MZN)
      const fee = Math.max(numAmount * 0.07, 10);
      const netAmount = Math.max(0, numAmount - fee);

      const token = await getAccessToken(clientId, clientSecret);
      const b2cUrl = process.env.PAYMENT_B2C_ENDPOINT 
        ? (process.env.PAYMENT_B2C_ENDPOINT.endsWith(wallet) 
            ? process.env.PAYMENT_B2C_ENDPOINT 
            : `${process.env.PAYMENT_B2C_ENDPOINT.replace(/\/$/, '')}/${wallet}`)
        : `${apiBaseUrl}/b2c/mpesa-payment/${wallet}`;

      const b2cRes = await fetch(b2cUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
          amount: numAmount,
          phone: cleanPhone,
          reference: ref,
        }),
      });

      const b2cData = await b2cRes.json().catch(() => ({}));
      console.log('Payment Gateway B2C API Response:', b2cData);

      // Check for error codes or response structure
      const errorCode = b2cData.code || b2cData.data?.code || b2cData.data?.response_code;
      const friendlyError = errorCode && ERROR_DESCRIPTIONS[errorCode] ? ERROR_DESCRIPTIONS[errorCode] : null;

      if (!b2cRes.ok || b2cData.success === false) {
        const errorMsg = friendlyError || b2cData.message || b2cData.error || b2cData.data?.response_description || 'Erro ao processar saque B2C.';
        return res.status(b2cRes.status || 400).json({
          success: false,
          error: errorMsg,
          code: errorCode,
          details: b2cData,
        });
      }

      // Registrar transação no Supabase
      if (supabaseAdmin) {
        try {
          const finalTxId = b2cData.data?.transaction_id || `B2C_${Date.now()}`;
          await supabaseAdmin.from('transactions').insert([
            {
              id: finalTxId,
              type: 'withdrawal',
              amount: numAmount,
              phone: cleanPhone,
              method: 'M-Pesa',
              status: 'Concluído',
              reference: ref,
              description: `Saque B2C - M-Pesa (${cleanPhone})`,
              customername: recipient_name || (cleanPhone === '856195186' ? 'Joao Maibass' : 'Beneficiário B2C'),
              customeremail: user_email || 'b2c@gateway',
              createdat: new Date().toISOString(),
            },
          ]);
        } catch (dbErr) {
          console.warn('Erro ao salvar transação de saque no Supabase:', dbErr);
        }
      }

      return res.status(200).json({
        success: true,
        message: 'Pagamento B2C processado com sucesso!',
        data: {
          ...b2cData.data,
          calculated_fees: {
            fee_percent: 7,
            min_fee: 10,
            fee_amount: fee,
            net_amount: netAmount,
          },
        },
      });
    }

    return res.status(400).json({ error: 'Ação não reconhecida.' });
  } catch (err: any) {
    console.error('Erro na API B2C:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Erro interno no servidor de saques B2C.',
    });
  }
}
