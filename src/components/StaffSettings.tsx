// Réglages > Utilisateurs : profils (prénom + code + rôle + droits cochés) et profil Standard.
// Style Studio (écran de gestion) : composants de src/components/ui/studio.tsx.
import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { getActiveRestaurantId } from '@/lib/supabaseClient';
import {
  PERMISSIONS, ROLE_PRESETS, type Permissions, type StaffProfile, type StaffState,
  readStaffCache, refreshStaff, saveStaff, setMasterCodeDisabled, getCurrentManagerPin,
  fetchAuditLog, AUDIT_LABELS, type AuditEntry,
} from '@/lib/staff';
import {
  StudioCard, StudioRow, StudioButton, StudioSheet, StudioInput, StudioChip, StudioNote, StudioSectionTitle,
} from '@/components/ui/studio';

interface Props {
  /** Code d'accès de CETTE caisse (profil Standard) */
  masterPin: string;
  /** Appelé après chaque changement (la fenêtre Réglages met à jour ses onglets) */
  onChange?: () => void;
}

const SHEET_Z = 100050; // au-dessus de la page Réglages (z 99999)
const digits4 = (v: string) => v.replace(/\D/g, '').slice(0, 4);

/** Champ code à 4 chiffres (masqué) */
const PinInput: React.FC<{ value: string; onChange: (v: string) => void; label: string }> = ({ value, onChange, label }) => (
  <StudioInput
    type="password" inputMode="numeric" maxLength={4} aria-label={label} placeholder="••••"
    value={value} onChange={e => onChange(digits4(e.target.value))}
    className="tracking-[0.6em]"
  />
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex flex-col gap-2">
    <span className="text-[13px] font-medium px-1" style={{ color: 'var(--st-text-3)' }}>{label}</span>
    {children}
  </div>
);

const OTHER_ROLE = '__autre__';
const presetFor = (role: string) => ROLE_PRESETS.find(r => r.role === role);
const countRights = (p: Permissions) => PERMISSIONS.filter(x => p?.[x.key]).length;


interface Draft {
  id: string | null;
  first_name: string;
  roleChoice: string;      // un rôle proposé ou OTHER_ROLE
  customRole: string;
  permissions: Permissions;
  active: boolean;
  pin: string;
  pin2: string;
}

const emptyDraft = (): Draft => ({
  id: null, first_name: '', roleChoice: 'Caissier', customRole: '',
  permissions: { ...presetFor('Caissier')!.permissions }, active: true, pin: '', pin2: '',
});

const draftFrom = (p: StaffProfile): Draft => ({
  id: p.id, first_name: p.first_name,
  roleChoice: presetFor(p.role) ? p.role : OTHER_ROLE,
  customRole: presetFor(p.role) ? '' : p.role,
  permissions: { ...(p.permissions || {}) }, active: p.active, pin: '', pin2: '',
});

const fmtDetails = (e: AuditEntry): string => {
  const d = e.details || {};
  const parts: string[] = [];
  if (d.droit) parts.push(`droit « ${d.droit} »`);
  if (d.numero) parts.push(`commande ${d.numero}`);
  if (d.libelle) parts.push(String(d.libelle));
  if (d.motif) parts.push(`motif : ${d.motif}`);
  if (d.montant != null) parts.push(`-${Number(d.montant).toFixed(2)} €`);
  if (d.fond != null) parts.push(`fond ${Number(d.fond).toFixed(2)} €`);
  if (d.total != null && e.action !== 'remise' && e.action !== 'offert') parts.push(`total ${Number(d.total).toFixed(2)} €`);
  if (d.ecart != null) parts.push(`écart ${Number(d.ecart).toFixed(2)} €`);
  return parts.join(' · ');
};

