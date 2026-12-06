import { useState, useEffect } from 'react';
// import { clearLocalDataIfNotAdmin } from './clearLocalData'; // removed unused import
import { supabase } from './supabase';
import { toast } from 'sonner';

// Key for offline product storage
const OFFLINE_PRODUCTS_KEY = 'velora_offline_products';

export const getActiveUserEmail = async (): Promise<string> => {
    try {
        const { data: sess } = await supabase.auth.getSession();
        if (sess?.session?.user?.email) {
            return sess.session.user.email.toLowerCase();
        }
    } catch {}

    const fake = localStorage.getItem('velora_fake_session');
    if (fake) {
        try {
            const parsed = JSON.parse(fake);
            if (parsed?.user?.email) return parsed.user.email.toLowerCase();
        } catch {}
    }

    return (import.meta.env.VITE_ADMIN_EMAIL || 'ofcdzin6@gmail.com').toLowerCase();
};

const getInitialLocalProducts = (): Product[] => {
    const stored = localStorage.getItem(OFFLINE_PRODUCTS_KEY) || localStorage.getItem('velora_products') || localStorage.getItem('evolux_offline_products') || localStorage.getItem('evolux_products');
    if (stored) {
        try {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed)) return parsed;
        } catch (e: unknown) {
            console.error('Failed to parse products from localStorage', e);
        }
    }
    return [];
};
export const sendLocalNotification = (title: string, options?: NotificationOptions) => {
    // Always show a toast in-app (styled by sonner)
    if (title.includes('Erro') || title.includes('Falha')) {
        toast.error(title, { description: options?.body });
    } else {
        toast.success(title, { description: options?.body });
    }

    // Try to send native browser notification for background/away state
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') {
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistration().then(async (reg) => {
                const targetReg = reg || (await navigator.serviceWorker.getRegistration('/firebase-cloud-messaging-push-scope'));
                if (targetReg) {
                    targetReg.showNotification(title, options);
                } else {
                    new Notification(title, options);
                }
            }).catch(() => {
                try { new Notification(title, options); } catch {}
            });
        } else {
            try { new Notification(title, options); } catch {}
        }
    }
};

// Shared type definitions
export type ProductType = 'Digital' | 'Fisico' | 'Serviço';
export type Category = 'Ebook' | 'Curso' | 'Mentoria' | 'Workshop' | 'Outro';

export interface Product {
    id: string;
    name: string;
    type: ProductType;
    category: Category;
    price: number;
    sales: number;
    revenue: number;
    status: 'Ativo' | 'Rascunho' | 'Arquivado';
    description?: string;
    phone?: string;
    salesLink?: string;
    pixel?: string;
    isMarketplaceEnabled: boolean;
    commission: number; // Percentage (0-100)
    affiliationType: 'Automatica' | 'Manual';
    image?: string;
    deliveryLink?: string; // Product deliverable link
    enableCountdown?: boolean; // Activate countdown timer
    user_email?: string; // Associated user email
    enableScarcity?: boolean; // Scarcity notifications toggle
    enableScarcityNotification?: boolean; // Scarcity notifications legacy toggle
    barColor?: string; // Countdown bar color
    createdAt: string;
}

export const mapSupabaseProduct = (row: any): Product => ({
    id: String(row.id || crypto.randomUUID()),
    name: row.name || 'Produto sem nome',
    type: (row.type as ProductType) || 'Digital',
    category: (row.category as Category) || 'Outro',
    price: Number(row.price) || 0,
    sales: Number(row.sales) || 0,
    revenue: Number(row.revenue) || 0,
    status: (row.status as Product['status']) || 'Ativo',
    description: row.description || '',
    phone: row.phone || '',
    salesLink: row.saleslink || row.salesLink || '',
    pixel: row.pixel || '',
    isMarketplaceEnabled: Boolean(row.ismarketplaceenabled ?? row.isMarketplaceEnabled ?? true),
    commission: Number(row.commission) || 0,
    affiliationType: (row.affiliationtype || row.affiliationType || 'Automatica') as Product['affiliationType'],
    image: row.image || '',
    deliveryLink: row.deliverylink || row.deliveryLink || '',
    enableCountdown: Boolean(row.enablecountdown ?? row.enableCountdown),
    enableScarcity: Boolean(row.enablescarcity ?? row.enableScarcity),
    enableScarcityNotification: Boolean(row.enablescarcitynotification ?? row.enableScarcityNotification ?? row.enablescarcity ?? row.enableScarcity),
    barColor: row.barcolor || row.barColor || '#007BFF',
    user_email: row.user_email || '',
    createdAt: row.createdat || row.createdAt || row.created_at || new Date().toISOString()
});

