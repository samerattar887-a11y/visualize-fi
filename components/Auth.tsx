
import React, { createContext, useState, useContext, ReactNode, useEffect, useMemo, useRef } from 'react';
import { supabase } from '../services/supabaseClient';
import { User, GeneralSettings } from '../types';
import { useQueryClient } from '@tanstack/react-query';

// Helper functions kept for compatibility
export function toCamel(o: any): any {
    if (o === null || o === undefined) return o;
    if (Array.isArray(o)) return o.map(toCamel);
    if (typeof o === 'object') {
        const n: any = {};
        Object.keys(o).forEach((k) => {
            const camelK = k.replace(/_([a-z])/g, (g) => g[1].toUpperCase());
            n[camelK] = toCamel(o[k]);
        });
        return n;
    }
    return o;
}

// Robust Error Message Parser
export const getFriendlyErrorMessage = (error: any): string => {
    if (!error) return 'حدث خطأ غير معروف';
    
    const msg = (error.message || error.toString()).toLowerCase();
    const code = error.code;

    // Network & Connectivity
    if (msg.includes('failed to fetch') || msg.includes('network request failed') || msg.includes('connection error')) {
        return 'فشل الاتصال بالخادم. يرجى التحقق من اتصال الإنترنت.';
    }
    
    // Postgres Error Codes
    if (code === '23505') { // Unique violation
        return 'هذه البيانات موجودة مسبقاً (تكرار في السجل).';
    }
    if (code === '42501') { // RLS violation
        return 'ليس لديك صلاحية للقيام بهذا الإجراء.';
    }
    if (code === '23503') { // Foreign key violation
        return 'البيانات المرتبطة غير موجودة أو تم حذفها.';
    }
    if (code === 'PGRST116') { // JSON/Single result error
        return 'لم يتم العثور على البيانات المطلوبة.';
    }

    // Supabase specific
    if (msg.includes('row-level security')) {
        return 'خطأ في الصلاحيات الأمنية (RLS).';
    }
    
    // Storage
    if (msg.includes('the object exceeded the maximum allowed size')) {
        return 'حجم الملف كبير جداً. الحد الأقصى المسموح به تم تجاوزه.';
    }

    return msg; // Fallback to original message if no match
};

export const uploadFile = async (file: File, path: string, onProgress?: (p: number) => void, bucket = 'images'): Promise<string> => {
    const timestamp = Date.now();
    // Sanitize filename
    const cleanName = file.name.replace(/[^a-zA-Z0-9.]/g, '_');
    const fileName = `${path}${timestamp}_${cleanName}`;
    
    if (onProgress) onProgress(10);
    
    const { error } = await supabase.storage.from(bucket).upload(fileName, file, { 
        cacheControl: '3600', 
        upsert: false 
    });
    
    if (error) throw error;
    if (onProgress) onProgress(100);
    
    const { data: { publicUrl } } = supabase.storage.from(bucket).getPublicUrl(fileName);
    return publicUrl;
};

export const deleteFileByUrl = async (url: string) => {
    if (!url) return;
    try {
        const urlObj = new URL(url);
        const pathParts = urlObj.pathname.split('/');
        const bucketIndex = pathParts.findIndex(p => p === 'public');
        if (bucketIndex === -1 || bucketIndex + 2 >= pathParts.length) return;
        const bucket = pathParts[bucketIndex + 1];
        const filePath = pathParts.slice(bucketIndex + 2).join('/');
        await supabase.storage.from(bucket).remove([filePath]);
    } catch (e) { console.error("Error deleting file", e); }
};

interface AuthContextType {
    user: User | null;
    login: (email: string, pass: string) => Promise<{ status: 'SUCCESS' | 'ERROR', message?: string }>;
    logout: () => Promise<void>;
    loading: boolean;
    isAdmin: boolean;
    isSuperAdmin: boolean;
}

