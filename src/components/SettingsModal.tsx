// @ts-nocheck
// Réglages de la caisse — style Studio (même charte et même organisation que les réglages de la borne) :
// accueil = en-tête + actions rapides + tuiles ; chaque tuile ouvre une page de lignes courtes,
// les choix s'ouvrent dans une fenêtre. Mêmes clés de réglage qu'avant (rien n'est perdu).
import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import PosSetup from '@/components/PosSetup';
import CustomerDisplaySettings from '@/components/CustomerDisplaySettings';
import SumUpSoloSettings from '@/components/SumUpSoloSettings';
import TicketPrinterCard, { hasAutoPrinter, PrinterCardsBoundary } from '@/components/TicketPrinterCard';
import StaffSettings from '@/components/StaffSettings';
import OrderArrivalSettings from '@/components/OrderArrivalSettings';
import { can, isPinKnownLocally, readStaffCache } from '@/lib/staff';
import { getActiveRestaurantId } from '@/lib/supabaseClient';
import { isBorneKitchenPrintEnabled, setBorneKitchenPrintEnabled } from '@/lib/borneKitchenPrint';
import { getSelectedReader, isSoloEnabled } from '@/services/sumupSolo';
import {
  StudioPage, StudioCard, StudioRow, StudioTile, StudioButton, StudioSectionTitle, StudioSheet,
  StudioChoice, StudioKeypad, StudioInput, StudioNote, StudioSegmented, type StudioTone,
} from '@/components/ui/studio';
import pkg from '../../package.json';

interface SettingsModalProps {
  onClose: () => void;
  currentCategories?: string[];
  onCategoriesReorder?: (newOrder: string[]) => void;
  restaurantName?: string;
  restaurantLogo?: string | null;
  logoBackground?: string;
}

// Réglage gardé par l'exe Windows (fichier) ou le navigateur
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

const SHEET_Z = 100050;

const ORDER_TYPES = [
  { value: 'SUR PLACE', label: 'Sur place' },
  { value: 'EMPORTER', label: 'Emporter' },
  { value: 'LIVRAISON', label: 'Livraison' },
];
const WIDTHS = [
  { value: '58', label: '58 mm' },
  { value: '72', label: '80 mm standard' },
  { value: '80', label: '80 mm plein' },
];
const FONT_SIZES = [
  { value: 'small', label: 'Petite' },
  { value: 'normal', label: 'Normale' },
  { value: 'large', label: 'Grande' },
];
const MARGINS = [
  { value: 'none', label: 'Sans marge' },
  { value: 'standard', label: 'Standard' },
];
const COPIES = ['1', '2', '3', '4', '5'].map(v => ({ value: v, label: v }));
const KITCHEN_SIZES = [
  { value: 'normal', label: 'Normale' },
  { value: 'large', label: 'Grande' },
  { value: 'xlarge', label: 'Très grande' },
];
const KITCHEN_HEADERS = [
  { value: 'true', label: 'Bandeau noir' },
  { value: 'false', label: 'Encadré' },
];
const ROUTES = [
  { value: 'cuisine', label: 'Cuisine' },
  { value: 'caisse', label: 'Caisse' },
  { value: 'livraison', label: 'Livraison' },
  { value: 'rapports', label: 'Rapports' },
];
const labelOf = (list: { value: string; label: string }[], v: string) => list.find(o => o.value === String(v))?.label || v;

type ChoiceSheet = { title: string; options: { value: string; label: string; detail?: string }[]; value: string; onPick: (v: string) => void; footer?: React.ReactNode };
type TextSheet = { title: string; value: string; multiline?: boolean; onSave: (v: string) => void };

