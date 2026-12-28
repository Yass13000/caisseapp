// @ts-nocheck
import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { supabase, RESTAURANT_ID, getActiveRestaurantId } from '@/lib/supabaseClient';
import {
  X, Printer, Lock, Banknote, CreditCard, RotateCcw, Ticket, Wallet, User, Monitor, PenLine, Truck
} from 'lucide-react';
import { toast } from 'sonner';
import { ORDER_TYPE_ID } from '@/lib/orderTypes';
import { requirePermission } from '@/components/PermissionGate';
import { staffSessionFields, logAction } from '@/lib/staff';
import { HelpButton } from '@/components/help/HelpCenter';
import { LectureRatee, lectureRateeMot } from '@/components/LectureRatee';
import { StudioCard, StudioRow, StudioSectionTitle, StudioButton, StudioChip, StudioStatus, StudioNote } from '@/components/ui/studio';

// Supabase rend 1000 lignes au plus par lecture : on lit page par page pour ne jamais tronquer un Z
const fetchAllRows = async (build: () => any): Promise<{ data: any[] | null; error: any }> => {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().order('id', { ascending: true }).range(from, from + 999);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < 1000) return { data: rows, error: null };
  }
};

interface CashSessionModalProps {
  onClose: (isSuccess?: boolean) => void;
  currentSessionId: string | null;
  onSessionOpened: (sessionId: string) => void;
  /** Envoie les tickets restés sur cette caisse ; rend ce qui n'est pas parti (null = illisible) */
  onFlushOffline?: () => Promise<{ count: number; total: number } | null>;
  onSessionClosed: () => void;
  themeColors?: { primary: string; secondary: string; accent: string };
}

const getSecureSetting = (key: string, defaultValue: any) => {
  if ((window as any).electronAPI?.getSetting) {
    return (window as any).electronAPI.getSetting(key, defaultValue);
  }
  const local = localStorage.getItem(key);
  if (local === null || local === undefined) return defaultValue;
  return local;
};

const round2 = (num: number) => Math.round((Number(num) || 0) * 100) / 100;

