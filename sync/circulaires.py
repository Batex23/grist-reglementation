"""Circulaires et instructions « sécurité incendie » publiées par l'État (base CIRCULAIRES de la DILA).

La base n'existe qu'en archives (2009-2014, métadonnées XML + PDF à part) et en flux (une archive .tar.gz par dépôt,
avec le PDF et sa fiche XML). Tout lire représente plusieurs dizaines de Go : la lecture est donc découpée,
reprise d'une exécution à l'autre (cache/circulaires/etat.json), en commençant par les dépôts les plus récents.
Seules les circulaires qui concernent la sécurité incendie sont gardées, avec le texte de leur PDF.

Usage :
  python3 sync/circulaires.py maj [--minutes 25]       lit les archives pas encore vues (dans le temps imparti)
  python3 sync/circulaires.py fusionner data/reglementation.json
  python3 sync/circulaires.py liste                    circulaires retenues
"""
import argparse
import hashlib
import html
import json
import os
import re
import sys
import tarfile
import tempfile
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import documents as D  # noqa: E402

BASE = "https://echanges.dila.gouv.fr/OPENDATA/CIRCULAIRES/"
ETAT = os.path.join(ROOT, "cache", "circulaires", "etat.json")
CATEGORIE = "Circulaires et instructions"
ORDRE0 = 2 * 10 ** 6

# Titre : sujet incendie / ERP / IGH… ; exclusions : gestion des SDIS, défense, forêts, accessibilité seule
SUJET = re.compile(
    r"incendie|panique|désenfumage|grande hauteur|établissements? recevant du public|\bERP\b|"
    r"commissions? (?:consultatives? )?départementales? de sécurité|\bCCDSA\b|\bSSIAP\b|artifices|structures? provisoires|"
    r"chapiteaux|ramonage|atmosphères? explosives?|explosion", re.I)
HORS = re.compile(
    r"/DEF/|\bDEF\b|forêts?\b|forets\b|forestiers?|budg[ée]t|comptab|nomenclatures|contingents|conseil d'administration|"
    r"pensions?|recrutement|concours|avancement|\bprimes?\b|vaccin|militaires?|armée|gendarmerie|marine|assurances?|"
    r"manches à incendie|véhicules|sauvetage en mer|archivage|installations classées|silos|signaux par artifices|"
    r"respiratoire|indemnit|for[eê]ts?\b|cargaison|territoires prioritaires|minist.{1,4}re de l'agriculture", re.I)
SDIS_SEUL = re.compile(r"^services? d.{1,4}partementaux d'incendie et de secours\.?\s*(\(SDIS\))?\.?$", re.I)
ACCES = re.compile(r"accessibilit[ée]|handicap", re.I)


def pertinente(m):
    t = m.get("titre", "")
    if not SUJET.search(t) or str(m.get("nor", "")).upper().startswith(("BODEF", "DEF")):
        return False
    if HORS.search(t) or SDIS_SEUL.match(t):
        return False
    if ACCES.search(t) and not re.search(r"incendie|panique", t, re.I):
        return False
    return True


# --------------------------------------------------------------------------- lecture des fiches XML

def fiche(xml):
    from lxml import etree
    r = etree.fromstring(xml, etree.XMLParser(recover=True))
    if r is None:
        return None

    def g(k):
        return re.sub(r"\s+", " ", r.findtext(k) or "").strip()
    i = g("ID_CIRCULAIRE")
    if not i:
        return None
    return {
        "id": i, "titre": g("TITRE"), "etat": g("ETAT") or "V", "nor": g("NUMERO_NOR"), "numero": g("NUMERO_INTERNE"),
        "signature": g("DATE_SIGNATURE")[:10], "application": g("DATE_MISE_EN_APPLICATION")[:10], "depot": g("DATE_DEPOT")[:10],
        "export": g("DATE_EXPORT")[:10], "auteur": g("AUTEUR"), "destinataires": g("DESTINATAIRE"), "resume": g("RESUME"),
        "opposable": g("OPPOSABLE").lower() in ("o", "oui", "y", "1"), "remplace": g("REMPLACE"),
        "mots": [re.sub(r"\s+", " ", x.text or "").strip() for x in r.iter("MOT_CLE") if (x.text or "").strip()] + ([g("MOTS_CLES_LIBRE")] if g("MOTS_CLES_LIBRE") else []),
        "pdf": os.path.basename(g("NOM_FICHIER_PDF")),
    }


