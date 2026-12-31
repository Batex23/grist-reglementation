"""Passe 1 : repère, dans une archive LEGI (DILA), les textes ciblés et leur dossier.

Usage :
  python -I legi_scan.py archive.tar.gz > cibles.json          repère les textes
  python -I legi_scan.py extract archive.tar.gz cibles.json dest   extrait leurs dossiers
  python -I legi_scan.py bootstrap dest cibles.json               télécharge + repère + extrait
"""
import json
import os
import re
import sys
import tarfile

from lxml import etree


def rel(name):
    """Chemin relatif à la racine du fonds (« legi/ » ou « jorf/ ») dans l'archive."""
    return re.sub(r"^(?:.*?/)?(legi|jorf)/", "", name, count=1)

# Textes recherchés : (domaine, motif sur le titre complet, options)
# options : « abroge » = texte abrogé gardé pour les bâtiments existants (version figée à la date donnée)
CIBLES_TITRE = [
    ("ERP", re.compile(r"^Arrêté du 25 juin 1980 portant approbation des dispositions générales du règlement de sécurité contre les risques d'incendie et de panique dans les établissements recevant du public", re.I), {}),
    ("IGH", re.compile(r"^Arrêté du 30 décembre 2011 portant règlement de sécurité pour la construction des immeubles de grande hauteur", re.I), {}),
    ("HAB", re.compile(r"^Arrêté du 31 janvier 1986 relatif à la protection contre l'incendie des bâtiments d'habitation", re.I), {}),
    ("CDT", re.compile(r"^Arrêté du 5 août 1992 pris pour l'application des articles", re.I), {}),
    # textes ajoutés après l'audit de novembre 2026
    ("CCH", re.compile(r"^Arrêté du 21 novembre 2002 relatif à la réaction au feu des produits de construction", re.I), {}),
    ("CCH", re.compile(r"^Arrêté du \d+(?:er)? \w+ \d{4} relatif (?:à la|aux performances de) résistance au feu des produits", re.I), {}),
    ("CCH", re.compile(r"^Arrêté du \d+(?:er)? \w+ 20\d\d .*effet équivalent", re.I), {}),
    ("CCH", re.compile(r"référentiel national de la défense extérieure contre l'incendie", re.I), {}),
    ("CDT", re.compile(r"^Arrêté du .*règlement de sécurité .*bâtiments (?:à usage professionnel|professionnels)", re.I), {}),
    ("ERP", re.compile(r"^Décret n° ?95-260 du 8 mars 1995", re.I), {}),
    ("ERP", re.compile(r"^Arrêté du 9 janvier 1990 .*(?:flottant|bateau|incendie)", re.I), {}),
    # instructions techniques publiées en annexe d'un arrêté (IT 249 façades, IT 250 radiocommunications)
    ("ERP", re.compile(r"^Arrêté du 24 mai 2010 portant approbation de diverses dispositions complétant et modifiant le règlement de sécurité", re.I), {}),
    ("ERP", re.compile(r"^Arrêté du 28 mai 2015 portant modification du règlement de sécurité contre les risques d'incendie", re.I), {}),
    # règles de sécurité propres et service de sécurité incendie
    ("ERP", re.compile(r"^Arrêté du 2 mai 2005 relatif aux missions, à l'emploi et à la qualification du personnel permanent des services de sécurité incendie", re.I), {}),
    ("ERP", re.compile(r"^Arrêté du 18 juillet 2006 portant approbation des règles de sécurité contre les risques d'incendie et de panique dans les établissements pénitentiaires", re.I), {}),
    ("ERP", re.compile(r"^Arrêté du 24 juin 2025 portant approbation des règles de sécurité contre les risques d'incendie et de panique dans les centres de rétention", re.I), {}),
    # ---- textes satellites (liste SiteSecurite, textes en vigueur sur Légifrance touchant à l'incendie) ----
    ("ERP", re.compile(r"^Arrêté du 4 novembre 1975 portant réglementation de l'utilisation de certains matériaux et produits dans les établissements recevant du public", re.I), {"satellite": True}),
    ("ERP", re.compile(r"^Arrêté du 6 août 1996 relatif à la protection contre les risques d'incendie et de panique dans les établissements publics de santé", re.I), {"satellite": True}),
    ("ERP", re.compile(r"^Arrêté du 11 décembre 2007 +relatif aux conditions d'agrément pour les vérifications réglementaires", re.I), {"satellite": True}),
    ("ERP", re.compile(r"^Arrêté du 5 septembre 2016 relatif à la participation des services de la police et de la gendarmerie nationales aux commissions de sécurité", re.I), {"satellite": True}),
    ("ERP", re.compile(r"^Décret n° 2021-746 du 9 juin 2021 ", re.I), {"satellite": True}),
    ("ERP", re.compile(r"^Arrêté du 25 juillet 2022 fixant les règles de sécurité et les dispositions techniques applicables aux structures provisoires et démontables", re.I), {"satellite": True}),
    ("ERP", re.compile(r"^Décret n° 2010-580 du 31 mai 2010 relatif à l'acquisition, la détention et l'utilisation des artifices", re.I), {"satellite": True}),
    ("ERP", re.compile(r"^Arrêté du 31 mai 2010 pris en application des articles 3, 4 et 6 du décret n° 2010-580", re.I), {"satellite": True}),
    ("HAB", re.compile(r"^Arrêté du 14 juin 1969 fixant les règles relatives à l'établissement de vide-ordures", re.I), {"satellite": True}),
    ("HAB", re.compile(r"^Arrêté du 22 octobre 1969 relatif aux conduits de fumée desservant des logements", re.I), {"satellite": True}),
    ("HAB", re.compile(r"^Arrêté du 30 janvier 1978 fixant les règles de construction spéciales à l'habitat de loisirs", re.I), {"satellite": True}),
    ("HAB", re.compile(r"^Arrêté du 23 février 2018 relatif aux règles techniques et de sécurité applicables aux installations de gaz combustible des bâtiments d'habitation", re.I), {"satellite": True}),
    ("HAB", re.compile(r"^Arrêté du 5 février 2013 relatif à l'application des articles R\. 129-12 à R\. 129-15", re.I), {"satellite": True}),
    ("CDT", re.compile(r"^Arrêté du 4 novembre 1993 relatif à la signalisation de sécurité et de santé au travail", re.I), {"satellite": True}),
    ("CDT", re.compile(r"^Arrêté du 31 mai 1994 relatif au classement minimal des matériaux de revêtement des escaliers", re.I), {"satellite": True}),
    ("CDT", re.compile(r"^Arrêté du 26 février 2003 relatif aux circuits et installations de sécurité", re.I), {"satellite": True}),
    ("CDT", re.compile(r"^Arrêté du 8 juillet 2003 relatif à la protection des travailleurs susceptibles d'être exposés à une atmosphère explosive", re.I), {"satellite": True}),
    ("CDT", re.compile(r"^Arrêté du 28 juillet 2003 relatif aux conditions d'installation des matériels électriques dans les emplacements où des atmosphères explosives", re.I), {"satellite": True}),
    ("CDT", re.compile(r"^Arrêté du 14 décembre 2011 relatif aux installations d'éclairage de sécurité", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 5 février 1959 portant agrément des laboratoires d'essais sur le comportement au feu", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 21 mars 1968 fixant les règles techniques et de sécurité applicables au stockage et à l'utilisation de produits pétroliers", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 10 septembre 1970 relatif à la classification des façades vitrées", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 23 juin 1978 relatif aux installations fixes destinées au chauffage", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 30 juillet 1979 relatif aux règles techniques et de sécurité applicables aux stockages fixes d'hydrocarbures liquéfiés", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 21 juillet 1994 portant application de certaines dispositions relatives aux systèmes de sécurité incendie", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 21 juillet 1994 portant classification et attestation de conformité du comportement au feu des conducteurs et câbles", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 14 février 2003 relatif à la performance des toitures", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 1er juillet 2004 fixant les règles techniques et de sécurité applicables au stockage de produits pétroliers", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Décret n° 2017-26 du 12 janvier 2017 relatif aux infrastructures de recharge pour véhicules électriques", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Décret n° 2023-641 du 20 juillet 2023 relatif à l'entretien des foyers et appareils de chauffage", re.I), {"satellite": True}),
    ("CCH", re.compile(r"^Arrêté du 20 juillet 2023 précisant les spécifications techniques et les modalités pour l'entretien et le ramonage", re.I), {"satellite": True}),
]
# Mots dont un texte doit contenir au moins un pour être lu (accélère le parcours de l'archive)
INDICES = (b"incendie", b"5 ao", b"au feu", b"effet \xc3\xa9quivalent", b"95-260", b"flottant", b"usage professionnel",
           # textes satellites
           b"vide-ordures", b"conduits de fum", b"habitat de loisirs", b"gaz combustible", b"R. 129-12", b"signalisation de s",
           b"escaliers des lieux", b"circuits et installations", b"explosive", b"clairage de s", b"produits p\xc3\xa9troliers",
           b"fa\xc3\xa7ades vitr", b"au chauffage", b"hydrocarbures liqu", b"toitures", b"recharge pour v", b"ramonage",
           b"certains mat\xc3\xa9riaux", b"rifications r\xc3\xa9glementaires", b"2021-746", b"structures provisoires", b"2010-580")
