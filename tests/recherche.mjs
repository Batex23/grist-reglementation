/* Banc d'essai de la recherche : exécute le vrai moteur (widget/search.js) sur les données publiées
   et mesure, pour une liste de questions de préventionniste, le rang du premier article attendu.

   Usage : node tests/recherche.mjs [--verbeux] [--q "une question"]
*/
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const ICI = path.dirname(url.fileURLToPath(import.meta.url));
const RACINE = path.dirname(ICI);

// search.js s'attache à window : on lui en fournit un
const global_ = globalThis;
global_.window = global_;
const code = fs.readFileSync(path.join(RACINE, 'widget', 'search.js'), 'utf8');
new Function(code)();
const S = global_.RegSearch;

const DONNEES = process.env.REG_JSON || path.join(RACINE, 'data', 'reglementation.json');
const noeuds = JSON.parse(fs.readFileSync(DONNEES, 'utf8'));
// questions associées aux articles (expérience : comble l'écart de vocabulaire entre la question et le texte)
const QA = process.env.QA === '0' ? {} : JSON.parse(fs.readFileSync(process.env.QA || path.join(RACINE, 'data', 'questions.json'), 'utf8'));

// mêmes champs que buildIndex() dans app.js
const parNum = new Map();
const parId = new Map(noeuds.map((n) => [n.Identifiant, n]));
const docs = [];
const lignes = [];
for (const n of noeuds) {
  if (n.Type === 'Texte') continue;
  const parent = parId.get(n.Texte_officiel);
  const aff = n.Type === 'Article' && (n.Domaine === 'DOC' || n.Domaine === 'CIRC')
    ? `${parent ? parent.Numero : ''} §${n.Numero}` : (n.Numero || '');
  docs.push({
    key: n.Identifiant,
    fields: {
      num: n.Type === 'Article' ? `${n.Numero || ''} ${aff}` : '',
      path: (n.Chemin || '').split(' › ').slice(-3).join(' ') + ' ' + (n.Titre || ''),
      body: (n.Texte || '') + ' ' + (n.Version_a_venir || ''),
      qa: (QA[`${n.Domaine}:${S.normNum(n.Numero || '')}`] || []).join(' . '),
      extra: '',
    },
  });
  lignes.push(n);
  if (n.Type === 'Article' && n.Numero) {
    const k = `${n.Domaine}:${S.normNum(n.Numero)}`;
    if (!parNum.has(k)) parNum.set(k, []);
    parNum.get(k).push(lignes.length - 1);
  }
}
const index = new S.Index(docs);

// vecteurs du corpus, pour mesurer aussi la recherche par le sens
const SEM = process.argv.includes('--sem');
let vecs = null, extrait = null;
if (SEM) {
  vecs = lignes.map((n) => {
    if (!n.Vecteur) return null;
    const bin = Buffer.from(n.Vecteur, 'base64');
    if (bin.length !== 384) return null;
    const v = new Float32Array(384); let nn = 0;
    for (let k = 0; k < 384; k++) { const x = (bin[k] << 24) >> 24; v[k] = x; nn += x * x; }
    nn = Math.sqrt(nn) || 1;
    for (let k = 0; k < 384; k++) v[k] /= nn;
    return v;
  });
  const { pipeline, env } = await import(url.pathToFileURL(path.join(RACINE, 'sync', 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs')).href);
  env.allowLocalModels = false;
  extrait = await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8' });
}

/* fusion par rang réciproque : robuste, sans seuil à régler */
function rrf(listes, k = 60) {
  const m = new Map();
  for (const [poids, liste] of listes) {
    liste.forEach((i, r) => m.set(i, (m.get(i) || 0) + poids / (k + r + 1)));
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
}

async function rang(q, attendus) {
  const { terms } = S.buildQuery(q, null);
  const sc = index.score(terms, null);
  let ids = [];
  for (let i = 0; i < sc.length; i++) if (sc[i] > 0) ids.push(i);
  ids.sort((a, b) => sc[b] - sc[a]);
  if (SEM) {
    const r = await extrait(['query: ' + q], { pooling: 'mean', normalize: true });
    const qv = r.data;
    const sem = [];
    for (let i = 0; i < vecs.length; i++) {
      if (!vecs[i]) continue;
      let s2 = 0; for (let k = 0; k < 384; k++) s2 += vecs[i][k] * qv[k];
      sem.push([i, s2]);
    }
    sem.sort((a, b) => b[1] - a[1]);
    const vus = new Set(ids);
    const ajout = sem.slice(0, 300).map((x) => x[0]).filter((i) => !vus.has(i));
    ids = ids.concat(ajout);
  }
  const cibles = new Set();
  for (const a of attendus) for (const i of (parNum.get(a) || [])) cibles.add(i);
  const r = ids.findIndex((i) => cibles.has(i));
  return { rang: r < 0 ? Infinity : r + 1, ids, cibles, sc };
}

const CAS = JSON.parse(fs.readFileSync(path.join(ICI, 'questions.json'), 'utf8'));

const seul = process.argv.includes('--q') ? process.argv[process.argv.indexOf('--q') + 1] : null;
const verbeux = process.argv.includes('--verbeux');
let t1 = 0, t3 = 0, t5 = 0, t10 = 0, rien = 0;
const cas = seul ? [{ q: seul, attendus: [] }] : CAS;
for (const c of cas) {
  const { rang: r, ids } = await rang(c.q, c.attendus);
  if (r === 1) t1++;
  if (r <= 3) t3++;
  if (r <= 5) t5++;
  if (r <= 10) t10++;
  if (r === Infinity) rien++;
  const etat = r === Infinity ? 'ABSENT' : `rang ${r}`;
  console.log(`${String(r === Infinity ? '—' : r).padStart(4)}  ${c.q.slice(0, 68).padEnd(70)} ${c.attendus.join(', ')}`);
  if (verbeux || r > 5) {
    for (const i of ids.slice(0, 5)) {
      const n = lignes[i];
      console.log(`         · ${n.Domaine} ${String(n.Numero || '').padEnd(10)} ${(n.Titre || n.Chemin.split(' › ').slice(-1)[0]).slice(0, 72)}`);
    }
  }
  void etat;
}
if (!seul) {
  const n = cas.length;
  console.log(`\n${n} questions — 1ᵉʳ rang : ${t1} (${Math.round(100 * t1 / n)} %) · top 3 : ${t3} · top 5 : ${t5} · top 10 : ${t10} · jamais trouvé : ${rien}`);
}