export const formatProductForSupabase = (p: Product, userEmail?: string) => ({
    id: p.id,
    name: p.name,
    type: p.type || 'Digital',
    category: p.category,
    price: Number(p.price) || 0,
    sales: Number(p.sales) || 0,
    revenue: Number(p.revenue) || 0,
    status: p.status || 'Ativo',
    description: p.description || '',
    phone: p.phone || '',
    saleslink: p.salesLink || '',
    pixel: p.pixel || '',
    ismarketplaceenabled: Boolean(p.isMarketplaceEnabled ?? true),
    commission: Number(p.commission) || 0,
    affiliationtype: p.affiliationType || 'Automatica',
    image: p.image || '',
    deliverylink: p.deliveryLink || '',
    enablecountdown: Boolean(p.enableCountdown),
    enablescarcity: Boolean(p.enableScarcity || p.enableScarcityNotification),
    enablescarcitynotification: Boolean(p.enableScarcityNotification || p.enableScarcity),
    barcolor: p.barColor || '#007BFF',
    user_email: p.user_email || userEmail || '',
    createdat: p.createdAt || new Date().toISOString()
});

const getInitialProducts = async (): Promise<Product[]> => {
    const localProducts = getInitialLocalProducts();
    try {
        const userEmail = await getActiveUserEmail();
        const ADMIN_EMAIL = (import.meta.env.VITE_ADMIN_EMAIL || 'ofcdzin6@gmail.com').toLowerCase();

        let query = supabase.from('products').select('*');
        if (userEmail && userEmail !== ADMIN_EMAIL) {
            query = query.eq('user_email', userEmail);
        }

        const { data, error } = await query;
        if (error) {
            console.warn('Could not fetch products from Supabase, using local fallback:', error);
            return localProducts;
        }

        if (data && Array.isArray(data)) {
            let remoteProducts = data.map(mapSupabaseProduct);

            // Fetch associated images from product_images table if present
            try {
                const { data: imgData, error: imgError } = await supabase.from('product_images').select('product_id,url');
                if (!imgError && imgData) {
                    const imgMap = new Map<string, string>();
                    (imgData as any[]).forEach(row => {
                        if (!imgMap.has(row.product_id)) imgMap.set(row.product_id, row.url);
                    });
                    remoteProducts = remoteProducts.map(p => ({
                        ...p,
                        image: p.image || imgMap.get(p.id) || '',
                    }));
                }
            } catch (e: unknown) {
                console.warn('Could not fetch product_images:', e);
            }

            // O banco de dados Supabase é a fonte da verdade para a conta
            remoteProducts.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
            return remoteProducts;
        }

        return localProducts;
    } catch (e: unknown) {
        console.warn('Failed to fetch products from Supabase:', e);
        return localProducts;
    }
};

let globalProducts: Product[] = getInitialLocalProducts(); 

const listeners = new Set<(products: Product[]) => void>();

