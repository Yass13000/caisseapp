// Centre d'aide de la caisse : tutos en images, au style Studio.
// openHelp() l'ouvre de n'importe où (bouton « ? » de chaque fenêtre), sur la bonne rubrique.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { publicAsset } from '@/components/MaskIcon';
import { StudioButton, StudioCard, StudioRow, StudioSectionTitle } from '@/components/ui/studio';
import { HELP_FAQ, HELP_IMAGE_SIZE, HELP_SECTIONS, findGuide, type HelpSectionId, type HelpStep, type HelpZone } from './helpContent';

type View =
  | { kind: 'home' }
  | { kind: 'section'; id: HelpSectionId }
  | { kind: 'guide'; id: string; step: number; from: 'home' | 'section' };

export interface HelpTarget { section?: HelpSectionId; guide?: string; step?: number }

const listeners = new Set<(t: HelpTarget) => void>();

/** Ouvre l'aide : accueil, une rubrique, ou directement un tuto */
export const openHelp = (target: HelpTarget = {}): void => { listeners.forEach(l => l(target)); };

const Z = 2147483000;
const { w: W, h: H } = HELP_IMAGE_SIZE;
const img = (name: string) => publicAsset(`aide/${name}.webp`);

const CloseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
    <path d="M1.5 1.5l11 11M12.5 1.5l-11 11" stroke="var(--st-text-2)" strokeWidth="2" strokeLinecap="round" />
  </svg>
);
const BackIcon = () => (
  <svg width="10" height="17" viewBox="0 0 10 17" fill="none" aria-hidden="true">
    <path d="M8.5 1.5 1.5 8.5l7 7" stroke="var(--st-text)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const RoundButton: React.FC<{ onClick: () => void; label: string; children: React.ReactNode }> = ({ onClick, label, children }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    className="w-12 h-12 rounded-full flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform duration-150"
    style={{ background: 'var(--st-raised)' }}
  >
    {children}
  </button>
);

/** Flèche qui part vers le centre de l'image et pointe sur la zone */
const arrowFor = (zone: HelpZone) => {
  const [x, y, w, h] = zone;
  if (w * h > W * H * 0.3) return null;
  const pad = 10;
  const hw = w / 2 + pad, hh = h / 2 + pad;
  const cx = x + w / 2, cy = y + h / 2;
  let dx = W / 2 - cx, dy = H / 2 - cy;
  if (Math.hypot(dx, dy) < 80) { dx = 0; dy = 1; }
  const n = Math.hypot(dx, dy); dx /= n; dy /= n;
  const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  const tipX = cx + dx * (t + 8), tipY = cy + dy * (t + 8);
  let len = 120;
  const fits = (l: number) => {
    const sx = tipX + dx * l, sy = tipY + dy * l;
    return sx > 16 && sx < W - 16 && sy > 16 && sy < H - 16;
  };
  while (len > 50 && !fits(len)) len -= 10;
  if (!fits(len)) return null;
  return { x1: tipX + dx * len, y1: tipY + dy * len, x2: tipX, y2: tipY, dx, dy };
};

const Shot: React.FC<{ step: HelpStep }> = ({ step }) => {
  const zone = step.zone;
  const arrow = zone ? arrowFor(zone) : null;
  const pad = 8;
  const z = zone ? { x: zone[0] - pad, y: zone[1] - pad, w: zone[2] + pad * 2, h: zone[3] + pad * 2 } : null;
  const head = arrow ? (() => {
    const { x2, y2, dx, dy } = arrow;
    const bx = x2 + dx * 30, by = y2 + dy * 30; // base de la pointe
    const px = -dy * 17, py = dx * 17;
    return `${x2},${y2} ${bx + px},${by + py} ${bx - px},${by - py}`;
  })() : '';
  return (
    <div
      className="relative mx-auto rounded-[22px] overflow-hidden"
      style={{ aspectRatio: `${W} / ${H}`, height: `min(calc(100vh - 340px), calc((min(100vw, 1180px) - 112px) * ${H / W}))`, background: 'var(--st-card)' }}
    >
      <img src={img(step.img)} alt="" draggable={false} className="absolute inset-0 w-full h-full object-cover" />
      {z && (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none" aria-hidden="true">
          <defs>
            <mask id="aide-trou">
              <rect width={W} height={H} fill="white" />
              <rect x={z.x} y={z.y} width={z.w} height={z.h} rx="14" fill="black" />
            </mask>
          </defs>
          <rect width={W} height={H} fill="rgba(0,0,0,0.55)" mask="url(#aide-trou)" />
          <rect x={z.x} y={z.y} width={z.w} height={z.h} rx="14" fill="none" stroke="#0B0B0D" strokeWidth="10" />
          <rect x={z.x} y={z.y} width={z.w} height={z.h} rx="14" fill="none" stroke="var(--st-accent)" strokeWidth="5" />
          {arrow && (
            <g>
              <line x1={arrow.x1} y1={arrow.y1} x2={arrow.x2 + arrow.dx * 26} y2={arrow.y2 + arrow.dy * 26} stroke="#0B0B0D" strokeWidth="15" strokeLinecap="round" />
              <polygon points={head} fill="#0B0B0D" stroke="#0B0B0D" strokeWidth="8" strokeLinejoin="round" />
              <line x1={arrow.x1} y1={arrow.y1} x2={arrow.x2 + arrow.dx * 26} y2={arrow.y2 + arrow.dy * 26} stroke="var(--st-accent)" strokeWidth="8" strokeLinecap="round" />
              <polygon points={head} fill="var(--st-accent)" stroke="var(--st-accent)" strokeWidth="2" strokeLinejoin="round" />
            </g>
          )}
        </svg>
      )}
    </div>
  );
};

