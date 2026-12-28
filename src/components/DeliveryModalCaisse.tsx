// @ts-nocheck
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, Phone, User, Check, X, Loader2, Search, Users, AlertTriangle, RefreshCw, Plus, Save } from 'lucide-react';
import { toast } from 'sonner';
import { supabase, RESTAURANT_ID, getActiveRestaurantId } from '@/lib/supabaseClient';
import { ClientOrderHistory } from '@/components/ClientOrderHistory';
import { getLoyaltyScope } from '@/lib/loyaltyPoints';
import { HelpButton } from '@/components/help/HelpCenter';
import { NumPadInput } from '@/components/NumPadInput';
import { chercherAdresses, distanceLivraisonKm, type Adresse } from '@/lib/rechercheAdresse';
import { lectureRateeMot } from '@/components/LectureRatee';

const CLIENT_PROFILE_COLUMNS = 'id, restaurant_id, customer_name, phone, email, address, address_complement, blocked, created_at';
const CONFIG_CACHE_TTL_MS = 10 * 60 * 1000;
const CLIENTS_CACHE_TTL_MS = 2 * 60 * 1000;

const deliveryConfigCache = new Map<string, { at: number; coords: { lat: number; lng: number } | null; zones: any[] }>();
const deliveryClientsCache = new Map<string, { at: number; clients: any[] }>();

/**
 * Franchise : les clients sont communs à tous les restaurants du groupe (une seule appli).
 * Un même client peut avoir une fiche dans plusieurs restaurants : on n'en garde qu'une,
 * celle de ce restaurant si elle existe, sinon celle du compte (restaurant principal).
 */
const groupRestoIds = async (restoId: string): Promise<{ ids: string[]; account: string }> => {
  const scope = await getLoyaltyScope(restoId);
  const ids = scope.group.length ? scope.group : [restoId];
  return { ids, account: scope.account || restoId };
};
/**
 * Enregistre la fiche d'un client POUR CE restaurant. Si le client vient d'un autre restaurant du
 * groupe (pas de fiche ici), on crée sa fiche locale au lieu de modifier son compte commun :
 * une adresse de livraison ponctuelle ne remplace plus l'adresse de son compte dans l'appli.
 */
const saveClientHere = async (client: any, restoId: string, fields: Record<string, unknown>) => {
  // Client absent de la liste chargée : sa vraie fiche est relue (ici, sinon celle du compte)
  if (client?.id && !client.restaurant_id) {
    const { data: rows } = await supabase.from('profiles').select('*').eq('id', client.id);
    const here = (rows || []).find((r: any) => r.restaurant_id === restoId);
    client = here || (rows || [])[0] || { ...client, restaurant_id: restoId };
  }
  if (!client || client.restaurant_id === restoId) {
    return supabase.from('profiles').update(fields)
      .eq('id', client?.id).eq('restaurant_id', restoId).select('*').single();
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await supabase.from('profiles').insert([{
      id: client.id,
      restaurant_id: restoId,
      email: client.email || '',
      role: 'client',
      loyalty_points: 0,
      loyalty_code: String(Math.floor(100000 + Math.random() * 900000)),
      blocked: client.blocked === true,
      ...fields,
    }]).select('*').single();
    if (!res.error || res.error.code !== '23505') return res;
    // Fiche locale créée entre-temps : on la met à jour
    const upd = await supabase.from('profiles').update(fields)
      .eq('id', client.id).eq('restaurant_id', restoId).select('*').maybeSingle();
    if (upd.data) return { data: upd.data, error: null } as any;
  }
  return { data: null, error: { message: 'Fiche client non enregistrée' } } as any;
};

const dedupeClients = (rows: any[], restoId: string, account: string): any[] => {
  const rank = (r: any) => (r.restaurant_id === restoId ? 0 : r.restaurant_id === account ? 1 : 2);
  const byId = new Map<string, any>();
  for (const r of rows) {
    const prev = byId.get(r.id);
    if (!prev || rank(r) < rank(prev)) byId.set(r.id, r);
  }
  return [...byId.values()];
};

const generateUUID = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    var r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
};

// Recherche et distance par la route : src/lib/rechercheAdresse.ts, identique à l'appli client.
// Ici on montre ce que le client ne voit pas : numéro absent de la base, adresse à vérifier.
const ADDRESS_API = 'https://data.geopf.fr/geocodage/search';
const DEFAULT_RADIUS_KM = 20;
const noteDe = (a: Adresse) => (a.introuvable
  ? (a.approche ? `n° ${a.numero} introuvable, placé au ${a.approche}` : `n° ${a.numero} introuvable, placé au milieu de la rue`)
  : a.doute ? 'adresse à vérifier' : '');
const kmTexte = (d: number) => `${d.toFixed(1).replace('.', ',')} km`;