export const useProductsStore = () => {
    const [products, setProducts] = useState<Product[]>(globalProducts);

    useEffect(() => {
        const listener = (newProducts: Product[]) => setProducts(newProducts);
        listeners.add(listener);

        const fetchProducts = async () => {
            const data = await getInitialProducts();
            if (data && Array.isArray(data)) {
                globalProducts = data;
                localStorage.setItem(OFFLINE_PRODUCTS_KEY, JSON.stringify(globalProducts));
                localStorage.setItem('velora_products', JSON.stringify(globalProducts));
                listeners.forEach(l => l(globalProducts));
            }
        };
        fetchProducts();

        return () => {
            listeners.delete(listener);
        };
    }, []);

    const updateProducts = (newProducts: Product[]) => {
        globalProducts = newProducts;
        localStorage.setItem(OFFLINE_PRODUCTS_KEY, JSON.stringify(globalProducts));
        localStorage.setItem('velora_products', JSON.stringify(globalProducts));
        listeners.forEach(l => l(globalProducts));
    };

    const addProduct = async (product: Product) => {
        const userEmail = await getActiveUserEmail();
        const completeProduct: Product = {
            ...product,
            price: Number(product.price) || 0,
            user_email: userEmail,
            createdAt: product.createdAt || new Date().toISOString()
        };

        // 1. Optimistic update: Guarantee immediate save to state and localStorage
        const updatedList = [completeProduct, ...globalProducts.filter(p => p.id !== completeProduct.id)];
        updateProducts(updatedList);

        // Preload checkout cache for immediate preview
        try {
            localStorage.setItem(`checkout_product_${completeProduct.id}`, JSON.stringify(completeProduct));
            if (completeProduct.image) {
                localStorage.setItem(`checkout_img_${completeProduct.id}`, completeProduct.image);
            }
        } catch {}

        sendLocalNotification('📦 Novo Produto Salvo!', {
            body: `O produto "${product.name}" foi criado e salvo com sucesso.`,
            icon: '/logo.png'
        });

        // 2. Persist to Supabase in background
        try {
            const dbPayload = formatProductForSupabase(completeProduct, userEmail);

            const { error } = await supabase.from('products').upsert(dbPayload, { onConflict: 'id' });
            if (error) {
                console.warn('Aviso ao sincronizar produto com Supabase:', error);
            }

            if (completeProduct.image) {
                await supabase.from('product_images').upsert({
                    product_id: completeProduct.id,
                    url: completeProduct.image
                }, { onConflict: 'product_id' }).catch((err: any) => console.warn('Aviso product_images:', err));
            }
        } catch (e: any) {
            console.warn('Falha de rede ao persistir no Supabase (salvo localmente):', e);
        }

        return completeProduct;
    };

    const deleteProduct = async (id: string) => {
        // Atualiza imediatamente local
        updateProducts(globalProducts.filter(p => p.id !== id));
        try {
            localStorage.removeItem(`checkout_product_${id}`);
            localStorage.removeItem(`checkout_img_${id}`);
        } catch {}
        toast.success('Produto removido com sucesso!');

        // Remove do Supabase de forma assíncrona
        try {
            await supabase.from('products').delete().eq('id', id);
            await supabase.from('product_images').delete().eq('product_id', id).catch(() => {});
        } catch (e: unknown) {
            console.warn('Erro ao remover produto do Supabase:', e);
        }
    };

    const editProduct = async (updatedProduct: Product) => {
        const oldProduct = globalProducts.find(p => p.id === updatedProduct.id);
        const userEmail = await getActiveUserEmail();
        const completeProduct: Product = {
            ...updatedProduct,
            price: Number(updatedProduct.price) || 0,
            user_email: updatedProduct.user_email || userEmail
        };

        // 1. Atualização imediata local
        updateProducts(globalProducts.map(p => (p.id === completeProduct.id ? completeProduct : p)));

        // Update checkout cache so any checkout opened or refreshed immediately reflects the new price & details
        try {
            localStorage.setItem(`checkout_product_${completeProduct.id}`, JSON.stringify(completeProduct));
            if (completeProduct.image) {
                localStorage.setItem(`checkout_img_${completeProduct.id}`, completeProduct.image);
            }
        } catch {}

        if (oldProduct && oldProduct.status !== 'Ativo' && completeProduct.status === 'Ativo') {
            sendLocalNotification('✅ Produto Aprovado!', {
                body: `O produto "${completeProduct.name}" agora está Ativo.`,
                icon: '/logo.png'
            });
        } else {
            toast.success('Produto atualizado com sucesso!');
        }

        // 2. Sincroniza no Supabase
        try {
            const dbPayload = formatProductForSupabase(completeProduct, completeProduct.user_email || userEmail);

            const { error } = await supabase.from('products').upsert(dbPayload, { onConflict: 'id' });
            if (error) {
                console.warn('Erro ao atualizar produto no Supabase:', error);
                toast.error('Aviso: Falha ao sincronizar produto no banco de dados', { description: error.message });
            }

            if (completeProduct.image) {
                await supabase.from('product_images').upsert({
                    product_id: completeProduct.id,
                    url: completeProduct.image
                }, { onConflict: 'product_id' }).catch(() => {});
            }
        } catch (e: unknown) {
            console.warn('Erro ao atualizar produto no Supabase:', e);
        }
    };

    return { products, addProduct, deleteProduct, editProduct, updateProducts };
};