const CashSessionModal = ({
  onClose,
  currentSessionId,
  onSessionOpened,
  onFlushOffline,
  onSessionClosed,
  themeColors = { primary: '#04B855', secondary: '#1f2937', accent: '#FBBF24' }
}: CashSessionModalProps) => {
  
  // États ouverture
  const [openingFloatStr, setOpeningFloatStr] = useState('100');
  
  // États consultation & clôture
  const [isLoading, setIsLoading] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [sessionReport, setSessionReport] = useState<any>(null);
  const [countedCashStr, setCountedCashStr] = useState('');
  const [isClosingConfirm, setIsClosingConfirm] = useState(false);

  // 1. Récupération robuste des données de la session
  const fetchSessionReportData = async (sessionId: string, opts: { keepCounted?: boolean; silent?: boolean } = {}): Promise<any | null> => {
    if (!opts.silent) setIsLoading(true);
    try {
      const activeRestoId = getActiveRestaurantId() || RESTAURANT_ID;

      // A. Informations du restaurant
      const { data: resto } = await supabase
        .from('restaurants')
        .select('id, name, restaurant_name, address, phone, tva, logo_url')
        .eq('id', activeRestoId)
        .maybeSingle();

      // B. Informations de la session
      const { data: session, error: sessionErr } = await supabase
        .from('cash_sessions')
        .select('*')
        .eq('id', sessionId)
        .single();

      if (sessionErr || !session) {
        // Lecture ratée (coupure) : ce n'est pas « introuvable », la fenêtre propose de réessayer
        const absente = !sessionErr || (sessionErr as any).code === 'PGRST116';
        toast.error(absente ? "Session de caisse introuvable" : lectureRateeMot());
        setIsLoading(false);
        return;
      }

      // C. Commandes payées rattachées à la session (exclusion des annulées)
      const { data: orders, error: ordersErr } = await fetchAllRows(() => supabase
        .from('orders')
        .select('total_price, payment_method, cash_amount, order_origin')
        .eq('session_id', sessionId)
        .eq('is_paid', true)
        .neq('status', 'Annulée'));
      // Jamais de Z à 0 € parce que la lecture des ventes a échoué
      if (ordersErr) throw ordersErr;

      // Ventes par profil utilisateur (lecture à part : si elle échoue, le Z reste identique)
      let staffBreakdown: { name: string; total: number; count: number }[] = [];
      try {
        const { data: staffRows, error: staffErr } = await fetchAllRows(() => supabase
          .from('orders')
          .select('total_price, staff_name')
          .eq('session_id', sessionId)
          .eq('is_paid', true)
          .neq('status', 'Annulée')
          .not('staff_name', 'is', null));
        if (!staffErr && staffRows && staffRows.length > 0) {
          const byName = new Map<string, { name: string; total: number; count: number }>();
          staffRows.forEach((r: any) => {
            const cur = byName.get(r.staff_name) || { name: r.staff_name, total: 0, count: 0 };
            cur.total = round2(cur.total + round2(r.total_price || 0));
            cur.count += 1;
            byName.set(r.staff_name, cur);
          });
          staffBreakdown = [...byName.values()].sort((a, b) => b.total - a.total);
        }
      } catch { /* sans effet sur le Z */ }

      // Commandes payées puis annulées (remboursées) et commandes corrigées : information du Z,
      // déjà hors chiffre d'affaires. Lecture à part : si elle échoue, le Z reste identique.
      let refundCount = 0, refundTotal = 0, correctionCount = 0;
      try {
        const [refunds, corrections] = await Promise.all([
          supabase.from('orders').select('refund_amount').eq('session_id', sessionId).eq('status', 'Annulée').eq('payment_status', 'refunded'),
          supabase.from('orders').select('id', { count: 'exact', head: true }).eq('session_id', sessionId).not('corrected_at', 'is', null).neq('status', 'Annulée'),
        ]);
        if (!refunds.error && refunds.data) {
          refundCount = refunds.data.length;
          refundTotal = round2(refunds.data.reduce((t: number, r: any) => t + round2(r.refund_amount || 0), 0));
        }
        if (!corrections.error) correctionCount = corrections.count || 0;
      } catch { /* sans effet sur le Z */ }

      // Livraisons encore à régler (payées au livreur, pas encore validées) : rappel avant le Z
      const { data: unpaidDeliveries } = await supabase
        .from('orders')
        .select('order_number, total_price, payment_method')
        .eq('session_id', sessionId)
        .eq('is_paid', false)
        .eq('order_type_id', ORDER_TYPE_ID.LIVRAISON)
        .neq('status', 'Annulée');

      let totalSales = 0;
      let totalCash = 0;
      let totalCard = 0;
      let cardSalesCaisse = 0;
      let cardSalesBorne = 0;
      let cardSalesApp = 0;
      let totalTicketResto = 0;

      (orders || []).forEach(o => {
        const amount = round2(o.total_price || 0);
        totalSales = round2(totalSales + amount);

        const method = String(o.payment_method || '')
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();

        const origin = String(o.order_origin || '').toLowerCase();

        // ⚠️ Le fractionné doit être testé EN PREMIER : son libellé contient aussi "Carte bancaire"
        if (method.includes('fractionn') || method.includes('mixte')) {
          const cashPart = round2(Math.min(amount, o.cash_amount || 0));
          // Part titre-restaurant inscrite dans le libellé, ex. « Fractionné (CB: 10.00€ + TR: 9.00€) »
          const trMatch = method.match(/\btr:\s*([0-9]+(?:[.,][0-9]+)?)/);
          const trPart = round2(Math.min(Math.max(0, amount - cashPart), trMatch ? parseFloat(trMatch[1].replace(',', '.')) || 0 : 0));
          const cardPart = round2(Math.max(0, amount - cashPart - trPart));
          totalCash = round2(totalCash + cashPart);
          totalTicketResto = round2(totalTicketResto + trPart);
          totalCard = round2(totalCard + cardPart);
          cardSalesCaisse = round2(cardSalesCaisse + cardPart);
        } else if (method.includes('carte') || method.includes('cb') || method.includes('card') || method.includes('sumup')) {
          totalCard = round2(totalCard + amount);
          if (origin.includes('borne') || origin.includes('kiosk')) cardSalesBorne = round2(cardSalesBorne + amount);
          else if (origin.includes('app') || origin.includes('web') || origin.includes('pwa')) cardSalesApp = round2(cardSalesApp + amount);
          else cardSalesCaisse = round2(cardSalesCaisse + amount);
        } else if (method === 'counter' || method.includes('espece') || method.includes('cash')) {
          totalCash = round2(totalCash + amount);
        } else if (method.includes('titre') || method.includes('ticket') || method.includes('resto')) {
          totalTicketResto = round2(totalTicketResto + amount);
        } else {
          totalCash = round2(totalCash + amount);
        }
      });

      const openingFloatVal = round2(session.opening_float ?? session.opening_cash_balance ?? 0);
      const expectedCashVal = round2(openingFloatVal + totalCash);

      const restoName = resto?.restaurant_name || resto?.name || 'VOTRE RESTAURANT';
      const tvaRate = Number(resto?.tva ?? 10);
      const totalHT = round2(totalSales / (1 + (tvaRate / 100)));
      const totalTVA = round2(totalSales - totalHT);

      const reportObj = {
        type: session.status === 'CLOSED' ? 'Z' : 'X',
        sessionId: session.id,
        openedAt: session.opened_at,
        closedAt: session.closed_at,
        
        name: restoName,
        restaurantName: restoName,
        restaurantAddress: resto?.address || null,
        restaurantPhone: resto?.phone || null,
        restaurantLogo: resto?.logo_url || null,
        tvaRate,
        totalHT,
        totalTVA,

        totalSales,
        totalCash,
        totalCard,
        cardSalesCaisse,
        cardSalesBorne,
        cardSalesApp,
        totalTicketResto,
        totalOrders: orders?.length || 0,
        unpaidDeliveries: unpaidDeliveries || [],
        openingFloat: openingFloatVal,
        expectedCash: expectedCashVal,
        staffBreakdown,
        refundCount,
        refundTotal,
        correctionCount,
        openedByName: session.opened_by_name || null
      };

      setSessionReport(reportObj);
      if (!opts.keepCounted) setCountedCashStr(expectedCashVal.toFixed(2));
      return reportObj;
    } catch (err) {
      console.error("Erreur rapport caisse :", err);
      toast.error("Erreur lors de l'analyse de la session");
      return null;
    } finally {
      if (!opts.silent) setIsLoading(false);
    }
  };

  useEffect(() => {
    if (currentSessionId) {
      fetchSessionReportData(currentSessionId);
    }
  }, [currentSessionId]);

  // 2. Impression du Ticket X ou Z
  const printReportTicket = async (reportPayload: any) => {
    if (!(window as any).electronAPI?.printReceipt) {
      toast.info(`Impression non disponible sur navigateur web (${reportPayload.type})`);
      return;
    }

    const targetPrinter = getSecureSetting('imprimante_rapports', getSecureSetting('imprimante_caisse', undefined));

    try {
      const res = await (window as any).electronAPI.printReceipt({
        ...reportPayload,
        orderType: `RAPPORT ${reportPayload.type}`
      }, targetPrinter);

      if (res?.success) {
        toast.success(`Ticket ${reportPayload.type} imprimé !`);
      } else {
        toast.error(`Erreur d'impression : ${res?.error || 'Inconnue'}`);
      }
    } catch (e) {
      console.error("Crash impression ticket :", e);
      toast.error("Échec de communication avec l'imprimante");
    }
  };

  // 3. Ouverture de Caisse
  const handleOpenSession = async () => {
    if (!(await requirePermission('caisse'))) return;
    const floatAmount = round2(parseFloat(openingFloatStr));
    if (isNaN(floatAmount) || floatAmount < 0) {
      return toast.error("Montant de fond de caisse invalide");
    }

    setIsProcessing(true);
    try {
      const activeRestoId = getActiveRestaurantId() || RESTAURANT_ID;

      // Déjà ouverte sur un autre poste (ou juste avant une coupure) : on la reprend, jamais deux sessions
      const { data: existing, error: existingErr } = await supabase
        .from('cash_sessions').select('id')
        .eq('restaurant_id', activeRestoId).eq('status', 'OPEN').is('closed_at', null)
        .order('opened_at', { ascending: false }).limit(1).maybeSingle();
      if (existingErr) throw existingErr;
      if (existing?.id) {
        toast.info("Caisse déjà ouverte : session reprise");
        onSessionOpened(existing.id);
        onClose(true);
        return;
      }

      // Écriture sur les deux champs de fond de caisse pour compatibilité totale
      const { data, error } = await supabase
        .from('cash_sessions')
        .insert([{
          restaurant_id: activeRestoId,
          opening_float: floatAmount,
          opening_cash_balance: floatAmount,
          status: 'OPEN',
          opened_at: new Date().toISOString(),
          ...staffSessionFields('opened')
        }])
        .select('id')
        .single();

      if (error) throw error;

      toast.success("Caisse ouverte avec succès !");
      logAction('ouverture_caisse', { sessionId: data.id, details: { fond: floatAmount } });
      onSessionOpened(data.id);
      onClose(true);
    } catch (e) {
      console.error("Erreur ouverture caisse :", e);
      toast.error("Impossible d'ouvrir la caisse");
    } finally {
      setIsProcessing(false);
    }
  };

  // 4. Clôture de Caisse (Ticket Z)
  const handleCloseSession = async () => {
    if (!currentSessionId || !sessionReport) return;

    const actualCashCounted = round2(parseFloat(countedCashStr));
    if (isNaN(actualCashCounted) || actualCashCounted < 0) {
      return toast.error("Veuillez saisir les espèces réelles comptées");
    }

    setIsProcessing(true);
    try {
      // Ventes restées sur cette caisse (coupure) : envoyées avant de clôturer, sinon elles sortent de ce Z
      if (onFlushOffline) {
        const left = await onFlushOffline();
        if (!left || left.count > 0) {
          const what = left
            ? `${left.count} ticket(s) pas encore envoyé(s)${left.total > 0 ? `, dont ${left.total.toFixed(2)} € encaissés` : ''}`
            : 'Tickets locaux illisibles';
          if (!window.confirm(`${what}.\nIls ne seront pas dans ce Z.\n\nClôturer quand même ?`)) return;
        }
      }
      // Chiffres relus au moment de clôturer : une vente encaissée pendant que l'écran Z était
      // ouvert (autre caisse, livreur, synchro hors-ligne) ne doit pas sortir de tous les Z.
      const fresh = await fetchSessionReportData(currentSessionId, { keepCounted: true, silent: true });
      if (!fresh) {
        toast.error("Impossible de relire les ventes : clôture annulée, réessayez");
        return;
      }
      if (Math.abs(fresh.totalSales - sessionReport.totalSales) > 0.004 || Math.abs(fresh.expectedCash - sessionReport.expectedCash) > 0.004) {
        toast.info(`Ventes mises à jour : ${fresh.totalSales.toFixed(2)} € — vérifiez le comptage puis clôturez`);
        return;
      }
      const report = fresh;
      const closedAt = new Date().toISOString();
      const discrepancy = round2(actualCashCounted - report.expectedCash);

      // Snapshot JSON identique au format natif des clôtures
      const snapshot = {
        opened_at: report.openedAt,
        closed_at: closedAt,
        opening_balance: report.openingFloat,
        totalSales: report.totalSales,
        cashSales: report.totalCash,
        cardSalesTotal: report.totalCard,
        cardSalesCaisse: report.cardSalesCaisse,
        cardSalesBorne: report.cardSalesBorne,
        cardSalesApp: report.cardSalesApp,
        expectedCash: report.expectedCash,
        closing_cash_counted: actualCashCounted,
        difference: discrepancy,
        ...(report.staffBreakdown?.length ? { staffBreakdown: report.staffBreakdown } : {}),
        ...(report.openedByName ? { opened_by_name: report.openedByName } : {})
      };

      // Mise à jour de tous les champs de clôture
      const { data: closedRows, error } = await supabase
        .from('cash_sessions')
        .update({
          status: 'CLOSED',
          closed_at: closedAt,
          closing_float_actual: actualCashCounted,
          closing_cash_counted: actualCashCounted,
          closing_cash_expected: report.expectedCash,
          total_sales: report.totalSales,
          total_cash: report.totalCash,
          total_card: report.totalCard,
          total_ticket_resto: report.totalTicketResto,
          z_ticket_snapshot: JSON.stringify(snapshot),
          ...staffSessionFields('closed')
        })
        .eq('id', currentSessionId)
        .eq('status', 'OPEN')
        .select('id');

      if (error) throw error;
      // Déjà clôturée sur un autre poste : son Z est gardé, rien n'est écrasé
      if (!closedRows?.length) {
        toast.error("Caisse déjà clôturée sur un autre poste");
        onSessionClosed();
        onClose(true);
        return;
      }
      logAction('z', { sessionId: currentSessionId, details: { total: report.totalSales, especes_comptees: actualCashCounted, ecart: discrepancy } });

      const finalZPayload = {
        ...report,
        type: 'Z',
        closedAt,
        closingFloatActual: actualCashCounted,
        countedCash: actualCashCounted,
        discrepancy
      };

      // Impression automatique du ticket Z
      await printReportTicket(finalZPayload);

      toast.success("Caisse clôturée avec succès !");
      onSessionClosed();
      onClose(true);
    } catch (e) {
      console.error("Erreur clôture caisse :", e);
      toast.error("Erreur lors de la clôture");
    } finally {
      setIsProcessing(false);
    }
  };

  const expectedCashTotal = sessionReport?.expectedCash || 0;
  const countedCashNum = round2(parseFloat(countedCashStr) || 0);
  const discrepancy = round2(countedCashNum - expectedCashTotal);

  // Affichage seulement : montants à la française (« 12,50 € »)
  const eur = (n: number) => `${(Number(n) || 0).toFixed(2).replace('.', ',')} €`;
  const hhmm = (d: string) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const iconProps = { size: 20, strokeWidth: 1.75, style: { color: 'var(--st-text-2)' } };
  const unpaid = sessionReport?.unpaidDeliveries || [];
  const unpaidTotal = unpaid.reduce((t: number, o: any) => t + (Number(o.total_price) || 0), 0);
  const staffRest = sessionReport?.staffBreakdown?.length
    ? Math.round((sessionReport.totalSales - sessionReport.staffBreakdown.reduce((t: number, st: any) => t + st.total, 0)) * 100) / 100
    : 0;

  const IconLabel = ({ icon: Icon, children }: any) => (
    <span className="flex items-center gap-3 min-w-0">
      <Icon {...iconProps} className="flex-shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );

  return createPortal(
    <div
      className="studio fixed inset-0 z-[999999] flex items-center justify-center p-6 select-none"
      style={{ background: 'rgba(0,0,0,0.72)' }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.98 }}
        transition={{ duration: 0.15, ease: 'easeOut' }}
        className={`w-full ${currentSessionId ? 'max-w-[980px]' : 'max-w-[480px]'} max-h-[90vh] rounded-[28px] flex flex-col overflow-hidden`}
        // Dans la fenêtre, cartes et champs prennent un cran plus clair que le fond
        style={{ background: '#161619', ['--st-card' as any]: '#202024', ['--st-raised' as any]: '#2A2A2F' }}
      >
        {/* En-tête */}
        <div className="flex items-center justify-between gap-4 px-7 pt-6 pb-4 flex-shrink-0">
          <div className="min-w-0">
            <h2 className="text-[26px] font-bold tracking-[-0.02em] leading-tight">
              {currentSessionId ? 'Journée de caisse' : 'Ouverture'}
            </h2>
            {currentSessionId && sessionReport && (
              <p className="mt-1 text-[16px] truncate" style={{ color: 'var(--st-text-2)' }}>
                Depuis {hhmm(sessionReport.openedAt)}{sessionReport.openedByName ? ` · ${sessionReport.openedByName}` : ''}
              </p>
            )}
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            <StudioStatus tone={currentSessionId ? 'ok' : 'idle'}>{currentSessionId ? 'En service' : 'Fermée'}</StudioStatus>
            <HelpButton
              section="journee"
              className="w-11 h-11 rounded-full flex items-center justify-center text-[18px] font-semibold active:scale-95 transition-transform duration-150 cursor-pointer"
              style={{ background: 'var(--st-raised)', color: 'var(--st-text-2)' }}
            />
            <button
              type="button"
              onClick={() => onClose(false)}
              aria-label="Fermer"
              className="w-11 h-11 rounded-full flex items-center justify-center active:scale-95 transition-transform duration-150 cursor-pointer"
              style={{ background: 'var(--st-raised)' }}
            >
              <X size={18} strokeWidth={2} style={{ color: 'var(--st-text-2)' }} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-7 pb-6">

          {/* CAS 1 : OUVERTURE DE CAISSE */}
          {!currentSessionId ? (
            <div className="flex flex-col gap-5">
              <div className="rounded-[22px] px-5 py-6 flex flex-col items-center gap-5" style={{ background: 'var(--st-card)' }}>
                <span className="text-[13px] font-medium" style={{ color: 'var(--st-text-3)' }}>Fond de caisse</span>
                <div className="flex items-baseline justify-center gap-2">
                  <input
                    type="number"
                    min="0"
                    step="5"
                    value={openingFloatStr}
                    onChange={(e) => setOpeningFloatStr(e.target.value)}
                    className="text-right text-[48px] font-bold tracking-[-0.025em] bg-transparent outline-none tabular-nums"
                    // Champ à la largeur du montant : le « € » reste collé au chiffre
                    style={{ color: 'var(--st-text)', width: `${Math.max(openingFloatStr.length, 1) + 0.4}ch` }}
                  />
                  <span className="text-[28px] font-bold" style={{ color: 'var(--st-text-3)' }}>€</span>
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  {[50, 80, 100, 150].map(val => (
                    <StudioChip key={val} label={`${val} €`} selected={openingFloatStr === String(val)} onClick={() => setOpeningFloatStr(String(val))} />
                  ))}
                </div>
              </div>

              <StudioButton variant="primary" onClick={handleOpenSession} disabled={isProcessing} className="w-full">
                {isProcessing ? 'Ouverture…' : 'Ouvrir la caisse'}
              </StudioButton>
            </div>
          ) : isLoading ? (
            <div className="h-64 flex flex-col items-center justify-center gap-4">
              <div className="w-7 h-7 rounded-full animate-spin" style={{ border: '2px solid var(--st-raised)', borderTopColor: 'var(--st-accent)' }} />
              <span className="text-[13px] font-medium" style={{ color: 'var(--st-text-3)' }}>Chargement</span>
            </div>
          ) : sessionReport ? (

            /* CAS 2 : CONSULTATION & CLÔTURE */
            <div className="flex flex-col gap-5">

              {/* Chiffre du jour + ticket X */}
              <div className="rounded-[22px] px-6 py-4 flex items-center justify-between gap-6" style={{ background: 'var(--st-card)' }}>
                <div className="min-w-0">
                  <span className="text-[13px] font-medium" style={{ color: 'var(--st-text-3)' }}>Chiffre d'affaires</span>
                  <div className="text-[44px] font-extrabold tracking-[-0.025em] leading-none mt-1.5 tabular-nums">{eur(sessionReport.totalSales)}</div>
                  <div className="text-[16px] mt-2" style={{ color: 'var(--st-text-2)' }}>
                    {sessionReport.totalOrders} commande{sessionReport.totalOrders > 1 ? 's' : ''}
                  </div>
                </div>
                <StudioButton
                  onClick={async () => { if (await requirePermission('caisse')) printReportTicket({ ...sessionReport, type: 'X' }); }}
                  className="flex items-center gap-2.5 flex-shrink-0"
                >
                  <Printer size={20} strokeWidth={1.75} />
                  Ticket X
                </StudioButton>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">

                {/* Colonne gauche : encaissements, vendeurs, corrections */}
                <div className="flex flex-col gap-6">
                  <div>
                    <StudioSectionTitle>Encaissements</StudioSectionTitle>
                    <StudioCard>
                      <StudioRow label={<IconLabel icon={Banknote}>Espèces</IconLabel>} value={eur(sessionReport.totalCash)} />
                      <StudioRow label={<IconLabel icon={CreditCard}>Carte</IconLabel>} value={eur(sessionReport.totalCard)} />
                      {sessionReport.totalTicketResto > 0 && (
                        <StudioRow label={<IconLabel icon={Ticket}>Titres resto</IconLabel>} value={eur(sessionReport.totalTicketResto)} />
                      )}
                      <StudioRow label={<IconLabel icon={Wallet}>Fond de caisse</IconLabel>} value={eur(sessionReport.openingFloat)} />
                    </StudioCard>
                  </div>

                  {/* Ventes par profil utilisateur (seulement si des profils ont encaissé) */}
                  {sessionReport.staffBreakdown?.length > 0 && (
                    <div>
                      <StudioSectionTitle>Vendeurs</StudioSectionTitle>
                      <StudioCard>
                        {sessionReport.staffBreakdown.map((st: any) => (
                          <StudioRow
                            key={st.name}
                            label={<IconLabel icon={User}>{st.name}</IconLabel>}
                            trailing={<span className="text-[13px] font-medium tabular-nums" style={{ color: 'var(--st-text-3)' }}>{st.count}</span>}
                            value={eur(st.total)}
                          />
                        ))}
                        {staffRest > 0.004 && (
                          <StudioRow label={<IconLabel icon={Monitor}>Sans profil</IconLabel>} value={eur(staffRest)} />
                        )}
                      </StudioCard>
                    </div>
                  )}

                  {(sessionReport.refundCount > 0 || sessionReport.correctionCount > 0) && (
                    <div>
                      <StudioSectionTitle>Corrections</StudioSectionTitle>
                      <StudioCard>
                        {sessionReport.refundCount > 0 && (
                          <StudioRow
                            label={<IconLabel icon={RotateCcw}>Annulations</IconLabel>}
                            trailing={<span className="text-[13px] font-medium tabular-nums" style={{ color: 'var(--st-text-3)' }}>{sessionReport.refundCount}</span>}
                            value={eur(sessionReport.refundTotal)}
                          />
                        )}
                        {sessionReport.correctionCount > 0 && (
                          <StudioRow label={<IconLabel icon={PenLine}>Tickets corrigés</IconLabel>} value={String(sessionReport.correctionCount)} />
                        )}
                      </StudioCard>
                    </div>
                  )}
                </div>

                {/* Colonne droite : clôture */}
                <div className="flex flex-col gap-4">
                  <div>
                    <div className="w-full flex items-end justify-between px-1 mb-3">
                      <h2 className="text-[22px] font-bold tracking-[-0.015em]">Clôture</h2>
                      <button
                        type="button"
                        onClick={() => setCountedCashStr(expectedCashTotal.toFixed(2))}
                        className="flex items-center gap-1.5 text-[13px] font-medium cursor-pointer active:scale-95 transition-transform duration-150"
                        style={{ color: 'var(--st-text-2)' }}
                      >
                        <RotateCcw size={14} strokeWidth={1.75} />
                        Compte exact
                      </button>
                    </div>
                    <StudioCard>
                      <StudioRow
                        label="Espèces attendues"
                        value={eur(expectedCashTotal)}
                      />
                      <StudioRow
                        label="Espèces comptées"
                        trailing={
                          <span className="flex items-center gap-2 flex-shrink-0">
                            <input
                              type="number"
                              step="0.5"
                              inputMode="decimal"
                              value={countedCashStr}
                              onChange={(e) => setCountedCashStr(e.target.value)}
                              onFocus={(e) => e.target.select()}
                              className="w-32 h-12 px-4 rounded-[14px] text-right text-[18px] font-semibold outline-none tabular-nums"
                              style={{ background: 'var(--st-raised)', color: 'var(--st-text)', boxShadow: 'inset 0 0 0 1px var(--st-line)' }}
                            />
                            <span className="text-[16px]" style={{ color: 'var(--st-text-2)' }}>€</span>
                          </span>
                        }
                      />
                      <StudioRow
                        label="Écart"
                        trailing={
                          <span className="text-[18px] font-semibold tabular-nums" style={{ color: discrepancy === 0 ? 'var(--st-text)' : discrepancy > 0 ? 'var(--st-warn)' : 'var(--st-danger)' }}>
                            {discrepancy > 0 ? '+' : ''}{eur(discrepancy)}
                          </span>
                        }
                        value={discrepancy === 0 ? 'Juste' : discrepancy > 0 ? 'Excédent' : 'Manquant'}
                        tone={discrepancy === 0 ? 'ok' : discrepancy > 0 ? 'warn' : 'danger'}
                      />
                    </StudioCard>
                  </div>

                  {unpaid.length > 0 && (
                    <div className="rounded-[22px] px-5 py-4 flex items-start gap-3" style={{ background: 'var(--st-card)' }}>
                      <Truck size={20} strokeWidth={1.75} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--st-warn)' }} />
                      <div className="min-w-0">
                        <div className="text-[16px] font-medium">
                          {unpaid.length} livraison{unpaid.length > 1 ? 's' : ''} à régler · {eur(unpaidTotal)}
                        </div>
                        <div className="text-[13px] font-medium mt-1" style={{ color: 'var(--st-text-3)' }}>
                          Hors Z · {unpaid.map((o: any) => `#${o.order_number}`).join(', ')}
                        </div>
                      </div>
                    </div>
                  )}

                  {!isClosingConfirm ? (
                    <StudioButton
                      variant="primary"
                      onClick={async () => { if (await requirePermission('z')) setIsClosingConfirm(true); }}
                      className="w-full flex items-center justify-center gap-2.5"
                    >
                      <Lock size={18} strokeWidth={2} />
                      Clôturer · Ticket Z
                    </StudioButton>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <StudioNote>Ferme la caisse et imprime le Z</StudioNote>
                      <div className="grid grid-cols-2 gap-3">
                        <StudioButton onClick={() => setIsClosingConfirm(false)}>Annuler</StudioButton>
                        <StudioButton variant="danger" onClick={handleCloseSession} disabled={isProcessing}>
                          {isProcessing ? 'Clôture…' : 'Confirmer'}
                        </StudioButton>
                      </div>
                    </div>
                  )}
                </div>
              </div>

            </div>
          ) : currentSessionId ? (
            /* La journée n'a pas pu être lue (coupure) : on le dit, la fenêtre ne reste pas vide */
            <div className="h-64">
              <LectureRatee sombre onRetry={() => fetchSessionReportData(currentSessionId)} />
            </div>
          ) : null}

        </div>
      </motion.div>
    </div>,
    document.body
  );
};

export default CashSessionModal;
