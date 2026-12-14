// ==UserScript==
// @name         Albert — pont pour la Réglementation incendie
// @namespace    sdis33.prevention
// @version      1.0.2
// @description  Permet à l'outil de veille réglementaire d'interroger Albert, l'IA de l'État. Le navigateur refuse l'appel direct ; cette extension, elle, en a le droit.
// @author       GPREV SDIS 33
// @match        https://batex23.github.io/grist-reglementation/*
// @connect      albert.api.etalab.gouv.fr
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @downloadURL  https://batex23.github.io/grist-reglementation/albert-pont.user.js
// @updateURL    https://batex23.github.io/grist-reglementation/albert-pont.user.js
// ==/UserScript==

/* Pourquoi ce script existe.

   Albert ne renvoie aucun en-tête CORS : son OPTIONS répond 405. Une page web servie par un autre
   domaine ne peut donc pas l'appeler, et le navigateur bloque avant même que la clé soit lue. Ce
   n'est pas un défaut de configuration, c'est le choix d'Albert — son API est faite pour être
   appelée depuis un serveur.

   Une extension de navigateur, elle, n'est pas soumise à cette règle : GM_xmlhttpRequest sort du
   bac à sable de la page. D'où ce pont.

   Ce qu'il apporte au passage, et qui n'est pas qu'un pis-aller : la clé vit ici, dans le stockage
   de l'extension, et jamais dans la page. Même l'outil ne la voit pas. Il envoie une question et
   reçoit une réponse ; s'il était un jour compromis, il n'aurait rien à livrer. */