def pages_pdf(chemin):
    """Texte des pages (OCR des pages scannées, mis en cache par documents.lire)."""
    try:
        brut, _ = D.lire(chemin, {})
        return brut
    except Exception as e:  # PDF illisible : on garde la fiche sans texte
        print(f"  PDF illisible {os.path.basename(chemin)} : {e}", file=sys.stderr)
        return None


# --------------------------------------------------------------------------- sources

def lister(url):
    with urllib.request.urlopen(url, timeout=120) as r:
        page = r.read().decode("utf-8", "replace")
    return [h for h in re.findall(r'href="([^"?/][^"]*)"', page)]


def sources(etat):
    """Archives à lire, dans l'ordre : métadonnées 2009-2014, flux du plus récent au plus ancien, PDF 2009-2014 manquants."""
    out = [(BASE + f"xml/{y}_xml.tar.gz", "xml") for y in range(2009, 2015)]
    annees = sorted((h.strip("/") for h in lister(BASE + "FLUX/") if re.match(r"^(\d{4}|Annee_en_cours)/$", h)),
                    key=lambda a: "9999" if a == "Annee_en_cours" else a, reverse=True)
    for a in annees:
        fichiers = sorted((h for h in lister(BASE + f"FLUX/{a}/") if h.endswith(".tar.gz")),
                          key=lambda h: re.sub(r"circulaire_(\d\d)(\d\d)(\d\d)(.*)", r"\3\2\1\4", h), reverse=True)
        out += [(BASE + f"FLUX/{a}/{h}", "flux") for h in fichiers]
    manquants = {c["signature"][:4] for c in etat["circ"].values() if c.get("pages") is None and c.get("source_xml")}
    for y in range(2009, 2015):
        # les archives PDF regroupent les circulaires par année de dépôt sur Légifrance : 2009 contient tout l'historique
        if any(c.get("source_xml") == str(y) and c.get("pages") is None for c in etat["circ"].values()) or (y == 2009 and manquants):
            out.append((BASE + f"pdf/{y}_pdf.tar.gz", "pdf"))
    return out


def lire_archive(url, genre, etat):
    """Parcourt une archive en flux continu. Renvoie le nombre de circulaires retenues ou mises à jour."""
    n = 0
    annee = re.search(r"/(\d{4})_(?:xml|pdf)\.tar\.gz$", url)
    voulus = {c["pdf"]: i for i, c in etat["circ"].items() if c.get("pages") is None and c.get("pdf")} if genre == "pdf" else {}
    with tempfile.TemporaryDirectory() as tmp, urllib.request.urlopen(url, timeout=600) as r, tarfile.open(fileobj=r, mode="r|gz") as t:
        pdfs, fiches_ = {}, []
        for m in t:
            if not m.isfile():
                continue
            nom = os.path.basename(m.name)
            if nom.endswith(".xml") and genre != "pdf":
                f = fiche(t.extractfile(m).read())
                if f:
                    fiches_.append(f)
            elif nom.lower().endswith(".pdf"):
                if genre == "pdf" and nom not in voulus:
                    continue
                chemin = os.path.join(tmp, nom)
                with open(chemin, "wb") as out:
                    out.write(t.extractfile(m).read())
                pdfs[nom] = chemin
        for f in fiches_:
            ancien = etat["circ"].get(f["id"])
            if not ancien and not pertinente(f):
                continue
            if ancien and ancien.get("export", "") > f.get("export", ""):
                continue
            f["source_xml"] = annee.group(1) if annee and genre == "xml" else (ancien or {}).get("source_xml", "")
            f["pages"] = (ancien or {}).get("pages")
            if f["pdf"] in pdfs:
                f["pages"] = pages_pdf(pdfs[f["pdf"]])
            etat["circ"][f["id"]] = f
            n += 1
        for nom, i in voulus.items():
            if nom in pdfs:
                etat["circ"][i]["pages"] = pages_pdf(pdfs[nom])
                n += 1
    return n


