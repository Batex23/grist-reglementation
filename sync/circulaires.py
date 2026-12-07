"""Circulaires et instructions « sécurité incendie » publiées par l'État (base CIRCULAIRES de la DILA).

La base n'existe qu'en archives : métadonnées XML 2009-2014 (34 000 fiches, dont tout l'historique encore en vigueur
republié en 2009), PDF 2009-2014 à part (19 Go), puis un flux d'archives .tar.gz par dépôt depuis 2014 (22 Go).
Le texte intégral est indispensable (recherche par mots-clés) : les grosses archives sont donc téléchargées
en tranches parallèles (le gzip n'est lisible qu'en séquence, mais les tranches peuvent arriver en même temps).

Le fond déjà lu est versionné dans data/circulaires.json.gz : une exécution quotidienne ne lit plus que les
nouveaux dépôts. « maj --tout » refait la moisson complète (environ une heure).

Usage :
  python3 sync/circulaires.py maj [--minutes 25] [--tout] [--seulement regex]
  python3 sync/circulaires.py fusionner data/reglementation.json
  python3 sync/circulaires.py liste [--rejets]

Une circulaire absente de la base (avant 2009, jamais republiée) se dépose dans circulaires/ :
le PDF, et sa fiche dans circulaires/catalogue.json.
"""
import argparse
import concurrent.futures as cf
import gzip
import hashlib
import html
import io
import json
import os
import re
import shutil
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import documents as D  # noqa: E402

BASE = "https://echanges.dila.gouv.fr/OPENDATA/CIRCULAIRES/"
FOND = os.path.join(ROOT, "data", "circulaires.json.gz")          # fond versionné
ETAT = os.path.join(ROOT, "cache", "circulaires", "etat.json")    # ajouts du jour (cache CI)
ORDRE0 = 2 * 10 ** 6
PARALLELE = int(os.environ.get("CIRC_PARALLELE", "16"))
UA = {"User-Agent": "veille-reglementation-incendie/1.0 (+https://batex23.github.io/grist-reglementation/)"}

# --------------------------------------------------------------------------- périmètre

# sujets « sécurité incendie » au sens large
CORE = re.compile(
    r"incendie|panique|d[ée]senfumage|grande hauteur|\bIGH\b|recevant du public|\bERP\b|"
    r"commissions? consultatives? d[ée]partementales? de s[ée]curit[ée]|\bCCDSA\b|commissions? de s[ée]curit[ée]|"
    r"\bSSIAP\b|artifices|pyrotechni|chapiteaux|tentes et structures|structures? provisoires|ramonage|"
    r"atmosph[èe]res? explosives?|\bATEX\b|explosion|r[ée]action au feu|r[ée]sistance au feu|extincteur|sprinkl|"
    r"syst[èe]mes? de s[ée]curit[ée] incendie|d[ée]tecteurs? (?:autonomes? )?(?:avertisseurs? )?de fum[ée]e|"
    r"monoxyde de carbone|\bDECI\b|d[ée]fense ext[ée]rieure contre l'incendie|points? d'eau|"
    r"causes et circonstances|\bRCCI\b|parcs? de stationnement|[ée]clairage de s[ée]curit[ée]|locaux [àa] sommeil|"
    r"[ée]tablissements? flottants?|habitations? l[ée]g[èe]res? de loisirs|terrains? de camping|campings?\b|"
    r"[ée]vacuation des (?:personnes|occupants)|feux d'artifice|[ée]tanch[ée]it[ée] au feu|"
    r"s[ée]curit[ée] des tunnels|tunnels? routiers?|coupe-feu|pare-flammes|ignifug|classement au feu", re.I)
