"""CTS 5 et CTS 39 — Implantation d'un chapiteau : passage libre, voies d'accès, distances, point d'eau."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from iso import *  # noqa: F403

META = {
    "id": "CTS5_implantation",
    "titre": "Implantation d'un chapiteau",
    "articles": ["ERP:CTS 5", "ERP:CTS 39", "ERP:CTS 56", "ERP:CTS 1"],
    "legende": "Passage libre de 3 m sur la moitié au moins du pourtour, 3,50 m de hauteur, sans ancrage. "
               "Deux voies d'accès si possible opposées : 7 m au-delà de 1 500 personnes, 3,50 m sinon. "
               "Au-delà de 700 personnes, un point d'eau de 60 m³/h à 200 m au plus. "
               "Les distances de 4 m et 8 m ne valent que pour les implantations prolongées (CTS 39).",
    "ordre": 61,
}

ROUGE = "#C1121F"
BLEU = "#1D4ED8"
VERT = "#15803D"
TOILE = ("#F5F2EC", "#E3DED3", "#CDC6B8")
PASSAGE = "#FBE8B6"


def chapiteau(s, x, y, dx, dy, h_mur, h_faite, pal=TOILE):
    """Chapiteau : ceinture verticale puis toiture à quatre pans. Faces lointaines d'abord."""
    cx, cy, zf = x + dx / 2, y + dy / 2, h_faite
    s.boite(x, y, 0, dx, dy, h_mur, pal, ep=2.2)
    A, B, C, D = (x, y, h_mur), (x + dx, y, h_mur), (x + dx, y + dy, h_mur), (x, y + dy, h_mur)
    S = (cx, cy, zf)
    for tri, fill in (((A, B, S), pal[0]), ((D, A, S), pal[0]),      # pans arrière, masqués
                      ((B, C, S), pal[2]), ((C, D, S), pal[1])):     # pans avant
        s.poly(list(tri), fill, ep=2.2)
    s.ligne((cx, cy, h_mur), S, TRAIT, 2.0, "6 5")                   # mât