(function () {
  'use strict';

  const CANAL = 'albert-pont';
  const BASE = 'https://albert.api.etalab.gouv.fr/v1/chat/completions';

  const lire = (k, d) => { try { return GM_getValue(k, d); } catch (e) { return d; } };
  const ecrire = (k, v) => { try { GM_setValue(k, v); } catch (e) { /* stockage refusé */ } };

  GM_registerMenuCommand('Albert — enregistrer ma clé', () => {
    const actuelle = lire('cle', '');
    const v = prompt(
      "Collez votre clé Albert (elle commence par sk-).\n\n"
      + "Elle reste dans cette extension, sur ce poste. Elle n'est écrite ni dans la page,\n"
      + "ni dans le document Grist, et n'est jamais envoyée ailleurs qu'à Albert.\n\n"
      + 'Laissez vide pour effacer la clé enregistrée.',
      actuelle ? '' : '');
    if (v === null) return;
    ecrire('cle', v.trim());
    alert(v.trim() ? 'Clé enregistrée. Rechargez la page de l\'outil.' : 'Clé effacée.');
  });

  GM_registerMenuCommand('Albert — choisir le modèle', () => {
    const v = prompt(
      'Identifiant du modèle Albert.\n\n'
      + 'gpt-oss-120b — généraliste, pour les questions de fond\n'
      + 'gemma-4-31b-it — plus léger et plus rapide\n'
      + 'ministral-3-8b-instruct-2512 — petit modèle, tâches simples',
      lire('modele', 'gpt-oss-120b'));
    if (v === null) return;
    ecrire('modele', v.trim() || 'gpt-oss-120b');
    alert('Modèle enregistré : ' + lire('modele', ''));
  });

  function repond(id, charge) {
    window.postMessage(Object.assign({ canal: CANAL + '-reponse', id }, charge), '*');
  }

  function demandeAlbert(id, corps) {
    const cle = lire('cle', '');
    if (!cle) {
      repond(id, { ok: false, erreur: "aucune clé enregistrée — menu Tampermonkey, « Albert — enregistrer ma clé »" });
      return;
    }
    corps.model = corps.model || lire('modele', 'gpt-oss-120b');
    /* Si GM_xmlhttpRequest échoue d'emblée — permission refusée, API indisponible dans un cadre —
       il lève au lieu d'appeler onerror. Sans ce filet, l'outil attendrait une réponse qui ne
       viendrait jamais et resterait sur « Rédaction de la réponse… » sans rien dire. */
    try {
    GM_xmlhttpRequest({
      method: 'POST',
      url: BASE,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cle },
      data: JSON.stringify(corps),
      timeout: 75000,
      onload: (r) => {
        if (r.status === 401) { repond(id, { ok: false, erreur: 'clé refusée par Albert (expirée ou révoquée)' }); return; }
        if (r.status === 429) { repond(id, { ok: false, erreur: 'quota Albert atteint, réessayez plus tard' }); return; }
        if (r.status < 200 || r.status >= 300) { repond(id, { ok: false, erreur: 'Albert a répondu ' + r.status }); return; }
        try {
          const d = JSON.parse(r.responseText);
          const t = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
          if (!t) throw new Error('réponse vide');
          repond(id, { ok: true, texte: t, modele: d.model || corps.model });
        } catch (e) {
          repond(id, { ok: false, erreur: 'réponse illisible (' + (e.message || e) + ')' });
        }
      },
      onerror: () => repond(id, { ok: false, erreur: "Albert injoignable depuis ce poste" }),
      ontimeout: () => repond(id, { ok: false, erreur: 'Albert n\'a pas répondu dans le délai' }),
    });
    } catch (e) {
      repond(id, { ok: false, erreur: "le pont n'a pas pu émettre la requête (" + (e && e.message || e) + ')' });
    }
  }

  /* Test de connexion, déclenché depuis les réglages de l'outil. Il n'interroge que la liste des
     modèles : charge minuscule, réponse immédiate. Son seul but est de séparer deux pannes que
     l'attente confond — « le pont ne peut pas émettre » et « Albert met du temps à rédiger ». */
  function teste(id) {
    const cle = lire('cle', '');
    if (!cle) { repond(id, { ok: false, erreur: "aucune clé enregistrée dans l'extension" }); return; }
    const t0 = Date.now();
    try {
      GM_xmlhttpRequest({
        method: 'GET',
        url: 'https://albert.api.etalab.gouv.fr/v1/models',
        headers: { Authorization: 'Bearer ' + cle },
        timeout: 20000,
        onload: (r) => {
          const ms = Date.now() - t0;
          if (r.status === 200) {
            let n = 0;
            try { n = (JSON.parse(r.responseText).data || []).length; } catch (e) { /* peu importe */ }
            repond(id, { ok: true, test: `Albert répond en ${ms} ms, ${n} modèles accessibles. La clé est bonne.` });
          } else if (r.status === 401) repond(id, { ok: false, erreur: 'clé refusée par Albert (expirée ou révoquée)' });
          else repond(id, { ok: false, erreur: `Albert a répondu ${r.status} en ${ms} ms` });
        },
        onerror: (r) => repond(id, { ok: false, erreur: "requête refusée par le navigateur ou le réseau" + (r && r.error ? ' (' + r.error + ')' : '') }),
        ontimeout: () => repond(id, { ok: false, erreur: 'pas de réponse en 20 s — réseau ou proxy' }),
      });
    } catch (e) {
      repond(id, { ok: false, erreur: "le pont n'a pas pu émettre (" + (e && e.message || e) + ')' });
    }
  }

  window.addEventListener('message', (e) => {
    // seule la page elle-même parle au pont : un autre onglet n'a pas accès à cette fenêtre
    if (e.source !== window || !e.data || e.data.canal !== CANAL) return;
    const { id, type, corps } = e.data;
    if (type === 'ping') { repond(id, { ok: true, pret: !!lire('cle', ''), modele: lire('modele', 'gpt-oss-120b') }); return; }
    if (type === 'test') { teste(id); return; }
    if (type === 'chat' && corps && Array.isArray(corps.messages)) demandeAlbert(id, corps);
  });

  // l'outil peut se charger après le script : on signale notre présence sans attendre qu'on nous sonne
  window.postMessage({ canal: CANAL + '-reponse', id: 'annonce', ok: true, pret: !!lire('cle', ''), modele: lire('modele', 'gpt-oss-120b') }, '*');
})();