// --- Affiliates Store ---

export interface AffiliateRequest {
    id: string;
    productId: string;
    productName: string;
    userName: string;
    userEmail: string;
    status: 'Pendente' | 'Aprovado' | 'Rejeitado';
    requestedAt: string;
    commission: number;
}

const AFFILIATES_STORAGE_KEY = 'velora_affiliate_requests';

const initialRequests: AffiliateRequest[] = [];

const getInitialRequests = (): AffiliateRequest[] => {
    const stored = localStorage.getItem(AFFILIATES_STORAGE_KEY) || localStorage.getItem('evolux_affiliate_requests');
    if (stored) {
        try {
            return JSON.parse(stored);
        } catch (e: unknown) {
            console.error('Failed to parse requests from localStorage', e);
        }
    }
    return initialRequests;
};

let globalRequests = getInitialRequests();
const requestListeners = new Set<(requests: AffiliateRequest[]) => void>();

export const useAffiliatesStore = () => {
    const [requests, setRequests] = useState<AffiliateRequest[]>(globalRequests);

    useEffect(() => {
        const listener = (newRequests: AffiliateRequest[]) => setRequests(newRequests);
        requestListeners.add(listener);
        return () => {
            requestListeners.delete(listener);
        };
    }, []);

    const updateRequests = (newRequests: AffiliateRequest[]) => {
        globalRequests = newRequests;
        localStorage.setItem(AFFILIATES_STORAGE_KEY, JSON.stringify(globalRequests));
        requestListeners.forEach(l => l(globalRequests));
    };

    const addRequest = (request: Omit<AffiliateRequest, 'id' | 'requestedAt' | 'status'>) => {
        const newReq: AffiliateRequest = {
            ...request,
            id: `REQ-${Math.floor(Math.random() * 10000)}`,
            requestedAt: new Date().toISOString().split('T')[0],
            status: 'Pendente'
        };
        updateRequests([newReq, ...globalRequests]);
    };

    const approveRequest = (id: string) => {
        updateRequests(globalRequests.map(r => r.id === id ? { ...r, status: 'Aprovado' } : r));
    };

    const rejectRequest = (id: string) => {
        updateRequests(globalRequests.map(r => r.id === id ? { ...r, status: 'Rejeitado' } : r));
    };

    return { requests, addRequest, approveRequest, rejectRequest };
};

// --- Marketing Store ---

export interface Coupon {
  // New flag to control scarcity notification toggle
  enableScarcity?: boolean;
    id: string;
    code: string;
    discount: number;
    type: 'Percentage' | 'Fixed';
    productId: string; // "all" or specific PRD-ID
    status: 'Ativo' | 'Inativo';
    uses: number;
}

export interface MarketingCampaign {
    id: string;
    name: string;
    type: 'Email' | 'Whatsapp' | 'Ads';
    status: 'Ativo' | 'Pausado';
    leads: number;
    conversions: number;
    spend: number;
}

const COUPONS_STORAGE_KEY = 'velora_coupons';
const CAMPAIGNS_STORAGE_KEY = 'velora_campaigns';

const initialCoupons: Coupon[] = [];

const initialCampaigns: MarketingCampaign[] = [];