# Titres signalés dans le journal pour l'audit (textes voisins à examiner)
DECOUVERTE = re.compile(r"instruction technique|effet équivalent|défense extérieure contre l'incendie|établissements flottants|réaction au feu|résistance au feu|usage professionnel|désenfumage|complétant et modifiant le règlement de sécurité", re.I)
CODES = {
    "LEGITEXT000006074096": "CCH",   # Code de la construction et de l'habitation
    "LEGITEXT000006072050": "CDT",   # Code du travail
    "LEGITEXT000006070633": "CCH",   # Code général des collectivités territoriales (DECI)
    "LEGITEXT000006074075": "CCH",   # Code de l'urbanisme (desserte, permis des ERP)
}


def cible(titre, abroge=False):
    """(domaine, options) si le titre correspond à un texte recherché, sinon None."""
    i = cible_index(titre, abroge)
    return (CIBLES_TITRE[i][0], CIBLES_TITRE[i][2]) if i is not None else None


def cible_index(titre, abroge=False):
    """Rang du motif correspondant, pour pouvoir départager deux textes qui répondent au même."""
    for i, (dom, rx, opts) in enumerate(CIBLES_TITRE):
        if rx.search(titre) and abroge == bool(opts.get("abroge")):
            if dom == "CDT" and not opts.get("satellite") and "incendie" not in titre.lower():
                continue
            return i
    return None