# textes administratifs, forêt, armée, pénitentiaire (RH, détenus), SDIS (budget, statut)
REJET = re.compile(
    r"indemnit|r[ée]gime indemnitaire|r[ée]mun[ée]ration|pension|retraite|avancement|notation|concours|recrutement|"
    r"mutations?|temps de travail|\bARTT\b|compte [ée]pargne|cong[ée]s?\b|primes?\b|p[ée]cule|comptab|budg[ée]taire|"
    r"nomenclatures?|\bTVA\b|taxes?\b|imp[oô]ts?\b|redevance|assujettissement|archivage|archives|enseignement|"
    r"scolaris|aum[oô]nier|d[ée]tenus?\b|personnes d[ée]tenues|discipline|loi p[ée]nitentiaire|insertion et de probation|"
    r"parquets?\b|procureur|juge de l'application|r[ée]serve civile|domiciliation|greffes?\b|parlementaires|"
    r"vid[ée]oprotection|vid[ée]osurveillance|hospitalisation|bucco-dentaire|suicides?|\bVIH\b|l[ée]gionell|"
    r"ali[ée]nation|r[ée]gie industrielle|exploitation agricole|inspection sanitaire|cocontractants|"
    r"incendies? de for[êe]t|for[êe]ts?\b|forestier|br[ûu]lage|\bPPFCI\b|sylvic|d[ée]broussaill|\bDERF\b|"
    r"territoires prioritaires|\bDRAAF\b|politique publique de l'alimentation|v[ée]t[ée]rinaire|"
    r"/DEF/|\bDEF\b|arm[ée]e|militaire|gendarmerie|marine nationale|\bOTAN\b|Europe occidentale|"
    r"manches? [àa] incendie|motopompe|moteurs? diesel|ligatures|baccalaur[ée]at|dipl[oô]me|licence d'entrepreneur|"
    r"cargaison|sauvetage en mer|plong[ée]e|contingents? communaux|conseil d'administration|repr[ée]sentants? du conseil|"
    r"protection sociale|protection statutaire|accidents? de service|appareils? de protection respiratoire|"
    r"jeunes sapeurs-pompiers|organigramme|cotisation|march[ée]s? publics?|promotion|"
    r"formation des sapeurs-pompiers|exp[ée]rimentation de la formation|"
    r"installations class[ée]es|d[ée]chets|tours? a[ée]ror[ée]frig[ée]rantes|marchandises dangereuses|"
    r"stockages? a[ée]riens|surveillance des piscines|enqu[êe]te nationale|surveillance des intoxications|"
    r"camping-cars?|permis de conduire|reclassement des terrains|classement des terrains de camping|"
    r"r[èe]glement int[ée]rieur applicable aux terrains|titres de navigation|organisation des transports|"
    r"\bEuro 2016\b|championnat|flamme olympique|fonds d'acc[ée]l[ée]ration|transition [ée]cologique|"
    r"r[ée]novation [ée]nerg[ée]tique|chemins de fer touristiques", re.I)
# sujets si typiquement « prévention » qu'ils passent outre les motifs de rejet (ex. un texte DECI classé ICPE)
FORT = re.compile(r"incendie et de panique|s[ée]curit[ée] incendie|r[èe]glements? de s[ée]curit[ée]|"
                  r"d[ée]fense ext[ée]rieure contre l'incendie|\bDECI\b|d[ée]senfumage|points? d'eau incendie|"
                  r"commissions? consultatives? d[ée]partementales?|\bCCDSA\b|\bSSIAP\b|grande hauteur|\bIGH\b|"
                  r"r[ée]action au feu|r[ée]sistance au feu|ramonage|mesures? de s[ée]curit[ée] contre|"
                  r"risques? d'incendie et|protection contre l'incendie", re.I)
MIL = re.compile(r"/DEF/|\bDEF\b|BODEF|/ARM/|\bARM\b|/EMM/|/EMA[AT]?/|/DCSSA/|marins? pompiers?", re.I)
SDIS_SEUL = re.compile(r"^(notes?|circulaires?)?\s*services? d.{1,4}partementaux d'incendie et de secours", re.I)
# un texte « accessibilité » n'entre que s'il parle aussi de sécurité
ACCES = re.compile(r"accessibilit[ée]|personnes handicap[ée]es|handicap", re.I)
FEU = re.compile(r"incendie|panique|d[ée]senfumage|[ée]vacuation|s[ée]curit[ée] contre|commissions? consultatives?|"
                 r"\bCCDSA\b|commissions? de s[ée]curit[ée]|sous-commission", re.I)
# « pénitentiaire » seul ne suffit pas : la base est pleine de notes de gestion
CONDITIONNEL = [(re.compile(r"p[ée]nitentiaires?", re.I),
                 re.compile(r"incendie|panique|s[ée]curit[ée]|secours|[ée]vacuation", re.I))]

THEMES = [
    ("Commissions de sécurité", r"commissions? consultatives? d[ée]partementales?|\bCCDSA\b|commissions? de s[ée]curit[ée]|sous-commission"),
    ("Immeubles de grande hauteur", r"grande hauteur|\bIGH\b"),
    ("Établissements recevant du public", r"recevant du public|\bERP\b|panique|\bSSIAP\b|h[oô]tels?|p[ée]nitentiaires?|\bDPJJ\b|"
                                          r"centres? [ée]questres?|[ée]tablissements? flottants?|locaux [àa] sommeil|chapiteaux|"
                                          r"structures? provisoires|salles? (?:de spectacle|polyvalente)|crèches?|[ée]coles?"),
    ("Campings et hébergements de loisirs", r"campings?|caravan|habitat l[ée]ger|habitations? l[ée]g[èe]res? de loisirs|r[ée]sidences? mobiles"),
    ("Bâtiments d'habitation", r"habitation|logements?|parcs? de stationnement|ramonage|monoxyde de carbone|fum[ée]e|"
                               r"foyers? et appareils|chauffage|conduits?"),
    ("Artifices et pyrotechnie", r"artifices|pyrotechni|feux d'artifice|explosifs?"),
    ("Lieux de travail et atmosphères explosives", r"atmosph[èe]res? explosives?|\bATEX\b|lieux de travail|travailleurs|[ée]tablissements? industriels?"),
    ("Défense extérieure contre l'incendie et interventions", r"\bDECI\b|d[ée]fense ext[ée]rieure|points? d'eau|hydrants?|poteaux? d'incendie|"
                                                              r"\bRCCI\b|causes et circonstances|secours"),
    ("Installations techniques et produits", r"d[ée]senfumage|alarme|[ée]clairage de s[ée]curit[ée]|ascenseurs?|\bgaz\b|[ée]lectriqu|"
                                             r"r[ée]action au feu|r[ée]sistance au feu|extincteur|sprinkl|\bSSI\b|distribution de l'air"),
    ("Tunnels et ouvrages", r"tunnels?|viaduc|funiculaire|m[ée]tro|ferroviaire"),
]
THEMES = [(n, re.compile(p, re.I)) for n, p in THEMES]