def charger():
    if os.path.exists(ETAT):
        return json.load(open(ETAT, encoding="utf-8"))
    return {"vus": {}, "circ": {}}


def sauver(etat):
    os.makedirs(os.path.dirname(ETAT), exist_ok=True)
    tmp = ETAT + ".tmp"
    json.dump(etat, open(tmp, "w", encoding="utf-8"), ensure_ascii=False)
    os.replace(tmp, ETAT)


def cmd_maj(args):
    etat = charger()
    debut = time.time()
    try:
        liste = sources(etat)
    except Exception as e:
        print(f"circulaires : liste des archives indisponible ({e})", file=sys.stderr)
        return
    reste = [(u, g) for u, g in liste if u not in etat["vus"] and (not args.seulement or re.search(args.seulement, u))]
    print(f"circulaires : {len(reste)} archive(s) à lire sur {len(liste)}", file=sys.stderr)
    lues = 0
    for url, genre in reste:
        if time.time() - debut > args.minutes * 60:
            print(f"circulaires : temps écoulé, reprise à la prochaine exécution ({len(reste) - lues} archive(s) restantes)", file=sys.stderr)
            break
        try:
            n = lire_archive(url, genre, etat)
        except Exception as e:
            print(f"  {url.rsplit('/', 1)[-1]} : échec ({e}), réessai plus tard", file=sys.stderr)
            continue
        etat["vus"][url] = time.strftime("%Y-%m-%d")
        lues += 1
        if n:
            print(f"  {url.rsplit('/', 1)[-1]} : {n} circulaire(s)", file=sys.stderr)
        sauver(etat)
    sauver(etat)
    v = [c for c in etat["circ"].values() if c["etat"] == "V"]
    print(f"circulaires : {len(v)} en vigueur retenues ({sum(1 for c in v if c.get('pages'))} avec texte), {lues} archive(s) lue(s)", file=sys.stderr)


# --------------------------------------------------------------------------- fiches pour le widget

def date_fr(d):
    return f"{d[8:10]}/{d[5:7]}/{d[:4]}" if re.match(r"\d{4}-\d\d-\d\d", d or "") else ""


