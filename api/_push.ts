import { GoogleAuth } from 'google-auth-library';
import { createClient } from '@supabase/supabase-js';

export function getCleanSupabaseConfig(): { url: string; anonKey: string; serviceKey: string } {
  const cleanVal = (v?: string) => (v || '').replace(/[\r\n'"]/g, '').trim();
  const rawUrl = cleanVal(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL);
  let url = rawUrl.replace(/\/+$/, '');
  try {
    if (rawUrl) url = new URL(rawUrl).origin;
  } catch {}
  const anonKey = cleanVal(process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY);
  const serviceKey = cleanVal(
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY
  ) || anonKey;
  return { url, anonKey, serviceKey };
}

const getProjectId = () =>
  process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || 'evolux-b9300';

export function parseServiceAccount(raw: string): { credentials: any | null; error: string | null } {
  let trimmed = raw.trim();
  // Strip wrapping quotes if pasted with '...' or "..."
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  // Support base64-encoded service account JSON
  if (!trimmed.startsWith('{')) {
    try {
      trimmed = Buffer.from(trimmed, 'base64').toString('utf8').trim();
    } catch {}
  }

  let credentials: any = null;
  try {
    credentials = JSON.parse(trimmed);
  } catch {
    // Vercel UI often turns \n inside private_key into literal newlines, breaking JSON.parse
    try {
      const sanitized = trimmed.replace(/"([^"\\]*(\\.[^"\\]*)*)"/g, (match) =>
        match.replace(/\r?\n/g, '\\n')
      );
      credentials = JSON.parse(sanitized);
    } catch (e: any) {
      return { credentials: null, error: `invalid_json: ${e?.message || 'parse failed'}` };
    }
  }

  if (credentials && typeof credentials.private_key === 'string') {
    credentials.private_key = credentials.private_key.replace(/\\n/g, '\n');
  }
  return { credentials, error: null };
}

export async function checkFirebaseAdminStatus(): Promise<{ configured: boolean; status: string }> {
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!serviceAccountJson && !credPath) {
    return { configured: false, status: 'missing_env' };
  }
  if (serviceAccountJson) {
    const { credentials, error } = parseServiceAccount(serviceAccountJson);
    if (error || !credentials) {
      return { configured: false, status: error || 'invalid_json' };
    }
  }
  const token = await getAccessToken();
  return token ? { configured: true, status: 'ok' } : { configured: false, status: 'oauth_failed' };
}

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getAccessToken(): Promise<string | null> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) {
    return cachedToken.token;
  }
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;

  let credentials: any = null;
  if (serviceAccountJson) {
    const parsed = parseServiceAccount(serviceAccountJson);
    if (parsed.error || !parsed.credentials) {
      console.warn('[_push] FIREBASE_SERVICE_ACCOUNT inválido:', parsed.error);
      return null;
    }
    credentials = parsed.credentials;
  } else if (credPath) {
    try {
      const fs = await import('node:fs/promises');
      credentials = JSON.parse(await fs.readFile(credPath, 'utf8'));
    } catch {
      console.warn('[_push] Não foi possível ler GOOGLE_APPLICATION_CREDENTIALS.');
      return null;
    }
  } else {
    // Service account not provided in env
    return null;
  }

  try {
    const auth = new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
    });
    const client = await auth.getClient();
    const tokenInfo = await client.getAccessToken();
    const token = tokenInfo?.token || null;
    if (token) {
      cachedToken = { token, expiresAt: Date.now() + 50 * 60 * 1000 };
    }
    return token;
  } catch (err: any) {
    console.warn('[_push] Erro ao obter access token do FCM:', err.message || err);
    return null;
  }
}

export async function sendPushNotificationV1(
  token: string,
  payload: { title: string; body: string; url?: string; background?: boolean }
): Promise<boolean> {
  try {
    const accessToken = await getAccessToken();
    if (!accessToken) {
      console.warn('[_push] FCM desativado no servidor: FIREBASE_SERVICE_ACCOUNT não configurada.');
      return false;
    }

    const projectId = getProjectId();
    const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

    const body = {
      message: {
        token,
        ...(payload.background
          ? { data: { title: payload.title, body: payload.body } }
          : { notification: { title: payload.title, body: payload.body } }),
        webpush: {
          headers: { Urgency: 'high' },
          ...(payload.url && { fcmOptions: { link: payload.url } }),
          notification: {
            icon: '/logo.png',
          },
        },
        android: { priority: 'high' },
        apns: { payload: { aps: { 'content-available': 1 } }, headers: { 'apns-priority': '10' } },
      },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errorText = await res.text();
      console.warn(`[_push] Falha ao enviar FCM v1 (${res.status}):`, errorText);
      if (res.status === 404 || errorText.includes('UNREGISTERED')) {
        try {
          const { url: supabaseUrl, serviceKey: supabaseKey } = getCleanSupabaseConfig();
          if (supabaseUrl && supabaseKey) {
            const sb = createClient(supabaseUrl, supabaseKey);
            await sb.from('push_subscriptions').delete().eq('token', token);
          }
        } catch {}
      }
      return false;
    }

    console.log('[_push] Notificação FCM enviada com sucesso');
    return true;
  } catch (err: any) {
    console.warn('[_push] Exceção ao enviar notificação FCM:', err.message || err);
    return false;
  }
}

export function buildWebhookRequest(rawUrl: string): {
  url: string;
  headers: Record<string, string>;
} {
  // Use the webhook URL directly — Pushcut webhook URLs (https://api.pushcut.io/SECRET/notifications/Name)
  // use a webhook secret, NOT a Pushcut v1 API-Key (sending it as API-Key returns 401).
  return { url: rawUrl, headers: { 'Content-Type': 'application/json' } };
}

export async function getUserTokensDiag(userEmail: string): Promise<{
  tokens: string[];
  error: string | null;
  supabaseHost: string | null;
}> {
  try {
    const { url: supabaseUrl, serviceKey: supabaseKey } = getCleanSupabaseConfig();

    let supabaseHost: string | null = null;
    try { supabaseHost = supabaseUrl ? new URL(supabaseUrl).host : null; } catch {}

    if (!supabaseUrl || !supabaseKey) {
      return { tokens: [], error: 'missing_supabase_env', supabaseHost };
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    const cleanEmail = (userEmail || '').trim().toLowerCase();
    if (!cleanEmail) return { tokens: [], error: 'empty_email', supabaseHost };

    const { data, error } = await supabase
      .from('push_subscriptions')
      .select('token')
      .eq('user_email', cleanEmail);

    if (error) {
      console.warn('[_push] Erro ao buscar tokens de push:', error.message);
      return { tokens: [], error: error.message, supabaseHost };
    }

    return {
      tokens: (data || []).map((row: any) => row.token).filter(Boolean),
      error: null,
      supabaseHost,
    };
  } catch (err: any) {
    console.warn('[_push] Exceção ao buscar tokens no Supabase:', err.message || err);
    return { tokens: [], error: err?.message || 'exception', supabaseHost: null };
  }
}

export async function getUserTokens(userEmail: string): Promise<string[]> {
  const { tokens } = await getUserTokensDiag(userEmail);
  return tokens;
}

