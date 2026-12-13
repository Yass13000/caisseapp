import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Delete } from 'lucide-react';

/**
 * Champ numérique avec son propre pavé tactile (numéro de rue, montant en euros).
 *
 * Le clavier tactile de Windows s'ouvrait en clavier complet : Windows décide seul de la forme,
 * même sur un champ « nombre ». Ici le champ est en lecture seule pour le navigateur, donc Windows
 * n'ouvre jamais son clavier ; la saisie vient du pavé ou du clavier physique (onKeyDown).
 */
type Mode = 'street' | 'money';

const WIDTH = 264;
const GAP = 8;

const STREET_EXTRAS = ['bis', 'ter', '-', 'A', 'B', 'C'];

/** Ajoute une touche ; la valeur reste inchangée si le résultat n'est pas valable. */
const append = (mode: Mode, value: string, key: string): string => {
  if (mode === 'money') {
    const next = (key === ',' && !value ? '0,' : value + key).replace(/^0+(?=\d)/, '');
    return /^\d{0,3}(,\d{0,2})?$/.test(next) ? next : value;
  }
  const word = key === 'bis' || key === 'ter';
  const next = word && value && !/\s$/.test(value) ? `${value} ${key}` : value + key;
  return next.length <= 10 ? next : value;
};

const toDraft = (mode: Mode, value: string | number) =>
  mode === 'money' ? (Number(value) ? String(value).replace('.', ',') : '') : String(value ?? '');

interface Props {
  mode: Mode;
  value: string | number;
  /** street : le texte saisi ; money : le montant avec un point (« 2.5 »), « 0 » si vide */
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  label: string;
}

export const NumPadInput: React.FC<Props> = ({ mode, value, onChange, className = '', placeholder, label }) => {
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null); // null = pavé fermé
  const [fresh, setFresh] = useState(false);               // la première touche remplace l'ancienne valeur
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const padRef = useRef<HTMLDivElement>(null);
  const isOpen = draft !== null;

  const open = () => {
    if (isOpen) return;
    const d = toDraft(mode, value);
    setDraft(d);
    setFresh(d !== '');
  };
  const close = useCallback(() => { setDraft(null); setPos(null); }, []);

  const write = (next: string) => {
    setFresh(false);
    setDraft(next);
    onChange(mode === 'money' ? String(parseFloat(next.replace(',', '.')) || 0) : next);
  };
  const press = (key: string) => {
    // « bis », « ter », une lettre ou un tiret complètent le numéro déjà écrit
    const keeps = mode === 'street' && !/^\d$/.test(key);
    write(append(mode, fresh && !keeps ? '' : draft ?? '', key));
  };
  const back = () => write(fresh ? '' : (draft ?? '').replace(/(\s?(bis|ter)|.)$/, ''));

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Tab') return;
    if (e.key === 'Enter' || e.key === 'Escape') {
      if (!isOpen) return;
      e.preventDefault(); e.stopPropagation(); close();
      return;
    }
    const key = mode === 'money' && e.key === '.' ? ',' : e.key;
    const ok = mode === 'money' ? /^[\d,]$/.test(key) : /^[\da-zA-Z /-]$/.test(key);
    if (!ok && key !== 'Backspace' && key !== 'Delete') return;
    e.preventDefault();
    if (key === 'Delete') write('');
    else if (key === 'Backspace') back();
    else press(key);
  };

  // Pavé sous le champ, ou au-dessus s'il n'y a pas la place ; toujours entier à l'écran
  useLayoutEffect(() => {
    if (!isOpen) return;
    const place = () => {
      const r = ref.current?.getBoundingClientRect();
      const h = padRef.current?.offsetHeight ?? 0;
      if (!r) return;
      const below = r.bottom + GAP;
      const top = below + h <= window.innerHeight - GAP ? below : Math.max(GAP, r.top - GAP - h);
      const left = Math.min(Math.max(GAP, r.left + r.width / 2 - WIDTH / 2), window.innerWidth - WIDTH - GAP);
      setPos({ left, top });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [isOpen]);

  const key = 'h-14 rounded-xl bg-gray-100 text-2xl font-bold text-secondary tabular-nums flex items-center justify-center transition-transform duration-150 active:scale-95 active:bg-gray-200';

  return (
    <>
      <input
        ref={ref}
        type="text"
        readOnly
        inputMode="none"
        autoComplete="off"
        aria-label={label}
        placeholder={placeholder}
        value={isOpen ? draft : toDraft(mode, value)}
        onFocus={open}
        onClick={open}
        onBlur={close}
        onKeyDown={onKeyDown}
        className={`cursor-pointer caret-transparent ${className} ${isOpen ? 'ring-2 ring-primary' : ''}`}
      />
      {isOpen && createPortal(
        <div
          ref={padRef}
          role="group"
          aria-label={`Pavé ${label}`}
          // Le champ garde le focus : toucher une touche ne ferme pas le pavé
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => e.stopPropagation()}
          style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, width: WIDTH, visibility: pos ? 'visible' : 'hidden', zIndex: 2147483000 }}
          className="fixed bg-white border border-gray-200 rounded-2xl shadow-2xl p-3 grid grid-cols-3 gap-2"
        >
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
            <button key={n} type="button" tabIndex={-1} onClick={() => press(n)} className={key}>{n}</button>
          ))}
          {mode === 'money'
            ? <button type="button" tabIndex={-1} onClick={() => press(',')} className={key}>,</button>
            : <button type="button" tabIndex={-1} onClick={() => write('')} className={`${key} !text-sm`}>Effacer</button>}
          <button type="button" tabIndex={-1} onClick={() => press('0')} className={key}>0</button>
          <button type="button" tabIndex={-1} onClick={back} aria-label="Corriger" className={key}><Delete size={24} /></button>
          {mode === 'street' && STREET_EXTRAS.map((x) => (
            <button key={x} type="button" tabIndex={-1} onClick={() => press(x)} className={`${key} !h-11 !text-base`}>{x}</button>
          ))}
          <button type="button" tabIndex={-1} onClick={() => ref.current?.blur()} className="col-span-3 h-14 rounded-xl bg-primary text-white text-lg font-bold flex items-center justify-center gap-2 transition-transform duration-150 active:scale-95">
            <Check size={22} /> OK
          </button>
        </div>,
        document.body,
      )}
    </>
  );
};
