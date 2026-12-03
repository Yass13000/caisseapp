// QR de l'appareil, dessiné sur place : aucun site externe ne peut changer la clé qu'il contient.
// Fichier identique dans Caisse et Borne.
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { deviceQrUrl } from '@/lib/deviceTrust';

const DeviceQr: React.FC<{
  base: string; type: 'pos' | 'kiosk'; id: string; name: string; code?: string; resto?: string | null; className?: string; alt?: string;
}> = ({ base, type, id, name, code, resto, className, alt = 'QR code' }) => {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    deviceQrUrl(base, { type, id, name, code, resto })
      .then((url) => QRCode.toDataURL(url, { width: 720, margin: 2, errorCorrectionLevel: 'L' }))
      .then((u) => { if (alive) setSrc(u); })
      .catch(() => { if (alive) setSrc(''); });
    return () => { alive = false; };
  }, [base, type, id, name, code, resto]);
  return src ? <img src={src} alt={alt} className={className} /> : <div className={className} role="img" aria-label={alt} />;
};

export default DeviceQr;