def main(path):
    found = {}
    with tarfile.open(path, "r|gz") as tar:
        for m in tar:
            # tarfile retient chaque entrée lue : sur les millions de fichiers de l'archive
            # cela fait plusieurs gigaoctets, et l'amorçage n'en finit plus
            tar.members = []
            n = m.name
            if "/texte/version/" not in n or not n.endswith(".xml"):
                continue
            leg = n.rsplit("/", 1)[1][:-4]
            base = n.split("/texte/version/")[0]
            if leg in CODES:
                found[leg] = {"domaine": CODES[leg], "dir": rel(base), "titre": None}
                continue
            abroge = "_non_vigueur" in n
            data = tar.extractfile(m).read()
            if not any(k in data for k in INDICES):
                continue
            root = etree.fromstring(data)
            titre = (root.findtext(".//TITREFULL") or "").strip()
            if DECOUVERTE.search(titre):
                print(f"vu{' (abrogé)' if abroge else ''}: {leg} {titre[:160]}", file=sys.stderr)
            r = cible(titre, abroge)
            if r:
                found[leg] = {"domaine": r[0], "dir": rel(base), "titre": titre, **r[1]}
                print(f"trouvé {r[0]}: {leg} {titre[:90]}", file=sys.stderr)
    json.dump(found, sys.stdout, ensure_ascii=False, indent=1)




def extract(path, cibles, dest):
    """Passe 2 : extrait de l'archive globale uniquement les dossiers des textes ciblés."""
    import os
    import shutil
    dirs = [c["dir"] for c in cibles.values()]
    n = 0
    dest_abs = os.path.abspath(dest)
    with tarfile.open(path, "r|gz") as tar:
        for m in tar:
            tar.members = []
            if not m.isfile():
                continue
            r = rel(m.name)
            if not any(r.startswith(d + "/") for d in dirs):
                continue
            out = os.path.normpath(os.path.join(dest_abs, r))
            if not out.startswith(dest_abs):
                continue
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, "wb") as f:
                shutil.copyfileobj(tar.extractfile(m), f)
            n += 1
    print(f"{n} fichiers extraits dans {dest}", file=sys.stderr)


