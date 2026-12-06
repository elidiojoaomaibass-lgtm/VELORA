import { initializeApp } from 'firebase/app';
import { getMessaging, getToken, deleteToken, onMessage } from 'firebase/messaging';

const PUSH_DISABLED_KEY = 'velora_push_disabled';

export const isPushActiveOnDevice = (): boolean => {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  return Notification.permission === 'granted' && localStorage.getItem(PUSH_DISABLED_KEY) !== 'true';
};

// TODO: Substitua pelos valores reais de configuração do Firebase ou use variáveis de ambiente.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyDhIwBjlR_YEqbsZTx_TT64tO_c8-bhR6M',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'evolux-b9300.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'evolux-b9300',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'evolux-b9300.appspot.com',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '414354486042',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:414354486042:web:53f0d264b1f059570532a3',
};

const app = initializeApp(firebaseConfig);
const messaging = getMessaging(app);

/**
 * Recupera o token FCM do dispositivo atual.
 * Chame isso depois que o usuário conceder permissão de Notificação.
 */
export const getFcmToken = async (registration?: ServiceWorkerRegistration): Promise<string | null> => {
  try {
    const token = await getToken(messaging, {
      vapidKey:
        import.meta.env.VITE_FIREBASE_VAPID_KEY ||
        'BFEV3ESyid6dP7cFYrgvei6OpqJgxuqJafbRUYl4sRER_vqhem8a7TQzysnSkaY7ueRjmOKJ8_PM2MScY8_eAgQ',
      serviceWorkerRegistration: registration,
    });
    return token;
  } catch (err) {
    console.error('Erro ao buscar token FCM', err);
    return null;
  }
};

// Opcional: escuta mensagens em primeiro plano.
export const onFcmMessage = (callback: (payload: any) => void) => {
  return onMessage(messaging, (payload) => {
    console.log('Mensagem FCM em primeiro plano', payload);
    callback(payload);
  });
};

import { supabase } from './supabase';
import { getActiveUserEmail } from './userSettings';

/**
 * Persiste o token FCM no Supabase na tabela push_subscriptions.
 * Chame após getFcmToken quando o usuário estiver autenticado.
 */
export const storeFcmToken = async (uidOrEmail: string, token: string) => {
  try {
    const cleanEmail = (uidOrEmail || '').trim().toLowerCase();
    if (!cleanEmail) return;
    localStorage.setItem('fcm_token', token);
    const { error } = await supabase
      .from('push_subscriptions')
      .upsert({ user_email: cleanEmail, token }, { onConflict: 'token' });
    if (error) throw error;
    console.log('Token FCM armazenado no Supabase para email', cleanEmail);
  } catch (err) {
    console.error('Erro ao armazenar token FCM', err);
  }
};

/**
 * Solicita permissão de notificação ao navegador, obtém o token FCM e o armazena no Supabase.
 * Se um email de usuário for fornecido, o token será associado a esse usuário.
 */
export const requestPermissionAndStoreToken = async (
  email?: string,
  force = false
): Promise<{ ok: boolean; permission: NotificationPermission | 'unsupported'; reason?: string }> => {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, permission: 'unsupported', reason: 'Este navegador não suporta notificações push.' };
  }

  if (!force && localStorage.getItem(PUSH_DISABLED_KEY) === 'true') {
    return { ok: false, permission: Notification.permission, reason: 'Notificações desativadas pelo utilizador.' };
  }

  if (force) {
    localStorage.removeItem(PUSH_DISABLED_KEY);
  }

  // Solicita permissão ao navegador (deve ser chamado a partir de um clique no iOS)
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    console.warn('Permissão de notificação não concedida:', permission);
    return {
      ok: false,
      permission,
      reason: permission === 'denied'
        ? 'Notificações bloqueadas nas definições do navegador/dispositivo.'
        : 'Permissão de notificação não concedida.'
    };
  }

  // Registar explicitamente o Service Worker do Firebase Messaging antes de pedir o token
  let registration: ServiceWorkerRegistration | undefined;
  if ('serviceWorker' in navigator) {
    try {
      registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
        scope: '/firebase-cloud-messaging-push-scope',
      });
    } catch (swErr) {
      console.warn('Aviso ao registar /firebase-messaging-sw.js:', swErr);
    }
  }

  // Obtém o token FCM
  const token = await getFcmToken(registration);
  if (!token) {
    console.warn('Falha ao obter token FCM');
    return { ok: false, permission, reason: 'Não foi possível gerar o token FCM neste dispositivo.' };
  }

  // Armazena o token para o usuário ativo
  const targetEmail = email || (await getActiveUserEmail());
  if (targetEmail) {
    await storeFcmToken(targetEmail, token);
  } else {
    localStorage.setItem('fcm_token', token);
  }

  return { ok: true, permission };
};

/**
 * Desativa as notificações push neste dispositivo: remove o token FCM do Firebase e do Supabase
 * e marca o dispositivo como desativado para impedir reativação automática.
 */
export const deactivatePushOnDevice = async (): Promise<{ ok: boolean }> => {
  try {
    localStorage.setItem(PUSH_DISABLED_KEY, 'true');
    const savedToken = localStorage.getItem('fcm_token');
    if (savedToken) {
      await supabase.from('push_subscriptions').delete().eq('token', savedToken);
      localStorage.removeItem('fcm_token');
    }
    try {
      await deleteToken(messaging);
    } catch {
      // Ignore if no active FCM registration exists in this browser
    }
    return { ok: true };
  } catch (err) {
    console.error('Erro ao desativar push:', err);
    return { ok: false };
  }
};

