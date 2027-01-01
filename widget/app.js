/* Widget Grist — lecture, recherche, commentaires et veille de la réglementation incendie. */
(function () {
  'use strict';
  const S = window.RegSearch;
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = S.esc;

  const DOMAINES = {
    ERP: { label: 'Établissements recevant du public', court: 'ERP' },
    IGH: { label: 'Immeubles de grande hauteur', court: 'IGH' },
    HAB: { label: "Bâtiments d'habitation", court: 'Habitation' },
    CDT: { label: 'Code du travail', court: 'Travail' },
    CCH: { label: 'Code de la construction, produits (réaction et résistance au feu), solutions d\'effet équivalent, DECI, urbanisme', court: 'CCH & textes communs' },
    DOC: { label: 'Doctrine & guides', court: 'Doctrine & guides' },
    CIRC: { label: 'Circulaires et instructions', court: 'Circulaires' },
  };
  const ORDRE_DOM = ['ERP', 'IGH', 'HAB', 'CDT', 'CCH', 'DOC', 'CIRC'];
  const SITESECURITE = { ERP: 'portail-erp.php', IGH: 'portail-igh.php', HAB: 'portail-hab.php', CDT: 'portail-bup.php', CCH: '', CIRC: '' };
  /* documents découpés en fiches (doctrine, circulaires) : numérotation, pages et citations particulières */
  const estDoc = (d) => d === 'DOC' || d === 'CIRC';

  // ------------------------------------------------------------------ état
  const st = {
    inGrist: false, nodes: [], byId: new Map(), byRow: new Map(), pos: new Map(), kids: new Map(),
    refLocal: new Map(), refGlobal: new Map(), refDoc: new Map(), recod: new Map(), comments: [], veille: [], rub: {}, bpBy: new Map(), syn: null, index: null, idxRows: [],
    domOn: new Set(ORDRE_DOM), sf: null, mode: 'search', view: null, active: null, pins: [], expanded: new Set(),
    token: null, sideTab: 'cmt', semOn: false,
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem('regincendie.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('regincendie.' + k, JSON.stringify(v)); } catch (e) { /* stockage indisponible */ } },
  };

  // ------------------------------------------------------------------ utilitaires
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function fmtDate(d) {
    if (!d) return '';
    const x = new Date(d.length === 10 ? d + 'T12:00:00' : d);
    return isNaN(x) ? d : x.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function gDate(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number') return new Date(v * 1000).toISOString().slice(0, 10);
    return String(v).slice(0, 10);
  }
  function gList(v) { return Array.isArray(v) ? (v[0] === 'L' ? v.slice(1) : v) : (v ? [v] : []); }
  function today() { return new Date().toISOString().slice(0, 10); }
  function dispNum(n) {
    if (!n) return '';
    const num = n.num || '';
    if (estDoc(n.dom)) {
      if (n.type === 'Texte') return num;
      const d = st.byId.get(n.legitext);
      return `${d ? d.num + ' ' : ''}§${num.replace(/^p\. /, 'p.')}`;
    }
    if (/^[LRD]\d{3,4}-/.test(num)) return num.replace(/^([LRD])(\d)/, '$1. $2');
    if (/^\d/.test(num)) return 'Art. ' + num;
    return num.replace(/^([A-Z]+)\s?(\d)/, '$1 $2');
  }
  function plainTitle(n) { return n.type === 'Article' ? dispNum(n) : n.titre; }
  function parseJSON(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
  function debounce(fn, ms) { let t; const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; f.cancel = () => clearTimeout(t); return f; }

  /* HTML d'un article, filtré par liste blanche (le contenu vient du document) */
  const OK_TAGS = new Set(['P', 'BR', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH', 'UL', 'OL', 'LI', 'B', 'STRONG', 'I', 'EM', 'SUP', 'SUB', 'U', 'DIV', 'SPAN', 'BLOCKQUOTE', 'PRE', 'IMG']);
  function safeHTML(html, fallbackText, opts) {
    const doc = new DOMParser().parseFromString(
      html ? `<div>${html}</div>`
        : `<div>${(fallbackText || '').split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join('')}</div>`, 'text/html');
    if (!html) { const r0 = doc.body.firstChild; structure(r0, opts); return r0.innerHTML; }
    const walk = (el) => {
      [...el.children].forEach((c) => {
        if (!OK_TAGS.has(c.tagName)) { c.replaceWith(document.createTextNode(c.textContent)); return; }
        [...c.attributes].forEach((a) => {
          if (['colspan', 'rowspan'].includes(a.name)) return;
          // figures des textes officiels (documents/figures) et illustrations des documents, publiées avec le widget
          if (c.tagName === 'IMG' && (a.name === 'alt' || (a.name === 'src' && /^documents\/[\w\-\/.]+$/.test(a.value)))) return;
          if (a.name === 'class' && ['fig', 'figcap'].includes(a.value)) return;
          c.removeAttribute(a.name);
        });
        if (c.tagName === 'IMG') { if (!c.getAttribute('src')) { c.remove(); return; } c.setAttribute('data-zoom', ''); c.setAttribute('loading', 'lazy'); }
        walk(c);
      });
    };
    const root = doc.body.firstChild; walk(root);
    structure(root, opts);
    return root.innerHTML;
  }

  /* Mise en page du texte réglementaire.
     Légifrance livre une suite plate de <p> : le « § 1 », le « a) », le « 1. », le tiret et la phrase
     qui les continue ont tous la même allure. L'œil ne retrouve plus la structure de l'article, qui est
     pourtant ce qu'on y cherche. On la rétablit — marqueur détaché, retrait par niveau, continuation
     alignée sur son alinéa — sans toucher au texte lui-même. */
  const MARQUEURS = [
    { cls: 'par', rx: /^(§\s*\d{1,2}(?:\s*(?:er|bis|ter))?\s*[.)]?)(\s+|$)/i },
    { cls: 'let', rx: /^([a-z]\s*[).])(\s+)/ },
    { cls: 'num', rx: /^(\d{1,2}\s*°(?:\s*[a-z])?\s*[).]?)(\s+)/i },
    // numérotation décimale des instructions techniques et des guides : la profondeur est écrite
    { cls: 'dec', rx: /^(\d{1,2}(?:\.\d{1,2}){1,3}\.?)(\s+)/ },
    { cls: 'num', rx: /^(\d{1,2}\s*[).])(\s+)/ },
    // Légifrance emploie la barre horizontale U+2015 pour ses tirets d'énumération, pas le cadratin
    { cls: 'tir', rx: /^([-‒–—―−•*])(\s+)/ },
  ];

  /* Légifrance livre deux mises en forme selon les textes : un <p> par alinéa, ou un seul bloc où les
     alinéas sont séparés par des <br>. La seconde ne laissait rien à structurer — d'où des articles
     entiers, CO 1 par exemple, qui restaient en bloc. On ramène tout à la première. */
  const BLOCS = new Set(['P', 'UL', 'OL', 'TABLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'FIGURE', 'PRE', 'HR']);
  // une div porteuse de classe est une figure montée par la publication : on n'y touche pas
  const intouchable = (n) => n.nodeType === 1 && (BLOCS.has(n.tagName) || (n.tagName === 'DIV' && n.className));

  /* Découpe une suite de nœuds aux <br>, en laissant les blocs tels quels. */
  function decoupeBr(noeuds) {
    const sortie = document.createDocumentFragment();
    let courant = null;
    const pousse = () => { if (courant && courant.textContent.trim()) sortie.append(courant); courant = null; };
    for (const n of noeuds) {
      if (n.nodeType === 1 && n.tagName === 'BR') { pousse(); continue; }
      if (intouchable(n)) { pousse(); sortie.append(n); continue; }
      if (!courant) courant = document.createElement('p');
      courant.append(n);
    }
    pousse();
    return sortie;
  }

  function aplatir(root) {
    // les div sans classe n'apportent rien ici : on les ouvre pour que leur contenu rejoigne le flux
    for (const el of [...root.querySelectorAll('div')]) if (!el.className) el.replaceWith(...el.childNodes);
    const enfants = [...root.childNodes];
    const melange = enfants.some((n) => (n.nodeType === 1 && n.tagName === 'BR')
      || (n.nodeType === 3 && n.nodeValue.trim()));
    if (melange) root.replaceChildren(decoupeBr(enfants));
    for (const el of [...root.children]) {
      if (el.tagName !== 'P') continue;
      // un retour à la ligne dans un tableau ou une liste n'est pas un alinéa
      if (!el.querySelector('br') || el.querySelector('table,ul,ol')) continue;
      el.replaceWith(decoupeBr([...el.childNodes]));
    }
  }

  function structure(root, opts) {
    aplatir(root);
    const titre = (opts && opts.titre || '').trim();
    const ordre = [];
    /* Le niveau d'un marqueur, c'est son rang d'apparition depuis le dernier §. On ne présume donc
       pas que les a) viennent toujours avant les 1° : certains articles font l'inverse. */
    const niveau = (cls) => {
      if (cls === 'par') { ordre.length = 0; return 0; }
      let i = ordre.indexOf(cls);
      if (i < 0) { ordre.push(cls); i = ordre.length - 1; } else ordre.length = i + 1;
      return Math.min(i + 1, 3);
    };
    let courant = 0, premier = true;
    for (const p of [...root.children]) {
      if (p.tagName === 'BR') { p.remove(); continue; }
      if (p.tagName !== 'P') { premier = false; continue; }
      const txt = (p.textContent || '').trim();
      if (!txt) { p.remove(); continue; }
      /* Première ligne : c'est l'intitulé de l'article, pas un alinéa. Le lecteur le voit déjà
         en tête de fiche dans certaines vues — on l'efface alors au lieu de le répéter. */
      if (premier) {
        premier = false;
        if (titre && txt === titre) { p.remove(); continue; }
        if (txt.length < 110 && !/[.;]$/.test(txt) && !MARQUEURS.some((m) => m.rx.test(txt))) {
          p.className = 'chapo'; continue;
        }
      }
      const n0 = p.firstChild;
      let pose = null;
      if (n0 && n0.nodeType === 3) {
        for (const m of MARQUEURS) {
          const r = m.rx.exec(n0.nodeValue.replace(/^\s+/, ''));
          if (r) { pose = { m, r }; break; }
        }
      }
      if (pose) {
        courant = pose.m.cls === 'dec'
          ? (ordre.length = 0, Math.min(pose.r[1].split('.').filter(Boolean).length, 3))
          : niveau(pose.m.cls);
        p.className = `al lv${courant} mk-${pose.m.cls}`;
        const brut = n0.nodeValue;
        const dec = brut.length - brut.replace(/^\s+/, '').length;
        const b = document.createElement('b');
        b.className = 'mk';
        b.textContent = pose.r[1];
        // la séparation reste dans le texte : sans elle, « § 1. » se collerait au premier mot
        n0.nodeValue = ' ' + brut.slice(dec + pose.r[1].length + pose.r[2].length);
        p.prepend(b);
      } else {
        p.className = `al lv${courant} suite`;
      }
    }
  }

  /* Commentaires : HTML accepté (mise en forme, tableaux, liens, images), nettoyé avant affichage. */
  const CMT_TAGS = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'INS', 'MARK', 'SMALL', 'SUB', 'SUP', 'CODE', 'PRE', 'BLOCKQUOTE', 'H2', 'H3', 'H4', 'H5', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'HR', 'A', 'IMG', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'CAPTION', 'COLGROUP', 'COL', 'SPAN', 'DIV', 'FIGURE', 'FIGCAPTION', 'DETAILS', 'SUMMARY', 'ABBR', 'Q', 'CITE', 'FONT', 'CENTER']);
  const CMT_DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'LINK', 'META', 'BASE', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT', 'FRAME', 'FRAMESET', 'HEAD', 'TITLE']);
  const isHTML = (t) => /<\/?[a-z][a-z0-9]*\b[^>]*>|&[a-z]+;|&#\d+;/i.test(t || '');
  function cleanStyle(v) {
    return (v || '').split(';').map((d) => d.trim()).filter((d) => {
      const m = d.match(/^([a-z-]+)\s*:\s*(.+)$/i);
      return m && /^(color|background(-color)?|font-(weight|style|size)|text-(align|decoration)|border(-[a-z]+)*|padding(-[a-z]+)?|margin(-[a-z]+)?|width|vertical-align|white-space)$/i.test(m[1]) && !/url\(|expression|javascript:|@import|position/i.test(m[2]);
    }).join(';');
  }
  function cmtHTML(texte) {
    if (!isHTML(texte)) return `<div class="txt">${esc(texte)}</div>`;
    const doc = new DOMParser().parseFromString(`<div>${texte}</div>`, 'text/html');
    const walk = (el) => {
      [...el.children].forEach((c) => {
        if (CMT_DROP.has(c.tagName)) { c.remove(); return; }
        if (!CMT_TAGS.has(c.tagName)) { walk(c); c.replaceWith(...c.childNodes); return; }
        [...c.attributes].forEach((a) => {
          const k = a.name.toLowerCase(), v = a.value.trim();
          if (k === 'href' && c.tagName === 'A' && /^(https?:|mailto:|#)/i.test(v)) return;
          // les schémas publiés avec le widget sont servis en relatif : on les accepte, eux seuls
          if (k === 'src' && c.tagName === 'IMG' && /^(https:|data:image\/(png|jpe?g|gif|webp|svg\+xml);|(?:schemas|illustrations)\/[\w.-]+$)/i.test(v)) return;
          if (['alt', 'title', 'colspan', 'rowspan', 'width', 'height', 'align', 'color', 'open'].includes(k) && !/javascript:/i.test(v)) return;
          if (k === 'style') { const cs = cleanStyle(v); if (cs) { c.setAttribute('style', cs); return; } }
          c.removeAttribute(a.name);
        });
        if (c.tagName === 'A') { c.setAttribute('target', '_blank'); c.setAttribute('rel', 'noopener noreferrer'); }
        if (c.tagName === 'IMG') { c.setAttribute('loading', 'lazy'); c.setAttribute('data-zoom', ''); }
        walk(c);
      });
    };
    const root = doc.body.firstChild; walk(root);
    return `<div class="txt rich">${root.innerHTML}</div>`;
  }
  const cmtPlain = (t) => (isHTML(t) ? (new DOMParser().parseFromString(t, 'text/html').body.textContent || '') : (t || '')).replace(/\s+/g, ' ').trim();

  // ------------------------------------------------------------------ chargement des données
  function colsToRows(t) {
    const keys = Object.keys(t); const n = (t.id || []).length; const out = [];
    for (let i = 0; i < n; i++) { const r = {}; for (const k of keys) r[k] = t[k][i]; out.push(r); }
    return out;
  }

  // ------------------------------------------------------------------ agents (fiche du personnel, comme GPREV Connect)
  const AGENTS = {
    table: 'Personnel_du_GPREV', identite: 'Identite',
    email: ['mail', 'Mail', 'Email', 'email', 'E_mail', 'Courriel'],
    photo: ['Photo', 'URL_Avatar', 'Avatar', 'Photo_Agent', 'Photo_agent', 'Image'],
    prenom: ['Prenom', 'Prénom', 'Pr_nom'], nom: ['NOM', 'Nom', 'nom'], grade: ['Grade', 'grade'],
  };
  const normEmail = (v) => String(v || '').trim().toLowerCase();
  function refId(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v || null;
    if (Array.isArray(v)) return v[0] === 'R' ? +v[2] || null : (typeof v[0] === 'number' ? v[0] : null);
    return /^\d+$/.test(String(v)) ? +v : null;
  }
  async function loadAgents() {
    st.agents = new Map(); st.agentByEmail = new Map(); st.me = null;
    let rows;
    try { rows = await st.ad.fetch(AGENTS.table); } catch (e) { return; }
    if (!rows.length) return;
    const pick = (list, keys) => list.find((c) => keys.includes(c));
    const cols = Object.keys(rows[0]);
    const ce = pick(AGENTS.email, cols), cp = pick(AGENTS.photo, cols), cpr = pick(AGENTS.prenom, cols), cn = pick(AGENTS.nom, cols), cg = pick(AGENTS.grade, cols);
    for (const r of rows) {
      const a = {
        id: r.id, prenom: String((cpr && r[cpr]) || '').trim(), nom: String((cn && r[cn]) || '').trim(), grade: String((cg && r[cg]) || '').trim(),
        email: ce ? normEmail(r[ce]) : '', photo: cp ? r[cp] : null,
      };
      st.agents.set(a.id, a);
      if (a.email) st.agentByEmail.set(a.email, a);
    }
    if (st.inGrist) { try { await token(); } catch (e) { /* photos en pièce jointe indisponibles */ } }
    // agent connecté : la table Identite de GPREV ne montre à chacun que sa propre ligne
    try {
      const idr = await st.ad.fetch(AGENTS.identite);
      if (idr.length === 1) {
        const r = idr[0];
        const em = normEmail(r[pick(AGENTS.email, Object.keys(r))]);
        st.me = st.agents.get(refId(r.Personnel)) || st.agentByEmail.get(em) || null;
      }
    } catch (e) { /* pas de table Identite : l'auteur sera reconnu après publication */ }
  }
  const agentName = (a) => (a ? `${a.grade} ${a.prenom} ${a.nom}`.replace(/\s+/g, ' ').trim() : '');
  function agentOf(c) { return (c.agentId && st.agents && st.agents.get(c.agentId)) || (c.email && st.agentByEmail && st.agentByEmail.get(c.email)) || null; }
  function photoUrl(a) {
    if (!a || a.photo == null || a.photo === '') return null;
    const v = a.photo;
    const ids = Array.isArray(v) ? (v[0] === 'L' ? v.slice(1) : v).filter((x) => typeof x === 'number') : typeof v === 'number' ? [v] : [];
    if (ids.length) return st.token ? `${st.token.baseUrl}/attachments/${ids[0]}/download?auth=${encodeURIComponent(st.token.token)}` : null;
    const s = String(v).trim();
    const drive = s.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]{20,})/);
    if (drive) return `https://drive.google.com/thumbnail?id=${drive[1]}&sz=w200`;
    return /^(https?:\/\/|data:image\/)/i.test(s) ? s : null;
  }
  const AV_COLORS = ['#4f46e5', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#16a34a', '#0891b2', '#2563eb', '#9333ea', '#0d9488'];
  /* Avatar : photo de l'agent, sinon ses initiales sur une couleur stable */
  function avatar(a, fallbackName, size = 34) {
    const nom = a ? `${a.prenom} ${a.nom}` : (fallbackName || '?');
    const parts = nom.trim().split(/\s+/).filter(Boolean);
    const ini = a ? ((a.prenom[0] || '') + (a.nom[0] || '')).toUpperCase() : ((parts[0] || '?')[0] + ((parts[1] || '')[0] || '')).toUpperCase();
    let h = 0; for (const ch of nom) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const url = photoUrl(a);
    return `<span class="av" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px;background:${AV_COLORS[h % AV_COLORS.length]}" aria-hidden="true">${esc(ini || '?')}${url ? `<img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>`;
  }
  const authorName = (c) => agentName(agentOf(c)) || c.auteur || 'Agent';

  async function fetchAll() {
    await loadAgents();
    const get = async (name) => { try { return await st.ad.fetch(name); } catch (e) { console.warn(name, e); return []; } };
    const opt = async (name) => { try { return await st.ad.fetch(name); } catch (e) { return null; } };
    const [reg, com, vei, syn, par, sch, pra, avi] = await Promise.all([get('REG_Articles'), get('REG_Commentaires'), get('REG_Veille'), get('REG_Synonymes'), get('REG_Parametres'), opt('REG_Schemas'), opt('REG_Pratiques'), opt('REG_Avis')]);
    st.params = Object.fromEntries(par.map((p) => [p.Cle, p.Valeur]));
    return { reg, com, vei, syn, sch, pra, avi };
  }

  function ingest(data) {
    st.erpNum = null;
    const nodes = data.reg.filter((r) => r.Identifiant).map((r) => ({
      row: r.id, id: r.Identifiant, parent: r.Parent || '', type: r.Type, dom: r.Domaine || 'ERP', num: r.Numero || '',
      titre: r.Titre || '', chemin: r.Chemin || '', niveau: r.Niveau || 0, ordre: r.Ordre || 0, texte: r.Texte || '',
      html: r.Texte_HTML || '', nota: r.Nota || '', etat: r.Etat || '', depuis: gDate(r.En_vigueur_depuis), fin: gDate(r.Fin_de_vigueur),
      hist: parseJSON(r.Historique, []), fut: r.Version_a_venir || '', futHtml: r.Version_a_venir_HTML || '', futDate: gDate(r.Date_a_venir),
      futPar: parseJSON(r.A_venir_par, []), legitext: r.Texte_officiel || '', lien: r.Lien_Legifrance || '',
      tags: gList(r.Mots_cles), vec: r.Vecteur || '', derniere: gDate(r.Derniere_modif_texte), pages: r.Pages || '',
      questions: r.Questions || '', questionsAgents: r.Questions_agents || '',
    })).filter((n) => n.etat !== 'ABROGE');
    /* Les états viennent de Légifrance au moment de la dernière synchronisation : au passage d'une
       échéance, ils sont en retard d'une journée au mieux, et d'autant plus que le document n'a pas
       été rouvert. On les recale sur la date du jour, parce qu'un article affiché « en vigueur » le
       lendemain de son abrogation donne une réponse fausse à quelqu'un qui instruit un dossier.
       La grande échéance en vue est le 1er janvier 2027 : les dégagements du code du travail
       (R. 4216) laissent la place aux bâtiments à usage professionnel du CCH (R. 144). */
    const auj = new Date().toISOString().slice(0, 10);
    for (const n of nodes) {
      // on garde l'article abrogé sous les yeux : un dossier déposé avant l'échéance s'instruit
      // encore avec lui. On le signale, on ne l'escamote pas.
      if (n.fin && n.fin <= auj) n.perime = true;
      if (n.etat === 'A_VENIR' && n.futDate && n.futDate <= auj) {
        // l'article est entré en vigueur : sa version à venir est devenue son texte
        n.texte = n.fut || n.texte; n.html = n.futHtml || n.html;
        n.depuis = n.depuis || n.futDate;
        n.etat = 'VIGUEUR'; n.fut = ''; n.futHtml = ''; n.futDate = null;
      } else if (n.futDate && n.futDate <= auj && n.fut) {
        n.texte = n.fut; n.html = n.futHtml || '';
        n.depuis = n.futDate; n.fut = ''; n.futHtml = ''; n.futDate = null;
      }
    }
    nodes.forEach((n) => { if (!Array.isArray(n.hist)) n.hist = []; });
    nodes.sort((a, b) => a.ordre - b.ordre);
    st.textesModif = null;
    st.nodes = nodes; st.byId.clear(); st.byRow.clear(); st.pos.clear(); st.kids.clear(); st.refLocal.clear(); st.refGlobal.clear(); st.refDoc.clear();
    nodes.forEach((n, i) => {
      st.byId.set(n.id, n); st.byRow.set(n.row, n); st.pos.set(n.id, i);
      if (!st.kids.has(n.parent)) st.kids.set(n.parent, []);
      st.kids.get(n.parent).push(n);
      if (n.type === 'Article' && n.num && !estDoc(n.dom)) {
        const k = S.normNum(n.num);
        st.refLocal.set(n.legitext + '|' + k, n);
        if (!st.refGlobal.has(k)) st.refGlobal.set(k, []);
        st.refGlobal.get(k).push(n);
      }
      /* Les instructions techniques et les guides sont cités partout dans le règlement (« IT 246 »,
         « l'instruction technique n° 263 »). Ils n'étaient atteignables par aucun renvoi : le texte
         les nommait sans y conduire. */
      if (n.type === 'Texte' && estDoc(n.dom) && n.num) st.refDoc.set(S.normNum(n.num), n);
    });
    // nombre d'articles par section
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i]; n.count = n.type === 'Article' ? 1 : (n.count || 0);
      const p = st.byId.get(n.parent); if (p) p.count = (p.count || 0) + n.count;
    }
    ingestComments(data.com);
    ingestPratiques(data.pra, 'bp');
    ingestPratiques(data.avi, 'ccs');
    buildCitations();
    st.veille = data.vei.map((v) => ({
      row: v.id, date: gDate(v.Date), dom: v.Domaine || 'Divers', nature: v.Nature || '', titre: v.Titre || '', art: v.Article || 0,
      ancien: v.Ancien_texte || '', nouveau: v.Nouveau_texte || '', source: v.Source || '', lien: v.Lien || '', effet: gDate(v.Date_effet),
      statut: v.Statut || 'À lire', analyse: v.Analyse || '',
    })).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.row - a.row);
    st.syn = new S.Synonyms(data.syn.filter((s) => s.Terme));
    buildIndex();
  }

  /* Renvois doctrine → règlement : les articles cités par chaque fiche (« Article M 2 »),
     pour afficher sur l'article « Commenté dans : Guide M §1.4 ». */
  function buildCitations() {
    st.citedBy = new Map();
    for (const n of st.nodes) {
      if (!estDoc(n.dom) || n.type !== 'Article' || !n.texte) continue;
      const vus = new Set();
      REF_RX.lastIndex = 0;
      let m;
      while ((m = REF_RX.exec(n.texte))) {
        const t = resolveRef(m, n);
        if (!t || estDoc(t.dom) || vus.has(t.id)) continue;
        vus.add(t.id);
        if (!st.citedBy.has(t.id)) st.citedBy.set(t.id, []);
        st.citedBy.get(t.id).push(n);
      }
    }
  }

  /* Doctrine : adresse d'un PDF / d'une image de page, relative au widget */
  const docSlug = (n) => (n.legitext || '').replace(/^DOC:/, '');
  const pageRange = (n) => { const m = (n.pages || '').match(/^(\d+)(?:-(\d+))?/); return m ? [+m[1], +(m[2] || m[1])] : null; };
  const pagesLabel = (n) => { const r = pageRange(n); return r ? (r[1] > r[0] ? `p. ${r[0]} à ${r[1]}` : `p. ${r[0]}`) : ''; };
  const fmtMois = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) : '');

  function ingestComments(com) {
    st.comments = com.filter((c) => c.Article).map((c) => ({
      row: c.id, art: c.Article, type: c.Type || '', texte: c.Texte || '', images: gList(c.Images).concat(jsonList(c.Images_data)), auteur: c.Auteur || '',
      email: normEmail(c.Auteur_email), agentId: refId(c.Agent),
      date: typeof c.Cree_le === 'number' ? new Date(c.Cree_le * 1000).toISOString() : (c.Cree_le || ''),
    })).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    st.cmtBy = new Map();
    for (const c of st.comments) { if (!st.cmtBy.has(c.art)) st.cmtBy.set(c.art, []); st.cmtBy.get(c.art).push(c); }
  }

  function buildIndex() {
    const docs = []; st.idxRows = [];
    for (const n of st.nodes) {
      if (n.type === 'Texte') continue;
      const cm = (st.cmtBy.get(n.row) || []).map((c) => cmtPlain(c.texte)).join(' ');
      const bp = pratiquesOf(n).map((p) => bpPlain(p)).join(' ');
      docs.push({
        key: n.id, vec: n.vec,
        fields: { num: n.type === 'Article' ? n.num + ' ' + dispNum(n) : '', path: (n.chemin.split(' › ').slice(-3).join(' ')) + ' ' + n.titre, body: (n.texte || '') + ' ' + (n.fut || ''), qa: (n.questions || '') + ' . ' + (n.questionsAgents || ''), extra: n.tags.join(' ') + ' ' + cm + ' ' + bp },
      });
      st.idxRows.push(n);
    }
    st.index = new S.Index(docs);
    st.idxDocs = docs;
    st.idxPos = new Map(st.idxRows.map((n, i) => [n.id, i]));
    if (S.Semantic.state === 'ready') S.Semantic.load(docs);
  }

  // ------------------------------------------------------------------ écriture dans Grist
  async function act(actions) {
    try { await st.ad.apply(actions); return true; } catch (e) { console.error(e); toast("Échec de l'enregistrement : " + (e.message || e)); return false; }
  }
  async function token() {
    if (!st.inGrist) return null;
    if (!st.token || st.token.exp < Date.now() + 30000) {
      const t = await grist.docApi.getAccessToken({ readOnly: false });
      st.token = { ...t, exp: Date.now() + (t.ttlMsecs || 300000) };
    }
    return st.token;
  }
  async function attUrl(id) {
    if (!st.inGrist || (typeof id === 'string' && id.startsWith('data:'))) return id; // URL locale (démo) ou image intégrée
    const t = await token();
    return `${t.baseUrl}/attachments/${id}/download?auth=${t.token}`;
  }
  async function shrink(file) {
    if (!/^image\/(jpeg|png|webp)/.test(file.type)) return file;
    const img = await createImageBitmap(file).catch(() => null);
    if (!img) return file;
    const max = 1800, k = Math.min(1, max / Math.max(img.width, img.height));
    if (k === 1 && file.size < 900000) return file;
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  }
  /* Image → data URL compressée, stockée dans une colonne texte : évite l'envoi REST des pièces jointes,
     refusé par le serveur Grist depuis l'origine du widget (CORS). */
  async function toDataURL(file, max = 1400) {
    const img = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const jpg = c.toDataURL('image/jpeg', 0.84); const png = c.toDataURL('image/png');
    return png.length < jpg.length ? png : jpg;
  }
  async function ensureCol(table, col) {
    const cols = await st.ad.columns(table);
    if (!cols.has(col)) await st.ad.apply([['AddColumn', table, col, { type: 'Text', isFormula: false }]]);
  }
  const jsonList = (v) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } };
  async function upload(files) {
    if (!st.inGrist) return files.map((f) => URL.createObjectURL(f));
    const t = await token(); const fd = new FormData();
    for (const f of files) fd.append('upload', await shrink(f), f.name);
    const r = await fetch(`${t.baseUrl}/attachments?auth=${t.token}`, { method: 'POST', body: fd });
    if (!r.ok) throw new Error('envoi des images refusé (' + r.status + ')');
    return r.json();
  }

  // ------------------------------------------------------------------ références croisées
  const REF_RX = /\b(?:([LRD])\.?\s?(\d{3,4}(?:-\d+){1,2})|(CTS|REF|ITGH|GHTC|GH|CO|GN|GE|AM|AS|CH|CF|DF|EC|EL|GC|GZ|MS|PE|PO|EA|PA|SG|PS|GA|OA|EF|SA|PX|[JLMNOPRSTUVWXY])\s?(\d{1,3})(?:\s?(bis|ter))?|(articles?)\s+(\d{1,3})(?:\s?(bis|ter))?|(?:[Ii]nstructions?\s+techniques?\s+(?:n[°o]\s*)?|IT\s?(?:n[°o]\s*)?)(\d{3}))\b/g;

  /* Le texte dont relève un nœud : l'arrêté, le guide ou l'instruction technique qui le contient. */
  function texteDe(n) {
    let cur = n, garde = 0;
    while (cur && cur.type !== 'Texte' && garde++ < 20) cur = st.byId.get(cur.parent);
    return cur && cur.type === 'Texte' ? cur : null;
  }

  function resolveRef(m, ctx) {
    let key;
    // un renvoi vers le document qu'on est en train de lire n'aide personne
    if (m[9]) { const d = st.refDoc.get('IT' + m[9]); return d && d !== texteDe(ctx) ? d : null; }
    if (m[1]) key = m[1].toUpperCase() + m[2];
    else if (m[3]) key = m[3].toUpperCase() + m[4] + (m[5] ? m[5].toUpperCase() : '');
    else key = m[7] + (m[8] ? m[8].toUpperCase() : '');
    // une fiche de bonnes pratiques n'appartient à aucun texte : elle n'a pas de contexte local
    const local = ctx && st.refLocal.get(ctx.legitext + '|' + key);
    if (local && local !== ctx) return local;
    if (m[6]) return null; // « article 12 » ne se résout que dans le même texte
    const g = st.refGlobal.get(key);
    if (g && g.length) { const same = ctx && g.find((x) => x.dom === ctx.dom); return same || g.find((x) => x.dom === 'ERP') || g[0]; }
    /* Le CCH a été recodifié en juillet 2021 : R. 123-45 est devenu R. 143-38. Les documents du
       service écrits avant cette date citent tous l'ancienne numérotation, et ces renvois-là ne
       menaient nulle part. On suit la table de correspondance jusqu'à l'article en vigueur. */
    const r = st.recod.get(key);
    if (r) {
      const g2 = st.refGlobal.get(S.normNum(r.vers));
      if (g2 && g2.length) return Object.assign(Object.create(g2[0]), { recodDe: key, recodVers: r.vers, recodObjet: r.objet });
    }
    return null;
  }

  function linkify(container, ctx) {
    const tw = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const todo = [];
    while (tw.nextNode()) todo.push(tw.currentNode);
    for (const tn of todo) {
      const s = tn.nodeValue; REF_RX.lastIndex = 0;
      let m, last = 0, frag = null;
      while ((m = REF_RX.exec(s))) {
        const target = resolveRef(m, ctx);
        if (!target || target === ctx) continue;
        frag = frag || document.createDocumentFragment();
        frag.append(s.slice(last, m.index));
        const b = document.createElement('button');
        b.className = target.recodVers ? 'ref recod' : 'ref'; b.type = 'button'; b.textContent = m[0]; b.dataset.ref = target.id;
        if (target.recodVers) b.title = `Recodifié en ${target.recodVers} — ${target.recodObjet}`;
        b.setAttribute('aria-label', `${m[0]} : aperçu de l'article`);
        frag.append(b); last = m.index + m[0].length;
      }
      if (frag) { frag.append(s.slice(last)); tn.replaceWith(frag); }
    }
    valeurs(container);
  }

  /* Les valeurs opposables : ce qu'on vient vérifier dans un article et qu'on relit trois fois pour
     être sûr de l'avoir bien lu. Une quantité suivie de son unité, un degré de résistance au feu, un
     classement de réaction. Rien d'autre : surligner les verbes d'obligation reviendrait à tout
     surligner, et un texte entièrement gras ne se lit pas mieux qu'un texte entièrement maigre.
     Passe après les renvois, pour ne pas découper « CO 38 » en morceaux. */
  /* Deux familles d'unités, parce qu'elles ne se comportent pas pareil devant un nombre écrit en
     toutes lettres. « huit mètres » est une valeur ; « un dégagement » est un article indéfini, et
     le mettre en gras barbouillerait la moitié du règlement. Les objets comptés ne s'éclairent donc
     qu'à partir de deux, ou derrière un chiffre. */
  const MESURES = 'unités? de passage|mètres? carrés?|mètres? cubes?|centimètres?|millimètres?|kilomètres?|kilogrammes?|minutes?|secondes?|mètres?|heures?|litres?|années?|personnes?|occupants?|places?|mois|jours?|m²|m2|m³|m3|mm|cm|km|ha|kVA|kW|kg|lux|dB|bars?|°C|ans?|lits?|UP|mn|min|m|h|t|l|g|%|W|V|A';
  const OBJETS = 'compartiments?|dégagements?|escaliers?|secteurs?|sorties?|issues?|niveaux?|étages?|portes?|blocs?-portes?|cages?';
  const NOMBRE = '\\d{1,4}(?:[  ]\\d{3})*(?:[.,]\\d+)?|[½¼¾]';
  const LETTRES = '(?:deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingt|trente|quarante|cinquante|soixante|cent|mille)(?:[-\\s](?:et[-\\s])?(?:une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingt|cents?|mille)){0,3}';
  const VAL_RX = new RegExp(
    '(?:'
    + `(?:${NOMBRE})\\s?(?:à|et)\\s?(?:${NOMBRE})\\s?(?:${MESURES}|${OBJETS})(?![a-zà-ÿ])`
    + `|(?:${NOMBRE})\\s?(?:${MESURES}|${OBJETS})(?![a-zà-ÿ])`
    + `|\\b(?:${LETTRES})\\s(?:${MESURES}|${OBJETS})(?![a-zà-ÿ])`
    + `|\\bune?\\s(?:${MESURES})(?![a-zà-ÿ])`
    + '|\\b(?:CF|PF|SF)\\s?(?:\\d{1,3}(?:\\s?[½¼¾])?|[½¼¾])(?:\\s?(?:h|heures?|mn|min))?\\b'
    + '|\\b(?:REI|EI|RE)\\s?\\d{2,3}\\b'
    + '|\\bM\\s?[0-4]\\b'
    + '|\\b[A-F]2?\\s?-?\\s?s[0-3]\\s?,?\\s?d[0-2]\\b'
    + '|\\b\\d{1,2}(?:e|ème|ère|re)\\s(?:catégorie|groupe|famille|classe)\\b'
    + ')', 'gi');

  function valeurs(container) {
    const tw = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('.ref,.mk,b,strong,a,mark,.val')
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const todo = [];
    while (tw.nextNode()) todo.push(tw.currentNode);
    for (const tn of todo) {
      const s = tn.nodeValue; VAL_RX.lastIndex = 0;
      let m, last = 0, frag = null;
      while ((m = VAL_RX.exec(s))) {
        frag = frag || document.createDocumentFragment();
        frag.append(s.slice(last, m.index));
        const b = document.createElement('b');
        b.className = 'val'; b.textContent = m[0];
        frag.append(b); last = m.index + m[0].length;
      }
      if (frag) { frag.append(s.slice(last)); tn.replaceWith(frag); }
    }
  }

  // ------------------------------------------------------------------ popover d'aperçu
  const pop = $('#pop');
  let popT, popHide;
  function showPop(btn) {
    const n = st.byId.get(btn.dataset.ref); if (!n) return;
    pop.className = 'pop show dom-' + n.dom;
    pop.innerHTML = `<header><button class="plate" style="position:static;width:auto;font-size:18px;padding:4px 8px" data-open="${n.id}">${esc(dispNum(n))}</button>
      <span style="display:flex;gap:4px"><button class="btn ghost" data-pin="${n.id}">Épingler</button><button class="btn" data-open="${n.id}">Lire ici</button></span></header>
      <div class="where">${esc(n.chemin.split(' › ').slice(-2).join(' › '))}</div>
      <div class="legal">${n.type === 'Texte'
        ? `<p class="chapo">${esc(n.titre)}</p>${n.count ? `<p class="suite">${n.count} article${n.count > 1 ? 's' : ''}.</p>` : ''}`
        : safeHTML(n.html, n.texte || n.fut)}</div>`;
    linkify($('.legal', pop), n);
    const r = btn.getBoundingClientRect(); const W = pop.offsetWidth, H = Math.min(pop.offsetHeight, 420);
    let x = Math.min(Math.max(12, r.left), innerWidth - W - 12);
    let y = r.bottom + 8; if (y + H > innerHeight - 10) y = Math.max(10, r.top - H - 8);
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
  }
  function hidePop() { pop.className = 'pop'; }
  document.addEventListener('mouseover', (e) => {
    const b = e.target.closest('.ref');
    if (b) { clearTimeout(popHide); clearTimeout(popT); popT = setTimeout(() => showPop(b), 220); }
    else if (e.target.closest('#pop')) clearTimeout(popHide);
  });
  document.addEventListener('mouseout', (e) => {
    if (e.target.closest('.ref') || e.target.closest('#pop')) { clearTimeout(popT); popHide = setTimeout(hidePop, 350); }
  });
  document.addEventListener('focusin', (e) => { const b = e.target.closest('.ref'); if (b) showPop(b); });

  // ------------------------------------------------------------------ navigation
  function go(view, push = true) {
    st.view = view;
    if (push) { try { history.pushState(view, ''); } catch (e) { /* iframe sans historique */ } }
    hidePop();
    $('#tree').classList.remove('open');
    $('#btnVeille').setAttribute('aria-current', view.v === 'veille' ? 'page' : 'false');
    $('#btnAppl').setAttribute('aria-current', view.v === 'appl' ? 'page' : 'false');
    // la recherche est la première chose qu'on fait en arrivant : sur l'accueil, elle prend
    // toute la largeur sous le titre plutôt que de se tasser dans la barre
    document.body.dataset.vue = view.v;
    if (view.v === 'home') renderHome();
    else if (view.v === 'board') renderBoard(view.dom);
    else if (view.v === 'read') renderRead(view.id, view.focus);
    else if (view.v === 'search') renderSearch(view.q);
    else if (view.v === 'ask') renderAsk(view.q);
    else if (view.v === 'veille') renderVeille();
    else if (view.v === 'planches') renderPlanches(view.q);
    else if (view.v === 'appl') renderAppl();
    else if (view.v === 'juris') renderJuris(view.q, view.sec, view.focus);
    else if (view.v === 'vigie') renderVigie();
    else if (view.v === 'bp') renderBP(view.r || 'bp', view.theme, view.f);
    else if (view.v === 'bpf') renderBPFiche(view.r || 'bp', view.row);
    renderTree();
  }
  window.addEventListener('popstate', (e) => { if (e.state) go(e.state, false); });

  function openNode(id, opts = {}) {
    const n = st.byId.get(id); if (!n) return;
    if (n.type === 'Article') {
      const sec = st.byId.get(n.parent) || n;
      go({ v: 'read', id: sec.id, focus: n.id });
    } else go({ v: 'read', id: n.id, focus: opts.focus });
  }

  function ancestors(n) {
    const out = []; let p = st.byId.get(n.parent);
    while (p) { out.unshift(p); p = st.byId.get(p.parent); }
    return out;
  }
  function descendants(n) {
    const i = st.pos.get(n.id); const out = [];
    for (let j = i + 1; j < st.nodes.length; j++) {
      const x = st.nodes[j];
      if (x.legitext !== n.legitext || (n.type !== 'Texte' && x.niveau <= n.niveau)) break;
      out.push(x);
    }
    return out;
  }

  // ------------------------------------------------------------------ plan par codes
  const ERP_TXT = 'LEGITEXT000020303557';
  const ERP_GROUPES = [
    ['Dispositions communes', [['GN', 'Dispositions communes à tous les ERP']]],
    ['Dispositions générales', [['GE', 'Généralités et contrôle'], ['CO', 'Construction'], ['AM', 'Aménagements, décoration, mobilier'], ['DF', 'Désenfumage'],
      ['CH', 'Chauffage, ventilation, climatisation'], ['GZ', 'Gaz et hydrocarbures liquéfiés'], ['EL', 'Installations électriques'], ['EC', 'Éclairage'],
      ['AS', 'Ascenseurs, escaliers mécaniques'], ['GC', 'Grandes cuisines'], ['MS', 'Moyens de secours']]],
    ["Types d'établissements", [['J', 'Personnes âgées, handicapées'], ['L', 'Salles de réunion, spectacles'], ['M', 'Magasins, centres commerciaux'],
      ['N', 'Restaurants, débits de boissons'], ['O', 'Hôtels, hébergement'], ['P', 'Salles de danse et de jeux'], ['R', 'Enseignement, colonies'],
      ['S', 'Bibliothèques, archives'], ['T', 'Salles d’expositions'], ['U', 'Établissements de soins'], ['V', 'Établissements de culte'],
      ['W', 'Administrations, banques, bureaux'], ['X', 'Établissements sportifs couverts'], ['Y', 'Musées']]],
    ['5e catégorie', [['PE', 'Dispositions générales'], ['PO', 'Hôtels'], ['PU', 'Établissements de soins'], ['PX', 'Établissements sportifs']]],
    ['Établissements spéciaux', [['PA', 'Plein air'], ['CTS', 'Chapiteaux, tentes, structures'], ['SG', 'Structures gonflables'], ['OA', 'Hôtels-restaurants d’altitude'],
      ['REF', 'Refuges de montagne'], ['PS', 'Parcs de stationnement couverts'], ['GA', 'Gares'], ['EF', 'Établissements flottants']]],
  ];
  const prefixOf = (n) => ((n.num || '').match(/^([A-Z]+)\s?\d/) || [])[1] || '';
  const firstInt = (n) => +(((n.num || '').match(/\d+/) || [0])[0]);

  /* Tuiles de navigation d'une réglementation : [{groupe, tuiles:[{code, label, node, arts, de, a, fut, ss}]}] */
  function buildPlans() {
    st.plans = {}; st.tileOf = new Map();
    const lca = (arts) => {
      const chains = arts.map((a) => ancestors(a));
      let out = null;
      for (let i = 0; ; i++) {
        const x = chains[0][i]; if (!x || chains.some((c) => c[i] !== x)) break;
        out = x;
      }
      return out;
    };
    const stat = (arts) => {
      const nums = arts.map(firstInt).filter(Boolean);
      return { arts: arts.length, de: nums.length ? Math.min(...nums) : 0, a: nums.length ? Math.max(...nums) : 0, fut: arts.filter((x) => x.futDate).length };
    };
    // ERP : par codes, comme le règlement et SiteSecurite
    const byCode = new Map();
    for (const n of st.nodes) if (n.type === 'Article' && n.legitext === ERP_TXT) { const p = prefixOf(n); if (p) { if (!byCode.has(p)) byCode.set(p, []); byCode.get(p).push(n); } }
    const erp = ERP_GROUPES.map(([groupe, codes]) => ({
      groupe, tuiles: codes.map(([code, label]) => {
        const arts = byCode.get(code) || [];
        const node = arts.length ? lca(arts) : null;
        const t = { code, label, node: node && node.id, ...stat(arts), ss: ssChapter(code) };
        if (node) st.tileOf.set(node.id, t);
        return t;
      }),
    }));
    const cchErp = st.byId.get('LEGITEXT000006074096#ERP');
    if (cchErp) {
      const t = { code: 'CCH', label: 'Code de la construction (R. 143)', node: cchErp.id, ...stat(descendants(cchErp).filter((x) => x.type === 'Article')), ss: null };
      st.tileOf.set(cchErp.id, t);
      erp.push({ groupe: 'Code de la construction', tuiles: [t] });
    }
    /* textes satellites (arrêtés et décrets annexes, Légifrance) : une tuile par texte, regroupées en fin de réglementation */
    const satellites = (dom) => {
      const txts = st.nodes.filter((n) => n.type === 'Texte' && n.dom === dom && n.chemin === 'Textes satellites');
      txts.sort((a, b) => (a.titre.match(/\b(1[89]\d\d|20\d\d)\b/) || [0])[0] - (b.titre.match(/\b(1[89]\d\d|20\d\d)\b/) || [0])[0]);
      const tuiles = txts.map((txt) => {
        const arts = descendants(txt).filter((x) => x.type === 'Article');
        const m = txt.titre.match(/^(Arrêté|Décret)[^,]*? du (\d+)(?:er)? (\S+) (\d{4})/);
        const code = m ? `${m[1] === 'Décret' ? 'Décret' : 'Arrêté'} ${m[4]}` : '§';
        let label = txt.titre.replace(/^(Arrêté|Décret)[^,]*? du \d+(?:er)? \S+ \d{4}\s*/, '')
          .replace(/^(relatif|relative|relatifs)\s+(à la |à l'|au |aux |à )/i, '').replace(/^(portant |fixant |précisant |pris en application )/i, '');
        label = label.charAt(0).toUpperCase() + label.slice(1);
        if (label.length > 110) label = label.slice(0, 105).replace(/\s+\S*$/, '') + ' …';
        const t = { code, label, node: txt.id, ...stat(arts), ss: null, range: [m ? `${m[2]} ${m[3]} ${m[4]}` : '', `${arts.length} article${arts.length > 1 ? 's' : ''}`].filter(Boolean).join(' · '), doc: true };
        st.tileOf.set(txt.id, t);
        return t;
      });
      return tuiles.length ? [{ groupe: 'Textes satellites', tuiles }] : [];
    };
    erp.push(...satellites('ERP'));
    st.plans.ERP = erp;
    // Doctrine & guides : une tuile par document, groupées par catégorie
    const docs = st.nodes.filter((n) => n.type === 'Texte' && n.dom === 'DOC');
    const cats = [...new Set(docs.map((d) => d.chemin || 'Autres documents'))];
    st.plans.DOC = cats.map((c) => ({
      groupe: c, tuiles: docs.filter((d) => (d.chemin || 'Autres documents') === c).map((d) => {
        const arts = descendants(d).filter((x) => x.type === 'Article');
        const t = { code: d.num || '§', label: d.titre, node: d.id, arts: arts.length, de: 0, a: 0, fut: 0, ss: null,
          range: [fmtMois(d.depuis), `${arts.length} fiche${arts.length > 1 ? 's' : ''}`].filter(Boolean).join(' · '), doc: true };
        st.tileOf.set(d.id, t);
        return t;
      }),
    }));
    /* Circulaires et instructions : une tuile par circulaire, groupées par thème, la plus récente d'abord.
       Le thème vient du champ Chemin calculé à la moisson (sync/circulaires.py). */
    const circs = st.nodes.filter((n) => n.type === 'Texte' && n.dom === 'CIRC');
    const themes = [...new Set(circs.map((d) => d.chemin || 'Autres textes'))]
      .sort((a, b) => (a === 'Autres textes') - (b === 'Autres textes') || a.localeCompare(b, 'fr'));
    st.plans.CIRC = themes.map((c) => ({
      groupe: c,
      tuiles: circs.filter((d) => (d.chemin || 'Autres textes') === c)
        .sort((a, b) => (b.depuis || '').localeCompare(a.depuis || ''))
        .map((d) => {
          const arts = descendants(d).filter((x) => x.type === 'Article');
          const fiches = arts.filter((x) => x.num !== 'Fiche').length;
          let label = d.titre.replace(/\s*\(texte non paru au Journal officiel\)\s*/i, '');
          if (label.length > 160) label = label.slice(0, 155).replace(/\s+\S*$/, '') + ' …';
          const t = { code: d.num || 'Circ.', label, node: d.id, arts: arts.length, de: 0, a: 0, fut: 0, ss: null,
            range: [fmtDate(d.depuis), fiches ? `${fiches} fiche${fiches > 1 ? 's' : ''}` : 'texte à venir'].filter(Boolean).join(' · '),
            doc: true, abroge: d.etat === 'ABROGE' };
          st.tileOf.set(d.id, t);
          return t;
        }),
    }));
    // autres réglementations : chapitres du texte, en sautant les niveaux à un seul enfant
    const secsOf = (x) => (st.kids.get(x.id) || []).filter((k) => k.type === 'Section');
    const deep = (x) => { for (;;) { const k = st.kids.get(x.id) || []; const sc = k.filter((y) => y.type === 'Section'); if (sc.length === 1 && !k.some((y) => y.type === 'Article')) x = sc[0]; else return x; } };
    const tile = (sec, txt) => {
      const arts = (sec === txt ? descendants(txt) : [sec, ...descendants(sec)]).filter((x) => x.type === 'Article');
      const p = arts.length ? prefixOf(arts[0]) : '';
      const codeArt = arts.length && (arts[0].num || '').match(/^([LR])(\d{3,4})-/);
      const cls = sec.titre.match(/:\s*(GH ?[A-Z]{1,2}|GHTC|ITGH)\s*:\s*(.*)$/);
      const m = sec.titre.match(/^(titre|chapitre|section|sous-section|livre)\s+([ivxlcdm]+|\d+)(?:er)?\b\s*:?\s*(.*)$/i);
      let code = m ? m[2].toUpperCase() : (p || '§');
      let label = (m ? m[3] : sec.titre).replace(/\.$/, '') || sec.titre;
      if (cls) { code = cls[1].replace(/\s/g, ' '); label = cls[2]; }
      else if (codeArt) code = `${codeArt[1]}. ${codeArt[2]}`;
      const t = { code, label, node: sec.id, ...stat(arts), prefix: codeArt ? '' : p, ss: p ? ssChapter(p) : null };
      if (codeArt) t.range = arts.length > 1 ? `${dispNum(arts[0])} à ${dispNum(arts[arts.length - 1])}` : dispNum(arts[0]);
      st.tileOf.set(sec.id, t);
      return t;
    };
    /* dans un groupe, des tuiles au même code (« R. 4216 ») prennent leur premier numéro d'article */
    const distinct = (tuiles) => {
      const n = new Map(); tuiles.forEach((t) => n.set(t.code, (n.get(t.code) || 0) + 1));
      tuiles.forEach((t) => { if (n.get(t.code) > 1 && t.range) { const a = st.byId.get(t.node); const first = [a, ...descendants(a)].find((x) => x.type === 'Article'); if (first) t.code = first.num.replace(/^[LR]/, ''); } });
      return tuiles;
    };
    for (const dom of ORDRE_DOM) {
      if (dom === 'ERP' || estDoc(dom)) continue;
      const groupes = [];
      for (const txt of st.nodes.filter((n) => n.type === 'Texte' && n.dom === dom && n.chemin !== 'Textes satellites')) {
        let top = txt;
        while (secsOf(top).length === 1) top = secsOf(top)[0];
        const court = txt.titre.replace(/ portant .*| relatif .*| pris pour .*/i, '').replace(/^Code de la construction et de l'habitation — .*/, 'Code de la construction et de l\'habitation');
        const secs = secsOf(top);
        if (!secs.length) { groupes.push({ groupe: court, tuiles: [tile(txt, txt)] }); continue; }
        if (secs.length >= 5) { groupes.push({ groupe: court, tuiles: secs.map((x) => tile(deep(x), txt)) }); continue; }
        const seuls = [];
        for (const sec0 of secs) {
          const sec = deep(sec0);
          const sub = secsOf(sec).map(deep);
          if (sub.length > 1) groupes.push({ groupe: secs.length > 1 && /^partie/i.test(sec0.titre) ? `${court} — ${sec0.titre.toLowerCase()}` : sec.titre, tuiles: sub.map((x) => tile(x, txt)) });
          else seuls.push(tile(sec, txt));
        }
        if (seuls.length) groupes.push({ groupe: court, tuiles: seuls });
      }
      groupes.forEach((g) => distinct(g.tuiles));
      st.plans[dom] = groupes.concat(satellites(dom));
    }
  }

  /* Liens SiteSecurite (plan des pages, sans contenu) */
  function ssChapter(code) { const c = st.ss && st.ss.chapitres && st.ss.chapitres[code]; return c ? c.url : null; }
  function ssPortal(dom) { return (st.ss && st.ss.portails && st.ss.portails[dom]) || 'https://sitesecurite.com/' + (SITESECURITE[dom] || ''); }
  function ssLink(n) {
    const p = prefixOf(n), k = firstInt(n);
    const pages = st.ss && st.ss.erp && st.ss.erp[p];
    if (pages) { const r = pages.find((x) => x.de <= k && k <= x.a); if (r) return { url: r.url, label: r.libelle }; }
    if (ssChapter(p)) return { url: ssChapter(p), label: p };
    return { url: ssPortal(n.dom), label: null };
  }
  /* Tuile (chapitre/code) qui contient un nœud */
  function tileFor(n) {
    if (!n) return null;
    if (st.tileOf.has(n.id)) return st.tileOf.get(n.id);
    for (const a of ancestors(n).reverse()) if (st.tileOf.has(a.id)) return st.tileOf.get(a.id);
    return null;
  }
  const HINT_BOARD = {
    DOC: 'Guides et doctrines découpés en fiches : cliquez un document pour lire ses fiches à la suite. Les articles cités dans les fiches s’ouvrent au survol, et chaque article du règlement indique les fiches qui le commentent.',
    CIRC: 'Toutes les circulaires et instructions « sécurité incendie » encore en vigueur publiées par l’État, reprises de la base publique des circulaires (DILA / Légifrance) avec leur texte intégral : la recherche globale les fouille au même titre que les règlements. Elles sont classées par thème, la plus récente en tête de chaque thème.',
  };
  const rangeTxt = (t) => t.range || (t.de ? `${t.prefix || (/^[A-Z]+$/.test(t.code) && t.code !== 'CCH' ? t.code : 'Art.')} ${t.de}${t.a !== t.de ? ' à ' + t.a : ''}` : '');

  // ------------------------------------------------------------------ tableau des codes
  function renderBoard(dom) {
    setSide(false);
    const plan = st.plans[dom] || [];
    $('#read').className = 'pane readpane dom-' + dom;
    $('#read').innerHTML = `<div class="board">
      <div class="boardhead"><h1>${esc(DOMAINES[dom].label)}</h1>
      ${estDoc(dom) ? '' : `<a class="sslink" href="${esc(ssPortal(dom))}" target="_blank" rel="noopener">Portail ${esc(DOMAINES[dom].court)} sur SiteSecurite ↗</a>`}</div>
      <p class="hint">${HINT_BOARD[dom] || `Cliquez un ${dom === 'ERP' ? 'code' : 'chapitre'} pour lire tous ses articles à la suite. Raccourci : tapez ${dom === 'ERP' ? '« CO », « L » ou « CO 15 »' : 'un numéro d’article'} dans la recherche puis Entrée.`}</p>
      ${plan.map((g) => `<section class="bgroup"><h2>${esc(g.groupe)}<small>${g.tuiles.length}</small></h2><div class="tiles${estDoc(dom) ? ' docs' : ''}">${g.tuiles.map((t) => tileHTML(t, dom)).join('')}</div></section>`).join('')}
      ${dom === 'DOC' ? '<p class="hint addoc">Pour ajouter un guide ou une doctrine : déposez le PDF dans le dossier <b>documents</b> du dépôt GitHub (et, si vous le souhaitez, une ligne dans <b>documents/catalogue.json</b> pour son code, sa catégorie et sa date). Il apparaîtra ici après la publication, découpé en fiches.</p>' : ''}
    </div>`;
    $('#read').scrollTop = 0;
  }
  function tileHTML(t, dom) {
    const open = t.node ? `data-open="${t.node}"` : (t.ss ? `data-href="${esc(t.ss)}"` : 'disabled');
    return `<button class="tile dom-${dom}${t.abroge ? ' abroge' : ''}" ${open} title="${esc(t.label)}">
      <span class="tcode${t.code.length > 3 ? ' long' : ''}">${esc(t.code)}</span>
      <span class="tlabel">${esc(t.label)}</span>
      <span class="tmeta">${t.node ? `${esc(rangeTxt(t))}${t.fut ? ` · <b class="tfut">${t.fut} à venir</b>` : ''}` : 'Sur SiteSecurite ↗'}</span></button>`;
  }

  /* Barre des codes, toujours visible pendant la lecture */
  function railHTML(dom, current) {
    const plan = st.plans[dom] || []; if (!plan.length || dom === 'CIRC') return '';
    return `<nav class="rail" aria-label="Accès rapide aux chapitres"><button class="rhome" data-board="${dom}" title="Tous les ${dom === 'ERP' ? 'codes' : 'chapitres'}">▦</button>${plan.map((g) =>
      `<span class="rg" title="${esc(g.groupe)}"></span>` + g.tuiles.filter((t) => t.node).map((t) => `<button class="rp${current && current.node === t.node ? ' on' : ''}" data-open="${t.node}" title="${esc(t.code + ' — ' + t.label)}">${esc(t.code)}</button>`).join('')).join('')}</nav>`;
  }

  /* En-tête de chapitre : sommaire en tuiles + grille des numéros + accès SiteSecurite */
  function chapHeadHTML(n, t) {
    const secs = (st.kids.get(n.id) || []).filter((x) => x.type === 'Section');
    const arts = [n, ...descendants(n)].filter((x) => x.type === 'Article');
    const isDoc = estDoc(n.dom);
    const pref = isDoc ? '' : t.prefix || (/^[A-Z]+$/.test(t.code) ? t.code : '');
    const ssPages = pref && st.ss && st.ss.erp ? st.ss.erp[pref] || [] : [];
    const toc = secs.map((sec) => {
      const a = [sec, ...descendants(sec)].filter((x) => x.type === 'Article');
      const nums = a.map(firstInt).filter(Boolean);
      const lo = Math.min(...nums), hi = Math.max(...nums);
      const pages = ssPages.filter((p) => p.de <= hi && p.a >= lo);
      const rng = isDoc ? (a.length ? `§${a[0].num}${a.length > 1 ? '–' + a[a.length - 1].num : ''}` : '') : (a.length ? (pref ? pref + ' ' : '') + lo + (hi !== lo ? '–' + hi : '') : '');
      return `<div class="tocitem"><button data-gosec="${sec.id}"><span class="trange">${esc(rng)}</span>${esc(sec.titre.replace(/^(section|sous-section|chapitre)\s+[^:]*:\s*/i, ''))}</button>${pages.length === 1 ? `<a href="${esc(pages[0].url)}" target="_blank" rel="noopener" class="ssmini" title="Ouvrir ${esc(pages[0].libelle)} sur SiteSecurite">SS ↗</a>` : ''}</div>`;
    }).join('');
    return `<header class="chap">
      <div class="chaptop"><span class="bigplate">${esc(t.code)}</span>
        <div class="chaptitle"><h1>${esc(t.label)}</h1>
          <p class="hint">${isDoc ? esc([n.nota, fmtMois(n.depuis)].filter(Boolean).join(' · ')) + ` · ${arts.length} fiche${arts.length > 1 ? 's' : ''}` : `${esc(n.titre)} · ${arts.length} article${arts.length > 1 ? 's' : ''}`}${t.fut ? ` · <b class="tfut">${t.fut} modifié${t.fut > 1 ? 's' : ''} prochainement</b>` : ''}</p>
          <div class="chapacts">
            ${t.ss ? `<a class="btn ghost" href="${esc(t.ss)}" target="_blank" rel="noopener">Ouvrir ${esc(t.code)} sur SiteSecurite ↗</a>` : ''}
            ${n.lien ? `<a class="btn ghost" href="${esc(n.lien)}" target="_blank" rel="noopener">${!isDoc || /^https?:/.test(n.lien) ? 'Légifrance ↗' : 'Ouvrir le PDF ↗'}</a>` : ''}
            <label class="goto">Aller à ${isDoc ? 'la fiche' : pref ? esc(pref) : 'l’article'} <input id="gotoNum" inputmode="decimal" placeholder="n°" aria-label="Numéro"></label>
          </div></div></div>
      ${toc ? `<div class="toc">${toc}</div>` : ''}
      <div class="numgrid big">${arts.map((a) => `<button data-goart="${a.id}" class="${a.futDate ? 'chg' : ''}" title="${esc(dispNum(a))}${a.futDate ? ' — modifié le ' + fmtDate(a.futDate) : ''}">${esc(isDoc ? a.num : dispNum(a).replace(/^Art\. /, ''))}</button>`).join('')}</div>
    </header>`;
  }

  function scrollToItem(id, isSection) {
    if (!readCtx) return;
    const i = readCtx.items.findIndex((x) => x.id === id);
    if (i < 0) { openNode(id); return; }
    if (i >= readCtx.shown) renderMore(i + 25);
    const el = document.getElementById((isSection ? 's-' : 'a-') + id);
    if (!el) return;
    st.pinActive = Date.now() + 1200;
    el.scrollIntoView({ block: 'start' });
    if (!isSection) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); setActive(st.byId.get(id)); }
    else { const first = readCtx.items.slice(i).find((x) => x.type === 'Article'); if (first) setActive(first); }
  }

  // ------------------------------------------------------------------ arbre
  const chev = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m9 6 6 6-6 6"/></svg>';
  function renderTree() {
    const sel = st.view && st.view.v === 'read' ? st.byId.get(st.view.id) : null;
    if (sel) { ancestors(sel).forEach((a) => st.expanded.add(a.id)); }
    const texts = st.nodes.filter((n) => n.type === 'Texte');
    let h = '';
    for (const d of ORDRE_DOM) {
      if (!st.domOn.has(d)) continue;
      const tx = texts.filter((t) => t.dom === d); if (!tx.length) continue;
      const cur = tileFor(sel);
      h += `<div class="dom-${d}"><button class="tdom" data-board="${d}"><span class="bar"></span>${esc(DOMAINES[d].label)}</button>`;
      for (const g of st.plans[d] || []) {
        // les circulaires sont trop nombreuses pour le sommaire : les plus récentes du thème, puis un renvoi au tableau
        const vis = d === 'CIRC' && g.tuiles.length > 6
          ? (cur && g.tuiles.some((t) => t.node === cur.node) ? g.tuiles : g.tuiles.slice(0, 5)) : g.tuiles;
        h += `<div class="tgroup">${esc(g.groupe)}</div><ul class="codelist">`;
        for (const t of vis) {
          h += `<li><button class="ci${cur && cur.node === t.node && t.node ? ' sel' : ''}" ${t.node ? `data-open="${t.node}"` : (t.ss ? `data-href="${esc(t.ss)}"` : 'disabled')}><span class="cc${t.code.length > 4 ? ' long' : ''}">${esc(t.code)}</span><span class="cl">${esc(t.label)}</span><span class="cnt">${t.node ? t.arts : '↗'}</span></button></li>`;
        }
        if (vis.length < g.tuiles.length) h += `<li><button class="ci more" data-board="${d}"><span class="cl">+ ${g.tuiles.length - vis.length} autres circulaires</span></button></li>`;
        h += '</ul>';
      }
      if (d !== 'CIRC') {
        h += `<details class="plan"${sel && sel.dom === d && !cur ? ' open' : ''}><summary>${estDoc(d) ? 'Plan détaillé des documents' : 'Plan officiel des textes'}</summary><ul class="tree" role="tree">`;
        for (const t of tx) h += treeItem(t, sel);
        h += '</ul></details>';
      }
      h += '</div>';
    }
    $('#tree').innerHTML = h || '<p class="empty">Aucune réglementation sélectionnée.</p>';
    const s = $('#tree .ci.sel') || $('#tree .tn.sel') || (st.view && st.view.v === 'board' && $(`#tree [data-board="${st.view.dom}"]`));
    if (s) s.scrollIntoView({ block: st.view && st.view.v === 'board' ? 'start' : 'nearest' });
  }
  function treeItem(n, sel) {
    const kids = (st.kids.get(n.id) || []);
    const secs = kids.filter((k) => k.type !== 'Article');
    const arts = kids.filter((k) => k.type === 'Article');
    const open = st.expanded.has(n.id);
    const lbl = n.type === 'Texte' ? n.titre.replace(/ portant .*| relatif .*| pris pour .*/i, '') : n.titre;
    let h = `<li><div class="tn${sel && sel.id === n.id ? ' sel' : ''}" aria-expanded="${open}">
      ${secs.length || arts.length ? `<button class="tw" data-tog="${n.id}" aria-label="${open ? 'Replier' : 'Déplier'}">${chev}</button>` : '<span style="width:20px;flex:none"></span>'}
      <button class="tl" data-open="${n.id}" title="${esc(n.titre)}">${esc(lbl)}<span class="cnt">${n.count || 0}</span></button></div>`;
    if (open) {
      if (arts.length) h += `<div class="numgrid">${arts.map((a) => `<button data-open="${a.id}" class="${a.futDate ? 'chg' : ''}" title="${esc(dispNum(a))}${a.futDate ? ' — modifié le ' + fmtDate(a.futDate) : ''}">${esc(dispNum(a).replace('Art. ', ''))}</button>`).join('')}</div>`;
      if (secs.length) h += `<ul class="tree" role="group">${secs.map((k) => treeItem(k, sel)).join('')}</ul>`;
    }
    return h + '</li>';
  }

  // ------------------------------------------------------------------ accueil
  /* ---- Accueil -------------------------------------------------------------------------
     L'accueil présentait dix tuiles de même poids, quatre colonnes de listes et trois outils :
     tout y était, donc rien ne s'y voyait. Il est désormais hiérarchisé sur l'usage réel —
     chercher un article, consulter Vigie PREV — et non sur l'inventaire de ce que contient
     l'outil. Ce qui n'est pas au premier plan n'est pas supprimé : les autres domaines sont à
     un clic, replié par défaut mais toujours là, parce qu'on en a besoin sans prévenir.
  */
  const TUILES_MAJ = ['ERP', 'VIGIE', 'bp', 'APPL'];

  function signDom(d, arts) {
    const a = arts.filter((n) => n.dom === d); if (!a.length) return '';
    const auj = new Date().toISOString().slice(0, 10);
    const last = a.reduce((m, n) => (n.depuis && n.depuis <= auj && n.depuis > m ? n.depuis : m), '');
    const nf = a.filter((n) => n.futDate).length;
    if (estDoc(d)) {
      const nd = st.nodes.filter((n) => n.type === 'Texte' && n.dom === d).length;
      const themes = new Set(st.nodes.filter((n) => n.type === 'Texte' && n.dom === d).map((n) => n.chemin));
      return d === 'DOC'
        ? `<button class="sign dom-DOC long" data-board="DOC"><b>Doctrine</b><span>Guides pratiques et doctrines</span>
          <small>${nd} document${nd > 1 ? 's' : ''} · ${a.length} fiches · reliées aux articles cités</small></button>`
        : `<button class="sign dom-CIRC long" data-board="CIRC"><b>Circulaires</b><span>Circulaires et instructions de l’État</span>
          <small>${nd} circulaire${nd > 1 ? 's' : ''} · ${themes.size} thèmes · texte intégral cherchable</small></button>`;
    }
    const court = DOMAINES[d].court;
    return `<button class="sign dom-${d}${court.length > 4 ? ' long' : ''}" data-board="${d}"><b>${esc(court)}</b>
      <span>${esc(DOMAINES[d].label)}</span>
      <small>${a.length.toLocaleString('fr-FR')} articles · dernière modification ${fmtDate(last)}${nf ? ` · ${nf} à venir` : ''}</small></button>`;
  }

  function signVigie() {
    if (!st.vres) return '';
    return `<button class="sign dom-VIGIE long" data-vigie="1"><b>Vigie PREV</b><span>Décisions de justice · France</span>
      <small>${st.vres.total.toLocaleString('fr-FR')} décisions depuis ${new Date(st.vres.depuis).getFullYear()} · ★ ${st.vres.locaux} en Gironde${st.vres.mois ? ` · ${st.vres.mois} ce mois-ci` : ''}</small></button>`;
  }

  function signRub(r) {
    const R = RUBS[r], L = rub(r);
    if (!L.liste.length && !L.a) return '';
    const n = L.rows.length, th = new Set(L.rows.map((p) => p.theme)).size;
    const rl = L.liste.filter((p) => p.statut === 'À relire').length;
    return `<button class="sign dom-${R.dom} long" data-bp-board="${r}"><b>${esc(R.tuile)}</b><span>${esc(R.sous)}</span>
      <small>${n} ${n > 1 ? R.unites : R.unite} · ${th} thème${th > 1 ? 's' : ''}${rl ? ` · ${rl} à relire` : ''} · rattaché aux articles</small></button>`;
  }

  function signAppl() {
    if (!st.appl) return '';
    return `<button class="sign dom-APPL long" data-appl="1"><b>Applicable</b><span>Ce qui s’applique à un établissement</span>
      <small>effectif, dégagements, extraction par type et catégorie</small></button>`;
  }

  function renderHome() {
    setSide(false);
    const arts = st.nodes.filter((n) => n.type === 'Article' && st.domOn.has(n.dom));
    const fut = arts.filter((n) => n.futDate).sort((a, b) => a.futDate.localeCompare(b.futDate));
    // Les articles venus du Journal officiel portent la date de prise d'effet 2999-01-01 quand
    // ils modifient un autre texte : ils trustaient « modifiés récemment » en se présentant
    // comme les plus récents de tout le fond. Une date postérieure à aujourd'hui n'est pas une
    // entrée en vigueur passée.
    const auj = new Date().toISOString().slice(0, 10);
    const rec = arts.filter((n) => n.depuis && n.depuis <= auj && !estDoc(n.dom))
      .sort((a, b) => b.depuis.localeCompare(a.depuis)).slice(0, 10);
    const lastCm = st.comments.slice(0, 8);
    const domsOn = ORDRE_DOM.filter((d) => st.domOn.has(d));

    const maj = [
      domsOn.includes('ERP') ? signDom('ERP', arts) : '',
      signVigie(),
      signRub('bp'),
      signAppl(),
    ].filter(Boolean).join('');
    // tout ce qui n'est pas au premier plan reste atteignable, pas supprimé
    const autres = domsOn.filter((d) => d !== 'ERP').map((d) => signDom(d, arts)).filter(Boolean).join('');
    const nAutres = domsOn.filter((d) => d !== 'ERP').reduce((t, d) => t + arts.filter((n) => n.dom === d).length, 0);
    const ccs = rub('ccs');

    // « Chapitre 1er : Le service de sécurité incendie » trois fois de suite ne dit rien : la
    // dernière branche du chemin est la section, pas le texte. On nomme le texte.
    const li = (n, sub) => `<li class="dom-${n.dom}"><button data-open="${n.id}"><span class="mini">${esc(dispNum(n).replace('Art. ', ''))}</span><span>${esc(titreCourt(n.chemin.split(' › ')[0]))}<span class="sub">${sub}</span></span></button></li>`;
    const vloc = st.vres && st.vres.derniers_locaux.length
      ? `<section><h2>★ Vigie PREV — en Gironde</h2><ul class="list">${st.vres.derniers_locaux.map((d) => `<li class="dom-VIGIE"><button data-vgoid="${esc(d.id)}"><span class="mini">${esc(d.id.split('-')[0].replace(/\d+$/, ''))}</span><span>${esc(d.com || 'Gironde')} · ${esc(d.jn)} · ${esc(fmtDate(d.d))}<span class="sub">${esc(d.a ? (d.a.length > 140 ? d.a.slice(0, 140).replace(/\s\S*$/, '') + '…' : d.a) : (d.th.filter((x) => x !== 'Autre').join(' · ') || 'Prévention ERP'))}</span></span></button></li>`).join('')}</ul></section>`
      : '';

    $('#read').innerHTML = `<div class="home">
      <h1>Réglementation sécurité incendie</h1>
      <p class="lead">Le texte officiel, et sous chaque article ce que le groupement en sait : la doctrine, les avis de la CCS, la jurisprudence, les schémas, les commentaires des collègues${st.params && st.params.base_legifrance ? `. À jour au ${fmtDate(st.params.base_legifrance)}` : ''}.</p>
      <div class="signs prim">${maj}</div>

      <nav class="acces2" aria-label="Autres accès">
        ${autres ? `<details class="plus"><summary><span>Autres domaines</span><small>${nAutres.toLocaleString('fr-FR')} articles · IGH, habitation, travail, CCH, doctrine, circulaires</small></summary>
          <div class="signs">${autres}</div></details>` : ''}
        ${ccs.liste.length || ccs.a ? `<button class="plusbtn" data-bp-board="ccs"><span>${esc(RUBS.ccs.tuile)}</span><small>${ccs.rows.length} ${ccs.rows.length > 1 ? RUBS.ccs.unites : RUBS.ccs.unite} · doctrine nationale</small></button>` : ''}
      </nav>

      <div class="cols">
        <section><h2>Modifiés récemment</h2><ul class="list">${rec.map((n) => li(n, 'En vigueur depuis le ' + fmtDate(n.depuis))).join('')}</ul></section>
        <section><h2>Derniers commentaires</h2>${lastCm.length ? `<ul class="list">${lastCm.map((c) => { const n = st.byRow.get(c.art); return n ? li(n, `<span class="hwho">${avatar(agentOf(c), c.auteur, 20)}<b>${esc(authorName(c))}</b></span> ${esc(cmtPlain(c.texte).slice(0, 90))}`) : ''; }).join('')}</ul>` : '<p class="hint">Aucun commentaire pour l’instant. Ouvrez un article et ajoutez le premier.</p>'}</section>
      </div>

      ${fut.length || vloc ? `<details class="plus wide"><summary><span>À surveiller</span><small>${fut.length ? `${fut.length} article${fut.length > 1 ? 's' : ''} dont la rédaction change` : ''}${fut.length && vloc ? ' · ' : ''}${vloc ? 'décisions en Gironde' : ''}</small></summary>
        <div class="cols">
          ${fut.length ? `<section><h2>Changements à venir</h2><ul class="list">${fut.slice(0, 12).map((n) => li(n, 'Nouvelle rédaction au ' + fmtDate(n.futDate))).join('')}</ul></section>` : ''}
          ${vloc}
        </div></details>` : ''}

      <nav class="tools" aria-label="Outils">
        ${st.illus && st.illus.length ? `<button class="tool" data-planches="1"><b>Schémas</b><span>${st.illus.length} planches illustrées</span></button>` : ''}
        <button class="tool" data-juris="1"><b>Jurisprudence ERP</b><span>décisions par thème</span></button>
      </nav></div>`;
    $('#read').scrollTop = 0;
  }

  // ------------------------------------------------------------------ planches illustrées (publiées avec le widget)
  function illusKey(dom, num) { return dom + ':' + String(num || '').replace(/\s+/g, ' ').trim().toUpperCase(); }
  function loadIllus(cat) {
    if (cat) st.illusBase = cat.fiches || [];
    st.illus = (st.illusBase || []).concat(st.userIllus || []);
    st.illusBy = new Map();
    for (const f of st.illus) for (const a of f.articles) {
      if (!st.illusBy.has(a)) st.illusBy.set(a, []);
      st.illusBy.get(a).push(f);
    }
  }
  function illusOf(n) { return (st.illusBy && n && n.type === 'Article' && st.illusBy.get(illusKey(n.dom, n.num))) || []; }
  function illusSrc(f) { return f.src || 'illustrations/' + f.image; }
  /* Articles saisis à la main (« CO 38, CO 36 ; GH 7 ») → clés DOM:NUM des articles trouvés */
  function parseArts(txt) {
    const out = []; const bad = [];
    for (const tok of String(txt || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)) {
      REF_RX.lastIndex = 0; const m = REF_RX.exec(tok);
      let n = null;
      if (m) {
        const key = m[1] ? m[1] + m[2] : m[3] ? m[3] + m[4] + (m[5] ? m[5].toUpperCase() : '') : '';
        const g = key && st.refGlobal.get(key);
        if (g && g.length) n = g.find((x) => x.dom === 'ERP') || g[0];
      }
      if (n) { const k = illusKey(n.dom, n.num); if (!out.includes(k)) out.push(k); } else bad.push(tok);
    }
    return { keys: out, bad };
  }
  // ------------------------------------------------------------------ bonnes pratiques du GPREV
  /* Les fiches sont écrites en Markdown : c'est le format le plus simple à relire et à corriger
     dans Grist. Rendu : Markdown → HTML → même assainissement que les commentaires → renvois
     cliquables vers les articles cités. Une fiche n'est pas rangée dans un dossier : elle est
     accrochée aux articles qu'elle éclaire, et c'est ce qui rend le doublon impossible. */
  function mdInline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(«"'])\*([^*\n]+)\*(?=[\s).,;:!?»"']|$)/g, '$1<em>$2</em>')
      .replace(/!\[([^\]]*)\]\(((?:https:\/\/|data:image\/|schemas\/|illustrations\/)[^)\s]+)\)/g, '<img src="$2" alt="$1">')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  }
  const BLOC_MD = (l) => /^#{1,6}\s/.test(l) || /^>\s?/.test(l) || /^\s*\|.*\|\s*$/.test(l)
    || /^\s*([-*+•]|\d{1,2}[.)])\s/.test(l) || /^(\*\*\*|---|___)\s*$/.test(l);
  function mdHTML(src) {
    const L = String(src || '').replace(/\r/g, '').split('\n');
    const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    let h = '', i = 0;
    while (i < L.length) {
      if (!L[i].trim()) { i++; continue; }
      const l = L[i]; let m;
      if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { const v = Math.min(m[1].length + 1, 5); h += `<h${v}>${mdInline(m[2])}</h${v}>`; i++; continue; }
      if (/^(\*\*\*|---|___)\s*$/.test(l)) { h += '<hr>'; i++; continue; }
      if (/^>\s?/.test(l)) {
        const b = []; while (i < L.length && /^>\s?/.test(L[i])) b.push(L[i++].replace(/^>\s?/, ''));
        h += `<blockquote>${mdHTML(b.join('\n'))}</blockquote>`; continue;
      }
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1] || '')) {
        const head = cells(L[i]); i += 2; const body = [];
        while (i < L.length && /^\s*\|.*\|\s*$/.test(L[i])) body.push(cells(L[i++]));
        h += `<table><thead><tr>${head.map((c) => `<th>${mdInline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) =>
          `<tr>${r.map((c) => `<td>${mdInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
        continue;
      }
      if ((m = l.match(/^\s*([-*+•]|\d{1,2}[.)])\s+/))) {
        const ord = /\d/.test(m[1]); const items = [];
        while (i < L.length) {
          const mm = L[i].match(/^\s*([-*+•]|\d{1,2}[.)])\s+(.*)$/);
          if (!mm || /\d/.test(mm[1]) !== ord) break;
          const b = [mm[2]]; i++;
          while (i < L.length && L[i].trim() && !BLOC_MD(L[i])) b.push(L[i++].trim());
          items.push(b.join(' '));
        }
        const t = ord ? 'ol' : 'ul';
        h += `<${t}>${items.map((x) => `<li>${mdInline(x)}</li>`).join('')}</${t}>`;
        continue;
      }
      const buf = [];
      while (i < L.length && L[i].trim() && !BLOC_MD(L[i])) buf.push(L[i++].trim());
      if (buf.length) h += `<p>${mdInline(buf.join(' '))}</p>`; else i++;
    }
    return h;
  }
  const BP_STATUTS = new Set(['À relire', 'Validé', 'Archivé']);
  /* Deux rubriques distinctes : la doctrine que le groupement écrit, et les avis de la
     commission centrale qu'il consulte. Même rendu, deux tables et deux tuiles — on ne mélange
     pas ce qu'on produit et ce qu'on reçoit. */
  const RUBS = {
    bp: { table: 'REG_Pratiques', dom: 'BP', tuile: 'Bonnes pratiques',
          sous: 'La doctrine du groupement prévention', titre: 'Les bonnes pratiques du GPREV',
          lead: 'La doctrine du groupement : positions de la CCDSA, notes de service, retours de terrain. Chaque fiche est accrochée aux articles qu’elle éclaire — elle réapparaît quand vous lisez l’article.',
          unite: 'fiche', unites: 'fiches', saisie: true },
    ccs: { table: 'REG_Avis', dom: 'CCS', tuile: 'Avis de la CCS',
           sous: 'Commission centrale de sécurité', titre: 'Les avis de la commission centrale de sécurité',
           lead: 'Doctrine nationale, consultative. Chaque avis est accroché aux articles qu’il commente. Une partie des relevés est scannée : vérifiez toute citation sur le relevé d’origine avant de l’opposer.',
           unite: 'avis', unites: 'avis', saisie: false },
  };
  const RK = Object.keys(RUBS);
  const rub = (r) => st.rub[r] || { liste: [], rows: [], index: null, a: false };
  function ingestPratiques(rows, r) {
    const liste = (rows || []).map((r) => ({
      row: r.id, titre: r.Titre || '', theme: r.Theme || 'Divers', nature: r.Nature || '',
      texte: r.Texte || '', arts: parseArts(r.Articles).keys, artsBruts: r.Articles || '',
      ref: r.Reference || '', source: r.Source || '', statut: BP_STATUTS.has(r.Statut) ? r.Statut : 'À relire',
      alertes: String(r.Alertes || '').split('\n').map((x) => x.trim()).filter(Boolean),
      images: gList(r.Images).concat(jsonList(r.Images_data)),
      auteur: r.Auteur || '', email: normEmail(r.Auteur_email), agentId: r.Agent ? refId(r.Agent) : null,
      date: typeof r.Cree_le === 'number' ? new Date(r.Cree_le * 1000).toISOString() : (r.Cree_le || ''),
    })).filter((p) => p.titre || p.texte).map((p) => Object.assign(p, { r }));
    const rows2 = liste.filter((p) => p.statut !== 'Archivé');
    st.rub[r] = { liste, rows: rows2, a: rows !== null,
      index: new S.Index(rows2.map((p) => ({
        key: r + p.row,
        fields: { num: '', qa: p.titre, path: p.theme + ' ' + p.nature + ' ' + p.ref, body: bpTexte(p), extra: p.artsBruts + ' ' + p.source },
      }))) };
    // un seul index par article, toutes rubriques confondues : c'est l'article qui rassemble
    st.bpBy = new Map();
    for (const k2 of RK) for (const q of (st.rub[k2] || { liste: [] }).liste) for (const k of q.arts) {
      if (!st.bpBy.has(k)) st.bpBy.set(k, []);
      st.bpBy.get(k).push(q);
    }
  }
  const pratiquesOf = (n) => (st.bpBy && n && n.type === 'Article' && st.bpBy.get(illusKey(n.dom, n.num))) || [];
  /* Les blocs sont collés par textContent : on les sépare avant, sinon « ## La question » se soude
     à la phrase qui suit et l'aperçu commence par un titre. */
  const bpTexte = (p) => cmtPlain(mdHTML(p.texte).replace(/<\/(p|li|h\d|tr|blockquote|div)>/g, ' $& '));
  const bpPlain = (p) => (p.titre + ' . ' + bpTexte(p)).replace(/\s+/g, ' ').trim();
  /* L'aperçu d'une fiche : son fond, pas ses intertitres. */
  const bpResume = (p) => String(p.texte || '').split('\n')
    .filter((l) => l.trim() && !/^#{1,6}\s/.test(l) && !/^(\*\*\*|---|___)\s*$/.test(l))
    .join(' ').replace(/^\s*[-*+•]\s*/, '').replace(/\s+/g, ' ').trim();

  function bpChip(p) {
    const n = p.arts.length;
    return `<li class="bpc r-${p.r} st-${p.statut === 'Validé' ? 'ok' : p.statut === 'Archivé' ? 'ar' : 'rl'}"><button data-bp="${p.r}:${p.row}">
      <span class="bpt">${esc(p.titre || 'Sans titre')}</span>
      <span class="bpm">${esc(p.nature || 'Fiche')}${p.ref ? ' · ' + esc(p.ref) : ''}${n ? ` · ${n} article${n > 1 ? 's' : ''}` : ''}</span>
      <span class="bps">${esc(bpResume(p).slice(0, 170))}</span></button></li>`;
  }

  // Les avis portent tous une ligne de provenance (« Avis de la Commission centrale… ») :
  // c'est une mention, pas un signalement. Ne comptent comme signalées que les fiches dont
  // un avertissement appelle une relecture humaine.
  // Tous les avertissements ne demandent pas une décision. La provenance, la remise à la
  // numérotation de 2021 et l'origine scannée sont des mentions : elles informent le lecteur
  // sans rien attendre de lui. Ne sont « signalées » que les fiches où quelque chose reste à
  // trancher — un renvoi qui n'a pas abouti, un tableau mal découpé, une position à confirmer.
  const AL_MENTION = /^(Avis de la Commission centrale|Références du code remises|Relevé scanné)/i;
  const aSignalement = (p) => p.alertes.some((a) => !AL_MENTION.test(a));
  // Un avis commente un article par nature : s'il n'en cite aucun, il reste introuvable depuis
  // la réglementation, et c'est un défaut. Une bonne pratique peut au contraire porter sur une
  // méthode ou une procédure sans article de rattachement : là, ce n'est pas un manque.
  const aRattacher = (p) => p.r === 'ccs' && !p.arts.length && p.statut !== 'Archivé';

  function renderBP(r, theme, filtre) {
    setSide(false);
    const R = RUBS[r] || RUBS.bp;
    const all = rub(r).liste;
    const st2 = filtre || 'tout';
    const vus = all.filter((p) => (st2 === 'tout' ? p.statut !== 'Archivé'
      : st2 === 'archive' ? p.statut === 'Archivé'
      : st2 === 'rattacher' ? aRattacher(p)
      : st2 === 'signale' ? p.statut !== 'Archivé' && aSignalement(p)
      : p.statut === 'À relire'));
    const par = new Map();
    for (const p of vus) { if (!par.has(p.theme)) par.set(p.theme, []); par.get(p.theme).push(p); }
    const themes = [...par.keys()].sort((a, b) => par.get(b).length - par.get(a).length);
    const arelire = all.filter((p) => p.statut === 'À relire').length;
    const sel = theme && par.has(theme) ? theme : null;
    const liste = sel ? par.get(sel) : vus;
    $('#read').innerHTML = `<div class="bp dom-${R.dom}">
      <header class="bph">
        <h1>${esc(R.titre)}</h1>
        <p class="lead">${esc(R.lead)}</p>
        <div class="bpf">
          <button class="chip${st2 === 'tout' ? ' on' : ''}" data-bpf="${r}:tout">En vigueur <b>${all.filter((p) => p.statut !== 'Archivé').length}</b></button>
          <button class="chip${st2 === 'relire' ? ' on' : ''}" data-bpf="${r}:relire">À relire <b>${arelire}</b></button>
          ${(() => { const n = all.filter(aRattacher).length; return n ? `<button class="chip warn${st2 === 'rattacher' ? ' on' : ''}" data-bpf="${r}:rattacher" title="Ne remonte sous aucun article : invisible depuis la réglementation">À rattacher <b>${n}</b></button>` : ''; })()}
          ${(() => { const n = all.filter((p) => p.statut !== 'Archivé' && aSignalement(p)).length; return n ? `<button class="chip warn${st2 === 'signale' ? ' on' : ''}" data-bpf="${r}:signale">Signalées <b>${n}</b></button>` : ''; })()}
          <button class="chip${st2 === 'archive' ? ' on' : ''}" data-bpf="${r}:archive">Archivé <b>${all.filter((p) => p.statut === 'Archivé').length}</b></button>
          ${R.saisie ? '<button class="chip add" data-bpnew="1">+ Nouvelle fiche</button>' : ''}
        </div>
      </header>
      ${all.length ? `<nav class="bpnav" aria-label="Thèmes">
        <button class="tb${sel ? '' : ' on'}" data-bpt="${r}:">Tous les thèmes <b>${vus.length}</b></button>
        ${themes.map((t) => `<button class="tb${t === sel ? ' on' : ''}" data-bpt="${r}:${esc(t)}">${esc(t)} <b>${par.get(t).length}</b></button>`).join('')}
      </nav>
      <ul class="bplist">${liste.map(bpChip).join('')}</ul>`
      : `<p class="hint">Rien pour l’instant. Versez le fichier depuis les réglages${R.saisie ? ', ou écrivez la première fiche avec « + Nouvelle fiche »' : ''}.</p>`}
      </div>`;
    $('#read').scrollTop = 0;
  }

  function renderBPFiche(r, row) {
    setSide(false);
    const R = RUBS[r] || RUBS.bp;
    const p = rub(r).liste.find((x) => x.row === +row);
    if (!p) { go({ v: 'bp', r }); return; }
    const arts = p.arts.map((k) => { const g = st.refGlobal.get(S.normNum(k.split(':')[1])); return g && g[0]; }).filter(Boolean);
    const voisines = rub(r).liste.filter((x) => x.row !== p.row && x.arts.some((k) => p.arts.includes(k))).slice(0, 6);
    $('#read').innerHTML = `<div class="bp one dom-${R.dom}">
      <nav class="bpback"><button data-bpt="${r}:${esc(p.theme)}">← ${esc(p.theme)}</button></nav>
      <article class="bpfiche st-${p.statut === 'Validé' ? 'ok' : p.statut === 'Archivé' ? 'ar' : 'rl'}">
        <h1>${esc(p.titre || 'Sans titre')}</h1>
        <p class="bpmeta">${esc(p.nature || 'Fiche')}${p.ref ? ' · ' + esc(p.ref) : ''}${p.source ? ' · ' + esc(p.source) : ''}
          <span class="bpst">${esc(p.statut)}</span></p>
        ${p.statut === 'À relire' ? `<div class="bpwarn"><b>À relire.</b> ${r === 'ccs'
          ? 'Avis repris automatiquement du relevé : son fond n’a pas été vérifié.'
          : 'Fiche reconstituée à partir des documents du groupement : son fond n’a pas été validé.'} Vérifiez-la avant de l’opposer.</div>` : ''}
        ${p.statut === 'Archivé' ? '<div class="bpwarn ar"><b>Archivée.</b> Conservée pour mémoire : ne plus l’appliquer.</div>' : ''}
        ${p.alertes.length ? `<ul class="bpal">${p.alertes.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
        <div id="bpcorps"></div>
        ${p.images.length ? `<div class="thumbs big">${p.images.map((u) => `<img src="${esc(u)}" loading="lazy" data-zoom alt="">`).join('')}</div>` : ''}
        ${arts.length ? `<section class="bparts"><h2>Articles éclairés par cette fiche</h2>
          <ul class="list">${arts.map((n) => `<li class="dom-${n.dom}"><button data-open="${n.id}"><span class="mini">${esc(dispNum(n).replace('Art. ', ''))}</span><span>${esc(n.titre || n.chemin.split(' › ').slice(-1)[0] || '')}</span></button></li>`).join('')}</ul></section>` : ''}
        ${voisines.length ? `<section class="bparts"><h2>Autres ${esc(R.unites)} sur les mêmes articles</h2><ul class="bplist mini">${voisines.map(bpChip).join('')}</ul></section>` : ''}
        <footer class="bpfoot">
          <button class="linkbtn" data-citebp="${r}:${p.row}">🔗 Citer</button>
          ${R.saisie ? `<button class="linkbtn" data-bpedit="${p.row}">Corriger cette fiche</button>` : ''}
          ${p.statut !== 'Validé' ? `<button class="linkbtn" data-bpok="${r}:${p.row}">Marquer « Validé »</button>` : ''}
          <span class="hint">${p.auteur ? 'Saisie par ' + esc(p.auteur) + (p.date ? ' le ' + fmtDate(p.date.slice(0, 10)) : '') : ''}</span>
        </footer>
      </article></div>`;
    const box = $('#bpcorps');
    const d = document.createElement('div');
    d.className = 'legal bpmd';
    d.innerHTML = cmtHTML(mdHTML(p.texte)).replace(/^<div class="txt rich">|<\/div>$/g, '');
    linkify(d, null);
    box.appendChild(d);
    $('#read').scrollTop = 0;
  }

  /* Saisie et correction d'une fiche, dans la page même : le Markdown se relit mieux en grand. */
  const BP_THEMES = ['Instruction des dossiers et commissions', 'Construction et généralités', 'Aménagements intérieurs', 'Désenfumage',
    'Moyens de secours et installations', 'Chauffage, gaz et cuisines', 'Défense extérieure contre l’incendie', 'Accessibilité',
    'Types J et U — soins et personnes âgées', 'Type M — magasins', 'Types particuliers d’ERP', '5e catégorie',
    'Chapiteaux et structures', 'Parcs de stationnement', 'Habitation', 'IGH', 'Bois et matériaux biosourcés', 'Divers'];
  const BP_NATURES = ['Position CCDSA', 'Doctrine SDIS 33', 'Doctrine autre service', 'Guide officiel', 'Guide professionnel',
    'Précédent', 'Retour terrain', 'Fiche technique', 'Notice type'];

  function bpEdit(p) {
    setSide(false);
    if (!rub('bp').a) { toast('La table des bonnes pratiques n’existe pas encore : lancez « Installer / mettre à jour » dans les réglages.'); return; }
    const v = p || { titre: '', theme: 'Divers', nature: 'Retour terrain', texte: '', artsBruts: '', ref: '', source: '', statut: 'À relire', alertes: [] };
    $('#read').innerHTML = `<div class="bp one"><nav class="bpback"><button data-bp-board="1">← Les bonnes pratiques</button></nav>
      <form class="bpform" id="bpform">
        <h1>${p ? 'Corriger la fiche' : 'Nouvelle fiche'}</h1>
        <label>Titre<input name="titre" value="${esc(v.titre)}" placeholder="Ce que la fiche tranche, en une ligne" required></label>
        <div class="row2">
          <label>Thème<select name="theme">${BP_THEMES.map((t) => `<option${t === v.theme ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
          <label>Nature<select name="nature">${BP_NATURES.map((t) => `<option${t === v.nature ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        </div>
        <div class="row2">
          <label>Référence<input name="ref" value="${esc(v.ref)}" placeholder="Position 33 · séance du 13 novembre 2002"></label>
          <label>Source<input name="source" value="${esc(v.source)}" placeholder="Bonnes pratiques SDIS.pdf"></label>
        </div>
        <label>Articles éclairés<input name="articles" value="${esc(v.artsBruts)}" placeholder="CO 2, M 2, R. 143-38">
          <small class="hint" id="bpok2"></small></label>
        <label>Texte de la fiche <small class="hint">Markdown : <code>##</code> titre, <code>**gras**</code>, <code>- </code> liste, <code>| a | b |</code> tableau. Les articles cités deviennent cliquables.</small>
          <textarea name="texte" rows="18" placeholder="## La question&#10;&#10;…&#10;&#10;## La position&#10;&#10;…">${esc(v.texte)}</textarea></label>
        <label class="row2"><span>Statut<select name="statut">${['À relire', 'Validé', 'Archivé'].map((t) => `<option${t === v.statut ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></span>
          <span>Avertissements, un par ligne<textarea name="alertes" rows="2">${esc(v.alertes.join('\n'))}</textarea></span></label>
        <div class="bptools"><button type="button" class="linkbtn" id="bpprev">Aperçu</button></div>
        <div class="cmt-prev" id="bpprevbox" hidden></div>
        <button class="btn" type="submit">${p ? 'Enregistrer' : 'Créer la fiche'}</button>
      </form></div>`;
    const f = $('#bpform');
    const maj = () => {
      const r = parseArts(f.articles.value);
      $('#bpok2').textContent = r.keys.length || r.bad.length
        ? `${r.keys.length} article${r.keys.length > 1 ? 's' : ''} reconnu${r.keys.length > 1 ? 's' : ''}${r.bad.length ? ' · non trouvé : ' + r.bad.join(', ') : ''}`
        : '';
    };
    f.articles.addEventListener('input', maj); maj();
    const box = $('#bpprevbox');
    const pv = () => {
      box.innerHTML = '';
      const d = document.createElement('div'); d.className = 'legal bpmd';
      d.innerHTML = cmtHTML(mdHTML(f.texte.value)).replace(/^<div class="txt rich">|<\/div>$/g, '');
      linkify(d, null); box.appendChild(d);
    };
    $('#bpprev').addEventListener('click', () => { box.hidden = !box.hidden; if (!box.hidden) pv(); });
    f.texte.addEventListener('input', () => { if (!box.hidden) pv(); });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rec = {
        Titre: f.titre.value.trim(), Theme: f.theme.value, Nature: f.nature.value, Texte: f.texte.value.trim(),
        Articles: f.articles.value.trim(), Reference: f.ref.value.trim(), Source: f.source.value.trim(),
        Statut: f.statut.value, Alertes: f.alertes.value.trim(), Maj_le: new Date().toISOString().slice(0, 10),
      };
      const b = $('button[type=submit]', f); b.disabled = true; b.textContent = 'Enregistrement…';
      const ok = await act([p ? ['UpdateRecord', 'REG_Pratiques', p.row, rec] : ['AddRecord', 'REG_Pratiques', null, rec]]);
      if (ok) { toast(p ? 'Fiche enregistrée' : 'Fiche créée'); await reload(); go({ v: 'bp', r: 'bp', theme: rec.Theme }); }
      else { b.disabled = false; b.textContent = p ? 'Enregistrer' : 'Créer la fiche'; }
    });
    $('#read').scrollTop = 0;
  }
  async function bpValider(r, row) {
    const t = (RUBS[r] || RUBS.bp).table;
    if (await act([['UpdateRecord', t, row, { Statut: 'Validé', Alertes: '', Maj_le: new Date().toISOString().slice(0, 10) }]])) {
      toast('Marqué validé'); await reload(); go({ v: 'bpf', r, row }, false);
    }
  }

  /* Schémas ajoutés par les agents (table REG_Schemas) : images chargées une fois en mémoire */
  async function loadUserIllus(rows) {
    st.hasSchemas = rows !== null;
    const list = [];
    for (const r of rows || []) {
      const ids = gList(r.Image).filter((x) => typeof x === 'number' || typeof x === 'string');
      if ((!ids.length && !r.Image_data) || !r.Titre) continue;
      let src = r.Image_data || '';
      if (!src) try { src = await attUrl(ids[0]); } catch (e) { /* image indisponible */ }
      if (!src) continue;
      list.push({ id: 'U' + r.id, row: r.id, titre: r.Titre, articles: parseArts(r.Articles).keys, legende: r.Legende || '', src, user: true,
        auteur: r.Auteur || '', email: normEmail(r.Auteur_email || ''), ecarts: [] });
    }
    st.userIllus = list;
    loadIllus(null);
  }
  function illusArts(f) {
    return f.articles.map((a) => { const [dom, num] = a.split(':'); return st.nodes.find((n) => n.type === 'Article' && n.dom === dom && illusKey(dom, n.num) === a); }).filter(Boolean);
  }
  /* Les planches restent repliées : à la lecture d'un texte, un grand schéma qui s'ouvre tout seul
     coupe le fil. Un bandeau discret les annonce, l'image n'est chargée qu'à l'ouverture.
     Réglage « Ouvrir les schémas d'emblée » dans les préférences pour qui veut l'inverse. */
  function figHTML(n) {
    const fs = illusOf(n); if (!fs.length) return '';
    const ouvert = st.figsOuvertes ? ' open' : '';
    const att = st.figsOuvertes ? 'src' : 'data-src';  // repliée : l'image n'est même pas téléchargée
    return `<div class="figs${fs.length > 1 ? ' multi' : ''}">${fs.map((f) => `<details class="illus"${ouvert}>
      <summary><span class="figpic" aria-hidden="true"></span><b>${esc(f.titre)}</b><span class="fignote">${f.user ? 'schéma d’un agent' : 'planche SDIS 33'}${f.fiche ? ' · fiche ' + esc(f.fiche) : ''}</span></summary>
      <figure>
        <button class="illus-img" data-page="${esc(illusSrc(f))}" title="Agrandir la planche « ${esc(f.titre)} »"><img loading="lazy" ${att}="${esc(illusSrc(f))}" alt="Planche illustrée : ${esc(f.titre)}"></button>
        <figcaption>${esc(f.legende || '')}<button class="linkish" data-focus="${n.id}" data-tab="cmt">${f.user ? 'Schéma ajouté par ' + esc(f.auteur || 'un agent') : 'Planche SDIS 33'}${f.fiche ? ' · fiche ' + esc(f.fiche) : ''}${f.ecarts && f.ecarts.length ? ' · ce qui a changé' : ''}</button></figcaption>
      </figure>
    </details>`).join('')}</div>`;
  }
  function illusCardHTML(n) {
    return illusOf(n).map((f) => {
      const autres = illusArts(f).filter((a) => a.id !== n.id);
      const ag = f.user ? st.agentByEmail && st.agentByEmail.get(f.email) : null;
      return `<div class="cmt illus-card">${f.user ? avatar(ag, f.auteur, 36) : '<span class="av sdis" style="width:36px;height:36px;font-size:13px" aria-hidden="true">33</span>'}<div class="cbody">
        <div class="cname">${f.user ? `Schéma ajouté par ${esc(agentName(ag) || f.auteur || 'un agent')}` : 'Planche illustrée — Prévention SDIS 33'}</div>
        <div class="who"><span class="pill">Photo / schéma</span>${f.fiche ? `<span>Fiche ${esc(f.fiche)} actualisée</span>` : ''}</div>
        <button class="illus-img" data-page="${esc(illusSrc(f))}" title="Agrandir"><img src="${esc(illusSrc(f))}" alt="Planche illustrée : ${esc(f.titre)}"></button>
        <div class="txt"><b>${esc(f.titre)}.</b> ${esc(f.legende || '')}</div>
        ${autres.length ? `<div class="cited"><span class="nob">Aussi sur</span>${autres.map((a) => `<button class="docref dom-${a.dom}" data-open="${a.id}">${esc(dispNum(a))}</button>`).join('')}</div>` : ''}
        ${f.ecarts && f.ecarts.length ? `<details class="ecarts"><summary>Ce qui change par rapport à l'ancienne fiche</summary><ul>${f.ecarts.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></details>` : ''}
        <a class="dl" href="${esc(illusSrc(f))}" download="${esc(f.id)}.${f.user ? 'jpg' : 'png'}">Télécharger l'image</a>
      </div></div>`;
    }).join('');
  }
  function renderPlanches(q) {
    setSide(false);
    const norm = (x) => S.fold(x);
    const qq = q ? norm(q) : '';
    const list = (st.illus || []).filter((f) => !qq || norm([f.titre, f.legende, f.fiche, f.auteur, ...f.articles].join(' ')).includes(qq));
    const nu = (st.userIllus || []).length;
    $('#read').innerHTML = `<div class="home planches">
      <div class="pl-head"><h1>Planches illustrées</h1><button class="btn primary" data-addschema="1">Ajouter un schéma</button></div>
      <p class="lead">Schémas isométriques actualisés selon le texte en vigueur${nu ? `, et ${nu} schéma${nu > 1 ? 's' : ''} ajouté${nu > 1 ? 's' : ''} par les agents` : ''}, rangés sur les articles qu'ils illustrent. Cliquez une planche pour lire l'article.</p>
      <input id="plq" type="search" placeholder="Filtrer : voie, escalier, CO 38, C.15…" value="${esc(q || '')}" aria-label="Filtrer les planches">
      <div class="pgrid">${list.map((f) => { const a = illusArts(f)[0]; return `<button class="pcard${f.user ? ' user' : ''}" ${a ? `data-open="${a.id}"` : `data-page="${esc(illusSrc(f))}"`}>
        <img loading="lazy" src="${esc(illusSrc(f))}" alt=""><span class="pt">${esc(f.titre)}</span>
        <span class="pr">${f.articles.map((x) => esc(x.split(':')[1])).join(' · ')}${f.fiche ? ` <em>fiche ${esc(f.fiche)}</em>` : ''}${f.user ? ` <em>par ${esc(f.auteur || 'un agent')}</em>` : ''}</span></button>`; }).join('') || '<p class="hint">Aucune planche ne correspond.</p>'}</div></div>`;
    const inp = $('#plq'); inp.addEventListener('input', debounce(() => { st.view.q = inp.value; renderPlanches(inp.value); const i = $('#plq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250));
    $('#read').scrollTop = 0;
  }
  /* Formulaire « Ajouter un schéma » : image, titre, articles illustrés, légende */
  function addSchemaForm(pre) {
    let ov = $('#schemaForm');
    if (!ov) { ov = document.createElement('div'); ov.id = 'schemaForm'; ov.className = 'cpv'; document.body.append(ov); }
    ov.hidden = false;
    ov.innerHTML = `<form class="cpv-box sf" role="dialog" aria-modal="true" aria-label="Ajouter un schéma">
      <div class="cpv-head"><b>Ajouter un schéma</b><button type="button" class="x" data-sf="close" aria-label="Fermer">×</button></div>
      <p class="hint">Le schéma est enregistré dans le document Grist et s'affiche sur chaque article indiqué, dans la galerie et dans la réglementation applicable.</p>
      <label class="sf-drop" id="sfDrop"><input type="file" name="img" accept="image/*" hidden><span id="sfPrev">Déposez une image, collez-la (Ctrl+V) ou cliquez pour la choisir</span></label>
      <label>Titre<input name="titre" required maxlength="120" placeholder="Ex. : Recoupement des combles"></label>
      <label>Articles illustrés<input name="arts" required value="${esc(pre || '')}" placeholder="Ex. : CO 24, CO 25, GH 7"><span class="sf-arts" id="sfArts"></span></label>
      <label>Légende<textarea name="leg" rows="3" placeholder="Ce que montre le schéma, valeurs à retenir, source"></textarea></label>
      <div class="sf-go"><button type="button" class="btn ghost" data-sf="close">Annuler</button><button class="btn primary" type="submit">Enregistrer le schéma</button></div>
    </form>`;
    const f = $('form', ov); let file = null;
    const show = () => { $('#sfPrev').innerHTML = file ? `<img src="${URL.createObjectURL(file)}" alt="">` : 'Déposez une image, collez-la (Ctrl+V) ou cliquez pour la choisir'; };
    const arts = () => {
      const r = parseArts(f.arts.value);
      $('#sfArts').innerHTML = r.keys.map((k) => `<span class="ok">${esc(k.split(':')[1])}</span>`).join('') + r.bad.map((b) => `<span class="ko" title="Article introuvable">${esc(b)}</span>`).join('');
      return r;
    };
    arts();
    f.img.onchange = () => { file = f.img.files[0] || null; show(); };
    const drop = $('#sfDrop');
    ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (e) => { e.preventDefault(); const x = [...e.dataTransfer.files].find((y) => y.type.startsWith('image/')); if (x) { file = x; show(); } });
    f.addEventListener('paste', (e) => { const x = [...((e.clipboardData || {}).files || [])].find((y) => y.type.startsWith('image/')); if (x) { file = x; show(); } });
    f.arts.addEventListener('input', arts);
    ov.onclick = (e) => { const b = e.target.closest('[data-sf]'); if ((b && b.dataset.sf === 'close') || e.target === ov) ov.hidden = true; };
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = arts();
      if (!file) { toast('Ajoutez une image'); return; }
      if (!r.keys.length) { toast('Indiquez au moins un article reconnu (ex. CO 38)'); return; }
      const btn = $('button[type=submit]', f); btn.disabled = true; btn.textContent = 'Enregistrement…';
      try {
        await RegSync.ensureOptional(st.ad, 'REG_Schemas');
        const rec = { Titre: f.titre.value.trim(), Articles: r.keys.map((k) => k.split(':')[1]).join(', '), Legende: f.leg.value.trim() };
        if (st.inGrist) { await ensureCol('REG_Schemas', 'Image_data'); rec.Image_data = await toDataURL(file, 1800); }
        else rec.Image = ['L', ...(await upload([file]))];
        const ok = await act([['AddRecord', 'REG_Schemas', null, rec]]);
        if (ok) { ov.hidden = true; toast('Schéma enregistré'); await reload(); if (st.view && st.view.v !== 'planches') go(st.view, false); }
        else { btn.disabled = false; btn.textContent = 'Enregistrer le schéma'; }
      } catch (err) { toast('Échec : ' + (err.message || err)); btn.disabled = false; btn.textContent = 'Enregistrer le schéma'; }
    });
    setTimeout(() => f.titre.focus(), 50);
  }

  // ------------------------------------------------------------------ jurisprudence
  /* Surligne les termes de la requête dans un bloc déjà rendu */
  function markTerms(el, terms) {
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const todo = [];
    while (tw.nextNode()) if (!tw.currentNode.parentNode.closest('mark,button')) todo.push(tw.currentNode);
    for (const tn of todo) {
      const h = S.highlight(tn.nodeValue, terms);
      if (!h.includes('<mark>')) continue;
      const t = document.createElement('template'); t.innerHTML = h; tn.replaceWith(t.content);
    }
  }
  const jText = (d) => d.h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  function jurisIndex() {
    if (!st.juris || st.jIdx) return;
    st.jIdx = new S.Index(st.juris.decisions.map((d, i) => ({ key: i, fields: { num: '', path: d.s + ' ' + d.p, body: jText(d), extra: d.cite.join(' ') + ' ' + d.j } })));
  }
  /* Décisions classées pour une requête : [{i, sc}] */
  function jurisRank(terms) {
    if (!st.jIdx) return [];
    const sc = st.jIdx.score(terms);
    const out = []; for (let i = 0; i < sc.length; i++) if (sc[i] > 0) out.push({ i, sc: sc[i] });
    return out.sort((a, b) => b.sc - a.sc);
  }
  function jurisHitsHTML(q, terms, max) {
    if (!st.domOn.has('ERP')) return '';
    const hits = jurisRank(terms);
    if (!hits.length) return '';
    const J = st.juris.decisions;
    return `<section class="jhits"><h2>Jurisprudence <span class="hint">${hits.length} décision${hits.length > 1 ? 's' : ''}</span></h2>
      ${hits.slice(0, max).map(({ i }) => { const d = J[i]; return `<button class="jhit" data-jfocus="${i}" data-jq="${esc(q)}"><span class="jw">${esc(d.s || d.c)}${d.p ? ' › ' + esc(d.p.slice(0, 90)) + (d.p.length > 90 ? '…' : '') : ''}</span>
        <span class="snip">${S.snippet(jText(d), terms, 260, 1)}</span><span class="jref">${esc([d.j, d.d].filter(Boolean).join(', '))}</span></button>`; }).join('')}
      ${hits.length > max ? `<button class="linkish" data-jall="${esc(q)}">Voir les ${hits.length} décisions</button>` : ''}</section>`;
  }
  async function renderJuris(q, sec, focus) {
    setSide(false);
    if (!st.juris) st.juris = await fetch('data/jurisprudence.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null);
    const J = st.juris;
    if (!J) { $('#read').innerHTML = '<div class="home"><p class="hint">Jurisprudence indisponible.</p></div>'; return; }
    const secs = [...new Set(J.decisions.map((d) => d.s).filter(Boolean))];
    jurisIndex();
    const qt = q && q.trim() ? S.buildQuery(q, st.syn).terms : null;
    const keep = qt ? new Set(jurisRank(qt).map((x) => x.i)) : null;
    const list = J.decisions.map((d, i) => Object.assign({ i }, d)).filter((d) => (!sec || d.s === sec) && (!keep || keep.has(d.i)));
    let lc = null, ls = null, lp = null;
    const body = list.map((d) => {
      let h = '';
      if (d.c !== lc) { h += `<h2 class="jc">${esc(d.c)}</h2>`; lc = d.c; ls = null; lp = null; }
      if (d.s !== ls) { if (d.s) h += `<h3 class="js">${esc(d.s)}</h3>`; ls = d.s; lp = null; }
      if (d.p && d.p !== lp) { h += `<p class="jp">${esc(d.p)}</p>`; lp = d.p; }
      return h + `<article class="jd${focus === d.i ? ' focus' : ''}" id="jd-${d.i}"><div class="legal jtxt">${d.h}</div>${d.cite.length ? `<footer>${d.j ? `<b>${esc(d.j)}</b>` : ''}${d.d ? `<span>${esc(d.d)}</span>` : ''}<span class="jfull">${esc(d.cite.join(' ; '))}</span></footer>` : ''}</article>`;
    }).join('');
    $('#read').className = 'pane readpane';
    $('#read').innerHTML = `<div class="home juris">
      <h1>Jurisprudence ERP</h1>
      <p class="lead">${J.decisions.length} décisions classées par thème : consultation et avis de la commission de sécurité, notion d'ERP, pouvoirs de police, responsabilités.</p>
      <input id="jq" type="search" placeholder="Filtrer : fermeture, permis de construire, 5e catégorie, association…" value="${esc(q || '')}" aria-label="Filtrer la jurisprudence">
      <div class="jchips"><button class="jchip" data-jsec="" aria-pressed="${!sec}">Tout</button>${secs.map((x) => `<button class="jchip" data-jsec="${esc(x)}" aria-pressed="${x === sec}">${esc(x)}</button>`).join('')}</div>
      <p class="hint">${list.length} décision${list.length > 1 ? 's' : ''}. ${esc(J.source)}.</p>
      ${body || '<p class="hint">Aucune décision ne correspond.</p>'}
    </div>`;
    document.querySelectorAll('.jtxt').forEach((el) => { linkify(el, { legitext: '' }); if (qt) markTerms(el, qt); });
    const inp = $('#jq'); inp.addEventListener('input', debounce(() => { st.view.q = inp.value; st.view.focus = null; renderJuris(inp.value, st.view.sec).then(() => { const i = $('#jq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 250));
    $('#read').scrollTop = 0;
    if (focus != null) { const el = $('#jd-' + focus); if (el) el.scrollIntoView({ block: 'center' }); }
  }

  // ------------------------------------------------------------------ Vigie PREV France (veille des décisions de justice)
  /* Données préparées chaque matin par sync/vigie_prev.py : data/vigie.json (chargé à l'ouverture de la vue)
     et data/vigie-resume.json (tuile d'accueil). Bordeaux (TA / CAA) et Gironde sont mis en avant. */
  const VJA = 'https://opendata.justice-administrative.fr/recherche/api/';
  const vLocal = (d) => !!d.gir;
  const IA_NIV = ['Hors sujet', 'À la marge', 'Utile', 'Essentiel'];
  /* pertinence affichée : celle de l'IA quand la décision est résumée, sinon le score des mots-clés */
  const vNiv = (d) => (d.ia ? d.ia.p : d.nv === 'Fort' ? 3 : d.nv === 'Moyen' ? 2 : 1);
  async function vigieLoad() {
    if (!st.vigie) {
      st.vigie = await fetch('data/vigie.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null);
      if (st.vigie) {
        st.vIdx = new S.Index(st.vigie.decisions.map((d, i) => ({ key: i, fields: { num: d.n || '', path: d.jn + ' ' + d.th.join(' ') + ' ' + (d.com || '') + (d.ia ? ' ' + d.ia.e + ' ' + d.ia.l : ''), body: (d.ia ? d.ia.r + ' ' + d.ia.a + ' ' : '') + (d.pts && d.pts.length ? d.pts.join(' ') : d.x || '') + ' ' + (d.som || ''), extra: (d.dp || '') + ' ' + d.ix.join(' ') } })));
      }
    }
    return st.vigie;
  }
  function vigieFiltres() {
    const v = st.view;
    // pendant une recherche, toutes les pertinences : on cherche une affaire précise, même jugée hors sujet
    return { q: v.q || '', nv: v.nv || ((v.q || '').trim() ? 'T' : 'FM'), th: v.th || '', jur: v.jur || '', an: v.an || '', lim: v.lim || 40 };
  }
  /* Recherche dans le texte intégral : l'open data de la justice administrative cherche une expression dans
     le texte complet des décisions depuis 2021 (noms d'établissements, de communes, d'exploitants…), alors que
     les fiches ne gardent que des extraits et un résumé sans nom. Résultat : les décisions de la veille concernées. */
  st.vFull = new Map();
  const vFullCle = (q) => S.fold(q).replace(/["«»]/g, ' ').replace(/\s+/g, ' ').trim();
  function vigieTexteIntegral(q) {
    const cle = vFullCle(q);
    if (cle.length < 3) return Promise.resolve(null);
    if (!st.vFull.has(cle)) {
      const expr = '"' + q.replace(/["«»]/g, ' ').replace(/\s+/g, ' ').trim() + '"';
      const url = VJA + 'model_searchANDdates/openData/Date_Lecture/' + encodeURIComponent(expr) + '/2021-09-01/' + today() + '/1000';
      st.vFull.set(cle, fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))).then((j) => {
        const hits = j.decisions.body.hits;
        const ids = new Set(hits.hits.map((h) => h._source.Code_Juridiction + '-' + h._source.Numero_Dossier));
        return { ids, total: hits.total.value };
      }).catch(() => ({ ids: new Set(), total: 0, erreur: true })));
    }
    return st.vFull.get(cle);
  }
  /* Indices des décisions trouvées par les fiches (résumé, extraits, dispositif) et par le texte intégral */
  async function vigieChercher(q) {
    const V = await vigieLoad();
    if (!V) return null;
    const terms = S.buildQuery(q, st.syn).terms;
    const sc = st.vIdx.score(terms);
    const fiche = new Set(); sc.forEach((x, i) => { if (x > 0) fiche.add(i); });
    const full = await vigieTexteIntegral(q);
    const integral = new Set();
    if (full) V.decisions.forEach((d, i) => { if (full.ids.has(d.id)) integral.add(i); });
    return { terms, sc, fiche, integral, full };
  }
  function vigieCard(d, i, terms, compact) {
    const hl = (t) => (terms ? S.highlight(t, terms) : esc(t));
    const n = vNiv(d);
    const lieu = d.gir ? (d.com || (d.ia && /gironde/i.test(d.ia.l) ? d.ia.l.replace(/\s*\(Gironde\)/i, '') : '') || 'Gironde') : '';
    const extraits = d.pts && d.pts.length
      ? `<ul class="vpts legal">${d.pts.map((p) => `<li>${hl(p)}</li>`).join('')}</ul>`
      : `<p class="legal">${hl(d.x || '')}</p>`;
    const corps = d.ia
      ? `<p class="vres">${hl(d.ia.r)}</p>${d.ia.a ? `<p class="vret"><b>À retenir</b> ${hl(d.ia.a)}</p>` : ''}${d.ia.v ? '<p class="vmeta">⚠ Solution du juge déduite des motifs (dispositif incomplet) : à vérifier dans la décision.</p>' : ''}
         ${!compact && (d.ia.e || (d.ia.l && !d.gir)) ? `<p class="vmeta">${[d.ia.e, !d.gir ? d.ia.l : ''].filter(Boolean).map(esc).join(' · ')}</p>` : ''}
         ${compact ? '' : `<details class="vdp"><summary>Passages de la décision</summary>${extraits}</details>`}`
      : (compact && d.pts && d.pts.length ? `<ul class="vpts legal"><li>${hl(d.pts[0].length > 240 ? d.pts[0].slice(0, 240).replace(/\s\S*$/, '') + '…' : d.pts[0])}</li></ul>` : extraits);
    return `<article class="vd${vLocal(d) ? ' loc' : ''}${d.ia ? '' : ' brut'}" id="vd-${i}">
      <header><time>${esc(fmtDate(d.d))}</time><b>${esc(d.jn)}</b><span class="vn">n° ${esc(d.n)}</span>
        ${lieu ? `<span class="vpill vloc">★ ${esc(lieu)}</span>` : ''}<span class="vpill nv-${n}">${esc(IA_NIV[n])}</span>${d._integral ? '<span class="vpill vint" title="L’expression figure dans le texte intégral de la décision, pas dans la fiche : ouvrez le texte intégral">Dans le texte intégral</span>' : ''}
        ${d.th.filter((t) => t !== 'Autre').map((t) => `<span class="vpill">${esc(t)}</span>`).join('')}
        ${d.pub === 'A' ? '<span class="vpill vleb" title="Publié au recueil Lebon">Lebon</span>' : d.pub === 'B' ? '<span class="vpill vleb" title="Mentionné aux tables du recueil Lebon">Tables</span>' : ''}</header>
      ${corps}
      ${!compact && d.som ? `<p class="vsom"><b>Titrage Lebon :</b> ${hl(d.som)}</p>` : ''}
      ${!compact && d.dp ? `<details class="vdp"><summary>Solution du juge${d.sol ? ' : ' + esc(d.sol) : ''}</summary><div class="legal">${esc(d.dp).replace(/\n/g, '<br>')}</div></details>` : ''}
      ${compact ? '' : `<div class="vsum" hidden></div><div class="vfull legal" hidden></div>`}
      <footer>${compact
        ? `<button class="linkish" data-vgo="${i}">Lire la fiche</button><a href="${esc(d.u)}" target="_blank" rel="noopener">Décision ↗</a>`
        : [d.src === 'JA' ? `<button class="linkish" data-vfull="${i}">Texte intégral</button>` : '',
          d.ia ? '' : `<button class="linkish" data-vsum="${i}">Résumer avec Albert</button>`,
          `<a href="${esc(d.u)}" target="_blank" rel="noopener">Ouvrir la décision ↗</a>`].join('')}</footer>
    </article>`;
  }
  async function renderVigie() {
    setSide(false);
    $('#read').className = 'pane readpane';
    if (!st.vigie) $('#read').innerHTML = '<div class="home vigie"><h1>Vigie PREV France</h1><p class="hint">Chargement des décisions…</p></div>';
    const V = await vigieLoad();
    if (!V) { $('#read').innerHTML = '<div class="home vigie"><h1>Vigie PREV France</h1><p class="hint">Veille indisponible pour le moment.</p></div>'; return; }
    const D = V.decisions;
    if (st.view.focusId) { st.view.focus = D.findIndex((d) => d.id === st.view.focusId); st.view.focusId = null; if (st.view.focus < 0) st.view.focus = null; }
    const f = vigieFiltres();
    const terms = f.q.trim() ? S.buildQuery(f.q, st.syn).terms : null;
    let idx = D.map((d, i) => i);
    D.forEach((d) => { d._integral = false; });
    const cleFull = vFullCle(f.q);
    let full = null, fullEnCours = false;
    if (terms) {
      const sc = st.vIdx.score(terms);
      const p = cleFull.length >= 3 ? vigieTexteIntegral(f.q) : null;
      if (p) { full = await Promise.race([p, new Promise((r) => setTimeout(() => r(undefined), 0))]); fullEnCours = full === undefined; }
      const integral = new Set();
      if (full) D.forEach((d, i) => { if (full.ids.has(d.id)) integral.add(i); });
      idx = idx.filter((i) => sc[i] > 0 || integral.has(i));
      integral.forEach((i) => { if (!(sc[i] > 0)) D[i]._integral = true; });
      if (fullEnCours) p.then(() => { if (st.view.v === 'vigie' && vFullCle(st.view.q || '') === cleFull) { const foc = document.activeElement && document.activeElement.id === 'vq'; st.view.keepScroll = true; renderVigie().then(() => { if (foc) { const i = $('#vq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); } });
    }
    idx = idx.filter((i) => {
      const d = D[i];
      if (f.nv === 'F' && vNiv(d) < 3) return false;
      if (f.nv === 'FM' && vNiv(d) < 2) return false;
      if (f.th && !d.th.includes(f.th)) return false;
      if (f.an && !d.d.startsWith(f.an)) return false;
      if (f.jur === 'LOC' && !vLocal(d)) return false;
      if (f.jur === 'CE' && d.jc !== 'CE') return false;
      if (f.jur === 'CAA' && !/^CAA/.test(d.jc)) return false;
      if (f.jur === 'TA' && !/^TA/.test(d.jc)) return false;
      return true;
    });
    const locaux = D.map((d, i) => i).filter((i) => vLocal(D[i]) && vNiv(D[i]) >= 2);
    const annees = [...new Set(D.map((d) => d.d.slice(0, 4)))].sort().reverse();
    const themes = ['Fermeture / police', 'Urbanisme (PC / AT)', 'Responsabilité', 'Exploitation / sanctions', 'Pénal'];
    const sel = (id, val, opts) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}"${v === val ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const filtre = !!(f.q || f.th || f.jur || f.an || f.nv !== 'FM');
    $('#read').innerHTML = `<div class="home vigie">
      <h1>Vigie PREV France</h1>
      <p class="lead">Les décisions de justice qui intéressent la prévention incendie en ERP : commissions de sécurité, avis, fermetures, permis et autorisations de travaux, responsabilités.
        ${D.length.toLocaleString('fr-FR')} décisions depuis ${esc(fmtDate(V.periode[0]))}${V.anciens ? ` (et ${V.anciens} grands arrêts plus anciens publiés au Lebon)` : ''}, mises à jour chaque matin (dernière : ${esc(fmtDate(V.maj))}).</p>
      ${!filtre && locaux.length ? `<section class="vbdx"><h2>★ En Gironde <small>${locaux.length} décisions</small></h2>
        <p class="hint">Affaires situées en Gironde (commune girondine, préfet ou SDIS de la Gironde), quel que soit le tribunal.</p>
        <div class="vgrid">${locaux.slice(0, 4).map((i) => vigieCard(D[i], i, null, true)).join('')}</div>
        <button class="linkish" data-vjur="LOC">Voir les ${locaux.length} décisions girondines</button></section>` : ''}
      <div class="vfilters">
        <input id="vq" type="search" placeholder="Rechercher : avis défavorable, hôtel, fermeture, type L, sous-commission…" value="${esc(f.q)}" aria-label="Rechercher dans la veille">
        ${sel('vjur', f.jur, [['', 'Toutes juridictions'], ['LOC', '★ Gironde'], ['CE', "Conseil d'État"], ['CAA', "Cours d'appel (CAA)"], ['TA', 'Tribunaux (TA)']])}
        ${sel('vnv', f.nv, [['FM', 'Utiles et essentielles'], ['F', 'Essentielles'], ['T', 'Toutes, hors sujet compris']])}
        ${sel('van', f.an, [['', 'Toutes années'], ...annees.map((a) => [a, a])])}
      </div>
      <div class="jchips"><button class="jchip" data-vth="" aria-pressed="${!f.th}">Tous thèmes</button>${themes.map((t) => `<button class="jchip" data-vth="${esc(t)}" aria-pressed="${t === f.th}">${esc(t)}</button>`).join('')}</div>
      ${terms ? `<p class="hint vinthint">${fullEnCours ? 'Recherche dans le texte intégral des décisions…' : full && full.erreur ? 'Texte intégral indisponible pour le moment : recherche dans les fiches seulement.' : full ? `Texte intégral (décisions depuis 2021) : ${D.filter((d) => d._integral).length} décision${D.filter((d) => d._integral).length > 1 ? 's' : ''} de plus trouvée${D.filter((d) => d._integral).length > 1 ? 's' : ''} dans le texte complet. Les décisions plus anciennes ne sont cherchées que dans leur fiche.` : ''}</p>` : ''}
      <p class="hint">${idx.length.toLocaleString('fr-FR')} décision${idx.length > 1 ? 's' : ''}${filtre ? ' pour ces filtres' : ''}. ${esc(V.sources)}. Résumés rédigés par IA à partir de la décision : une aide au tri, à vérifier avant de citer.</p>
      ${idx.slice(0, f.lim).map((i) => vigieCard(D[i], i, terms, false)).join('') || '<p class="hint">Aucune décision ne correspond.</p>'}
      ${idx.length > f.lim ? `<button class="linkish vmore" data-vmore="1">Afficher ${Math.min(40, idx.length - f.lim)} de plus (${idx.length - f.lim} restantes)</button>` : ''}
    </div>`;
    document.querySelectorAll('.vigie .vx, .vigie .vsom').forEach((el) => linkify(el, { legitext: '' }));
    const inp = $('#vq');
    inp.addEventListener('input', debounce(() => { st.view.q = inp.value; st.view.lim = 40; renderVigie().then(() => { const i = $('#vq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300));
    for (const [id, k] of [['vjur', 'jur'], ['vnv', 'nv'], ['van', 'an']]) $('#' + id).addEventListener('change', (e) => { st.view[k] = e.target.value; st.view.lim = 40; renderVigie(); });
    if (st.view.focus != null) { const el = $('#vd-' + st.view.focus); if (el) { el.classList.add('focus'); el.scrollIntoView({ block: 'center' }); } }
    else if (!st.view.keepScroll) $('#read').scrollTop = 0;
    st.view.keepScroll = false;
  }
  /* Texte intégral, lu directement dans l'open data de la justice administrative */
  async function vigieTexte(d) {
    if (d._txt) return d._txt;
    const r = await fetch(VJA + encodeURIComponent(`testView/openData/unHighlight/${d.xml}/${d.jc}/${d.n}`).replace(/%2F/g, '/'));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const h = j.decisions.body.hits.hits[0];
    d._txt = ((h && h._source.paragraph) || '').split('$$$').map((x) => x.trim()).filter(Boolean);
    return d._txt;
  }
  async function vigieFull(i, btn) {
    const d = st.vigie.decisions[i]; const box = $(`#vd-${i} .vfull`);
    if (!box.hidden) { box.hidden = true; btn.textContent = 'Texte intégral'; return; }
    btn.textContent = 'Chargement…';
    try {
      const paras = await vigieTexte(d);
      box.innerHTML = paras.map((p) => `<p>${esc(p)}</p>`).join('');
      const terms = st.view.q ? S.buildQuery(st.view.q, st.syn).terms : null;
      linkify(box, { legitext: '' }); if (terms) markTerms(box, terms);
      box.hidden = false; btn.textContent = 'Masquer le texte';
      const m = box.querySelector('mark'); if (m) m.scrollIntoView({ block: 'center' });
    } catch (e) { btn.textContent = 'Texte intégral'; toast('Texte indisponible : ' + (e.message || e)); }
  }
  async function vigieResume(i, btn) {
    const d = st.vigie.decisions[i]; const box = $(`#vd-${i} .vsum`);
    const llm = store.get('llm', {});
    if (!PONT.pret && !(llm.url && llm.key)) { toast('Albert n’est pas configuré : roue dentée → Réglages'); return; }
    btn.disabled = true; box.hidden = false; box.innerHTML = '<p class="hint">Albert lit la décision…</p>';
    let contenu = `${d.jn}, ${fmtDate(d.d)}, n° ${d.n}\n`;
    try { if (d.src === 'JA') contenu += (await vigieTexte(d)).join('\n').slice(0, 14000); } catch (e) { /* on se contente des extraits */ }
    if (contenu.length < 500) contenu += `${d.som ? 'Analyse : ' + d.som + '\n' : ''}Extrait : ${d.x}\nDispositif : ${d.dp}`;
    const corps = {
      model: llm.model || undefined, temperature: 0.1, messages: [
        { role: 'system', content: "Tu es juriste spécialisé en prévention incendie des établissements recevant du public (ERP) et tu écris pour des préventionnistes de SDIS. À partir de la décision fournie, et d'elle seule, donne en français : 1) Les faits et la question posée (2 phrases) ; 2) La solution du juge (1 à 2 phrases) ; 3) À retenir pour un préventionniste ou une commission de sécurité (2 phrases). Cite les articles du règlement de sécurité ou du CCH entre crochets s'ils figurent dans la décision. N'invente rien." },
        { role: 'user', content: contenu },
      ],
    };
    try {
      let txt;
      if (PONT.pret) txt = await pontChat(corps);
      else {
        const r = await fetch(llm.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + llm.key }, body: JSON.stringify(corps) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        txt = (await r.json()).choices[0].message.content;
      }
      box.innerHTML = `<div class="gen legal">${esc(txt).replace(/\n/g, '<br>')}</div><p class="hint">Résumé rédigé par Albert à partir de la décision : à vérifier avant diffusion.</p>`;
      linkify(box, { legitext: '' });
    } catch (e) {
      const cors = !PONT.pret && /failed to fetch|networkerror|load failed/i.test(e.message || '');
      box.innerHTML = `<p class="hint">${cors ? "Albert refuse les appels venant d'une page web : installez le script « Albert — pont » (voir les réglages)." : 'Albert n’a pas répondu (' + esc(e.message) + ').'}</p>`;
    }
    btn.disabled = false;
  }

  // ------------------------------------------------------------------ réglementation applicable (extraction par type et catégorie)
  const CAT_LBL = { 1: '1re', 2: '2e', 3: '3e', 4: '4e', 5: '5e' };
  const NIVEAUX = [-3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const nivLbl = (n) => (n < 0 ? `SS${n}` : n === 0 ? 'RDC' : `R+${n}`);
  function applNode(num) {
    if (!st.erpNum) {
      st.erpNum = new Map();
      for (const n of st.nodes) if (n.type === 'Article' && n.dom === 'ERP' && !st.erpNum.has(n.num)) st.erpNum.set(n.num, n);
    }
    return st.erpNum.get(num);
  }
  function artTitle(n) {
    const t = ((n && n.texte) || '').split('\n')[0].trim();
    return t && t.length < 110 && !t.startsWith('§') ? t : (n ? n.chemin.split(' › ').slice(-1)[0].replace(/^(Section|Sous-section|Chapitre) [^:]*: /, '') : '');
  }

  /* --- état du calculateur (persistant) --- */
  function calcState() {
    if (st.calc) return st.calc;
    const A = st.appl;
    let c = store.get('applCalc', null);
    if (!c || !Array.isArray(c.types) || !c.types.length) {
      const old = store.get('appl', {});
      c = { types: [old.t || 'L'], variants: {}, rows: [], cat: null, sommeil: null, filtre: true };
    }
    c.types = c.types.filter((x) => A.types.some((t) => t.code === x));
    if (!c.types.length) c.types = ['L'];
    c.rows = (c.rows || []).filter((r) => r && typeof r === 'object');
    if (c.filtre == null) c.filtre = true;
    st.calc = c;
    return c;
  }
  const saveCalc = () => store.set('applCalc', st.calc);
  const typeOf = (code) => st.appl.types.find((t) => t.code === code);
  const methOf = (id) => st.appl.methodes.find((m) => m.id === id);
  function methLabel(m, niv) {
    if (m.o === 'niveau') return niv <= 1 ? '1 personne pour 3 m²' : niv === 2 ? '1 personne pour 6 m²' : '1 personne pour 15 m²';
    return m.lab;
  }
  /* Articles de référence du calcul. En 5e catégorie, le mode de calcul propre au type ne s'applique
     que par le renvoi de PE 3, et PE 2 fixe les seuils du classement : les deux précèdent le type. */
  function refArt(m, ct) {
    if (!m) return '';
    if (ct || /^PE /.test(m.ref) || currentCat() !== 5) return m.ref;
    return `PE 2, PE 3 et ${m.ref}`;
  }
  function methK(m, niv) {
    if (m.o === 'niveau') return niv <= 1 ? 1 / 3 : niv === 2 ? 1 / 6 : 1 / 15;
    return m.k;
  }
  /* Effectifs d'une ligne : {pub, pers, calc (public calculé), cumul} */
  function rowEff(r) {
    const m = methOf(r.m);
    const q = parseFloat(String(r.q || '').replace(',', '.')) || 0;
    const calc = m ? Math.ceil(q * methK(m, +r.niv) - 1e-9) : 0;
    const persCalc = m && m.kp ? Math.ceil(q * m.kp - 1e-9) : 0;
    const pub = r.pub !== '' && r.pub != null ? (+r.pub || 0) : calc;
    const pers = r.pers !== '' && r.pers != null ? (+r.pers || 0) : persCalc;
    const ct = !!(m && m.o === 'ct');
    return { pub: ct ? 0 : pub, pers, calc: ct ? 0 : calc, persCalc, cumul: !(m && (m.o === 'noncumul' || ct)), ct, m };
  }
  function seuilNum(v) { const x = parseInt(v, 10); return isNaN(x) ? null : x; }
  /* Classement : catégorie calculée et justification */
  function classer() {
    const c = calcState();
    const rows = c.rows.filter((r) => r.m);
    if (!rows.length) return null;
    const per = {}; let pub = 0, pers = 0, ss = 0, et = 0; const lvEt = new Set();
    for (const r of rows) {
      const e = rowEff(r); if (!e.cumul) continue;
      const t = (e.m && e.m.t) || r.t;
      const p = (per[t] = per[t] || { pub: 0, ss: 0, et: 0, res: 0, lv: new Set(), bas: false });
      p.pub += e.pub; pub += e.pub; pers += e.pers;
      if (+r.niv <= 0) p.bas = true;
      if (+r.niv < 0) { p.ss += e.pub; ss += e.pub; }
      if (+r.niv > 0) { p.et += e.pub; et += e.pub; p.lv.add(+r.niv); lvEt.add(+r.niv); }
      if (e.m && e.m.o === 'res') p.res += e.pub;
    }
    const why = []; const alerts = [];
    // un type est-il, à lui seul, au 1er groupe (PE 2) ?
    const g1Type = {};
    for (const [code, p] of Object.entries(per)) {
      const t = typeOf(code); if (!t || !t.seuils.length) continue;
      const v = (t.var || [{ rows: t.seuils.map((_, i) => i) }])[c.variants[code] || 0] || { rows: [0] };
      for (const ri of v.rows) {
        const row = t.seuils[ri]; if (!row) continue;
        const sSS = seuilNum(row[1]), sEt = row[2].startsWith('1 (') ? (p.lv.size === 1 && !p.bas ? 20 : 1) : seuilNum(row[2]), sTot = seuilNum(row[3]);
        if (row[1] === 'interdit' && p.ss > 0) alerts.push(`${code} : ${row[0]} interdits en sous-sol (PE 2)`);
        const base = /résidents/.test(row[0]) ? p.res : p.pub;
        if (sTot != null && base >= sTot) { g1Type[code] = `${code} : ${/résidents/.test(row[0]) ? 'résidents' : 'public'} ${base} ≥ ${sTot} (PE 2, ${row[0].toLowerCase()})`; break; }
        if (sSS != null && p.ss >= sSS) { g1Type[code] = `${code} : public en sous-sol ${p.ss} ≥ ${sSS} (PE 2)`; break; }
        if (sEt != null && p.et >= sEt) { g1Type[code] = `${code} : public en étages ${p.et} ≥ ${sEt} (PE 2)`; break; }
      }
    }
    const types = Object.keys(per);
    let groupe1 = false;
    if (types.length > 1) {
      if (ss >= 50) why.push(`public en sous-sol ${ss} ≥ 50 (GN 2 § 2, types différents)`);
      if (et >= 100) why.push(`public en étages ${et} ≥ 100 (GN 2 § 2)`);
      if (pub >= 200) why.push(`public total ${pub} ≥ 200 (GN 2 § 2)`);
      for (const w of Object.values(g1Type)) why.push(`${w}, donc 4e catégorie au moins (GN 2 § 2)`);
      groupe1 = why.length > 0;
    } else {
      const w = Object.values(g1Type)[0];
      if (w) { why.push(w); groupe1 = true; }
      const t = typeOf(types[0]);
      if (t && !t.seuils.length) { why.push(`type ${t.code} : pas de seuil de 5e catégorie dans PE 2, classement selon R. 143-19`); groupe1 = true; }
    }
    let cat;
    if (!groupe1) {
      cat = 5;
      why.push(`public ${pub} sous les seuils ${types.length > 1 ? 'de GN 2 § 2 (50 en sous-sol, 100 en étages, 200 au total)' : 'du 1er groupe (PE 2)'} : 5e catégorie, le personnel n'intervient pas (GN 1 § 2 b)`);
    } else {
      const tot = pub + pers;
      cat = tot > 1500 ? 1 : tot > 700 ? 2 : tot > 300 ? 3 : 4;
      why.push(`effectif public ${pub} + personnel ${pers} = ${tot} : ${CAT_LBL[cat]} catégorie (R. 143-19)`);
    }
    return { cat, pub, pers, tot: pub + pers, ss, et, why, alerts, per };
  }
  function currentCat() {
    const c = calcState();
    if (c.cat) return c.cat;
    const r = classer();
    return r ? r.cat : 3;
  }

  /* --- filtrage par catégorie : passages et articles --- */
  const ORDW = { premi: 1, deuxi: 2, troisi: 3, quatri: 4, cinqui: 5 };
  const CAT_RX = /\b((?:[1-5](?:re|er|ère|e|ème)|premi[èe]re|deuxi[èe]me|troisi[èe]me|quatri[èe]me|cinqui[èe]me)(?:\s*(?:,|et|à|ou)\s*(?:de\s+)?(?:la\s+)?(?:[1-5](?:re|er|ère|e|ème)|premi[èe]re|deuxi[èe]me|troisi[èe]me|quatri[èe]me|cinqui[èe]me))*\s+cat[ée]gories?|(?:deux|trois|quatre) premi[èe]res cat[ée]gories)/gi;
  const NEG_RX = /(sauf|à l'exception|exception faite|excepté|autres? que|hormis|non applicables?|ne s'applique pas|ne sont pas applicables|dispensés?)[^.;]{0,50}$/i;
  const LIQ_RX = /(liquides?|combustibles?|alcools?|produits?|gaz)\s+(?:inflammables?\s+)?(?:de\s+)?(?:la\s+)?$/i;
  function catsIn(s) {
    if (/quatre premi/i.test(s)) return [1, 2, 3, 4];
    if (/trois premi/i.test(s)) return [1, 2, 3];
    if (/deux premi/i.test(s)) return [1, 2];
    const out = []; let range = false;
    for (const m of s.matchAll(/([1-5])(?:re|er|ère|e|ème)|(premi|deuxi|troisi|quatri|cinqui)[èe]|\s(à)\s/gi)) {
      if (m[3]) { range = true; continue; }
      const v = m[1] ? +m[1] : ORDW[S.fold(m[2])];
      if (!v) continue;
      if (range && out.length) { for (let i = out[out.length - 1] + 1; i <= v; i++) out.push(i); range = false; } else out.push(v);
    }
    return out;
  }
  /* Catégories visées par un texte (null si aucune). lead : seulement au début du texte */
  function scopeOf(txt, lead) {
    CAT_RX.lastIndex = 0; let m; let res = null;
    while ((m = CAT_RX.exec(txt))) {
      const before = txt.slice(Math.max(0, m.index - 60), m.index);
      if (LIQ_RX.test(before)) continue;
      if (lead && m.index > 110) break;
      let cs = catsIn(m[0]);
      if (NEG_RX.test(before)) cs = [1, 2, 3, 4, 5].filter((x) => !cs.includes(x));
      res = (res || []).concat(cs);
    }
    return res;
  }
  /* Applicabilité des lignes d'un texte : [{t, ok}] (ok null = neutre) */
  function blocksScope(lines, cat) {
    let scope = null;
    return lines.map((t) => {
      const s = t.trim();
      const head = /^(§|paragraphe|article|[IVX]+\.|\d+°)/i.test(s);
      const sc = scopeOf(s, true);
      if (sc) { scope = /:\s*$/.test(s) ? sc : null; return { t, ok: sc.includes(cat) }; }
      if (head) scope = null;
      if (scope && /^(-|–|•|[a-z]\)|\d+\))/.test(s)) return { t, ok: scope.includes(cat) };
      if (scope && !/^(-|–|•|[a-z]\)|\d+\))/.test(s)) scope = null;
      return { t, ok: null };
    });
  }
  /* L'article vise-t-il la catégorie ? true / false (exclu) */
  function artApplies(n, cat) {
    if (!n) return true;
    const key = n.id + ':' + cat;
    st.artCat = st.artCat || new Map();
    if (st.artCat.has(key)) return st.artCat.get(key);
    const lines = (n.texte || '').split('\n').filter((l) => l.trim());
    let ok = true;
    const tsc = lines.length ? scopeOf(lines[0], true) : null;
    if (tsc && lines[0].length < 140) ok = tsc.includes(cat);
    else if (lines.length > 1) {
      const b = blocksScope(lines.slice(1), cat);
      const scoped = b.filter((x) => x.ok !== null);
      if (scoped.length && scoped.length === b.length && scoped.every((x) => !x.ok)) ok = false;
    }
    st.artCat.set(key, ok);
    return ok;
  }
  /* Applique le filtre aux blocs rendus d'un article */
  function filterDom(el, cat, filtre) {
    const blocks = [...el.children].flatMap((b) => (b.tagName === 'TABLE' ? [...b.querySelectorAll('tr')] : [b]));
    const lines = blocks.map((b) => (b.tagName === 'TR' ? (b.cells[0] ? b.cells[0].textContent : '') : b.textContent));
    const sc = blocksScope(lines, cat);
    let hid = [];
    const flush = (after) => {
      if (!hid.length) return;
      const stub = document.createElement('p');
      stub.className = 'offstub';
      const n = hid.length; const grp = hid;
      const lab = `${n} passage${n > 1 ? 's' : ''} visant une autre catégorie, masqué${n > 1 ? 's' : ''} · afficher`;
      stub.textContent = lab;
      stub.onclick = () => { grp.forEach((b) => b.classList.remove('offcat')); stub.remove(); };
      grp[0].before(stub); hid = [];
    };
    sc.forEach((x, i) => {
      const b = blocks[i];
      if (x.ok === false && b.tagName === 'TR') { if (hid.length) flush(hid[0]); b.classList.add('offsoft'); return; }
      if (x.ok === false) { b.classList.add(filtre ? 'offcat' : 'offsoft'); if (filtre) hid.push(b); else flush(b); }
      else { if (hid.length) flush(hid[0]); if (x.ok) b.classList.add('oncat'); }
    });
    if (hid.length) flush(hid[0]);
  }
  function markCats(el, cat, eff) {
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const todo = [];
    while (tw.nextNode()) todo.push(tw.currentNode);
    const RX = new RegExp(CAT_RX.source + '|(?:plus de|moins de|au moins|au-delà de|au-dessus de|supérieure? à|inférieure? à|jusqu\'à|à partir de)\\s+\\d[\\d\\s]*\\s(?:personnes|places)', 'gi');
    for (const tn of todo) {
      const s = tn.nodeValue; RX.lastIndex = 0; let m, last = 0, frag = null;
      while ((m = RX.exec(s))) {
        const isCat = /cat[ée]gorie/i.test(m[0]);
        if (isCat && LIQ_RX.test(s.slice(Math.max(0, m.index - 60), m.index))) continue;
        frag = frag || document.createDocumentFragment();
        frag.append(s.slice(last, m.index));
        const mk = document.createElement('mark');
        if (isCat) mk.className = 'catm' + (catsIn(m[0]).includes(cat) ? ' on' : '');
        else { mk.className = 'effm'; if (eff) mk.title = `Effectif calculé de l'établissement : ${eff} personnes`; }
        mk.textContent = m[0]; frag.append(mk); last = m.index + m[0].length;
      }
      if (frag) { frag.append(s.slice(last)); tn.replaceWith(frag); }
    }
  }

  /* --- rubriques fusionnées pour plusieurs types --- */
  function applRows(codes, cat, sommeil) {
    const A = st.appl;
    const ts = codes.map(typeOf).filter(Boolean);
    const anyII = ts.some((t) => t.livre === 'II');
    const g2 = cat === 5;
    const base = anyII ? (g2 ? A.rub2 : A.rub1) : A.rub1;
    const rows = base.map((r) => ({ c: r.c, id: r.id, t: r.t, dg: anyII ? r.dg.concat(g2 && sommeil ? (A.sommeil[r.id] || []) : []) : r.dg.filter((n) => /^(GN|R1)/.test(n)), dp: [] }));
    for (const t of ts) {
      const useII5 = g2 && t.livre === 'II';
      const src = useII5 ? (t.dp5 || {}) : t.dp;
      for (const [id, nums] of Object.entries(src)) {
        let host = rows.find((r) => r.id === id);
        if (!host) {
          const r1 = A.rub1.find((r) => r.id === id);
          host = rows.find((r) => r1 && r.c === r1.c);
          if (!host && r1) { host = { c: r1.c, id: r1.id, t: r1.t, dg: [], dp: [] }; rows.push(host); }
          if (!host) host = rows[0];
        }
        host.dp = host.dp.concat(nums);
      }
    }
    if (!anyII) return rows.filter((r) => r.c === 'Classement et généralités' || r.dp.length);
    return rows;
  }
  function applAutres(codes, cat) {
    return codes.map(typeOf).filter(Boolean).flatMap((t) => ((cat === 5 && t.livre === 'II') ? (t.autres5 || []) : t.autres).map((a) => ({ s: `${t.code} · ${a.s}`, n: a.n })));
  }
  function chipHTML(num, kind, cat) {
    const n = applNode(num);
    if (!n) return `<span class="an ${kind} miss" title="Absent de la base">${esc(num)}</span>`;
    const off = cat && !artApplies(n, cat);
    return `<button class="an ${kind}${off ? ' off' : ''}" data-ref="${n.id}" title="${esc(artTitle(n))}${off ? ` (ne vise pas la ${CAT_LBL[cat]} catégorie)` : ''}">${esc(dispNum(n))}</button>`;
  }
  function textsHTML(nums, kind) {
    return nums.map((num) => {
      const n = applNode(num); if (!n) return '';
      return `<div class="atx ${kind}" data-atx="${n.id}"><div class="atx-h"><button class="an ${kind}" data-open="${n.id}" title="Lire dans le texte">${esc(dispNum(n))}</button><span>${esc(artTitle(n))}</span></div><div class="legal">${safeHTML(n.html, n.texte, { titre: artTitle(n) })}</div></div>`;
    }).join('');
  }
  function illusFor(nums) {
    const seen = new Set(); const out = [];
    for (const num of nums) for (const f of (st.illusBy && st.illusBy.get(illusKey('ERP', num))) || []) if (!seen.has(f.id)) { seen.add(f.id); out.push(f); }
    return out;
  }

  /* --- tableau d'effectif --- */
  const rid = () => Math.random().toString(36).slice(2, 9);
  const TYPE_LBL = (code) => (code === 'CT' ? 'CT' : code);
  function methOptions(code, sel) {
    const ms = st.appl.methodes.filter((m) => m.t === code);
    return ms.map((m) => `<option value="${m.id}"${m.id === sel ? ' selected' : ''}>${esc(m.ref)} : ${esc(m.o === 'niveau' ? 'selon le niveau (1/3, 1/6, 1/15 m²)' : m.lab)}</option>`).join('');
  }
  /* Types ERP du tableau, du plus fort effectif au plus faible (le premier est le type principal) */
  function rowTypes() {
    const c = calcState(); const eff = {};
    for (const r of c.rows) if (r.m && r.t !== 'CT') { const e = rowEff(r); eff[r.t] = (eff[r.t] || 0) + e.pub + e.pers + 1e-3; }
    return Object.keys(eff).sort((a, b) => eff[b] - eff[a]);
  }
  function tabsHTML(tab) {
    const T = [['eff', '1. Effectif et catégorie'], ['deg', '2. Dégagements'], ['reg', '3. Réglementation applicable']];
    return `<div class="apl-tabs" role="tablist">${T.map(([k, l]) => `<button role="tab" class="apl-tab" data-apltab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</div>`;
  }
  function calcHTML() {
    const c = calcState();
    const all = st.appl.types.map((t) => t.code).concat(['CT']);
    const used = rowTypes();
    const order = used.concat(all.filter((x) => !used.includes(x)));
    const rows = c.rows.map((r, i) => {
      const e = rowEff(r); const m = e.m;
      return `<tr data-row="${i}" class="${m && m.o === 'noncumul' ? 'noncumul' : ''}${e.ct ? ' ctrow' : ''}">
        <td><select data-f="niv" aria-label="Niveau">${NIVEAUX.map((n) => `<option value="${n}"${+r.niv === n ? ' selected' : ''}>${nivLbl(n)}</option>`).join('')}</select></td>
        <td><input data-f="loc" value="${esc(r.loc || '')}" placeholder="Désignation du local" aria-label="Locaux"></td>
        <td><select data-f="t" aria-label="Type">${order.map((x) => `<option value="${x}"${x === r.t ? ' selected' : ''}>${x === 'CT' ? 'CT (Code du travail)' : x}</option>`).join('')}</select></td>
        <td><select data-f="m" class="msel" aria-label="Mode de calcul">${methOptions(r.t, r.m)}</select><div class="mlab" data-mlab></div></td>
        <td class="q"><input data-f="q" inputmode="decimal" value="${esc(r.q || '')}" aria-label="Quantité"><span class="u">${esc(m ? m.u : '')}</span></td>
        <td class="n"><input data-f="pub" inputmode="numeric" value="${esc(r.pub ?? '')}" placeholder="${e.calc}" aria-label="Effectif public"${e.ct ? ' disabled' : ''}></td>
        <td class="n"><input data-f="pers" inputmode="numeric" value="${esc(r.pers ?? '')}" placeholder="${e.persCalc}" aria-label="Effectif personnel"></td>
        <td class="n tot" data-tot></td>
        <td><button class="x" data-calcdel="${i}" title="Supprimer la ligne" aria-label="Supprimer la ligne">×</button></td></tr>`;
    }).join('');
    const vars = used.map(typeOf).filter((t) => t && t.var).map((t) => `<label class="cvar">${esc(t.code)} : <select data-var="${t.code}">${t.var.map((v, i) => `<option value="${i}"${(c.variants[t.code] || 0) === i ? ' selected' : ''}>${esc(v.l)}</option>`).join('')}</select></label>`).join('');
    return `<div class="calc-head"><h2>Effectif et catégorie</h2><div class="cvars">${vars}</div></div>
      <div class="ctab-wrap"><table class="ctab"><thead><tr><th>Niveau</th><th>Locaux</th><th>Type</th><th>Article et mode de calcul</th><th>Quantité</th><th>Public</th><th>Personnel</th><th>Total</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="9" class="empty">Ajoutez un local : niveau, désignation, type, mode de calcul et quantité. L'effectif public se calcule ; vous pouvez le remplacer par une valeur déclarée. Type CT : locaux réservés aux travailleurs, hors classement ERP.</td></tr>`}</tbody>
      <tfoot><tr><td colspan="5">TOTAL ERP</td><td class="n" data-sum="pub"></td><td class="n" data-sum="pers"></td><td class="n" data-sum="tot"></td><td></td></tr><tr class="ctsum" data-ctsum hidden><td colspan="5">Code du travail (hors classement)</td><td class="n">—</td><td class="n" data-sum="ct"></td><td class="n" data-sum="ctt"></td><td></td></tr></tfoot></table></div>
      <div class="calc-bar"><button class="btn ghost" data-calcadd="same">+ Local au même niveau</button><button class="btn ghost" data-calcadd="up">+ Niveau au-dessus</button><button class="btn ghost" data-calcadd="down">+ Niveau en dessous</button>
        <span class="sp"></span><button class="btn ghost" data-calcclear="1">Vider</button><button class="btn ghost" data-copyprev="eff">Copier pour OpenOffice</button></div>
      <div class="calc-res" data-res></div>
      <div class="calc-go"><button class="btn" data-apltab="deg">Calculer les dégagements</button><button class="btn primary" data-generate="1">Générer la réglementation</button></div>
      <p class="hint calc-note">Arrondi à l'unité supérieure par ligne. Personnel : à compter s'il ne dispose pas de dégagements indépendants (R. 143-19, GN 1 § 2 b) ; il n'intervient pas pour la 5e catégorie. J 2 et U 2 incluent le personnel dans le calcul forfaitaire. Locaux réservés aux travailleurs avec dégagements propres : type CT, hors classement, dégagements selon le Code du travail.</p>`;
  }
  function refreshCalc() {
    const c = calcState(); const box = $('#aplPane'); if (!box || c.tab !== 'eff') return;
    let sp = 0, spe = 0, ct = 0;
    c.rows.forEach((r, i) => {
      const tr = box.querySelector(`tr[data-row="${i}"]`); if (!tr) return;
      const e = rowEff(r);
      tr.querySelector('[data-f="pub"]').placeholder = e.calc;
      tr.querySelector('[data-f="pers"]').placeholder = e.persCalc;
      tr.querySelector('[data-tot]').textContent = e.cumul ? e.pub + e.pers : `(${e.pub + e.pers})`;
      const ml = tr.querySelector('[data-mlab]'); if (ml && e.m) ml.innerHTML = `<b>${esc(refArt(e.m, e.ct))}</b> ${esc(methLabel(e.m, +r.niv))}`;
      if (e.ct) ct += e.pers; else if (e.cumul) { sp += e.pub; spe += e.pers; }
    });
    box.querySelector('[data-sum="pub"]').textContent = sp;
    box.querySelector('[data-sum="pers"]').textContent = spe;
    box.querySelector('[data-sum="tot"]').textContent = sp + spe;
    box.querySelector('[data-ctsum]').hidden = !ct;
    box.querySelector('[data-sum="ct"]').textContent = ct;
    box.querySelector('[data-sum="ctt"]').textContent = ct;
    const r = classer();
    const res = box.querySelector('[data-res]');
    if (!r) { res.innerHTML = '<p class="hint">La catégorie sera calculée dès qu\'une ligne ERP a un mode de calcul.</p>'; return; }
    const man = c.cat && c.cat !== r.cat;
    res.innerHTML = `<div class="cres"><span class="ccat">${CAT_LBL[r.cat]}<small>catégorie</small></span><div><b>${r.cat === 5 ? '2e groupe (livre III)' : '1er groupe (livre II)'} · type${rowTypes().length > 1 ? 's' : ''} ${esc(rowTypes().join(', '))}</b>
      <ul>${r.why.map((w) => `<li>${esc(w)}</li>`).join('')}${r.alerts.map((w) => `<li class="alert">${esc(w)}</li>`).join('')}</ul>
      ${man ? `<p class="man">Catégorie forcée à la ${CAT_LBL[c.cat]} pour l'extraction. <button class="linkish" data-calcauto="1">Revenir à la catégorie calculée</button></p>` : ''}</div></div>`;
  }
  function bindCalc() {
    const box = $('#aplPane'); if (!box) return;
    const c = calcState();
    box.oninput = (ev) => {
      if (c.tab === 'deg') { degInput(ev); return; }
      const tr = ev.target.closest('tr[data-row]'); const f = ev.target.dataset.f;
      if (!tr || !f || ev.target.tagName === 'SELECT') return;
      c.rows[+tr.dataset.row][f] = ev.target.value; saveCalc(); refreshCalc();
    };
    box.onchange = (ev) => {
      if (c.tab === 'deg') { degChange(ev); return; }
      const v = ev.target.dataset.var;
      if (v) { c.variants[v] = +ev.target.value; saveCalc(); refreshCalc(); return; }
      const tr = ev.target.closest('tr[data-row]'); const f = ev.target.dataset.f;
      if (tr && f) {
        const r = c.rows[+tr.dataset.row]; r[f] = ev.target.value;
        if (f === 't') { const m0 = st.appl.methodes.find((m) => m.t === r.t); r.m = m0 ? m0.id : ''; r.pub = ''; r.pers = ''; }
        if (f === 'm') { r.pub = ''; r.pers = ''; }
        saveCalc();
        if (f === 't' || f === 'm' || f === 'niv') renderPane();
      }
    };
  }
  function addRow(where) {
    const c = calcState(); const last = c.rows[c.rows.length - 1];
    const niv = last ? +last.niv + (where === 'up' ? 1 : where === 'down' ? -1 : 0) : 0;
    const t = last ? last.t : c.types[0];
    const m0 = (last && last.t === t && methOf(last.m)) || st.appl.methodes.find((m) => m.t === t);
    c.rows.push({ id: rid(), niv: Math.max(-3, Math.min(10, niv)), loc: '', t, m: m0 ? m0.id : '', q: '', pub: '', pers: '' });
    saveCalc(); renderPane();
    const ins = $$('#aplPane [data-f="loc"]'); if (ins.length) ins[ins.length - 1].focus();
  }
  const $$ = (s) => [...document.querySelectorAll(s)];

  /* --- dégagements --- */
  const fr = (x) => String(Math.round(x * 100) / 100).replace('.', ',');
  function upOf(e) { return e <= 100 ? 0 : Math.ceil(e / 100) + (e <= 500 ? 1 : 0); }
  function nbOf(e) { return e <= 500 ? 2 : 2 + Math.ceil((e - 500) / 500); }
  /* Exigence réglementaire : {s, u, ns, nu, mode:'up'|'w', wmin:[...], ref, note} */
  function exigence(eff, kind, groupe, ct, h8) {
    if (!eff) return null;
    if (ct) {
      const neuf = calcState().ctMode !== 'existant';
      // R. 4216-8 est abrogé au 1er janvier 2027 (décret n° 2025-1100) : règles reprises par le CCH (R. 144-10) et le règlement de sécurité des bâtiments à usage professionnel
      const R8 = new Date() >= new Date('2027-01-01') ? 'R. 144-10 CCH et règlement BUP (ex-R. 4216-8)' : 'R. 4216-8';
      if (neuf) {
        if (eff < 20) return { s: '1', u: '1', ns: 1, nu: 1, mode: 'up', ref: R8 };
        if (eff <= 50) return { s: '1 + 1 acc.', u: '1', ns: 2, nu: 1, mode: 'up', ref: R8, note: 'ou 1 dégagement de 2 UP si parcours ≤ 25 m, hors sous-sol' };
        if (eff <= 100) return { s: '2', u: '2', ns: 2, nu: 2, mode: 'up', ref: R8, note: 'ou 1 + 1 accessoire' };
        return { s: String(nbOf(eff)), u: String(Math.max(3, Math.ceil(eff / 100) + (eff <= 500 ? 1 : 0))), ns: nbOf(eff), nu: Math.ceil(eff / 100) + (eff <= 500 ? 1 : 0), mode: 'up', ref: R8 };
      }
      const w = eff < 20 ? 0.8 : eff <= 100 ? 1.5 : eff <= 300 ? 2 : eff <= 500 ? 2.5 : 2.5 + 0.5 * Math.ceil((eff - 500) / 100);
      const n = eff <= 100 ? 1 : eff <= 500 ? 2 : 2 + Math.ceil((eff - 500) / 500);
      return { s: String(n), u: `${fr(w)} m au total`, ns: n, nu: 0, mode: 'w', wsum: w, wmin: [0.8], ref: 'R. 4227-5' };
    }
    if (groupe === 2 && eff <= 300) {
      const esc1 = kind === 'escE';
      if (eff < 20) return { s: '1', u: '0,90 m', ns: 1, mode: 'w', alt: [[0.9]], ref: 'PE 11 § 3 a)' };
      if (eff <= 50) {
        if (esc1) return { s: h8 ? '1 + 1 acc.' : '1', u: '0,90 m', ns: h8 ? 2 : 1, mode: 'w', alt: [[0.9]], ref: 'PE 11 § 3 b)', note: h8 ? 'escalier unique complété par un accessoire (plancher > 8 m)' : 'escalier unique' };
        return { s: '1 ou 2', u: '1,40 m (sortie directe, ≤ 25 m) ou 0,90 m + 0,60 m', ns: 1, mode: 'w', alt: [[1.4], [0.9, 0.6]], ref: 'PE 11 § 3 b)' };
      }
      if (eff <= 100) return { s: '2', u: '2 × 0,90 m ou 1,40 m + 0,60 m', ns: 2, mode: 'w', alt: [[0.9, 0.9], [1.4, 0.6]], ref: 'PE 11 § 3 c)' };
      if (eff <= 200) return { s: '2', u: '1,40 m + 0,90 m', ns: 2, mode: 'w', alt: [[1.4, 0.9]], ref: 'PE 11 § 3 d)' };
      return { s: '2', u: '2 × 1,40 m', ns: 2, mode: 'w', alt: [[1.4, 1.4]], ref: 'PE 11 § 3 e)' };
    }
    const ref = groupe === 2 ? 'PE 11 § 5 et CO 38' : 'CO 38';
    if (eff < 20) return { s: '1', u: '1', ns: 1, nu: 1, mode: 'up', ref };
    if (eff <= 50) {
      if (kind === 'escE') return { s: h8 ? '1 + 1 acc.' : '1', u: '1', ns: h8 ? 2 : 1, nu: 1, mode: 'up', ref: 'CO 38 § 1 b)', note: 'escalier d\'1 UP' + (h8 ? ' complété par un accessoire (plancher > 8 m)' : '') };
      return { s: '1 + 1 acc.', u: '1 + 1 acc.', ns: 2, nu: 1, mode: 'up', ref: 'CO 38 § 1 b)' };
    }
    if (eff <= 100) return { s: '2', u: '1 UP chacune', ns: 2, nu: 2, mode: 'up', ref: 'CO 38 § 1 c)', note: 'ou 1 × 2 UP + 1 accessoire' };
    const n = nbOf(eff), u = upOf(eff);
    return { s: String(n), u: String(u), ns: n, nu: u, mode: 'up', ref: 'CO 38 § 1 d)', note: eff > 200 ? 'dégagements de 2 UP au moins (CO 36 § 3)' : '' };
  }
  function widths(txt) { return String(txt || '').split(/[+;/]|et/).map((x) => parseFloat(x.replace(',', '.').replace(/[^\d.]/g, ''))).filter((x) => x > 0).sort((a, b) => b - a); }
  function observe(ex, real) {
    if (!ex || !real || (real.s === '' && real.u === '') || real.s == null) return { t: '', k: '' };
    const ns = +real.s || 0;
    if (ex.mode === 'up') {
      const nu = +String(real.u).replace(',', '.') || 0;
      if (ns < ex.ns || nu < ex.nu) return { t: 'Insuffisant', k: 'ko' };
      if (ns === ex.ns && nu === ex.nu) return { t: 'Dimensionné', k: 'ok' };
      if (ns > ex.ns) return { t: 'En excédent', k: 'plus' };
      return { t: "En excédent d'UP", k: 'plus' };
    }
    const w = widths(real.u);
    if (ex.wsum != null) {
      const sum = w.reduce((a, b) => a + b, 0);
      if (ns < ex.ns || sum + 1e-6 < ex.wsum || w.some((x) => x < 0.8)) return { t: 'Insuffisant', k: 'ko' };
      return ns > ex.ns || sum > ex.wsum + 1e-6 ? { t: 'En excédent', k: 'plus' } : { t: 'Dimensionné', k: 'ok' };
    }
    const ok = ex.alt.some((a) => a.every((x, i) => (w[i] || 0) + 1e-6 >= x));
    if (!ok) return { t: 'Insuffisant', k: 'ko' };
    const exact = ex.alt.some((a) => a.length === w.length && a.every((x, i) => Math.abs(w[i] - x) < 1e-6));
    if (exact) return { t: 'Dimensionné', k: 'ok' };
    const need = Math.min(...ex.alt.map((a) => a.length));
    return w.length > need ? { t: 'En excédent', k: 'plus' } : { t: 'En excédent de largeur', k: 'plus' };
  }
  /* Lignes du tableau des dégagements, regroupées par niveau (du plus haut au plus bas) */
  function degModel() {
    const c = calcState();
    const cat = currentCat(); const groupe = cat === 5 ? 2 : 1;
    const h8 = !!c.h8;
    const rows = c.rows.filter((r) => r.m).map((r) => { if (!r.id) r.id = rid(); const e = rowEff(r); return { r, e, eff: e.pub + e.pers, niv: +r.niv }; });
    const nivs = [...new Set(rows.map((x) => x.niv))].sort((a, b) => b - a);
    const lvEff = {}; for (const n of nivs) lvEff[n] = rows.filter((x) => x.niv === n && x.e.cumul && !x.e.ct).reduce((k, x) => k + x.eff, 0);
    const out = [];
    for (const n of nivs) {
      const loc = rows.filter((x) => x.niv === n);
      const erp = loc.filter((x) => !x.e.ct);
      /* Un seul local saisi pour le niveau : l'instructeur a regroupé le niveau entier. La ligne du
         local ferait double emploi avec celle du niveau — on ne parle plus qu'en niveau. */
      const regroupe = erp.length === 1 && erp[0].e.cumul;
      for (const x of loc) {
        if (regroupe && !x.e.ct) continue;
        const ex = exigence(x.eff, 'local', groupe, x.e.ct, h8);
        out.push({ kind: 'loc', key: x.r.id, niv: n, loc: x.r.loc || (x.e.m ? x.e.m.lab : ''), eff: x.eff, cum: null, ex, ct: x.e.ct, nc: !x.e.cumul && !x.e.ct });
      }
      if (!erp.length) continue;
      const cum = n > 0 ? nivs.filter((k) => k >= n).reduce((k, m) => k + lvEff[m], 0) : n < 0 ? nivs.filter((k) => k <= n).reduce((k, m) => k + lvEff[m], 0) : nivs.reduce((k, m) => k + lvEff[m], 0);
      let base = cum;
      const depth = parseFloat(String((c.depth || {})[n] || '').replace(',', '.')) || 0;
      let maj = '';
      if (n < 0 && depth > 2 && cum > 100) { base = Math.ceil(Math.ceil(cum / 100) * 100 * (1 + 0.1 * Math.ceil(depth - 2)) - 1e-9); maj = `effectif théorique ${base} (CO 39 § 2 : arrondi à la centaine, + 10 % par mètre au-delà de 2 m)`; }
      const kind = n > 0 ? 'escE' : n < 0 ? 'escS' : 'rdc';
      const ex = exigence(base, kind, groupe, false, h8);
      const lab = n === 0
        ? (regroupe ? 'Sorties du niveau' : 'Total (sorties)')
        : (regroupe ? 'Escaliers du niveau' : 'Total (escaliers)');
      out.push({ kind: 'tot', key: 'L' + n, niv: n, loc: lab, eff: lvEff[n], cum: cum !== lvEff[n] ? cum : null, ex, maj });
    }
    if (nivs.length && !nivs.includes(0)) {
      const tot = nivs.reduce((k, m) => k + lvEff[m], 0);
      out.push({ kind: 'tot', key: 'ALL', niv: null, loc: 'Ensemble de l\'établissement', eff: tot, cum: null, ex: exigence(tot, 'rdc', groupe, false, h8) });
    }
    return { out, groupe, cat };
  }
  function degHTML() {
    const c = calcState(); c.deg = c.deg || {};
    const { out, groupe, cat } = degModel();
    const anyCT = out.some((x) => x.ct);
    if (!out.length) return `<div class="calc-head"><h2>Dégagements</h2></div><p class="empty">Remplissez d'abord l'onglet « Effectif et catégorie » : les dégagements se calculent local par local, puis par niveau (escaliers en étage et en sous-sol, sorties au rez-de-chaussée).</p>`;
    const anySS = out.some((x) => x.niv < 0 && x.kind === 'tot');
    let prevNiv;
    const body = out.map((x) => {
      const first = x.niv !== prevNiv; prevNiv = x.niv;
      const real = c.deg[x.key] || {};
      const ob = observe(x.ex, real);
      const wmode = x.ex && x.ex.mode === 'w';
      return `<tr class="${x.kind === 'tot' ? 'dtot' : ''}${x.ct ? ' ctrow' : ''}${x.nc ? ' noncumul' : ''}" data-dk="${x.key}">
        <td>${first || x.kind === 'tot' ? esc(x.niv == null ? '' : nivLbl(x.niv)) : ''}</td>
        <td>${esc(x.loc)}${x.ct ? ' <span class="tag">CT</span>' : ''}${x.nc ? ' <span class="tag">non cumulé</span>' : ''}${x.maj ? `<div class="mlab">${esc(x.maj)}</div>` : ''}</td>
        <td class="n">${x.eff}</td><td class="n">${x.cum == null ? '/' : x.cum}</td>
        <td class="c">${x.ex ? esc(x.ex.s) : '—'}</td><td class="c">${x.ex ? esc(x.ex.u) : '—'}${x.ex && (x.ex.note || x.ex.ref) ? `<div class="mlab">${esc([x.ex.ref, x.ex.note].filter(Boolean).join(' · '))}</div>` : ''}</td>
        <td class="c"><input data-dg="s" inputmode="numeric" value="${esc(real.s ?? '')}" aria-label="Sorties réalisées"></td>
        <td class="c"><input data-dg="u" ${wmode ? 'placeholder="1,40 + 0,90"' : 'inputmode="decimal"'} value="${esc(real.u ?? '')}" aria-label="${wmode ? 'Largeurs réalisées (m)' : 'UP réalisées'}"></td>
        <td class="c obs ${ob.k}" data-obs>${esc(ob.t)}</td></tr>`;
    }).join('');
    const nivSS = [...new Set(out.filter((x) => x.niv < 0).map((x) => x.niv))];
    return `<div class="calc-head"><h2>Dégagements</h2><span class="hint">${CAT_LBL[cat]} catégorie · ${groupe === 2 ? '5e catégorie : nombre et largeurs (PE 11)' : 'nombre et unités de passage (CO 36, CO 38)'}</span></div>
      <div class="deg-opts"><label><input type="checkbox" data-dopt="h8" ${c.h8 ? 'checked' : ''}> Plancher bas du niveau le plus haut accessible au public à plus de 8 m</label>
        ${anyCT ? `<label>Code du travail : <select data-dopt="ct"><option value="neuf"${c.ctMode !== 'existant' ? ' selected' : ''}>construction neuve (R. 4216-8)</option><option value="existant"${c.ctMode === 'existant' ? ' selected' : ''}>bâtiment existant (R. 4227-5)</option></select></label>` : ''}
        ${nivSS.map((n) => `<label>Profondeur ${nivLbl(n)} (m) <input data-depth="${n}" inputmode="decimal" value="${esc((c.depth || {})[n] || '')}" style="width:60px"></label>`).join('')}</div>
      <div class="ctab-wrap"><table class="ctab dtab"><thead>
        <tr><th rowspan="2">Niveau</th><th rowspan="2">Locaux</th><th colspan="2" class="c">Effectifs</th><th colspan="2" class="c">Réglementaires</th><th colspan="2" class="c">Réalisés</th><th rowspan="2" class="c">Observations</th></tr>
        <tr><th class="n">Niveau</th><th class="n">Cumulés</th><th class="c">Sorties</th><th class="c">${groupe === 2 ? 'Largeurs' : 'UP'}</th><th class="c">Sorties</th><th class="c">${groupe === 2 ? 'Largeurs (m)' : 'UP'}</th></tr></thead>
        <tbody>${body}</tbody></table></div>
      <div class="calc-bar"><span class="sp"></span><button class="btn ghost" data-copyprev="deg">Copier pour OpenOffice</button><button class="btn primary" data-generate="1">Générer la réglementation</button></div>
      <p class="hint calc-note">Effectif total (public + personnel sans dégagements propres). Étages : escaliers calculés sur l'effectif du niveau cumulé avec les niveaux au-dessus ; sous-sols : avec les niveaux en dessous (CO 38 § 2${groupe === 2 ? ', appliqué par analogie en 5e catégorie' : ''}). Rez-de-chaussée : sorties calculées sur l'effectif cumulé de l'établissement. Un accessoire compte comme une sortie et pas comme une UP. ${groupe === 2 ? 'Largeurs : saisissez par exemple « 1,40 + 0,90 » ; en rénovation, 0,90 m peut être ramené à 0,80 m (PE 11 § 3). Au-delà de 300 personnes, CO 38 (PE 11 § 5).' : 'Plus de 200 personnes : dégagements normaux de 2 UP au moins (CO 36 § 3).'}</p>`;
  }
  function degInput(ev) {
    const c = calcState(); c.deg = c.deg || {};
    const tr = ev.target.closest('tr[data-dk]');
    if (tr && ev.target.dataset.dg) {
      const k = tr.dataset.dk; c.deg[k] = c.deg[k] || {}; c.deg[k][ev.target.dataset.dg] = ev.target.value; saveCalc();
      const { out } = degModel(); const x = out.find((y) => y.key === k);
      const ob = observe(x && x.ex, c.deg[k]); const cell = tr.querySelector('[data-obs]');
      cell.textContent = ob.t; cell.className = 'c obs ' + ob.k;
    }
    if (ev.target.dataset.depth) { c.depth = c.depth || {}; c.depth[ev.target.dataset.depth] = ev.target.value; saveCalc(); }
  }
  function degChange(ev) {
    const c = calcState(); const o = ev.target.dataset.dopt;
    if (o === 'h8') { c.h8 = ev.target.checked; saveCalc(); renderPane(); }
    if (o === 'ct') { c.ctMode = ev.target.value; saveCalc(); renderPane(); }
    if (ev.target.dataset.depth) renderPane();
  }

  /* --- copie vers OpenOffice --- */
  const CELL = 'border:1px solid #000;padding:3px 5px;text-align:center;vertical-align:middle;font-family:Arial,Liberation Sans,sans-serif;font-size:10pt';
  const HEAD = CELL + ';font-weight:bold;font-variant:small-caps;background:#E6E6E6';
  const td = (x, o = {}) => `<td align="center" valign="middle"${o.rs ? ` rowspan="${o.rs}"` : ''}${o.cs ? ` colspan="${o.cs}"` : ''}${o.g ? ' bgcolor="#E6E6E6"' : ''} style="${o.g ? HEAD.replace('font-variant:small-caps;', '') : CELL}">${o.b ? `<b>${esc(String(x))}</b>` : esc(String(x))}</td>`;
  const th = (x, o = {}) => `<th bgcolor="#E6E6E6"${o.rs ? ` rowspan="${o.rs}"` : ''}${o.cs ? ` colspan="${o.cs}"` : ''} style="${HEAD}">${esc(x)}</th>`;
  function effTable() {
    const c = calcState(); const r = classer();
    const rows = c.rows.filter((x) => x.m).map((x) => ({ x, e: rowEff(x) })).sort((a, b) => +b.x.niv - +a.x.niv);
    if (!rows.length) return null;
    const head = `<tr>${['Niveaux', 'Locaux', 'Articles de référence', 'Mode de calcul', 'Effectif du public', 'Effectif du personnel', 'Effectif total'].map((h) => th(h)).join('')}</tr>`;
    const tsvH = 'Niveaux\tLocaux\tArticles de référence\tMode de calcul\tEffectif du public\tEffectif du personnel\tEffectif total';
    let body = ''; const tsv = []; let sp = 0, spe = 0, ct = 0;
    rows.forEach(({ x, e }, i) => {
      const m = e.m; const q = String(x.q || '').trim();
      let des = (x.loc || '').trim().replace(/«\s*/g, '« ').replace(/\s*»/g, ' »');
      if (q && m.u !== 'personnes' && !des.includes(q)) des = des ? `${des} : ${q} ${m.u}` : `${q} ${m.u}`;
      const span = rows.filter((y) => +y.x.niv === +x.niv).length;
      const first = i === 0 || +rows[i - 1].x.niv !== +x.niv;
      const tot = e.pub + e.pers;
      const totTxt = e.ct ? `${tot} (Code du travail)` : e.cumul ? String(tot) : `${tot} (non cumulé)`;
      if (e.ct) ct += tot; else if (e.cumul) { sp += e.pub; spe += e.pers; }
      const ref = refArt(m, e.ct);
      body += `<tr>${first ? td(nivLbl(+x.niv), { rs: span }) : ''}${td(des)}${td(ref)}${td(methLabel(m, +x.niv))}${td(e.ct ? '—' : e.pub)}${td(e.pers)}${td(totTxt)}</tr>`;
      tsv.push([first ? nivLbl(+x.niv) : '', des, ref, methLabel(m, +x.niv), e.ct ? '—' : e.pub, e.pers, totTxt].join('\t'));
    });
    body += `<tr>${td('TOTAL', { cs: 4, g: 1, b: 1 })}${td(sp, { g: 1, b: 1 })}${td(spe, { g: 1, b: 1 })}${td(sp + spe, { g: 1, b: 1 })}</tr>`;
    tsv.push(['TOTAL', '', '', '', sp, spe, sp + spe].join('\t'));
    let after = '';
    if (r) {
      const cat = c.cat || r.cat;
      after = `Établissement de type ${rowTypes().join(', ')}, classé en ${CAT_LBL[cat]} catégorie (${cat === 5 ? 'effectif du public : ' + sp : 'effectif total : ' + (sp + spe)} personnes)${ct ? ` ; ${ct} travailleurs dans des locaux relevant du seul Code du travail` : ''}.`;
    }
    return { head, body, tsvH, tsv, after, cols: [9, 23, 16, 20, 11, 11, 10] };
  }
  function degTable() {
    const c = calcState(); c.deg = c.deg || {};
    const { out, groupe } = degModel(); if (!out.length) return null;
    const head = `<tr>${th('Niveaux', { rs: 2 })}${th('Locaux', { rs: 2 })}${th('Effectifs', { cs: 2 })}${th('Réglementaires', { cs: 2 })}${th('Réalisés', { cs: 2 })}${th('Observations', { rs: 2 })}</tr><tr>${['Niveau', 'Cumulés', 'Sorties', groupe === 2 ? 'Largeurs' : 'UP', 'Sorties', groupe === 2 ? 'Largeurs' : 'UP'].map((h) => th(h)).join('')}</tr>`;
    const tsvH = `Niveaux\tLocaux\tEffectif niveau\tEffectif cumulé\tSorties réglementaires\t${groupe === 2 ? 'Largeurs' : 'UP'} réglementaires\tSorties réalisées\t${groupe === 2 ? 'Largeurs' : 'UP'} réalisées\tObservations`;
    let body = ''; const tsv = [];
    // regroupement des locaux d'un même niveau (cellule fusionnée), ligne total à part
    for (let i = 0; i < out.length; i++) {
      const x = out[i]; const real = c.deg[x.key] || {}; const ob = observe(x.ex, real);
      const g = x.kind === 'tot';
      let nivCell = '';
      if (g) nivCell = td(x.niv == null ? '' : nivLbl(x.niv), { g: 1, b: 1 });
      else if (i === 0 || out[i - 1].niv !== x.niv || out[i - 1].kind === 'tot') {
        let span = 0; for (let j = i; j < out.length && out[j].niv === x.niv && out[j].kind === 'loc'; j++) span++;
        nivCell = td(nivLbl(x.niv), { rs: span });
      }
      const loc = x.loc + (x.ct ? ' (Code du travail)' : '') + (x.nc ? ' (non cumulé)' : '');
      const cells = [loc, x.eff, x.cum == null ? '/' : x.cum, x.ex ? x.ex.s : '—', x.ex ? x.ex.u : '—', real.s || '', real.u || '', ob.t];
      body += `<tr>${nivCell}${cells.map((v) => td(v, g ? { g: 1 } : {})).join('')}</tr>`;
      tsv.push([nivCell ? (x.niv == null ? '' : nivLbl(x.niv)) : '', ...cells].join('\t'));
    }
    return { head, body, tsvH, tsv, after: '', cols: [8, 22, 8, 8, 9, 11, 8, 9, 17] };
  }
  function tableHTML(t, lignes) {
    const cols = `<colgroup>${t.cols.map((w) => `<col width="${w}%">`).join('')}</colgroup>`;
    return `<table border="1" cellspacing="0" cellpadding="3" width="100%" style="border-collapse:collapse;width:100%">${cols}${lignes ? '' : `<thead>${t.head}</thead>`}<tbody>${t.body}</tbody></table>${!lignes && t.after ? `<p style="font-family:Arial,Liberation Sans,sans-serif;font-size:10pt;margin-top:6pt">${esc(t.after)}</p>` : ''}`;
  }
  function putClipboard(html, text) {
    const doc = `<html><head><meta charset="utf-8"></head><body>${html}</body></html>`;
    let ok = false;
    const onCopy = (ev) => { ev.clipboardData.setData('text/html', doc); ev.clipboardData.setData('text/plain', text); ev.preventDefault(); ok = true; };
    document.addEventListener('copy', onCopy);
    try { document.execCommand('copy'); } catch (e) { ok = false; }
    document.removeEventListener('copy', onCopy);
    if (ok) return Promise.resolve(true);
    if (navigator.clipboard && window.ClipboardItem) {
      return navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([doc], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]).then(() => true, () => false);
    }
    return Promise.resolve(false);
  }
  function copyPreview(which) {
    const t = which === 'deg' ? degTable() : effTable();
    if (!t) { toast('Le tableau est vide'); return; }
    let ov = $('#copyPrev');
    if (!ov) { ov = document.createElement('div'); ov.id = 'copyPrev'; ov.className = 'cpv'; document.body.append(ov); }
    ov.innerHTML = `<div class="cpv-box" role="dialog" aria-modal="true" aria-label="Aperçu du tableau à coller">
      <div class="cpv-head"><b>${which === 'deg' ? 'Tableau des dégagements' : "Tableau de calcul de l'effectif"}</b><button class="x" data-cpv="close" aria-label="Fermer">×</button></div>
      <p class="hint">Deux façons de coller dans OpenOffice ou LibreOffice Writer :</p>
      <div class="cpv-acts">
        <button class="btn" data-cpv="all">Copier le tableau complet</button><span class="hint">à coller sur une ligne vide : le tableau est créé avec ses en-têtes.</span>
        <button class="btn ghost" data-cpv="rows">Copier les lignes seules</button><span class="hint">à coller dans votre tableau existant, curseur dans la première cellule sous l'en-tête : les cellules sont remplies (LibreOffice 6.4 et plus).</span>
      </div>
      <p class="hint">Si le collage se fait mal, utilisez Édition › Collage spécial › Format HTML, ou sélectionnez le tableau ci-dessous à la souris et copiez-le.</p>
      <div class="cpv-doc">${tableHTML(t, false)}</div></div>`;
    ov.hidden = false;
    ov.onclick = (e) => {
      const b = e.target.closest('[data-cpv]'); if (!b && e.target !== ov) return;
      const a = b ? b.dataset.cpv : 'close';
      if (a === 'close') { ov.hidden = true; return; }
      const lignes = a === 'rows';
      const text = (lignes ? [] : [t.tsvH]).concat(t.tsv).join('\n') + (!lignes && t.after ? '\n\n' + t.after : '');
      putClipboard(tableHTML(t, lignes), text).then((ok) => toast(ok ? (lignes ? 'Lignes copiées : collez dans la première cellule de votre tableau' : 'Tableau copié : collez-le dans OpenOffice') : 'Copie impossible : sélectionnez le tableau de l\'aperçu et faites Ctrl+C'));
    };
  }

  /* --- page --- */
  function renderPane() {
    const box = $('#aplPane'); if (!box) return;
    const c = calcState();
    if (c.tab === 'deg') box.innerHTML = degHTML();
    else box.innerHTML = calcHTML();
    bindCalc(); if (c.tab === 'eff') refreshCalc();
  }
  function renderAppl() {
    setSide(false);
    const A = st.appl;
    if (!A) { $('#read').innerHTML = '<div class="home"><p class="hint">Grille indisponible (data/applicable.json).</p></div>'; return; }
    const c = calcState(); c.tab = c.tab || (c.rows.length ? 'eff' : 'reg');
    st.applOpen = st.applOpen || new Set();
    $('#read').className = 'pane readpane dom-ERP';
    const groups = [['Types (livre II)', A.types.filter((x) => x.livre === 'II')], ['Établissements spéciaux (livre IV)', A.types.filter((x) => x.livre === 'IV')]];
    const rt = rowTypes();
    const diff = rt.length && (rt.length !== c.types.length || rt.some((x) => !c.types.includes(x)));
    $('#read').innerHTML = `<div class="home appl">
      <h1>Réglementation applicable</h1>
      <p class="lead">Remplissez le tableau d'effectif niveau par niveau puis générez la réglementation : les types viennent du tableau, la catégorie est calculée. Pour aller vite, choisissez directement types et catégorie dans l'onglet 3.</p>
      ${tabsHTML(c.tab)}
      ${c.tab === 'reg' ? `<div class="apl-bar">
        <div class="apl-types" role="group" aria-label="Types de l'établissement">${groups.map(([g, ts]) => `<div class="apl-tg"><span class="lbl">${esc(g)}</span><div class="plates">${ts.map((x) => { const i = c.types.indexOf(x.code); return `<button class="tp${i === 0 ? ' princ' : ''}" data-aplt="${x.code}" aria-pressed="${i >= 0}" title="${esc(x.label)}${i === 0 ? ' (type principal)' : ''}">${esc(x.code)}</button>`; }).join('')}</div></div>`).join('')}</div>
        ${diff ? `<p class="apl-sync">Le tableau d'effectif contient les types ${esc(rt.join(', '))}. <button class="linkish" data-generate="1">Reprendre les types et la catégorie du tableau</button></p>` : ''}
      </div><section id="aplExt"></section>` : '<section class="apl-calc-box" id="aplPane"></section>'}
    </div>`;
    if (c.tab === 'reg') renderApplExt(); else renderPane();
  }
  function renderApplExt() {
    const box = $('#aplExt'); if (!box) return;
    const A = st.appl; const c = calcState();
    const cat = currentCat(); st.applShownCat = cat;
    const codes = c.types; const ts = codes.map(typeOf).filter(Boolean);
    const g2 = cat === 5 && ts.some((t) => t.livre === 'II');
    const somOffer = g2 && ts.some((t) => t.sommeil != null);
    const sommeil = somOffer && (c.sommeil != null ? c.sommeil : ts.some((t) => t.sommeil));
    const rowsAll = applRows(codes, cat, sommeil);
    const autresAll = applAutres(codes, cat);
    const f = c.filtre;
    const keep = (num) => !f || artApplies(applNode(num), cat);
    let nOff = 0;
    const rows = rowsAll.map((r) => { const dg = r.dg.filter(keep), dp = r.dp.filter(keep); nOff += r.dg.length - dg.length + r.dp.length - dp.length; return Object.assign({}, r, { dg, dp }); });
    const autres = autresAll.map((a) => { const n = a.n.filter(keep); nOff += a.n.length - n.length; return { s: a.s, n }; }).filter((a) => a.n.length);
    const calc = classer();
    const lbl = ts.map((t) => t.code).join(' + ');
    const chap5 = g2 ? ts.filter((t) => t.chap5).map((t) => t.chap5) : [];
    let regime;
    if (g2) regime = `2e groupe : livre III (PE). Les dispositions du livre II ne s'appliquent pas, sauf celles expressément citées (PE 1).${chap5.length ? ` Chapitre${chap5.length > 1 ? 's' : ''} ${[...new Set(chap5)].join(', ')} du livre III en complément.` : ''}`;
    else regime = `1er groupe : dispositions générales du livre II et dispositions particulières ${ts.length > 1 ? `de chaque type (${lbl}), appliquées selon la catégorie de l'ensemble (GN 2 § 3)` : `du type ${esc(ts[0].code)}`}.`;
    if (ts.some((t) => t.livre === 'IV')) regime += ` Les types du livre IV (${ts.filter((t) => t.livre === 'IV').map((t) => t.code).join(', ')}) ont leurs propres règles et citent eux-mêmes les articles généraux applicables.`;
    let chapN = '';
    const body = rows.map((r) => {
      const head = r.c !== chapN ? `<h2 class="apl-ch">${esc(r.c)}</h2>` : ''; chapN = r.c;
      const open = st.applOpen.has(r.id);
      const ill = illusFor(r.dg.concat(r.dp));
      return `${head}<section class="apl-row${open ? ' open' : ''}${r.dp.length ? ' has-dp' : ''}" id="apl-${r.id}">
        <div class="apl-t"><button class="apl-tog" data-apltog="${r.id}" aria-expanded="${open}"><span class="car" aria-hidden="true"></span>${esc(r.t)}</button></div>
        <div class="apl-dg">${r.dg.map((x) => chipHTML(x, 'dg', f ? 0 : cat)).join('') || '<span class="none">—</span>'}</div>
        <div class="apl-dp">${r.dp.map((x) => chipHTML(x, 'dp', f ? 0 : cat)).join('') || '<span class="none">pas de disposition particulière</span>'}</div>
        <div class="apl-il">${ill.slice(0, 3).map((x) => `<button class="apl-th" data-page="${esc(illusSrc(x))}" title="Planche : ${esc(x.titre)}"><img loading="lazy" src="${esc(illusSrc(x))}" alt=""></button>`).join('')}</div>
        ${open ? `<div class="apl-txt"><div class="col">${r.dp.length ? `<h3 class="dp">Dispositions particulières</h3>${textsHTML(r.dp, 'dp')}` : ''}</div><div class="col">${r.dg.length ? `<h3>${g2 ? 'Livre III et livre Ier' : 'Dispositions générales'}</h3>${textsHTML(r.dg, 'dg')}` : ''}</div></div>` : ''}
      </section>`;
    }).join('');
    const autresHTML = autres.length ? `<h2 class="apl-ch">Autres dispositions particulières</h2>${autres.map((a, i) => {
      const id = 'x' + i; const open = st.applOpen.has(id);
      return `<section class="apl-row${open ? ' open' : ''} has-dp" id="apl-${id}"><div class="apl-t"><button class="apl-tog" data-apltog="${id}" aria-expanded="${open}"><span class="car" aria-hidden="true"></span>${esc(a.s.replace(/(Section|Sous-section|Chapitre) [^:]*: /, ''))}</button></div>
        <div class="apl-dg"><span class="none">—</span></div><div class="apl-dp">${a.n.map((x) => chipHTML(x, 'dp', f ? 0 : cat)).join('')}</div><div class="apl-il"></div>
        ${open ? `<div class="apl-txt"><div class="col">${textsHTML(a.n, 'dp')}</div><div class="col"></div></div>` : ''}</section>`;
    }).join('')}` : '';
    const nDp = rows.reduce((k, r) => k + r.dp.length, 0) + autres.reduce((k, a) => k + a.n.length, 0);
    const nDg = rows.reduce((k, r) => k + r.dg.length, 0);
    box.innerHTML = `
      <div class="apl-card">
        <div class="apl-id"><span class="bigt">${esc(lbl)}</span><div><b>${esc(ts.map((t) => t.label).join(' · '))}</b><span>${CAT_LBL[cat]} catégorie · ${g2 ? '2e groupe' : '1er groupe'}${calc && c.cat && c.cat !== calc.cat ? ` (forcée, calculée : ${CAT_LBL[calc.cat]})` : calc ? ' (calculée)' : ''}</span></div></div>
        <div class="apl-cat"><span class="lbl">Catégorie de l'extraction</span><div class="plates" role="group" aria-label="Catégorie">${[1, 2, 3, 4, 5].map((k) => `<button class="cp" data-aplc="${k}" aria-pressed="${k === cat}">${CAT_LBL[k]}</button>`).join('')}</div>
          ${somOffer ? `<label class="apl-som"><input type="checkbox" id="aplSom" ${sommeil ? 'checked' : ''}> Locaux à sommeil (PE 28 à PE 37)</label>` : ''}</div>
        <p class="apl-reg">${regime}</p>
        <div class="apl-tools">
          <label class="apl-filt"><input type="checkbox" id="aplFilt" ${f ? 'checked' : ''}> Seulement ce qui vise la ${CAT_LBL[cat]} catégorie${f && nOff ? ` <span class="hint">(${nOff} article${nOff > 1 ? 's' : ''} écarté${nOff > 1 ? 's' : ''})</span>` : ''}</label>
          <span class="hint">${nDg} articles généraux · ${nDp} particuliers</span>
          <button class="btn ghost" id="aplAll">${st.applOpen.size ? 'Tout replier' : 'Tout déplier'}</button>
          <button class="btn ghost" id="aplCopy">Copier la liste</button>
          <button class="btn" id="aplPrint">Imprimer l'extraction</button></div>
      </div>
      <div class="apl-search"><input id="aplQ" type="search" value="${esc(st.applQ || '')}" placeholder="Rechercher dans cette réglementation : désenfumage, porte, cuisine, alarme…" aria-label="Rechercher dans la réglementation applicable"></div>
      <div id="aplRes"></div>
      <div id="aplRows"${st.applQ ? ' hidden' : ''}>
      <div class="apl-head" aria-hidden="true"><span>Rubrique</span><span>${g2 ? 'Livre III, livre Ier' : 'Dispositions générales'}</span><span>Dispositions particulières</span><span>Schémas</span></div>
      ${body}${autresHTML}</div>
      <p class="hint apl-src">${esc(A.source)}. Filtre par catégorie : un article est écarté quand son titre ou tous ses passages visent d'autres catégories ; dans les textes dépliés, les passages qui commencent par viser une autre catégorie sont masqués (cliquez pour les afficher). Les seuils d'effectif (« plus de 300 personnes ») sont surlignés pour vérification.</p>`;
    $$('#aplExt .apl-txt .legal').forEach((el) => {
      const n = st.byId.get(el.parentNode.dataset.atx);
      const tt = n && artTitle(n);
      while (el.firstElementChild && (!el.firstElementChild.textContent.trim() || el.firstElementChild.textContent.trim() === tt)) el.firstElementChild.remove();
      if (n) linkify(el, n);
      filterDom(el, cat, f);
      markCats(el, cat, calc ? calc.tot : 0);
    });
    const sb = $('#aplSom'); if (sb) sb.onchange = () => { c.sommeil = sb.checked; saveCalc(); renderApplExt(); };
    const ctx = { rows, autres, cat, f, kinds: new Map() };
    for (const r of rows) { r.dg.forEach((x) => ctx.kinds.set(x, { r: r.t, k: 'dg' })); r.dp.forEach((x) => ctx.kinds.set(x, { r: r.t, k: 'dp' })); }
    for (const a of autres) a.n.forEach((x) => ctx.kinds.set(x, { r: a.s, k: 'dp' }));
    const qi = $('#aplQ');
    qi.addEventListener('input', debounce(() => { st.applQ = qi.value; applSearch(ctx); }, 200));
    if (st.applQ) applSearch(ctx);
    $('#aplFilt').onchange = (e) => { c.filtre = e.target.checked; saveCalc(); renderApplExt(); };
    const allRows = rows.map((r) => r.id).concat(autres.map((a, i) => 'x' + i));
    $('#aplAll').onclick = () => {
      if (st.applOpen.size) st.applOpen.clear(); else allRows.forEach((id) => st.applOpen.add(id));
      const y = $('#read').scrollTop; renderApplExt(); $('#read').scrollTop = y;
    };
    $('#aplPrint').onclick = () => { allRows.forEach((id) => st.applOpen.add(id)); renderApplExt(); setTimeout(() => window.print(), 250); };
    $('#aplCopy').onclick = () => {
      const lines = [`Types ${lbl} — ${CAT_LBL[cat]} catégorie`]; let ch = '';
      for (const r of rows) { if (r.c !== ch) { lines.push('', r.c.toUpperCase()); ch = r.c; } lines.push(`${r.t} : ${r.dg.join(', ') || '—'}${r.dp.length ? ' | ' + r.dp.join(', ') : ''}`); }
      for (const a of autres) lines.push(`${a.s} : ${a.n.join(', ')}`);
      const txt = lines.join('\n');
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => toast('Liste copiée'), () => toast('Copie impossible dans ce navigateur'));
    };
  }
  /* Recherche par mot-clé limitée aux articles de l'extraction ; extraits pris dans les passages qui visent la catégorie */
  function applSearch(ctx) {
    const res = $('#aplRes'), rowsEl = $('#aplRows'); if (!res) return;
    const q = (st.applQ || '').trim();
    rowsEl.hidden = !!q;
    if (!q) { res.innerHTML = ''; return; }
    const { terms, recognized } = S.buildQuery(q, st.syn);
    const allowed = new Map();
    for (const num of ctx.kinds.keys()) { const n = applNode(num); const i = n && st.idxPos.get(n.id); if (i != null) allowed.set(i, num); }
    const sc = st.index.score(terms, (i) => allowed.has(i));
    const ids = [...allowed.keys()].filter((i) => sc[i] > 0).sort((a, b) => sc[b] - sc[a]);
    const txtOf = (n) => {
      const lines = (n.texte || '').split('\n');
      if (!ctx.f) return n.texte || '';
      const b = blocksScope(lines.slice(1), ctx.cat);
      return [lines[0]].concat(b.filter((x) => x.ok !== false).map((x) => x.t)).join('\n');
    };
    res.innerHTML = `<p class="hint apl-rescount">${ids.length ? `${ids.length} article${ids.length > 1 ? 's' : ''} de votre réglementation (${esc(ctx.rows.length ? CAT_LBL[ctx.cat] + ' catégorie' : '')}) pour « ${esc(q)} »` : `Aucun article de votre réglementation ne parle de « ${esc(q)} ».`}${recognized.length ? ' Termes associés inclus : ' + recognized.map((x) => esc(x.group.key)).join(', ') + '.' : ''}</p>
      ${ids.slice(0, 60).map((i) => {
        const n = st.idxRows[i]; const k = ctx.kinds.get(allowed.get(i));
        return `<div class="hit dom-${n.dom} apl-hit"><button class="plate an ${k.k}" data-open="${n.id}" data-ref="${n.id}">${esc(dispNum(n))}</button>
          <div><div class="where"><span class="tag ${k.k}">${k.k === 'dp' ? 'Disposition particulière' : 'Disposition générale'}</span> ${esc(k.r)} · ${esc(artTitle(n))}</div>
          <div class="snip">${S.snippet(txtOf(n), terms, 380, 2)}</div></div></div>`;
      }).join('')}`;
  }
  function applGenerate() {
    const c = calcState(); const rt = rowTypes();
    if (!rt.length) { toast("Ajoutez au moins un local d'un type ERP"); return; }
    c.types = rt; c.cat = null; c.tab = 'reg'; saveCalc(); renderAppl(); $('#read').scrollTop = 0;
  }
  function applToggleType(code) {
    const c = calcState(); const i = c.types.indexOf(code);
    if (i < 0) c.types.push(code);
    else if (c.types.length > 1) c.types.splice(i, 1);
    else { toast("Gardez au moins un type"); return; }
    saveCalc(); renderAppl();
  }

  // ------------------------------------------------------------------ lecture continue
  let readCtx = null;
  const stickObs = new ResizeObserver((es) => { for (const e of es) document.documentElement.style.setProperty('--stick-h', Math.round(e.target.getBoundingClientRect().height) + 'px'); });
  function renderRead(id, focus) {
    const n = st.byId.get(id); if (!n) return renderHome();
    const items = descendants(n);
    const anc = ancestors(n);
    const crumbs = [...anc, n].map((a, i, arr) => `<button data-open="${a.id}">${esc(a.type === 'Texte' ? DOMAINES[a.dom].label : a.titre)}</button>${i < arr.length - 1 ? '<span class="sep">›</span>' : ''}`).join('');
    const own = n.type === 'Article' ? [n] : [];
    readCtx = { root: n, items: own.concat(items), shown: 0 };
    const tile = tileFor(n);
    const isChap = tile && tile.node === n.id;
    $('#read').className = 'pane readpane dom-' + n.dom;
    $('#read').innerHTML = `<div class="stick">${railHTML(n.dom, tile)}<div class="crumbs">${crumbs}</div></div><div class="reading">
      ${isChap ? chapHeadHTML(n, tile) : `<div class="sechead l1"><h2>${esc(n.titre)}</h2>
      <p class="hint" style="margin:6px 0 0">${n.count || 0} article${n.count > 1 ? 's' : ''}${n.lien ? ` · <a href="${esc(n.lien)}" target="_blank" rel="noopener">version officielle sur Légifrance</a>` : ''}</p></div>`}
      <div id="flow"></div></div>`;
    stickObs.disconnect(); stickObs.observe($('.stick'));
    const rp = $('.rail .rp.on'); if (rp) rp.scrollIntoView({ block: 'nearest', inline: 'center' });
    const gi = $('#gotoNum');
    if (gi) gi.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const v = gi.value.trim().toUpperCase(); if (!v) return;
      const pref = estDoc(n.dom) ? '' : tile.prefix || (/^[A-Z]+$/.test(tile.code) ? tile.code : '');
      const want = S.normNum((/^\d/.test(v) && pref ? pref : '') + v);
      const hit = readCtx.items.find((x) => x.type === 'Article' && S.normNum(x.num) === want);
      if (hit) { gi.value = ''; scrollToItem(hit.id); } else toast(`Pas d'article ${(/^\d/.test(v) && pref ? pref + ' ' : '') + v} dans ce chapitre`);
    });
    let target = focus ? readCtx.items.findIndex((x) => x.id === focus) : -1;
    renderMore(Math.max(60, target + 25));
    if (target >= 0) {
      const el = document.getElementById('a-' + focus);
      if (el) { el.scrollIntoView({ block: 'start' }); el.classList.add('flash'); setActive(st.byId.get(focus)); }
    } else {
      $('#read').scrollTop = 0;
      const first = readCtx.items.find((x) => x.type === 'Article'); if (first) setActive(first);
    }
    observeArticles();
  }
  function renderMore(upTo) {
    const flow = $('#flow'); if (!flow || !readCtx) return;
    const end = Math.min(readCtx.items.length, Math.max(upTo || 0, readCtx.shown + 60));
    let h = '';
    for (let i = readCtx.shown; i < end; i++) h += itemHTML(readCtx.items[i]);
    $('.more', flow) && $('.more', flow).remove();
    flow.insertAdjacentHTML('beforeend', h);
    for (let i = readCtx.shown; i < end; i++) {
      const it = readCtx.items[i];
      if (it.type === 'Article') { const el = document.getElementById('a-' + it.id); if (el) { linkify($('.legal', el), it); marquerAlineas($('.legal', el)); } }
    }
    readCtx.shown = end;
    if (end < readCtx.items.length) {
      flow.insertAdjacentHTML('beforeend', `<button class="more" id="more">Afficher la suite (${readCtx.items.length - end} éléments)</button>`);
      moreObs.observe($('#more'));
    }
    observeArticles();
  }
  const moreObs = new IntersectionObserver((es) => { es.forEach((e) => { if (e.isIntersecting) { moreObs.unobserve(e.target); renderMore(); } }); }, { root: null, rootMargin: '600px' });

  function docItemHTML(it, nc, imgs) {
    // pas de fac-similé du PDF page à page : seuls les schémas du document sont repris, dans le texte même
    return `<article class="art doc dom-${it.dom}" id="a-${it.id}" data-art="${it.id}">
      <button class="plate" data-focus="${it.id}" aria-label="Commentaires de ${esc(dispNum(it))}">${esc(dispNum(it))}</button>
      <div class="artbody">
        <h3 class="doctitle">${esc(it.titre)}</h3>
        <div class="legal">${safeHTML(it.html, it.texte)}</div>
        ${bpHTML(it)}
        <div class="meta">
          ${pagesLabel(it) ? `<span class="pill">${esc(pagesLabel(it))}</span>` : ''}
          ${it.etat === 'ABROGE' ? '<span class="pill warn">Texte abrogé</span>' : ''}
          ${it.depuis ? `<span class="pill">${it.dom === 'CIRC' ? 'Signée le ' + esc(fmtDate(it.depuis)) : 'Édition ' + esc(fmtMois(it.depuis))}</span>` : ''}
          ${it.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
        </div>
        ${imgs.length ? `<div class="thumbs" data-imgs="${it.row}"></div>` : ''}
        <div class="acts">
          <button data-focus="${it.id}" data-tab="cmt">💬 ${nc ? nc + ' commentaire' + (nc > 1 ? 's' : '') : 'Commenter'}${nc ? `<span class="stack">${[...new Map((st.cmtBy.get(it.row) || []).map((c) => [authorName(c), c])).values()].slice(0, 4).map((c) => avatar(agentOf(c), c.auteur, 20)).join('')}</span>` : ''}</button>
          <button data-pin="${it.id}">📌 Épingler</button>
          <button data-copy="${it.id}">Copier la référence</button>
          <button data-cite="${esc(citeKey(it))}">🔗 Citer</button>
          ${it.lien ? `<a class="ss" href="${esc(it.lien)}" target="_blank" rel="noopener">${/^https?:/.test(it.lien) ? 'Légifrance' : 'PDF ' + esc(pagesLabel(it))} ↗</a>` : ''}
        </div>
      </div></article>`;
  }

  /* Bandeau discret sous l'article : les fiches du groupement qui l'éclairent. */
  // Un article sans texte propre n'est qu'un intitulé : son contenu est dans ses
  // sous-articles (l'IT 246 numérote ainsi sur trois niveaux). Afficher un bloc vide
  // donne l'impression d'une donnée manquante ; on donne la main vers les sous-articles.
  function sousHTML(it) {
    const k = (st.kids.get(it.id) || []).filter((n) => n.type === 'Article');
    if (!k.length) return '';
    return `<div class="sous"><span>Détaillé en</span>${k
      .slice(0, 24)
      .map((n) => `<button class="docref" data-open="${n.id}" title="${esc(n.titre || n.texte.slice(0, 90))}">${esc(dispNum(n))}</button>`)
      .join('')}${k.length > 24 ? `<span class="hint">+${k.length - 24}</span>` : ''}</div>`;
  }

  /* ---- Citer ---------------------------------------------------------------------------
     Une citation doit rester valable quand le fond est reconstruit : la clé porte le domaine et
     le numéro d'article — « ERP:CO 3 » —, et non l'identifiant Légifrance, qui change à chaque
     nouvelle version consolidée. Le rang de l'alinéa s'y ajoute quand on cite plus finement.

     Le site public sert le corpus réglementaire hors Grist : un lien vers un article s'ouvre
     donc pour n'importe qui, sans compte. La doctrine du groupement, elle, ne quitte pas le
     document Grist ; la citation d'une position renvoie vers l'article qu'elle commente, où
     elle apparaît sous le texte. Publier la doctrine pour la rendre citable n'est pas une
     option : elle est nominative et reprend des normes sous droits.
  */
  const SITE = (location.origin + location.pathname).replace(/index\.html$/, '');
  const citeKey = (n, al) => `${n.dom}:${(n.num || '').trim()}${al ? '#' + al : ''}`;
  const citeHref = (cle) => `${SITE}?c=${encodeURIComponent(cle)}`;

  // « Arrêté du 25 juin 1980 portant approbation des dispositions générales du règlement de
  // sécurité contre les risques d'incendie et de panique dans les établissements recevant du
  // public » : exact, et inutilisable dans un fil de discussion. On garde la tête du titre,
  // qui suffit à identifier le texte.
  const titreCourt = (t) => String(t || '')
    .split(/,| portant | relatif| relative| fixant | modifiant | approuvant | instituant /)[0]
    .trim();

  function citeRef(n, al) {
    const texte = titreCourt((n.chemin || '').split(' \u203a ')[0]);
    if (estDoc(n.dom)) return `${texte}, \u00a7${n.num} ${n.titre}${pagesLabel(n) ? ' (' + pagesLabel(n) + ')' : ''}`;
    return `${dispNum(n)}${al ? `, al. ${al}` : ''} \u2014 ${texte}`;
  }

  async function citer(ref, href, quoi) {
    const ok = await putClipboard(`<a href="${esc(href)}">${esc(ref)}</a>`, `${ref}\n${href}`);
    toast(ok ? `${quoi} copi\u00e9e \u2014 collez-la dans Grist` : `${ref} ${href}`);
  }

  // Les alinéas sont repérés par leur rang d'affichage, faute de numérotation dans les textes
  // eux-mêmes. Il bouge si l'article est réécrit — mais alors la citation d'origine ne vaut
  // plus non plus, puisque c'est l'article qui a changé.
  // Retrouve l'article désigné par une clé de citation. Passe par l'index des renvois, donc
  // reconnaît les mêmes écritures que les références citées dans les textes.
  function nodeDeCle(cle) {
    const [k, al] = String(cle || '').split('#');
    const i = k.indexOf(':');
    if (i < 0) return {};
    const dom = k.slice(0, i).toUpperCase();
    const g = st.refGlobal.get(S.normNum(k.slice(i + 1))) || [];
    return { n: g.find((x) => x.dom === dom) || g[0] || null, al: al ? +al : 0 };
  }

  function marquerAlineas(box) {
    if (!box) return;
    let i = 0;
    for (const el of box.children) {
      if (!/^(P|LI|BLOCKQUOTE)$/.test(el.tagName) || !el.textContent.trim()) continue;
      el.dataset.al = String(++i);
    }
  }

  function bpHTML(it) {
    const tous = pratiquesOf(it).filter((p) => p.statut !== 'Archivé');
    if (!tous.length) return '';
    // un bandeau par rubrique : l'article rassemble, mais la provenance doit se lire
    return RK.map((r) => {
      const ps = tous.filter((p) => p.r === r);
      if (!ps.length) return '';
      return `<div class="bpstrip dom-${RUBS[r].dom}"><span>${esc(RUBS[r].tuile)}</span>${ps.slice(0, 5).map((p) =>
        `<button class="bpref" data-bp="${p.r}:${p.row}" title="${esc(p.nature + (p.ref ? ' · ' + p.ref : ''))}">${esc(p.titre)}${p.statut === 'À relire' ? '<em>à relire</em>' : ''}</button>`).join('')}${ps.length > 5 ? `<span class="hint">+${ps.length - 5}</span>` : ''}</div>`;
    }).join('');
  }

  function itemHTML(it) {
    if (it.type !== 'Article') {
      const rel = it.niveau - readCtx.root.niveau;
      return `<div class="sechead${rel <= 1 ? ' l1' : ''}" id="s-${it.id}">${rel <= 1 ? `<h2>${esc(it.titre)}</h2>` : `<h3>${esc(it.titre)}</h3>`}</div>`;
    }
    const nc = (st.cmtBy.get(it.row) || []).length;
    const imgs = (st.cmtBy.get(it.row) || []).flatMap((c) => c.images).slice(0, 6);
    const recent = it.depuis && it.depuis >= new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
    if (estDoc(it.dom)) return docItemHTML(it, nc, imgs);
    const cites = st.citedBy.get(it.id) || [];
    return `<article class="art dom-${it.dom}${it.etat === 'A_VENIR' || it.perime ? ' abroge' : ''}" id="a-${it.id}" data-art="${it.id}">
      <button class="plate" data-focus="${it.id}" aria-label="Commentaires et historique de ${esc(dispNum(it))}">${esc(dispNum(it))}${it.etat === 'A_VENIR' ? '<small>à venir</small>' : ''}</button>
      <div class="artbody">
        ${it.perime ? `<p class="pill warn">Abrogé depuis le ${fmtDate(it.fin)} — conservé pour les dossiers déposés avant cette date</p>` : ''}
        ${it.etat === 'A_VENIR' ? `<p class="pill warn">Entre en vigueur le ${fmtDate(it.futDate)}</p>` : (it.texte || '').trim() || !(st.kids.get(it.id) || []).length ? `<div class="legal">${safeHTML(it.html, it.texte)}</div>` : sousHTML(it)}
        ${it.nota ? `<div class="nota"><b>Nota :</b> ${esc(it.nota)}</div>` : ''}
        ${figHTML(it)}
        ${cites.length ? `<div class="cited"><span>Commenté dans</span>${cites.slice(0, 6).map((c) => `<button class="docref dom-DOC" data-open="${c.id}" title="${esc(c.titre)}">${esc(dispNum(c))}<em>${esc(c.titre)}</em></button>`).join('')}${cites.length > 6 ? `<span class="hint">+${cites.length - 6}</span>` : ''}</div>` : ''}
        ${bpHTML(it)}
        ${it.fut ? `<details class="future"${it.etat === 'A_VENIR' ? ' open' : ''}><summary><b>Nouvelle rédaction au ${fmtDate(it.futDate)}</b> — voir les changements</summary><div class="legal diff" data-diff="${it.id}"></div></details>` : ''}
        <div class="meta">
          ${it.depuis ? `<span class="pill${recent ? ' new' : ''}">En vigueur depuis le ${fmtDate(it.depuis)}</span>` : ''}
          ${it.futDate && it.etat !== 'A_VENIR' ? `<span class="pill warn">Modifié au ${fmtDate(it.futDate)}</span>` : ''}
          ${it.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
        </div>
        ${imgs.length ? `<div class="thumbs" data-imgs="${it.row}"></div>` : ''}
        <div class="acts">
          <button data-focus="${it.id}" data-tab="cmt">💬 ${nc ? nc + ' commentaire' + (nc > 1 ? 's' : '') : 'Commenter'}${nc ? `<span class="stack">${[...new Map((st.cmtBy.get(it.row) || []).map((c) => [authorName(c), c])).values()].slice(0, 4).map((c) => avatar(agentOf(c), c.auteur, 20)).join('')}</span>` : ''}</button>
          <button data-pin="${it.id}">📌 Épingler</button>
          <button data-copy="${it.id}">Copier la référence</button>
          <button data-cite="${esc(citeKey(it))}">🔗 Citer</button>
          ${it.lien ? `<a href="${esc(it.lien)}" target="_blank" rel="noopener">Légifrance ↗</a>` : ''}
          ${(() => { const l = ssLink(it); return l.label ? `<a class="ss" href="${esc(l.url)}" target="_blank" rel="noopener" title="Ouvrir la page SiteSecurite qui contient cet article">SiteSecurite · ${esc(l.label)} ↗</a>` : `<button data-ss="${it.id}">SiteSecurite ↗</button>`; })()}
        </div>
      </div></article>`;
  }

  // vignettes et diffs à la demande
  document.addEventListener('toggle', (e) => {
    const d = e.target; if (!(d instanceof HTMLDetailsElement) || !d.open) return;
    const box = $('[data-diff]', d); if (!box || box.dataset.done) return;
    const n = st.byId.get(box.dataset.diff);
    box.innerHTML = n.texte ? diffHTML(n.texte, n.fut) : safeHTML(n.futHtml, n.fut);
    box.dataset.done = 1;
  }, true);

  const artObs = new IntersectionObserver((es) => {
    for (const e of es) {
      if (e.isIntersecting) {
        const t = e.target.querySelector('[data-imgs]');
        if (t && !t.dataset.done) { t.dataset.done = 1; fillThumbs(t, +t.dataset.imgs); }
      }
    }
    pickActive();
  }, { root: null, threshold: [0, 0.2] });
  function observeArticles() { document.querySelectorAll('.art:not([data-obs])').forEach((a) => { a.dataset.obs = 1; artObs.observe(a); }); }
  const pickActive = debounce(() => {
    if (st.view.v !== 'read' || st.pinActive > Date.now()) return;
    const top = $('#read').getBoundingClientRect().top + 70;
    let best = null;
    for (const a of document.querySelectorAll('.art')) {
      const r = a.getBoundingClientRect();
      if (r.bottom > top + 20) { best = a; break; }
    }
    if (best) setActive(st.byId.get(best.dataset.art));
  }, 180);
  $('#read').addEventListener('scroll', pickActive, { passive: true });

  async function fillThumbs(el, row) {
    const ids = (st.cmtBy.get(row) || []).flatMap((c) => c.images).slice(0, 6);
    const urls = await Promise.all(ids.map(attUrl));
    el.innerHTML = urls.map((u) => `<img src="${esc(u)}" alt="Illustration jointe à un commentaire" loading="lazy" data-zoom>`).join('');
  }

  // ------------------------------------------------------------------ panneau latéral
  function setSide(show) {
    $('#main').classList.toggle('noside', !show);
    if (!show) $('#side').innerHTML = '';
  }
  function setActive(n, tab) {
    if (!n) return;
    if (tab) st.sideTab = tab;
    if (st.active === n && !tab) return;
    st.active = n;
    document.querySelectorAll('.art.active').forEach((a) => a.classList.remove('active'));
    const el = document.getElementById('a-' + n.id); if (el) el.classList.add('active');
    setSide(true); renderSide();
  }
  function renderSide() {
    const n = st.active; if (!n) return;
    const cm = st.cmtBy.get(n.row) || [];
    const tabs = [['cmt', `Commentaires${cm.length ? ' (' + cm.length + ')' : ''}`], ['hist', 'Historique'], ['pins', `Épinglés${st.pins.length ? ' (' + st.pins.length + ')' : ''}`]];
    let body = '';
    if (st.sideTab === 'cmt') {
      body = `<div class="tags" aria-label="Mots-clés">${n.tags.map((t) => `<span class="tag">${esc(t)}<button data-untag="${esc(t)}" aria-label="Retirer ${esc(t)}">×</button></span>`).join('')}
        <input id="tagIn" type="text" placeholder="+ mot-clé" style="border:0;background:none;padding:2px 4px;width:110px;font-size:13px" aria-label="Ajouter un mot-clé"></div>
        ${illusCardHTML(n)}
        ${cm.length ? cm.map((c) => `<div class="cmt">${avatar(agentOf(c), c.auteur, 36)}<div class="cbody"><div class="cname">${esc(authorName(c))}</div>
          <div class="who">${c.type ? `<span class="pill">${esc(c.type)}</span>` : ''}<span>${fmtDate(c.date)}</span></div>
          ${c.texte ? cmtHTML(c.texte) : ''}${c.images.length ? `<div class="thumbs" data-cimgs="${c.row}"></div>` : ''}</div></div>`).join('') : (illusOf(n).length ? '' : '<p class="hint" style="margin-top:10px">Pas encore de commentaire sur cet article.</p>')}
        <form class="form" id="cform">
          ${st.me ? `<div class="asme">${avatar(st.me, '', 28)}<span>Publier en tant que <b>${esc(agentName(st.me))}</b></span></div>` : ''}
          <select name="type" aria-label="Type de commentaire">${['Interprétation', 'Retour terrain', 'Photo / schéma', 'Question', 'Jurisprudence', 'Doctrine / réponse ministérielle'].map((t) => `<option>${t}</option>`).join('')}</select>
          <textarea name="texte" placeholder="Votre interprétation, un retour de visite, une question… (HTML accepté : <b>, <table>, <a href>…)" aria-label="Commentaire"></textarea>
          <div class="cmt-tools"><label><input type="checkbox" name="rich"> Coller avec la mise en forme (Word, LibreOffice, page web → HTML)</label><button type="button" class="linkbtn" id="cprev">Aperçu</button></div>
          <div class="cmt-prev" id="cprevbox" hidden></div>
          <label class="drop" id="drop">Glissez des photos ou schémas ici, ou <u>choisissez des fichiers</u><input type="file" name="files" accept="image/*" multiple hidden></label>
          <div class="thumbs" id="preview"></div>
          <button class="btn" type="submit">Publier le commentaire</button>
        </form>`;
    } else if (st.sideTab === 'hist' && estDoc(n.dom)) {
      const d = st.byId.get(n.legitext) || {};
      body = `<ul class="hist"><li><b>${esc(d.titre || '')}</b></li>${d.nota ? `<li>Source : ${esc(d.nota)}</li>` : ''}${d.depuis ? `<li>Édition ${esc(fmtMois(d.depuis))}</li>` : ''}<li>Fiche §${esc(n.num)}, ${esc(pagesLabel(n))}</li></ul>
        <p style="margin-top:14px">${n.lien ? `<a href="${esc(n.lien)}" target="_blank" rel="noopener">${/^https?:/.test(n.lien) ? 'Voir sur Légifrance ↗' : 'Ouvrir le PDF à cette page ↗'}</a>` : ''}</p>`;
    } else if (st.sideTab === 'hist') {
      const hist = n.hist || [];
      body = `<ul class="hist">
        ${n.depuis ? `<li><b>Version en vigueur depuis le ${fmtDate(n.depuis)}</b></li>` : ''}
        ${hist.slice().reverse().map((h) => `<li>${esc({ MODIFIE: 'Modifié par', CREE: 'Créé par', CREATION: 'Créé par', TRANSFERE: 'Transféré par', ABROGE: 'Abrogé par' }[h.type] || h.type)} ${esc(h.texte)}</li>`).join('') || '<li class="hint">Aucune modification depuis la version initiale.</li>'}
        </ul>
        ${n.fut ? `<h3 style="font-size:14px;margin:16px 0 6px">Nouvelle rédaction au ${fmtDate(n.futDate)}</h3><p class="hint">${esc((n.futPar || []).map((h) => h.texte).join(' ; '))}</p><div class="legal diff" style="font-size:13.5px">${n.texte ? diffHTML(n.texte, n.fut) : esc(n.fut)}</div>` : ''}
        <p style="margin-top:14px">${n.lien ? `<a href="${esc(n.lien)}" target="_blank" rel="noopener">Historique complet sur Légifrance ↗</a>` : ''}</p>`;
    } else {
      body = st.pins.length ? st.pins.map((id) => { const p = st.byId.get(id); return p ? `<div class="pin dom-${p.dom}"><header><button class="plate" style="position:static;width:auto;font-size:16px;padding:3px 7px" data-open="${p.id}">${esc(dispNum(p))}</button><button class="iconbtn" data-unpin="${p.id}" aria-label="Retirer">×</button></header><div class="legal" data-pinbody="${p.id}">${safeHTML(p.html, p.texte || p.fut)}</div></div>` : ''; }).join('')
        : '<p class="hint">Épinglez des articles pour les garder sous les yeux pendant la lecture, par exemple pour comparer deux dispositions.</p>';
    }
    $('#side').innerHTML = `<div class="side-h dom-${n.dom}"><button class="plate" data-open="${n.id}">${esc(dispNum(n))}</button>
      <div class="t">${esc(n.chemin.split(' › ').slice(-2).join(' › '))}</div>
      <div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${st.sideTab === k}" data-stab="${k}">${l}</button>`).join('')}</div></div>
      <div class="side-b">${body}</div>`;
    document.querySelectorAll('#side [data-cimgs]').forEach(async (el) => {
      const c = st.comments.find((x) => x.row === +el.dataset.cimgs);
      const urls = await Promise.all(c.images.map(attUrl));
      el.innerHTML = urls.map((u) => `<img src="${esc(u)}" alt="Image jointe" data-zoom>`).join('');
    });
    document.querySelectorAll('#side [data-pinbody]').forEach((el) => linkify(el, st.byId.get(el.dataset.pinbody)));
    wireForm(n);
  }

  function wireForm(n) {
    const f = $('#cform'); if (!f) return;
    let files = [];
    const drop = $('#drop', f), input = f.files;
    const show = () => { $('#preview', f).innerHTML = files.map((x) => `<img src="${URL.createObjectURL(x)}" alt="">`).join(''); };
    input.addEventListener('change', () => { files = files.concat([...input.files]); show(); });
    ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (e) => { e.preventDefault(); files = files.concat([...e.dataTransfer.files].filter((x) => x.type.startsWith('image/'))); show(); });
    f.texte.addEventListener('paste', (e) => {
      const cd = e.clipboardData || {};
      const imgs = [...cd.files || []].filter((x) => x.type.startsWith('image/'));
      if (imgs.length) { files = files.concat(imgs); show(); }
      const h = f.rich.checked && cd.getData && cd.getData('text/html');
      if (h) {
        e.preventDefault();
        const body = (h.match(/<body[^>]*>([\s\S]*)<\/body>/i) || [, h])[1].replace(/<!--[\s\S]*?-->/g, '').trim();
        const clean = cmtHTML(body).replace(/^<div class="txt rich">|<\/div>$/g, '');
        const t = f.texte; t.setRangeText(clean, t.selectionStart, t.selectionEnd, 'end');
        t.dispatchEvent(new Event('input'));
      }
    });
    const pbox = $('#cprevbox', f);
    const pv = () => { pbox.innerHTML = f.texte.value.trim() ? cmtHTML(f.texte.value) : '<p class="hint">Rien à afficher.</p>'; };
    $('#cprev', f).addEventListener('click', () => { pbox.hidden = !pbox.hidden; if (!pbox.hidden) pv(); });
    f.texte.addEventListener('input', () => { if (!pbox.hidden) pv(); });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const texte = f.texte.value.trim();
      if (!texte && !files.length) { toast('Écrivez un commentaire ou ajoutez une image.'); return; }
      const btn = $('button[type=submit]', f); btn.disabled = true; btn.textContent = 'Publication…';
      try {
        const rec = { Article: n.row, Type: f.type.value, Texte: texte };
        if (files.length) {
          if (st.inGrist) { await ensureCol('REG_Commentaires', 'Images_data'); rec.Images_data = JSON.stringify(await Promise.all(files.map((x) => toDataURL(x)))); }
          else rec.Images = ['L', ...(await upload(files))];
        }
        const ok = await act([['AddRecord', 'REG_Commentaires', null, rec]]);
        if (ok) { toast('Commentaire publié'); await reload(); }
      } catch (err) { toast('Échec : ' + err.message); btn.disabled = false; btn.textContent = 'Publier le commentaire'; }
    });
    const tagIn = $('#tagIn');
    tagIn.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter' || !tagIn.value.trim()) return;
      e.preventDefault();
      const tags = [...new Set([...n.tags, tagIn.value.trim()])];
      if (await act([['UpdateRecord', 'REG_Articles', n.row, { Mots_cles: ['L', ...tags] }]])) { n.tags = tags; renderSide(); refreshArticle(n); buildIndex(); }
    });
  }
  function refreshArticle(n) {
    const el = document.getElementById('a-' + n.id); if (!el || !readCtx) return;
    el.outerHTML = itemHTML(n);
    const nel = document.getElementById('a-' + n.id); linkify($('.legal', nel), n); nel.classList.add('active'); observeArticles();
  }

  // ------------------------------------------------------------------ diff mot à mot
  function diffHTML(a, b) {
    const A = a.split(/(\s+)/), B = b.split(/(\s+)/);
    const n = A.length, m = B.length;
    if (n * m > 6e6) return `<p><b>Texte actuel</b></p><p>${esc(a)}</p><p><b>Nouvelle rédaction</b></p><p>${esc(b)}</p>`;
    const dp = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * (m + 1) + j] = A[i] === B[j] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
    let i = 0, j = 0, out = '';
    while (i < n && j < m) {
      if (A[i] === B[j]) { out += esc(A[i]); i++; j++; }
      else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) { out += `<del>${esc(A[i])}</del>`; i++; }
      else { out += `<ins>${esc(B[j])}</ins>`; j++; }
    }
    while (i < n) out += `<del>${esc(A[i++])}</del>`;
    while (j < m) out += `<ins>${esc(B[j++])}</ins>`;
    return '<p>' + out.replace(/<\/del><del>/g, '').replace(/<\/ins><ins>/g, '').replace(/\n+/g, '</p><p>') + '</p>';
  }

  // ------------------------------------------------------------------ recherche
  function domFilter(i) { return st.domOn.has(st.idxRows[i].dom); }
  function codeHit(q) {
    const m = q.trim().match(/^(?:type\s+)?([a-z]{1,3}|[A-Z]{4,6})$/i); if (!m) return null;
    if (m[1].length > 3 && m[1] !== m[1].toUpperCase()) return null; // « bois » reste une recherche, « BOIS » ouvre le document
    const c = m[1].toUpperCase();
    for (const dom of ORDRE_DOM) for (const g of st.plans[dom] || []) for (const t of g.tuiles) if (t.code === c && t.node && (dom === 'ERP' || /^[A-Z]{2,}$/.test(c))) return t;
    return null;
  }
  function directHit(q) {
    const m = q.match(/^\s*(?:art(?:icle)?\.?\s*)?([LRD]\.?\s?\d{3,4}(?:-\d+){1,2}|[A-Z]{1,3}\s?\d{1,3}(?:\s?bis)?|\d{1,3})\s*$/i);
    if (!m) return [];
    const k = S.normNum(m[1]);
    return (st.refGlobal.get(k) || []).filter((n) => st.domOn.has(n.dom));
  }
  function rank(q) {
    const { terms, recognized } = S.buildQuery(q, st.syn);
    const sc = st.index.score(terms, domFilter);
    const ids = []; for (let i = 0; i < sc.length; i++) if (sc[i] > 0) ids.push(i);
    ids.sort((a, b) => sc[b] - sc[a]);
    return { ids, sc, terms, recognized };
  }
  function hitHTML(n, terms, nSent = 1) {
    const nc = (st.cmtBy.get(n.row) || []).length;
    const body = n.type === 'Article' ? S.snippet(n.texte || n.fut, terms, 300, nSent) : S.highlight(n.titre, terms);
    return `<div class="hit dom-${n.dom}"><button class="plate" data-open="${n.id}">${n.type === 'Article' ? esc(dispNum(n)) : '§'}</button>
      <div><div class="where">${esc(DOMAINES[n.dom].court)} › ${esc(n.chemin.split(' › ').slice(-2).join(' › '))}${estDoc(n.dom) && n.type === 'Article' ? ` › <b>${esc(n.titre)}</b>` : ''}</div>
      <div class="snip">${body}</div>
      <div class="meta">${n.futDate ? `<span class="pill warn">Modifié au ${fmtDate(n.futDate)}</span>` : ''}${nc ? `<span class="pill">💬 ${nc}</span>` : ''}${n.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div></div></div>`;
  }
  /* ------------------------------------------------------------------ recherche par texte (décret, arrêté…)
     Les décrets et arrêtés modificatifs ne sont pas des textes suivis : leur contenu est intégré aux codes et
     arrêtés consolidés. L'historique de chaque article dit quel texte a produit sa version en vigueur (ou à venir) :
     taper « 2025-1100 » ou « décret du 19 novembre 2025 » liste les articles créés, modifiés ou abrogés. */
  const MOIS_TX = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
  const RX_TX_DATE = new RegExp('\\b(decret|arrete|loi|ordonnance)s?\\b(?:\\s+n\\W{0,3}\\s*[\\d-]+)?\\s+du\\s+(1er|\\d{1,2})\\s+(' + MOIS_TX.join('|') + ')\\s+(\\d{4})');
  function refTexte(str) {
    const f = S.fold(str).replace(/\s+/g, ' ');
    const r = {};
    const mn = str.match(/(?:^|[^A-Za-z.\d-])(?:n[°o]\s*)?((?:19|20)\d{2}|\d{2})-(\d{1,5})(?![\d-])/);
    if (mn) r.num = mn[1] + '-' + mn[2];
    const md = f.match(RX_TX_DATE);
    if (md) {
      r.nature = md[1];
      r.date = `${md[4]}-${String(MOIS_TX.indexOf(md[3]) + 1).padStart(2, '0')}-${String(md[2] === '1er' ? 1 : +md[2]).padStart(2, '0')}`;
    }
    return r;
  }
  const nomTexte = (s) => (s || '').replace(/\s+/g, ' ').replace(/\s*-\s*art\..*$/i, '').replace(/\bn°\s*/i, 'n° ').trim();
  function indexTextes() {
    const T = new Map();
    const add = (n, h, quand) => {
      if (!h || !h.texte) return;
      const nom = nomTexte(h.texte);
      const cle = h.cid || nom;
      let t = T.get(cle);
      if (!t) {
        const r = refTexte(nom);
        t = { cid: h.cid || '', nom, num: r.num || '', nature: r.nature || S.fold(nom.split(' ')[0]), date: r.date || h.date || '', arts: [] };
        T.set(cle, t);
      }
      if (!t.arts.some((a) => a.n === n && a.quand === quand)) t.arts.push({ n, type: h.type, quand });
    };
    for (const n of st.nodes) {
      if (n.type !== 'Article') continue;
      for (const h of Array.isArray(n.hist) ? n.hist : []) add(n, h, 'fait');
      for (const h of Array.isArray(n.futPar) ? n.futPar : []) add(n, h, 'avenir');
    }
    st.textesModif = [...T.values()];
  }
  function textesDe(q) {
    const r = refTexte(q);
    if (!r.num && !r.date) return { modif: [], suivis: [] };
    if (!st.textesModif) indexTextes();
    const ok = (t) => (r.num ? t.num === r.num : true) && (r.date ? t.date === r.date && (!r.nature || t.nature === r.nature) : true);
    const modif = st.textesModif.filter((t) => ok(t) && t.arts.some((a) => st.domOn.has(a.n.dom)));
    const suivis = st.nodes.filter((n) => n.type === 'Texte' && n.titre && st.domOn.has(n.dom) && (() => {
      const t = refTexte(n.titre); return (r.num ? t.num === r.num : true) && (r.date ? t.date === r.date && (!r.nature || t.nature === r.nature) : true);
    })());
    return { modif, suivis };
  }
  function actionTexte(a) {
    const n = a.n, auj = today();
    const quand = (d, passe, futur) => (d ? (d > auj ? `${futur} ${fmtDate(d)}` : `${passe} ${fmtDate(d)}`) : '');
    if (a.quand === 'avenir') return { rang: 1, txt: `Nouvelle version ${quand(n.futDate, 'depuis le', 'au')}`, futur: true };
    if (a.type === 'ABROGE') return { rang: 3, txt: n.fin ? `Abrogés ${quand(n.fin, 'depuis le', 'au')}` : 'Abrogés', futur: n.fin > auj };
    if (a.type === 'CREE') return { rang: 0, txt: `Créés — en vigueur ${quand(n.depuis, 'depuis le', 'au')}`, futur: n.depuis > auj };
    return { rang: 2, txt: `Modifiés — version en vigueur ${quand(n.depuis, 'depuis le', 'au')}`, futur: n.depuis > auj };
  }
  function textesHTML(q) {
    const { modif, suivis } = textesDe(q);
    let h = suivis.map((n) => `<div class="jump dom-${n.dom}"><div><b>${esc(n.titre)}</b><div class="hint" style="margin:0">Texte suivi · ${esc(DOMAINES[n.dom].court)}</div></div><button class="btn" data-open="${n.id}" style="margin-left:auto">Ouvrir le texte</button></div>`).join('');
    for (const t of modif) {
      const arts = t.arts.filter((a) => st.domOn.has(a.n.dom));
      const groupes = new Map();
      for (const a of arts) {
        const act = actionTexte(a);
        const tx = texteDe(a.n);
        const k = `${ORDRE_DOM.indexOf(a.n.dom)}|${tx ? tx.ordre : 0}|${act.rang}|${act.txt}`;
        if (!groupes.has(k)) groupes.set(k, { dom: a.n.dom, act, ns: [], texte: tx ? tx.titre : DOMAINES[a.n.dom].court });
        groupes.get(k).ns.push(a.n);
      }
      const gs = [...groupes.entries()].sort((x, y) => x[0].localeCompare(y[0], 'fr', { numeric: true })).map(([, g]) => g);
      const aVenir = arts.filter((a) => actionTexte(a).futur).length;
      h += `<section class="txmod">
        <header><div><div class="hint" style="margin:0">Texte modificatif — non suivi en tant que tel, intégré aux textes ci-dessous</div>
          <h2>${esc(t.nom)}</h2></div>
          ${t.cid ? `<a class="btn ghost" href="https://www.legifrance.gouv.fr/jorf/id/${esc(t.cid)}" target="_blank" rel="noopener">Légifrance ↗</a>` : ''}</header>
        <p class="hint">${arts.length} article${arts.length > 1 ? 's' : ''} des textes suivis${aVenir ? ` · <b>${aVenir} changement${aVenir > 1 ? 's' : ''} encore à venir</b>` : ''}</p>
        ${gs.map((g) => `<div class="txgrp dom-${g.dom}"><div class="txlib"><span class="pill${g.act.futur ? ' warn' : ''}">${esc(g.act.txt)}</span> <span class="where">${esc(g.texte)}</span></div>
          <div class="txarts">${g.ns.sort((a, b) => a.ordre - b.ordre).map((n) => `<button data-open="${n.id}">${esc(dispNum(n))}</button>`).join('')}</div></div>`).join('')}
        <p class="hint" style="margin-bottom:0">D'après l'historique de chaque article : un article modifié depuis par un autre texte n'apparaît plus ici.</p>
      </section>`;
    }
    return h;
  }
  /* Les fiches ne sont pas des articles : elles ont leur propre index, interrogé avec les mêmes
     termes et les mêmes synonymes que la réglementation. */
  function bpHitsHTML(q, qterms) { return RK.map((r) => bpHitsRub(r, qterms)).join(''); }
  function bpHitsRub(r, qterms) {
    const L = rub(r);
    if (!L.index || !L.rows.length || !qterms || !qterms.size) return '';
    const sc = L.index.score(qterms, null);
    let max = 0;
    for (let i = 0; i < sc.length; i++) if (sc[i] > max) max = sc[i];
    // un seul terme sur quinze suffit à faire un score : on écarte ce qui n'approche pas le meilleur
    const seuil = max * 0.45;
    const hits = [];
    for (let i = 0; i < sc.length; i++) if (sc[i] >= seuil && sc[i] > 0) hits.push(i);
    if (!hits.length) return '';
    hits.sort((a, b) => sc[b] - sc[a]);
    const top = hits.slice(0, 5).map((i) => L.rows[i]);
    const R = RUBS[r];
    return `<section class="jhits"><h2>${esc(R.tuile)} <span class="hint">${hits.length} ${esc(hits.length > 1 ? R.unites : R.unite)}</span></h2>
      <ul class="bplist">${top.map(bpChip).join('')}</ul>
      ${hits.length > 5 ? `<p class="hint"><button class="linkbtn" data-bp-board="${r}">Tout voir</button></p>` : ''}</section>`;
  }

  function renderSearch(q) {
    setSide(false);
    $('#read').className = 'pane readpane';
    if (!q.trim()) return renderHome();
    if (st.sfq !== q) { st.sf = null; st.sfq = q; }
    const direct = directHit(q);
    const ch = codeHit(q);
    const r = rank(q);
    const tx = textesHTML(q);
    /* Restreindre une liste de résultats, c'est le seul endroit où filtrer par réglementation a
       un sens : on ne retire pas un texte du corpus, on regarde d'abord les réponses ERP. Le
       choix ne vaut que pour cette recherche et s'oublie à la suivante. */
    const parDom = new Map();
    for (const i of r.ids) { const d = st.idxRows[i].dom; parDom.set(d, (parDom.get(d) || 0) + 1); }
    if (st.sf && !parDom.has(st.sf)) st.sf = null;
    const facettes = parDom.size > 1
      ? `<div class="facettes" role="group" aria-label="Restreindre à une réglementation">
          <button class="chip${st.sf ? '' : ' on'}" data-sfd="">Toutes <b>${r.ids.length}</b></button>
          ${ORDRE_DOM.filter((d) => parDom.has(d)).map((d) => `<button class="chip dom-${d}${st.sf === d ? ' on' : ''}" data-sfd="${d}"><span class="dot"></span>${esc(DOMAINES[d].court)} <b>${parDom.get(d)}</b></button>`).join('')}
        </div>`
      : '';
    const ids = st.sf ? r.ids.filter((i) => st.idxRows[i].dom === st.sf) : r.ids;
    const shown = ids.slice(0, 50);
    $('#read').innerHTML = `<div class="results">
      ${ch ? `<div class="jump dom-ERP"><span class="bigplate sm">${esc(ch.code)}</span><div><b>${esc(ch.label)}</b><div class="hint" style="margin:0">${esc(rangeTxt(ch))} · ${ch.arts} articles</div></div><button class="btn" data-open="${ch.node}" style="margin-left:auto">Ouvrir le chapitre</button></div>` : ''}
      ${direct.map((n) => `<div class="jump dom-${n.dom}"><button class="plate" style="position:static;width:auto" data-open="${n.id}">${esc(dispNum(n))}</button><div><b>${esc(DOMAINES[n.dom].label)}</b><div class="hint" style="margin:0">${esc(n.chemin.split(' › ').slice(-1)[0])}</div></div><button class="btn" data-open="${n.id}" style="margin-left:auto">Ouvrir</button></div>`).join('')}
      ${tx}
      ${r.ids.length || !tx ? `<h1 id="resH1">${ids.length ? ids.length.toLocaleString('fr-FR') + ' résultat' + (ids.length > 1 ? 's' : '') : 'Aucun résultat'} pour « ${esc(q)} »</h1>` : ''}
      ${facettes}
      <p class="hint">${r.recognized.length ? 'Termes associés inclus : ' + r.recognized.map((x) => esc(x.group.key)).join(', ') + '. ' : ''}Passez en mode « Question » pour une réponse guidée.</p>
      ${shown.slice(0, 6).map((i) => hitHTML(st.idxRows[i], r.terms)).join('')}
      ${bpHitsHTML(q, r.terms)}
      ${jurisHitsHTML(q, r.terms, 3)}
      <section class="jhits vighits" id="vigHits" hidden></section>
      ${shown.slice(6).map((i) => hitHTML(st.idxRows[i], r.terms)).join('')}
      ${!r.ids.length && !tx ? '<p class="empty">Essayez un terme plus général ou un synonyme.</p>' : ''}
    </div>`;
    $('#read').scrollTop = 0;
    if (!direct.length && !ch && !tx) vigieHits(q);
  }
  /* Décisions de justice (Vigie PREV) dans la recherche générale : fiches et texte intégral, chargées après coup */
  let vigSeq = 0;
  async function vigieHits(q) {
    const seq = ++vigSeq;
    if (q.trim().length < 3) return;
    await new Promise((r) => setTimeout(r, 500)); // on attend que la frappe se pose avant d'interroger l'open data
    if (seq !== vigSeq) return;
    const r = await vigieChercher(q).catch(() => null);
    const box = $('#vigHits');
    if (seq !== vigSeq || !r || !box) return;
    const D = st.vigie.decisions;
    const tous = new Set([...r.fiche, ...r.integral]);
    const ids = [...tous].sort((a, b) => (r.sc[b] || 0) + (r.integral.has(b) ? 0.5 : 0) - (r.sc[a] || 0) - (r.integral.has(a) ? 0.5 : 0) || D[b].d.localeCompare(D[a].d));
    if (!ids.length) return;
    D.forEach((d) => { d._integral = false; });
    r.integral.forEach((i) => { if (!(r.sc[i] > 0)) D[i]._integral = true; });
    box.innerHTML = `<h2>Vigie PREV — décisions de justice <span class="hint">${ids.length} décision${ids.length > 1 ? 's' : ''}</span></h2>
      <div class="vgrid">${ids.slice(0, 4).map((i) => vigieCard(D[i], i, r.terms, true).replace('data-vgo="', `data-vgo-q="${esc(q)}" data-vgo="`)).join('')}</div>
      <button class="linkish" data-vq="${esc(q)}">Voir les ${ids.length} décisions dans Vigie PREV</button>`;
    box.hidden = false;
    const vide = $('.results > p.empty'); if (vide) vide.hidden = true;
    const h1 = $('#resH1'); if (h1 && !$('.results .hit')) h1.textContent = `Décisions de justice pour « ${q} »`;
  }

  // ------------------------------------------------------------------ « question » : recherche guidée
  const TYPE_LETTRES = 'JLMNOPRSTUVWXY'.split('');
  function understand(q, recognized) {
    const f = S.fold(q);
    const dom = [];
    if (/\b(erp|etablissement recevant|recevant du public)\b/.test(f)) dom.push('ERP');
    if (/\b(igh|grande hauteur)\b/.test(f)) dom.push('IGH');
    if (/\b(habitation|logement|immeuble d habitation|1re famille|2e famille|3e famille|4e famille)\b/.test(f)) dom.push('HAB');
    if (/\b(travail|employeur|salarie|travailleur|bureau)\b/.test(f)) dom.push('CDT');
    const types = new Set();
    const mt = q.match(/\btype\s+([JLMNOPRSTUVWXY])\b/gi) || [];
    mt.forEach((x) => types.add(x.slice(-1).toUpperCase()));
    for (const r of recognized) { const m = r.group.key.match(/^type ([A-Z])$/); if (m) types.add(m[1]); }
    if (types.size && !dom.includes('ERP')) dom.push('ERP');
    const cat5 = /\b(5e|5eme|cinquieme)\s+categorie\b|\bpetits? etablissements?\b/.test(f);
    const notions = recognized.filter((r) => !/^type /.test(r.group.key)).map((r) => r.group.key);
    return { dom, types: [...types], cat5, notions };
  }
  function boost(n, u) {
    let k = 1;
    if (u.dom.length) k *= u.dom.includes(n.dom) ? 1.35 : 0.55;
    if (u.types.length && n.dom === 'ERP') {
      const p = (n.num.match(/^[A-Z]+/) || [''])[0];
      if (u.types.includes(p)) k *= 1.9;
      else if (TYPE_LETTRES.includes(p)) k *= 0.35;
    }
    if (n.dom === 'ERP') { const p = (n.num.match(/^[A-Z]+/) || [''])[0]; if (u.cat5) k *= p === 'PE' ? 1.8 : 0.8; else if (p === 'PE') k *= 0.7; }
    if (n.type !== 'Article') k *= 0.5;
    return k;
  }
  let askSeq = 0;
  async function renderAsk(q) {
    setSide(false);
    $('#read').className = 'pane readpane';
    if (!q.trim()) return renderHome();
    const seq = ++askSeq;
    const r = rank(q);
    const u = understand(q, r.recognized);
    const N = st.idxRows.length;
    let sem = null;
    if (st.semOn) {
      $('#read').innerHTML = `<div class="results"><p class="hint">Analyse de la question…</p></div>`;
      sem = await S.Semantic.scores(q, N).catch(() => null);
      if (seq !== askSeq) return;
    }
    const maxB = r.ids.length ? r.sc[r.ids[0]] : 1;
    const cand = new Map();
    r.ids.slice(0, 400).forEach((i) => cand.set(i, (r.sc[i] / maxB) * (sem ? 0.5 : 1)));
    if (sem) {
      const idx = []; for (let i = 0; i < N; i++) if (domFilter(i)) idx.push(i);
      idx.sort((a, b) => sem[b] - sem[a]);
      const top = sem[idx[0]] || 1, floor = sem[idx[Math.min(300, idx.length - 1)]] || 0;
      idx.slice(0, 300).forEach((i) => cand.set(i, (cand.get(i) || 0) + 0.5 * Math.max(0, (sem[i] - floor) / (top - floor || 1))));
    }
    const ranked = [...cand.entries()].map(([i, s]) => [i, s * boost(st.idxRows[i], u)]).sort((a, b) => b[1] - a[1]).map((x) => st.idxRows[x[0]]).filter((n) => n.type === 'Article');
    const top = ranked.slice(0, 5), next = ranked.slice(5, 15);
    const futs = top.filter((n) => n.futDate);
    const pills = [
      ...u.dom.map((d) => `<span class="pill">${esc(DOMAINES[d].label)}</span>`),
      ...u.types.map((t) => `<span class="pill">ERP type ${t}</span>`),
      ...(u.cat5 ? ['<span class="pill">5e catégorie</span>'] : []),
      ...u.notions.map((x) => `<span class="pill">${esc(x)}</span>`),
    ];
    const llm = store.get('llm', {});
    $('#read').innerHTML = `<div class="results">
      <div class="answer">
        <h2>${top.length ? 'Articles à lire en priorité' : 'Aucun article ne correspond'}</h2>
        ${pills.length ? `<div class="understood"><span class="hint" style="margin:0">Compris :</span>${pills.join('')}</div>` : ''}
        <div id="gen"></div>
        <ol>${top.map((n) => `<li class="dom-${n.dom}"><b><button class="ref" data-ref="${n.id}" data-open="${n.id}" style="cursor:pointer">${esc(dispNum(n))}</button></b> <span class="hint">— ${esc(n.chemin.split(' › ').slice(-1)[0])}</span><div class="snip">${S.snippet(n.texte || n.fut, r.terms, 260, 2)}</div>${n.futDate ? `<span class="pill warn">Nouvelle rédaction au ${fmtDate(n.futDate)}</span>` : ''}</li>`).join('')}</ol>
        ${futs.length ? `<p class="pill warn" style="white-space:normal">Attention : ${futs.map(dispNum).join(', ')} ${futs.length > 1 ? 'vont changer' : 'va changer'} prochainement. Vérifiez la date de dépôt de votre dossier.</p>` : ''}
        <p class="disclaim">Extraits tirés des textes officiels, classés par pertinence. ${st.semOn ? 'Recherche par le sens activée.' : 'Activez la recherche sémantique dans les réglages pour mieux comprendre les questions formulées librement.'} Lisez toujours l'article complet avant de conclure.</p>
      </div>
      ${jurisHitsHTML(q, r.terms, 3)}
      ${next.length ? `<h1 style="font-size:16px">Pour aller plus loin</h1>${next.map((n) => hitHTML(n, r.terms)).join('')}` : ''}
    </div>`;
    $('#read').scrollTop = 0;
    if (top.length && (PONT.pret || (llm.url && llm.key))) generate(q, top, seq);
  }

  /* ------------------------------------------------------------------ pont Albert
     Albert ne renvoie aucun en-tête CORS : une page web d'un autre domaine ne peut pas l'appeler,
     et aucun réglage ici n'y changera rien. Une extension de navigateur, elle, en a le droit. Si le
     script « Albert — pont » est installé sur le poste, on passe par lui ; sinon on tente l'appel
     direct, qui échouera, et le message le dira franchement plutôt que de laisser chercher.
     Avantage de côté : la clé vit dans l'extension, jamais dans cette page. */
  const PONT = { present: false, pret: false, modele: '', attentes: new Map(), n: 0 };

  addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.canal !== 'albert-pont-reponse') return;
    PONT.present = true;
    if (d.pret !== undefined) { PONT.pret = d.pret; PONT.modele = d.modele || ''; majPont(); }
    const w = PONT.attentes.get(d.id);
    if (w) { PONT.attentes.delete(d.id); w(d); }
  });

  function pontSonde() {
    PONT.n++;
    const id = 'ping-' + PONT.n;
    postMessage({ canal: 'albert-pont', id, type: 'ping' }, '*');
    return new Promise((ok) => { PONT.attentes.set(id, ok); setTimeout(() => { PONT.attentes.delete(id); ok(null); }, 900); });
  }

  function pontChat(corps) {
    PONT.n++;
    const id = 'chat-' + PONT.n;
    postMessage({ canal: 'albert-pont', id, type: 'chat', corps }, '*');
    return new Promise((ok, ko) => {
      PONT.attentes.set(id, (d) => (d.ok ? ok(d.texte) : ko(new Error(d.erreur || 'erreur inconnue'))));
      setTimeout(() => { if (PONT.attentes.delete(id)) ko(new Error("le pont n'a jamais répondu — le script est-il à jour ? Tampermonkey → Vérifier les mises à jour")); }, 100000);
    });
  }

  function pontTest() {
    PONT.n++;
    const id = 'test-' + PONT.n;
    postMessage({ canal: 'albert-pont', id, type: 'test' }, '*');
    return new Promise((ok) => {
      PONT.attentes.set(id, (d) => ok(d.ok ? { ok: true, texte: d.test } : { ok: false, texte: d.erreur }));
      setTimeout(() => { if (PONT.attentes.delete(id)) ok({ ok: false, texte: "le pont n'a pas répondu — script à mettre à jour (version 1.0.2 attendue)" }); }, 25000);
    });
  }

  function majPont() {
    const el = $('#pontEtat'); if (!el) return;
    el.textContent = !PONT.present
      ? "Pont non détecté. Sans lui, le navigateur refuse l'appel à Albert."
      : PONT.pret
        ? `Pont installé et clé enregistrée${PONT.modele ? ` (modèle ${PONT.modele})` : ''}. Les questions seront rédigées par Albert.`
        : "Pont installé, mais aucune clé enregistrée : menu Tampermonkey → « Albert — enregistrer ma clé ».";
  }

  async function generate(q, arts, seq) {
    const llm = store.get('llm', {});
    const box = $('#gen');
    /* Albert met souvent trente à soixante secondes sur une question de fond. Une attente muette
       ne dit pas si le modèle travaille ou si la chaîne est rompue : on montre le temps qui passe. */
    const t0 = Date.now();
    const tic = setInterval(() => {
      if (!box.isConnected || seq !== askSeq) { clearInterval(tic); return; }
      const s = Math.round((Date.now() - t0) / 1000);
      box.innerHTML = `<p class="hint">Albert rédige la réponse… ${s} s${s > 45 ? ' (les questions de fond prennent parfois une minute)' : ''}</p>`;
    }, 1000);
    box.innerHTML = '<p class="hint">Albert rédige la réponse…</p>';
    const ctx = arts.map((n) => `[${dispNum(n)}] (${DOMAINES[n.dom].label} — ${n.chemin.split(' › ').slice(-1)[0]})\n${(n.texte || n.fut).slice(0, 3500)}`).join('\n\n');
    const corps = {
      model: llm.model || undefined, temperature: 0.1, messages: [
        { role: 'system', content: "Tu es un assistant en réglementation de sécurité incendie (France). Réponds uniquement à partir des extraits fournis, en français, en citant les articles entre crochets, ex. [CO 15]. Si les extraits ne suffisent pas, dis-le clairement. Sois concis." },
        { role: 'user', content: `Extraits :\n${ctx}\n\nQuestion : ${q}` },
      ],
    };
    try {
      let txt;
      if (PONT.pret) {
        txt = await pontChat(corps);
      } else {
        const r = await fetch(llm.url, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + llm.key },
          body: JSON.stringify(corps),
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        txt = (await r.json()).choices[0].message.content;
      }
      clearInterval(tic);
      if (seq !== askSeq) return;
      box.innerHTML = `<div class="gen legal">${esc(txt).replace(/\[([^\]]{1,20})\]/g, (m, x) => { const k = st.refGlobal.get(S.normNum(x.replace(/^Art\.\s*/, ''))); return k ? `<button class="ref" data-ref="${k[0].id}" data-open="${k[0].id}" style="cursor:pointer">[${esc(x)}]</button>` : m; })}</div>`;
    } catch (e) {
      clearInterval(tic);
      /* Le cas de loin le plus fréquent, et celui qu'on ne devine pas : Albert refuse les appels
         venant d'une page web. Autant le dire, plutôt que de laisser chercher du côté de la clé. */
      const cors = !PONT.pret && /failed to fetch|networkerror|load failed/i.test(e.message || '');
      box.innerHTML = cors
        ? `<p class="hint">Albert refuse les appels venant d'une page web : c'est une restriction de son côté, pas un défaut de votre clé.
           Le script « Albert — pont » lève cet obstacle — voyez les réglages. Les articles ci-dessous restent valables.</p>`
        : `<p class="hint">Albert n'a pas répondu (${esc(e.message)}). Les articles ci-dessous restent valables.</p>`;
    }
  }

  // ------------------------------------------------------------------ veille
  st.vf = { statut: 'À lire', nature: '' };
  function renderVeille() {
    setSide(false);
    $('#read').className = 'pane readpane';
    const natures = ['Modification', 'Nouvel article', 'Abrogation', 'Modification à venir', 'Nouveau texte au JO', 'Parution SiteSecurite', 'Nouveau document', 'Document mis à jour'];
    const items = st.veille.filter((v) => (!st.vf.statut || v.statut === st.vf.statut) && (!st.vf.nature || v.nature === st.vf.nature) && (st.domOn.has(v.dom) || v.dom === 'Divers'));
    const counts = { 'À lire': st.veille.filter((v) => v.statut === 'À lire').length };
    let lastDay = '', h = '';
    for (const v of items.slice(0, 200)) {
      if (v.date !== lastDay) { lastDay = v.date; h += `<div class="vday">${fmtDate(v.date) || 'Sans date'}</div>`; }
      const n = st.byRow.get(v.art);
      h += `<div class="vitem dom-${DOMAINES[v.dom] ? v.dom : 'ERP'}${v.statut !== 'À lire' ? ' lu' : ''}" data-v="${v.row}">
        <header><span class="pill${/venir/.test(v.nature) ? ' warn' : ''}">${esc(v.nature)}</span><h3>${esc(v.titre)}</h3><span class="hint" style="margin:0">${esc(v.statut)}</span></header>
        ${v.source ? `<p class="src">${esc(v.source)}</p>` : ''}
        ${v.effet ? `<p class="src">Date d'effet : <b>${fmtDate(v.effet)}</b></p>` : ''}
        <div class="acts">
          ${n ? `<button data-open="${n.id}">Lire l'article</button>` : ''}
          ${v.nature === 'Nouveau texte au JO' && textesDe(v.titre).modif.length ? `<button data-vtx="${esc(v.titre)}">Articles concernés</button>` : ''}
          ${v.ancien || v.nouveau ? `<button data-vdiff="${v.row}">Voir les changements</button>` : ''}
          ${v.lien ? `<a href="${esc(v.lien)}" target="_blank" rel="noopener">Source ↗</a>` : ''}
          ${v.statut === 'À lire' ? `<button data-vset="${v.row}" data-s="Lu">Marquer comme lu</button>` : `<button data-vset="${v.row}" data-s="À lire">Remettre à lire</button>`}
          <button data-vimpact="${v.row}">Analyser l'impact</button>
        </div>
        <div class="vx"></div></div>`;
    }
    $('#read').innerHTML = `<div class="veille"><h1>Veille réglementaire</h1>
      <p class="hint">Chaque modification publiée au Journal officiel est détectée automatiquement dans les textes suivis, avec le texte avant et après. Les nouveaux textes du JO qui touchent la prévention sans être suivis (habilitations, décrets modificatifs…) sont signalés, et les parutions annoncées par SiteSecurite.com ajoutées en complément. Pour retrouver les articles modifiés par un décret ou un arrêté, tapez son numéro (« 2025-1100 ») ou sa date (« décret du 19 novembre 2025 ») dans la recherche.</p>
      <div class="filters">
        ${['À lire', 'Lu', 'Impact analysé', ''].map((s) => `<button class="chip" aria-pressed="${st.vf.statut === s}" data-vf="statut" data-val="${s}">${s || 'Tout'}${s === 'À lire' ? ` (${counts['À lire']})` : ''}</button>`).join('')}
        <span style="width:10px"></span>
        ${['', ...natures].map((s) => `<button class="chip" aria-pressed="${st.vf.nature === s}" data-vf="nature" data-val="${s}">${s || 'Toutes natures'}</button>`).join('')}
      </div>
      ${h || '<p class="empty">Rien à lire : la veille est à jour.</p>'}</div>`;
    $('#read').scrollTop = 0;
  }
  async function setVeille(row, fields) {
    const v = st.veille.find((x) => x.row === row);
    const ok = await act([['UpdateRecord', 'REG_Veille', row, fields]]);
    if (ok) { if (fields.Statut) v.statut = fields.Statut; if ('Analyse' in fields) v.analyse = fields.Analyse; updateBadge(); renderVeille(); }
  }
  function updateBadge() {
    const n = st.veille.filter((v) => v.statut === 'À lire').length;
    const b = $('#veilleBadge'); b.hidden = !n; b.textContent = n > 99 ? '99+' : n;
  }

  // ------------------------------------------------------------------ événements globaux
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('button, a, img[data-zoom], .lightbox'); if (!t) { if (!e.target.closest('#pop')) hidePop(); return; }
    const d = t.dataset;
    if (t.matches('img[data-zoom]')) { const lb = $('#lightbox'); $('img', lb).src = t.src; lb.classList.add('show'); return; }
    if (t.matches('.lightbox')) { t.classList.remove('show'); return; }
    if (d.ref && !d.open) { e.preventDefault(); showPop(t); return; }
    if (d.page) { const lb = $('#lightbox'); $('img', lb).src = d.page; lb.classList.add('show'); return; }
    if (d.lec) { store.set('lec', d.lec); appliqueLecture(d.lec); return; }
    if (d.sfd !== undefined) { st.sf = d.sfd || null; renderSearch(st.view.q); return; }
    if (d.board) { go({ v: 'board', dom: d.board }); return; }
    if (d.planches) { go({ v: 'planches' }); return; }
    if (d.appl) { go({ v: 'appl' }); return; }
    if (d.juris) { go({ v: 'juris' }); return; }
    if (d.vigie) { go({ v: 'vigie' }); return; }
    if (d.bpBoard) { go({ v: 'bp', r: d.bpBoard === '1' ? 'bp' : d.bpBoard }); return; }
    if (d.bp) { const [r, n] = d.bp.split(':'); go({ v: 'bpf', r, row: +n }); return; }
    if (d.bpt != null) { const i = d.bpt.indexOf(':'); const r = d.bpt.slice(0, i), t = d.bpt.slice(i + 1);
      go({ v: 'bp', r, theme: t || null, f: (st.view && st.view.f) || 'tout' }); return; }
    if (d.bpf) { const [r, f] = d.bpf.split(':'); go({ v: 'bp', r, theme: (st.view && st.view.theme) || null, f }); return; }
    if (d.bpnew) { bpEdit(null); return; }
    if (d.bpedit) { bpEdit(rub('bp').liste.find((x) => x.row === +d.bpedit) || null); return; }
    if (d.bpok) { const [r, n] = d.bpok.split(':'); bpValider(r, +n); return; }
    if (d.vgoid) { go({ v: 'vigie', jur: 'LOC', nv: 'T', focusId: d.vgoid }); return; }
    if (d.vgoQ != null) { go({ v: 'vigie', q: d.vgoQ, focus: +d.vgo }); return; }
    if (d.vq != null) { go({ v: 'vigie', q: d.vq }); return; }
    if (d.vgo != null) { go({ v: 'vigie', jur: 'LOC', nv: 'T', focus: +d.vgo }); return; }
    if (d.vjur != null) { Object.assign(st.view, { jur: d.vjur, lim: 40, focus: null }); renderVigie(); return; }
    if (d.vth != null) { Object.assign(st.view, { th: d.vth, lim: 40, focus: null }); renderVigie(); return; }
    if (d.vmore) { st.view.lim = (st.view.lim || 40) + 40; st.view.keepScroll = true; const y = $('#read').scrollTop; await renderVigie(); $('#read').scrollTop = y; return; }
    if (d.vfull != null) { vigieFull(+d.vfull, t); return; }
    if (d.vsum != null) { vigieResume(+d.vsum, t); return; }
    if (d.jfocus != null) { go({ v: 'juris', q: d.jq || '', focus: +d.jfocus }); return; }
    if (d.jall != null) { go({ v: 'juris', q: d.jall }); return; }
    if (d.jsec != null) { st.view.sec = d.jsec; renderJuris(st.view.q, d.jsec); return; }
    if (d.addschema) { addSchemaForm(d.addschema === '1' ? '' : d.addschema); return; }
    if (d.aplt) { applToggleType(d.aplt); return; }
    if (d.aplc) { const c = calcState(); const r = classer(); c.cat = r && r.cat === +d.aplc ? null : +d.aplc; saveCalc(); renderApplExt(); return; }
    if (d.calcauto) { calcState().cat = null; saveCalc(); renderPane(); return; }
    if (d.apltab) { const c = calcState(); c.tab = d.apltab; saveCalc(); renderAppl(); return; }
    if (d.generate) { applGenerate(); return; }
    if (d.copyprev) { copyPreview(d.copyprev); return; }
    if (d.calcadd) { addRow(d.calcadd); return; }
    if (d.calcdel != null) { const c = calcState(); c.rows.splice(+d.calcdel, 1); saveCalc(); renderPane(); return; }
    if (d.calcclear) { const c = calcState(); if (c.rows.length && t.dataset.armed !== '1') { t.dataset.armed = '1'; t.textContent = 'Confirmer : vider le tableau'; return; } c.rows = []; c.cat = null; c.deg = {}; saveCalc(); renderPane(); return; }
    if (d.apltog) { const y = $('#read').scrollTop; st.applOpen.has(d.apltog) ? st.applOpen.delete(d.apltog) : st.applOpen.add(d.apltog); renderApplExt(); $('#read').scrollTop = y; return; }
    if (d.gosec) { scrollToItem(d.gosec, true); return; }
    if (d.goart) { scrollToItem(d.goart); return; }
    if (d.href) { window.open(d.href, '_blank', 'noopener'); return; }
    if (d.open) { hidePop(); openNode(d.open); return; }
    if (d.tog) { st.expanded.has(d.tog) ? st.expanded.delete(d.tog) : st.expanded.add(d.tog); renderTree(); return; }
    if (d.focus) { st.pinActive = Date.now() + 1500; setActive(st.byId.get(d.focus), d.tab || st.sideTab); $('#side').classList.add('open'); if (d.tab === 'cmt') setTimeout(() => { const ta = $('#cform textarea'); ta && ta.focus(); }, 50); return; }
    if (d.stab) { st.sideTab = d.stab; renderSide(); return; }
    if (d.pin) { if (!st.pins.includes(d.pin)) st.pins.unshift(d.pin); hidePop(); st.sideTab = 'pins'; if (!st.active) st.active = st.byId.get(d.pin); setSide(true); renderSide(); $('#side').classList.add('open'); toast('Article épinglé'); return; }
    if (d.unpin) { st.pins = st.pins.filter((x) => x !== d.unpin); renderSide(); return; }
    if (d.untag) { const n = st.active; const tags = n.tags.filter((x) => x !== d.untag); if (await act([['UpdateRecord', 'REG_Articles', n.row, { Mots_cles: ['L', ...tags] }]])) { n.tags = tags; renderSide(); refreshArticle(n); } return; }
    if (d.cite) {
      const { n, al } = nodeDeCle(d.cite);
      if (!n) { toast('Article introuvable'); return; }
      await citer(citeRef(n, al), citeHref(d.cite), al ? "Citation de l'alin\u00e9a" : 'Citation');
      return;
    }
    if (d.citebp) {
      const [r, row] = d.citebp.split(':');
      const pr = rub(r).liste.find((x) => x.row === +row);
      if (!pr) return;
      const ref = `${pr.nature || 'Fiche'}${pr.ref ? ' \u2014 ' + pr.ref : ''} \u2014 ${pr.titre}`;
      // la doctrine reste dans Grist : on renvoie vers l'article commenté, où elle figure
      const cible = pr.arts.map((k) => (st.refGlobal.get(k) || [])[0]).find(Boolean);
      if (cible) await citer(ref, citeHref(citeKey(cible)), 'Citation');
      else {
        const ok = await putClipboard(esc(ref), ref);
        toast(ok ? "R\u00e9f\u00e9rence copi\u00e9e \u2014 cet avis ne cite aucun article, donc pas de lien" : ref);
      }
      return;
    }
    if (d.copy) { const n = st.byId.get(d.copy); const ref = estDoc(n.dom) ? `${n.chemin.split(' › ')[0]}, §${n.num} ${n.titre} (${pagesLabel(n)})` : `${dispNum(n)} — ${n.chemin.split(' › ')[0]}`; try { await navigator.clipboard.writeText(ref); toast('Référence copiée'); } catch (err) { toast(ref); } return; }
    if (d.ss) { const n = st.byId.get(d.ss); try { await navigator.clipboard.writeText(dispNum(n)); } catch (err) { /* presse-papiers indisponible */ } window.open(ssPortal(n.dom), '_blank', 'noopener'); toast(`${dispNum(n)} copié : collez-le dans la recherche SiteSecurite`); return; }
    if (d.vf) { st.vf[d.vf] = d.val; renderVeille(); return; }
    if (d.vset) { setVeille(+d.vset, { Statut: d.s }); return; }
    if (d.vtx) { $('#q').value = d.vtx; go({ v: 'search', q: d.vtx }); return; }
    if (d.vdiff) { const v = st.veille.find((x) => x.row === +d.vdiff); const box = $('.vx', t.closest('.vitem')); box.innerHTML = box.innerHTML ? '' : `<div class="diff legal">${v.ancien && v.nouveau ? diffHTML(v.ancien, v.nouveau) : v.nouveau ? `<ins>${esc(v.nouveau)}</ins>` : `<del>${esc(v.ancien)}</del>`}</div>`; return; }
    if (d.vimpact) { const v = st.veille.find((x) => x.row === +d.vimpact); const box = $('.vx', t.closest('.vitem')); box.innerHTML = `<textarea aria-label="Analyse d'impact" placeholder="Conséquences pour vos dossiers, établissements concernés…">${esc(v.analyse)}</textarea><div style="display:flex;justify-content:flex-end;margin-top:6px"><button class="btn" data-vsave="${v.row}">Enregistrer l'analyse</button></div>`; $('textarea', box).focus(); return; }
    if (d.vsave) { const ta = $('textarea', t.closest('.vitem')); setVeille(+d.vsave, { Analyse: ta.value, Statut: 'Impact analysé' }); return; }
    if (d.dom) { st.domOn.has(d.dom) ? st.domOn.delete(d.dom) : st.domOn.add(d.dom); if (!st.domOn.size) ORDRE_DOM.forEach((x) => st.domOn.add(x)); store.set('dom', [...st.domOn]); renderChips(); renderDomPref(); go(st.view, false); return; }
  });
  // volets repliables : sommaire (gauche) et commentaires (droite), mémorisés pour l'agent
  function setVolet(cote, cache) {
    const main = $('#main'); const btn = $(cote === 'tree' ? '#edgeTree' : '#edgeSide');
    main.classList.toggle('hide-' + cote, cache);
    btn.setAttribute('aria-expanded', String(!cache));
    btn.title = (cache ? 'Afficher ' : 'Masquer ') + (cote === 'tree' ? 'le sommaire ( [ )' : 'le panneau des commentaires ( ] )');
    store.set('volet-' + cote, cache);
  }
  const toggleVolet = (cote) => setVolet(cote, !$('#main').classList.contains('hide-' + cote));
  st.figsOuvertes = !!store.get('figs-ouvertes', false);
  // « toggle » ne remonte pas : on l'écoute à la capture pour charger l'image au dépliage
  document.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (d.matches && d.matches('details.illus') && d.open) {
      d.querySelectorAll('img[data-src]').forEach((im) => { im.src = im.dataset.src; im.removeAttribute('data-src'); });
    }
  }, true);
  setVolet('tree', !!store.get('volet-tree', false));
  setVolet('side', !!store.get('volet-side', false));
  $('#edgeTree').addEventListener('click', () => toggleVolet('tree'));
  $('#edgeSide').addEventListener('click', () => toggleVolet('side'));

  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '[' || e.key === ']')) { e.preventDefault(); toggleVolet(e.key === '[' ? 'tree' : 'side'); return; }
    if (e.key === 'Escape') { hidePop(); $('#lightbox').classList.remove('show'); $('#tree').classList.remove('open'); $('#side').classList.remove('open'); }
    if (typing) return;
    if (e.key === '/' || (e.key === 'k' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); $('#q').focus(); $('#q').select(); }
    if ((e.key === 'j' || e.key === 'k') && st.view.v === 'read' && st.active) {
      const arts = [...document.querySelectorAll('.art')]; const i = arts.findIndex((a) => a.dataset.art === st.active.id);
      const nx = arts[i + (e.key === 'j' ? 1 : -1)]; if (nx) { st.pinActive = Date.now() + 800; nx.scrollIntoView({ block: 'start' }); setActive(st.byId.get(nx.dataset.art)); }
    }
  });

  // recherche
  const q = $('#q');
  const live = debounce(() => { if (st.mode === 'search') { if (q.value.trim()) go({ v: 'search', q: q.value }, false); } }, 200);
  q.addEventListener('input', live);
  q.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    live.cancel();
    if (!q.value.trim()) return;
    const ch = st.mode === 'search' ? codeHit(q.value) : null;
    if (ch) { openNode(ch.node); return; }
    const direct = st.mode === 'search' ? directHit(q.value) : [];
    if (direct.length === 1) { openNode(direct[0].id); return; }
    go({ v: st.mode === 'ask' ? 'ask' : 'search', q: q.value });
  });
  function setMode(m) {
    st.mode = m;
    $('#mSearch').setAttribute('aria-pressed', m === 'search'); $('#mAsk').setAttribute('aria-pressed', m === 'ask');
    q.placeholder = m === 'ask' ? 'Posez votre question, ex. : largeur des dégagements dans un ERP de type L' : "Mot-clé, n° d'article (CO 15, R. 4227-28) ou question…";
    q.focus();
  }
  $('#mSearch').onclick = () => setMode('search');
  $('#mAsk').onclick = () => setMode('ask');
  $('#btnHome').onclick = () => { q.value = ''; go({ v: 'home' }); };
  $('#btnVeille').onclick = () => go({ v: 'veille' });
  $('#btnAppl').onclick = () => go({ v: 'appl' });
  $('#btnTree').onclick = () => $('#tree').classList.toggle('open');
  $('#btnSide').onclick = () => $('#side').classList.toggle('open');

  /* Ces pastilles étaient des filtres qu'on décochait pour retirer une réglementation du
     corpus. Personne ne fait ça : on n'exclut pas un règlement, on y va. Elles mènent donc
     maintenant à la réglementation qu'elles nomment. Masquer durablement un domaine qu'on ne
     traite jamais reste possible, mais c'est une préférence — elle a sa place dans les
     réglages, pas sous la main de tout le monde. Le code couleur, lui, ne bouge pas. */
  function renderChips() {
    $('#domChips').innerHTML = ORDRE_DOM.filter((d) => st.domOn.has(d) && st.nodes.some((n) => n.dom === d))
      .map((d) => `<button class="chip dom-${d}" data-board="${d}" title="${esc(DOMAINES[d].label)}"><span class="dot"></span>${esc(DOMAINES[d].court)}</button>`).join('');
  }

  // Masquer une réglementation qu'on ne traite jamais : une préférence durable, pas un geste
  // de consultation. Elle vit dans les réglages, et la liste dit ce qu'elle coûte.
  function renderDomPref() {
    const box = $('#domPref'); if (!box) return;
    box.innerHTML = ORDRE_DOM.filter((d) => st.nodes.some((n) => n.dom === d))
      .map((d) => `<label><span><input type="checkbox" data-dom="${d}"${st.domOn.has(d) ? ' checked' : ''}> ${esc(DOMAINES[d].label)}</span></label>`).join('');
  }

  /* Une pastille ¶ devant chaque alinéa encombrait le texte pour un geste rare. La citation se
     déclenche maintenant sur ce qu'on surligne : invisible tant qu'on lit, et elle cite le
     passage exact plutôt qu'un rang d'alinéa qu'on aurait dû compter soi-même. */
  (function citationParSelection() {
    const pop = $('#citepop'); if (!pop) return;
    let cible = null;

    const cacher = () => { pop.hidden = true; cible = null; };
    document.addEventListener('scroll', cacher, true);
    $('#read').addEventListener('mousedown', (e) => { if (!pop.contains(e.target)) cacher(); });

    document.addEventListener('mouseup', (e) => {
      if (pop.contains(e.target)) return;
      const s = getSelection();
      const txt = s && !s.isCollapsed ? s.toString().trim() : '';
      if (txt.length < 12) return cacher();
      let n = s.anchorNode;
      while (n && n !== document.body && !(n.nodeType === 1 && n.classList && n.classList.contains('legal'))) n = n.parentNode;
      if (!n || n === document.body) return cacher();
      const art = n.closest('.art'); const it = art && st.byId.get(art.id.replace(/^a-/, ''));
      if (!it) return cacher();
      let al = s.anchorNode; while (al && al !== n && !(al.nodeType === 1 && al.dataset && al.dataset.al)) al = al.parentNode;
      cible = { it, al: al && al.dataset ? +al.dataset.al : 0, txt };
      const r = s.getRangeAt(0).getBoundingClientRect();
      pop.hidden = false;
      const lar = pop.offsetWidth || 150;
      pop.style.left = Math.max(8, Math.min(innerWidth - lar - 8, r.left + r.width / 2 - lar / 2)) + 'px';
      pop.style.top = Math.max(8, r.top - pop.offsetHeight - 8) + 'px';
    });

    pop.onclick = async () => {
      if (!cible) return;
      const { it, al } = cible;
      await citer(citeRef(it, al), citeHref(citeKey(it, al)), al ? 'Citation de l\u2019alin\u00e9a' : 'Citation');
      cacher();
    };
  })();

  // Le corps du texte se règle : 90 signes par ligne en 15,5 px fatiguent, et tout le monde
  // n'a pas les mêmes yeux. Trois crans, gardés d'une session à l'autre.
  const LECTURES = { normal: '18px', grand: '20px', tresgrand: '22.5px' };
  function appliqueLecture(v) {
    document.documentElement.style.setProperty('--lec', LECTURES[v] || LECTURES.normal);
    for (const b of document.querySelectorAll('[data-lec]')) b.setAttribute('aria-pressed', String(b.dataset.lec === v));
  }

  /* Escamotage de l'en-tête à la lecture, sur téléphone seulement. Le seuil évite qu'un
     micro-mouvement du doigt ne fasse clignoter la barre. */
  (function entetteEscamotable() {
    const head = document.querySelector('header.top'), read = $('#read');
    if (!head || !read) return;
    const obs = new ResizeObserver(() => document.documentElement.style.setProperty('--entete', Math.round(head.getBoundingClientRect().height) + 'px'));
    obs.observe(head);
    let dernier = 0;
    read.addEventListener('scroll', () => {
      if (innerWidth > 760) { document.body.classList.remove('defile'); return; }
      const y = read.scrollTop;
      if (Math.abs(y - dernier) < 12) return;
      document.body.classList.toggle('defile', y > dernier && y > 120);
      dernier = y;
    }, { passive: true });
  })();

  // réglages
  const dlg = $('#settings');
  $('#btnSettings').onclick = () => {
    const llm = store.get('llm', {});
    $('#optSem').checked = st.semOn; $('#optTheme').value = store.get('theme', '');
    $('#optFigs').checked = !!st.figsOuvertes;
    $('#optVal').checked = !document.body.classList.contains('sansval');
    if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'etat' });
    $('#optUrl').value = llm.url || ''; $('#optModel').value = llm.model || ''; $('#optKey').value = llm.key || '';
    dlg.showModal();
  };
  $('#setCancel').onclick = () => dlg.close();
  $('#setSave').onclick = () => {
    store.set('llm', { url: $('#optUrl').value.trim(), model: $('#optModel').value.trim(), key: $('#optKey').value.trim() });
    const th = $('#optTheme').value; store.set('theme', th); applyTheme(th);
    const val = $('#optVal').checked;
    store.set('valeurs', val); document.body.classList.toggle('sansval', !val);
    const figs = $('#optFigs').checked;
    if (figs !== st.figsOuvertes) { st.figsOuvertes = figs; store.set('figs-ouvertes', figs); go(st.view, false); }
    const want = $('#optSem').checked; store.set('sem', want); dlg.close();
    if (want && !st.semOn) enableSemantic(); else if (!want) st.semOn = false;
  };
  function applyTheme(th) { if (th) document.documentElement.dataset.theme = th; else delete document.documentElement.dataset.theme; }

  // ------------------------------------------------------------------ consultation hors ligne
  /* Le règlement se consulte souvent là où le réseau manque : sous-sol de parc de stationnement,
     chantier, déplacement. Le service worker garde la dernière version vue ; l'agent décide lui-même
     du téléchargement, parce que vingt mégaoctets sur un partage de connexion, ça se demande. */
  const HL = { dispo: false, pret: false };
  function disHL(txt) { const el = $('#offEtat'); if (el) el.textContent = txt; }

  function initHorsLigne() {
    if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) {
      HL.dispo = false; disHL("Ce navigateur ne permet pas la consultation hors ligne."); majBandeau(); return;
    }
    navigator.serviceWorker.addEventListener('message', (e) => {
      const d = e.data || {}; if (d.type !== 'hors-ligne') return;
      if (d.vide) { HL.pret = false; disHL("Rien n'est gardé : l'outil ne s'ouvrira pas sans réseau."); return; }
      if (d.fini) {
        HL.pret = d.ratés < d.total;
        disHL(HL.pret
          ? `Prêt : ${d.total - d.ratés} fichiers gardés${d.ratés ? `, ${d.ratés} manquants` : ''}. L'outil s'ouvrira sans réseau.`
          : "Le téléchargement a échoué. Réessayez une fois connecté.");
        toast(HL.pret ? 'Textes disponibles hors ligne' : 'Téléchargement hors ligne incomplet');
        majBandeau(); return;
      }
      if (d.pret !== undefined) {
        HL.pret = d.pret;
        disHL(d.pret ? "Prêt : l'outil s'ouvrira sans réseau." : "Pas encore téléchargé : sans réseau, l'outil ne s'ouvrira pas.");
        majBandeau(); return;
      }
      if (d.total) disHL(`Téléchargement… ${d.fait} / ${d.total}`);
    });
    navigator.serviceWorker.register('sw.js').then(() => {
      HL.dispo = true;
      navigator.serviceWorker.ready.then(() => {
        if (navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'etat' });
        else disHL("Prêt au prochain chargement de la page.");
      });
    }).catch((e) => {
      /* Grist affiche le widget dans un cadre d'un autre domaine : certains navigateurs y refusent
         le stockage. On le dit, plutôt que de laisser croire à un hors ligne qui n'existe pas. */
      HL.dispo = false;
      disHL("Hors ligne impossible ici (stockage refusé dans ce cadre). Ouvrez l'outil dans son propre onglet pour en profiter.");
      console.warn('service worker refusé', e);
    });
    addEventListener('online', majBandeau); addEventListener('offline', majBandeau); majBandeau();
  }

  function majBandeau() {
    let el = $('#horsligne');
    if (navigator.onLine) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('span'); el.id = 'horsligne'; el.className = 'pill warn';
      const h = $('#btnVeille') || $('#btnSettings');
      if (h && h.parentNode) h.parentNode.insertBefore(el, h);
    }
    const v = (st.version && st.version.base) || '';
    el.textContent = v ? `Hors ligne — textes du ${fmtDate(v)}` : 'Hors ligne';
  }

  const bTest = $('#pontTest');
  if (bTest) bTest.onclick = async () => {
    const el = $('#pontEtat');
    bTest.disabled = true; el.textContent = 'Test en cours…';
    const r = await pontTest();
    el.textContent = (r.ok ? 'Test réussi : ' : 'Test échoué : ') + r.texte;
    bTest.disabled = false;
  };

  const bPrep = $('#offPrep'), bVide = $('#offVider');
  if (bPrep) bPrep.onclick = () => {
    const c = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!c) { disHL("Rechargez la page une fois, puis réessayez."); return; }
    disHL('Téléchargement…'); c.postMessage({ type: 'preparer' });
  };
  if (bVide) bVide.onclick = () => {
    const c = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (c) c.postMessage({ type: 'oublier' });
  };

  /* Versement des fiches depuis un fichier choisi par l'agent : la doctrine du groupement ne transite
     par aucun serveur, elle va du poste au document Grist. */
  function majBPEtat() {
    const e = $('#bpEtat'); if (!e) return;
    if (!rub('bp').a && !rub('ccs').a) { e.textContent = 'Les tables n’existent pas encore : lancez « Installer / mettre à jour ».'; return; }
    e.textContent = RK.map((r) => {
      const L = rub(r), rl = L.liste.filter((p) => p.statut === 'À relire').length;
      const n = L.liste.length;
      return `${RUBS[r].tuile} : ${n} ${n > 1 ? RUBS[r].unites : RUBS[r].unite}${rl ? `, dont ${rl} à relire` : ''}`;
    }).join(' · ') + '.';
  }
  const bpf = $('#bpfile');
  if (bpf) bpf.onchange = async () => {
    const f = bpf.files && bpf.files[0]; if (!f) return;
    const e = $('#bpEtat');
    try {
      const fiches = JSON.parse(await f.text());
      if (!Array.isArray(fiches) || !fiches.length || !fiches[0].cle) throw new Error('ce fichier ne contient pas de fiches');
      if (e) e.textContent = 'Versement…';
      // chaque fiche dit sa rubrique ; sans mention, c'est de la doctrine du groupement
      const bilan = { ajout: 0, maj: 0, garde: 0, deplace: 0 };
      const lots = {};
      for (const k of RK) lots[k] = fiches.filter((x) => (x.rubrique || 'bp') === k);
      for (const k of RK) {
        if (!lots[k].length) continue;
        // les clés des autres rubriques : si l'une d'elles traîne dans cette table, elle en sort
        const ailleurs = new Set();
        for (const k2 of RK) if (k2 !== k) for (const x of lots[k2]) ailleurs.add(x.cle);
        const b = await RegSync.semerPratiques(st.ad, lots[k], RUBS[k].table, ailleurs);
        bilan.ajout += b.ajout; bilan.maj += b.maj; bilan.garde += b.garde; bilan.deplace += b.deplace || 0;
      }
      await reload();
      toast(`${bilan.ajout} ajouté${bilan.ajout > 1 ? 's' : ''}, ${bilan.maj} mis à jour, ${bilan.garde} déjà relu${bilan.garde > 1 ? 's' : ''} et conservé${bilan.garde > 1 ? 's' : ''}${bilan.deplace ? `, ${bilan.deplace} déplacé${bilan.deplace > 1 ? 's' : ''} de rubrique` : ''}`);
      majBPEtat();
    } catch (err) {
      if (e) e.textContent = 'Échec : ' + (err.message || err);
    } finally { bpf.value = ''; }
  };

  async function enableSemantic() {
    const nvec = st.idxDocs.filter((d) => d.vec).length;
    if (!nvec) { toast("Les vecteurs sémantiques ne sont pas encore calculés dans ce document."); return; }
    toast('Téléchargement du modèle sémantique…');
    S.Semantic.onProgress = (p) => { if (p < 1) $('#toast').textContent = `Téléchargement du modèle : ${Math.round(p * 100)} %`; };
    await S.Semantic.enable(st.idxDocs);
    if (S.Semantic.state === 'ready') { st.semOn = true; toast(`Recherche sémantique prête (${S.Semantic.count} articles)`); }
    else { st.semOn = false; toast('Modèle indisponible : ' + (S.Semantic.error || 'réseau bloqué')); }
  }

  // ------------------------------------------------------------------ démarrage
  async function reload() {
    const data = await fetchAll();
    const keep = st.active && st.active.id;
    ingest(data);
    await loadUserIllus(data.sch);
    buildPlans();
    if (keep) st.active = st.byId.get(keep);
    updateBadge(); renderChips();
    if (st.view && st.view.v === 'read' && st.active) { renderSide(); refreshArticle(st.active); } else if (st.view && st.view.v === 'veille') renderVeille();
    else if (st.view && st.view.v === 'planches') renderPlanches(st.view.q);
    else if (st.view && st.view.v === 'bp') renderBP(st.view.r || 'bp', st.view.theme, st.view.f);
    else if (st.view && st.view.v === 'bpf') renderBPFiche(st.view.r || 'bp', st.view.row);
    else if (st.view && st.view.v === 'home') renderHome();
    majBPEtat();
  }

  function showInstall(missing) {
    $('#main').classList.add('noside');
    $('#read').innerHTML = `<div class="results"><div class="answer">
      <h2>Installer la réglementation dans ce document</h2>
      <p>Le widget va créer ${missing.length} tables préfixées <b>REG_</b> (${missing.map(esc).join(', ')}), puis y charger les textes officiels à jour. Aucune table existante n'est modifiée. Comptez une à deux minutes.</p>
      <p class="hint">Il faut avoir le droit de modifier la structure du document (propriétaire ou éditeur).</p>
      <button class="btn" id="btnInstall">Installer et charger les textes</button>
      <div id="instState" class="semstate" style="margin-top:12px"></div></div></div>`;
    $('#btnInstall').onclick = async () => {
      $('#btnInstall').disabled = true;
      const stt = $('#instState');
      try {
        stt.textContent = 'Création des tables…';
        const syn = await fetch('data/synonymes.json').then((r) => r.json()).catch(() => ({}));
        await RegSync.install(st.ad, syn);
        await runUpdate(true, (d, t) => { stt.innerHTML = `Chargement des textes : ${d} / ${t} <span class="progress"><i style="width:${Math.round(100 * d / t)}%"></i></span>`; });
        await boot();
      } catch (e) {
        console.error(e);
        stt.textContent = "L'installation a échoué : " + (e.message || e);
        $('#btnInstall').disabled = false;
      }
    };
  }

  /* Met à jour les tables REG_ depuis les textes publiés avec le widget (droits de l'agent connecté). */
  async function runUpdate(force, onProgress) {
    const r = await RegSync.update(st.ad, { force, onProgress });
    if (r.etat === 'maj' && !force) {
      const v = r.resultat.veille;
      toast(`Réglementation mise à jour${v ? ` : ${v} nouveauté${v > 1 ? 's' : ''} dans la veille` : ''}`);
    }
    return r;
  }

  async function boot() {
    if (!st.version) st.version = await fetch('data/version.json').then((r) => r.json()).catch(() => null);
    if (!st.recod.size) {
      const t = await fetch('data/recodification.json').then((r) => r.json()).catch(() => ({}));
      for (const [anc, v] of Object.entries(t)) st.recod.set(S.normNum(anc), v);
    }
    if (!st.ss) st.ss = await fetch('data/sitesecurite.json').then((r) => r.json()).catch(() => null);
    if (!st.illus) loadIllus(await fetch('illustrations/index.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null));
    if (!st.appl) st.appl = await fetch('data/applicable.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null);
    if (!st.juris) st.juris = await fetch('data/jurisprudence.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null);
    jurisIndex();
    if (!st.vres) st.vres = await fetch('data/vigie-resume.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => null);
    const data = await fetchAll();
    ingest(data);
    await loadUserIllus(data.sch);
    buildPlans();
    renderChips(); renderDomPref(); updateBadge(); appliqueLecture(store.get('lec', 'normal'));
    go({ v: 'home' }, false);
    try { history.replaceState({ v: 'home' }, ''); } catch (e) { /* ignoré */ }
    const cite = new URLSearchParams(location.search).get('c');
    if (cite) ouvrirCitation(cite);
  }

  // Ouverture d'une citation reçue. Grist n'autorise pas un widget à lire l'adresse de la page
  // qui l'héberge — il est dans une iframe d'un autre domaine —, donc seul le site public
  // répond aux liens ?c=… ; dans Grist, le lien ouvre ce site dans un nouvel onglet.
  function ouvrirCitation(cle) {
    const { n, al } = nodeDeCle(cle);
    if (!n) { toast(`Article ${String(cle).split(':').pop()} introuvable`); return false; }
    openNode(n.id);
    if (al) setTimeout(() => {
      const el = document.querySelector(`#a-${CSS.escape(n.id)} .legal > [data-al="${al}"]`);
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
    }, 120);
    return true;
  }

  async function start() {
    st.inGrist = !!(window.grist && window.self !== window.top);
    st.ad = st.inGrist ? RegSync.GristAdapter : RegSync.MemoryAdapter();
    applyTheme(store.get('theme', ''));
    const savedDom = store.get('dom', null); if (savedDom && savedDom.length) st.domOn = new Set(savedDom);
    try {
      if (st.inGrist) {
        grist.ready({ requiredAccess: 'full', allowSelectBy: false });
        grist.onRecords(debounce(() => { if (st.nodes.length) reload(); }, 800));
        const missing = await RegSync.missingTables(st.ad);
        if (missing.length) { showInstall(missing); return; }
        await boot();
        // vérification de la version publiée, en arrière-plan
        runUpdate(false).then((r) => { if (r.etat === 'maj') reload(); }).catch((e) => console.warn('mise à jour', e));
      } else {
        // démonstration hors Grist : document en mémoire, installé et chargé comme le vrai
        const syn = await fetch('data/synonymes.json').then((r) => r.json()).catch(() => ({}));
        await RegSync.install(st.ad, syn);
        await RegSync.update(st.ad, { force: true });
        await boot();
      }
    } catch (e) {
      console.error(e);
      $('#read').innerHTML = `<div class="results"><h1>Impossible de lire le document</h1><p>${st.inGrist ? "Vérifiez que le widget a l'accès complet au document : options du widget → Accès → Accès complet au document." : 'Données introuvables à côté du widget (dossier data/).'}</p><p class="hint">${esc(e.message || String(e))}</p></div>`;
      return;
    }
    if (store.get('sem', false)) enableSemantic();
    initHorsLigne();
    pontSonde().then(majPont);
  }
  document.body.classList.toggle('sansval', !store.get('valeurs', true));
  start();
})();
