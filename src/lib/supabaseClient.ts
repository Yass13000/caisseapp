import { createClient } from '@supabase/supabase-js';
import { attachBadgeRealtime, badgeFetch, startDeviceBadge } from './deviceBadge';
import { menuCacheFetch } from './menuCacheFetch';
import { secoursFetch } from './carteSecours';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: {
    // Lectures du menu par le relais avec cache, le reste comme avant ; internet coupé : dernière carte connue
    fetch: secoursFetch({ supabaseUrl }, menuCacheFetch({ supabaseUrl, anonKey: supabaseAnonKey }, badgeFetch({
      app: 'caisse',
      supabaseUrl,
      anonKey: supabaseAnonKey,
      restaurantId: () => {
        try {
          return getActiveRestaurantId();
        } catch { return null; }
      },
    }))),
  },
});
attachBadgeRealtime(supabase);
startDeviceBadge();

// On exporte RESTAURANT_ID pour qu'il soit accessible partout
// Priorité au localStorage (pour l'admin/borne), sinon fallback sur la variable d'environnement
export const RESTAURANT_ID = typeof window !== 'undefined' 
  ? (localStorage.getItem('admin_override_restaurant_id') || import.meta.env.VITE_RESTAURANT_ID)
  : import.meta.env.VITE_RESTAURANT_ID;

export const getActiveRestaurantId = (): string => {
  if (typeof window !== 'undefined') {
    if ((window as any).electronAPI?.getSetting) {
      const electronId = (window as any).electronAPI.getSetting('pos_restaurant_id', null);
      if (electronId && electronId !== 'undefined' && electronId !== 'null') {
        return electronId;
      }
    }
    const localPosId = localStorage.getItem('pos_restaurant_id');
    if (localPosId && localPosId !== 'undefined' && localPosId !== 'null') {
      return localPosId;
    }
    const overrideId = localStorage.getItem('admin_override_restaurant_id');
    if (overrideId && overrideId !== 'undefined' && overrideId !== 'null') {
      return overrideId;
    }
  }
  return RESTAURANT_ID || '';
};