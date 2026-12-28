// Prépare et lance scripts/verif-terminal.mts avec les vrais fichiers de l'application (réglages d'essai, aucune base).
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';

const r = await build({
  entryPoints: ['scripts/verif-terminal.mts'], bundle: true, write: false, platform: 'node', format: 'esm', packages: 'external', logLevel: 'error',
  define: { 'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: 'https://essai.test', VITE_SUPABASE_ANON_KEY: 'essai' }) },
});
process.exit(spawnSync(process.execPath, ['--input-type=module', '-'], { input: r.outputFiles[0].text, stdio: ['pipe', 'inherit', 'inherit'] }).status ?? 1);