def bootstrap(dest, cibles_path):
    """Télécharge la dernière archive globale LEGI, repère les textes et extrait leurs dossiers."""
    import os
    import re as _re
    import tempfile
    import urllib.request
    base = "https://echanges.dila.gouv.fr/OPENDATA/LEGI/"
    page = urllib.request.urlopen(base, timeout=60).read().decode("utf-8", "replace")
    nom = sorted(set(_re.findall(r'href="(Freemium_legi_global_\d{8}-\d{6}\.tar\.gz)"', page)))[-1]
    tmp = os.path.join(tempfile.gettempdir(), nom)
    if not os.path.exists(tmp):
        print(f"téléchargement de {nom}…", file=sys.stderr)
        urllib.request.urlretrieve(base + nom, tmp)
    if not os.path.exists(cibles_path):
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            main(tmp)
        open(cibles_path, "w", encoding="utf-8").write(buf.getvalue())
    cibles = json.load(open(cibles_path, encoding="utf-8"))
    extract(tmp, cibles, dest)
    # date de l'archive : les incréments postérieurs seront appliqués ensuite
    stamp = _re.search(r"(\d{8}-\d{6})", nom).group(1)
    open(os.path.join(dest, "..", "dernier_increment.txt"), "w").write(stamp)


JORF = "https://echanges.dila.gouv.fr/OPENDATA/JORF/"


def scan_jorf(path, deja_titres):
    """Repère dans l'archive JORF les textes ciblés que le fonds consolidé ne contient pas.

    LEGI ne tient que les textes consolidés. Un arrêté qui n'a jamais été modifié n'y figure
    pas du tout : il n'existe que dans le fonds JORF, celui des textes tels que publiés. Les
    deux fonds ont la même structure (texte/version, texte/struct, article, section_ta), donc
    la même construction s'applique ensuite.

    Un texte publié n'emporte pas d'état : quand deux textes répondent au même motif — l'arrêté
    résistance au feu de 2004 et celui de 2026 —, on garde le plus récent, qui est celui en
    vigueur. Les motifs marqués « abroge » restent au fonds consolidé, qui seul sait l'état.
    """
    # Un même texte porte un identifiant LEGITEXT dans le fonds consolidé et un JORFTEXT ici :
    # les identifiants ne se comparent pas. C'est le motif qui dit qu'un texte est déjà suivi.
    couverts = {i for i in (cible_index(t) for t in deja_titres) if i is not None}
    meilleur = {}
    with tarfile.open(path, "r|gz") as tar:
        for m in tar:
            # tarfile retient chaque entrée lue : sur les huit millions de fichiers de l'archive
            # cela fait plusieurs gigaoctets, et le moissonnage se fait tuer avant la fin
            tar.members = []
            n = m.name
            if "/texte/version/" not in n or not n.endswith(".xml"):
                continue
            data = tar.extractfile(m).read()
            if not any(k in data for k in INDICES):
                continue
            try:
                root = etree.fromstring(data)
            except etree.XMLSyntaxError:
                continue
            titre = (root.findtext(".//TITREFULL") or "").strip()
            i = cible_index(titre)
            if i is None or i in couverts or CIBLES_TITRE[i][2].get("abroge"):
                continue
            leg = n.rsplit("/", 1)[1][:-4]
            date = (root.findtext(".//DATE_TEXTE") or "")
            if i not in meilleur or date > meilleur[i][0]:
                meilleur[i] = (date, leg, {"domaine": CIBLES_TITRE[i][0],
                                           "dir": rel(n.split("/texte/version/")[0]),
                                           "titre": titre, "fonds": "jorf", **CIBLES_TITRE[i][2]})
    out = {}
    for date, leg, info in meilleur.values():
        out[leg] = info
        print(f"trouvé (JORF) {info['domaine']}: {leg} {date} {info['titre'][:80]}", file=sys.stderr)
    return out


GENRES = {"TEXT": "texte/version", "ARTI": "article", "SCTA": "section_ta"}


def chemin_jorf(ident, genre=None):
    """Chemin d'un objet dans le fonds JORF, déduit de son identifiant.

    Les fichiers y sont rangés à plat, et non dans un dossier par texte comme dans LEGI :
    les dix premiers chiffres de l'identifiant, pris deux par deux, donnent l'arborescence.
    JORFARTI000055377030 est donc à article/JORF/ARTI/00/00/55/37/70/JORFARTI000055377030.xml
    """
    tete, num = ident[:8], ident[8:]
    sorte = tete[4:]
    dossier = GENRES["TEXT"] if genre == "struct" else GENRES.get(sorte)
    if dossier is None or len(num) < 10:
        return None
    if genre == "struct":
        dossier = "texte/struct"
    tranches = "/".join(num[i:i + 2] for i in range(0, 10, 2))
    return f"global/{dossier}/JORF/{sorte}/{tranches}/{ident}.xml"


