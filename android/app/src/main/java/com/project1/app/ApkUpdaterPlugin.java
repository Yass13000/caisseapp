package com.project1.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Mise à jour de l'appli depuis ses réglages, sans clé USB (même module que la Borne et DRIVE ;
 * ce fichier est identique dans la Caisse, le KDS et l'écran d'appel, sauf la ligne « package »).
 *
 *  1. check(url)  : lit le manifeste latest.json publié (versionCode, versionName, parts, sha256, size).
 *  2. download()  : télécharge l'APK, puis vérifie : taille, SHA-256, nom du paquet, numéro de version
 *                   et MÊME signature que l'appli installée. Coupure ou fichier abîmé : tout est effacé,
 *                   l'appli en place n'est pas touchée.
 *  3. install()   : installateur d'Android, qui demande confirmation puis propose « Ouvrir ».
 *                   Les données de l'appli (association, réglages) sont conservées par Android.
 */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    private static final String TAG = "ApkUpdater";
    static final String PREFS = "apk_updater";

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private volatile boolean downloading = false;

    // ---------- Informations ----------

    private long currentVersionCode() {
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    private String currentVersionName() {
        try {
            return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    @SuppressWarnings("deprecation")
    private boolean canInstall() {
        if (Build.VERSION.SDK_INT >= 26) return getContext().getPackageManager().canRequestPackageInstalls();
        // Android 7 : un seul réglage « Sources inconnues » pour tout l'appareil
        return Settings.Secure.getInt(getContext().getContentResolver(), Settings.Secure.INSTALL_NON_MARKET_APPS, 0) == 1;
    }

    private File updatesDir() {
        File d = new File(getContext().getFilesDir(), "updates");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private File apkFile(long versionCode) {
        return new File(updatesDir(), "app-" + versionCode + ".apk");
    }

    /** { versionCode, versionName, canInstall, deviceOwner, sdk, lastError, readyVersionCode } */
    @PluginMethod
    public void getInfo(PluginCall call) {
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSObject ret = new JSObject();
        ret.put("versionCode", currentVersionCode());
        ret.put("versionName", currentVersionName());
        ret.put("canInstall", canInstall());
        ret.put("sdk", Build.VERSION.SDK_INT);
        ret.put("lastError", p.getString("lastError", ""));
        long ready = p.getLong("readyVersionCode", 0);
        ret.put("readyVersionCode", ready > currentVersionCode() && apkFile(ready).exists() ? ready : 0);
        call.resolve(ret);
    }

    // ---------- Manifeste ----------

    @PluginMethod
    public void check(PluginCall call) {
        String url = call.getString("url");
        // https obligatoire ; http seulement dans la version d'essai (faux serveur local)
        boolean debug = (getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (url == null || !(url.startsWith("https://") || (debug && url.startsWith("http://localhost")))) {
            call.reject("Adresse du manifeste invalide");
            return;
        }
        io.execute(() -> {
            try {
                String body = httpGetText(url + (url.contains("?") ? "&" : "?") + "t=" + System.currentTimeMillis());
                JSONObject m = new JSONObject(body);
                long latest = m.getLong("versionCode");
                JSObject ret = new JSObject();
                ret.put("currentVersionCode", currentVersionCode());
                ret.put("currentVersionName", currentVersionName());
                ret.put("versionCode", latest);
                ret.put("versionName", m.optString("versionName", ""));
                ret.put("notes", m.optString("notes", ""));
                ret.put("available", latest > currentVersionCode());
                ret.put("canInstall", canInstall());
                ret.put("manifest", JSObject.fromJSONObject(m));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Vérification impossible : " + e.getMessage());
            }
        });
    }

    private static String httpGetText(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(20000);
        c.setRequestProperty("Cache-Control", "no-cache");
        try {
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            StringBuilder sb = new StringBuilder();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"))) {
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
            }
            return sb.toString();
        } finally {
            c.disconnect();
        }
    }

    // ---------- Téléchargement + vérifications ----------

    /** Prend le manifeste renvoyé par check() : { manifest: {versionCode, parts[], sha256, size} } */
    @PluginMethod
    public void download(PluginCall call) {
        JSObject m = call.getObject("manifest");
        if (m == null) {
            call.reject("Manifeste manquant");
            return;
        }
        if (downloading) {
            call.reject("Téléchargement déjà en cours");
            return;
        }
        downloading = true;
        io.execute(() -> {
            try {
                long versionCode = m.getLong("versionCode");
                String sha256 = m.getString("sha256").toLowerCase();
                long size = m.optLong("size", -1);
                JSONArray parts = m.getJSONArray("parts");
                File target = apkFile(versionCode);

                if (versionCode <= currentVersionCode()) throw new Exception("Version déjà installée");

                // Déjà téléchargé et vérifié
                if (target.exists() && sha256.equals(sha256Of(target))) {
                    verifyApk(target, versionCode);
                    markReady(versionCode);
                    JSObject ret = new JSObject();
                    ret.put("ready", true);
                    ret.put("versionCode", versionCode);
                    call.resolve(ret);
                    return;
                }

                // Nettoyage des anciens fichiers
                File[] old = updatesDir().listFiles();
                if (old != null) for (File f : old) f.delete();

                // Place nécessaire : le fichier, sa copie d'installation et l'appli installée
                if (size > 0 && updatesDir().getUsableSpace() < size * 3) throw new Exception("Espace insuffisant");

                File tmp = new File(updatesDir(), "download.tmp");
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                long received = 0;
                long lastNotify = 0;
                try (OutputStream out = new FileOutputStream(tmp)) {
                    for (int i = 0; i < parts.length(); i++) {
                        HttpURLConnection c = (HttpURLConnection) new URL(parts.getString(i)).openConnection();
                        c.setConnectTimeout(20000);
                        c.setReadTimeout(60000);
                        try {
                            if (c.getResponseCode() != 200) throw new Exception("Morceau " + (i + 1) + " : HTTP " + c.getResponseCode());
                            try (InputStream in = c.getInputStream()) {
                                byte[] buf = new byte[64 * 1024];
                                int n;
                                while ((n = in.read(buf)) > 0) {
                                    out.write(buf, 0, n);
                                    md.update(buf, 0, n);
                                    received += n;
                                    long now = System.currentTimeMillis();
                                    if (now - lastNotify > 500) {
                                        lastNotify = now;
                                        JSObject ev = new JSObject();
                                        ev.put("received", received);
                                        ev.put("total", size);
                                        notifyListeners("progress", ev);
                                    }
                                }
                            }
                        } finally {
                            c.disconnect();
                        }
                    }
                }

                if (size > 0 && received != size) throw new Exception("Taille incorrecte (" + received + " / " + size + ")");
                String got = toHex(md.digest());
                if (!got.equals(sha256)) throw new Exception("Empreinte SHA-256 incorrecte");
                if (!tmp.renameTo(target)) throw new Exception("Enregistrement impossible");

                verifyApk(target, versionCode);
                markReady(versionCode);

                JSObject ret = new JSObject();
                ret.put("ready", true);
                ret.put("versionCode", versionCode);
                call.resolve(ret);
            } catch (Exception e) {
                Log.w(TAG, "Téléchargement refusé", e);
                new File(updatesDir(), "download.tmp").delete();
                saveError(e.getMessage());
                call.reject(e.getMessage() != null ? e.getMessage() : "Téléchargement impossible");
            } finally {
                downloading = false;
            }
        });
    }

    /** Même paquet, version attendue, même signature que l'app installée */
    private void verifyApk(File apk, long expectedVersionCode) throws Exception {
        PackageManager pm = getContext().getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (archive == null) throw new Exception("Fichier APK illisible");
        if (!getContext().getPackageName().equals(archive.packageName)) throw new Exception("Mauvaise application");
        long code = Build.VERSION.SDK_INT >= 28 ? archive.getLongVersionCode() : archive.versionCode;
        if (code != expectedVersionCode) throw new Exception("Numéro de version inattendu");
        PackageInfo installed = pm.getPackageInfo(getContext().getPackageName(), flags);
        if (!signaturesOf(archive).equals(signaturesOf(installed)) || signaturesOf(installed).isEmpty()) {
            throw new Exception("Signature différente de l'application installée");
        }
    }

    @SuppressWarnings("deprecation")
    private static Set<String> signaturesOf(PackageInfo pi) {
        Set<String> out = new HashSet<>();
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= 28 && pi.signingInfo != null) {
            sigs = pi.signingInfo.hasMultipleSigners() ? pi.signingInfo.getApkContentsSigners() : pi.signingInfo.getSigningCertificateHistory();
        } else {
            sigs = pi.signatures;
        }
        if (sigs != null) for (Signature s : sigs) out.add(s.toCharsString());
        return out;
    }

    private static String sha256Of(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        return toHex(md.digest());
    }

    private static String toHex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    private void markReady(long versionCode) {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putLong("readyVersionCode", versionCode).remove("lastError").apply();
    }

    private void saveError(String msg) {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("lastError", msg != null ? msg : "Erreur").apply();
    }

    private void clearError() {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("lastError").apply();
    }

    // ---------- Installation ----------

    /**
     * Installation par l'installateur d'Android (comme un APK ouvert depuis Downloader) :
     * « Mettre à jour ? » → Installer → « Ouvrir ». Il affiche lui-même une éventuelle erreur ;
     * annulé, on revient simplement dans l'appli, qui reste à l'ancienne version.
     */
    @PluginMethod
    public void install(PluginCall call) {
        // Nombre JavaScript : lu en long quel que soit son type transmis (entier ou décimal)
        long versionCode = call.getData().optLong("versionCode", 0L);
        File apk = apkFile(versionCode);
        if (versionCode <= currentVersionCode() || !apk.exists()) {
            call.reject("Aucune mise à jour prête");
            return;
        }
        if (!canInstall()) {
            call.reject("Autorisation « installer des applis » à donner une fois");
            return;
        }
        try {
            verifyApk(apk, versionCode);
            clearError();
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
            @SuppressWarnings("deprecation")
            Intent i = new Intent(Intent.ACTION_INSTALL_PACKAGE)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .putExtra(Intent.EXTRA_RETURN_RESULT, false);
            installerOpen = true;
            if (getActivity() != null) getActivity().startActivity(i);
            else getContext().startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (Exception e) {
            Log.w(TAG, "Installation impossible", e);
            saveError(e.getMessage());
            call.reject(e.getMessage() != null ? e.getMessage() : "Installation impossible");
        }
    }

    private volatile boolean installerOpen = false;

    /** Retour dans l'appli alors que l'installateur était ouvert : installation annulée (réussie, l'appli aurait été remplacée) */
    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (!installerOpen) return;
        installerOpen = false;
        notifyListeners("installerClosed", new JSObject());
    }

    /** Réglage Android « Installer des applis inconnues » pour cette appli (une seule fois) */
    @PluginMethod
    public void openInstallPermission(PluginCall call) {
        Uri self = Uri.parse("package:" + getContext().getPackageName());
        // Certaines télés n'ont pas la page dédiée : on se rabat sur la page la plus proche
        Intent[] pages = Build.VERSION.SDK_INT >= 26
            ? new Intent[] { new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, self), new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES),
                new Intent(Settings.ACTION_SECURITY_SETTINGS), new Intent(Settings.ACTION_SETTINGS) }
            : new Intent[] { new Intent(Settings.ACTION_SECURITY_SETTINGS), new Intent(Settings.ACTION_SETTINGS) };
        for (Intent i : pages) {
            try {
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                call.resolve();
                return;
            } catch (Exception ignored) { /* page absente : la suivante */ }
        }
        call.reject("Réglage introuvable");
    }
}
