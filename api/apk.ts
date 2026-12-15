/**
 * Téléchargement de la dernière APK de l'appli en UN seul fichier : <ce site>/apk
 *
 * Sur la tablette, on tape l'adresse dans Chrome : Chrome télécharge l'APK et Android propose
 * de l'installer. Pas de clé USB. Sert surtout aux appareils trop anciens pour se mettre à jour
 * seuls depuis leurs réglages.
 *
 * L'APK est publié par `scripts/release-apk.mjs` dans Supabase Storage (seau public
 * « apk-releases », morceaux de 40 Mo). Ici on relit le manifeste borne/latest.json et on
 * recolle les morceaux à la volée, en flux continu (la limite de 4,5 Mo des fonctions ne
 * s'applique pas aux réponses en flux). Lecture seule, aucune clé.
 */
const APP = 'caisse'; // dossier dans le seau « apk-releases »
const FILE = 'Caisse'; // nom du fichier téléchargé
const SUPABASE = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://kuxtdjmgeyfmlgyaxpwd.supabase.co').replace(/\/+$/, '');
const BASE = `${SUPABASE}/storage/v1/object/public/apk-releases/${APP}`;

interface Manifest { versionName: string; versionCode: number; size: number; sha256: string; parts: string[] }

export async function GET(request: Request): Promise<Response> {
  let m: Manifest;
  try {
    const r = await fetch(`${BASE}/latest.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    m = await r.json();
    if (!Array.isArray(m.parts) || !m.parts.length || !m.size) throw new Error('manifeste incomplet');
  } catch {
    return new Response('Mise à jour introuvable, réessayez plus tard', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  // /apk?info=1 : juste la version publiée
  if (new URL(request.url).searchParams.has('info')) {
    return Response.json({ versionName: m.versionName, versionCode: m.versionCode, size: m.size }, {
      headers: { 'Cache-Control': 'public, max-age=0, s-maxage=300', 'Access-Control-Allow-Origin': '*' },
    });
  }

  const parts = m.parts.map((p) => (/^https?:\/\//.test(p) ? p : `${BASE}/${p.replace(/^\/+/, '')}`));
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const url of parts) {
          const r = await fetch(url, { cache: 'no-store' });
          if (!r.ok || !r.body) throw new Error(`morceau HTTP ${r.status}`);
          const reader = r.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            sent += value.byteLength;
            controller.enqueue(value);
          }
        }
        // Fichier incomplet : on coupe en erreur pour que Chrome n'enregistre pas un APK abîmé
        if (sent !== m.size) throw new Error(`taille ${sent} au lieu de ${m.size}`);
        controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
  });

  return new Response(body, {
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${FILE}-${m.versionName}.apk"`,
      'Content-Length': String(m.size),
      'Cache-Control': 'no-store',
      'X-Apk-Version': m.versionName,
      'X-Apk-Sha256': m.sha256,
    },
  });
}
