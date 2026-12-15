// Ligne « Mise à jour » des réglages (APK Android seulement) et sa fenêtre. Style Studio.
import React, { useState } from 'react';
import { StudioButton, StudioCard, StudioNote, StudioRow, StudioSheet } from '@/components/ui/studio';
import { useApkUpdate } from '@/lib/apkUpdater';

export const ApkUpdateRow: React.FC<{ appName: string; blocker?: () => string | null; zIndex?: number }> = ({ appName, blocker, zIndex }) => {
  const u = useApkUpdate(blocker);
  const [open, setOpen] = useState(false);
  if (!u.supported) return null;
  return (
    <>
      <StudioCard>
        <StudioRow label="Mise à jour" value={u.label} tone={u.next ? 'warn' : u.step === 'error' ? 'danger' : u.step === 'latest' ? 'ok' : 'idle'} onClick={() => setOpen(true)} />
      </StudioCard>
      <StudioSheet open={open} zIndex={zIndex} title="Mise à jour" subtitle={u.next ? `${appName} se ferme quelques secondes` : undefined} onClose={u.busy && u.step !== 'checking' ? undefined : () => setOpen(false)}>
        <StudioCard>
          <StudioRow label="Installée" value={u.current || '–'} />
          <StudioRow label="Disponible" value={u.next ? u.next.versionName : 'Aucune'} tone={u.next ? 'warn' : undefined} />
        </StudioCard>
        {u.next?.notes && <p className="text-[16px] leading-snug" style={{ color: 'var(--st-text-2)' }}>{u.next.notes}</p>}
        {u.step === 'permission' && <StudioNote tone="warn">Autorisez {appName} à installer des applis, puis revenez</StudioNote>}
        {u.error && <StudioNote tone="danger">{u.error}</StudioNote>}
        {u.step === 'downloading' && (
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--st-raised)' }}>
            <div className="h-full origin-left transition-transform duration-150" style={{ background: 'var(--st-accent)', transform: `scaleX(${u.percent / 100})` }} />
          </div>
        )}
        <StudioButton variant="primary" className="w-full" onClick={() => { if (!u.busy) void u.install(); }}>{u.action}</StudioButton>
      </StudioSheet>
    </>
  );
};

export default ApkUpdateRow;
