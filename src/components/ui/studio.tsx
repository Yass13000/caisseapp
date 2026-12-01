// Composants du style Studio (écrans de gestion), repris de la borne (src/ui/studio.tsx).
// Règle : pas d'icône décorative, pas d'emoji, une information par ligne.
import React from 'react';
import { createPortal } from 'react-dom';

const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');

export type StudioTone = 'ok' | 'warn' | 'danger' | 'idle';
const toneColor: Record<StudioTone, string> = {
  ok: 'var(--st-accent)',
  warn: 'var(--st-warn)',
  danger: 'var(--st-danger)',
  idle: 'var(--st-text-3)',
};

/** Page de gestion : fond sombre, police Studio */
export const StudioPage: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={cx('studio min-h-screen w-full flex flex-col items-center overflow-y-auto select-none', className)}>{children}</div>
);

/** Point de couleur + mot (« Connecté », « À faire ») */
export const StudioStatus: React.FC<{ tone: StudioTone; children: React.ReactNode; className?: string }> = ({ tone, children, className }) => (
  <span className={cx('inline-flex items-center gap-2 text-[16px]', className)} style={{ color: 'var(--st-text-2)' }}>
    <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: toneColor[tone] }} />
    <span className="truncate">{children}</span>
  </span>
);

/** Carte mate qui regroupe des lignes */
export const StudioCard: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={cx('w-full rounded-[22px] overflow-hidden', className)} style={{ background: 'var(--st-card)' }}>
    {children}
  </div>
);

/** Titre de groupe au-dessus d'une carte */
export const StudioSectionTitle: React.FC<{ children: React.ReactNode; aside?: React.ReactNode }> = ({ children, aside }) => (
  <div className="w-full flex items-end justify-between px-1 mb-3">
    <h2 className="text-[22px] font-bold tracking-[-0.015em]">{children}</h2>
    {aside && <span className="text-[13px] font-medium" style={{ color: 'var(--st-text-3)' }}>{aside}</span>}
  </div>
);