// Depuis une fenêtre déjà ouverte, on saute l'étape « ouvrez cette fenêtre » (capture de l'accueil)
const startStep = (g: { steps: HelpStep[] }, inWindow: boolean) => (inWindow && g.steps.length > 1 && g.steps[0].img === 'accueil' ? 1 : 0);

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

export const HelpCenter: React.FC = () => {
  const [view, setView] = useState<View | null>(null);
  // Ouverte depuis une fenêtre : l'aide reste dans la rubrique de cette fenêtre, posée par-dessus
  const [scope, setScope] = useState<HelpSectionId | null>(null);
  const swipeRef = useRef<number | null>(null);

  useEffect(() => {
    const onOpen = (t: HelpTarget) => {
      const found = t.guide ? findGuide(t.guide) : null;
      const section = t.section ? HELP_SECTIONS.find(s => s.id === t.section) : null;
      setScope(found ? found.section.id : section ? section.id : null);
      if (found) setView({ kind: 'guide', id: found.guide.id, step: Math.min(t.step ?? 0, found.guide.steps.length - 1), from: 'section' });
      else if (section && section.guides.length === 1) setView({ kind: 'guide', id: section.guides[0].id, step: startStep(section.guides[0], true), from: 'section' });
      else if (section) setView({ kind: 'section', id: section.id });
      else setView({ kind: 'home' });
    };
    listeners.add(onOpen);
    return () => { listeners.delete(onOpen); };
  }, []);

  const current = view?.kind === 'guide' ? findGuide(view.id) : null;

  // Images du tuto chargées d'avance : pas d'attente entre deux étapes
  useEffect(() => {
    current?.guide.steps.forEach(s => { const i = new Image(); i.src = img(s.img); });
  }, [current?.guide.id]);

  const close = () => setView(null);
  const scopeSingle = scope !== null && HELP_SECTIONS.find(s => s.id === scope)?.guides.length === 1;
  // Dans une fenêtre : pas de retour vers l'accueil de l'aide, seulement vers la liste de la rubrique
  const canGoBack = !!view && view.kind !== 'home' && !(scope && (view.kind === 'section' || scopeSingle));
  const back = () => {
    if (!view) return;
    if (view.kind === 'guide') {
      if (scope && scopeSingle) close();
      else setView(view.from === 'section' && current ? { kind: 'section', id: current.section.id } : { kind: 'home' });
    } else if (view.kind === 'section') { if (scope) close(); else setView({ kind: 'home' }); }
    else close();
  };
  const go = (delta: number) => {
    if (view?.kind !== 'guide' || !current) return;
    const next = view.step + delta;
    if (next < 0) return;
    if (next >= current.guide.steps.length) { back(); return; }
    setView({ ...view, step: next });
  };

  // Clavier : capté avant les fenêtres en dessous (le paiement lit aussi les touches)
  useEffect(() => {
    if (!view) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const sectionCounts = useMemo(() => Object.fromEntries(HELP_SECTIONS.map(s => [s.id, s.guides.length])), []);

  if (!view || typeof document === 'undefined') return null;

  const title = view.kind === 'home' ? 'Aide'
    : view.kind === 'section' ? HELP_SECTIONS.find(s => s.id === view.id)?.title
    : current?.guide.title;

  let body: React.ReactNode = null;
  if (view.kind === 'home') {
    body = (
      <div className="w-full max-w-[1040px] flex flex-col gap-10 pb-10">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          {HELP_SECTIONS.map(s => (
            <button
              key={s.id}
              type="button"
              onClick={() => setView({ kind: 'section', id: s.id })}
              className="text-left rounded-[22px] p-5 h-[132px] flex flex-col justify-end active:scale-[0.98] transition-transform duration-150"
              style={{ background: 'var(--st-card)' }}
            >
              <span className="block text-[21px] font-bold tracking-[-0.01em] leading-tight">{s.title}</span>
              <span className="block mt-1 text-[15px]" style={{ color: 'var(--st-text-2)' }}>{plural(sectionCounts[s.id], 'tuto')}</span>
            </button>
          ))}
        </div>
        <div>
          <StudioSectionTitle>Questions</StudioSectionTitle>
          <StudioCard>
            {HELP_FAQ.map(f => (
              <StudioRow
                key={f.q}
                label={f.q}
                onClick={() => { const g = findGuide(f.guide); if (g) setView({ kind: 'guide', id: g.guide.id, step: f.step ?? 0, from: 'home' }); }}
              />
            ))}
          </StudioCard>
        </div>
      </div>
    );
  } else if (view.kind === 'section') {
    const section = HELP_SECTIONS.find(s => s.id === view.id);
    body = (
      <div className="w-full max-w-[720px] pb-10">
        <StudioCard>
          {section?.guides.map(g => (
            <StudioRow
              key={g.id}
              label={g.title}
              value={plural(g.steps.length, 'étape')}
              onClick={() => setView({ kind: 'guide', id: g.id, step: startStep(g, !!scope), from: 'section' })}
            />
          ))}
        </StudioCard>
      </div>
    );
  } else if (current) {
    const steps = current.guide.steps;
    const step = steps[view.step];
    const last = view.step === steps.length - 1;
    body = (
      <div
        className="w-full flex flex-col items-center gap-5"
        onPointerDown={(e) => { swipeRef.current = e.clientX; }}
        onPointerUp={(e) => {
          const start = swipeRef.current; swipeRef.current = null;
          if (start === null) return;
          const d = e.clientX - start;
          if (Math.abs(d) > 70) go(d < 0 ? 1 : -1);
        }}
      >
        <Shot step={step} />
        <p className="max-w-[880px] text-center text-[24px] font-semibold leading-snug tracking-[-0.01em] min-h-[64px]">{step.text}</p>
        <div className="w-full max-w-[880px] flex items-center gap-3">
          <StudioButton onClick={() => go(-1)} disabled={view.step === 0} className="w-[180px]">Précédent</StudioButton>
          <div className="flex-1 flex items-center justify-center gap-2" aria-label={`Étape ${view.step + 1} sur ${steps.length}`}>
            {steps.map((_, i) => (
              <button
                key={i}
                type="button"
                aria-label={`Étape ${i + 1}`}
                onClick={() => setView({ ...view, step: i })}
                className="h-2.5 rounded-full transition-all duration-150"
                style={{ width: i === view.step ? 28 : 10, background: i === view.step ? 'var(--st-text)' : 'var(--st-raised)' }}
              />
            ))}
          </div>
          <StudioButton variant="primary" onClick={() => go(1)} className="w-[180px]">{last ? 'Terminé' : 'Suivant'}</StudioButton>
        </div>
      </div>
    );
  }

  const panel = (
    <>
      <div className="w-full max-w-[1100px] flex items-center gap-4 px-8 pt-6 pb-5 flex-shrink-0">
        {canGoBack && <RoundButton onClick={back} label="Retour"><BackIcon /></RoundButton>}
        <div className="flex-1 min-w-0">
          <h1 className="text-[34px] font-extrabold tracking-[-0.025em] leading-tight truncate">{title}</h1>
          {view.kind === 'guide' && current && (
            <span className="block text-[15px] tabular-nums" style={{ color: 'var(--st-text-2)' }}>
              Étape {view.step + 1} sur {current.guide.steps.length}
            </span>
          )}
        </div>
        <RoundButton onClick={close} label="Fermer"><CloseIcon /></RoundButton>
      </div>
      <div className="w-full flex-1 min-h-0 overflow-y-auto flex flex-col items-center px-8">{body}</div>
    </>
  );

  return createPortal(
    scope ? (
      <div className="fixed inset-0 flex items-center justify-center p-6 select-none" style={{ zIndex: Z, background: 'rgba(0,0,0,0.55)' }} onClick={close} role="dialog" aria-modal="true" aria-label="Aide">
        <div className="studio w-full max-w-[1180px] h-full rounded-[28px] overflow-hidden flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
          {panel}
        </div>
      </div>
    ) : (
      <div className="studio fixed inset-0 flex flex-col items-center select-none" style={{ zIndex: Z }} role="dialog" aria-modal="true" aria-label="Aide">
        {panel}
      </div>
    ),
    document.body,
  );
};

/** Petit bouton « ? » à poser dans l'en-tête d'une fenêtre : ouvre l'aide sur la bonne rubrique */
export const HelpButton: React.FC<{ section?: HelpSectionId; guide?: string; step?: number; className?: string; style?: React.CSSProperties }> = ({ section, guide, step, className, style }) => (
  <button
    type="button"
    aria-label="Aide"
    title="Aide"
    onClick={(e) => { e.stopPropagation(); openHelp({ section, guide, step }); }}
    onPointerDown={(e) => e.stopPropagation()}
    className={className ?? 'w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 text-[20px] font-bold bg-gray-100 text-gray-500 hover:bg-gray-200 active:scale-95 transition-transform cursor-pointer'}
    style={{ outline: 'none', ...style }}
  >
    ?
  </button>
);