def noeuds(etat):
    out = []
    circs, vus = [], {}
    for c in sorted((c for c in etat["circ"].values() if c["etat"] == "V" and pertinente(c)),
                    key=lambda c: (bool(c.get("pages")), c.get("export", ""), int(c["id"])), reverse=True):
        k = (c.get("signature", "")[:7], D.cle(c["titre"])[:60])  # même circulaire déposée deux fois
        if k not in vus:
            vus[k] = 1
            circs.append(c)
    circs.sort(key=lambda c: c.get("signature", ""), reverse=True)
    ordre = ORDRE0
    for c in circs:
        sid, lien = f"DOC:circ-{c['id']}", f"https://www.legifrance.gouv.fr/circulaire/id/{c['id']}"
        code = f"Circ. {(c.get('signature') or c.get('depot') or '')[:4]}".strip()
        nota = " — ".join(x for x in [c.get("auteur"), f"NOR {c['nor']}" if c.get("nor") else "",
                                       "opposable" if c.get("opposable") else ""] if x)
        info = {"code": code, "titre": c["titre"], "categorie": CATEGORIE, "edition": c.get("signature") or c.get("depot"),
                "source": nota, "titres_courts": True, "figures": False}
        pages = c.get("pages") or [""]
        # empreinte sans le texte : l'arrivée du PDF (lecture progressive) n'est pas une nouvelle version
        emp = hashlib.sha1(json.dumps([c["titre"], c.get("resume"), c.get("export")], ensure_ascii=False).encode()).hexdigest()[:12]
        try:
            ns, ordre = D.fiches(f"circ-{c['id']}", info, ordre + 1, brut=pages, sid=sid, lien=lien, empreinte=emp)
        except Exception as e:
            print(f"circulaire {c['id']} : découpage impossible ({e})", file=sys.stderr)
            continue
        if not c.get("pages"):  # PDF pas encore lu : la fiche de présentation suffit
            ns = ns[:1]
        # fiche de présentation en tête : résumé et références
        lignes = [("Résumé", c.get("resume")), ("Auteur", c.get("auteur")), ("Destinataires", c.get("destinataires")),
                  ("Signée le", date_fr(c.get("signature"))), ("Mise en application", date_fr(c.get("application"))),
                  ("NOR", c.get("nor")), ("Numéro", c.get("numero")), ("Remplace", c.get("remplace")),
                  ("Opposable", "oui (art. L. 312-3 du code des relations entre le public et l'administration)" if c.get("opposable") else "non"),
                  ("Mots-clés", " ; ".join(c.get("mots") or []))]
        lignes = [(k, v) for k, v in lignes if v]
        pres = {
            "Identifiant": f"{sid}:presentation", "Parent": sid, "Type": "Article", "Domaine": "DOC", "Numero": "Fiche",
            "Titre": "Présentation de la circulaire", "Niveau": 1, "Ordre": ns[0]["Ordre"], "Chemin": c["titre"],
            "Texte": "\n".join(f"{k} : {v}" for k, v in lignes),
            "Texte_HTML": "".join(f"<p><b>{html.escape(k)} :</b> {html.escape(v)}</p>" for k, v in lignes)
                          + ("" if c.get("pages") else "<p><i>Le texte intégral sera ajouté dès la lecture du PDF ; il est consultable sur Légifrance.</i></p>"),
            "Etat": "VIGUEUR", "En_vigueur_depuis": info["edition"], "Texte_officiel": sid, "Lien_Legifrance": lien,
        }
        for n in ns:
            n["Ordre"] += 1 if n["Type"] != "Texte" else 0
        h = json.loads(ns[0].get("Historique") or "{}")
        h["depot"] = c.get("depot") or c.get("signature")  # la veille ne signale que les dépôts récents
        ns[0]["Historique"] = json.dumps(h, ensure_ascii=False)
        ns.insert(1, pres)
        pres["Ordre"] = ns[0]["Ordre"] + 1
        ordre = max(n["Ordre"] for n in ns)
        out += ns
    return out


def cmd_fusionner(args):
    data = json.load(open(args.fichier, encoding="utf-8"))
    data = [n for n in data if not str(n.get("Identifiant", "")).startswith("DOC:circ-")]
    ns = noeuds(charger())
    json.dump(data + ns, open(args.fichier, "w", encoding="utf-8"), ensure_ascii=False)
    print(f"circulaires : {sum(1 for n in ns if n['Type'] == 'Texte')} circulaires, {sum(1 for n in ns if n['Type'] == 'Article')} fiches ajoutées", file=sys.stderr)


def cmd_liste(args):
    for c in sorted(charger()["circ"].values(), key=lambda c: c.get("signature", "")):
        print(c["signature"], c["id"], c["etat"], "texte" if c.get("pages") else "-", "|", c["titre"][:150])


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    m = sp.add_parser("maj")
    m.add_argument("--minutes", type=float, default=25)
    m.add_argument("--seulement", help="regex : ne lire que les archives dont l'adresse correspond (essais)")
    f = sp.add_parser("fusionner")
    f.add_argument("fichier")
    sp.add_parser("liste")
    a = ap.parse_args()
    {"maj": cmd_maj, "fusionner": cmd_fusionner, "liste": cmd_liste}[a.cmd](a)