/** Interrupteur Studio */
export const StudioToggle: React.FC<{ checked: boolean; onChange: () => void; label?: string }> = ({ checked, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={(e) => { e.stopPropagation(); onChange(); }}
    className="relative w-14 h-8 rounded-full flex-shrink-0 transition-colors duration-150"
    style={{ background: checked ? 'var(--st-accent)' : 'var(--st-raised)' }}
  >
    <span
      className="absolute top-1 left-1 w-6 h-6 rounded-full bg-white transition-transform duration-150 ease-out"
      style={{ transform: checked ? 'translateX(24px)' : 'translateX(0)' }}
    />
  </button>
);

const Chevron = () => (
  <svg width="9" height="15" viewBox="0 0 9 15" fill="none" className="flex-shrink-0" aria-hidden="true">
    <path d="M1.5 1.5 7.5 7.5 1.5 13.5" stroke="var(--st-text-3)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * Ligne de réglage : libellé à gauche, valeur / statut / interrupteur à droite.
 * `onClick` rend la ligne touchable (chevron). `danger` colore le libellé.
 */
export const StudioRow: React.FC<{
  label: React.ReactNode;
  value?: React.ReactNode;
  tone?: StudioTone;
  toggle?: { checked: boolean; onChange: () => void };
  onClick?: () => void;
  danger?: boolean;
  trailing?: React.ReactNode;
}> = ({ label, value, tone, toggle, onClick, danger, trailing }) => {
  const clickable = Boolean(onClick || toggle);
  return (
    <div
      onClick={toggle ? toggle.onChange : onClick}
      className={cx(
        'group relative flex items-center gap-4 pl-5 pr-5 min-h-[72px] transition-colors duration-150',
        clickable && 'cursor-pointer active:bg-[var(--st-raised)]',
      )}
    >
      <span className={cx('flex-1 min-w-0 text-[18px] font-medium truncate')} style={{ color: danger ? 'var(--st-danger)' : 'var(--st-text)' }}>
        {label}
      </span>
      {trailing}
      {value !== undefined && value !== null && value !== '' && (
        tone ? (
          <StudioStatus tone={tone} className="max-w-[48%]">{value}</StudioStatus>
        ) : (
          <span className="max-w-[48%] truncate text-[16px] text-right" style={{ color: 'var(--st-text-2)' }}>{value}</span>
        )
      )}
      {toggle ? <StudioToggle checked={toggle.checked} onChange={toggle.onChange} /> : onClick && !danger ? <Chevron /> : null}
      {/* filet de séparation (masqué sur la dernière ligne) */}
      <span className="pointer-events-none absolute left-5 right-0 bottom-0 h-px group-last:hidden" style={{ background: 'var(--st-line)' }} />
    </div>
  );
};

/** Grande tuile de navigation (accueil des réglages) */
export const StudioTile: React.FC<{ title: string; status: React.ReactNode; tone?: StudioTone; onClick: () => void }> = ({ title, status, tone = 'idle', onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="text-left rounded-[22px] p-5 h-[148px] flex flex-col justify-between active:scale-[0.98] transition-transform duration-150"
    style={{ background: 'var(--st-card)' }}
  >
    <span className="w-2 h-2 rounded-full" style={{ background: toneColor[tone] }} />
    <span className="min-w-0">
      <span className="block text-[21px] font-bold tracking-[-0.01em] leading-tight">{title}</span>
      <span className="block mt-1 text-[15px] truncate" style={{ color: 'var(--st-text-2)' }}>{status}</span>
    </span>
  </button>
);

/** Bouton pilule : principal (blanc), secondaire (gris), danger */
export const StudioButton: React.FC<{
  children: React.ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  className?: string;
  active?: boolean;
  disabled?: boolean;
}> = ({ children, onClick, variant = 'secondary', className, active, disabled }) => {
  const style: React.CSSProperties =
    variant === 'primary' ? { background: '#fff', color: '#0B0B0D' }
    : variant === 'danger' ? { background: 'rgba(255,90,95,0.14)', color: 'var(--st-danger)' }
    : active ? { background: 'var(--st-warn)', color: '#0B0B0D' }
    : { background: 'var(--st-raised)', color: 'var(--st-text)' };
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className={cx('h-14 px-6 rounded-full text-[17px] font-semibold active:scale-[0.98] transition-transform duration-150 whitespace-nowrap disabled:opacity-40 disabled:active:scale-100', className)}
      style={style}
    >
      {children}
    </button>
  );
};

/**
 * Fenêtre Studio (au-dessus de la page) : titre, contenu, pied avec boutons.
 * Rendue dans <body> avec la classe .studio pour garder les couleurs.
 */
export const StudioSheet: React.FC<{
  open: boolean;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  onClose?: () => void;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
  zIndex?: number;
}> = ({ open, title, subtitle, onClose, children, footer, wide, zIndex = 10000 }) => {
  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="studio fixed inset-0 flex items-center justify-center p-6"
      style={{ background: 'rgba(0,0,0,0.72)', zIndex }}
      onClick={() => onClose?.()}
    >
      <div
        className={cx('w-full max-h-[88vh] overflow-y-auto rounded-[28px] p-7 flex flex-col gap-6 [&>*]:flex-shrink-0', wide ? 'max-w-[680px]' : 'max-w-[480px]')}
        // Dans une fenêtre, cartes et champs prennent un cran plus clair que le fond de la fenêtre
        style={{ background: '#161619', ['--st-card' as any]: '#202024', ['--st-raised' as any]: '#2A2A2F' }}
        onClick={(e) => e.stopPropagation()}
      >
        {(title || onClose) && (
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              {title && <h2 className="text-[26px] font-bold tracking-[-0.02em] leading-tight">{title}</h2>}
              {subtitle && <p className="mt-1 text-[16px]" style={{ color: 'var(--st-text-2)' }}>{subtitle}</p>}
            </div>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Fermer"
                className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform"
                style={{ background: 'var(--st-raised)' }}
              >
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M1.5 1.5l11 11M12.5 1.5l-11 11" stroke="var(--st-text-2)" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
        )}
        {children}
        {footer && <div className="grid grid-cols-2 gap-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
};

/** Option à choisir dans une liste (coche verte quand sélectionnée) */
export const StudioChoice: React.FC<{ label: React.ReactNode; detail?: React.ReactNode; selected: boolean; onClick: () => void; badge?: string }> = ({ label, detail, selected, onClick, badge }) => (
  <button
    type="button"
    onClick={onClick}
    className="w-full text-left rounded-[18px] px-5 py-4 flex items-center gap-4 active:scale-[0.99] transition-transform duration-150"
    style={{ background: selected ? 'var(--st-raised)' : 'transparent', boxShadow: selected ? 'inset 0 0 0 1.5px var(--st-accent)' : 'inset 0 0 0 1px var(--st-line)' }}
  >
    <span className="flex-1 min-w-0">
      <span className="flex items-center gap-2">
        <span className="text-[18px] font-medium truncate">{label}</span>
        {badge && <span className="text-[12px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0" style={{ background: 'rgba(43,214,123,0.15)', color: 'var(--st-accent)' }}>{badge}</span>}
      </span>
      {detail && <span className="block mt-0.5 text-[14px] truncate" style={{ color: 'var(--st-text-2)' }}>{detail}</span>}
    </span>
    <span
      className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0"
      style={{ background: selected ? 'var(--st-accent)' : 'transparent', boxShadow: selected ? 'none' : 'inset 0 0 0 1.5px var(--st-text-3)' }}
    >
      {selected && (
        <svg width="12" height="10" viewBox="0 0 12 10" fill="none" aria-hidden="true"><path d="M1 5l3.5 3.5L11 1.5" stroke="#0B0B0D" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      )}
    </span>
  </button>
);

/** Champ de saisie Studio */
export const StudioInput: React.FC<React.InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }> = ({ mono, className, style, ...props }) => (
  <input
    {...props}
    className={cx('w-full h-16 px-5 rounded-[18px] text-[20px] outline-none', mono && 'font-mono', className)}
    style={{ background: 'var(--st-raised)', color: 'var(--st-text)', boxShadow: 'inset 0 0 0 1px var(--st-line)', ...style }}
  />
);

/** Pavé numérique Studio (codes) : 4 points + touches rondes */
export const StudioKeypad: React.FC<{ value: string; length?: number; onDigit: (d: string) => void; onClear: () => void; onBack: () => void }> = ({ value, length = 4, onDigit, onClear, onBack }) => (
  <div className="flex flex-col items-center">
    <div className="flex gap-4 mb-7">
      {Array.from({ length }).map((_, i) => (
        <span key={i} className="w-3.5 h-3.5 rounded-full transition-colors duration-150" style={{ background: value.length > i ? 'var(--st-text)' : 'var(--st-raised)' }} />
      ))}
    </div>
    <div className="grid grid-cols-3 gap-3 w-full max-w-[320px]">
      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 'C', 0, '←'].map((btn) => (
        <button
          key={btn}
          type="button"
          onClick={() => (btn === 'C' ? onClear() : btn === '←' ? onBack() : onDigit(String(btn)))}
          className="h-[68px] rounded-full text-[26px] font-medium active:scale-95 transition-transform duration-150"
          style={{ background: typeof btn === 'number' ? 'var(--st-raised)' : 'transparent', color: typeof btn === 'number' ? 'var(--st-text)' : 'var(--st-text-2)' }}
        >
          {btn}
        </button>
      ))}
    </div>
  </div>
);

