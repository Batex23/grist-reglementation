/* Mode hors ligne.
   Le préventionniste consulte le règlement là où il travaille : un sous-sol de parc de stationnement,
   un chantier sans couverture, un déplacement. L'outil doit répondre sans réseau — sinon il n'est
   consultable qu'au bureau, là justement où le papier est à portée de main.

   Stratégie : le réseau d'abord, le cache en secours. Un agent connecté voit donc toujours les textes
   du jour, et celui qui ne l'est pas voit ceux de sa dernière connexion, datés en clair dans l'en-tête.
   Les images et les PDF, eux, ne changent pas : cache d'abord, c'est autant de données épargnées. */

const CACHE = 'reglementation-v1';
const SOCLE = ['./', 'index.html', 'app.js', 'search.js', 'sync.js'];
const DONNEES = ['reglementation', 'applicable', 'synonymes', 'actus', 'version', 'sitesecurite', 'jurisprudence', 'vigie', 'vigie-resume']
  .map((n) => `data/${n}.json`);

/* Immuables une fois chargés : planches, figures, pages de documents, polices. */
const FIGE = /\/(illustrations|documents)\/|fonts\.(googleapis|gstatic)\.com|grist-plugin-api\.js/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SOCLE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function reseauDabord(req) {
  const cache = await caches.open(CACHE);
  try {
    /* GitHub Pages sert chaque fichier avec dix minutes de cache. On force la revalidation : sinon un
       agent qui rouvre l'outil ferait tourner l'ancien code sans le savoir. Le serveur répond 304 si
       rien n'a changé, ce qui ne coûte presque rien. */
    const rep = await fetch(req, { cache: 'no-cache' });
    if (rep && rep.ok) cache.put(req, rep.clone());
    return rep;
  } catch (err) {
    const vu = await cache.match(req, { ignoreSearch: true });
    if (vu) return vu;
    throw err;
  }
}

async function cacheDabord(req) {
  const cache = await caches.open(CACHE);
  const vu = await cache.match(req, { ignoreSearch: true });
  if (vu) return vu;
  const rep = await fetch(req);
  // une réponse opaque (police, script tiers) se met en cache sans qu'on puisse en lire le statut
  if (rep && (rep.ok || rep.type === 'opaque')) cache.put(req, rep.clone());
  return rep;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') return;
  // Grist, Légifrance et les autres appels applicatifs ne passent pas par là
  if (url.origin !== location.origin && !FIGE.test(req.url)) return;
  e.respondWith(FIGE.test(req.url) ? cacheDabord(req) : reseauDabord(req));
});

/* Préparation explicite, déclenchée par l'agent depuis les réglages : on ne télécharge pas
   vingt mégaoctets sur le réseau de quelqu'un sans le lui demander. */
async function preparer(src) {
  const cache = await caches.open(CACHE);
  const liste = [...SOCLE, ...DONNEES, 'illustrations/index.json'];
  let planches = [];
  try {
    const r = await fetch('illustrations/index.json', { cache: 'no-store' });
    const j = await r.json();
    planches = [...new Set((JSON.stringify(j).match(/[\w\-./]+\.(?:png|svg|webp|jpg)/g) || [])
      .map((f) => (f.startsWith('illustrations/') ? f : 'illustrations/' + f)))];
  } catch (err) { /* les planches resteront à charger à la demande */ }
  const tout = [...liste, ...planches];
  let faits = 0, ratés = 0;
  for (const u of tout) {
    try { const rep = await fetch(u, { cache: 'reload' }); if (rep.ok) await cache.put(u, rep.clone()); else ratés++; }
    catch (err) { ratés++; }
    faits++;
    if (src) src.postMessage({ type: 'hors-ligne', fait: faits, total: tout.length, ratés });
  }
  if (src) src.postMessage({ type: 'hors-ligne', fini: true, fait: faits, total: tout.length, ratés });
}

self.addEventListener('message', (e) => {
  if (!e.data) return;
  if (e.data.type === 'preparer') e.waitUntil(preparer(e.source));
  if (e.data.type === 'oublier') {
    e.waitUntil(caches.delete(CACHE).then(() => e.source && e.source.postMessage({ type: 'hors-ligne', vide: true })));
  }
  if (e.data.type === 'etat') {
    e.waitUntil(caches.open(CACHE)
      .then((c) => c.match('data/reglementation.json', { ignoreSearch: true }))
      .then((r) => e.source && e.source.postMessage({ type: 'hors-ligne', pret: !!r })));
  }
});
