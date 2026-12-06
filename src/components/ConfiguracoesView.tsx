import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { User, Lock, Bell, Shield, LogOut, AlertCircle, Loader2, Save, Eye, EyeOff } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { getUserSettings, saveUserSettings, getActiveUserEmail } from '../lib/userSettings';
import { requestPermissionAndStoreToken, deactivatePushOnDevice, isPushActiveOnDevice } from '../lib/firebase';
import { sendLocalNotification } from '../lib/store';
import type { User as SupabaseUser } from '@supabase/supabase-js';

export const ConfiguracoesView = ({ onLogout }: { onLogout: () => void }) => {
    const [user, setUser] = useState<SupabaseUser | null>(null);
    const [loading, setLoading] = useState(false);
    const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);
    const [activeTab, setActiveTab] = useState<'profile' | 'security' | 'notifications'>('profile');

    // Form states
    const [fullName, setFullName] = useState('');
    const [nickname, setNickname] = useState('');
    const [phoneNumber, setPhoneNumber] = useState('');
    const [documentId, setDocumentId] = useState('');
    
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showCurrentPassword, setShowCurrentPassword] = useState(false);
    const [showNewPassword, setShowNewPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() =>
        typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
    );
    const [pushEnabled, setPushEnabled] = useState<boolean>(() => isPushActiveOnDevice());
    const [activatingPush, setActivatingPush] = useState(false);
    const [testingPush, setTestingPush] = useState(false);


    useEffect(() => {
        // Try real Supabase session first, fallback to fake localStorage session
        const loadUser = async () => {
            const { data } = await supabase.auth.getSession();
            const realUser = data.session?.user;

            let m: Record<string, any> = {};

            if (realUser) {
                setUser(realUser);
                requestPermissionAndStoreToken(realUser.email || realUser.id);
                m = realUser.user_metadata || {};
                if (m.full_name) setFullName(m.full_name);
                if (m.nickname) setNickname(m.nickname);
                if (m.phone_number) setPhoneNumber(m.phone_number);
                if (m.document_id) setDocumentId(m.document_id);
            } else {
                // Fake session fallback
                const fake = localStorage.getItem('velora_fake_session');
                if (fake) {
                    const fakeUser = JSON.parse(fake).user;
                    setUser(fakeUser);
                    if (fakeUser?.email) requestPermissionAndStoreToken(fakeUser.email);
                    m = fakeUser?.user_metadata || {};
                    if (m.full_name) setFullName(m.full_name);
                    if (m.nickname) setNickname(m.nickname);
                    if (m.phone_number) setPhoneNumber(m.phone_number);
                    if (m.document_id) setDocumentId(m.document_id);
                }
            }

            // Complementar com dados persistidos no user_settings caso metadados estejam vazios
            try {
                const settings = await getUserSettings();
                if (settings) {
                    if (!m.full_name && settings.full_name) setFullName(settings.full_name);
                    if (!m.nickname && settings.nickname) setNickname(settings.nickname);
                    if (!m.phone_number && settings.phone_number) setPhoneNumber(settings.phone_number);
                    if (!m.document_id && settings.document_id) setDocumentId(settings.document_id);
                }
            } catch {}
        };
        loadUser();

        // Load E2Payments settings from localStorage
        // const savedClientId = localStorage.getItem('velora_e2_client_id');
        // const savedClientSecret = localStorage.getItem('velora_e2_client_secret');
        // const savedWalletMpesa = localStorage.getItem('velora_e2_wallet_mpesa');
        // const savedWalletEmola = localStorage.getItem('velora_e2_wallet_emola');

        // if (savedClientId) setE2ClientId(savedClientId);
// if (savedClientSecret) setE2ClientSecret(savedClientSecret);
// if (savedWalletMpesa) setE2WalletMpesa(savedWalletMpesa);
// if (savedWalletEmola) setE2WalletEmola(savedWalletEmola);
    }, []);



    const handleUpdateProfile = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setMessage(null);

        const metadata = { full_name: fullName, nickname, phone_number: phoneNumber, document_id: documentId };

        try {
            // Salva de forma definitiva no banco de dados e conta (sincroniza cross-device)
            await saveUserSettings({
                full_name: fullName,
                nickname,
                phone_number: phoneNumber,
                document_id: documentId
            });

            // Priority: Check if there is a real Supabase session
            const { data: sessionData } = await supabase.auth.getSession();
            
            if (sessionData.session) {
                // Real Supabase update to the auth user metadata
                await supabase.auth.updateUser({ data: metadata });
            } else {
                // Fallback to fake session
                const fake = localStorage.getItem('velora_fake_session');
                if (fake) {
                    const parsed = JSON.parse(fake);
                    parsed.user = { 
                        ...parsed.user, 
                        user_metadata: { 
                            ...parsed.user?.user_metadata, 
                            ...metadata 
                        } 
                    };
                    localStorage.setItem('velora_fake_session', JSON.stringify(parsed));
                }
            }

            window.dispatchEvent(new CustomEvent('user-profile-updated', { detail: metadata }));
            setMessage({ type: 'success', text: 'Perfil atualizado e salvo na conta com sucesso!' });
        } catch (err: unknown) {
            setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao atualizar perfil.' });
        } finally {
            setLoading(false);
        }
    };



    const handleUpdatePassword = async (e: React.FormEvent) => {
        e.preventDefault();

        if (newPassword.length < 8) {
            setMessage({ type: 'error', text: 'A nova senha deve ter pelo menos 8 caracteres.' });
            return;
        }

        if (newPassword !== confirmPassword) {
            setMessage({ type: 'error', text: 'As novas senhas não coincidem.' });
            return;
        }

        setLoading(true);
        setMessage(null);

        try {
            // In a real scenario with Supabase, you might want to re-authenticate 
            // the user with the currentPassword before updating.
            // For now, we update directly as it's the standard flow for logged-in sessions.
            const { error } = await supabase.auth.updateUser({
                password: newPassword
            });

            if (error) throw error;
            setMessage({ type: 'success', text: 'Senha atualizada com sucesso!' });
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
        } catch (err: unknown) {
            setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao atualizar senha.' });
        } finally {
            setLoading(false);
        }
    };

    const handleTogglePush = async () => {
        setActivatingPush(true);
        setMessage(null);
        try {
            if (pushEnabled) {
                await deactivatePushOnDevice();
                setPushEnabled(false);
                setMessage({ type: 'success', text: 'Notificações Push desativadas neste dispositivo.' });
            } else {
                const email = user?.email || (await getActiveUserEmail()) || undefined;
                const res = await requestPermissionAndStoreToken(email, true);
                setNotifPermission(res.permission);
                setPushEnabled(res.ok);
                if (res.ok) {
                    setMessage({ type: 'success', text: 'Notificações Push ativadas e sincronizadas neste dispositivo!' });
                } else {
                    setMessage({ type: 'error', text: res.reason || 'Não foi possível ativar as notificações push.' });
                }
            }
        } catch (err: unknown) {
            setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao atualizar notificações.' });
        } finally {
            setActivatingPush(false);
        }
    };

    const handleTestPush = async () => {
        setTestingPush(true);
        setMessage(null);
        try {
            const email = user?.email || (await getActiveUserEmail());
            sendLocalNotification('🎉 Venda aprovada!', {
                body: 'Venda de 97 MT via M-Pesa',
                icon: '/logo.png'
            });
            if (email) {
                const notifyRes = await fetch('/api/notify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        merchant_user_email: email,
                        amount: 97,
                        method: 'M-Pesa',
                        title: '🎉 Venda aprovada!',
                        body: 'Venda de 97 MT via M-Pesa',
                    })
                });
                const notifyData = await notifyRes.json().catch(() => null);
                if (notifyData?.firebase && !notifyData.firebase.configured) {
                    setMessage({
                        type: 'error',
                        text: `Push FCM falhou no servidor (${notifyData.firebase.status}). Verifique FIREBASE_SERVICE_ACCOUNT na Vercel e faça Redeploy.`
                    });
                    return;
                }
                const fcmSummary = Array.isArray(notifyData?.results) ? notifyData.results.join(' | ') : '';
                setMessage({
                    type: 'success',
                    text: fcmSummary ? `Teste enviado! (${fcmSummary})` : 'Notificação de teste enviada!'
                });
                return;
            }
            setMessage({ type: 'success', text: 'Notificação de teste enviada para este dispositivo!' });
        } catch (err: unknown) {
            setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao testar notificação.' });
        } finally {
            setTestingPush(false);
        }
    };

    return (
        <div className="px-4 md:px-8 pt-2 md:pt-4 pb-20 space-y-6 md:space-y-8 w-full max-w-none mx-auto transition-all duration-700">
            {/* Header */}
            <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4 xl:gap-16">
                <div className="space-y-1 md:space-y-3 mt-3 md:mt-2">
                    <h2 className="text-xl md:text-3xl font-black text-slate-900 dark:text-white tracking-tighter leading-none pl-[3.5rem] md:pl-0 flex items-center min-h-[2rem] md:min-h-0">
                        <span>Configurações</span>
                    </h2>
                    <p className="text-[10px] md:text-xs text-slate-400 dark:text-brand-400 font-medium tracking-tight pl-[3.5rem] md:pl-0 leading-snug">
                        Gira as preferências da tua conta e segurança.
                    </p>
                </div>
            </div>

            {message && (
                <motion.div
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className={`p-3 rounded-xl flex items-center gap-2 font-bold text-[10px] md:text-xs ${message.type === 'success'
                        ? 'bg-green-50 text-green-600 border border-green-100 dark:bg-green-900/10 dark:border-green-900/20'
                        : 'bg-red-50 text-red-600 border border-red-100 dark:bg-red-900/10 dark:border-red-900/20'
                        }`}
                >
                    {message.type === 'success' ? <Shield size={14} /> : <AlertCircle size={14} />}
                    <span className="flex-1">{message.text}</span>
                </motion.div>
            )}

            <div className="grid gap-6 md:gap-8 grid-cols-1 md:grid-cols-3">
                {/* Navigation */}
                <div className="flex md:flex-col gap-2 overflow-x-auto md:overflow-visible pb-2 md:pb-0 scrollbar-hide">
                    {[
                        { id: 'profile', label: 'Perfil', icon: User },

                        { id: 'security', label: 'Segurança', icon: Lock },
                        { id: 'notifications', label: 'Notificações', icon: Bell },
                    ].map((item) => (
                        <button
                            key={item.id}
                            onClick={() => setActiveTab(item.id as any)}
                            className={`flex items-center gap-2 px-3 py-2 md:py-2.5 rounded-lg font-bold text-[11px] md:text-xs transition-all whitespace-nowrap shrink-0 md:w-full ${activeTab === item.id
                                ? 'bg-emerald-600 text-white shadow-md shadow-emerald-500/20'
                                : 'text-slate-500 hover:bg-emerald-50 dark:text-brand-400 dark:hover:bg-brand-800'
                                }`}
                        >
                            <item.icon size={14} />
                            {item.label}
                        </button>
                    ))}

                    {/* Logout Button in Settings */}
                    <div className="mt-auto pt-2 border-t border-slate-100 dark:border-white/5 hidden md:block">
                        <button
                            onClick={onLogout}
                            className="flex items-center gap-2 px-3 py-2.5 rounded-lg font-bold text-[11px] md:text-xs text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-all w-full text-left uppercase tracking-widest"
                        >
                            <LogOut size={14} />
                            Encerrar Sessão
                        </button>
                    </div>

                    {/* Mobile Logout Button */}
                    <button
                        onClick={onLogout}
                        className="flex md:hidden items-center gap-2 px-3 py-2 rounded-lg font-bold text-[11px] text-red-500 hover:bg-red-50 whitespace-nowrap shrink-0"
                    >
                        <LogOut size={14} />
                    </button>
                </div>

                {/* Forms Area */}
                <div className="md:col-span-2">
                    <AnimatePresence mode="wait">
                        {activeTab === 'profile' && (
                            <motion.div
                                key="profile"
                                initial={{ opacity: 0, x: 20 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -20 }}
                                className="bg-white dark:bg-brand-900 rounded-2xl border border-emerald-100 dark:border-brand-800 p-4 md:p-6 shadow-sm"
                            >





                                <form onSubmit={handleUpdateProfile} className="space-y-5">
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div className="space-y-1.5">
                                            <label className="text-[9px] md:text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Nome</label>
                                            <input
                                                type="text"
                                                value={fullName}
                                                onChange={(e) => setFullName(e.target.value)}
                                                placeholder="Ex: João Pedro"
                                                className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-100 dark:border-brand-800 bg-slate-50 dark:bg-brand-800 shadow-sm focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all dark:text-white text-xs"
                                            />
                                        </div>
                                        <div className="space-y-1.5">
                                            <label className="text-[9px] md:text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Apelido</label>
                                            <input
                                                type="text"
                                                value={nickname}
                                                onChange={(e) => setNickname(e.target.value)}
                                                placeholder="Ex: @joao_pedro"
                                                className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-100 dark:border-brand-800 bg-slate-50 dark:bg-brand-800 shadow-sm focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all dark:text-white text-xs"
                                            />
                                        </div>
                                    </div>

                                    <div className="space-y-1.5">
                                        <label className="text-[9px] md:text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Número de Telefone</label>
                                        <input
                                            type="tel"
                                            value={phoneNumber}
                                            onChange={(e) => setPhoneNumber(e.target.value)}
                                            placeholder="+258 8X XXX XXXX"
                                            className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-100 dark:border-brand-800 bg-slate-50 dark:bg-brand-800 shadow-sm focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all dark:text-white text-xs"
                                        />
                                    </div>

                                    <div className="space-y-1.5 border-t border-slate-100 dark:border-brand-800 pt-4">
                                        <label className="text-[9px] md:text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Email da Conta</label>
                                        <input
                                            type="email"
                                            value={user?.email || ''}
                                            disabled
                                            className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-100 dark:border-brand-800 bg-slate-100 dark:bg-brand-950/50 text-slate-400 cursor-not-allowed outline-none text-xs"
                                        />
                                        <p className="text-[9px] text-slate-400 italic ml-1">O e-mail não pode ser alterado por motivos de segurança.</p>
                                    </div>

                                    <button
                                        type="submit"
                                        disabled={loading}
                                        className="w-full sm:w-auto flex items-center justify-center gap-2 bg-emerald-600 text-white px-6 py-2.5 rounded-xl font-black text-[11px] md:text-xs hover:bg-emerald-700 transition-all shadow-md shadow-emerald-500/20 disabled:opacity-50"
                                    >
                                        {loading ? <Loader2 className="animate-spin" size={14} /> : <Save size={14} />}
                                        Salvar Mudanças
                                    </button>
                                </form>
                            </motion.div>
                        )}

                        {activeTab === 'security' && (
                            <motion.div
                                key="security"
                                initial={{ opacity: 0, x: 20 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -20 }}
                                className="bg-white dark:bg-brand-900 rounded-2xl border border-emerald-100 dark:border-brand-800 p-4 md:p-6 shadow-sm"
                            >
                                <h3 className="text-base md:text-lg font-black text-slate-900 dark:text-white mb-2 flex items-center gap-2">
                                    <Lock className="text-emerald-500" size={16} />
                                    Alterar Senha
                                </h3>
                                <div className="p-3 bg-amber-50 dark:bg-amber-900/10 rounded-xl border border-amber-100 dark:border-amber-900/20 mb-5">
                                    <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300 leading-relaxed italic">
                                        Dica de segurança: Recomendamos senhas com no mínimo 8 caracteres, incluindo números e símbolos para maior proteção.
                                    </p>
                                </div>

                                <form onSubmit={handleUpdatePassword} className="space-y-4">
                                    <div className="space-y-1.5">
                                        <label className="text-[9px] md:text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Senha Atual</label>
                                        <div className="relative">
                                            <input
                                                type={showCurrentPassword ? "text" : "password"}
                                                value={currentPassword}
                                                onChange={(e) => setCurrentPassword(e.target.value)}
                                                placeholder="••••••••"
                                                className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-100 dark:border-brand-800 bg-slate-50 dark:bg-brand-800 shadow-sm focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all dark:text-white text-xs pr-10"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-emerald-600 transition-colors"
                                            >
                                                {showCurrentPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                            </button>
                                        </div>
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-[9px] md:text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Nova Senha</label>
                                        <div className="relative">
                                            <input
                                                type={showNewPassword ? "text" : "password"}
                                                value={newPassword}
                                                onChange={(e) => setNewPassword(e.target.value)}
                                                placeholder="••••••••"
                                                className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-100 dark:border-brand-800 bg-slate-50 dark:bg-brand-800 shadow-sm focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all dark:text-white text-xs pr-10"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => setShowNewPassword(!showNewPassword)}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-emerald-600 transition-colors"
                                            >
                                                {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                            </button>
                                        </div>
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-[9px] md:text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Confirmar Nova Senha</label>
                                        <div className="relative">
                                            <input
                                                type={showConfirmPassword ? "text" : "password"}
                                                value={confirmPassword}
                                                onChange={(e) => setConfirmPassword(e.target.value)}
                                                placeholder="••••••••"
                                                className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-100 dark:border-brand-800 bg-slate-50 dark:bg-brand-800 shadow-sm focus:ring-2 focus:ring-emerald-500/20 outline-none transition-all dark:text-white text-xs pr-10"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-emerald-600 transition-colors"
                                            >
                                                {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                                            </button>
                                        </div>
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={loading || !newPassword || newPassword.length < 8 || newPassword !== confirmPassword}
                                        className="w-full sm:w-auto flex items-center justify-center gap-2 bg-slate-900 dark:bg-white dark:text-brand-900 text-white px-6 py-2.5 rounded-xl font-black text-[11px] md:text-xs hover:opacity-90 transition-all shadow-md shadow-black/10 disabled:opacity-50"
                                    >
                                        {loading ? <Loader2 className="animate-spin" size={14} /> : <Lock size={14} />}
                                        Atualizar Senha
                                    </button>
                                </form>
                            </motion.div>
                        )}

                        {activeTab === 'notifications' && (
                            <motion.div
                                key="notifications"
                                initial={{ opacity: 0, x: 20 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -20 }}
                                className="bg-white dark:bg-brand-900 rounded-2xl border border-emerald-100 dark:border-brand-800 p-6 space-y-6 shadow-sm"
                            >
                                <div className="text-center space-y-4">
                                    <div className="h-16 w-16 bg-emerald-50 dark:bg-brand-800 rounded-full flex items-center justify-center mx-auto text-emerald-600">
                                        <Bell size={32} />
                                    </div>
                                    <div className="flex items-center justify-center gap-2">
                                        <h3 className="text-lg font-black text-slate-900 dark:text-white">Notificações Push</h3>
                                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-widest border ${
                                            pushEnabled
                                                ? 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-950 dark:border-emerald-800'
                                                : notifPermission === 'denied'
                                                    ? 'bg-red-50 text-red-600 border-red-200 dark:bg-red-950 dark:border-red-800'
                                                    : 'bg-amber-50 text-amber-600 border-amber-200 dark:bg-amber-950 dark:border-amber-800'
                                        }`}>
                                            {pushEnabled ? 'Ativo' : notifPermission === 'denied' ? 'Bloqueado' : notifPermission === 'unsupported' ? 'Não suportado' : 'Inativo'}
                                        </span>
                                    </div>
                                    <p className="text-xs text-slate-400 max-w-sm mx-auto">
                                        Ative as notificações push neste dispositivo para receber alertas instantâneos de novas vendas, falhas e saques.
                                    </p>
                                    <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
                                        <button
                                            type="button"
                                            onClick={handleTogglePush}
                                            disabled={activatingPush || notifPermission === 'unsupported'}
                                            className={`w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 disabled:opacity-50 ${
                                                pushEnabled
                                                    ? 'bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800 hover:bg-red-100 dark:hover:bg-red-900/40'
                                                    : 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-lg shadow-emerald-500/20'
                                            }`}
                                        >
                                            {activatingPush ? <Loader2 size={14} className="animate-spin" /> : <Bell size={14} />}
                                            {activatingPush
                                                ? (pushEnabled ? 'A desativar...' : 'A ativar...')
                                                : pushEnabled
                                                    ? 'Desativar Notificações'
                                                    : 'Ativar Notificações'}
                                        </button>
                                        {pushEnabled && (
                                            <button
                                                type="button"
                                                onClick={handleTestPush}
                                                disabled={testingPush}
                                                className="w-full sm:w-auto px-5 py-2.5 rounded-xl border border-emerald-200 dark:border-brand-700 text-emerald-600 dark:text-emerald-400 text-xs font-black uppercase tracking-widest hover:bg-emerald-50 dark:hover:bg-brand-800 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                                            >
                                                {testingPush ? <Loader2 size={14} className="animate-spin" /> : <Bell size={14} />}
                                                Testar Notificação
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="p-4 bg-amber-50 dark:bg-amber-900/10 rounded-xl border border-amber-100 dark:border-amber-900/20 text-left max-h-96 overflow-y-auto custom-scrollbar">
                                    <div className="space-y-6">
                                        <div>
                                            <h4 className="text-xs font-black text-amber-800 dark:text-amber-200 uppercase tracking-wider mb-3 flex items-center gap-2">
                                                <Shield size={14} />
                                                TERMOS DA VELORA
                                            </h4>
                                            <ul className="text-[10px] md:text-xs font-medium text-amber-700 dark:text-amber-400 space-y-2 list-none">
                                                <li>• A VELORA é uma plataforma de venda de produtos digitais e físicos.</li>
                                                <li>• O usuário deve fornecer informações verdadeiras no cadastro.</li>
                                                <li>• Cada vendedor é responsável pelo produto que publica.</li>
                                                <li>• A plataforma atua apenas como intermediadora.</li>
                                                <li>• Não garantimos resultados prometidos por vendedores.</li>
                                                <li>• Contas podem ser suspensas em caso de violação das regras.</li>
                                            </ul>
                                        </div>
                                        <div>
                                            <h4 className="text-xs font-black text-amber-800 dark:text-amber-200 uppercase tracking-wider mb-3 flex items-center gap-2">
                                                <AlertCircle size={14} />
                                                POLÍTICA DE USO
                                            </h4>
                                            <ul className="text-[10px] md:text-xs font-medium text-amber-700 dark:text-amber-400 space-y-2 list-none">
                                                <li>• É proibida a venda de conteúdos pornográficos.</li>
                                                <li>• É proibida qualquer prática de golpe ou fraude.</li>
                                                <li>• Não são permitidos esquemas de pirâmide ou lucro garantido.</li>
                                                <li>• Produtos ilegais são estritamente proibidos.</li>
                                                <li>• Conteúdos ofensivos ou discriminatórios não são permitidos.</li>
                                                <li>• A plataforma pode remover conteúdos que violem as regras.</li>
                                            </ul>
                                        </div>
                                    </div>
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>
        </div>
    );
};



