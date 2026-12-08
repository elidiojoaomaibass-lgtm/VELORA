import type { VercelRequest, VercelResponse } from '@vercel/node';
import { sendPushNotificationV1, getUserTokensDiag, checkFirebaseAdminStatus } from './_push.js';

/**
 * Lightweight endpoint to dispatch push notifications after a successful payment.
 * Called from the browser after payment via SDK succeeds.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Allow CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { merchant_user_email, amount, method, product_name, reference, title, body: customBody } = body;

    const email = merchant_user_email || body.user_email || body.email;
    if (!email) {
      return res.status(400).json({ error: 'merchant_user_email é obrigatório.' });
    }

    const results: string[] = [];

    // 1. Firebase Cloud Messaging (FCM) Push Notifications
    let tokenDiag: { error: string | null; supabaseHost: string | null } = { error: null, supabaseHost: null };
    try {
      const { tokens, error: tokErr, supabaseHost } = await getUserTokensDiag(email);
      tokenDiag = { error: tokErr, supabaseHost };

      if (tokens && tokens.length > 0) {
        const val = Number(amount || 0).toLocaleString('pt-PT');
        const methodStr = method || 'M-Pesa';
        const notifTitle = title || '🎉 Venda aprovada!';
        const notifBody = customBody || `Venda de ${val} MT via ${methodStr}`;

        const resultsArr = await Promise.allSettled(
          tokens.map((token) =>
            sendPushNotificationV1(token, {
              title: notifTitle,
              body: notifBody,
            })
          )
        );
        const successCount = resultsArr.filter(
          (r) => r.status === 'fulfilled' && r.value === true
        ).length;
        results.push(`FCM: ${successCount}/${tokens.length} dispositivo(s) notificado(s).`);
      } else {
        results.push(
          tokErr
            ? `FCM: Erro ao ler tokens (${tokErr}) em ${supabaseHost || 'unknown'}.`
            : `FCM: Nenhum token de push encontrado para esta conta em ${supabaseHost || 'unknown'}.`
        );
      }
    } catch (err: any) {
      console.error('Erro FCM:', err.message || err);
      results.push(`FCM: Erro - ${err.message || 'desconhecido'}`);
    }

    const fb = await checkFirebaseAdminStatus();
    return res.status(200).json({ success: true, results, firebase: fb, tokenDiag });
  } catch (error: any) {
    console.error('Erro no /api/notify:', error);
    return res.status(500).json({ error: error.message || 'Erro interno.' });
  }
}