def extract_jorf(path, idents, dest):
    """Sort du fonds JORF les textes désignés, avec leurs articles et leurs sections.

    Trois lectures de l'archive, parce que les articles d'un texte ne se connaissent qu'une fois
    sa structure lue, et que celle-ci précède les articles dans le flux.
    """
    voulus = set()
    for ident in idents:
        for genre in (None, "struct"):
            c = chemin_jorf(ident, genre)
            if c:
                voulus.add(c)
    ecrits = _sortir(path, voulus, dest)
    # Une structure désigne des articles et des sections, et une section en désigne à son tour :
    # on redescend tant qu'il reste des renvois non sortis, au lieu de s'arrêter au premier niveau.
    a_lire = [chemin_jorf(i, "struct") for i in idents]
    deja = set(voulus)
    for _ in range(6):
        enfants = set()
        for c in a_lire:
            f = os.path.join(dest, c) if c else None
            if not f or not os.path.exists(f):
                continue
            try:
                root = etree.parse(f).getroot()
            except etree.XMLSyntaxError:
                continue
            for lien in root.findall(".//LIEN_ART") + root.findall(".//LIEN_SECTION_TA"):
                c2 = chemin_jorf(lien.get("id") or "")
                if c2 and c2 not in deja:
                    enfants.add(c2)
        if not enfants:
            break
        deja |= enfants
        ecrits += _sortir(path, enfants, dest)
        # seules les sections ramènent d'autres renvois : inutile de relire les articles
        a_lire = [c for c in enfants if "/section_ta/" in c]
        if not a_lire:
            break
    print(f"{ecrits} fichiers sortis du fonds JORF pour {len(idents)} textes", file=sys.stderr)
    return ecrits


def _sortir(path, voulus, dest):
    """Écrit les fichiers dont le chemin figure dans « voulus », en une lecture du flux."""
    n = 0
    restants = set(voulus)
    with tarfile.open(path, "r|gz") as tar:
        for m in tar:
            tar.members = []
            if not m.isfile():
                continue
            r = rel(m.name)
            if r not in restants:
                continue
            cible_f = os.path.join(dest, r)
            os.makedirs(os.path.dirname(cible_f), exist_ok=True)
            with open(cible_f, "wb") as f:
                f.write(tar.extractfile(m).read())
            restants.discard(r)
            n += 1
            if not restants:
                break
    if restants:
        print(f"{len(restants)} fichiers attendus et absents de l'archive", file=sys.stderr)
    return n


def telecharger(url, dest, ua):
    """Télécharge en reprenant là où un transfert coupé s'est arrêté, et vérifie la taille.

    L'archive fait près de deux gigaoctets et la connexion se coupe : sans ce contrôle, un
    transfert interrompu passe pour complet et le moissonnage repart sur une archive tronquée.
    """
    import urllib.request
    attendu = 0
    with urllib.request.urlopen(urllib.request.Request(url, headers=ua, method="HEAD"), timeout=120) as r:
        attendu = int(r.headers.get("Content-Length") or 0)
    part = dest + ".part"
    for essai in range(12):
        ici = os.path.getsize(part) if os.path.exists(part) else 0
        if attendu and ici >= attendu:
            break
        tetes = dict(ua)
        if ici:
            tetes["Range"] = f"bytes={ici}-"
            print(f"reprise à {ici / 1e9:.2f} Go sur {attendu / 1e9:.2f}", file=sys.stderr)
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=tetes), timeout=1800) as r, \
                    open(part, "ab" if ici else "wb") as f:
                while True:
                    bloc = r.read(1 << 20)
                    if not bloc:
                        break
                    f.write(bloc)
        except Exception as e:
            print(f"transfert interrompu ({type(e).__name__}) : {e}", file=sys.stderr)
        if os.path.getsize(part) == ici:
            print("aucun octet reçu, on s'arrête là", file=sys.stderr)
            break
    ici = os.path.getsize(part) if os.path.exists(part) else 0
    if attendu and ici < attendu:
        raise RuntimeError(f"archive incomplète : {ici} octets sur {attendu}")
    os.replace(part, dest)
    return dest