const SettingsModal = ({ onClose, currentCategories, restaurantName, restaurantLogo, logoBackground }: SettingsModalProps) => {
  const [section, setSection] = useState<string | null>(null);
  const [showPairing, setShowPairing] = useState(false);
  const [logoTaps, setLogoTaps] = useState(0);
  const [, setStaffVersion] = useState(0);
  const [choiceSheet, setChoiceSheet] = useState<ChoiceSheet | null>(null);
  const [textSheet, setTextSheet] = useState<TextSheet | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [systemConfirm, setSystemConfirm] = useState<null | 'close' | 'restart' | 'shutdown'>(null);

  // --- Code d'accès ---
  const [pinStep, setPinStep] = useState<null | 'current' | 'new' | 'confirm'>(null);
  const [pinInput, setPinInput] = useState('');
  const [newPinDraft, setNewPinDraft] = useState('');

  // --- Commandes ---
  const [defaultOrderType, setDefaultOrderType] = useState(() => getSecureSetting('default_order_type', 'EMPORTER'));

  // --- Impression ---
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
  const [copiesClient, setCopiesClient] = useState(() => String(getSecureSetting('receipt_copies_client', '1')));
  const [copiesKitchen, setCopiesKitchen] = useState(() => String(getSecureSetting('receipt_copies_kitchen', '1')));

  // --- Cuisine ---
  const [kitchenFontScale, setKitchenFontScale] = useState(() => getSecureSetting('kitchen_font_scale', 'normal'));
  const [kitchenInvertedHeader, setKitchenInvertedHeader] = useState(() => getSecureSetting('kitchen_inverted_header', 'true') !== 'false');
  const [highlightMultiQty, setHighlightMultiQty] = useState(() => getSecureSetting('highlight_multi_qty', 'true') !== 'false');
  const [kitchenShowPrices, setKitchenShowPrices] = useState(() => getSecureSetting('kitchen_show_prices', 'false') === 'true');

  // --- Ticket client ---
  const [showLogo, setShowLogo] = useState(() => getSecureSetting('show_logo', 'true') !== 'false');
  const [showHeaderInfo, setShowHeaderInfo] = useState(() => getSecureSetting('show_header_info', 'true') !== 'false');
  const [showTaxDetails, setShowTaxDetails] = useState(() => getSecureSetting('show_tax_details', 'false') === 'true');
  const [showFooterMessage, setShowFooterMessage] = useState(() => getSecureSetting('show_footer_message', 'true') !== 'false');
  const [footerMessage, setFooterMessage] = useState(() => getSecureSetting('footer_custom_message', 'Merci de votre visite !\nA bientôt.'));
  const [showQrCode, setShowQrCode] = useState(() => getSecureSetting('show_qr_code', 'false') === 'true');
  const [qrCodeUrl, setQrCodeUrl] = useState(() => getSecureSetting('qr_code_custom_url', 'https://google.com'));

  const [categoryRouting, setCategoryRouting] = useState<Record<string, string>>(() => {
    try {
      const raw = getSecureSetting('category_printer_routing', '{}');
      return typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
    } catch (e) {
      return {};
    }
  });

  const fetchPrinters = async (notify = false) => {
    if ((window as any).electronAPI?.getPrinters) {
      try {
        const printers = await (window as any).electronAPI.getPrinters();
        setAvailablePrinters(printers || []);
        if (notify) toast.success('Liste actualisée');
      } catch (e) {
        console.error("Erreur lors du chargement des imprimantes :", e);
      }
    }
  };

  // Caisse Android : imprimantes trouvées toutes seules (une carte par imprimante, comme la borne).
  // Windows : liste des imprimantes installées. En cas d'erreur des cartes : retour à la liste.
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
    toast.info(isKitchenTest ? "Bon cuisine de test envoyé" : "Ticket client de test envoyé");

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
        { qty: 1, name: 'Tenders x5', name_kds: 'TENDERS X5', isSolo: true }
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
      if (res?.success) toast.success("Ticket de test imprimé");
      else toast.error(`Échec impression test : ${res?.error || 'erreur inconnue'}`);
    } catch (e: any) {
      toast.error(`Erreur : ${e.message}`);
    }
  };

  // --- Système ---
  const runSystem = (kind: 'close' | 'restart' | 'shutdown') => {
    const api = (window as any).electronAPI;
    const fn = kind === 'close' ? api?.closeApp : kind === 'restart' ? api?.restartPC : api?.shutdownPC;
    if (fn) fn();
    else toast.error("Action impossible sur le Web");
    setSystemConfirm(null);
  };

  // Logo touché 3 fois : association de la caisse à un restaurant (accès caché, comme avant)
  const handleLogoTap = () => {
    setLogoTaps(prev => {
      const next = prev + 1;
      if (next >= 3) { setShowPairing(true); return 0; }
      return next;
    });
  };
  useEffect(() => {
    if (logoTaps === 0) return;
    const t = setTimeout(() => setLogoTaps(0), 1500);
    return () => clearTimeout(t);
  }, [logoTaps]);

  // --- Code d'accès : actuel → nouveau → confirmation ---
  const pinDigit = (d: string) => {
    if (pinInput.length >= 4) return;
    const next = pinInput + d;
    setPinInput(next);
    if (next.length < 4) return;
    setTimeout(() => {
      if (pinStep === 'current') {
        if (next !== String(getSecureSetting('pos_pin', '1234'))) { toast.error('Code actuel incorrect'); setPinInput(''); return; }
        setPinStep('new'); setPinInput('');
      } else if (pinStep === 'new') {
        if (isPinKnownLocally(next, getActiveRestaurantId())) { toast.error("Ce code est déjà celui d'un profil"); setPinInput(''); return; }
        setNewPinDraft(next); setPinStep('confirm'); setPinInput('');
      } else if (pinStep === 'confirm') {
        if (next !== newPinDraft) { toast.error('Les codes ne correspondent pas'); setPinStep('new'); setPinInput(''); setNewPinDraft(''); return; }
        setSecureSetting('pos_pin', next);
        toast.success('Code modifié');
        setPinStep(null); setPinInput(''); setNewPinDraft('');
      }
    }, 120);
  };
  const closePinSheet = () => { setPinStep(null); setPinInput(''); setNewPinDraft(''); };

  // --- Raccourcis d'édition ---
  const save = (key: string, setter: (v: any) => void) => (v: string) => { setter(v); setSecureSetting(key, v); };
  const toggle = (key: string, value: boolean, setter: (v: boolean) => void) => () => {
    const next = !value;
    setter(next);
    setSecureSetting(key, next ? 'true' : 'false');
  };
  const openChoice = (title: string, options: ChoiceSheet['options'], value: string, onPick: (v: string) => void, footer?: React.ReactNode) =>
    setChoiceSheet({ title, options, value: String(value), onPick, footer });
  const openText = (title: string, value: string, onSave: (v: string) => void, multiline = false) => {
    setTextDraft(value || '');
    setTextSheet({ title, value, onSave, multiline });
  };

  // Choix d'une imprimante (Windows)
  const printerOptions = (emptyLabel: string) => [
    { value: '', label: emptyLabel },
    ...availablePrinters.map(p => ({ value: p.name, label: p.name, detail: p.isDefault ? 'Imprimante système' : undefined })),
  ];
  const pickPrinter = (title: string, value: string, emptyLabel: string, key: string, setter: (v: string) => void, test?: { kitchen: boolean }) =>
    openChoice(title, printerOptions(emptyLabel), value, save(key, setter), (
      <>
        <StudioButton onClick={() => fetchPrinters(true)}>Actualiser</StudioButton>
        {test
          ? <StudioButton variant="primary" onClick={() => handleTestPrint(getSecureSetting(key, '') || undefined, test.kitchen)}>Test</StudioButton>
          : <StudioButton variant="primary" onClick={() => setChoiceSheet(null)}>OK</StudioButton>}
      </>
    ));

  // --- États affichés sur l'accueil ---
  const masterVisible = readStaffCache(getActiveRestaurantId())?.masterCodeDisabled !== true;
  const soloReader = (() => { try { return isSoloEnabled() ? getSelectedReader() : null; } catch { return null; } })();
  const displayOn = String(getSecureSetting('customer_display_enabled', 'true')) !== 'false';

  const sections: { id: string; title: string; status: string; tone: StudioTone }[] = [
    { id: 'impression', title: 'Impression', status: showCards ? 'Automatique' : (caissePrinter || 'Par défaut'), tone: 'ok' },
    { id: 'tickets', title: 'Ticket client', status: labelOf(WIDTHS, receiptWidth), tone: 'idle' },
    { id: 'cuisine', title: 'Cuisine', status: ({ normal: 'Texte normal', large: 'Grand texte', xlarge: 'Très grand texte' } as Record<string, string>)[kitchenFontScale] || 'Texte normal', tone: 'idle' },
    { id: 'commandes', title: 'Commandes', status: labelOf(ORDER_TYPES, defaultOrderType), tone: 'idle' },
    { id: 'ecran', title: 'Écran client', status: displayOn ? 'Activé' : 'Désactivé', tone: displayOn ? 'ok' : 'idle' },
    { id: 'paiement', title: 'Paiement', status: soloReader ? (soloReader.name || 'Prêt') : 'Sans terminal', tone: soloReader ? 'ok' : 'idle' },
    ...(can('profils') ? [{ id: 'utilisateurs', title: 'Utilisateurs', status: 'Profils et droits', tone: 'idle' as StudioTone }] : []),
    ...(masterVisible ? [{ id: 'code', title: "Code d'accès", status: '••••', tone: 'idle' as StudioTone }] : []),
    { id: 'maintenance', title: 'Maintenance', status: 'Redémarrer, éteindre', tone: 'idle' },
  ];
  const current = sections.find(s => s.id === section) || null;
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const openSec = (id: string | null) => { setSection(id); scrollRef.current?.scrollTo({ top: 0 }); };

  if (showPairing) {
    return createPortal(
      <div className="fixed inset-0 z-[100000]">
        <button
          type="button"
          onClick={() => setShowPairing(false)}
          className="studio fixed top-4 left-6 z-[100001] h-11 px-5 rounded-full text-[15px] font-semibold active:scale-95 transition-transform"
          style={{ background: 'var(--st-raised)', color: 'var(--st-text)' }}
        >
          ‹ Réglages
        </button>
        <PosSetup forceShow={true}>
          <></>
        </PosSetup>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div ref={scrollRef} className="fixed inset-0 z-[99999] overflow-y-auto studio">
      <StudioPage>
        <div className="w-full max-w-[860px] px-6 pt-10 pb-20 flex flex-col gap-10">

          {!current ? (
            <>
              <header className="flex items-center gap-5">
                <button
                  type="button"
                  onClick={handleLogoTap}
                  className="w-16 h-16 rounded-[20px] flex items-center justify-center overflow-hidden flex-shrink-0"
                  style={{ background: logoBackground || 'var(--st-raised)' }}
                  aria-label="Logo"
                >
                  {restaurantLogo && <img src={restaurantLogo} alt="" className="w-full h-full object-contain p-2" />}
                </button>
                <div className="flex-1 min-w-0">
                  <h1 className="text-[34px] font-extrabold tracking-[-0.025em] leading-none">Réglages</h1>
                  <p className="mt-2 text-[16px] truncate" style={{ color: 'var(--st-text-2)' }}>
                    {restaurantName && restaurantName !== 'VOTRE RESTAURANT' ? restaurantName : 'Restaurant'} · Caisse
                  </p>
                  <p className="mt-0.5 text-[13px] font-medium" style={{ color: 'var(--st-text-3)' }}>Version {pkg.version}</p>
                </div>
                <StudioButton variant="primary" onClick={onClose}>Terminer</StudioButton>
              </header>

              <div className="grid grid-cols-3 gap-3">
                <StudioButton onClick={() => window.location.reload()}>Actualiser</StudioButton>
                <StudioButton onClick={() => setSystemConfirm('restart')}>Redémarrer</StudioButton>
                <StudioButton onClick={() => setSystemConfirm('shutdown')}>Éteindre</StudioButton>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {sections.map(sec => (
                  <StudioTile key={sec.id} title={sec.title} status={sec.status} tone={sec.tone} onClick={() => openSec(sec.id)} />
                ))}
              </div>
            </>
          ) : (
            <>
              <div>
                <button
                  type="button"
                  onClick={() => openSec(null)}
                  className="h-11 -ml-1 pr-4 text-[17px] font-semibold active:opacity-60"
                  style={{ color: 'var(--st-text-2)' }}
                >
                  ‹ Réglages
                </button>
                <h1 className="mt-2 text-[34px] font-extrabold tracking-[-0.025em] leading-none">{current.title}</h1>
              </div>

              {section === 'impression' && (
                <>
                  {showCards ? (
                    <PrinterCardsBoundary onError={() => setCardsFailed(true)}>
                      <StudioCard>
                        <TicketPrinterCard title="Ticket client" role="caisse" savedName={caissePrinter}
                          onSave={(n) => { setCaissePrinter(n); setSecureSetting('imprimante_caisse', n); }} />
                        <TicketPrinterCard title="Bon cuisine" role="cuisine" autoHint="même que le ticket client" savedName={kitchenPrinter}
                          onSave={(n) => { setKitchenPrinter(n); setSecureSetting('imprimante_cuisine', n); }} />
                        <TicketPrinterCard title="Rapports X / Z" role="rapports" autoHint="même que le ticket client" savedName={reportsPrinter}
                          onSave={(n) => { setReportsPrinter(n); setSecureSetting('imprimante_rapports', n); }} />
                        <TicketPrinterCard title="Livraison" role="livraison" autoHint="même que le ticket client" savedName={deliveryPrinter}
                          onSave={(n) => { setDeliveryPrinter(n); setSecureSetting('imprimante_livraison', n); }} />
                      </StudioCard>
                    </PrinterCardsBoundary>
                  ) : (
                    <StudioCard>
                      <StudioRow label="Ticket client" value={caissePrinter || 'Par défaut'}
                        onClick={() => pickPrinter('Ticket client', caissePrinter, 'Imprimante par défaut', 'imprimante_caisse', setCaissePrinter, { kitchen: false })} />
                      <StudioRow label="Bon cuisine" value={kitchenPrinter || 'Par défaut'}
                        onClick={() => pickPrinter('Bon cuisine', kitchenPrinter, 'Imprimante par défaut', 'imprimante_cuisine', setKitchenPrinter, { kitchen: true })} />
                      <StudioRow label="Rapports X / Z" value={reportsPrinter || 'Comme le ticket'}
                        onClick={() => pickPrinter('Rapports X / Z', reportsPrinter, 'Même que le ticket client', 'imprimante_rapports', setReportsPrinter)} />
                      <StudioRow label="Livraison" value={deliveryPrinter || 'Comme la cuisine'}
                        onClick={() => pickPrinter('Livraison', deliveryPrinter, 'Même que le bon cuisine', 'imprimante_livraison', setDeliveryPrinter)} />
                    </StudioCard>
                  )}

                  <StudioCard>
                    <StudioRow label="Ticket client automatique" toggle={{ checked: autoPrintReceipt, onChange: toggle('auto_print_receipt', autoPrintReceipt, setAutoPrintReceipt) }} />
                    <StudioRow label="Bon cuisine automatique" toggle={{ checked: printKitchenTicket, onChange: toggle('print_kitchen_ticket', printKitchenTicket, setPrintKitchenTicket) }} />
                    <StudioRow label="Bon cuisine des commandes borne" toggle={{ checked: printBorneKitchen, onChange: () => { const v = !printBorneKitchen; setPrintBorneKitchen(v); setBorneKitchenPrintEnabled(v); } }} />
                  </StudioCard>

                  {!showCards && (
                    <StudioCard>
                      <StudioRow label="Tester le ticket client" onClick={() => handleTestPrint(caissePrinter || undefined, false)} />
                      <StudioRow label="Tester le bon cuisine" onClick={() => handleTestPrint(kitchenPrinter || undefined, true)} />
                    </StudioCard>
                  )}
                </>
              )}

              {section === 'tickets' && (
                <>
                  <StudioCard>
                    <StudioRow label="Largeur du papier" value={labelOf(WIDTHS, receiptWidth)}
                      onClick={() => openChoice('Largeur du papier', WIDTHS, receiptWidth, save('receipt_width', setReceiptWidth))} />
                    <StudioRow label="Taille du texte" value={labelOf(FONT_SIZES, fontSize)}
                      onClick={() => openChoice('Taille du texte', FONT_SIZES, fontSize, save('receipt_font_size', setFontSize))} />
                    <StudioRow label="Marges" value={labelOf(MARGINS, marginType)}
                      onClick={() => openChoice('Marges', MARGINS, marginType, save('receipt_margin_type', setMarginType))} />
                    <StudioRow label="Exemplaires" value={copiesClient}
                      onClick={() => openChoice('Exemplaires du ticket client', COPIES, copiesClient, save('receipt_copies_client', setCopiesClient))} />
                  </StudioCard>

                  <StudioCard>
                    <StudioRow label="Logo" toggle={{ checked: showLogo, onChange: toggle('show_logo', showLogo, setShowLogo) }} />
                    <StudioRow label="Adresse et téléphone" toggle={{ checked: showHeaderInfo, onChange: toggle('show_header_info', showHeaderInfo, setShowHeaderInfo) }} />
                    <StudioRow label="Détail de la TVA" toggle={{ checked: showTaxDetails, onChange: toggle('show_tax_details', showTaxDetails, setShowTaxDetails) }} />
                  </StudioCard>

                  <StudioCard>
                    <StudioRow label="Message de fin" toggle={{ checked: showFooterMessage, onChange: toggle('show_footer_message', showFooterMessage, setShowFooterMessage) }} />
                    {showFooterMessage && (
                      <StudioRow label="Texte du message" value={String(footerMessage || '').split('\n')[0]}
                        onClick={() => openText('Message de fin', footerMessage, save('footer_custom_message', setFooterMessage), true)} />
                    )}
                    <StudioRow label="QR code" toggle={{ checked: showQrCode, onChange: toggle('show_qr_code', showQrCode, setShowQrCode) }} />
                    {showQrCode && (
                      <StudioRow label="Lien du QR code" value={String(qrCodeUrl || '').replace(/^https?:\/\//, '')}
                        onClick={() => openText('Lien du QR code', qrCodeUrl, save('qr_code_custom_url', setQrCodeUrl))} />
                    )}
                  </StudioCard>
                </>
              )}

              {section === 'cuisine' && (
                <>
                  <StudioCard>
                    <StudioRow label="Taille du texte" value={labelOf(KITCHEN_SIZES, kitchenFontScale)}
                      onClick={() => openChoice('Taille du texte en cuisine', KITCHEN_SIZES, kitchenFontScale, save('kitchen_font_scale', setKitchenFontScale))} />
                    <StudioRow label="Nom des produits" value={labelOf(KITCHEN_HEADERS, kitchenInvertedHeader ? 'true' : 'false')}
                      onClick={() => openChoice('Nom des produits', KITCHEN_HEADERS, kitchenInvertedHeader ? 'true' : 'false', (v) => { setKitchenInvertedHeader(v === 'true'); setSecureSetting('kitchen_inverted_header', v); })} />
                    <StudioRow label="Exemplaires" value={copiesKitchen}
                      onClick={() => openChoice('Exemplaires du bon cuisine', COPIES, copiesKitchen, save('receipt_copies_kitchen', setCopiesKitchen))} />
                  </StudioCard>

                  <StudioCard>
                    <StudioRow label="Quantités en évidence" toggle={{ checked: highlightMultiQty, onChange: toggle('highlight_multi_qty', highlightMultiQty, setHighlightMultiQty) }} />
                    <StudioRow label="Prix sur le bon" toggle={{ checked: kitchenShowPrices, onChange: toggle('kitchen_show_prices', kitchenShowPrices, setKitchenShowPrices) }} />
                  </StudioCard>

                  {currentCategories && currentCategories.length > 0 && (
                    <div>
                      <StudioSectionTitle>Imprimante par catégorie</StudioSectionTitle>
                      <StudioCard>
                        {currentCategories.map(cat => (
                          <StudioRow
                            key={cat}
                            label={cat}
                            value={labelOf(ROUTES, categoryRouting[cat] || 'cuisine')}
                            onClick={() => openChoice(cat, ROUTES, categoryRouting[cat] || 'cuisine', (v) => {
                              const next = { ...categoryRouting, [cat]: v };
                              setCategoryRouting(next);
                              setSecureSetting('category_printer_routing', JSON.stringify(next));
                            })}
                          />
                        ))}
                      </StudioCard>
                    </div>
                  )}
                </>
              )}

              {section === 'commandes' && (
                <>
                  <div>
                    <StudioSectionTitle>Mode par défaut</StudioSectionTitle>
                    <StudioSegmented
                      options={ORDER_TYPES}
                      value={defaultOrderType}
                      onChange={save('default_order_type', setDefaultOrderType)}
                    />
                  </div>
                  <div>
                    <StudioSectionTitle>Arrivée des commandes</StudioSectionTitle>
                    <OrderArrivalSettings />
                  </div>
                </>
              )}

              {section === 'ecran' && <CustomerDisplaySettings />}

              {section === 'paiement' && <SumUpSoloSettings />}

              {section === 'utilisateurs' && can('profils') && (
                <StaffSettings masterPin={getSecureSetting('pos_pin', '1234')} onChange={() => setStaffVersion(v => v + 1)} />
              )}

              {section === 'code' && (
                <StudioCard>
                  <StudioRow label="Code de la caisse" value="••••" onClick={() => { setPinInput(''); setPinStep('current'); }} />
                </StudioCard>
              )}

              {section === 'maintenance' && (
                <>
                  <StudioCard>
                    <StudioRow label="Actualiser" onClick={() => window.location.reload()} />
                    <StudioRow label="Association au restaurant" onClick={() => setShowPairing(true)} />
                  </StudioCard>
                  <StudioCard>
                    <StudioRow label="Fermer l'application" onClick={() => setSystemConfirm('close')} />
                    <StudioRow label="Redémarrer" onClick={() => setSystemConfirm('restart')} />
                    <StudioRow label="Éteindre" danger onClick={() => setSystemConfirm('shutdown')} />
                  </StudioCard>
                </>
              )}
            </>
          )}
        </div>
      </StudioPage>

      {/* Choix dans une liste */}
      <StudioSheet
        open={!!choiceSheet}
        zIndex={SHEET_Z}
        title={choiceSheet?.title}
        onClose={() => setChoiceSheet(null)}
        footer={choiceSheet?.footer}
      >
        <div className="flex flex-col gap-2">
          {choiceSheet?.options.map(o => (
            <StudioChoice
              key={o.value || '__vide'}
              label={o.label}
              detail={o.detail}
              selected={String(choiceSheet.value) === String(o.value)}
              onClick={() => {
                choiceSheet.onPick(o.value);
                // Imprimante : la fenêtre reste ouverte pour pouvoir tester
                if (choiceSheet.footer) setChoiceSheet({ ...choiceSheet, value: o.value });
                else setChoiceSheet(null);
              }}
            />
          ))}
          {choiceSheet && choiceSheet.options.length === 1 && choiceSheet.footer && (
            <StudioNote>Aucune imprimante trouvée</StudioNote>
          )}
        </div>
      </StudioSheet>

      {/* Saisie d'un texte */}
      <StudioSheet
        open={!!textSheet}
        zIndex={SHEET_Z}
        title={textSheet?.title}
        onClose={() => setTextSheet(null)}
        footer={
          <>
            <StudioButton onClick={() => setTextSheet(null)}>Annuler</StudioButton>
            <StudioButton variant="primary" onClick={() => { textSheet?.onSave(textDraft); setTextSheet(null); toast.success('Enregistré'); }}>Enregistrer</StudioButton>
          </>
        }
      >
        {textSheet?.multiline ? (
          <textarea
            rows={3}
            value={textDraft}
            onChange={(e) => setTextDraft(e.target.value)}
            className="w-full px-5 py-4 rounded-[18px] text-[18px] outline-none resize-none"
            style={{ background: 'var(--st-raised)', color: 'var(--st-text)', boxShadow: 'inset 0 0 0 1px var(--st-line)', userSelect: 'text', WebkitUserSelect: 'text' }}
          />
        ) : (
          <StudioInput value={textDraft} onChange={(e) => setTextDraft(e.target.value)} style={{ userSelect: 'text', WebkitUserSelect: 'text' }} />
        )}
      </StudioSheet>

      {/* Code d'accès */}
      <StudioSheet
        open={!!pinStep}
        zIndex={SHEET_Z}
        title={pinStep === 'current' ? 'Code actuel' : pinStep === 'new' ? 'Nouveau code' : 'Confirmer le code'}
        onClose={closePinSheet}
      >
        <StudioKeypad
          value={pinInput}
          onDigit={pinDigit}
          onClear={() => setPinInput('')}
          onBack={() => setPinInput(p => p.slice(0, -1))}
        />
      </StudioSheet>

      {/* Fermer / redémarrer / éteindre */}
      <StudioSheet
        open={!!systemConfirm}
        zIndex={SHEET_Z}
        title={systemConfirm === 'close' ? "Fermer l'application ?" : systemConfirm === 'restart' ? 'Redémarrer ?' : 'Éteindre ?'}
        onClose={() => setSystemConfirm(null)}
        footer={
          <>
            <StudioButton onClick={() => setSystemConfirm(null)}>Annuler</StudioButton>
            <StudioButton variant={systemConfirm === 'shutdown' ? 'danger' : 'primary'} onClick={() => systemConfirm && runSystem(systemConfirm)}>
              {systemConfirm === 'close' ? 'Fermer' : systemConfirm === 'restart' ? 'Redémarrer' : 'Éteindre'}
            </StudioButton>
          </>
        }
      />
    </div>,
    document.body
  );
};

export default SettingsModal;
