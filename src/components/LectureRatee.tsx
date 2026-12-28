// Une liste n'a pas pu être lue (coupure, base muette) : on le dit et on propose de relire,
// au lieu d'afficher « aucune commande », qui ferait croire qu'il n'y a rien.
// Même bloc dans toutes les fenêtres de la caisse (tableau, suivi, historique, stocks, journée, livraison).
import React from 'react';

export const lectureRateeMot = (): string =>
  typeof navigator !== 'undefined' && navigator.onLine === false ? "Pas d'internet" : 'Lecture impossible';

export const LectureRatee: React.FC<{ onRetry?: () => void; sombre?: boolean; compact?: boolean }> = ({ onRetry, sombre, compact }) => (
  <div className={`flex flex-col items-center justify-center text-center gap-4 ${compact ? 'py-6' : 'h-full py-16'}`}>
    <p className={`font-bold ${compact ? 'text-base' : 'text-xl'} ${sombre ? 'text-slate-200' : 'text-gray-700'}`}>{lectureRateeMot()}</p>
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className={`rounded-full font-bold transition-transform duration-150 ease-out active:scale-[0.98] ${compact ? 'h-10 px-5 text-sm' : 'h-12 px-7 text-base'} ${sombre ? 'bg-white text-black' : 'bg-gray-900 text-white'}`}
      >
        Réessayer
      </button>
    )}
  </div>
);

export default LectureRatee;