export const useMarketingStore = () => {
    const [coupons, setCoupons] = useState<Coupon[]>(() => {
        const stored = localStorage.getItem(COUPONS_STORAGE_KEY) || localStorage.getItem('evolux_coupons');
        return stored ? JSON.parse(stored) : initialCoupons;
    });

    const [campaigns, setCampaigns] = useState<MarketingCampaign[]>(() => {
        const stored = localStorage.getItem(CAMPAIGNS_STORAGE_KEY) || localStorage.getItem('evolux_campaigns');
        return stored ? JSON.parse(stored) : initialCampaigns;
    });

    useEffect(() => {
        localStorage.setItem(COUPONS_STORAGE_KEY, JSON.stringify(coupons));
    }, [coupons]);

    useEffect(() => {
        localStorage.setItem(CAMPAIGNS_STORAGE_KEY, JSON.stringify(campaigns));
    }, [campaigns]);

    const addCoupon = (coupon: Omit<Coupon, 'id' | 'uses'>) => {
        const newCoupon: Coupon = {
            ...coupon,
            id: `CPN-${Math.floor(Math.random() * 10000)}`,
            uses: 0
        };
        setCoupons([newCoupon, ...coupons]);
    };

    const deleteCoupon = (id: string) => {
        setCoupons(coupons.filter(c => c.id !== id));
    };

    const addCampaign = (campaign: Omit<MarketingCampaign, 'id' | 'leads' | 'conversions'>) => {
        const newCamp: MarketingCampaign = {
            ...campaign,
            id: `CMP-${Math.floor(Math.random() * 10000)}`,
            leads: 0,
            conversions: 0
        };
        setCampaigns([newCamp, ...campaigns]);
    };

    return { coupons, addCoupon, deleteCoupon, campaigns, addCampaign };
};

// --- Transactions Store ---

export interface Transaction {
    id: string;
    type: 'payment' | 'withdrawal';
    amount: number;
    phone: string;
    method: 'M-Pesa' | 'e-Mola';
    status: 'Pendente' | 'Concluído' | 'Falhou';
    reference: string;
    description?: string;
    customerName?: string;
    customerEmail?: string;
    createdAt: string;
    device?: 'Mobile' | 'Desktop';
    failureReason?: string;
}

const TRANSACTIONS_STORAGE_KEY = 'velora_transactions';

const getInitialTransactions = (): Transaction[] => {
    const stored = localStorage.getItem(TRANSACTIONS_STORAGE_KEY) || localStorage.getItem('evolux_transactions');
    if (stored) {
        try {
            return JSON.parse(stored);
        } catch (e: unknown) {
            console.error('Failed to parse transactions', e);
        }
    }
    return [];
};

let globalTransactions = getInitialTransactions();
const transactionListeners = new Set<(txs: Transaction[]) => void>();
let globalRealtimeConnected = false;
const realtimeListeners = new Set<(connected: boolean) => void>();
const setRealtimeConnected = (v: boolean) => {
    globalRealtimeConnected = v;
    realtimeListeners.forEach(l => l(v));
};

let globalChannel: any = null;
let globalFetchTransactions: (() => Promise<void>) | null = null;

