import React, { useEffect, useRef, useState, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, Maximize2 } from 'lucide-react';

export interface MapDriverItem {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  isOnline: boolean;
  isFreshGps: boolean;
  inTransitCount: number;
  isReturning: boolean;
  speedKmh: number | null;
  gpsAgeLabel: string;
}

export interface MapDestination {
  orderNumber: string;
  address: string;
  customerName?: string | null;
}

interface LiveDeliveryMapProps {
  drivers: MapDriverItem[];
  selectedDriverId: string | null;
  onSelectDriver: (id: string) => void;
  restaurantCoords: { lat: number; lng: number } | null;
  destination: MapDestination | null;
}

// Cache mémoire pour éviter de géocoder plusieurs fois la même adresse client
const destGeocodeCache = new Map<string, { lat: number; lng: number } | null>();

const escHtml = (s: string) =>
  String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const isValidCoord = (lat: number | null | undefined, lng: number | null | undefined): boolean =>
  typeof lat === 'number' && typeof lng === 'number' && !isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0);

const makeDriverIcon = (d: MapDriverItem, isSelected: boolean) => {
  const dotColor = d.isFreshGps
    ? '#34d399' // emerald-400
    : d.isOnline
    ? '#fbbf24' // amber-400
    : '#64748b'; // slate-500

  const borderColor = isSelected
    ? '#38bdf8' // sky-400
    : d.inTransitCount > 0
    ? '#f59e0b' // amber-500
    : d.isOnline
    ? '#10b981' // emerald-500
    : '#475569';

  const bg = isSelected ? '#0f172a' : 'rgba(15, 23, 42, 0.92)';
  const scale = isSelected ? 'transform:scale(1.08);z-index:999;' : '';
  const badge =
    d.inTransitCount > 0
      ? `<span style="background:#f59e0b;color:#0f172a;padding:1px 5px;font-size:10px;font-weight:900;margin-left:4px;">${d.inTransitCount}</span>`
      : '';

  return L.divIcon({
    className: 'yaiba-driver-pin',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    html: `
      <div style="position:relative;transform:translate(-50%,-100%);${scale}pointer-events:auto;cursor:pointer;">
        <div style="display:inline-flex;align-items:center;gap:5px;padding:4px 8px;background:${bg};border:2px solid ${borderColor};color:#fff;font-weight:900;font-size:12px;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.45);font-family:system-ui,sans-serif;">
          <span style="width:8px;height:8px;border-radius:9999px;background:${dotColor};display:inline-block;flex-shrink:0;"></span>
          <span>${escHtml(d.name)}</span>
          ${badge}
        </div>
        <div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:7px solid ${borderColor};margin:0 auto;"></div>
      </div>
    `,
  });
};

const makeRestoIcon = () =>
  L.divIcon({
    className: 'yaiba-resto-pin',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    html: `
      <div style="position:relative;transform:translate(-50%,-100%);pointer-events:none;">
        <div style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;background:#dc2626;border:2px solid #fff;color:#fff;font-weight:900;font-size:11px;text-transform:uppercase;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.45);font-family:system-ui,sans-serif;">
          <span>★ Restaurant</span>
        </div>
        <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:6px solid #fff;margin:0 auto;"></div>
      </div>
    `,
  });

const makeDestIcon = (dest: MapDestination) =>
  L.divIcon({
    className: 'yaiba-dest-pin',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    html: `
      <div style="position:relative;transform:translate(-50%,-100%);pointer-events:none;">
        <div style="display:inline-flex;align-items:center;gap:4px;padding:3px 7px;background:#f59e0b;border:2px solid #0f172a;color:#0f172a;font-weight:900;font-size:11px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.4);font-family:system-ui,sans-serif;">
          <span>#${escHtml(dest.orderNumber)}</span>
        </div>
        <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:6px solid #0f172a;margin:0 auto;"></div>
      </div>
    `,
  });