export const DeliveryModalCaisse = ({ 
  isOpen, 
  onClose, 
  onConfirm, 
  onReorder,
  initialData 
}: { 
  isOpen: boolean, 
  onClose: () => void, 
  onConfirm: (data: any) => void,
  onReorder?: (order: any) => Promise<any> | any,
  initialData?: any
}) => {
  // Mode de recherche : 'phone' (pavé tactile) ou 'text' (nom/adresse)
  const [searchMode, setSearchMode] = useState<'phone' | 'text'>('phone');
  
  // Saisie pavé numérique
  const [dialPadValue, setDialPadValue] = useState('');
  const [textSearch, setTextSearch] = useState('');

  // États Formulaire Client
  // Numéro et rue dans le même champ
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [additionalInfo, setAdditionalInfo] = useState('');
  const [fee, setFee] = useState<number>(0);
  // Validation refusée : champs manquants en rouge + petite secousse de la fenêtre (elle reste ouverte)
  const [missing, setMissing] = useState<{ name?: boolean; phone?: boolean; address?: boolean }>({});
  const [shakeKey, setShakeKey] = useState(0);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const isFinalizingRef = useRef(false);

  // Géolocalisation & Calcul
  const [isCheckingDistance, setIsCheckingDistance] = useState(false);
  const [isEligible, setIsEligible] = useState(false);
  const [calcStatus, setCalcStatus] = useState<{msg: string, isError: boolean, isWarning?: boolean} | null>(null);

  // Suggestions d'adresse
  const [suggestions, setSuggestions] = useState<Adresse[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  // Seuls la dernière recherche et le dernier calcul comptent : une réponse en retard est ignorée
  const searchIdRef = useRef(0);
  const calcIdRef = useRef(0);
  // Frais tapés à la main : le calcul ne les remplace plus (jusqu'au client suivant)
  const feeManuelRef = useRef(false);
  // Adresse pour laquelle le calcul a abouti (ou échoué) ; un autre texte n'a pas encore de frais
  const verifieRef = useRef('');
  const insisteRef = useRef('');
  // Texte auquel répondent les propositions affichées
  const pourRef = useRef('');
  const poserFrais = (montant: number) => { if (!feeManuelRef.current) setFee(montant); };

  // Clients Supabase
  const [clients, setClients] = useState<any[]>([]);
  const [isLoadingClients, setIsLoadingClients] = useState(true);
  // La liste ou la recherche des clients a raté (coupure) : « aucun client » serait faux
  const [clientsIllisibles, setClientsIllisibles] = useState(false);

  // Resto & Zones
  const [restoCoords, setRestoCoords] = useState<{lat: number, lng: number} | null>(null);
  const [deliveryZones, setDeliveryZones] = useState<any[]>([]);
  // Recherche bien plus large que la livraison : une adresse hors zone doit se trouver et s'annoncer
  const searchRadiusKm = deliveryZones.length
    ? Math.max(DEFAULT_RADIUS_KM, Math.max(...deliveryZones.map((z: any) => parseFloat(z.max_distance_km) || 0)) + 3)
    : DEFAULT_RADIUS_KM;
  const [isRestoGeolocated, setIsRestoGeolocated] = useState<boolean>(false);

  // Synchronisation des données initiales (sans relancer de requêtes Supabase)
  useEffect(() => {
    if (!initialData) return;
    setName(initialData.name || '');
    setPhone(initialData.phone || '');
    setDialPadValue(initialData.phone || '');
    setAdditionalInfo(initialData.additionalInfo || initialData.address_complement || '');
    setFee(initialData.fee || 0);

    if (initialData.address) {
      verifieRef.current = String(initialData.address).trim();
      setAddress(initialData.address);
      setIsEligible(true);
    }
  }, [initialData]);

  // Chargement à l'ouverture uniquement + cache local (évite 4 requêtes à chaque démarrage de la caisse)
  useEffect(() => {
    if (!isOpen) return;
    const activeRestoId = getActiveRestaurantId();
    if (!activeRestoId || activeRestoId === 'undefined' || activeRestoId === 'null') {
      setIsLoadingClients(false);
      return;
    }

    let cancelled = false;
    const fetchConfigAndClients = async () => {
      const nowMs = Date.now();
      const cachedCfg = deliveryConfigCache.get(activeRestoId);

      if (cachedCfg && nowMs - cachedCfg.at < CONFIG_CACHE_TTL_MS) {
        if (cachedCfg.coords) {
          setRestoCoords(cachedCfg.coords);
          setIsRestoGeolocated(true);
        } else {
          setIsRestoGeolocated(false);
        }
        setDeliveryZones(cachedCfg.zones);
      } else {
        const [{ data: resto, error: erreurResto }, { data: zones, error: erreurZones }] = await Promise.all([
          supabase.from('restaurants').select('latitude, longitude, address').eq('id', activeRestoId).single(),
          supabase.from('delivery_zones').select('id, max_distance_km, delivery_fee, min_order').eq('restaurant_id', activeRestoId),
        ]);
        if (cancelled) return;

        let rLat = resto?.latitude !== undefined && resto?.latitude !== null ? parseFloat(resto.latitude) : null;
        let rLng = resto?.longitude !== undefined && resto?.longitude !== null ? parseFloat(resto.longitude) : null;

        if ((rLat === null || isNaN(rLat)) && resto?.address) {
          try {
            const safeQuery = encodeURIComponent(resto.address.replace(/,/g, ' ').trim());
            const res = await fetch(`${ADDRESS_API}?q=${safeQuery}&limit=1`);
            const data = await res.json();
            if (data.features && data.features.length > 0) {
              rLng = data.features[0].geometry.coordinates[0];
              rLat = data.features[0].geometry.coordinates[1];
            }
          } catch (e) { console.error("Erreur géoloc resto", e); }
        }

        const coords = (rLat !== null && rLng !== null && !isNaN(rLat) && !isNaN(rLng)) ? { lat: rLat, lng: rLng } : null;
        const sortedZones = (zones || []).sort((a, b) => parseFloat(a.max_distance_km) - parseFloat(b.max_distance_km));
        if (!erreurResto && !erreurZones) deliveryConfigCache.set(activeRestoId, { at: Date.now(), coords, zones: sortedZones });

        if (cancelled) return;
        if (coords) {
          setRestoCoords(coords);
          setIsRestoGeolocated(true);
        } else {
          setIsRestoGeolocated(false);
        }
        setDeliveryZones(sortedZones);
      }

      const cachedClients = deliveryClientsCache.get(activeRestoId);
      if (cachedClients && nowMs - cachedClients.at < CLIENTS_CACHE_TTL_MS) {
        setClients(cachedClients.clients);
        setIsLoadingClients(false);
        return;
      }

      setIsLoadingClients(true);
      const { ids, account } = await groupRestoIds(activeRestoId);
      const { data: profiles, error: profilesErr } = await supabase.from('profiles').select(CLIENT_PROFILE_COLUMNS).in('restaurant_id', ids)
        .order('created_at', { ascending: false }).limit(100);
      if (cancelled) return;
      setClientsIllisibles(!!profilesErr);
      if (profiles) {
        const unique = dedupeClients(profiles, activeRestoId, account);
        deliveryClientsCache.set(activeRestoId, { at: Date.now(), clients: unique });
        setClients(unique);
      }
      setIsLoadingClients(false);
    };

    void fetchConfigAndClients();
    return () => { cancelled = true; };
  }, [isOpen]);

  // Recherche dans la base : un magasin peut avoir bien plus de fiches que la liste chargée
  useEffect(() => {
    if (!isOpen) return;
    const raw = searchMode === 'phone' ? dialPadValue.replace(/\s+/g, '') : textSearch.trim();
    const term = raw.replace(/[,()*%"\\]/g, ' ').trim();
    if (term.length < 3) return;
    const activeRestoId = getActiveRestaurantId() || localStorage.getItem('pos_restaurant_id') || RESTAURANT_ID;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const { ids, account } = await groupRestoIds(activeRestoId);
      let query = supabase.from('profiles').select(CLIENT_PROFILE_COLUMNS).in('restaurant_id', ids);
      query = searchMode === 'phone'
        // Chiffres dans l'ordre, espaces ou points permis entre eux (« 06 12 34… » est retrouvé)
        ? query.ilike('phone', `%${term.replace(/\D/g, '').split('').join('%')}%`)
        : query.or(`customer_name.ilike.%${term}%,address.ilike.%${term}%,address_complement.ilike.%${term}%`);
      const { data, error: searchErr } = await query.order('created_at', { ascending: false }).limit(50);
      if (cancelled) return;
      setClientsIllisibles(!!searchErr);
      if (!data?.length) return;
      setClients(prev => {
        const known = new Set(prev.map(c => c.id));
        const extra = dedupeClients(data, activeRestoId, account).filter(c => !known.has(c.id));
        return extra.length ? [...prev, ...extra] : prev;
      });
    }, 400);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isOpen, dialPadValue, textSearch, searchMode]);

  // Filtrage en temps réel (useMemo : pas de double rendu à chaque frappe)
  const filteredClients = useMemo(() => {
    if (searchMode === 'phone') {
      if (!dialPadValue.trim()) return clients;
      const cleanSearch = dialPadValue.replace(/\s+/g, '');
      return clients.filter(c => (c.phone || '').replace(/\s+/g, '').includes(cleanSearch));
    }
    if (!textSearch.trim()) return clients;
    const lower = textSearch.toLowerCase();
    return clients.filter(c => {
      const fullName = `${c.first_name || ''} ${c.last_name || ''} ${c.customer_name || ''}`.toLowerCase();
      const addressStr = (c.address || '').toLowerCase();
      const compStr = (c.address_complement || '').toLowerCase();
      return fullName.includes(lower) || addressStr.includes(lower) || compStr.includes(lower);
    });
  }, [dialPadValue, textSearch, searchMode, clients]);

  const handleKeyPress = (num: string) => {
    if (dialPadValue.length < 10) {
      setDialPadValue(prev => prev + num);
    }
  };

  const handleBackspace = () => {
    setDialPadValue(prev => prev.slice(0, -1));
  };

  const handleClearPad = () => {
    setDialPadValue('');
  };

  const handleStartNewClient = () => {
    setMissing({});
    setIsCreatingNew(true);
    setSelectedClientId(null);
    setPhone(dialPadValue);
    // Nom déjà noté sur le ticket (sans fiche client) : gardé, pas besoin de le retaper
    setName(initialData?.name && !initialData?.client_id ? String(initialData.name) : '');
    stopAddressWork();
    feeManuelRef.current = false;
    insisteRef.current = '';
    setAddress('');
    setAdditionalInfo('');
    setFee(0);
    setIsEligible(false);
    setCalcStatus(null);
  };

  // Abandonne la recherche et le calcul en cours (autre client, adresse retapée)
  const stopAddressWork = () => {
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    searchIdRef.current++;
    calcIdRef.current++;
    setSuggestions([]);
    setShowSuggestions(false);
    setIsCheckingDistance(false);
  };

  const processCalculations = async (point: { lat: number; lng: number }, note = '') => {
    const calcul = ++calcIdRef.current;
    if (!restoCoords) {
      setIsEligible(true);
      poserFrais(0);
      setCalcStatus({ msg: "GPS restaurant absent. Définissez les frais manuellement.", isError: true });
      setIsCheckingDistance(false);
      return;
    }

    setIsCheckingDistance(true);
    const { km: distance, parRoute } = await distanceLivraisonKm(restoCoords, point);
    if (calcul !== calcIdRef.current) return;
    setIsCheckingDistance(false);
    const detail = [kmTexte(distance) + (parRoute ? '' : " à vol d'oiseau"), note].filter(Boolean).join(' · ');

    if (deliveryZones.length === 0) {
      setIsEligible(true);
      poserFrais(0);
      setCalcStatus({ msg: `Aucune zone configurée · ${detail}`, isError: true });
      return;
    }

    const zone = deliveryZones.find(z => distance <= parseFloat(z.max_distance_km));
    
    if (zone) {
      poserFrais(parseFloat(zone.delivery_fee) || 0);
      setIsEligible(true);
      const minimum = parseFloat(zone.min_order) || 0;
      setCalcStatus({ msg: minimum > 0 ? `${detail} · min. ${minimum} €` : detail, isError: false, isWarning: !!note || !parRoute });
    } else {
      setIsEligible(false);
      poserFrais(0);
      setCalcStatus({ msg: `Hors zone de livraison · ${detail}`, isError: true });
      toast.error("Hors zone de livraison", { duration: 800 });
    }
  };

  // Adresse écrite (fiche client, bouton de recalcul) : on la localise puis on calcule
  const locateAddress = async (text: string) => {
    stopAddressWork();
    verifieRef.current = text;
    const calcul = calcIdRef.current;
    setIsCheckingDistance(true);
    setCalcStatus({ msg: "Vérification adresse...", isError: false });
    try {
      // Sans couper par distance : le calcul dira « hors zone »
      const [found] = await chercherAdresses(text, { centre: restoCoords, rayonKm: 1000, limite: 1 });
      if (calcul !== calcIdRef.current) return;
      if (found) {
        await processCalculations(found, noteDe(found));
      } else {
        setCalcStatus({ msg: "Adresse introuvable", isError: true });
        setIsEligible(false);
        setIsCheckingDistance(false);
      }
    } catch (e) {
      if (calcul !== calcIdRef.current) return;
      setCalcStatus({ msg: "Erreur réseau GPS", isError: true });
      setIsCheckingDistance(false);
    }
  };

  const handleSelectExistingClient = (client: any) => {
    setMissing({});
    setIsCreatingNew(false);
    // Le client déjà sur la commande, rouverte : son adresse et ses frais de commande sont gardés
    const surLaCommande = !!initialData?.client_id && client.id === initialData.client_id;
    const adresse: string = (surLaCommande && initialData.address) || client.address || '';
    if (client.id !== selectedClientId) feeManuelRef.current = surLaCommande;
    insisteRef.current = '';
    setSelectedClientId(client.id);
    const fullName = (client.customer_name || `${client.first_name || ''} ${client.last_name || ''}`).trim();
    setName(fullName);
    setPhone(client.phone || '');
    setDialPadValue(client.phone || '');
    setAdditionalInfo((surLaCommande && (initialData.additionalInfo || initialData.address_complement)) || client.address_complement || '');
    setIsEligible(false);
    if (surLaCommande) setFee(initialData.fee || 0);
    else poserFrais(0);

    if (adresse) {
      setAddress(adresse);
      void locateAddress(adresse.trim());
    } else {
      stopAddressWork();
      setAddress('');
      setCalcStatus({ msg: "Aucune adresse enregistrée pour ce client.", isError: true });
    }
  };

  const handleSearchAPI = (text: string) => {
    stopAddressWork();
    setAddress(text);
    setIsEligible(false);
    setCalcStatus(null);
    poserFrais(0);
    if (text.trim().length < 3) return;

    const recherche = searchIdRef.current;
    searchTimeoutRef.current = setTimeout(async () => {
      try {
        const found = await chercherAdresses(text, { centre: restoCoords, rayonKm: searchRadiusKm, limite: 5 });
        if (recherche !== searchIdRef.current) return;
        pourRef.current = text;
        setSuggestions(found);
        setShowSuggestions(true);
      } catch (err) {
        if (recherche !== searchIdRef.current) return;
        setCalcStatus({ msg: "Recherche d'adresse indisponible", isError: true });
      }
    }, 300);
  };

  const handleForceCalculation = () => {
    if (!address.trim()) return toast.error("Veuillez saisir une adresse.", { duration: 800 });
    void locateAddress(address.trim());
  };

  const handleSelectAddress = (choix: Adresse) => {
    setMissing(m => ({ ...m, address: false }));
    stopAddressWork();
    if (choix.complement && !additionalInfo.trim()) setAdditionalInfo(choix.complement);
    // Rue choisie sans numéro : le curseur se place devant pour l'ajouter
    if (!choix.lieu && !choix.numero) {
      const rue = ` ${choix.nom} ${choix.detail.replace(/^\d{5}\s*/, '')}`;
      setAddress(rue);
      // Frais provisoires, pour les voies sans numéro
      verifieRef.current = rue.trim();
      void processCalculations(choix, 'ajoutez le numéro');
      addressInputRef.current?.focus();
      requestAnimationFrame(() => addressInputRef.current?.setSelectionRange(0, 0));
      return;
    }
    setAddress(choix.adresse);
    verifieRef.current = choix.adresse.trim();
    void processCalculations(choix, noteDe(choix));
  };

  // Sauvegarde manuelle de la fiche client
  const handleSaveClientProfile = async () => {
    if (!name.trim()) return toast.error("Le nom du client est requis.", { duration: 1000 });

    setIsSavingProfile(true);
    const fullAddress = address.trim();
    const cleanPhone = phone.replace(/\s+/g, '');
    const cleanComplement = additionalInfo.trim();
    const activeRestoId = getActiveRestaurantId() || localStorage.getItem('pos_restaurant_id') || RESTAURANT_ID;

    try {
      if (selectedClientId) {
        const { data: updatedProfile, error } = await saveClientHere(
          clients.find(c => c.id === selectedClientId) || { id: selectedClientId },
          activeRestoId,
          { customer_name: name.trim(), phone: cleanPhone, address: fullAddress, address_complement: cleanComplement },
        );

        if (error) {
          console.error("Erreur Supabase Update:", error);
          toast.error("Erreur lors de la mise à jour de la fiche.");
        } else if (updatedProfile) {
          deliveryClientsCache.delete(activeRestoId);
          setClients(prev => prev.map(c => c.id === selectedClientId ? updatedProfile : c));
          toast.success("Fiche client enregistrée avec succès !");
        }
      } else {
        const newClientId = generateUUID();
        const uniqueSuffix = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
        const fakeEmail = cleanPhone 
          ? `guest_${cleanPhone}_${uniqueSuffix}@caisse.local` 
          : `guest_${uniqueSuffix}@caisse.local`;

        const { data: newProfile, error } = await supabase
          .from('profiles')
          .insert([{
            id: newClientId,
            restaurant_id: activeRestoId,
            customer_name: name.trim(),
            phone: cleanPhone,
            address: fullAddress,
            address_complement: cleanComplement,
            email: fakeEmail,
            role: 'client'
          }])
          .select('*')
          .single();

        if (error) {
          console.error("Erreur Supabase Insert:", error);
          toast.error("Impossible de créer le client sur Supabase.");
        } else if (newProfile) {
          deliveryClientsCache.delete(activeRestoId);
          setSelectedClientId(newProfile.id);
          setIsCreatingNew(false);
          setClients(prev => [newProfile, ...prev]);
          toast.success("Nouveau client créé dans Supabase !");
        }
      }
    } catch (err) {
      console.error(err);
      toast.error("Erreur lors de la sauvegarde.");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleFinalize = async () => {
    if (isFinalizingRef.current) return;
    const fullAddress = address.trim();
    const nowMissing = {
      name: !name.trim(),
      phone: !phone.trim(),
      address: !fullAddress,
    };
    if (nowMissing.name || nowMissing.phone || nowMissing.address) {
      setMissing(nowMissing);
      setShakeKey((k) => k + 1);
      const labels = [nowMissing.name && 'le nom', nowMissing.phone && 'le téléphone', nowMissing.address && "l'adresse"].filter(Boolean);
      toast.error(`Il manque ${labels.join(', ')}.`, { id: 'livraison-incomplete', duration: 1500 });
      return;
    }
    setMissing({});
    // Frais pas à jour : un premier appui les calcule, un second valide tel quel (réseau coupé, adresse inconnue)
    if (!feeManuelRef.current && (isCheckingDistance || verifieRef.current !== fullAddress) && insisteRef.current !== fullAddress) {
      insisteRef.current = fullAddress;
      if (!isCheckingDistance) void locateAddress(fullAddress);
      toast.info("Vérifiez les frais, puis validez", { duration: 1500 });
      return;
    }
    stopAddressWork();
    isFinalizingRef.current = true;
    try {

    const cleanPhone = phone.replace(/\s+/g, '');
    const cleanComplement = additionalInfo.trim();
    let finalClientId = selectedClientId;
    const activeRestoId = getActiveRestaurantId() || localStorage.getItem('pos_restaurant_id') || RESTAURANT_ID;

    if (!finalClientId) {
      toast.info("Création de la fiche client...", { id: 'saveClient', duration: 800 });
      
      const newClientId = generateUUID(); 
      const uniqueSuffix = Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
      const fakeEmail = cleanPhone 
        ? `guest_${cleanPhone}_${uniqueSuffix}@caisse.local` 
        : `guest_${uniqueSuffix}@caisse.local`;

      try {
        const { data: newProfile, error } = await supabase
          .from('profiles')
          .insert([{
            id: newClientId,
            restaurant_id: activeRestoId,
            customer_name: name.trim(),
            phone: cleanPhone,
            address: fullAddress,
            address_complement: cleanComplement,
            email: fakeEmail, 
            role: 'client'
          }])
          .select('*')
          .single();

        if (error) {
          console.error("Erreur FK Supabase:", error);
          toast.warning("Client non sauvegardé, mais commande validée !", { id: 'saveClient', duration: 1500 });
        } else if (newProfile) {
          deliveryClientsCache.delete(activeRestoId);
          finalClientId = newProfile.id;
          setClients(prev => [newProfile, ...prev]);
          toast.success("Nouveau client créé !", { id: 'saveClient', duration: 800 });
        }
      } catch (err) {
        console.error(err);
      }
    } else {
      try {
        const { data: updatedProfile, error } = await saveClientHere(
          clients.find(c => c.id === finalClientId) || { id: finalClientId },
          activeRestoId,
          { customer_name: name.trim(), phone: cleanPhone, address: fullAddress, address_complement: cleanComplement },
        );

        if (error) {
          console.error("Erreur Supabase Update à la validation:", error);
        } else if (updatedProfile) {
          deliveryClientsCache.delete(activeRestoId);
          setClients(prev => prev.map(c => c.id === finalClientId ? updatedProfile : c));
        }
      } catch (err) {
        console.error(err);
      }
    }

    onConfirm({
      client_id: finalClientId,
      name: name.trim(),
      phone: phone.trim(),
      address: fullAddress,
      additionalInfo: cleanComplement,
      address_complement: cleanComplement,
      fee: fee
    });
    
    onClose();
    } finally {
      isFinalizingRef.current = false;
    }
  };

  useEffect(() => { if (!isOpen) { setMissing({}); } }, [isOpen]);

  if (!isOpen) return null;

  const isAddressError = !isEligible && calcStatus?.isError;

  return createPortal(
    <div className="fixed inset-0 z-[999999] bg-black/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 font-helvetica select-none">
      
      <style>{`@keyframes livraison-shake{0%,100%{transform:translateX(0)}15%{transform:translateX(-10px)}30%{transform:translateX(9px)}45%{transform:translateX(-7px)}60%{transform:translateX(5px)}75%{transform:translateX(-3px)}}
        @keyframes livraison-flash{0%,100%{box-shadow:0 0 0 0 rgba(239,68,68,0)}40%{box-shadow:0 0 0 4px rgba(239,68,68,.35)}}
        .livraison-missing{border-color:#ef4444!important;background-color:#fef2f2!important;animation:livraison-flash .9s ease-out 1}`}</style>
      <div
        key={shakeKey}
        style={shakeKey ? { animation: 'livraison-shake .45s ease-in-out' } : undefined}
        className="bg-white rounded-2xl w-full max-w-6xl h-[90vh] max-h-[720px] shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        
        {/* HEADER MODALE */}
        <div className="bg-secondary p-3 flex justify-between items-center text-white shrink-0">
          <div className="flex items-center gap-2">
            <MapPin className="h-5 w-5 text-primary"/>
            <h2 className="font-black uppercase tracking-wider text-sm">Prise d'Appel / Client Livraison</h2>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5 bg-white/10 px-2.5 py-1 rounded-full text-[10px] font-bold">
              <div className={`w-2 h-2 rounded-full ${isRestoGeolocated ? 'bg-green-400' : 'bg-red-500'}`}></div>
              {isRestoGeolocated ? 'GPS ACTIF' : 'GPS INACTIF'}
            </div>
            <HelpButton section="livraison" className="w-8 h-8 hover:bg-white/20 rounded-lg flex items-center justify-center text-[17px] font-black transition-colors cursor-pointer" />
            <button onClick={onClose} className="hover:bg-white/20 rounded-lg p-1.5 transition-colors">
              <X className="h-5 w-5"/>
            </button>
          </div>
        </div>

        <div className="flex-1 flex flex-col md:flex-row overflow-hidden min-h-0">
          
          {/* COLONNE GAUCHE (PAVÉ NUMÉRIQUE TACTILE XXL - 45%) */}
          <div className="w-full md:w-[45%] border-b md:border-b-0 md:border-r border-gray-200 bg-gray-50 flex flex-col p-3 space-y-3 shrink-0">
            
            <div className="flex bg-gray-200 p-1 rounded-xl gap-1 shrink-0">
              <button 
                onClick={() => setSearchMode('phone')}
                className={`flex-1 py-2 rounded-lg font-black text-xs uppercase flex items-center justify-center gap-2 transition-all ${searchMode === 'phone' ? 'bg-primary text-white shadow-md' : 'text-gray-600 hover:bg-gray-300'}`}
              >
                <Phone className="h-4 w-4"/> Pavé Téléphone
              </button>
              <button 
                onClick={() => setSearchMode('text')}
                className={`flex-1 py-2 rounded-lg font-black text-xs uppercase flex items-center justify-center gap-2 transition-all ${searchMode === 'text' ? 'bg-primary text-white shadow-md' : 'text-gray-600 hover:bg-gray-300'}`}
              >
                <Search className="h-4 w-4"/> Nom / Adresse
              </button>
            </div>

            {searchMode === 'phone' ? (
              <div className="flex-1 flex flex-col justify-between space-y-2">
                <div className="bg-white border-2 border-primary/30 rounded-xl p-3 shadow-inner flex items-center justify-between">
                  <span className="text-gray-400 font-bold text-xs">TEL:</span>
                  <span className="font-black text-2xl text-secondary tracking-widest">
                    {dialPadValue || <span className="text-gray-300 font-normal text-lg">06...</span>}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 flex-1">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(num => (
                    <button
                      key={num}
                      onClick={() => handleKeyPress(num)}
                      className="bg-white border-2 border-gray-200 rounded-2xl font-black text-2xl text-secondary hover:bg-primary/10 active:bg-primary active:text-white active:scale-95 transition-all shadow-sm flex items-center justify-center"
                    >
                      {num}
                    </button>
                  ))}
                  <button
                    onClick={handleClearPad}
                    className="bg-red-50 border-2 border-red-200 rounded-2xl font-black text-sm text-red-600 hover:bg-red-500 hover:text-white active:scale-95 transition-all shadow-sm flex items-center justify-center uppercase"
                  >
                    Effacer
                  </button>
                  <button
                    onClick={() => handleKeyPress('0')}
                    className="bg-white border-2 border-gray-200 rounded-2xl font-black text-2xl text-secondary hover:bg-primary/10 active:bg-primary active:text-white active:scale-95 transition-all shadow-sm flex items-center justify-center"
                  >
                    0
                  </button>
                  <button
                    onClick={handleBackspace}
                    className="bg-orange-50 border-2 border-orange-200 rounded-2xl font-black text-lg text-orange-600 hover:bg-orange-500 hover:text-white active:scale-95 transition-all shadow-sm flex items-center justify-center"
                  >
                    ⌫
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 pt-2">
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase">Recherche par Nom ou Adresse</label>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400"/>
                    <input 
                      type="text"
                      placeholder="Saisissez le nom ou la rue..."
                      value={textSearch}
                      onChange={e => setTextSearch(e.target.value)}
                      className="w-full bg-white border-2 border-gray-200 h-11 rounded-xl pl-9 pr-3 font-bold text-sm text-secondary focus:border-primary outline-none"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* COLONNE DROITE (RÉSULTATS & FORMULAIRE FICHE - 55%) */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-white overflow-hidden">
            {(selectedClientId || isCreatingNew) ? (
              <div className="flex-1 flex flex-col justify-between p-4 overflow-y-auto custom-scrollbar">
                <div className="space-y-3">
                  <div className="flex justify-between items-center border-b border-gray-100 pb-2">
                    <span className="font-black uppercase text-xs text-primary flex items-center gap-1.5">
                      <User className="h-4 w-4"/> {selectedClientId ? "Fiche Client Sélectionné" : "Nouvelle Fiche Client"}
                    </span>
                    
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleSaveClientProfile}
                        disabled={isSavingProfile}
                        className="text-[10px] font-black uppercase text-green-700 bg-green-100 hover:bg-green-200 px-2.5 py-1 rounded transition-colors flex items-center gap-1"
                        title="Sauvegarder les modifications dans la base de données"
                      >
                        {isSavingProfile ? <Loader2 className="w-3 h-3 animate-spin"/> : <Save className="w-3 h-3"/>}
                        {selectedClientId ? "Enregistrer Fiche" : "Créer Fiche"}
                      </button>

                      <button 
                        onClick={() => { stopAddressWork(); setSelectedClientId(null); setIsCreatingNew(false); }}
                        className="text-[10px] font-black uppercase text-gray-400 hover:text-red-500 bg-gray-100 px-2 py-1 rounded"
                      >
                        Changer
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className={`text-[10px] font-bold uppercase ${missing.name ? 'text-red-500' : 'text-gray-400'}`}>Nom *</label>
                      <input 
                        type="text" 
                        value={name} 
                        onChange={e => { setName(e.target.value); if (missing.name) setMissing(m => ({ ...m, name: false })); }} 
                        className={`${missing.name ? 'livraison-missing ' : ''}w-full bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 font-bold text-sm focus:border-primary focus:bg-white outline-none`}
                        placeholder="Nom du client"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className={`text-[10px] font-bold uppercase ${missing.phone ? 'text-red-500' : 'text-gray-400'}`}>Téléphone *</label>
                      <input 
                        type="tel" 
                        value={phone} 
                        onChange={e => { setPhone(e.target.value); if (missing.phone) setMissing(m => ({ ...m, phone: false })); }} 
                        className={`${missing.phone ? 'livraison-missing ' : ''}w-full bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 font-bold text-sm focus:border-primary focus:bg-white outline-none`}
                        placeholder="06..."
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className={`text-[10px] font-bold uppercase ${missing.address ? 'text-red-500' : 'text-gray-400'}`}>Adresse (Numéro + Rue) *</label>
                    <div className="flex gap-2">
                      <div className="flex-1 relative">
                        <input 
                          ref={addressInputRef}
                          placeholder="Numéro et rue"
                          value={address}
                          autoComplete="off"
                          onChange={e => { handleSearchAPI(e.target.value); if (missing.address) setMissing(m => ({ ...m, address: false })); }}
                          onKeyDown={e => { if (e.key === 'Enter' && showSuggestions && suggestions[0] && pourRef.current === address) handleSelectAddress(suggestions[0]); }}
                          onBlur={() => setShowSuggestions(false)}
                          onFocus={() => { if (suggestions.length) setShowSuggestions(true); }}
                          className={`${missing.address ? 'livraison-missing ' : ''}w-full bg-gray-50 border h-10 rounded-lg px-3 pr-9 font-bold text-sm focus:bg-white outline-none ${isEligible ? 'border-green-500 bg-green-50 text-green-800' : isAddressError ? 'border-red-500 bg-red-50 text-red-800' : 'border-gray-200'}`}
                        />
                        {isCheckingDistance && <Loader2 className="absolute right-3 top-3 w-4 h-4 animate-spin text-gray-400"/>}
                        
                        {showSuggestions && suggestions.length === 0 && address.trim().length >= 3 && (
                          <div className="absolute top-[42px] left-0 w-full bg-white border border-gray-200 rounded-lg shadow-xl z-50 px-3 py-2 text-[11px] font-bold text-gray-400">
                            Aucune adresse trouvée
                          </div>
                        )}
                        {showSuggestions && suggestions.length > 0 && (
                          <ul onMouseDown={e => e.preventDefault()} className="absolute top-[42px] left-0 w-full max-h-64 bg-white border border-gray-200 rounded-lg shadow-xl z-50 overflow-y-auto">
                            {suggestions.map((a) => (
                              <li key={a.id} onClick={() => handleSelectAddress(a)} className="px-3 py-2 hover:bg-gray-50 cursor-pointer border-b border-gray-50">
                                <div className="font-bold text-xs text-secondary">{a.nom}</div>
                                <div className="text-[10px] text-gray-400">
                                  {a.detail}
                                  {noteDe(a) && <span className="text-amber-600 font-bold"> · {noteDe(a)}</span>}
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <button 
                        onClick={handleForceCalculation}
                        disabled={isCheckingDistance}
                        className="w-10 h-10 bg-secondary text-white rounded-lg flex items-center justify-center hover:bg-secondary/90 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-4 h-4 ${isCheckingDistance ? 'animate-spin' : ''}`}/>
                      </button>
                    </div>
                  </div>

                  {calcStatus && (
                    <div className={`text-[11px] font-bold px-3 py-1.5 rounded flex items-center gap-1.5 border ${calcStatus.isError ? 'bg-red-50 text-red-600 border-red-200' : calcStatus.isWarning ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-green-50 text-green-700 border-green-200'}`}>
                      {calcStatus.isError || calcStatus.isWarning ? <AlertTriangle className="w-3.5 h-3.5 shrink-0"/> : <Check className="w-3.5 h-3.5 shrink-0"/>}
                      {calcStatus.msg}
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-gray-400 uppercase">Complément (Bâtiment, Interphone...)</label>
                    <input 
                      type="text" 
                      value={additionalInfo} 
                      onChange={e => setAdditionalInfo(e.target.value)} 
                      className="w-full bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-sm font-bold focus:border-primary focus:bg-white outline-none"
                      placeholder="Code, étage, bâtiment, interphone..."
                    />
                  </div>

                  {/* Historique du client : date, contenu en un toucher, et recommander */}
                  <ClientOrderHistory clientId={selectedClientId} phone={phone} onReorder={onReorder} />
                </div>

                {/* Footer Validation */}
                <div className="pt-3 border-t border-gray-200 flex flex-wrap justify-between items-center gap-2 mt-2 shrink-0">
                   <div className="flex items-center gap-2">
                     <span className="text-xs font-black uppercase text-gray-500">Frais Livr.</span>
                     <div className="flex items-center bg-white border border-gray-300 rounded px-2">
                        <NumPadInput
                          mode="money"
                          label="Frais de livraison"
                          placeholder="0"
                          value={fee} 
                          onChange={v => { feeManuelRef.current = true; setFee(parseFloat(v) || 0); }} 
                          className="w-12 py-1 font-black text-sm text-primary text-right outline-none"
                        />
                        <span className="font-black text-primary text-sm ml-0.5">€</span>
                     </div>
                   </div>
                   <button 
                     onClick={handleFinalize} 
                     className="px-6 py-2.5 bg-primary text-white rounded-xl font-black uppercase text-sm flex items-center gap-2 hover:bg-primary/90 active:scale-95 shadow-md"
                   >
                     <Check className="h-4 w-4"/> Valider Commande
                   </button>
                </div>
              </div>
            ) : (
              <div className="flex-1 flex flex-col p-3 overflow-hidden">
                <div className="flex justify-between items-center mb-2 shrink-0">
                  <span className="font-black uppercase text-xs text-gray-400 flex items-center gap-1.5">
                    <Users className="h-4 w-4"/> Clients Trouvés ({filteredClients.length})
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar space-y-2 pr-1">
                  {isLoadingClients ? (
                    <div className="flex justify-center py-10 text-gray-400"><Loader2 className="h-6 w-6 animate-spin"/></div>
                  ) : filteredClients.length === 0 ? (
                    <div className="text-center py-10 space-y-3">
                      <div className={`text-xs font-bold uppercase ${clientsIllisibles ? 'text-red-500' : 'text-gray-400'}`}>{clientsIllisibles ? `${lectureRateeMot()} : recherche des clients impossible` : 'Aucun client trouvé avec ce numéro'}</div>
                      {dialPadValue.length >= 3 && (
                        <button
                          onClick={handleStartNewClient}
                          className="px-5 py-3 bg-green-600 text-white rounded-xl font-black uppercase text-xs flex items-center justify-center gap-2 mx-auto hover:bg-green-700 active:scale-95 shadow-lg transition-all"
                        >
                          <Plus className="h-4 w-4"/> Créer un nouveau client avec le {dialPadValue}
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      {dialPadValue.length >= 3 && (
                        <button
                          onClick={handleStartNewClient}
                          className="w-full p-2.5 bg-green-50 border-2 border-dashed border-green-300 text-green-700 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2 hover:bg-green-100 active:scale-95 transition-all mb-2"
                        >
                          <Plus className="h-4 w-4"/> Créer une nouvelle fiche pour le {dialPadValue}
                        </button>
                      )}
                      
                      {filteredClients.map(client => {
                        const fullName = (client.customer_name || `${client.first_name || ''} ${client.last_name || ''}`).trim() || 'Client Sans Nom';
                        return (
                          <button 
                            key={client.id}
                            onClick={() => handleSelectExistingClient(client)}
                            className="w-full text-left p-3 rounded-xl border-2 border-gray-100 bg-white hover:border-primary hover:bg-primary/5 active:scale-[0.99] transition-all shadow-sm flex justify-between items-center group"
                          >
                            <div className="space-y-1">
                              <div className="font-black text-sm text-secondary group-hover:text-primary transition-colors">{fullName}</div>
                              <div className="text-xs text-gray-500 font-bold flex items-center gap-1">
                                <MapPin className="h-3 w-3 text-gray-400 shrink-0"/> 
                                <span>
                                  {client.address || 'Aucune adresse renseignée'}
                                  {client.address_complement ? ` (${client.address_complement})` : ''}
                                </span>
                              </div>
                            </div>
                            <div className="text-right">
                              <span className="font-black text-xs text-primary bg-primary/10 px-2.5 py-1 rounded-lg block">
                                {client.phone || 'Sans tel'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

        </div>
      </div>
    </div>,
    document.body
  );
};