APOS = str.maketrans({"\u2019": "'", "\u2018": "'", "\u02bc": "'", "`": "'", "\u00b4": "'"})


# « services d'incendie et de secours » contient « incendie » : sans cela, toutes les notes de gestion des SDIS entrent
INSTITUTION = re.compile(r"d'incendie et de secours|\bSDIS\b|\bSIS\b|"
                         r"sapeurs?-pompiers|s[ée]curit[ée] civile|brigade des? sapeurs-pompiers|\bBSPP\b|\bBMPM\b|"
                         r"\bDGSCGC\b|\bDDSC\b|marins-pompiers", re.I)


def norm(s):
    """Apostrophes typographiques ramenées à l'apostrophe droite, sinon les motifs ne mordent pas."""
    return (s or "").translate(APOS)


def porte(s, strict=False):
    """Le texte parle-t-il bien de sécurité incendie, une fois les noms d'institutions mis de côté ?
    En mode strict (résumé, mots-clés), il faut un sujet franc : un résumé bavard cite tout et n'importe quoi."""
    s = INSTITUTION.sub(" ", s or "")
    return bool(FORT.search(s) if strict else CORE.search(s))


def sujet(c):
    """Intitulé sur lequel juger : titre, complété du résumé quand le titre ne dit rien du sujet."""
    t = norm(c.get("titre"))
    if porte(t):
        return t
    r = norm(c.get("resume"))
    if porte(r):
        return f"{t} — {r}"
    mots = norm(" ; ".join(c.get("mots") or []))
    return f"{t} — {mots}" if porte(mots) else ""


def pertinente(c):
    t = norm(c.get("titre"))
    if MIL.search(t) or str(c.get("nor") or "").upper().startswith(("BODEF", "DEF")) or SDIS_SEUL.match(t.strip()):
        return False
    s = sujet(c)
    # le passe-droit ne vaut que sur l'intitulé : un résumé bavard ne doit pas rattraper un texte administratif
    if not s or (REJET.search(s) and not FORT.search(t)):
        return False
    if ACCES.search(s) and not FEU.search(s):
        return False
    for quoi, avec in CONDITIONNEL:
        reste = quoi.sub("", s)
        if quoi.search(s) and not porte(reste) and not avec.search(reste):
            return False
    return True


def theme(c):
    if c.get("theme"):
        return c["theme"]
    s = sujet(c) or norm(c.get("titre"))
    for nom, p in THEMES:
        if p.search(s):
            return nom
    return "Autres textes"


# --------------------------------------------------------------------------- lecture des fiches XML

MOJI = re.compile(r"Ã[\u0080-¿©¨ª«¬®¯°±²³´µ¶·¸¹º»¼½¾¿€‚ƒ„…†‡ˆ‰Š‹ŒŽ]|â€|Â ")


def repare(s):
    """Rétablit les accents d'un texte UTF-8 relu en latin-1 (« Ã© » → « é »)."""
    if not s or not MOJI.search(s):
        return s
    try:
        return s.encode("cp1252", "strict").decode("utf-8", "strict")
    except Exception:
        return s


def qualite(c):
    """Note la lisibilité d'une fiche : les doublons mal encodés passent après les propres."""
    t = (c.get("titre") or "")
    return -(t.count("?") * 3 + len(MOJI.findall(t)) * 3) + (1 if c.get("resume") else 0) + (1 if c.get("nor") else 0)


def fiche(xml):
    from lxml import etree
    r = etree.fromstring(xml, etree.XMLParser(recover=True))
    if r is None:
        return None

    def g(k):
        return repare(re.sub(r"\s+", " ", r.findtext(k) or "").strip())
    i = g("ID_CIRCULAIRE")
    if not i:
        return None
    return {
        "id": i, "titre": g("TITRE"), "etat": g("ETAT") or "V", "nor": g("NUMERO_NOR"), "numero": g("NUMERO_INTERNE"),
        "signature": g("DATE_SIGNATURE")[:10], "application": g("DATE_MISE_EN_APPLICATION")[:10], "depot": g("DATE_DEPOT")[:10],
        "export": g("DATE_EXPORT")[:10], "auteur": g("AUTEUR"), "destinataires": g("DESTINATAIRE"), "resume": g("RESUME"),
        "opposable": g("OPPOSABLE").lower() in ("o", "oui", "y", "1"), "remplace": g("REMPLACE"),
        "mots": [repare(re.sub(r"\s+", " ", x.text or "").strip()) for x in r.iter("MOT_CLE") if (x.text or "").strip()]
                + ([g("MOTS_CLES_LIBRE")] if g("MOTS_CLES_LIBRE") else []),
        "pdf": os.path.basename(g("NOM_FICHIER_PDF")),
    }