export const LiveDeliveryMap: React.FC<LiveDeliveryMapProps> = ({
  drivers,
  selectedDriverId,
  onSelectDriver,
  restaurantCoords,
  destination,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const driverMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const restoMarkerRef = useRef<L.Marker | null>(null);
  const destMarkerRef = useRef<L.Marker | null>(null);
  const routeLineRef = useRef<L.Polyline | null>(null);
  const onSelectDriverRef = useRef(onSelectDriver);
  onSelectDriverRef.current = onSelectDriver;

  const lastCenteredDriverRef = useRef<string | null>(null);
  const hasInitialFitRef = useRef(false);
  const [destCoords, setDestCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [mapTheme, setMapTheme] = useState<'plan' | 'dark' | 'satellite'>(() => {
    try {
      const saved = localStorage.getItem('caisse_map_theme');
      if (saved === 'plan' || saved === 'dark' || saved === 'satellite') return saved;
    } catch {}
    return 'plan';
  });

  const handleSetTheme = useCallback((next: 'plan' | 'dark' | 'satellite') => {
    setMapTheme(next);
    try { localStorage.setItem('caisse_map_theme', next); } catch {}
  }, []);

  // 1. Initialisation unique de la carte Leaflet (jamais détruite tant que l'onglet est monté)
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const initialCenter: [number, number] = restaurantCoords
      ? [restaurantCoords.lat, restaurantCoords.lng]
      : [43.2965, 5.3698];

    const map = L.map(el, {
      center: initialCenter,
      zoom: 13,
      zoomControl: true,
      attributionControl: false,
    });

    mapRef.current = map;

    // Redimensionnement fluide (tablette / split / changement d'onglet)
    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      driverMarkersRef.current.clear();
      restoMarkerRef.current = null;
      destMarkerRef.current = null;
      routeLineRef.current = null;
      hasInitialFitRef.current = false;
      lastCenteredDriverRef.current = null;
    };
  }, []);

  // 1b. Couche de tuiles Google Maps HD (Plan / Sombre / Satellite) sans recréer la carte
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      tileLayerRef.current.remove();
      tileLayerRef.current = null;
    }

    const lyrs = mapTheme === 'satellite' ? 'y' : 'm';
    tileLayerRef.current = L.tileLayer(
      `https://mt{s}.google.com/vt/lyrs=${lyrs}&hl=fr&scale=2&x={x}&y={y}&z={z}`,
      {
        maxZoom: 20,
        subdomains: ['0', '1', '2', '3'],
      }
    ).addTo(map);

    const tilePane = map.getPane('tilePane');
    if (tilePane) {
      tilePane.style.filter =
        mapTheme === 'dark'
          ? 'invert(92%) hue-rotate(180deg) brightness(95%) contrast(90%)'
          : '';
    }
  }, [mapTheme]);

  // 2. Marqueur du restaurant
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!restaurantCoords || !isValidCoord(restaurantCoords.lat, restaurantCoords.lng)) {
      if (restoMarkerRef.current) {
        restoMarkerRef.current.remove();
        restoMarkerRef.current = null;
      }
      return;
    }

    const pos: [number, number] = [restaurantCoords.lat, restaurantCoords.lng];
    if (restoMarkerRef.current) {
      restoMarkerRef.current.setLatLng(pos);
    } else {
      restoMarkerRef.current = L.marker(pos, { icon: makeRestoIcon(), zIndexOffset: 200 }).addTo(map);
    }
  }, [restaurantCoords]);

  // 3. Géocodage mis en cache de la destination client du livreur sélectionné
  useEffect(() => {
    const addr = destination?.address?.trim();
    if (!addr) {
      setDestCoords(null);
      return;
    }
    const cacheKey = addr.toLowerCase();
    if (destGeocodeCache.has(cacheKey)) {
      setDestCoords(destGeocodeCache.get(cacheKey) || null);
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams({ q: addr, limit: '1' });
    if (restaurantCoords) {
      params.set('lat', String(restaurantCoords.lat));
      params.set('lon', String(restaurantCoords.lng));
    }

    fetch(`https://data.geopf.fr/geocodage/search?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        const coords = data?.features?.[0]?.geometry?.coordinates;
        if (Array.isArray(coords) && coords.length >= 2) {
          const parsed = { lat: Number(coords[1]), lng: Number(coords[0]) };
          destGeocodeCache.set(cacheKey, parsed);
          setDestCoords(parsed);
        } else {
          destGeocodeCache.set(cacheKey, null);
          setDestCoords(null);
        }
      })
      .catch(() => {
        if (!cancelled) setDestCoords(null);
      });

    return () => {
      cancelled = true;
    };
  }, [destination?.address, restaurantCoords]);

  // 4. Mise à jour fluide en place des marqueurs livreurs (aucun flash / rechargement)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const existing = driverMarkersRef.current;
    const activeIds = new Set<string>();

    for (const d of drivers) {
      if (!isValidCoord(d.lat, d.lng)) continue;
      // On affiche tous les livreurs en ligne + le livreur sélectionné (même s'il vient de passer hors ligne)
      if (!d.isOnline && d.id !== selectedDriverId) continue;

      activeIds.add(d.id);
      const pos: [number, number] = [d.lat!, d.lng!];
      const isSelected = d.id === selectedDriverId;
      const icon = makeDriverIcon(d, isSelected);
      const zOffset = isSelected ? 1000 : d.isOnline ? 500 : 100;

      const marker = existing.get(d.id);
      if (marker) {
        marker.setLatLng(pos);
        marker.setIcon(icon);
        marker.setZIndexOffset(zOffset);
      } else {
        const created = L.marker(pos, { icon, zIndexOffset: zOffset })
          .addTo(map)
          .on('click', () => onSelectDriverRef.current(d.id));
        existing.set(d.id, created);
      }
    }

    for (const [id, marker] of existing.entries()) {
      if (!activeIds.has(id)) {
        marker.remove();
        existing.delete(id);
      }
    }
  }, [drivers, selectedDriverId]);

  // 5. Marqueur destination + ligne pointillée entre le livreur sélectionné et le client
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const selected = drivers.find((d) => d.id === selectedDriverId);

    if (destination && destCoords && isValidCoord(destCoords.lat, destCoords.lng)) {
      const dPos: [number, number] = [destCoords.lat, destCoords.lng];
      if (destMarkerRef.current) {
        destMarkerRef.current.setLatLng(dPos);
        destMarkerRef.current.setIcon(makeDestIcon(destination));
      } else {
        destMarkerRef.current = L.marker(dPos, { icon: makeDestIcon(destination), zIndexOffset: 800 }).addTo(map);
      }

      if (selected && isValidCoord(selected.lat, selected.lng)) {
        const pts: [number, number][] = [[selected.lat!, selected.lng!], dPos];
        if (routeLineRef.current) {
          routeLineRef.current.setLatLngs(pts);
        } else {
          routeLineRef.current = L.polyline(pts, {
            color: '#f59e0b',
            weight: 3,
            dashArray: '8, 8',
            opacity: 0.9,
          }).addTo(map);
        }
      } else if (routeLineRef.current) {
        routeLineRef.current.remove();
        routeLineRef.current = null;
      }
    } else {
      if (destMarkerRef.current) {
        destMarkerRef.current.remove();
        destMarkerRef.current = null;
      }
      if (routeLineRef.current) {
        routeLineRef.current.remove();
        routeLineRef.current = null;
      }
    }
  }, [drivers, selectedDriverId, destination, destCoords]);

  // Recadrage global : tous les livreurs en ligne + restaurant
  const fitAll = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const pts: [number, number][] = [];
    if (restaurantCoords && isValidCoord(restaurantCoords.lat, restaurantCoords.lng)) {
      pts.push([restaurantCoords.lat, restaurantCoords.lng]);
    }
    for (const d of drivers) {
      if (d.isOnline && isValidCoord(d.lat, d.lng)) {
        pts.push([d.lat!, d.lng!]);
      }
    }
    if (pts.length === 0) {
      const sel = drivers.find((d) => d.id === selectedDriverId && isValidCoord(d.lat, d.lng));
      if (sel) pts.push([sel.lat!, sel.lng!]);
    }
    if (pts.length === 1) {
      map.setView(pts[0], 15, { animate: true });
    } else if (pts.length > 1) {
      map.fitBounds(L.latLngBounds(pts), { padding: [45, 45], maxZoom: 16, animate: true });
    }
  }, [drivers, restaurantCoords, selectedDriverId]);

  // Centrage sur le livreur sélectionné (+ destination client si en course)
  const centerSelected = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const sel = drivers.find((d) => d.id === selectedDriverId);
    if (!sel || !isValidCoord(sel.lat, sel.lng)) {
      fitAll();
      return;
    }
    if (destCoords && isValidCoord(destCoords.lat, destCoords.lng)) {
      map.fitBounds(
        L.latLngBounds([[sel.lat!, sel.lng!], [destCoords.lat, destCoords.lng]]),
        { padding: [55, 55], maxZoom: 16, animate: true }
      );
    } else {
      map.setView([sel.lat!, sel.lng!], 15, { animate: true });
    }
  }, [drivers, selectedDriverId, destCoords, fitAll]);

  // Cadrage initial une seule fois au chargement, puis recentrage uniquement quand on change de livreur sélectionné
  useEffect(() => {
    if (!mapRef.current) return;
    if (!hasInitialFitRef.current) {
      const hasAnyPoint =
        (restaurantCoords && isValidCoord(restaurantCoords.lat, restaurantCoords.lng)) ||
        drivers.some((d) => isValidCoord(d.lat, d.lng));
      if (hasAnyPoint) {
        hasInitialFitRef.current = true;
        lastCenteredDriverRef.current = selectedDriverId;
        fitAll();
      }
      return;
    }
    if (selectedDriverId && selectedDriverId !== lastCenteredDriverRef.current) {
      lastCenteredDriverRef.current = selectedDriverId;
      centerSelected();
    }
  }, [selectedDriverId, drivers, restaurantCoords, fitAll, centerSelected]);

  const hasAnyMapData =
    (restaurantCoords && isValidCoord(restaurantCoords.lat, restaurantCoords.lng)) ||
    drivers.some((d) => (d.isOnline || d.id === selectedDriverId) && isValidCoord(d.lat, d.lng));

  return (
    <div className="relative w-full h-full min-h-[300px] bg-slate-950">
      <div ref={containerRef} className="w-full h-full z-0" />

      {/* Boutons tactiles de contrôle carte */}
      <div className="absolute top-2.5 right-2.5 z-[500] flex items-center gap-1.5">
        <div className="flex items-center bg-[#111827]/95 backdrop-blur border border-white/15 rounded-xl shadow-lg overflow-hidden h-9 p-0.5">
          {([
            { id: 'plan', label: 'Plan' },
            { id: 'dark', label: 'Sombre' },
            { id: 'satellite', label: 'Sat' },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleSetTheme(t.id)}
              className={`h-full px-2.5 rounded-lg text-[11px] font-black uppercase transition-colors ${
                mapTheme === t.id
                  ? 'bg-amber-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
              title={`Thème carte : ${t.label}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={fitAll}
          className="h-9 px-3 rounded-xl bg-[#111827]/95 backdrop-blur hover:bg-slate-800 border border-white/15 text-white text-xs font-black uppercase flex items-center gap-1.5 shadow-lg active:scale-95"
          title="Voir le restaurant et tous les livreurs"
        >
          <Maximize2 className="w-3.5 h-3.5 text-amber-400" /> Tous
        </button>
        {selectedDriverId && (
          <button
            type="button"
            onClick={centerSelected}
            className="h-9 px-3 rounded-xl bg-blue-600/95 backdrop-blur hover:bg-blue-500 border border-blue-400/60 text-white text-xs font-black uppercase flex items-center gap-1.5 shadow-lg active:scale-95"
            title="Centrer sur le livreur sélectionné"
          >
            <Crosshair className="w-3.5 h-3.5" /> Centrer
          </button>
        )}
      </div>

      {!hasAnyMapData && (
        <div className="absolute inset-0 z-[400] flex items-center justify-center bg-slate-950/80 pointer-events-none">
          <span className="text-xs font-black uppercase text-slate-400">Aucun signal GPS disponible</span>
        </div>
      )}
    </div>
  );
};

export default LiveDeliveryMap;
