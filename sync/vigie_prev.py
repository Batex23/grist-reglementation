"""Vigie PREV France : veille des décisions de justice « prévention incendie / ERP ».

Sources (open data, sans clé) :
  - justice administrative (CE, CAA, TA) : opendata.justice-administrative.fr, depuis fin 2021 ;
  - JADE (DILA) : Conseil d'État et cours administratives d'appel, archive historique.

Chaque décision est lue en texte intégral, notée selon sa pertinence « prévention » (ERP, commission
de sécurité, règlement de sécurité, avis défavorable, fermeture…), classée par thème, et repérée
quand elle concerne Bordeaux (TA / CAA de Bordeaux) ou la Gironde.

Usage :
  python -I sync/vigie_prev.py historique [--depuis 2021-09-01]   # fond justice administrative, une fois
  python -I sync/vigie_prev.py jade [--depuis 2016-01-01]          # fond JADE (archive 1,2 Go), une fois
  python -I sync/vigie_prev.py maj                                 # chaque matin : nouveautés
  python -I sync/vigie_prev.py publier                             # écrit widget/data/vigie.json

Le fond (data/vigie.json.gz) est versionné dans le dépôt ; les ajouts quotidiens vivent dans
cache/vigie_maj.json.gz (cache GitHub) et sont fusionnés à chaque publication.
"""
import concurrent.futures as cf
import datetime as dt
import gzip
import html
import json
import os
import re
import sys
import tarfile
import threading
import time
import unicodedata
from urllib import error, parse, request

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FOND = os.environ.get("VIGIE_FOND") or os.path.join(RACINE, "data", "vigie.json.gz")
MAJ = os.path.join(RACINE, "cache", "vigie_maj.json.gz")
SORTIE = os.path.join(RACINE, "widget", "data", "vigie.json")

UA = "VigiePrev/1.0 (veille prevention incendie, service public ; github.com/Batex23/grist-reglementation)"
JA_API = "https://opendata.justice-administrative.fr/recherche/api"
JA_LIEN = "https://opendata.justice-administrative.fr/recherche/shareFile"
JADE_DIR = "https://echanges.dila.gouv.fr/OPENDATA/JADE/"
SCORE_MIN = 5
PAUSE = 0.4

REQUETES = [
    "établissement recevant du public",
    "établissements recevant du public",
    "commission de sécurité",
    "sous-commission départementale",
    "commission consultative départementale de sécurité",
    "risques d'incendie et de panique",
    "règlement de sécurité",
    "sécurité incendie",
]

# (libellé, motif sur texte sans accents, poids)
INDICES = [
    ("ERP", r"etablissements? recevant du public|\berp\b", 3),
    ("Commission de sécurité",
     r"commission (communale |intercommunale |d'arrondissement |departementale |consultative departementale )?de securite"
     r"(?! a la chasse)|sous-commission departementale|\bccdsa\b", 5),
    ("Règlement de sécurité", r"reglement de securite|risques d'incendie et de panique|arrete du 25 juin 1980", 3),
    ("Articles CCH ERP", r"\b[lr]\.? ?1[24]3-\d", 2),
    ("SDIS / préventionniste", r"service departemental d'incendie et de secours|\bsdis\b|preventionniste", 2),
    ("Fermeture", r"fermeture (administrative|de l'etablissement|au public|de la salle)|arrete de fermeture", 2),
    ("Avis défavorable", r"avis defavorable", 2),
    ("Visite de sécurité", r"visite (periodique|de securite|de controle|de reception|inopinee)", 2),
    ("Incendie", r"\bincendies?\b", 1),
    ("Moyens de secours", r"desenfumage|systeme de securite incendie|\bssi\b|alarme incendie|issues? de secours"
                          r"|degagements|extincteur|colonne seche|sprinkl", 1),
    ("Évacuation / panique", r"evacuation|\bpanique\b", 1),
    ("Homicide / blessures involontaires",
     r"homicide involontaire|blessures involontaires|mise en danger (de la vie )?d'autrui", 2),
    ("Accessibilité", r"accessibilite", 0),
]
COEUR = {"ERP", "Commission de sécurité", "Règlement de sécurité", "Articles CCH ERP"}
THEMES = [
    ("Pénal", r"homicide involontaire|blessures involontaires|mise en danger|chambre criminelle|tribunal correctionnel"),
    ("Fermeture / police", r"fermeture (administrative|de l'etablissement|au public)|arrete de fermeture|pouvoirs? de police"),
    ("Urbanisme (PC / AT)", r"permis de construire|autorisation de travaux|autorisation de construire, d'amenager ou de modifier|permis d'amenager"),
    ("Responsabilité", r"responsabilite (de l'etat|de la commune|du service|sans faute|pour faute)|indemnis"),
    ("Exploitation / sanctions", r"exploitant|astreinte|mise en demeure|sanction"),
]
# Décision « locale » hors juridictions bordelaises : elle nomme la Gironde, le SDIS 33, Bordeaux Métropole,
# ou vient en appel / cassation d'un jugement du tribunal administratif de Bordeaux (citer un arrêt de la CAA
# de Bordeaux comme précédent ne suffit pas).
GIRONDE = (r"\bgironde\b|sdis ?33\b|sdis de la gironde|bordeaux metropole"
           r"|jugement[^.]{0,80}tribunal administratif de bordeaux|tribunal administratif de bordeaux a (rejete|annule|condamne)")
