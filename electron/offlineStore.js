// File des commandes hors ligne : écriture sûre (jamais de fichier à moitié écrit) et copie de secours.
import fs from 'fs';

const parse = (file) => {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list)) throw new SyntaxError('liste attendue');
  return list;
};

export function createOfflineStore(file) {
  const backup = `${file}.bak`;
  const tmp = `${file}.tmp`;

  // Fichier abîmé : mis de côté (jamais effacé), puis copie de secours.
  // Fichier illisible pour une autre raison (verrouillé, droits) : erreur, pour ne rien écraser.
  const read = () => {
    if (!fs.existsSync(file)) return [];
    try {
      return parse(file);
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      console.error('Commandes hors-ligne : fichier abîmé, copie de secours utilisée', e);
      fs.copyFileSync(file, `${file}.abime-${Date.now()}`);
      let list = [];
      try { if (fs.existsSync(backup)) list = parse(backup); } catch { /* secours illisible aussi */ }
      write(list);
      return list;
    }
  };

  const write = (list) => {
    const text = JSON.stringify(list, null, 2);
    const put = (target) => {
      const fd = fs.openSync(tmp, 'w');
      try { fs.writeFileSync(fd, text, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, target);
    };
    put(file);
    // Même contenu en secours : jamais de ticket déjà envoyé qui ressort
    try { put(backup); } catch (e) { console.error('Copie de secours hors-ligne :', e); }
  };

  return {
    all: read,
    add: (order) => write([...read(), order]),
    remove: (offlineId) => write(read().filter((o) => o?.offline_id !== offlineId)),
  };
}