const ensureRealtimeSubscribed = (fetchFn: () => Promise<void>) => {
    globalFetchTransactions = fetchFn;
    if (globalChannel) return;

    try {
        globalChannel = supabase
            .channel('velora-transactions-rt')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions' }, (payload: any) => {
                if (globalFetchTransactions) globalFetchTransactions();

                const tx = payload.new || {};
                const val = tx.amount ? Number(tx.amount).toLocaleString('pt-PT') : '?';
                const mth = tx.method || 'Gateway';
                const customer = tx.customerName || tx.customername || 'Cliente';

                if (tx.type === 'payment') {
                    if (tx.status === 'Pendente' && payload.eventType === 'INSERT') {
                        sendLocalNotification('⏳ Nova venda iniciada!', {
                            body: `${customer} · ${val} MT via ${mth} — aguardando confirmação`,
                            icon: '/logo.png'
                        });
                    } else if (tx.status === 'Concluído') {
                        sendLocalNotification('🎉 Venda aprovada!', {
                            body: `Venda de ${val} MT via ${mth}`,
                            icon: '/logo.png'
                        });
                    } else if (tx.status === 'Falhou') {
                        sendLocalNotification('❌ Pagamento falhado', {
                            body: `${customer} · ${val} MT via ${mth} — falhou`,
                            icon: '/logo.png'
                        });
                    }
                }

                if (tx.type === 'withdrawal' && tx.status === 'Concluído') {
                    sendLocalNotification('💸 Levantamento Aprovado!', {
                        body: `Saque de ${val} MZN concluído com sucesso.`,
                        icon: '/logo.png'
                    });
                }
            })
            .on('broadcast', { event: 'test_push' }, (payload: any) => {
                const val = Number(payload.payload?.amount || 0).toLocaleString('pt-PT');
                sendLocalNotification('🎉 Venda aprovada!', {
                    body: `Venda de ${val} MT via ${payload.payload?.method || 'Gateway'}`,
                    icon: '/logo.png'
                });
            })
            .subscribe((status: string) => {
                if (status === 'SUBSCRIBED') {
                    setRealtimeConnected(true);
                    console.log('✅ Realtime VELORA conectado');
                } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
                    setRealtimeConnected(false);
                    console.warn('⚠️ Realtime desconectado, reconectando em 5s...');
                    setTimeout(() => {
                        if (globalChannel) {
                            try { supabase.removeChannel(globalChannel); } catch {}
                            globalChannel = null;
                        }
                        if (globalFetchTransactions) ensureRealtimeSubscribed(globalFetchTransactions);
                    }, 5000);
                }
            });
    } catch (e: unknown) {
        setRealtimeConnected(false);
        console.warn('Falha ao assinar canal em tempo real do Supabase:', e);
    }
};

export const initTransactionsRealtime = () => {
    ensureRealtimeSubscribed(async () => {
        try {
            const { data } = await supabase.from('transactions').select('*').order('createdat', { ascending: false });
            if (data && Array.isArray(data)) {
                const mapped = data.map((tx: any) => ({
                    ...tx,
                    customerName: tx.customerName || tx.customername || 'Cliente',
                    customerEmail: tx.customerEmail || tx.customeremail || '',
                    failureReason: tx.failureReason || tx.failurereason,
                    amount: Number(tx.amount),
                    createdAt: tx.createdAt || tx.created_at || tx.createdat
                }));
                globalTransactions = mapped;
                localStorage.setItem(TRANSACTIONS_STORAGE_KEY, JSON.stringify(globalTransactions));
                transactionListeners.forEach(l => l(globalTransactions));
            }
        } catch {}
    });
};