CAA_CODES = {"bordeaux": "CAA33", "douai": "CAA59", "lyon": "CAA69", "marseille": "CAA13", "nancy": "CAA54",
             "nantes": "CAA44", "paris": "CAA75", "toulouse": "CAA31", "versailles": "CAA78"}


# ------------------------------------------------------------------ outils
def sans_accents(t):
    t = unicodedata.normalize("NFD", t or "")
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return t.lower().replace("’", "'").replace("‑", "-").replace(" ", " ")


def http_json(url, delai=60):
    req = request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    for essai in range(4):
        try:
            with request.urlopen(req, timeout=delai) as r:
                return json.loads(r.read().decode("utf-8"))
        except (error.HTTPError, error.URLError, TimeoutError, ConnectionError) as e:
            if essai == 3:
                raise
            time.sleep(4 * (essai + 1))


def log(*a):
    print(*a, flush=True)


def evaluer(texte):
    t = sans_accents(texte)
    trouves, score = [], 0
    for lib, motif, poids in INDICES:
        n = len(re.findall(motif, t))
        if n:
            trouves.append(lib)
            if poids:
                score += poids + min(n - 1, 3)
    if not COEUR.intersection(trouves):
        score = 0
    themes = [nom for nom, m in THEMES if re.search(m, t)] or ["Autre"]
    return score, trouves, themes, bool(re.search(GIRONDE, t))


