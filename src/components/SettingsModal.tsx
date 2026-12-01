// @ts-nocheck
import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { 
  X, Save, ShieldCheck, ChevronRight, Printer, Settings, Power, RefreshCw, ShoppingBag, ArrowLeft, Eye, Monitor, CreditCard, Users, Inbox
} from 'lucide-react';
import { toast } from 'sonner';
import PosSetup from '@/components/PosSetup';
import CustomerDisplaySettings from '@/components/CustomerDisplaySettings';
import SumUpSoloSettings from '@/components/SumUpSoloSettings';
import TicketPrinterCard, { hasAutoPrinter, PrinterCardsBoundary } from '@/components/TicketPrinterCard';
import StaffSettings from '@/components/StaffSettings';
import OrderArrivalSettings from '@/components/OrderArrivalSettings';
import { can, isPinKnownLocally, readStaffCache } from '@/lib/staff';
import { getActiveRestaurantId } from '@/lib/supabaseClient';

interface SettingsModalProps {
  onClose: () => void;
  currentCategories?: string[]; 
  onCategoriesReorder?: (newOrder: string[]) => void;
}

// PONT DE SÉCURITÉ ET PERSISTANCE LOCAL FILE / LOCALSTORAGE
import { isBorneKitchenPrintEnabled, setBorneKitchenPrintEnabled } from '@/lib/borneKitchenPrint';

const getSecureSetting = (key: string, defaultValue: any) => {
  if ((window as any).electronAPI?.getSetting) {
    return (window as any).electronAPI.getSetting(key, defaultValue);
  }
  const local = localStorage.getItem(key);
  if (local === null || local === undefined) return defaultValue;
  return local;
};

const setSecureSetting = (key: string, value: any) => {
  localStorage.setItem(key, String(value));
  if ((window as any).electronAPI?.setSetting) {
    (window as any).electronAPI.setSetting(key, value);
  }
};

