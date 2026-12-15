package com.project1.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import java.io.File;

/**
 * Appli remplacée par sa nouvelle version : fichier téléchargé effacé, état remis à zéro, et appli rouverte
 * là où Android le permet (jusqu'à Android 9 ; ensuite, l'installateur d'Android propose « Ouvrir »).
 */
public class ApkUpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        File[] files = new File(ctx.getFilesDir(), "updates").listFiles();
        if (files != null) for (File f : files) f.delete();
        ctx.getSharedPreferences(ApkUpdaterPlugin.PREFS, Context.MODE_PRIVATE).edit()
            .remove("readyVersionCode").remove("lastError").remove("installing").apply();
        try {
            Intent i = new Intent(ctx, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            ctx.startActivity(i);
        } catch (Exception e) {
            Log.w("ApkUpdater", "Réouverture impossible", e);
        }
    }
}