def pages_pdf(chemin):
    try:
        brut, _ = D.lire(chemin, {})
        return brut
    except Exception as e:
        print(f"  PDF illisible {os.path.basename(chemin)} : {e}", file=sys.stderr)
        return None


# --------------------------------------------------------------------------- téléchargement

def ouvrir(url, essais=4, timeout=300):
    for k in range(essais):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout)
        except Exception:
            if k == essais - 1:
                raise
            time.sleep(2 * (k + 1))


class LectureParallele(io.RawIOBase):
    """Lecture séquentielle d'un gros fichier HTTP, les tranches étant téléchargées en parallèle.
    Un .tar.gz ne se lit que du début à la fin, mais rien n'empêche d'aller chercher plusieurs
    tranches à la fois : le débit par connexion est faible (1 Mo/s), le débit cumulé bien plus élevé."""

    def __init__(self, url, bloc=16 << 20, avance=max(PARALLELE, 24)):
        self.url, self.bloc, self.avance = url, bloc, avance
        with ouvrir_tete(url) as r:
            self.taille = int(r.headers.get("Content-Length") or 0)
        if not self.taille:
            raise OSError("taille inconnue")
        self.n = (self.taille + bloc - 1) // bloc
        self.ex = cf.ThreadPoolExecutor(avance, thread_name_prefix="tranche")
        self.futs, self.i, self.buf, self.pos = {}, 0, b"", 0
        self._planifie()

    def _tranche(self, k):
        a, b = k * self.bloc, min((k + 1) * self.bloc, self.taille) - 1
        for essai in range(5):
            try:
                rq = urllib.request.Request(self.url, headers={**UA, "Range": f"bytes={a}-{b}"})
                with urllib.request.urlopen(rq, timeout=300) as f:
                    d = f.read()
                if len(d) == b - a + 1:
                    return d
            except Exception:
                pass
            time.sleep(2 * (essai + 1))
        raise OSError(f"tranche {k} illisible")

    def _planifie(self):
        for k in range(self.i, min(self.i + self.avance, self.n)):
            if k not in self.futs:
                self.futs[k] = self.ex.submit(self._tranche, k)

    def readable(self):
        return True

    def read(self, taille=-1):
        """Lecture par curseur : tarfile demande 16 ko à la fois, recopier la tranche entière à chaque
        appel coûterait mille fois le volume réel."""
        if taille is None or taille < 0:
            morceaux = []
            while True:
                d = self.read(1 << 20)
                if not d:
                    return b"".join(morceaux)
                morceaux.append(d)
        while self.pos >= len(self.buf):
            if self.i >= self.n:
                return b""
            self._planifie()
            self.buf, self.pos = self.futs.pop(self.i).result(), 0
            self.i += 1
            self._planifie()
        fin = min(self.pos + taille, len(self.buf))
        out = self.buf[self.pos:fin]
        self.pos = fin
        return out

    def readinto(self, b):
        d = self.read(len(b))
        b[:len(d)] = d
        return len(d)

    def close(self):
        for f in self.futs.values():
            f.cancel()
        self.ex.shutdown(wait=False)
        super().close()


def ouvrir_tete(url):
    return urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers=UA), timeout=120)


def lister(url):
    with ouvrir(url, timeout=120) as r:
        page = r.read().decode("utf-8", "replace")
    return re.findall(r'href="([^"?/][^"]*)"', page)


def sources(etat):
    """Archives à lire : métadonnées XML, flux (du plus récent au plus ancien), puis PDF des textes retenus."""
    out = [(BASE + f"xml/{y}_xml.tar.gz", "xml") for y in range(2009, 2015)]
    annees = sorted((h.strip("/") for h in lister(BASE + "FLUX/") if re.match(r"^(\d{4}|Annee_en_cours)/$", h)),
                    key=lambda a: "9999" if a == "Annee_en_cours" else a, reverse=True)
    for a in annees:
        fichiers = sorted((h for h in lister(BASE + f"FLUX/{a}/") if h.endswith(".tar.gz")),
                          key=lambda h: re.sub(r"circulaire_(\d\d)(\d\d)(\d\d)(.*)", r"\3\2\1\4", h), reverse=True)
        out += [(BASE + f"FLUX/{a}/{h}", "flux") for h in fichiers]
    return out