def extrait(texte, taille=650):
    t = sans_accents(texte)
    for _, motif, _ in INDICES[1:3] + INDICES[:1]:
        m = re.search(motif, t)
        if m:
            d = max(0, m.start() - taille // 3)
            return ("…" if d else "") + re.sub(r"\s+", " ", texte[d:d + taille]).strip() + "…"
    return re.sub(r"\s+", " ", texte[:taille]).strip()


# ------------------------------------------------------------------ localisation : la Gironde, et elle seule
# Le TA et la CAA de Bordeaux jugent aussi la Dordogne, le Lot-et-Garonne, la Charente-Maritime… : le tribunal
# ne dit pas où est l'affaire. On cherche le lieu dans le texte : commune de Gironde, préfet ou SDIS de la Gironde.
def _communes():
    with open(os.path.join(RACINE, "data", "communes-gironde.json"), encoding="utf-8") as f:
        noms = json.load(f)
    alt = "|".join(re.escape(sans_accents(n)).replace(r"\-", "[- ]").replace(r"\ ", "[- ]")
                   for n in sorted(noms, key=len, reverse=True))
    ctx = (r"(?:commune|maire|ville|mairie|conseil municipal|territoire|situee?s?|sise?s?|implantee?s?|localisee?s?|"
           r"exploite|etablissement)\s+(?:de |d'|du |des |a |au |aux |sur |la commune de )?(?:la |le |l'|les )?")
    return re.compile(ctx + r"(" + alt + r")\b"), {sans_accents(n): n for n in noms}


COMMUNES_RX, COMMUNES = None, {}
GIRONDE_FORT = r"\bgironde\b|sdis ?33\b|bordeaux metropole|prefete? de la gironde"


def localiser(texte, code):
    """→ (1 si l'affaire se passe en Gironde, commune girondine citée ou '')."""
    global COMMUNES_RX, COMMUNES
    if COMMUNES_RX is None:
        COMMUNES_RX, COMMUNES = _communes()
    t = sans_accents(texte)
    m = COMMUNES_RX.search(t)
    commune = COMMUNES.get(m.group(1).replace(" ", "-"), COMMUNES.get(m.group(1), m.group(1).title())) if m else ""
    if re.search(GIRONDE_FORT, t):
        return 1, commune
    # une commune girondine seule suffit si l'affaire passe par Bordeaux (homonymes ailleurs en France)
    if commune and (code in ("TA33", "CAA33") or "bordeaux" in t):
        return 1, commune
    return 0, ""


def corpus_ia(texte, pts, longueur=5000):
    """Ce qu'on donne à lire à l'IA : les faits, les passages « prévention », la solution."""
    debut = texte
    m = re.search(r"(consid[ée]rant ce qui suit|consid[ée]rant que)", texte, re.I)
    faits = texte[m.end():m.end() + 1800] if m else texte[:1800]
    autres = points_erp(texte, nb=6, longueur=700)
    return ("FAITS : " + re.sub(r"\s+", " ", faits) + "\nPASSAGES PRÉVENTION :\n- " + "\n- ".join(autres or pts)
            + "\nDISPOSITIF : " + dispositif(texte, 900))[:longueur]


# Phrases « ERP » : ce qui concerne la prévention, et rien d'autre (pas le PLU, la procédure…)
DEBUT_MOTIFS = re.compile(r"consid[ée]rant ce qui suit|consid[ée]rant que|sur (le bien-fond[ée]|la l[ée]galit[ée]|les conclusions)", re.I)
PARTIES = re.compile(r"\b(soutien(t|nent)|fai(t|sent) valoir|font valoir|demande(nt)? au tribunal|demande(nt)? (à|a) la cour|conclu(t|ent) au rejet)\b", re.I)
PROCEDURE = re.compile(r"article l\. ?761-1|frais (irr[ée]p[ée]tibles|du litige)|aide juridictionnelle|enregistr[ée]e? (le|au greffe)", re.I)


def _phrases(texte):
    """Découpe en phrases, avec leur position (0 → 1) dans la décision."""
    out, n = [], max(len(texte), 1)
    pos = 0
    for para in texte.split("\n"):
        morceaux = []
        for ph in re.split(r"(?<=[.;:])\s+(?=(?:[«\"]\s*)?[A-ZÉÈÀÂ0-9])|\s+(?=-\s)", para):
            # « article L. 122-3 », « n° 2 » : l'abréviation ne termine pas la phrase
            if morceaux and re.search(r"(\b[LRDA]|\bart|n°|\bal|\bp|\bch)\.$", morceaux[-1]):
                morceaux[-1] += " " + ph
            else:
                morceaux.append(ph)
        for ph in morceaux:
            ph = re.sub(r"\s+", " ", ph).strip(" -•◦*·")
            if len(ph) > 40:
                out.append((ph, texte.find(ph[:40], pos) / n if ph[:40] in texte else pos / n))
        pos += len(para) + 1
    return out


def points_erp(texte, nb=3, longueur=420):
    """Les phrases qui parlent de prévention / ERP, raisonnement du juge en priorité, dans l'ordre du texte."""
    m = DEBUT_MOTIFS.search(texte)
    debut_motifs = m.start() / max(len(texte), 1) if m else 0.0
    notes = []
    for i, (ph, pos) in enumerate(_phrases(texte)):
        t = sans_accents(ph)
        sc = 0
        for lib, motif, poids in INDICES[:-1]:
            if re.search(motif, t):
                sc += poids
        if sc < 3 or PROCEDURE.search(ph):
            continue
        if not any(re.search(mo, t) for lib, mo, _ in INDICES if lib in COEUR | {"Fermeture", "Avis défavorable", "Visite de sécurité", "SDIS / préventionniste"}):
            continue
        if re.match(r"(vu )?(le |la |l'|les )(code|arrete|loi|decret|ordonnance|circulaire)\b", t) and len(ph) < 260:
            continue  # ligne des visas
        if ph.lstrip().startswith(("«", '"', "1°", "2°", "3°")):
            sc -= 6  # citation d'un texte ou conclusions numérotées
        elif "»" in ph and "«" not in ph:
            sc -= 6  # fin d'une citation commencée plus haut
        if re.match(r"(aux termes|selon|en vertu) (de|des|du) ", t) and "«" in ph:
            sc -= 2  # début d'une citation
        if pos >= debut_motifs:
            sc += 3  # le juge parle
        if PARTIES.search(ph):
            sc -= 3  # thèse d'une partie
        if re.match(r"(aux termes|selon|en vertu) (de|des|du) l'article", t):
            sc -= 1  # simple citation d'un texte
        if len(ph) > longueur:
            ph = ph[:longueur].rsplit(" ", 1)[0] + "…"
        if sc >= 3:
            notes.append((sc, i, ph))
    choix = sorted(sorted(notes, key=lambda x: -x[0])[:nb], key=lambda x: x[1])
    vus, out = set(), []
    for _, _, ph in choix:
        k = sans_accents(ph)[:80]
        if k not in vus:
            vus.add(k)
            out.append(ph)
    return out


def dispositif(texte, taille=700):
    m = list(re.finditer(r"(D\s*[ÉE]\s*C\s*I\s*D\s*E|O\s*R\s*D\s*O\s*N\s*N\s*E|PAR CES MOTIFS)\s*:?", texte))
    if not m:
        return ""
    s = re.sub(r"[ \t]+", " ", texte[m[-1].start():m[-1].start() + taille]).strip()
    return re.sub(r"\n\s*\n+", "\n", s)


def niveau(sc):
    return "Fort" if sc >= 15 else "Moyen" if sc >= 9 else "Faible"


def court(nom):
    nom = re.sub(r"\s+", " ", nom or "").strip()
    n = sans_accents(nom)
    if "section du contentieux" in n or n.startswith("conseil d"):
        return "Conseil d'État"
    m = re.match(r"(?:cour administrative d'appel|caa) (?:de |d')(.+)", n)
    if m:
        return "CAA " + nom[-len(m.group(1)):].strip().title()
    m = re.match(r"tribunal administratif (?:de la |de l'|des |de |d')(.+)", n)
    if m:
        return "TA " + nom[-len(m.group(1)):].strip()
    return nom


def cle(code, numero):
    return f"{code}-{re.split(r'[ ,;]', (numero or '').strip())[0]}"


# ------------------------------------------------------------------ justice administrative
def ja_recherche(expr, debut, fin, nb=1000):
    chemin = f'model_searchANDdates/openData/Date_Lecture/"{expr}"/{debut}/{fin}/{nb}'
    return http_json(f"{JA_API}/{parse.quote(chemin)}")["decisions"]["body"]["hits"]["hits"]


def ja_texte(src):
    idx = src["Identification"].replace(".xml", "")
    chemin = f"testView/openData/unHighlight/{idx}/{src['Code_Juridiction']}/{src['Numero_Dossier']}"
    hits = http_json(f"{JA_API}/{parse.quote(chemin)}")["decisions"]["body"]["hits"]["hits"]
    return (hits[0]["_source"].get("paragraph", "") if hits else "").replace("$$$", "\n")


def ja_fiche(src, texte):
    sc, ix, th, gir = evaluer(texte)
    code = src.get("Code_Juridiction", "")
    idx = src["Identification"].replace(".xml", "")
    return {
        "id": cle(code, src.get("Numero_Dossier")), "src": "JA", "xml": idx,
        "d": src.get("Date_Lecture", ""), "jc": code, "jn": court(src.get("Nom_Juridiction", "")),
        "t": src.get("Type_Decision", ""), "n": src.get("Numero_Dossier", ""), "pub": src.get("Code_Publication", ""),
        "sc": sc, "nv": niveau(sc), "th": th, "ix": ix,
        "bdx": 1 if code in ("TA33", "CAA33") else 0, "gir": 1 if gir else 0,
        "x": extrait(texte), "pts": points_erp(texte), "dp": dispositif(texte), "u": f"{JA_LIEN}/{code}/{idx}",
    } | dict(zip(("gir", "com"), localiser(texte, code)))


def ja_periode(debut, fin, connus, fils=4):
    """Décisions publiées entre debut et fin (AAAA-MM-JJ) absentes de `connus`."""
    cands = {}
    for expr in REQUETES:
        try:
            for h in ja_recherche(expr, debut, fin):
                cands.setdefault(h["_id"], h["_source"])
        except Exception as e:
            log(f"   ! « {expr} » {debut}→{fin} : {e}")
        time.sleep(PAUSE)
    a_lire = [s for s in cands.values() if cle(s.get("Code_Juridiction", ""), s.get("Numero_Dossier")) not in connus]
    out, verrou = [], threading.Lock()

    def lire(s):
        try:
            txt = ja_texte(s)
        except Exception as e:
            log(f"   ! texte {s.get('Identification')} : {e}")
            return
        time.sleep(PAUSE)
        f = ja_fiche(s, txt)
        if f["sc"] >= SCORE_MIN:
            with verrou:
                out.append(f)

    with cf.ThreadPoolExecutor(fils) as ex:
        list(ex.map(lire, a_lire))
    log(f"   {debut} → {fin} : {len(cands)} trouvées, {len(a_lire)} lues, {len(out)} retenues")
    return out


# ------------------------------------------------------------------ JADE (archive DILA)
def jade_url_globale():
    with request.urlopen(request.Request(JADE_DIR, headers={"User-Agent": UA}), timeout=60) as r:
        page = r.read().decode("utf-8", "replace")
    noms = sorted(set(re.findall(r'href="(Freemium_jade_global_[^"]+\.tar\.gz)"', page)))
    if not noms:
        raise RuntimeError("archive globale JADE introuvable")
    return JADE_DIR + noms[-1]


def balise(xml, nom):
    m = re.search(rf"<{nom}>(.*?)</{nom}>", xml, re.S)
    return html.unescape(re.sub(r"<[^>]+>", " ", m.group(1))).strip() if m else ""


def jade_texte(xml):
    m = re.search(r"<CONTENU>(.*?)</CONTENU>", xml, re.S)
    t = m.group(1) if m else ""
    t = re.sub(r"<br\s*/?>", "\n", t)
    t = html.unescape(re.sub(r"<[^>]+>", " ", t))
    return re.sub(r"[ \t]+", " ", re.sub(r"\n\s*\n+", "\n", t)).strip()


def jade(depuis, connus, url=None):
    url = url or jade_url_globale()
    log(f"Lecture de {url} (archive complète, lecture en flux)…")
    out, n, vus = [], 0, 0
    with request.urlopen(request.Request(url, headers={"User-Agent": UA}), timeout=300) as r:
        tf = tarfile.open(fileobj=r, mode="r|gz")
        for m in tf:
            if not m.isfile() or not m.name.endswith(".xml"):
                continue
            n += 1
            if n % 50000 == 0:
                log(f"   {n} fichiers parcourus, {len(out)} retenus")
            xml = tf.extractfile(m).read().decode("utf-8", "replace")
            date = balise(xml, "DATE_DEC")
            pub = balise(xml, "PUBLI_RECUEIL")
            ancien = date < depuis
            if ancien and pub not in ("A", "B"):
                continue  # avant la période : seulement les décisions publiées ou mentionnées au Lebon
            texte = jade_texte(xml)
            if "recevant du public" not in texte and "ommission" not in texte and "glement de s" not in texte:
                continue
            vus += 1
            sc, ix, th, gir = evaluer(texte)
            if sc < SCORE_MIN or (ancien and sc < 15):
                continue
            jur = balise(xml, "JURIDICTION")
            nj = sans_accents(jur)
            if nj.startswith("conseil d"):
                code = "CE"
            elif nj.startswith(("cour administrative", "caa ")):
                code = next((c for v, c in CAA_CODES.items() if v in nj), "CAA")
            elif nj.startswith("tribunal administratif"):
                code = "TA"
            else:
                code = re.sub(r"\W+", "", jur)[:12] or "AUTRE"
            ident = balise(xml, "ID")
            k = cle(code, balise(xml, "NUMERO"))
            if k in connus:
                continue
            som = balise(xml, "SOMMAIRE")
            out.append({
                "id": k, "src": "JADE", "d": date, "jc": code, "jn": court(jur), "t": balise(xml, "TYPE_REC"),
                "n": balise(xml, "NUMERO"), "pub": pub, "sol": balise(xml, "SOLUTION"),
                "sc": sc, "nv": niveau(sc), "th": th, "ix": ix,
                "bdx": 1 if code == "CAA33" else 0, "gir": 1 if gir else 0,
                "x": extrait(texte), "pts": points_erp(texte), "dp": dispositif(texte), "som": re.sub(r"\s+", " ", som)[:1500],
                "u": f"https://www.legifrance.gouv.fr/ceta/id/{ident}",
            })
            connus.add(k)
    log(f"JADE : {n} fichiers, {vus} examinés, {len(out)} retenus")
    return out


# ------------------------------------------------------------------ stockage
def lire(chemin):
    if not os.path.exists(chemin):
        return []
    with gzip.open(chemin, "rt", encoding="utf-8") as f:
        return json.load(f)


def ecrire(chemin, fiches):
    os.makedirs(os.path.dirname(chemin), exist_ok=True)
    fiches = sorted(fiches, key=lambda f: (f["d"], f["id"]), reverse=True)
    with gzip.open(chemin, "wt", encoding="utf-8") as f:
        json.dump(fiches, f, ensure_ascii=False, separators=(",", ":"))


def fusion(*listes):
    """Une fiche par décision ; la version open data (texte intégral consultable) l'emporte sur JADE."""
    par = {}
    for liste in listes:
        for f in liste:
            prev = par.get(f["id"])
            if prev is None or (prev["src"] == "JADE" and f["src"] == "JA"):
                if prev is not None and prev.get("som") and not f.get("som"):
                    f["som"] = prev["som"]
                if prev is not None and prev.get("ia") and not f.get("ia"):
                    f["ia"] = prev["ia"]
                par[f["id"]] = f
            elif f.get("ia") and not prev.get("ia"):
                prev["ia"] = f["ia"]
                for k in ("gir", "com", "pts"):
                    if k in f:
                        prev[k] = f[k]
    return list(par.values())


def arg(nom, defaut):
    if nom in sys.argv:
        return sys.argv[sys.argv.index(nom) + 1]
    return defaut


# ------------------------------------------------------------------ commandes
def cmd_historique():
    debut = dt.date.fromisoformat(arg("--depuis", "2021-09-01"))
    fin = dt.date.fromisoformat(arg("--jusqu", dt.date.today().isoformat()))
    fond = lire(FOND)
    connus = {f["id"] for f in fond}
    nouveaux = []
    d = debut
    while d <= fin:
        f = min(fin, (d.replace(day=1) + dt.timedelta(days=32)).replace(day=1) - dt.timedelta(days=1))
        nouveaux += ja_periode(d.isoformat(), f.isoformat(), connus)
        connus.update(x["id"] for x in nouveaux)
        ecrire(FOND, fusion(fond, nouveaux))  # sauvegarde au fil de l'eau
        d = f + dt.timedelta(days=1)
    log(f"Fond justice administrative : +{len(nouveaux)} décisions")


def cmd_jade():
    fond = lire(FOND)
    ajout = jade(arg("--depuis", "2016-01-01"), {f["id"] for f in fond}, arg("--url", None))
    ecrire(FOND, fusion(fond, ajout))
    log(f"Fond JADE : +{len(ajout)} décisions")


PUBLIE = "https://batex23.github.io/grist-reglementation/data/vigie.json"


def resumes_publies():
    """Résumés déjà en ligne : filet de sécurité si le cache GitHub a été vidé (on ne refait pas le travail)."""
    try:
        doc = http_json(os.environ.get("VIGIE_PUBLIE") or PUBLIE, delai=120)
    except Exception as e:
        log(f"   (résumés publiés indisponibles : {e})")
        return {}
    return {f["id"]: {k: f[k] for k in ("ia", "gir", "com", "pts") if k in f}
            for f in doc.get("decisions", []) if f.get("ia")}


def cmd_maj():
    fond, maj = lire(FOND), lire(MAJ)
    tout = fusion(fond, maj)
    connus = {f["id"] for f in tout}
    dates = [f["d"] for f in tout if f["src"] == "JA"]
    depuis = (dt.date.fromisoformat(max(dates)) if dates else dt.date.today()) - dt.timedelta(days=30)
    nouveaux = ja_periode(depuis.isoformat(), dt.date.today().isoformat(), connus)
    maj = fusion(maj, nouveaux)
    sans = [f for f in maj if not f.get("ia")]
    if sans:
        publies = resumes_publies()
        n = 0
        for f in sans:
            if f["id"] in publies:
                f.update(publies[f["id"]])
                n += 1
        if n:
            log(f"   {n} résumé(s) repris de la version en ligne")
    ecrire(MAJ, maj)
    log(f"Mise à jour : +{len(nouveaux)} décisions")
    cmd_publier()


def cmd_relocaliser():
    """Revérifie le repère « Gironde » des décisions hors Bordeaux (après un changement de la règle GIRONDE)."""
    fond = lire(FOND)
    n = 0
    for f in fond:
        if f["src"] == "JA" and f["gir"] and not f["bdx"]:
            try:
                txt = ja_texte({"Identification": f["xml"] + ".xml", "Code_Juridiction": f["jc"], "Numero_Dossier": f["n"]})
            except Exception as e:
                log(f"   ! {f['id']} : {e}")
                continue
            gir = 1 if re.search(GIRONDE, sans_accents(txt)) else 0
            n += gir != f["gir"]
            f["gir"] = gir
            time.sleep(PAUSE)
    ecrire(FOND, fond)
    log(f"Repère Gironde corrigé sur {n} décision(s)")


def cmd_points():
    """(Re)calcule les phrases « ERP » de tout le fond : relit les textes (open data, puis archive JADE)."""
    fond = lire(FOND)
    ja = [f for f in fond if f["src"] == "JA" and "pts" not in f]
    log(f"Open data : {len(ja)} décisions à relire")

    def un(f):
        try:
            f["pts"] = points_erp(ja_texte({"Identification": f["xml"] + ".xml", "Code_Juridiction": f["jc"], "Numero_Dossier": f["n"]}))
        except Exception as e:
            log(f"   ! {f['id']} : {e}")
        time.sleep(PAUSE)

    with cf.ThreadPoolExecutor(4) as ex:
        list(ex.map(un, ja))
    ecrire(FOND, fond)
    jade_ids = {f["u"].rsplit("/", 1)[-1]: f for f in fond if f["src"] == "JADE" and "pts" not in f}
    if jade_ids and "--sans-jade" not in sys.argv:
        log(f"JADE : {len(jade_ids)} décisions à relire dans l'archive")
        with request.urlopen(request.Request(jade_url_globale(), headers={"User-Agent": UA}), timeout=300) as r:
            tf = tarfile.open(fileobj=r, mode="r|gz")
            for m in tf:
                ident = m.name.rsplit("/", 1)[-1].replace(".xml", "")
                if m.isfile() and ident in jade_ids:
                    xml = tf.extractfile(m).read().decode("utf-8", "replace")
                    jade_ids.pop(ident)["pts"] = points_erp(jade_texte(xml))
                    if not jade_ids:
                        break
        ecrire(FOND, fond)
    log("Phrases ERP calculées")


TEXTES = os.path.join(RACINE, "cache", "vigie_textes.json.gz")  # corpus pour l'IA (non publié)

# Consigne commune aux résumés (Albert chaque matin ; même format pour l'historique)
CONSIGNE_IA = (
    "Tu es juriste en prévention incendie des établissements recevant du public (ERP) et tu écris pour les "
    "préventionnistes du SDIS de la Gironde. On te donne une décision de justice française (extraits). "
    "Réponds UNIQUEMENT par un objet JSON :\n"
    '{"r": "2 phrases au plus : les faits utiles et ce que le juge décide, en langage clair, sans numéros de dossier",\n'
    ' "a": "1 à 2 phrases : ce qu\'un préventionniste ou une commission de sécurité doit en retenir (chaîne vide s\'il n\'y a rien)",\n'
    ' "e": "type d\'établissement en quelques mots (ex. hôtel, ERP type L 3e catégorie, école, EHPAD) ou \'\'",\n'
    ' "l": "commune et département de l\'affaire, ex. Mérignac (Gironde) ; \'\' si inconnu",\n'
    ' "p": 0, 1, 2 ou 3 = intérêt pour le service prévention (0 hors sujet : accessibilité seule, urbanisme sans '
    'sécurité incendie, statut des agents… ; 3 = apport important sur les commissions, avis, fermetures, '
    'responsabilité incendie)}\n'
    "Types d'ERP : J structures pour personnes âgées ou handicapées, L salles de spectacles et de réunion, "
    "M magasins, N restaurants et débits de boissons, O hôtels et hébergement, P salles de danse et de jeux, "
    "R enseignement et colonies, S bibliothèques, T expositions, U soins, V culte, W bureaux, X sport couvert, "
    "Y musées, PA plein air, CTS chapiteaux, SG structures gonflables, GA gares, OA hôtels-restaurants d'altitude, "
    "REF refuges, PS parcs de stationnement couverts. N'indique un type que si tu en es sûr.\n"
    "Ne cite pas les noms des personnes physiques ni des sociétés. N'invente rien qui ne figure pas dans le texte."
)


def lire_ia(contenu):
    m = re.search(r"\{.*\}", contenu or "", re.S)
    if not m:
        return None
    try:
        j = json.loads(m.group(0))
    except json.JSONDecodeError:
        return None
    out = {k: str(j.get(k, "") or "").strip() for k in ("r", "a", "e", "l")}
    for k in ("a", "e", "l"):  # « '' si rien », « aucun »… recopiés par le modèle = champ vide
        if re.fullmatch(r"['\"’ ]*(si rien|rien|aucune?|néant|n/?a|inconnu|non précisé)?['\"’ .]*", out[k], re.I):
            out[k] = ""
    try:
        out["p"] = max(0, min(3, int(j.get("p", 1))))
    except (TypeError, ValueError):
        out["p"] = 1
    return out if out["r"] else None


def albert(corpus, entete):
    cle_api = os.environ.get("ALBERT_API_KEY")
    corps = json.dumps({
        "model": os.environ.get("ALBERT_MODEL") or "openweight-large", "temperature": 0.1,
        "messages": [{"role": "system", "content": CONSIGNE_IA}, {"role": "user", "content": entete + "\n\n" + corpus}],
    }).encode("utf-8")
    url = (os.environ.get("ALBERT_URL") or "https://albert.api.etalab.gouv.fr/v1").rstrip("/") + "/chat/completions"
    # Albert limite le nombre de requêtes par minute : on espace les appels et, sur un 429, on attend puis on réessaie.
    global _DERNIER_APPEL
    for essai in range(5):
        attente = ALBERT_INTERVALLE - (time.monotonic() - _DERNIER_APPEL)
        if attente > 0:
            time.sleep(attente)
        _DERNIER_APPEL = time.monotonic()
        req = request.Request(url, data=corps, method="POST",
                              headers={"Authorization": f"Bearer {cle_api}", "Content-Type": "application/json", "User-Agent": UA})
        try:
            with request.urlopen(req, timeout=180) as r:
                return lire_ia(json.loads(r.read().decode("utf-8"))["choices"][0]["message"]["content"])
        except error.HTTPError as e:
            if e.code != 429 or essai == 4:
                raise
            try:
                pause = float(e.headers.get("Retry-After") or 0)
            except ValueError:
                pause = 0
            time.sleep(min(max(pause, 20 * (essai + 1)), 120))


ALBERT_INTERVALLE = float(os.environ.get("ALBERT_INTERVALLE") or 7)  # secondes entre deux appels (≈ 8 par minute)
_DERNIER_APPEL = 0.0


def cmd_resumer():
    """Résume avec Albert les décisions qui n'ont pas de résumé (Gironde et pertinence forte d'abord).
    Nécessite le secret ALBERT_API_KEY ; sans lui, ne fait rien."""
    if not os.environ.get("ALBERT_API_KEY"):
        log("Résumés : pas de clé ALBERT_API_KEY, étape ignorée")
        return
    maxi = int(arg("--max", os.environ.get("VIGIE_RESUMES_MAX") or "150"))
    fond, maj = lire(FOND), lire(MAJ)
    tout = fusion(fond, maj)
    textes = lire_dict(TEXTES)
    a_faire = [f for f in tout if not f.get("ia")]
    recent = (dt.date.today() - dt.timedelta(days=90)).isoformat()
    # d'abord les nouveautés, puis la Gironde, puis par pertinence ; l'historique se résorbe ensuite jour après jour
    a_faire.sort(key=lambda f: (f["d"] >= recent, f.get("gir", 0), {"Fort": 2, "Moyen": 1}.get(f["nv"], 0), f["d"]),
                 reverse=True)
    faits, echecs = [], 0
    # on s'arrête à temps pour enregistrer avant la limite de durée de l'étape
    fin = time.monotonic() + 60 * float(os.environ.get("VIGIE_RESUMES_MINUTES") or 35)
    for f in a_faire[:maxi]:
        if time.monotonic() > fin:
            log("   durée maximale atteinte, la suite au prochain passage")
            break
        corpus = (textes.get(f["id"]) or {}).get("c")
        try:
            if not corpus and f["src"] == "JA":
                txt = ja_texte({"Identification": f["xml"] + ".xml", "Code_Juridiction": f["jc"], "Numero_Dossier": f["n"]})
                corpus = maj_fiche(f, txt)
            if not corpus:
                corpus = "PASSAGES : " + " ".join(f.get("pts") or [f.get("x", "")]) + "\nDISPOSITIF : " + f.get("dp", "")
            ia = albert(corpus, f"{f['jn']}, {f['d']}, {f['t']}")
        except Exception as e:
            echecs += 1
            log(f"   ! {f['id']} : {e}")
            if echecs >= 5:
                break
            continue
        if ia:
            f["ia"] = ia
            lieu = sans_accents(ia.get("l", ""))
            if "gironde" in lieu:
                f["gir"] = 1
            elif re.search(r"\([^)]+\)", lieu):
                f["gir"] = 0  # l'IA situe l'affaire dans un autre département
            faits.append(f)
    ecrire(MAJ, fusion(maj, faits))
    log(f"Résumés Albert : {len(faits)} rédigés, {len(a_faire) - len(faits)} restants")


def lire_dict(chemin):
    if not os.path.exists(chemin):
        return {}
    with gzip.open(chemin, "rt", encoding="utf-8") as f:
        return json.load(f)


def maj_fiche(f, texte):
    f["pts"] = points_erp(texte)
    f["gir"], f["com"] = localiser(texte, f["jc"])
    f["bdx"] = 1 if f["jc"] in ("TA33", "CAA33") else 0
    return corpus_ia(texte, f["pts"])


def cmd_relire():
    """Relit les textes : phrases ERP, lieu (Gironde), corpus pour les résumés. --source ja|jade --sortie fichier"""
    fond = lire(FOND)
    src = arg("--source", "ja").upper()
    sortie = arg("--sortie", TEXTES)
    res, verrou = {}, threading.Lock()
    if src == "JA":
        cibles = [f for f in fond if f["src"] == "JA"]

        def un(f):
            try:
                txt = ja_texte({"Identification": f["xml"] + ".xml", "Code_Juridiction": f["jc"], "Numero_Dossier": f["n"]})
            except Exception as e:
                log(f"   ! {f['id']} : {e}")
                return
            c = maj_fiche(f, txt)
            with verrou:
                res[f["id"]] = {"pts": f["pts"], "gir": f["gir"], "com": f["com"], "c": c}
            time.sleep(PAUSE)

        with cf.ThreadPoolExecutor(4) as ex:
            list(ex.map(un, cibles))
    else:
        par_ident = {f["u"].rsplit("/", 1)[-1]: f for f in fond if f["src"] == "JADE"}
        with request.urlopen(request.Request(jade_url_globale(), headers={"User-Agent": UA}), timeout=300) as r:
            tf = tarfile.open(fileobj=r, mode="r|gz")
            for m in tf:
                ident = m.name.rsplit("/", 1)[-1].replace(".xml", "")
                if m.isfile() and ident in par_ident:
                    f = par_ident.pop(ident)
                    c = maj_fiche(f, jade_texte(tf.extractfile(m).read().decode("utf-8", "replace")))
                    res[f["id"]] = {"pts": f["pts"], "gir": f["gir"], "com": f["com"], "c": c}
                    if not par_ident:
                        break
    os.makedirs(os.path.dirname(sortie), exist_ok=True)
    with gzip.open(sortie, "wt", encoding="utf-8") as fo:
        json.dump(res, fo, ensure_ascii=False)
    log(f"{src} : {len(res)} décisions relues, {sum(v['gir'] for v in res.values())} en Gironde")


def utile(f):
    """Décision à montrer par défaut : utile ou essentielle selon l'IA, ou à défaut de résumé, pertinence forte ou moyenne."""
    return f["ia"]["p"] >= 2 if f.get("ia") else f["nv"] != "Faible"


def cmd_publier():
    fiches = sorted(fusion(lire(FOND), lire(MAJ)), key=lambda f: (f["d"], f["sc"]), reverse=True)
    for f in fiches:  # extraits : ne pas commencer ni finir au milieu d'un mot
        if f["nv"] == "Faible":  # pertinence faible : fiche allégée (le texte intégral reste à un clic)
            f["x"] = f["x"][:380] + ("…" if len(f["x"]) > 380 else "")
            f.pop("dp", None)
            f.pop("som", None)
        f["x"] = re.sub(r"\s\S*…$", "…", re.sub(r"^…\S*\s+", "…", f["x"]))
        if f.get("pts"):  # les phrases « ERP » remplacent l'extrait brut
            f.pop("x", None)
        if f.get("som"):  # titrage du recueil Lebon : on retire les codes du plan de classement
            f["som"] = re.sub(r"\s+", " ", re.sub(r"(?<!\S)\d{2,3}(-\d{2,3})+(?!\S)", " · ", f["som"])).strip(" ·")
        f["jn"] = re.sub(r"^(TA|CAA) (.+)$", lambda m: m.group(1) + " " + (m.group(2).title() if m.group(2).isupper() else m.group(2)), f["jn"])
    ja = [f["d"] for f in fiches if f["src"] == "JA"]
    doc = {
        "maj": dt.date.today().isoformat(),
        # début de la couverture continue (avant : seulement quelques grands arrêts publiés au Lebon)
        "periode": [min((f["d"] for f in fiches if f["d"] >= "2016"), default=""), max(f["d"] for f in fiches)] if fiches else [],
        "anciens": sum(f["d"] < "2016" for f in fiches),
        "sources": "Open data de la justice administrative (CE, CAA, TA, depuis fin 2021) et base JADE de la DILA "
                   "(Conseil d'État et cours administratives d'appel)",
        "debut_ja": min(ja) if ja else "",
        "decisions": fiches,
    }
    os.makedirs(os.path.dirname(SORTIE), exist_ok=True)
    with open(SORTIE, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    log(f"{SORTIE} : {len(fiches)} décisions ({os.path.getsize(SORTIE) // 1024} Ko)")
    # Résumé léger pour la tuile d'accueil (le fichier complet n'est chargé qu'à l'ouverture de la vue)
    mois = (dt.date.today() - dt.timedelta(days=31)).isoformat()
    locaux = [f for f in fiches if f.get("gir") and utile(f)]  # comme le bandeau de la vue
    resume = {
        "maj": doc["maj"], "total": len(fiches), "depuis": doc["periode"][0] if fiches else "",
        "fort": sum(f["nv"] == "Fort" for f in fiches), "locaux": len(locaux),
        "mois": sum(f["d"] >= mois for f in fiches),
        "derniers_locaux": [{k: f.get(k) for k in ("id", "d", "jn", "n", "nv", "th", "com")} | {"a": (f.get("ia") or {}).get("a", "")}
                            for f in sorted(locaux, key=lambda f: f["d"], reverse=True)[:6]],
    }
    with open(SORTIE.replace("vigie.json", "vigie-resume.json"), "w", encoding="utf-8") as f:
        json.dump(resume, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "maj"
    {"historique": cmd_historique, "jade": cmd_jade, "maj": cmd_maj, "publier": cmd_publier,
     "relocaliser": cmd_relocaliser, "points": cmd_points, "relire": cmd_relire,
     "resumer": cmd_resumer}[cmd]()