def bootstrap_jorf(dest, cibles_path):
    """Complète les cibles avec les textes que le fonds consolidé ne reprend pas."""
    import re as _re
    import tempfile
    import urllib.request
    ua = {"User-Agent": "veille-reglementation-incendie (SDIS 33)"}
    page = urllib.request.urlopen(urllib.request.Request(JORF, headers=ua), timeout=60).read().decode("utf-8", "replace")
    noms = sorted(set(_re.findall(r'href="(Freemium_jorf_global_\d{8}-\d{6}\.tar\.gz)"', page)))
    if not noms:
        print("aucune archive globale JORF publiée", file=sys.stderr)
        return
    nom = noms[-1]
    tmp = os.path.join(os.environ.get("JORF_CACHE") or tempfile.gettempdir(), nom)
    if not os.path.exists(tmp):
        print(f"téléchargement de {nom}…", file=sys.stderr)
        telecharger(JORF + nom, tmp, ua)
    cibles = json.load(open(cibles_path, encoding="utf-8"))
    neuf = scan_jorf(tmp, [c.get("titre") or "" for c in cibles.values()])
    if not neuf:
        print("rien à ajouter depuis le fonds JORF", file=sys.stderr)
        return
    extract_jorf(tmp, set(neuf), dest)
    cibles.update(neuf)
    json.dump(cibles, open(cibles_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"{len(neuf)} textes ajoutés depuis le fonds JORF", file=sys.stderr)


def fusionner_jorf(dest, cibles_path, archive, cibles_jorf):
    """Verse dans le fonds de travail les textes JORF déjà extraits et versionnés avec le dépôt.

    Les textes du fonds JORF sont des textes *publiés* : ils ne changent plus. Les moissonner à
    chaque amorçage reviendrait à relire deux gigaoctets pour en retirer six cents fichiers de
    quatre méga-octets, et la veille quotidienne n'y tient pas. On les extrait donc une fois, avec
    bootstrap-jorf, et on les garde dans le dépôt ; un texte nouvellement publié est signalé par la
    lecture quotidienne du Journal officiel, et il suffit de relancer le moissonnage ce jour-là.
    """
    if not os.path.exists(archive) or not os.path.exists(cibles_jorf):
        print("aucun fonds JORF versionné", file=sys.stderr)
        return
    os.makedirs(dest, exist_ok=True)
    with tarfile.open(archive, "r:gz") as tar:
        try:
            tar.extractall(dest, filter="data")
        except TypeError:   # le filtre n'existe pas avant Python 3.12
            tar.extractall(dest)
    cibles = json.load(open(cibles_path, encoding="utf-8"))
    neuf = json.load(open(cibles_jorf, encoding="utf-8"))
    for k, v in neuf.items():
        cibles.setdefault(k, v)
    json.dump(cibles, open(cibles_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"{len(neuf)} textes du fonds JORF versés depuis le dépôt", file=sys.stderr)


def signature():
    """Empreinte de la liste des textes recherchés.

    C'est elle qui commande le réamorçage, et non l'empreinte du fichier : relire l'archive
    entière dure des heures, et une correction du code — une fuite de mémoire, un chemin
    d'extraction — ne change rien à ce qu'on y cherche. Seule une modification de CIBLES_TITRE
    oblige à repasser sur le fonds.
    """
    import hashlib
    corps = "\n".join(f"{dom}|{rx.pattern}|{sorted(opts.items())}" for dom, rx, opts in CIBLES_TITRE)
    return hashlib.sha1(corps.encode()).hexdigest()[:12]


if __name__ == "__main__":
    if sys.argv[1] == "bootstrap":
        bootstrap(sys.argv[2], sys.argv[3])
    elif sys.argv[1] == "bootstrap-jorf":
        bootstrap_jorf(sys.argv[2], sys.argv[3])
    elif sys.argv[1] == "signature":
        print(signature())
    elif sys.argv[1] == "fusionner-jorf":
        fusionner_jorf(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5])
    elif sys.argv[1] == "extract":
        extract(sys.argv[2], json.load(open(sys.argv[3], encoding="utf-8")), sys.argv[4])
    else:
        main(sys.argv[1])