def archives_pdf(etat):
    """Archives PDF 2009-2014 encore utiles : il y manque le texte d'au moins une circulaire retenue."""
    besoin = {c.get("source_xml") for c in etat["circ"].values()
              if c.get("pages") is None and c.get("pdf") and pertinente(c)}
    # 2009 pèse 14 Go (tout l'historique republié) : on la garde pour la fin
    annees = [y for y in (2013, 2010, 2011, 2012, 2014, 2009) if str(y) in besoin]
    return [(BASE + f"pdf/{y}_pdf.tar.gz", "pdf") for y in annees
            if BASE + f"pdf/{y}_pdf.tar.gz" not in etat["vus"]]


# --------------------------------------------------------------------------- lecture d'une archive

def lire_archive(url, genre, etat, verrou):
    """Parcourt une archive en flux. Renvoie le nombre de circulaires retenues ou complétées."""
    n = 0
    annee = re.search(r"/(\d{4})_(?:xml|pdf)\.tar\.gz$", url)
    with verrou:
        voulus = {c["pdf"]: i for i, c in etat["circ"].items()
                  if c.get("pages") is None and c.get("pdf") and pertinente(c)} if genre == "pdf" else {}
    # une archive de flux fait quelques Mo : la charger d'un bloc évite des milliers de petites lectures réseau
    if genre == "pdf":
        flux = LectureParallele(url)
    else:
        with ouvrir(url) as r0:
            flux = io.BytesIO(r0.read())
    with tempfile.TemporaryDirectory() as tmp, flux as r, tarfile.open(fileobj=r, mode="r|gz") as t:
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
                if genre == "pdf" and len(pdfs) == len(voulus):
                    break
        for f in fiches_:
            with verrou:
                ancien = etat["circ"].get(f["id"])
                garder = ancien and (ancien.get("export", "") > f.get("export", "")
                                     or (ancien.get("export", "") == f.get("export", "") and qualite(ancien) >= qualite(f)))
            if garder:
                # fiche déjà connue : il ne reste à prendre que le texte, s'il manquait
                if ancien.get("pages") is None and f["pdf"] in pdfs and pertinente(ancien):
                    p = pages_pdf(pdfs[f["pdf"]])
                    with verrou:
                        etat["circ"][f["id"]]["pages"] = p
                    n += 1
                continue
            with verrou:
                f["source_xml"] = annee.group(1) if annee and genre == "xml" else (ancien or {}).get("source_xml", "")
                f["src"] = url if genre == "flux" else (ancien or {}).get("src", "")
                f["pages"] = (ancien or {}).get("pages")
            if f["pdf"] in pdfs and pertinente(f):
                f["pages"] = pages_pdf(pdfs[f["pdf"]])
            with verrou:
                etat["circ"][f["id"]] = f
                n += 1
        for nom, i in voulus.items():
            if nom in pdfs:
                p = pages_pdf(pdfs[nom])
                with verrou:
                    etat["circ"][i]["pages"] = p
                n += 1
    return n


# --------------------------------------------------------------------------- état

def charger():
    """Fond versionné complété par les ajouts du cache."""
    etat = {"vus": {}, "circ": {}}
    if os.path.exists(FOND):
        with gzip.open(FOND, "rt", encoding="utf-8") as f:
            etat = json.load(f)
    if os.path.exists(ETAT):
        ajout = json.load(open(ETAT, encoding="utf-8"))
        etat["vus"].update(ajout.get("vus", {}))
        for i, c in ajout.get("circ", {}).items():
            anc = etat["circ"].get(i)
            if not anc or c.get("export", "") >= anc.get("export", ""):
                if anc and anc.get("pages") and not c.get("pages"):
                    c["pages"] = anc["pages"]
                etat["circ"][i] = c
    return etat


def sauver(etat, fond=False):
    cible = FOND if fond else ETAT
    os.makedirs(os.path.dirname(cible), exist_ok=True)
    tmp = cible + ".tmp"
    if fond:
        # le fond versionné ne garde que les circulaires du périmètre, avec leur texte
        garde = {"vus": etat["vus"], "circ": {i: c for i, c in etat["circ"].items() if pertinente(c)}}
        with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=9) as f:
            json.dump(garde, f, ensure_ascii=False)
    else:
        json.dump(etat, open(tmp, "w", encoding="utf-8"), ensure_ascii=False)
    os.replace(tmp, cible)