def dessiner():
    s = Scene(1700, 1240, echelle=16.2, origine=(760, 250))
    s.cartouche("Implantation d'un chapiteau", "Abords, accès et distances — ERP de type CTS", "CTS 5 · CTS 39")

    s.sol(-10, -12, 74, 58, VERT_GAZON, trait=None)
    # voie publique au premier plan
    s.sol(-10, 36, 74, 5, ENROBE, ep=1.4)
    for x in range(-8, 62, 7):
        s.sol(x, 38.3, 3.4, 0.4, "#FFFFFF", trait=None)
    s.texte(*[v + d for v, d in zip(s.p(-6, 40.5, 0), (0, 26))], "voie publique", 19, "#4B5563")

    # deux voies d'accès opposées, 7 m
    for x0 in (5.0, 40.0):
        s.sol(x0, 10, 7, 26, ENROBE_CLAIR, ep=1.5)
    # passage libre de 3 m : ouest, sud et est du chapiteau (3 côtés sur 4)
    for r in ((11, 6, 3, 23), (11, 26, 30, 3), (38, 6, 3, 23)):
        s.sol(*r, PASSAGE, trait=ROUGE, ep=1.8, tirets="7 5")

    # constructions voisines, en arrière-plan : 4 m et 8 m
    s.boite(0, -2, 0, 14, 4, 7, BEIGE)
    s.fenetres_y(0, 2, 0, 14, 7, 5, 2)
    s.boite(31, -7, 0, 13, 5, 9, GRIS)
    s.fenetres_y(31, -2, 0, 13, 9, 4, 3)
    s.repere((7, 0, 7), "bâtiment à risques courants", -40, -78, TRAIT, 18)
    s.repere((37.5, -4.5, 9), "bâtiment à risques particuliers", 36, -96, TRAIT, 18)

    chapiteau(s, 14, 6, 24, 20, 3.2, 10.5)
    s.repere((26, 16, 10.5), "chapiteau, tente ou structure", -250, -92, TRAIT, 19)

    # sorties matérialisées par une bande verte (CTS 10 § 2)
    for (x, y, dx, dy) in ((17.5, 25.7, 2.8, 0.6), (27.5, 25.7, 2.8, 0.6), (37.7, 11, 0.6, 2.8), (13.7, 18, 0.6, 2.8)):
        s.sol(x, y, dx, dy, "#2F9E5E", trait="#1B6B40", ep=1.2, z=0.06)

    # ancrages : jamais dans le passage libre, mais il peut passer dessous
    for (x, y) in [(13.4, 7.5), (13.4, 13), (13.4, 20), (13.4, 24.5), (38.6, 7.5), (38.6, 13), (38.6, 20),
                   (38.6, 24.5), (17, 26.6), (23, 26.6), (29, 26.6), (35, 26.6)]:
        s.ligne((x, y, 0), (x, y, 0.55), "#6B7280", 2.6)
        s.ligne((x, y, 0.55), (x + (1.6 if x > 26 else -1.6), y, 3.0), "#9CA3AF", 1.6)

    s.icone("SP_fpt_02", (43.5, 21, 0), 150, ancre=(0.5, 0.80))
    s.icone("pei-rouge", (2.5, 34.5, 0), 48)
    for (x, y) in [(-5, 20), (60, 4), (-7, 2)]:
        s.icone("arbre_01", (x, y, 0), 52)
    for k, (x, y) in enumerate([(24.5, 27.8), (31, 27.8), (12.4, 16)]):
        s.personne((x, y, 0), 26, variante=k + 2, femme=k == 1)

    # ---------------------------------------------------------------- cotes
    s.cote((10, 2, 0), (10, 6, 0), "4 m", (0, 0, 0), ROUGE, rappel=False, dx_txt=-42)
    s.cote((40, -2, 0), (40, 6, 0), "8 m", (0, 0, 0), ROUGE, rappel=False, dx_txt=42)
    s.cote((11, 24.6, 0), (14, 24.6, 0), "3 m", (0, 1.1, 0), ROUGE, dy_txt=16)
    s.cote((5, 12.5, 0), (12, 12.5, 0), "7 m", (0, -1.4, 0), BLEU)
    s.cote((40, 12.5, 0), (47, 12.5, 0), "7 m", (0, -1.4, 0), BLEU)
    # hauteur libre sous les haubans
    s.ligne((39.5, 8.5, 0), (39.5, 8.5, 3.5), ROUGE, 2.0, "5 4")
    s.cote((39.5, 8.5, 0), (39.5, 8.5, 3.5), "3,50 m", (0, 0, 0), ROUGE, rappel=False, dx_txt=66)

    s.etiquette(*[v + d for v, d in zip(s.p(2.5, 34.5, 0), (-10, -86))],
                "point d'eau 60 m³/h pendant 1 h\nà 200 m au plus si l'effectif\ndépasse 700 personnes", ROUGE, 17, gras=False)
    s.etiquette(*[v + d for v, d in zip(s.p(24, 26.5, 0), (18, 150))],
                "passage libre : aucun ancrage,\nmais il peut passer dessous", "#B45309", 17, gras=False)
    s.etiquette(*[v + d for v, d in zip(s.p(46, 30, 0), (120, -10))],
                "stationnement interdit\ndans les passages", BLEU, 17, gras=False)

    s.legende(1272, 742, [
        (PASSAGE, "passage libre 3 m × 3,50 m"),
        (ENROBE_CLAIR, "voie d'accès depuis la voie publique"),
        ("#2F9E5E", "sortie matérialisée (bande verte)"),
        ("#9CA3AF", "ancrage et hauban"),
    ], titre="Abords du chapiteau", largeur=372)

    s.bandeau([
        ("CTS 5 — Passage libre de 3 m de largeur et 3,50 m de hauteur sur la moitié au moins du pourtour, sans ancrage.", 19, TRAIT),
        ("Deux voies d'accès depuis la voie publique, si possible opposées : 7 m au-delà de 1 500 personnes, 3,50 m en deçà.", 19, TRAIT),
        ("Au-delà de 700 personnes : point d'eau de 60 m³/h pendant une heure à 200 m au plus, sinon service de sécurité incendie équipé.", 19, TRAIT),
        ("Les 4 m et 8 m ne valent que pour les implantations PROLONGÉES (CTS 39), en projection horizontale, haubans exclus.", 19, "#9A3412"),
        ("Pour un établissement itinérant, CTS 5 ne chiffre aucune distance : aire sans risque d'inflammation rapide, loin des voisinages dangereux.", 19, "#9A3412"),
    ])
    return s