// Deprecated DbContext interface
interface DbContextType {
    generalSettings: GeneralSettings;
    saveDoc: (tableName: string, data: any) => Promise<any>;
    deleteDoc: (tableName: string, id: string) => Promise<void>;
    loading: boolean;
    // Legacy mapping for compatibility
    funnels: any[]; salesFunnels: any[]; offerFunnels: any[]; leads: any[]; 
    dashboardStats: any; offerParticipants: any[]; notifications: any[];
    fetchStats: () => void; fetchOfferParticipants: () => void;
    markNotificationsAsRead: (ids: string[]) => Promise<void>;
    updateCurrentUser: (data: Partial<User>) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);
const DbContext = createContext<DbContextType | null>(null);

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) throw new Error('useAuth must be used within an AuthProvider');
    return context;
};

export const useDb = () => {
    const context = useContext(DbContext);
    return context || { 
        loading: false, funnels: [], salesFunnels: [], offerFunnels: [], leads: [], 
        dashboardStats: { totalLeads: 0, totalOrders: 0, totalSalesValue: 0 },
        generalSettings: {}, offerParticipants: [], notifications: [],
        saveDoc: async () => {}, deleteDoc: async () => {}, fetchStats: () => {}, 
        fetchOfferParticipants: () => {}, markNotificationsAsRead: async () => {},
        updateCurrentUser: async () => {}
    };
};

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true); 
    const [generalSettings, setGeneralSettings] = useState<GeneralSettings>({});
    
    const userIdRef = useRef<string | undefined>(undefined);
    const queryClient = useQueryClient();

    useEffect(() => {
        userIdRef.current = user?.id;
    }, [user]);

    // 1. Auth Check - Optimized with Safety Timeout
    useEffect(() => {
        let mounted = true;
        
        // Safety timeout to prevent infinite loading loop if Supabase response is slow/stuck
        const safetyTimeout = setTimeout(() => {
            if (mounted && loading) {
                console.warn("Auth check timed out, forcing load completion to prevent freeze.");
                setLoading(false);
            }
        }, 5000); // 5 seconds max wait

        const checkUser = async () => {
            try {
                const { data: { session } } = await supabase.auth.getSession();
                if (session?.user && mounted) {
                    const { data: profile } = await supabase.from('profiles').select('*').eq('id', session.user.id).single();
                    if (profile) {
                        const camelProfile = toCamel(profile);
                        setUser(camelProfile);
                        userIdRef.current = camelProfile.id;
                    }
                }
            } catch (e) { 
                console.error("Auth Check Error", e); 
            } finally {
                if (mounted) setLoading(false);
            }
        };
        checkUser();

        const { data: authListener } = supabase.auth.onAuthStateChange(async (event, session) => {
            if (!mounted) return;
            
            // Optimization: If ID hasn't changed, ignore.
            if (session?.user?.id && session.user.id === userIdRef.current && event !== 'SIGNED_IN') {
                setLoading(false);
                return;
            }

            if (session?.user) {
                const { data: profile } = await supabase.from('profiles').select('*').eq('id', session.user.id).single();
                if (profile) {
                    const camelProfile = toCamel(profile);
                    setUser(camelProfile);
                    userIdRef.current = camelProfile.id;
                }
            } else {
                setUser(null);
                userIdRef.current = undefined;
            }
            setLoading(false);
        });
        
        return () => { 
            mounted = false; 
            clearTimeout(safetyTimeout);
            authListener.subscription.unsubscribe(); 
        };
    }, []);

    // Fetch General Settings once
    useEffect(() => {
        const fetchSettings = async () => {
            const { data } = await supabase.from('general_settings').select('*').maybeSingle();
            if (data) setGeneralSettings(toCamel(data));
        };
        fetchSettings();
    }, []);

    const login = async (email: string, pass: string) => {
        const { error } = await supabase.auth.signInWithPassword({ email, password: pass });
        if (error) return { status: 'ERROR' as const, message: error.message };
        return { status: 'SUCCESS' as const };
    };

    const logout = async () => {
        await supabase.auth.signOut();
        setUser(null);
        userIdRef.current = undefined;
        // Don't wait for cache clear, do it detached
        queryClient.clear();
    };

    // --- Optimized DB Context Implementation (No Await on Invalidation) ---
    const saveDoc = async (tableName: string, data: any) => {
        const mapping: Record<string, string> = {
            'funnels': 'funnels', 'leads': 'leads', 'orders': 'orders', 
            'salesFunnels': 'sales_funnels', 'offerFunnels': 'offer_funnels',
            'generalSettings': 'general_settings', 'adAccounts': 'ad_accounts',
            'monitoredPosts': 'monitored_posts', 'pageCustomizationSettings': 'page_customization_settings',
            'notifications': 'notifications', 'botSettings': 'bot_settings',
            'homePageSettings': 'home_page_settings', 'homePageBotSettings': 'home_page_bot_settings',
            'loginPageSettings': 'login_page_settings', 'integrationSettings': 'integration_settings'
        };
        const table = mapping[tableName] || tableName;
        const payload = { ...data };
        if (!payload.id) delete payload.id;
        
        const snakePayload: any = {};
        Object.keys(payload).forEach(key => {
            const snakeKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
            snakePayload[snakeKey] = payload[key];
        });

        // 1. Perform Write
        const { data: res, error } = await supabase.from(table).upsert(snakePayload).select().single();
        if (error) throw error;

        // 2. Fire and Forget Invalidation (Fixes the "Freeze" / "Safnah")
        // We do NOT await this. We let the UI update optimisticly or eventually.
        const queryKey = tableName;
        queryClient.invalidateQueries({ queryKey: [queryKey] });
        
        if (['leads', 'orders', 'offerFunnels', 'salesFunnels', 'funnels'].includes(tableName)) {
            queryClient.invalidateQueries({ queryKey: ['dashboardStats'] });
        }

        return toCamel(res);
    };

    const deleteDoc = async (tableName: string, id: string) => {
        const mapping: Record<string, string> = {
            'funnels': 'funnels', 'salesFunnels': 'sales_funnels', 'offerFunnels': 'offer_funnels', 'adAccounts': 'ad_accounts',
            'monitoredPosts': 'monitored_posts', 'orders': 'orders'
        };
        const table = mapping[tableName] || tableName;
        
        // 1. Perform Delete
        await supabase.from(table).delete().eq('id', id);

        // 2. Fire and Forget Invalidation
        const queryKey = tableName;
        queryClient.invalidateQueries({ queryKey: [queryKey] });
        queryClient.invalidateQueries({ queryKey: ['dashboardStats'] });
    };

    const markNotificationsAsRead = async (ids: string[]) => {
        if(ids.length === 0) return;
        await supabase.from('notifications').update({ is_read: true }).in('id', ids);
        // Fire and forget
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };

    const updateCurrentUser = async (data: Partial<User>) => {
        if(!user) return;
        await saveDoc('users', { ...data, id: user.id });
        setUser(prev => prev ? ({...prev, ...data}) : null);
    };

    const authContextValue = useMemo(() => ({
        user, login, logout, loading,
        isAdmin: user?.role === 'SUPER_ADMIN' || user?.role === 'PREMIUM_ADMIN',
        isSuperAdmin: user?.role === 'SUPER_ADMIN'
    }), [user, loading]);

    const dbContextValue = useMemo(() => ({
        generalSettings, saveDoc, deleteDoc, loading: false,
        funnels: [], salesFunnels: [], offerFunnels: [], leads: [], 
        dashboardStats: { totalLeads: 0, totalOrders: 0, totalSalesValue: 0 },
        offerParticipants: [], notifications: [],
        fetchStats: () => {}, fetchOfferParticipants: () => {}, markNotificationsAsRead,
        updateCurrentUser
    }), [generalSettings]);

    return (
        <AuthContext.Provider value={authContextValue}>
            <DbContext.Provider value={dbContextValue}>
                {children}
            </DbContext.Provider>
        </AuthContext.Provider>
    );
};