def cmd_maj(args):
    etat = charger()
    if args.tout:
        etat["vus"] = {}
    debut = time.time()
    try:
        liste = sources(etat)
    except Exception as e:
        print(f"circulaires : liste des archives indisponible ({e})", file=sys.stderr)
        return
    reste = [(u, g) for u, g in liste if u not in etat["vus"] and (not args.seulement or re.search(args.seulement, u))]
    print(f"circulaires : {len(reste)} archive(s) à lire sur {len(liste)}", file=sys.stderr)
    verrou, lues, fini = threading.Lock(), [0], [False]

    def travail(arg):
        url, genre = arg
        if fini[0] or time.time() - debut > args.minutes * 60:
            fini[0] = True
            return
        try:
            n = lire_archive(url, genre, etat, verrou)
        except Exception as e:
            print(f"  {url.rsplit('/', 1)[-1]} : échec ({e}), réessai plus tard", file=sys.stderr)
            return
        with verrou:
            etat["vus"][url] = time.strftime("%Y-%m-%d")
            lues[0] += 1
            if n:
                print(f"  {url.rsplit('/', 1)[-1]} : {n} circulaire(s)", file=sys.stderr)
            if lues[0] % 200 == 0:
                sauver(etat)
                print(f"  … {lues[0]}/{len(reste)} archives, {len(etat['circ'])} fiches", file=sys.stderr)

    with cf.ThreadPoolExecutor(PARALLELE) as ex:
        list(ex.map(travail, reste))
    if fini[0]:
        print(f"circulaires : temps écoulé, reprise à la prochaine exécution ({len(reste) - lues[0]} archive(s) restantes)", file=sys.stderr)
    sauver(etat)
    # texte des circulaires d'avant 2015 : les archives PDF annuelles, lues en tranches parallèles
    for url, genre in archives_pdf(etat):
        if url in etat["vus"] or time.time() - debut > args.minutes * 60:
            continue
        try:
            n = lire_archive(url, genre, etat, verrou)
            etat["vus"][url] = time.strftime("%Y-%m-%d")
            print(f"  {url.rsplit('/', 1)[-1]} : {n} texte(s) récupéré(s)", file=sys.stderr)
        except Exception as e:
            print(f"  {url.rsplit('/', 1)[-1]} : échec ({e})", file=sys.stderr)
        sauver(etat)
    if args.fond:
        sauver(etat, fond=True)
        if os.path.exists(ETAT):
            os.remove(ETAT)
        print(f"circulaires : fond écrit dans {FOND}", file=sys.stderr)
    gardes = [c for c in etat["circ"].values() if pertinente(c)]
    print(f"circulaires : {len(etat['circ'])} fiches lues, {len(gardes)} retenues "
          f"({sum(1 for c in gardes if c.get('pages'))} avec texte), {lues[0]} archive(s) lue(s)", file=sys.stderr)


# --------------------------------------------------------------------------- fiches pour le widget

def date_fr(d):
    return f"{d[8:10]}/{d[5:7]}/{d[:4]}" if re.match(r"\d{4}-\d\d-\d\d", d or "") else ""


MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"]


def date_longue(d):
    if not re.match(r"\d{4}-\d\d-\d\d", d or ""):
        return ""
    j = int(d[8:10])
    return f"{'1er' if j == 1 else j} {MOIS[int(d[5:7]) - 1]} {d[:4]}"


def intitule(c):
    """Titre affichable : « Circulaire du 3 mars 1975 relative aux parcs… » même quand la base est avare."""
    t = re.sub(r"\s+", " ", (c.get("titre") or "").strip()).strip('"')
    t = re.sub(r"^(CIRCULAIRE|INSTRUCTION|NOTE)\b", lambda m: m.group(1).capitalize(), t)
    if D.majuscules(t):
        t = t.capitalize()
    d = date_longue(c.get("signature") or "")
    if d and not re.search(r"\b\d{4}\b|\d{1,2}/\d{1,2}/\d{2,4}", t[:80]):
        quoi = "Instruction" if re.match(r"instruction", t, re.I) else "Note" if re.match(r"note", t, re.I) else "Circulaire"
        t = re.sub(r"^(circulaire|instruction|note)s?\b[\s:.-]*", "", t, flags=re.I)
        t = re.sub(r"^(relative?s?|relatif)\s+(?=[àa]u?x? |[àa] l)", "", t, flags=re.I)
        if t[:2] != t[:2].upper():
            t = t[:1].lower() + t[1:]
        t = f"{quoi} du {d} — {t}"
    return t.rstrip(" .;,") + ("" if t.endswith(")") else "")


def decoupage(pages):
    """Sections d'une circulaire sans titres détectables : tranches d'environ 6 000 caractères.
    Chaque tranche est ancrée sur la première ligne de sa page, sinon elle empiéterait sur la suivante."""
    def ancre(ip):
        return next((l.strip() for l in pages[ip] if len(D.cle(l)) >= 8), "")
    coupes = [0]
    taille = 0
    for i, p in enumerate(pages):
        taille += sum(len(l) for l in p)
        if taille > 6000 and i + 1 < len(pages) and ancre(i + 1):
            coupes.append(i + 1)
            taille = 0
    secs = []
    for k, debut in enumerate(coupes):
        fin = (coupes[k + 1] - 1) if k + 1 < len(coupes) else len(pages) - 1
        if len(coupes) == 1:
            titre = "Texte de la circulaire"
        elif fin > debut:
            titre = f"Texte, pages {debut + 1} à {fin + 1}"
        else:
            titre = f"Texte, page {debut + 1}"
        s = {"num": str(k + 1), "page": debut + 1, "titre": titre}
        if debut:
            s["debut"] = ancre(debut)
        secs.append(s)
    return secs