const SettingsModal = ({ onClose, currentCategories }: SettingsModalProps) => {
  const [activeTab, setActiveTab] = useState('printing');
  const [showPowerMenu, setShowPowerMenu] = useState(false);
  const [gearClicks, setGearClicks] = useState(0);
  const [, setStaffVersion] = useState(0);
  
  // --- ÉTATS SÉCURITÉ ---
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');

  // --- ÉTATS COMMANDE PAR DÉFAUT ---
  const [defaultOrderType, setDefaultOrderType] = useState(() => getSecureSetting('default_order_type', 'EMPORTER'));

  // --- ÉTATS IMPRESSION AVANCÉS ---
  const [autoPrintReceipt, setAutoPrintReceipt] = useState(() => getSecureSetting('auto_print_receipt', 'true') !== 'false');
  const [printKitchenTicket, setPrintKitchenTicket] = useState(() => getSecureSetting('print_kitchen_ticket', 'true') !== 'false');
  const [printBorneKitchen, setPrintBorneKitchen] = useState(() => isBorneKitchenPrintEnabled());
  const [receiptWidth, setReceiptWidth] = useState(() => getSecureSetting('receipt_width', '72'));

  const [availablePrinters, setAvailablePrinters] = useState<any[]>([]);
  const [caissePrinter, setCaissePrinter] = useState(getSecureSetting('imprimante_caisse', ''));
  const [kitchenPrinter, setKitchenPrinter] = useState(getSecureSetting('imprimante_cuisine', ''));
  const [reportsPrinter, setReportsPrinter] = useState(getSecureSetting('imprimante_rapports', ''));
  const [deliveryPrinter, setDeliveryPrinter] = useState(getSecureSetting('imprimante_livraison', ''));

  const [fontSize, setFontSize] = useState(() => getSecureSetting('receipt_font_size', 'normal'));
  const [marginType, setMarginType] = useState(() => getSecureSetting('receipt_margin_type', 'none'));
  const [copiesClient, setCopiesClient] = useState(() => getSecureSetting('receipt_copies_client', '1'));
  const [copiesKitchen, setCopiesKitchen] = useState(() => getSecureSetting('receipt_copies_kitchen', '1'));

  // --- NOUVEAUX ÉTATS DE VISIBILITÉ CUISINE & TICKET ---
  const [kitchenFontScale, setKitchenFontScale] = useState(() => getSecureSetting('kitchen_font_scale', 'normal'));
  const [kitchenInvertedHeader, setKitchenInvertedHeader] = useState(() => getSecureSetting('kitchen_inverted_header', 'true') !== 'false');
  const [highlightMultiQty, setHighlightMultiQty] = useState(() => getSecureSetting('highlight_multi_qty', 'true') !== 'false');

  const [showLogo, setShowLogo] = useState(() => getSecureSetting('show_logo', 'true') !== 'false');
  const [showHeaderInfo, setShowHeaderInfo] = useState(() => getSecureSetting('show_header_info', 'true') !== 'false');
  const [showTaxDetails, setShowTaxDetails] = useState(() => getSecureSetting('show_tax_details', 'false') === 'true');
  const [showFooterMessage, setShowFooterMessage] = useState(() => getSecureSetting('show_footer_message', 'true') !== 'false');
  const [footerMessage, setFooterMessage] = useState(() => getSecureSetting('footer_custom_message', 'Merci de votre visite !\nA bientôt.'));
  const [showQrCode, setShowQrCode] = useState(() => getSecureSetting('show_qr_code', 'false') === 'true');
  const [qrCodeType, setQrCodeType] = useState(() => getSecureSetting('qr_code_type', 'google'));
  const [qrCodeUrl, setQrCodeUrl] = useState(() => getSecureSetting('qr_code_custom_url', 'https://google.com'));
  const [kitchenShowPrices, setKitchenShowPrices] = useState(() => getSecureSetting('kitchen_show_prices', 'false') === 'true');

  const [categoryRouting, setCategoryRouting] = useState<Record<string, string>>(() => {
    try {
      const raw = getSecureSetting('category_printer_routing', '{}');
      return typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
    } catch (e) {
      return {};
    }
  });

  const fetchPrinters = async () => {
    if ((window as any).electronAPI) {
      try {
        const printers = await (window as any).electronAPI.getPrinters();
        setAvailablePrinters(printers || []);
        toast.success("Liste des imprimantes actualisée !");
      } catch (e) {
        console.error("Erreur lors du chargement des imprimantes :", e);
      }
    }
  };

  // Caisse Android : même réglage automatique que la borne (une carte par imprimante).
  // Windows : rien ne change (ancienne liste). En cas d'erreur des cartes : retour à l'ancienne liste.
  const [autoPrinter, setAutoPrinter] = useState(() => hasAutoPrinter());
  const [cardsFailed, setCardsFailed] = useState(false);
  const showCards = autoPrinter && !cardsFailed;

  useEffect(() => {
    if (!hasAutoPrinter()) fetchPrinters();
  }, []);

  // Module d'impression Android prêt après l'ouverture des réglages (vieilles WebView)
  useEffect(() => {
    if (autoPrinter || (window as any).electronAPI) return;
    let tries = 0;
    const timer = setInterval(() => {
      if (hasAutoPrinter()) { setAutoPrinter(true); clearInterval(timer); }
      else if ((window as any).electronAPI || ++tries >= 60) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [autoPrinter]);

  const handleTestPrint = async (targetPrinter?: string, isKitchenTest: boolean = false) => {
    if (!(window as any).electronAPI) {
      return toast.error("Impression de test non disponible sur navigateur web");
    }

    toast.info(isKitchenTest ? "Envoi du bon cuisine de test..." : "Envoi du ticket client de test...");
    
    const testData = isKitchenTest ? {
      orderType: 'CUISINE - A EMPORTER',
      orderNumber: 'TEST-88',
      orderDate: new Date().toLocaleString('fr-FR'),
      customer_name: 'CLIENT TEST',
      comment: 'BIEN CUIT SVP',
      items: [
        { 
          qty: 2, 
          name: 'Menu Tacos L', 
          name_kds: 'TACOS L',
          options: [
            { name: 'Frite Cheesy', name_kds: 'FRITE FROMAGERE' },
            { name: 'Sauce Algérienne', name_kds: 'ALGERIENNE' },
            { name: 'Sans Oignon', isSans: true }
          ] 
        },
        {
          qty: 1,
          name: 'Tenders x5',
          name_kds: 'TENDERS X5',
          isSolo: true
        }
      ]
    } : {
      orderType: 'SUR PLACE',
      orderNumber: 'TEST-01',
      orderDate: new Date().toLocaleString('fr-FR'),
      restaurantName: 'TEST CALIBRATION POS',
      restaurantAddress: '123 Rue de la Caisse, France',
      restaurantPhone: '01 02 03 04 05',
      items: [
        { 
          qty: 2, 
          name: 'ARTICLE DE CALIBRATION', 
          unitPrice: 10.00, 
          options: [
            { name: 'Supplément Test', price: 1.50 },
            { name: 'Sans Oignon', isSans: true }
          ] 
        }
      ],
      total: 23.00
    };

    try {
      const res = await (window as any).electronAPI.printReceipt(testData, targetPrinter);
      if (res?.success) toast.success("Ticket de test envoyé avec succès !");
      else toast.error(`Échec impression test: ${res?.error || 'Erreur inconnue'}`);
    } catch (e: any) {
      toast.error(`Erreur: ${e.message}`);
    }
  };

  const handleDefaultOrderTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    setDefaultOrderType(val);
    setSecureSetting('default_order_type', val);
    toast.success(`Mode de commande par défaut : ${val}`);
  };

  const handleSavePin = () => {
    const savedPin = getSecureSetting('pos_pin', '1234');
    if (currentPin !== savedPin) return toast.error("Le code actuel est incorrect");
    if (newPin.length !== 4) return toast.error("Le nouveau code doit faire 4 chiffres");
    if (newPin !== confirmPin) return toast.error("Les nouveaux codes ne correspondent pas");
    if (isPinKnownLocally(newPin, getActiveRestaurantId())) return toast.error("Ce code est déjà celui d'un profil utilisateur");

    setSecureSetting('pos_pin', newPin);
    toast.success("Code PIN modifié !");
    setCurrentPin(''); setNewPin(''); setConfirmPin('');
  };

  const handleCloseApp = () => {
    if ((window as any).electronAPI?.closeApp) {
      (window as any).electronAPI.closeApp();
    } else {
      toast.error("Impossible de fermer depuis un navigateur web");
    }
  };

  const handleShutdownPC = () => {
    if ((window as any).electronAPI?.shutdownPC) {
      (window as any).electronAPI.shutdownPC();
    } else {
      toast.error("Action impossible sur le Web");
    }
  };

  const handleRestartPC = () => {
    if ((window as any).electronAPI?.restartPC) {
      (window as any).electronAPI.restartPC();
    } else {
      toast.error("Action impossible sur le Web");
    }
  };

  const handleGearClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setGearClicks(prev => {
      const nextCount = prev + 1;
      if (nextCount === 3) {
        setActiveTab('secret-system');
        setShowPowerMenu(false);
        return 0;
      }
      return nextCount;
    });
  };

  useEffect(() => {
    if (gearClicks === 0) return;
    const timeout = setTimeout(() => setGearClicks(0), 1500);
    return () => clearTimeout(timeout);
  }, [gearClicks]);

  const menuItems = [
    { id: 'printing', icon: Printer, label: 'Impression', description: 'Tickets et matériels' },
    { id: 'customer-display', icon: Monitor, label: 'Écran client', description: 'Second écran' },
    { id: 'tpe', icon: CreditCard, label: 'TPE', description: 'SumUp Solo' },
    { id: 'order-arrival', icon: Inbox, label: 'Commandes', description: 'Statut à l\'arrivée' },
    { id: 'security', icon: ShieldCheck, label: 'Sécurité', description: 'Code PIN d\'accès' },
    { id: 'users', icon: Users, label: 'Utilisateurs', description: 'Profils, codes et droits' },
  ].filter(item => {
    // Profils : réservé à « Gérer les profils » (le profil Standard a tous les droits, comme avant)
    if (item.id === 'users') return can('profils');
    // Profil Standard supprimé : son code ne sert plus, l'onglet Sécurité est masqué
    if (item.id === 'security') return readStaffCache(getActiveRestaurantId())?.masterCodeDisabled !== true;
    return true;
  });

  // 🟢 TRIPLE-CLIC : Affichage direct du composant PosSetup (source de vérité unique)
  if (activeTab === 'secret-system') {
    return createPortal(
      <div className="fixed inset-0 z-[100000]">
        <button
          type="button"
          onClick={() => setActiveTab('printing')}
          className="fixed top-3 left-6 z-[100001] flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-neutral-300 hover:text-white transition-all text-xs font-semibold uppercase tracking-wider cursor-pointer border border-white/10 backdrop-blur-md"
        >
          <ArrowLeft size={16} />
          <span>Retour aux réglages</span>
        </button>

        <PosSetup forceShow={true}>
          <></>
        </PosSetup>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-[99999] bg-[#F3F4F6] flex flex-col font-helvetica select-none">
      
      {/* EN-TÊTE RÉGLAGES */}
      <div className="bg-white h-24 border-b border-gray-200 flex items-center justify-between px-10 flex-shrink-0 shadow-sm z-10">
        <div className="flex items-center gap-5">
          <div 
            onClick={handleGearClick}
            className="w-14 h-14 bg-secondary text-white rounded-2xl flex items-center justify-center shadow-md cursor-pointer active:scale-95 transition-transform"
            title="Cliquez 3 fois pour jumeler ou dissocier"
          >
            <Settings size={32} />
          </div>
          <div>
            <h1 className="text-3xl font-black text-secondary uppercase tracking-tight leading-none">Réglages</h1>
            <p className="text-sm font-bold text-gray-400 uppercase tracking-widest mt-1">Configuration générale de la caisse</p>
          </div>
        </div>
        <button 
          onClick={onClose} 
          className="h-14 px-6 bg-red-50 text-red-600 rounded-2xl flex items-center justify-center font-black text-lg hover:bg-red-100 active:scale-95 transition-all gap-2 border border-red-100 cursor-pointer"
        >
          <X size={24} /> FERMER
        </button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        
        {/* SIDEBAR */}
        <div className="w-[380px] bg-white border-r border-gray-200 flex flex-col py-6 z-0">
          <div className="flex flex-col gap-2 px-4 flex-1 overflow-y-auto custom-scrollbar">
            {menuItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => { setActiveTab(item.id); setShowPowerMenu(false); }}
                  className={`w-full flex items-center justify-between p-4 rounded-2xl transition-all cursor-pointer ${
                    isActive 
                      ? 'bg-primary text-white shadow-md shadow-primary/20 scale-[1.02]' 
                      : 'bg-transparent text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  <div className="flex items-center gap-4">
                    <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${isActive ? 'bg-white/20' : 'bg-gray-100 text-gray-500'}`}>
                      <Icon size={24} />
                    </div>
                    <div className="text-left">
                      <div className={`text-lg font-black uppercase tracking-wider ${isActive ? 'text-white' : 'text-secondary'}`}>
                        {item.label}
                      </div>
                      <div className={`text-xs font-bold ${isActive ? 'text-white/70' : 'text-gray-400'}`}>
                        {item.description}
                      </div>
                    </div>
                  </div>
                  {isActive && <ChevronRight size={24} className="text-white/50" />}
                </button>
              );
            })}
          </div>

          {/* BOUTON D'ALIMENTATION */}
          <div className="px-6 mt-auto pt-4 border-t border-gray-100 flex justify-end relative">
            {showPowerMenu && (
              <div className="absolute bottom-16 right-6 w-56 bg-white rounded-2xl shadow-[0_10px_40px_-10px_rgba(0,0,0,0.25)] border border-gray-200 p-1.5 flex flex-col gap-0.5 animate-in fade-in slide-in-from-bottom-2 duration-150 z-50">
                <button 
                  onClick={() => { handleCloseApp(); setShowPowerMenu(false); }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-gray-100 rounded-xl transition-colors text-left text-secondary font-black uppercase text-[11px] tracking-wider cursor-pointer"
                >
                  <Power size={16} className="text-gray-500" />
                  Fermer
                </button>
                <button 
                  onClick={() => { handleRestartPC(); setShowPowerMenu(false); }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-orange-50 rounded-xl transition-colors text-left text-orange-600 font-black uppercase text-[11px] tracking-wider cursor-pointer"
                >
                  <RefreshCw size={16} className="text-orange-500" />
                  Redémarrer
                </button>
                <button 
                  onClick={() => { handleShutdownPC(); setShowPowerMenu(false); }}
                  className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-red-50 rounded-xl transition-colors text-left text-red-600 font-black uppercase text-[11px] tracking-wider cursor-pointer"
                >
                  <Power size={16} className="text-red-500" />
                  Éteindre
                </button>
              </div>
            )}

            <button
              onClick={() => setShowPowerMenu(!showPowerMenu)}
              className={`w-12 h-12 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
                showPowerMenu 
                  ? 'bg-red-500 text-white shadow-md shadow-red-500/20 scale-[1.02]' 
                  : 'bg-red-50 text-red-600 hover:bg-red-100 active:scale-95'
              }`}
              title="Alimentation"
            >
              <Power size={22} />
            </button>
          </div>
        </div>

        {/* ZONE DE CONTENU */}
        <div className="flex-1 overflow-y-auto p-10 bg-[#F3F4F6]">
          
          {/* ONGLET IMPRESSION */}
          {activeTab === 'printing' && (
            <div className="max-w-3xl animate-in fade-in duration-300">
              <div className="mb-8">
                <h2 className="text-3xl font-black text-secondary uppercase">Impression & Préférences</h2>
                <p className="text-gray-500 font-bold mt-2">Gérez le comportement des tickets et les modes de commande.</p>
              </div>

              <div className="bg-white rounded-[2rem] shadow-sm border border-gray-200 overflow-hidden space-y-2">
                <div className="p-8 space-y-6">
                  
                  {/* MODE DE COMMANDE PAR DÉFAUT */}
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-3">
                    <div className="flex items-center gap-3">
                      <ShoppingBag className="text-primary" size={24} />
                      <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Mode de Commande par Défaut</h3>
                    </div>
                    <p className="text-xs font-bold text-gray-400">Ce mode sera réinitialisé automatiquement à chaque nouvelle commande.</p>
                    
                    <select
                      value={defaultOrderType}
                      onChange={handleDefaultOrderTypeChange}
                      className="w-full bg-white border border-gray-300 rounded-xl px-4 py-3 text-sm font-black text-secondary shadow-sm focus:outline-none focus:border-primary"
                    >
                      <option value="EMPORTER">À EMPORTER (Défaut recommandé)</option>
                      <option value="SUR PLACE">SUR PLACE</option>
                      <option value="LIVRAISON">LIVRAISON</option>
                    </select>
                  </div>

                  {/* INTERRUPTEURS AUTOMATIQUES D'IMPRESSION */}
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-4">
                    <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Déclenchement Automatique</h3>
                    <div className="grid grid-cols-2 gap-4">
                      <label className="flex items-center gap-3 cursor-pointer p-3 bg-white rounded-xl border border-gray-200 shadow-sm">
                        <input 
                          type="checkbox" 
                          checked={autoPrintReceipt} 
                          onChange={(e) => { 
                            setAutoPrintReceipt(e.target.checked); 
                            setSecureSetting('auto_print_receipt', String(e.target.checked)); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Imprimer automatiquement le Ticket Client</span>
                      </label>

                      <label className="flex items-center gap-3 cursor-pointer p-3 bg-white rounded-xl border border-gray-200 shadow-sm">
                        <input 
                          type="checkbox" 
                          checked={printKitchenTicket} 
                          onChange={(e) => { 
                            setPrintKitchenTicket(e.target.checked); 
                            setSecureSetting('print_kitchen_ticket', String(e.target.checked)); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Imprimer automatiquement le Bon Cuisine</span>
                      </label>

                      <label className="flex items-center gap-3 cursor-pointer p-3 bg-white rounded-xl border border-gray-200 shadow-sm">
                        <input 
                          type="checkbox" 
                          checked={printBorneKitchen} 
                          onChange={(e) => { 
                            setPrintBorneKitchen(e.target.checked); 
                            setBorneKitchenPrintEnabled(e.target.checked); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Bon Cuisine des commandes Borne payées</span>
                      </label>
                    </div>
                  </div>

                  {/* IMPRIMANTES — caisse Android : même interface que la borne */}
                  {showCards && (
                    <PrinterCardsBoundary onError={() => setCardsFailed(true)}>
                      <div className="space-y-3">
                        <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Imprimantes</h3>
                        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
                          <TicketPrinterCard
                            title="Imprimante ticket client"
                            role="caisse"
                            savedName={caissePrinter}
                            onSave={(n) => { setCaissePrinter(n); setSecureSetting('imprimante_caisse', n); }}
                          />
                          <TicketPrinterCard
                            title="Imprimante bon cuisine"
                            role="cuisine"
                            autoHint="même que le ticket client"
                            savedName={kitchenPrinter}
                            onSave={(n) => { setKitchenPrinter(n); setSecureSetting('imprimante_cuisine', n); }}
                          />
                          <TicketPrinterCard
                            title="Imprimante rapports Z/X"
                            role="rapports"
                            autoHint="même que le ticket client"
                            savedName={reportsPrinter}
                            onSave={(n) => { setReportsPrinter(n); setSecureSetting('imprimante_rapports', n); }}
                          />
                          <TicketPrinterCard
                            title="Imprimante livraison"
                            role="livraison"
                            autoHint="même que le ticket client"
                            savedName={deliveryPrinter}
                            onSave={(n) => { setDeliveryPrinter(n); setSecureSetting('imprimante_livraison', n); }}
                          />
                        </div>
                      </div>
                    </PrinterCardsBoundary>
                  )}

                  {/* AFFECTATION DES IMPRIMANTES */}
                  {!showCards && (
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-6">
                    <div className="flex items-center justify-between">
                      <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Affectation des Imprimantes</h3>
                      <button 
                        onClick={fetchPrinters}
                        className="px-4 py-2 bg-white border border-gray-300 rounded-xl text-xs font-bold text-secondary flex items-center gap-2 hover:bg-gray-100 active:scale-95 transition-all shadow-sm cursor-pointer"
                      >
                        <RefreshCw size={14} /> Actualiser la liste
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-6">
                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Imprimante Ticket Client</label>
                        <select 
                          value={caissePrinter}
                          onChange={(e) => { setCaissePrinter(e.target.value); setSecureSetting('imprimante_caisse', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="">-- Imprimante par défaut --</option>
                          {availablePrinters.map((p, idx) => (
                            <option key={idx} value={p.name}>{p.name} {p.isDefault ? '(Système)' : ''}</option>
                          ))}
                        </select>
                        <button onClick={() => handleTestPrint(caissePrinter, false)} className="mt-2 text-xs font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer">
                          <Printer size={12} /> Test impression Client
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Imprimante Bon Cuisine</label>
                        <select 
                          value={kitchenPrinter}
                          onChange={(e) => { setKitchenPrinter(e.target.value); setSecureSetting('imprimante_cuisine', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="">-- Imprimante par défaut --</option>
                          {availablePrinters.map((p, idx) => (
                            <option key={idx} value={p.name}>{p.name}</option>
                          ))}
                        </select>
                        <button onClick={() => handleTestPrint(kitchenPrinter, true)} className="mt-2 text-xs font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer">
                          <Printer size={12} /> Test impression Cuisine
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Imprimante Rapports Z/X</label>
                        <select 
                          value={reportsPrinter}
                          onChange={(e) => { setReportsPrinter(e.target.value); setSecureSetting('imprimante_rapports', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="">-- Même que Ticket Client --</option>
                          {availablePrinters.map((p, idx) => (
                            <option key={idx} value={p.name}>{p.name}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Imprimante Livraison</label>
                        <select 
                          value={deliveryPrinter}
                          onChange={(e) => { setDeliveryPrinter(e.target.value); setSecureSetting('imprimante_livraison', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="">-- Même que Bon Cuisine --</option>
                          {availablePrinters.map((p, idx) => (
                            <option key={idx} value={p.name}>{p.name}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                  )}

                  {/* FORMAT ET MISE EN PAGE */}
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-6">
                    <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Mise en page & Format</h3>

                    <div className="grid grid-cols-3 gap-6">
                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Largeur Papier</label>
                        <select 
                          value={receiptWidth}
                          onChange={(e) => { setReceiptWidth(e.target.value); setSecureSetting('receipt_width', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="58">58 mm (Compact)</option>
                          <option value="72">72 mm (Standard 80mm)</option>
                          <option value="80">80 mm (Plein)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Taille Police (Ticket Client)</label>
                        <select 
                          value={fontSize}
                          onChange={(e) => { setFontSize(e.target.value); setSecureSetting('receipt_font_size', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="small">Petite</option>
                          <option value="normal">Normale (Auto)</option>
                          <option value="large">Grande</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Marges</label>
                        <select 
                          value={marginType}
                          onChange={(e) => { setMarginType(e.target.value); setSecureSetting('receipt_margin_type', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="none">Sans marge (0mm)</option>
                          <option value="standard">Marge standard</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-6 pt-4 border-t border-gray-200">
                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Copies Ticket Client</label>
                        <input 
                          type="number" min={1} max={5} value={copiesClient}
                          onChange={(e) => { setCopiesClient(e.target.value); setSecureSetting('receipt_copies_client', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Copies Bon Cuisine</label>
                        <input 
                          type="number" min={1} max={5} value={copiesKitchen}
                          onChange={(e) => { setCopiesKitchen(e.target.value); setSecureSetting('receipt_copies_kitchen', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        />
                      </div>
                    </div>
                  </div>

                  {/* 🟢 NOUVEAU BLOC : LISIBILITÉ CUISINE & ALERTES VISUELLES */}
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-6">
                    <div className="flex items-center gap-3">
                      <Eye className="text-primary" size={24} />
                      <div>
                        <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Lisibilité Cuisine & Alertes Visuelles</h3>
                        <p className="text-xs font-bold text-gray-400">Optimisez la lecture à distance des bons de préparation en cuisine.</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-6 pt-2">
                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Taille du Texte Cuisine (Produits & Options)</label>
                        <select 
                          value={kitchenFontScale}
                          onChange={(e) => { 
                            setKitchenFontScale(e.target.value); 
                            setSecureSetting('kitchen_font_scale', e.target.value); 
                            toast.success("Taille du texte cuisine mise à jour !");
                          }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="normal">Normale (16px / 14px)</option>
                          <option value="large">Grande - Lecture à 1m (18px / 16px)</option>
                          <option value="xlarge">Très Grande - Lecture de loin (20px / 18px)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-gray-500 uppercase mb-2">Style Bandeau Produit (Cuisine)</label>
                        <select 
                          value={kitchenInvertedHeader ? 'true' : 'false'}
                          onChange={(e) => { 
                            const isInverted = e.target.value === 'true';
                            setKitchenInvertedHeader(isInverted); 
                            setSecureSetting('kitchen_inverted_header', isInverted ? 'true' : 'false'); 
                          }}
                          className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2.5 text-sm font-bold text-secondary shadow-sm"
                        >
                          <option value="true">Bandeau Noir Plein (Contraste Maximal)</option>
                          <option value="false">Encadré Blanc Bordure Épaisse (Économie chauffe)</option>
                        </select>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-gray-200">
                      <label className="flex items-center gap-3 cursor-pointer p-3 bg-white rounded-xl border border-gray-200 shadow-sm">
                        <input 
                          type="checkbox" 
                          checked={highlightMultiQty} 
                          onChange={(e) => { 
                            const val = e.target.checked;
                            setHighlightMultiQty(val); 
                            setSecureSetting('highlight_multi_qty', val ? 'true' : 'false'); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <div>
                          <span className="text-sm font-bold text-secondary block">Mettre en évidence les quantités multiples (2X, 3X...)</span>
                          <span className="text-xs font-bold text-gray-400">Affiche un badge contrasté quand un article est commandé en plusieurs exemplaires pour éviter les oublis.</span>
                        </div>
                      </label>
                    </div>
                  </div>

                  {/* VISUELS ET LOGO */}
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-6">
                    <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Logo & Visuels</h3>

                    <div className="grid grid-cols-2 gap-4 pt-4 border-t border-gray-200">
                      <label className="flex items-center gap-3 cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={showLogo} 
                          onChange={(e) => { 
                            const val = e.target.checked;
                            setShowLogo(val); 
                            setSecureSetting('show_logo', val ? 'true' : 'false'); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Afficher le Logo</span>
                      </label>

                      <label className="flex items-center gap-3 cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={showHeaderInfo} 
                          onChange={(e) => { 
                            const val = e.target.checked;
                            setShowHeaderInfo(val); 
                            setSecureSetting('show_header_info', val ? 'true' : 'false'); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Afficher Adresse/Tél</span>
                      </label>

                      <label className="flex items-center gap-3 cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={showTaxDetails} 
                          onChange={(e) => { 
                            const val = e.target.checked;
                            setShowTaxDetails(val); 
                            setSecureSetting('show_tax_details', val ? 'true' : 'false'); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Détail des Taxes HT/TVA</span>
                      </label>

                      <label className="flex items-center gap-3 cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={kitchenShowPrices} 
                          onChange={(e) => { 
                            const val = e.target.checked;
                            setKitchenShowPrices(val); 
                            setSecureSetting('kitchen_show_prices', val ? 'true' : 'false'); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Prix sur Bon Cuisine</span>
                      </label>
                    </div>
                  </div>

                  {/* PIED DE PAGE & QR CODE */}
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-6">
                    <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Pied de page & QR Code</h3>

                    <div>
                      <label className="flex items-center gap-3 cursor-pointer mb-3">
                        <input 
                          type="checkbox" 
                          checked={showFooterMessage} 
                          onChange={(e) => { 
                            const val = e.target.checked;
                            setShowFooterMessage(val); 
                            setSecureSetting('show_footer_message', val ? 'true' : 'false'); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Message de fin de ticket</span>
                      </label>
                      {showFooterMessage && (
                        <textarea 
                          rows={2} value={footerMessage}
                          onChange={(e) => { setFooterMessage(e.target.value); setSecureSetting('footer_custom_message', e.target.value); }}
                          className="w-full bg-white border border-gray-300 rounded-xl p-3 text-xs font-bold text-secondary shadow-sm"
                        />
                      )}
                    </div>

                    <div className="pt-4 border-t border-gray-200 space-y-4">
                      <label className="flex items-center gap-3 cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={showQrCode} 
                          onChange={(e) => { 
                            const val = e.target.checked;
                            setShowQrCode(val); 
                            setSecureSetting('show_qr_code', val ? 'true' : 'false'); 
                          }} 
                          className="w-5 h-5 accent-primary" 
                        />
                        <span className="text-sm font-bold text-secondary">Imprimer un QR Code</span>
                      </label>

                      {showQrCode && (
                        <div>
                          <div>
                            <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Lien du QR code (avis Google, site, Instagram…)</label>
                            <input 
                              type="text" value={qrCodeUrl}
                              onChange={(e) => { setQrCodeUrl(e.target.value); setSecureSetting('qr_code_custom_url', e.target.value); }}
                              className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2 text-sm font-bold text-secondary"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* ROUTAGE PAR CATÉGORIE */}
                  <div className="p-6 bg-gray-50 rounded-2xl border border-gray-200 shadow-sm space-y-6">
                    <h3 className="text-lg font-black text-secondary uppercase tracking-wide">Routage par Catégorie</h3>
                    <p className="text-xs font-bold text-gray-400">Dirigez automatiquement les articles de certaines catégories vers des imprimantes spécifiques.</p>

                    {currentCategories && currentCategories.length > 0 ? (
                      <div className="space-y-3 max-h-60 overflow-y-auto custom-scrollbar pr-2">
                        {currentCategories.map((cat, idx) => (
                          <div key={idx} className="flex items-center justify-between bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
                            <span className="text-xs font-black text-secondary uppercase tracking-wider">{cat}</span>
                            <select 
                              value={categoryRouting[cat] || 'cuisine'}
                              onChange={(e) => {
                                const newRouting = { ...categoryRouting, [cat]: e.target.value };
                                setCategoryRouting(newRouting);
                                setSecureSetting('category_printer_routing', JSON.stringify(newRouting));
                              }}
                              className="bg-gray-50 border border-gray-300 rounded-lg px-3 py-1.5 text-xs font-bold text-secondary focus:outline-none focus:border-primary"
                            >
                              <option value="cuisine">Imprimante Cuisine (Par défaut)</option>
                              <option value="caisse">Imprimante Caisse / Comptoir</option>
                              <option value="livraison">Imprimante Livraison</option>
                              <option value="rapports">Imprimante Rapports</option>
                            </select>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs font-bold text-gray-400 italic">Aucune catégorie détectée sur ce menu.</p>
                    )}
                  </div>

                </div>
              </div>
            </div>
          )}

          {/* ONGLET ÉCRAN CLIENT */}
          {activeTab === 'customer-display' && (
            <div className="max-w-3xl animate-in fade-in duration-300">
              <div className="mb-8">
                <h2 className="text-3xl font-black text-secondary uppercase">Écran client</h2>
              </div>
              <CustomerDisplaySettings />
            </div>
          )}

          {/* ONGLET TPE */}
          {activeTab === 'tpe' && (
            <div className="max-w-3xl animate-in fade-in duration-300">
              <div className="mb-8">
                <h2 className="text-3xl font-black text-secondary uppercase">TPE SumUp Solo</h2>
              </div>
              <SumUpSoloSettings />
            </div>
          )}

          {/* ONGLET STATUT À L'ARRIVÉE DES COMMANDES */}
          {activeTab === 'order-arrival' && (
            <div className="max-w-3xl animate-in fade-in duration-300">
              <div className="mb-8">
                <h2 className="text-3xl font-black text-secondary uppercase">Arrivée des commandes</h2>
                <p className="text-gray-500 font-bold mt-2">Pour chaque canal, choisissez si une nouvelle commande arrive en « Nouvelle » ou directement en « En cours ».</p>
              </div>
              <OrderArrivalSettings />
            </div>
          )}

          {/* ONGLET UTILISATEURS */}
          {activeTab === 'users' && can('profils') && (
            <div className="max-w-4xl animate-in fade-in duration-300">
              <div className="mb-8">
                <h2 className="text-3xl font-black text-secondary uppercase">Utilisateurs</h2>
                <p className="text-gray-500 font-bold mt-2">Chaque profil a son prénom, son code personnel, son rôle et ses droits.</p>
              </div>
              <StaffSettings masterPin={getSecureSetting('pos_pin', '1234')} onChange={() => setStaffVersion(v => v + 1)} />
            </div>
          )}

                    {/* ONGLET SÉCURITÉ */}
          {activeTab === 'security' && (
            <div className="max-w-3xl animate-in fade-in duration-300">
              <div className="mb-8">
                <h2 className="text-3xl font-black text-secondary uppercase">Code PIN</h2>
                <p className="text-gray-500 font-bold mt-2">Gérez le code de déverrouillage de la caisse.</p>
              </div>

              <div className="bg-white rounded-[2rem] shadow-sm border border-gray-200 overflow-hidden">
                <div className="p-8 space-y-6">
                  <div>
                    <label className="block text-sm font-bold text-gray-400 uppercase tracking-widest mb-2">Code Actuel</label>
                    <input 
                      type="password" inputMode="numeric" maxLength={4}
                      value={currentPin} onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, ''))}
                      className="w-full max-w-sm bg-gray-50 border-2 border-gray-200 rounded-xl px-6 py-4 text-3xl font-black tracking-[1em] focus:outline-none focus:border-primary"
                      placeholder="••••"
                    />
                  </div>
                  
                  <div className="pt-6 border-t border-gray-100">
                    <label className="block text-sm font-bold text-gray-400 uppercase tracking-widest mb-2 text-primary">Nouveau Code (4 chiffres)</label>
                    <input 
                      type="password" inputMode="numeric" maxLength={4}
                      value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                      className="w-full max-w-sm bg-primary/5 border-2 border-primary/20 rounded-xl px-6 py-4 text-3xl font-black text-primary tracking-[1em] focus:outline-none focus:border-primary"
                      placeholder="••••"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-gray-400 uppercase tracking-widest mb-2">Confirmer le nouveau code</label>
                    <input 
                      type="password" inputMode="numeric" maxLength={4}
                      value={confirmPin} onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                      className="w-full max-w-sm bg-gray-50 border-2 border-gray-200 rounded-xl px-6 py-4 text-3xl font-black tracking-[1em] focus:outline-none focus:border-primary"
                      placeholder="••••"
                    />
                  </div>
                </div>

                <div className="p-8 bg-gray-50 border-t border-gray-200 flex justify-end">
                  <button 
                    onClick={handleSavePin}
                    disabled={!currentPin || newPin.length !== 4 || confirmPin.length !== 4}
                    className="px-10 py-4 bg-primary text-white rounded-xl font-black text-lg uppercase tracking-wider flex items-center justify-center gap-3 hover:bg-primary/90 active:scale-95 disabled:opacity-50 transition-all shadow-md cursor-pointer"
                  >
                    <Save size={24} />
                    Mettre à jour le code
                  </button>
                </div>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>,
    document.body
  );
};

export default SettingsModal;