/** Journal « qui a fait quoi » (7 derniers jours) */
const AuditLogPanel: React.FC<{ restaurantId: string }> = ({ restaurantId }) => {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    setError(null);
    try { setEntries(await fetchAuditLog(restaurantId, 7)); }
    catch (e: any) { setError(e?.message || 'Journal indisponible'); }
    finally { setLoading(false); }
  };
  return (
    <div className="flex flex-col">
      <StudioSectionTitle aside="7 jours">Journal</StudioSectionTitle>
      <StudioCard>
        <StudioRow label={entries ? 'Actualiser' : 'Afficher'} value={loading ? '…' : undefined} onClick={loading ? undefined : load} />
        {error && <div className="px-5 py-4"><StudioNote tone="danger">{error}</StudioNote></div>}
        {entries && entries.length === 0 && <StudioRow label="Rien cette semaine" />}
        {entries && entries.length > 0 && (
          <div className="max-h-[420px] overflow-y-auto">
            {entries.map(e => (
              <div key={e.id} className="group relative flex items-start gap-4 px-5 py-3.5">
                <span className="w-28 shrink-0 text-[14px] tabular-nums pt-0.5" style={{ color: 'var(--st-text-3)' }}>
                  {new Date(e.created_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[16px] font-medium truncate">
                    {AUDIT_LABELS[e.action] || e.action}
                    <span style={{ color: 'var(--st-text-2)' }}> · {e.staff_name || 'Standard'}</span>
                    {e.approved_by_name && <span style={{ color: 'var(--st-warn)' }}> · validé par {e.approved_by_name}</span>}
                  </span>
                  {fmtDetails(e) && <span className="block text-[14px] truncate" style={{ color: 'var(--st-text-2)' }}>{fmtDetails(e)}</span>}
                </span>
                <span className="pointer-events-none absolute left-5 right-0 bottom-0 h-px group-last:hidden" style={{ background: 'var(--st-line)' }} />
              </div>
            ))}
          </div>
        )}
      </StudioCard>
    </div>
  );
};

const StaffSettings: React.FC<Props> = ({ masterPin, onChange }) => {
  const restaurantId = getActiveRestaurantId();
  const [state, setState] = useState<StaffState | null>(() => readStaffCache(restaurantId));
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  // Code d'un profil « Gérer les profils » : exigé par le serveur dès qu'il en existe un
  // (pré-rempli si la personne connectée est elle-même gérante)
  const [managerPin, setManagerPin] = useState(() => getCurrentManagerPin() || '');

  useEffect(() => {
    let alive = true;
    refreshStaff(restaurantId).then(s => { if (alive) { setState(s); setLoading(false); onChange?.(); } });
    return () => { alive = false; };
  }, [restaurantId]);

  const staff = state?.staff || [];
  const masterDisabled = state?.masterCodeDisabled === true;
  const managers = useMemo(() => staff.filter(p => p.active && p.permissions?.profils), [staff]);

  // ── Formulaire ──
  const setRole = (choice: string) => {
    if (!draft) return;
    const preset = presetFor(choice);
    setDraft({ ...draft, roleChoice: choice, permissions: preset ? { ...preset.permissions } : draft.permissions });
  };
  const toggle = (key: string) => draft && setDraft({ ...draft, permissions: { ...draft.permissions, [key]: !draft.permissions[key as keyof Permissions] } });

  const handleSave = async () => {
    if (!draft || !restaurantId) return;
    const role = draft.roleChoice === OTHER_ROLE ? draft.customRole.trim() : draft.roleChoice;
    const isNew = !draft.id;
    if (!draft.first_name.trim()) return toast.error("Indiquez le prénom");
    if (!role) return toast.error("Indiquez le rôle");
    if (isNew || draft.pin) {
      if (!/^\d{4}$/.test(draft.pin)) return toast.error("Le code doit faire 4 chiffres");
      if (draft.pin !== draft.pin2) return toast.error("Les deux codes ne correspondent pas");
      if (draft.pin === String(masterPin)) return toast.error("Ce code est celui du profil Standard : choisissez-en un autre");
    }
    if (managers.length > 0 && !/^\d{4}$/.test(managerPin)) return toast.error("Tapez le code d'un profil qui peut « Gérer les profils » pour valider");
    setSaving(true);
    try {
      const s = await saveStaff(restaurantId, {
        id: draft.id, first_name: draft.first_name, role, permissions: draft.permissions,
        active: draft.active, pin: draft.pin || null, managerPin: managerPin || null,
      });
      setState(s);
      onChange?.();
      setDraft(null);
      toast.success(isNew ? `Profil ${draft.first_name.trim()} créé` : "Profil enregistré");
    } catch (e: any) {
      toast.error(e?.message || "Enregistrement impossible");
    } finally {
      setSaving(false);
    }
  };

  // ── Profil Standard ──
  const handleDeleteStandard = async () => {
    if (!restaurantId) return;
    setSaving(true);
    try {
      // Code du gérant vérifié par le serveur
      setState(await setMasterCodeDisabled(restaurantId, true, managerPin));
      onChange?.();
      setConfirmDelete(false);
      toast.success("Profil Standard supprimé : le code d'accès des caisses ne fonctionne plus");
    } catch (e: any) {
      toast.error(e?.message || "Suppression impossible");
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreStandard = async () => {
    if (!restaurantId) return;
    setSaving(true);
    try {
      if (!/^\d{4}$/.test(managerPin)) {
        toast.error("Tapez le code d'un profil qui peut « Gérer les profils » pour valider");
        return;
      }
      setState(await setMasterCodeDisabled(restaurantId, false, managerPin));
      onChange?.();
      setRestoreOpen(false);
      toast.success("Profil Standard réactivé");
    } catch (e: any) {
      toast.error(e?.message || "Réactivation impossible");
    } finally {
      setSaving(false);
    }
  };

  // ── Rendu : formulaire (fenêtre) ──
  const isNew = !draft?.id;
  const draftSheet = draft && (
    <StudioSheet
      open
      wide
      zIndex={SHEET_Z}
      title={isNew ? 'Nouveau profil' : draft.first_name || 'Profil'}
      onClose={saving ? undefined : () => setDraft(null)}
      footer={
        <>
          <StudioButton onClick={() => setDraft(null)} disabled={saving}>Annuler</StudioButton>
          <StudioButton variant="primary" onClick={handleSave} disabled={saving}>{saving ? 'Enregistrement…' : 'Enregistrer'}</StudioButton>
        </>
      }
    >
      <Field label="Prénom">
        <StudioInput maxLength={40} value={draft.first_name} onChange={e => setDraft({ ...draft, first_name: e.target.value })} placeholder="Karim" />
      </Field>

      <Field label="Rôle">
        <div className="flex flex-wrap gap-2">
          {ROLE_PRESETS.map(r => <StudioChip key={r.role} label={r.role} selected={draft.roleChoice === r.role} onClick={() => setRole(r.role)} />)}
          <StudioChip label="Autre" selected={draft.roleChoice === OTHER_ROLE} onClick={() => setRole(OTHER_ROLE)} />
        </div>
        {draft.roleChoice === OTHER_ROLE && (
          <StudioInput maxLength={40} value={draft.customRole} onChange={e => setDraft({ ...draft, customRole: e.target.value })} placeholder="Nom du rôle" />
        )}
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label={isNew ? 'Code' : 'Nouveau code'}>
          <PinInput label="Code" value={draft.pin} onChange={v => setDraft({ ...draft, pin: v })} />
        </Field>
        <Field label="Confirmer">
          <PinInput label="Confirmer le code" value={draft.pin2} onChange={v => setDraft({ ...draft, pin2: v })} />
        </Field>
      </div>
      {!isNew && <StudioNote>Vide : code inchangé</StudioNote>}

      <Field label="Droits">
        <StudioCard>
          {PERMISSIONS.map(p => (
            <StudioRow key={p.key} label={p.label} toggle={{ checked: !!draft.permissions[p.key], onChange: () => toggle(p.key) }} />
          ))}
        </StudioCard>
      </Field>

      {!isNew && (
        <StudioCard>
          <StudioRow label="Profil actif" toggle={{ checked: draft.active, onChange: () => setDraft({ ...draft, active: !draft.active }) }} />
        </StudioCard>
      )}

      {managers.length > 0 && (
        <Field label="Code d'un gérant">
          <PinInput label="Code d'un gérant" value={managerPin} onChange={setManagerPin} />
        </Field>
      )}
    </StudioSheet>
  );

  // ── Rendu : liste ──
  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col">
        <StudioSectionTitle aside={loading ? '…' : `${staff.length}`}>Profils</StudioSectionTitle>
        <StudioCard>
          {staff.length === 0 ? (
            <StudioRow label="Aucun profil" value="Code d'accès seul" />
          ) : staff.map(p => (
            <StudioRow
              key={p.id}
              label={p.first_name}
              value={p.active ? `${p.role} · ${countRights(p.permissions)}/${PERMISSIONS.length}` : 'Désactivé'}
              tone={p.active ? undefined : 'idle'}
              onClick={() => setDraft(draftFrom(p))}
            />
          ))}
        </StudioCard>
        <div className="mt-3">
          <StudioButton variant="primary" onClick={() => setDraft(emptyDraft())} disabled={!restaurantId}>Ajouter un profil</StudioButton>
        </div>
      </div>

      <div className="flex flex-col">
        <StudioSectionTitle>Profil Standard</StudioSectionTitle>
        <StudioCard>
          <StudioRow label="Standard" value={masterDisabled ? 'Supprimé' : 'Tous les droits'} tone={masterDisabled ? 'idle' : 'ok'} />
          {masterDisabled ? (
            <StudioRow label="Réactiver" onClick={() => setRestoreOpen(true)} />
          ) : managers.length > 0 ? (
            <StudioRow label="Supprimer" danger onClick={() => setConfirmDelete(true)} />
          ) : (
            <StudioRow label="Supprimer" value="Créez d'abord un gérant" />
          )}
        </StudioCard>
      </div>

      {restaurantId && <AuditLogPanel restaurantId={restaurantId} />}

      {draftSheet}

      <StudioSheet
        open={confirmDelete && !masterDisabled}
        zIndex={SHEET_Z}
        title="Supprimer Standard"
        subtitle="Le code d'accès ne marchera plus sur aucune caisse"
        onClose={saving ? undefined : () => setConfirmDelete(false)}
        footer={
          <>
            <StudioButton onClick={() => setConfirmDelete(false)} disabled={saving}>Annuler</StudioButton>
            <StudioButton variant="danger" onClick={handleDeleteStandard} disabled={saving || managerPin.length !== 4}>Supprimer</StudioButton>
          </>
        }
      >
        <Field label="Code d'un gérant">
          <PinInput label="Code d'un gérant" value={managerPin} onChange={setManagerPin} />
        </Field>
      </StudioSheet>

      <StudioSheet
        open={restoreOpen && masterDisabled}
        zIndex={SHEET_Z}
        title="Réactiver Standard"
        onClose={saving ? undefined : () => setRestoreOpen(false)}
        footer={
          <>
            <StudioButton onClick={() => setRestoreOpen(false)} disabled={saving}>Annuler</StudioButton>
            <StudioButton variant="primary" onClick={handleRestoreStandard} disabled={saving || managerPin.length !== 4}>Réactiver</StudioButton>
          </>
        }
      >
        <Field label="Code d'un gérant">
          <PinInput label="Code d'un gérant" value={managerPin} onChange={setManagerPin} />
        </Field>
      </StudioSheet>
    </div>
  );
};

export default StaffSettings;