def noeuds(etat):
    out = []
    circs, vus = [], {}
    gardes = [c for c in etat["circ"].values() if pertinente(c)]
    # doublons : même circulaire déposée plusieurs fois (garder la fiche la plus complète)
    for c in sorted(gardes, key=lambda c: (bool(c.get("pages")), qualite(c), c.get("export", "")), reverse=True):
        k = (c.get("signature", "")[:7], D.cle(c["titre"])[:60])
        if k in vus:
            continue
        vus[k] = 1
        circs.append(c)
    circs.sort(key=lambda c: (c.get("signature") or c.get("depot") or ""), reverse=True)
    ordre = ORDRE0
    for c in circs:
        sid = f"DOC:circ-{c['id']}"
        lien = c.get("lien") or f"https://www.legifrance.gouv.fr/circulaire/id/{c['id']}"
        annee = (c.get("signature") or c.get("depot") or "")[:4]
        titre = intitule(c)
        nota = " — ".join(x for x in [c.get("auteur"), f"NOR {c['nor']}" if c.get("nor") else "",
                                      "opposable" if c.get("opposable") else ""] if x)
        pages = D.nettoie(c.get("pages") or [""])
        info = {"code": f"Circ. {annee}".strip(), "titre": titre, "categorie": theme(c),
                "edition": c.get("signature") or c.get("depot"), "source": nota, "titres_courts": True, "figures": False}
        if c.get("sections"):
            info["sections"] = c["sections"]
        elif c.get("pages"):
            titres = D.titres_numerotes(pages, True) or D.intertitres(pages)
            if len(titres) < 2:
                info["sections"] = decoupage(pages)
        emp = hashlib.sha1(json.dumps([titre, c.get("resume"), c.get("export"), bool(c.get("pages"))],
                                      ensure_ascii=False).encode()).hexdigest()[:12]
        try:
            ns, ordre = D.fiches(f"circ-{c['id']}", info, ordre + 1, brut=c.get("pages") or [""], sid=sid, lien=lien, empreinte=emp)
        except Exception as e:
            print(f"circulaire {c['id']} : découpage impossible ({e})", file=sys.stderr)
            continue
        if not c.get("pages"):
            ns = ns[:1]
        # fiches vides (deux intertitres qui se suivent) : elles n'apporteraient rien à la recherche
        vides = {n["Identifiant"] for n in ns if n["Type"] == "Article" and not (n.get("Texte") or "").strip()}
        ns = [n for n in ns if n["Identifiant"] not in vides and n.get("Parent") not in vides]
        lignes = [("Résumé", c.get("resume")), ("Auteur", c.get("auteur")), ("Destinataires", c.get("destinataires")),
                  ("Signée le", date_fr(c.get("signature"))), ("Mise en application", date_fr(c.get("application"))),
                  ("NOR", c.get("nor")), ("Numéro", c.get("numero")), ("Remplace", c.get("remplace")),
                  ("Opposable", "oui (art. L. 312-3 du code des relations entre le public et l'administration)" if c.get("opposable") else "non"),
                  ("Mots-clés", " ; ".join(c.get("mots") or []))]
        lignes = [(k, v) for k, v in lignes if v]
        pres = {
            "Identifiant": f"{sid}:presentation", "Parent": sid, "Type": "Article", "Domaine": "CIRC", "Numero": "Fiche",
            "Titre": "Présentation de la circulaire", "Niveau": 1, "Ordre": ns[0]["Ordre"], "Chemin": titre,
            "Texte": "\n".join(f"{k} : {v}" for k, v in lignes),
            "Texte_HTML": "".join(f"<p><b>{html.escape(k)} :</b> {html.escape(v)}</p>" for k, v in lignes)
                          + ("" if c.get("pages") else "<p><i>Texte intégral non encore récupéré ; il est consultable sur Légifrance.</i></p>"),
            "Etat": "VIGUEUR", "En_vigueur_depuis": info["edition"], "Texte_officiel": sid, "Lien_Legifrance": lien,
        }
        for n in ns:
            n["Domaine"] = "CIRC"
            n["Ordre"] += 1 if n["Type"] != "Texte" else 0
            if c.get("etat") == "A":
                n["Etat"] = "ABROGE"
        h = json.loads(ns[0].get("Historique") or "{}")
        h["depot"] = c.get("depot") or c.get("signature")
        ns[0]["Historique"] = json.dumps(h, ensure_ascii=False)
        ns.insert(1, pres)
        pres["Ordre"] = ns[0]["Ordre"] + 1
        ordre = max(n["Ordre"] for n in ns)
        out += ns
    return out


