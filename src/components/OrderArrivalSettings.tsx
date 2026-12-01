// Statut à l'arrivée des commandes, par canal (caisse, borne, appli).
// Le choix est enregistré dans Supabase (pos_order_arrival) et appliqué par
// une règle côté base au moment où la commande arrive : il vaut donc pour
// toutes les caisses, bornes et l'appli du restaurant.
import { useCallback, useEffect, useState } from 'react';
import { StudioCard, StudioRow, StudioButton, StudioNote, StudioSegmented } from '@/components/ui/studio';
import { toast } from 'sonner';
import { supabase, getActiveRestaurantId } from '@/lib/supabaseClient';

type Arrival = 'Nouvelle' | 'En cours';
type Channel = 'caisse' | 'borne' | 'app';

const CHANNELS: { key: Channel; label: string }[] = [
  { key: 'caisse', label: 'Caisse' },
  { key: 'borne', label: 'Borne' },
  { key: 'app', label: 'Appli / site' },
];

const CHOICES: { value: Arrival; label: string; hint: string }[] = [
  { value: 'Nouvelle', label: 'Nouvelle', hint: 'à accepter en cuisine' },
  { value: 'En cours', label: 'En cours', hint: 'directement en préparation' },
];

const missingSetup = (error: any) => {
  const msg = String(error?.message || '') + ' ' + String(error?.code || '');
  return /pos_order_arrival|PGRST202|42883|does not exist|Could not find the function/i.test(msg);
};

const OrderArrivalSettings = () => {
  const restaurantId = getActiveRestaurantId();
  const [settings, setSettings] = useState<Partial<Record<Channel, Arrival>>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<Channel | null>(null);
  const [notInstalled, setNotInstalled] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data, error: rpcError } = await supabase.rpc('pos_order_arrival_get', { p_restaurant_id: restaurantId });
      if (rpcError) {
        if (missingSetup(rpcError)) setNotInstalled(true);
        else setError('Réglage illisible : vérifiez la connexion');
        return;
      }
      setNotInstalled(false);
      setSettings((data && typeof data === 'object') ? data : {});
    } catch {
      setError('Réglage illisible : vérifiez la connexion');
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => { load(); }, [load]);

  const choose = async (channel: Channel, value: Arrival) => {
    if ((settings[channel] || 'Nouvelle') === value || saving) return;
    const next = { ...settings, [channel]: value };
    setSaving(channel);
    try {
      const { data, error: rpcError } = await supabase.rpc('pos_order_arrival_set', { p_restaurant_id: restaurantId, p_settings: next });
      if (rpcError) throw rpcError;
      setSettings((data && typeof data === 'object') ? data : next);
      const label = CHANNELS.find(c => c.key === channel)?.label;
      toast.success(`${label} : les commandes arriveront en « ${value} »`);
    } catch (e: any) {
      if (missingSetup(e)) setNotInstalled(true);
      else toast.error("Enregistrement impossible. Vérifiez la connexion.");
    } finally {
      setSaving(null);
    }
  };

  if (loading) {
    return <StudioNote>Chargement…</StudioNote>;
  }

  if (notInstalled) {
    return (
      <div className="flex flex-col gap-4">
        <StudioCard>
          <StudioRow label="Réglage" value="Pas encore activé" tone="warn" />
        </StudioCard>
        <StudioNote>Lancer une fois docs/statut-arrivee-commandes.sql dans Supabase. En attendant, tout arrive en « Nouvelle ».</StudioNote>
        <div><StudioButton onClick={load}>Vérifier</StudioButton></div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="flex items-center justify-between gap-3">
          <StudioNote tone="danger">{error}</StudioNote>
          <StudioButton onClick={load}>Réessayer</StudioButton>
        </div>
      )}

      <StudioCard>
        {CHANNELS.map(({ key, label }) => {
          const current = settings[key] || 'Nouvelle';
          return (
            <div key={key} className="group relative flex items-center gap-4 pl-5 pr-4 min-h-[72px]">
              <span className="flex-1 min-w-0 text-[18px] font-medium truncate">{label}</span>
              <div className={`w-[260px] flex-shrink-0 ${saving ? 'pointer-events-none opacity-60' : ''}`}>
                <StudioSegmented<Arrival>
                  options={CHOICES.map(c => ({ value: c.value, label: c.label }))}
                  value={current}
                  onChange={(v) => choose(key, v)}
                />
              </div>
              <span className="pointer-events-none absolute left-5 right-0 bottom-0 h-px group-last:hidden" style={{ background: 'var(--st-line)' }} />
            </div>
          );
        })}
      </StudioCard>

      <StudioNote>Vaut pour tout le restaurant. « En cours » ne sonne pas sur le KDS.</StudioNote>
    </div>
  );
};

export default OrderArrivalSettings;
