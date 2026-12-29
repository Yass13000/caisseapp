package com.project1.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Passage vers un terminal de paiement du réseau du magasin, comme electron/tuyau.cjs sous Windows.
 * FICHIER IDENTIQUE dans la borne et la caisse. Il transporte du texte sans le comprendre et garde la réponse.
 */
@CapacitorPlugin(name = "TerminalReseau")
public class TerminalReseauPlugin extends Plugin {

    private static final long VIE_MS = 6 * 60_000L;
    private static final long GARDE_MS = 30 * 60_000L;
    private static final int MAX = 64 * 1024;

    private static class Lien {
        final String cible;
        final Socket socket = new Socket();
        final StringBuilder recu = new StringBuilder();
        boolean ferme = false;
        Lien(String cible) { this.cible = cible; }
    }

    // Hors de l'instance : la réponse survit à un rechargement de la page
    private static final Map<String, Lien> liens = new ConcurrentHashMap<>();
    private static final ExecutorService io = Executors.newCachedThreadPool();
    private static final ScheduledExecutorService minuterie = Executors.newSingleThreadScheduledExecutor();

    private static boolean adresseLocale(String hote) {
        if (hote == null || !hote.matches("(\\d{1,3}\\.){3}\\d{1,3}")) return false;
        String[] p = hote.split("\\.");
        int[] n = new int[4];
        for (int i = 0; i < 4; i++) { n[i] = Integer.parseInt(p[i]); if (n[i] > 255) return false; }
        return n[0] == 10 || n[0] == 127 || (n[0] == 192 && n[1] == 168) || (n[0] == 172 && n[1] >= 16 && n[1] <= 31);
    }

    private static void couper(Lien l) {
        try { l.socket.close(); } catch (Exception ignore) { }
        synchronized (l) { l.ferme = true; l.notifyAll(); }
    }

    private static void repondre(PluginCall call, boolean envoye, String erreur) {
        JSObject r = new JSObject();
        r.put("envoye", envoye);
        if (erreur != null) r.put("erreur", erreur);
        call.resolve(r);
    }

    @PluginMethod
    public void ouvrir(PluginCall call) {
        final String id = call.getString("id", "");
        final String hote = call.getString("hote", "");
        final int port = call.getInt("port", 0);
        final String donnees = call.getString("donnees", "");
        final int delai = Math.min(Math.max(call.getInt("delaiMs", 5000), 500), 15_000);
        if (id.isEmpty() || !adresseLocale(hote) || port < 1 || port > 65535 || donnees.length() > 4096) {
            repondre(call, false, "Adresse invalide");
            return;
        }
        final Lien l;
        synchronized (liens) {
            if (liens.containsKey(id)) { repondre(call, true, null); return; } // jamais envoyée deux fois
            String cible = hote + ":" + port;
            for (Lien autre : liens.values()) {
                boolean ouvert;
                synchronized (autre) { ouvert = !autre.ferme; }
                if (ouvert && autre.cible.equals(cible)) { repondre(call, false, "TPE occupé"); return; }
            }
            l = new Lien(cible);
            liens.put(id, l);
        }
        io.execute(() -> {
            try {
                l.socket.connect(new InetSocketAddress(hote, port), delai);
            } catch (Exception e) {
                liens.remove(id);
                couper(l);
                repondre(call, false, "TPE éteint ou introuvable");
                return;
            }
            // À partir d'ici la demande a pu partir, même si l'écriture échoue en route
            repondre(call, true, null);
            final java.util.concurrent.ScheduledFuture<?> vie = minuterie.schedule(() -> couper(l), VIE_MS, TimeUnit.MILLISECONDS);
            try {
                l.socket.setKeepAlive(true);
                l.socket.setTcpNoDelay(true);
                if (!donnees.isEmpty()) {
                    l.socket.getOutputStream().write(donnees.getBytes(StandardCharsets.ISO_8859_1));
                    l.socket.getOutputStream().flush();
                }
                InputStream in = l.socket.getInputStream();
                byte[] bloc = new byte[2048];
                int n;
                while ((n = in.read(bloc)) > 0) {
                    synchronized (l) {
                        l.recu.append(new String(bloc, 0, n, StandardCharsets.ISO_8859_1));
                        l.notifyAll();
                        if (l.recu.length() > MAX) break;
                    }
                }
            } catch (Exception ignore) {
                // lien coupé : la page lit « ferme »
            } finally {
                vie.cancel(false);
                couper(l);
                minuterie.schedule(() -> { liens.remove(id); }, GARDE_MS, TimeUnit.MILLISECONDS);
            }
        });
    }

    @PluginMethod
    public void lire(PluginCall call) {
        final Lien l = liens.get(call.getString("id", ""));
        final int depuis = Math.max(call.getInt("depuis", 0), 0);
        final long attente = Math.min(Math.max(call.getInt("attenteMs", 0), 0), 20_000);
        io.execute(() -> {
            JSObject r = new JSObject();
            if (l == null) {
                r.put("donnees", "");
                r.put("ferme", true);
                call.resolve(r);
                return;
            }
            synchronized (l) {
                long fin = System.currentTimeMillis() + attente;
                try {
                    long reste;
                    while (l.recu.length() <= depuis && !l.ferme && (reste = fin - System.currentTimeMillis()) > 0) l.wait(reste);
                } catch (InterruptedException ignore) { }
                r.put("donnees", l.recu.length() > depuis ? l.recu.substring(depuis) : "");
                r.put("ferme", l.ferme);
            }
            call.resolve(r);
        });
    }

    @PluginMethod
    public void fermer(PluginCall call) {
        final Lien l = liens.get(call.getString("id", ""));
        io.execute(() -> { if (l != null) couper(l); call.resolve(); });
    }
}