export const useTransactionsStore = () => {
    const [transactions, setTransactions] = useState<Transaction[]>(globalTransactions);
    const [isRealtimeConnected, setIsRealtimeConnected] = useState(globalRealtimeConnected);

    const updateTransactions = (newTxs: Transaction[]) => {
        globalTransactions = newTxs;
        localStorage.setItem(TRANSACTIONS_STORAGE_KEY, JSON.stringify(globalTransactions));
        transactionListeners.forEach(l => l(globalTransactions));
    };

    useEffect(() => {
        const listener = (newTxs: Transaction[]) => setTransactions(newTxs);
        const rtListener = (v: boolean) => setIsRealtimeConnected(v);
        transactionListeners.add(listener);
        realtimeListeners.add(rtListener);

        const fetchTransactions = async () => {
            try {
                let query = supabase.from('transactions').select('*').order('createdat', { ascending: false });
                
                // Multi-Tenant Isolation
                const { data: sess } = await supabase.auth.getSession();
                const userEmail = sess?.session?.user?.email;
                const ADMIN_EMAIL = (import.meta.env.VITE_ADMIN_EMAIL || 'ofcdzin6@gmail.com').toLowerCase();
                
                if (userEmail && userEmail.toLowerCase() !== ADMIN_EMAIL) {
                    query = query.or(`customeremail.eq.${userEmail},customeremail.is.null`);
                }

                const { data, error } = await query;
                
                if (error) throw error;

                if (data && data.length > 0) {
                    const mapped = data.map((tx: any) => ({
                        ...tx,
                        customerName: tx.customerName || tx.customername || 'Cliente',
                        customerEmail: tx.customerEmail || tx.customeremail || '',
                        failureReason: tx.failureReason || tx.failurereason,
                        amount: Number(tx.amount),
                        createdAt: tx.createdAt || tx.created_at || tx.createdat
                    }));
                    updateTransactions(mapped);
                } else {
                    const { data: allData, error: allErr } = await supabase.from('transactions').select('*').order('createdat', { ascending: false });
                    if (!allErr && allData && Array.isArray(allData)) {
                        const mapped = allData.map((tx: any) => ({
                            ...tx,
                            customerName: tx.customerName || tx.customername || 'Cliente',
                            customerEmail: tx.customerEmail || tx.customeremail || '',
                            failureReason: tx.failureReason || tx.failurereason,
                            amount: Number(tx.amount),
                            createdAt: tx.createdAt || tx.created_at || tx.createdat
                        }));
                        updateTransactions(mapped);
                    }
                }
            } catch (err) {
                console.warn('Erro ao conectar ao Supabase (usando localStorage como backup offline):', err);
                const local = getInitialTransactions();
                updateTransactions(local);
            }
        };

        fetchTransactions();

        // ─── Conectar ao canal Realtime singleton compartilhado ───
        ensureRealtimeSubscribed(fetchTransactions);

        // Recarrega ao voltar ao app (ex: mobile background)
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') fetchTransactions();
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);

        return () => {
            transactionListeners.delete(listener);
            realtimeListeners.delete(rtListener);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, []);

    const addTransaction = async (tx: Omit<Transaction, 'createdAt'>) => {
        const isMobile = typeof navigator !== 'undefined' && /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
        const newTx: Transaction = {
            ...tx,
            device: tx.device || (isMobile ? 'Mobile' : 'Desktop'),
            createdAt: new Date().toISOString()
        };
        
        // Atualização otimista local
        updateTransactions([newTx, ...globalTransactions]);
        
        // Notifications
        if (newTx.type === 'withdrawal') {
            const val = Number(newTx.amount).toLocaleString('pt-PT');
            sendLocalNotification('🏦 Levantamento Solicitado!', {
                body: `Sua solicitação de saque de ${val} MZN foi enviada. Processando B2C automático...`,
                icon: '/logo.png'
            });
        }

        // Grava no Supabase de forma assíncrona
        try {
            const { error } = await supabase
                .from('transactions')
                .upsert([{
                    id: newTx.id,
                    type: newTx.type,
                    amount: newTx.amount,
                    phone: newTx.phone,
                    method: newTx.method,
                    status: newTx.status,
                    reference: newTx.reference,
                    description: newTx.description,
                    customername: newTx.customerName || 'Cliente',
                    customeremail: newTx.customerEmail || '',
                    device: newTx.device,
                    createdat: newTx.createdAt
                }], { onConflict: 'id' });
            if (error) {
                console.warn('Erro ao inserir transação no Supabase:', error);
            }
        } catch (err) {
            console.warn('Falha de rede ao persistir transação no Supabase:', err);
        }
    };

    const updateTransactionStatus = async (id: string, status: Transaction['status'], failureReason?: string) => {
        const tx = globalTransactions.find(t => t.id === id);
        const updated = globalTransactions.map(t =>
            t.id === id ? { ...t, status, ...(failureReason ? { failureReason } : {}) } : t
        );
        updateTransactions(updated);
        
        // Local Notification for withdrawal approval if not coming from realtime
        if (tx && tx.type === 'withdrawal' && tx.status !== 'Concluído' && status === 'Concluído') {
            const val = Number(tx.amount).toLocaleString('pt-PT');
            sendLocalNotification('💸 Levantamento Aprovado!', {
                body: `O seu saque de ${val} MZN foi concluído com sucesso.`,
                icon: '/logo.png'
            });
        }
        try {
        const updatePayload: any = { status };
        if (failureReason) updatePayload.failurereason = failureReason;
        await supabase
            .from('transactions')
            .update(updatePayload)
            .eq('id', id);
        } catch (e: unknown) {
            console.warn('Erro ao atualizar status no Supabase:', e);
        }
    };

    return { transactions, addTransaction, updateTransactionStatus, isRealtimeConnected };
};

