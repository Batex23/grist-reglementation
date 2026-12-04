"""Questions auxquelles chaque article répond : vérification et versement dans les données publiées.

Un moteur de recherche compare la question au texte. Or le texte réglementaire ne parle pas comme
un préventionniste : « les vérifications techniques prévues par l'article R. 123-43 » ne ressemble
en rien à « quelles vérifications avant ouverture ». Ces questions écrites à la main comblent cet
écart ; elles sont indexées avec l'article, et c'est de très loin ce qui améliore le plus la recherche.

Usage :
  python3 sync/questions.py verifier                       # les clés désignent-elles des articles réels ?
  python3 sync/questions.py fusionner data/reglementation.json
  python3 sync/questions.py manquants ERP CO               # articles d'un chapitre encore sans question
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FICHIER = os.path.join(ROOT, "data", "questions.json")


def cle(domaine, numero):
    return "%s:%s" % (domaine, re.sub(r"[\s.*]", "", str(numero or "").upper()))


def charger():
    d = json.load(open(FICHIER, encoding="utf-8"))
    return {k: v for k, v in d.items() if not k.startswith("_")}


def index_articles(noeuds):
    out = {}
    for n in noeuds:
        if n.get("Type") != "Article" or not n.get("Numero"):
            continue
        out.setdefault(cle(n["Domaine"], n["Numero"]), []).append(n)
    return out


def cmd_verifier(args):
    noeuds = json.load(open(args.fichier, encoding="utf-8"))
    arts = index_articles(noeuds)
    qs = charger()
    orphelins = [k for k in qs if k not in arts]
    vides = [k for k, v in qs.items() if not v or any(not str(x).strip() for x in v)]
    for k in orphelins:
        print(f"  clé sans article : {k}", file=sys.stderr)
    for k in vides:
        print(f"  question vide : {k}", file=sys.stderr)
    n = sum(len(v) for v in qs.values())
    print(f"questions : {len(qs)} articles couverts, {n} questions, {len(orphelins)} clé(s) orpheline(s)", file=sys.stderr)
    return 1 if orphelins or vides else 0


def cmd_fusionner(args):
    noeuds = json.load(open(args.fichier, encoding="utf-8"))
    arts = index_articles(noeuds)
    qs = charger()
    pose = 0
    for k, v in qs.items():
        for n in arts.get(k, []):
            n["Questions"] = " . ".join(v)
            pose += 1
    json.dump(noeuds, open(args.fichier, "w", encoding="utf-8"), ensure_ascii=False)
    print(f"questions : posées sur {pose} article(s)", file=sys.stderr)


def cmd_manquants(args):
    noeuds = json.load(open(args.fichier, encoding="utf-8"))
    qs = charger()
    vus = set()
    for n in noeuds:
        if n.get("Type") != "Article" or n.get("Domaine") != args.domaine:
            continue
        num = str(n.get("Numero") or "")
        if args.chapitre and not re.match(rf"^{re.escape(args.chapitre)}\s?\d", num):
            continue
        k = cle(n["Domaine"], num)
        if k in qs or k in vus:
            continue
        vus.add(k)
        t = re.sub(r"\s+", " ", (n.get("Texte") or ""))
        print(f'{num} | {t[:args.taille]}')
    print(f"{len(vus)} article(s) sans question", file=sys.stderr)


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    for nom in ("verifier", "fusionner"):
        p = sp.add_parser(nom)
        p.add_argument("fichier", nargs="?", default=os.path.join(ROOT, "data", "reglementation.json"))
    m = sp.add_parser("manquants")
    m.add_argument("domaine")
    m.add_argument("chapitre", nargs="?", default="")
    m.add_argument("--taille", type=int, default=200)
    m.add_argument("--fichier", dest="fichier", default=os.path.join(ROOT, "data", "reglementation.json"))
    a = ap.parse_args()
    sys.exit({"verifier": cmd_verifier, "fusionner": cmd_fusionner, "manquants": cmd_manquants}[a.cmd](a) or 0)