/** Petit texte discret (aide, diagnostic) */
export const StudioNote: React.FC<{ children: React.ReactNode; tone?: StudioTone }> = ({ children, tone }) => (
  <p className="text-[14px] leading-relaxed" style={{ color: tone === 'danger' ? 'var(--st-danger)' : tone === 'warn' ? 'var(--st-warn)' : 'var(--st-text-3)' }}>{children}</p>
);

/** Sélecteur à plusieurs choix sur une ligne (le choix actif est blanc) */
export function StudioSegmented<T extends string>({ options, value, onChange }: { options: { value: T; label: React.ReactNode }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="grid gap-1.5 p-1.5 rounded-full" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`, background: 'var(--st-raised)' }}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className="h-12 rounded-full text-[16px] font-semibold truncate px-3 transition-colors duration-150"
            style={active ? { background: '#fff', color: '#0B0B0D' } : { background: 'transparent', color: 'var(--st-text-2)' }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Étiquette à cocher (filtres) */
export const StudioChip: React.FC<{ label: React.ReactNode; selected: boolean; onClick: () => void }> = ({ label, selected, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="h-11 px-5 rounded-full text-[15px] font-semibold active:scale-95 transition-transform duration-150"
    style={selected ? { background: 'var(--st-accent)', color: '#0B0B0D' } : { background: 'var(--st-raised)', color: 'var(--st-text-2)' }}
  >
    {label}
  </button>
);