def cmd_completer(args):
    """Texte manquant d'une circulaire retenue après coup (filtre affiné) : relit sa seule archive d'origine."""
    etat = charger()
    urls = {}
    for c in etat["circ"].values():
        if pertinente(c) and c.get("pages") is None and c.get("src"):
            urls.setdefault(c["src"], 0)
            urls[c["src"]] += 1
    print(f"circulaires : {sum(urls.values())} texte(s) à récupérer dans {len(urls)} archive(s)", file=sys.stderr)
    verrou = threading.Lock()

    def travail(url):
        try:
            lire_archive(url, "flux", etat, verrou)
        except Exception as e:
            print(f"  {url.rsplit('/', 1)[-1]} : échec ({e})", file=sys.stderr)

    with cf.ThreadPoolExecutor(PARALLELE) as ex:
        list(ex.map(travail, list(urls)))
    debut = time.time()
    for url, genre in archives_pdf(etat):
        if time.time() - debut > args.minutes * 60:
            print("circulaires : temps écoulé, archives PDF restantes à la prochaine exécution", file=sys.stderr)
            break
        try:
            n = lire_archive(url, genre, etat, verrou)
            etat["vus"][url] = time.strftime("%Y-%m-%d")
            print(f"  {url.rsplit('/', 1)[-1]} : {n} texte(s)", file=sys.stderr)
        except Exception as e:
            print(f"  {url.rsplit('/', 1)[-1]} : échec ({e})", file=sys.stderr)
        sauver(etat)
    sauver(etat)
    sauver(etat, fond=True)
    gardes = [c for c in etat["circ"].values() if pertinente(c)]
    print(f"circulaires : {len(gardes)} retenues, {sum(1 for c in gardes if c.get('pages'))} avec texte", file=sys.stderr)


LOCALES = os.path.join(ROOT, "circulaires")


def locales(dest=None):
    """Circulaires fournies à la main : celles d'avant 2009 que la DILA n'a jamais republiées.
    Un PDF dans circulaires/, sa fiche dans circulaires/catalogue.json. Le texte est lu ici même, et les
    corrections du catalogue redressent la reconnaissance de caractères — sans quoi « R. 123-45 », lu
    « RI23-45 », resterait introuvable par mots-clés."""
    cat = os.path.join(LOCALES, "catalogue.json")
    if not os.path.exists(cat):
        return []
    out = []
    for nom, info in json.load(open(cat, encoding="utf-8")).items():
        if nom.startswith("_"):
            continue
        pdf = os.path.join(LOCALES, nom)
        if not os.path.exists(pdf):
            print(f"circulaire locale annoncée mais absente : {nom}", file=sys.stderr)
            continue
        pages, _ = D.lire(pdf, info)
        for a, b in info.get("corrections") or []:
            pages = [p.replace(a, b) for p in pages]
        c = {k: v for k, v in info.items() if k not in ("corrections", "colonnes", "ocr")}
        c.setdefault("etat", "V")
        c.setdefault("opposable", False)
        c["pages"] = pages
        c["lien"] = "documents/" + nom
        if dest:
            os.makedirs(dest, exist_ok=True)
            shutil.copy(pdf, os.path.join(dest, nom))
        out.append(c)
    return out


def cmd_fusionner(args):
    data = json.load(open(args.fichier, encoding="utf-8"))
    data = [n for n in data if not str(n.get("Identifiant", "")).startswith("DOC:circ-")]
    etat = charger()
    for c in locales(args.images):
        etat["circ"][c["id"]] = c
    ns = noeuds(etat)
    json.dump(data + ns, open(args.fichier, "w", encoding="utf-8"), ensure_ascii=False)
    textes = [n for n in ns if n["Type"] == "Texte"]
    print(f"circulaires : {len(textes)} circulaires, {sum(1 for n in ns if n['Type'] == 'Article')} fiches ajoutées",
          file=sys.stderr)


def cmd_liste(args):
    etat = charger()
    circs = [c for c in etat["circ"].values() if pertinente(c) != bool(args.rejets)]
    for c in sorted(circs, key=lambda c: (theme(c), c.get("signature") or "")):
        print(theme(c)[:30].ljust(31), (c.get("signature") or "")[:10], c["etat"],
              "texte" if c.get("pages") else "  -  ", "|", (c.get("titre") or "")[:120])
    print(f"{len(circs)} circulaire(s)", file=sys.stderr)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    m = sp.add_parser("maj")
    m.add_argument("--minutes", type=float, default=25)
    m.add_argument("--tout", action="store_true", help="relire toutes les archives")
    m.add_argument("--fond", action="store_true", help="écrire le résultat dans data/circulaires.json.gz")
    m.add_argument("--seulement", help="regex : ne lire que les archives dont l'adresse correspond")
    f = sp.add_parser("fusionner")
    f.add_argument("fichier")
    f.add_argument("--images", help="dossier où copier les PDF des circulaires fournies à la main")
    co = sp.add_parser("completer")
    co.add_argument("--minutes", type=float, default=120)
    li = sp.add_parser("liste")
    li.add_argument("--rejets", action="store_true", help="afficher au contraire les circulaires écartées")
    a = ap.parse_args()
    {"maj": cmd_maj, "completer": cmd_completer, "fusionner": cmd_fusionner, "liste": cmd_liste}[a.cmd](a)
