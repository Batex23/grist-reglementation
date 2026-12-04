"""MS 53 à 66 — Zones du SSI (détection, mise en sécurité, diffusion d'alarme) et chaîne de mise en sécurité."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from iso import *  # noqa: F403

META = {
    "id": "MS54_zones-ssi",
    "titre": "Zones du SSI : ZD, ZS et ZA",
    "articles": ["ERP:MS 54", "ERP:MS 55", "ERP:MS 53", "ERP:MS 62", "ERP:MS 64", "ERP:MS 66"],
    "legende": "Une zone de diffusion d'alarme englobe une ou plusieurs zones de mise en sécurité, qui englobent chacune "
               "une ou plusieurs zones de détection. Les trois découpages n'ont pas les mêmes limites géographiques.",
    "ordre": 63,
}

ROUGE = "#C1121F"
BLEU = "#1D4ED8"
ORANGE = "#C2410C"
VIOLET = "#6D28D9"
ZD_FILL = "#CFE4F7"
ZS_FILL = "#FBD9B4"


def bloc(s, u, v, w, h, titre, sous, couleur, fond="#FFFFFF"):
    s.items.append(f'<rect x="{u}" y="{v}" width="{w}" height="{h}" rx="9" fill="{fond}" stroke="{couleur}" stroke-width="2.6"/>')
    s.texte(u + w / 2, v + 28, titre, 20, couleur, gras=True, ancre="middle")
    for i, l in enumerate(sous.split("\n")):
        s.texte(u + w / 2, v + 52 + i * 21, l, 16, "#374151", ancre="middle")


def fleche_px(s, u1, v1, u2, v2, couleur=TRAIT):
    mid = f"fx{len(s.defs)}"
    s.defs.append(f'<marker id="{mid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
                  f'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{couleur}"/></marker>')
    s.items.append(f'<line x1="{u1}" y1="{v1}" x2="{u2}" y2="{v2}" stroke="{couleur}" stroke-width="2.6" marker-end="url(#{mid})"/>')


def dessiner():
    s = Scene(1760, 1420, echelle=15.5, origine=(520, 610))
    s.cartouche("Zones du SSI : ZD, ZS et ZA", "Détection, mise en sécurité et diffusion de l'alarme — ERP",
                "MS 54 · MS 55 · MS 64")

    # vue éclatée : un niveau masquerait celui du dessous dans une coupe ordinaire
    X, Y, PAS, N = 22.0, 12.0, 10.5, 3
    niveaux = [
        ("rez-de-chaussée", [(0.8, 0.8, 9.4, 10.4), (11.0, 0.8, 10.2, 10.4)]),
        ("1ᵉʳ étage", [(0.8, 0.8, 20.4, 10.4)]),
        ("2ᵉ étage", [(0.8, 0.8, 20.4, 10.4)]),
    ]
    nzd = 0
    for k, (nom, zds) in enumerate(niveaux):
        z = k * PAS
        s.boite(0, 0, z, X, Y, 0.4, BETON, ep=1.8)
        s.sol(0, 0, X, Y, ZS_FILL, trait=ORANGE, ep=2.6, z=z + 0.42, opacite=0.6)
        for (x, y, dx, dy) in zds:
            nzd += 1
            s.sol(x, y, dx, dy, ZD_FILL, trait=BLEU, ep=2.4, z=z + 0.5, opacite=0.92, tirets="10 6")
            s.pastille(*s.p(x + dx / 2, y + dy / 2, z + 0.5), f"ZD {nzd}", BLEU, taille=17)
            for (fx, fy) in ((0.3, 0.32), (0.7, 0.72)):
                u, v = s.p(x + dx * fx, y + dy * fy, z + 0.5)
                s.items.append(f'<circle cx="{u:.1f}" cy="{v:.1f}" r="7.5" fill="#FFFFFF" stroke="{BLEU}" stroke-width="2.6"/>')
                s.items.append(f'<circle cx="{u:.1f}" cy="{v:.1f}" r="2.6" fill="{BLEU}"/>')
        s.pastille(*s.p(X - 1.4, Y - 1.4, z + 0.5), f"ZS {k + 1}", ORANGE, taille=17)
        # déclencheur manuel à l'issue du niveau
        u, v = s.p(X - 0.6, 1.2, z + 0.5)
        s.items.append(f'<rect x="{u - 7:.1f}" y="{v - 15:.1f}" width="14" height="17" rx="3" fill="{ROUGE}" '
                       f'stroke="{TRAIT}" stroke-width="1.6"/>')
        u, v = s.p(0, Y, z + 0.5)
        s.texte(u - 24, v + 6, nom, 17, "#4B5563", ancre="end")

    # enveloppe ZA : relie les niveaux
    for (cx, cy) in ((0, 0), (X, 0), (X, Y), (0, Y)):
        s.ligne((cx, cy, -1.2), (cx, cy, (N - 1) * PAS + 2.2), ROUGE, 2.2, "12 8")
    for z in (-1.2, (N - 1) * PAS + 2.2):
        s.poly([(0, 0, z), (X, 0, z), (X, Y, z), (0, Y, z)], "#FFFFFF", trait=ROUGE, ep=2.4, opacite=0.0, tirets="12 8")
    s.etiquette(930, 352, "ZA — zone de diffusion d'alarme\nelle englobe les trois ZS", ROUGE, 18, gras=False)

    s.repere((4, 5, 2 * PAS + 0.5), "un local = une zone de détection", -170, -104, BLEU, 18)
    s.repere((16, 10, 0.5), "un niveau = une zone de mise en sécurité", 48, 116, ORANGE, 18)
    s.texte(60, 1118, "Deux détecteurs figurés par zone, et un déclencheur manuel à l'issue de chaque niveau.", 17, "#4B5563")
    s.texte(60, 1142, "Vue éclatée : les trois niveaux sont écartés pour rendre chaque découpage lisible.", 17, "#4B5563")

    # ---------------------------------------------------------------- règle d'emboîtement
    s.items.append('<rect x="1176" y="128" width="548" height="150" rx="10" fill="#FFF7ED" stroke="#C2410C" stroke-width="2"/>')
    s.texte(1200, 164, "La règle d'emboîtement (MS 55 § 1)", 21, "#9A3412", gras=True)
    s.texte(1200, 198, "ZD  ⊂  ZS  ⊂  ZA", 27, TRAIT, gras=True)
    s.texte(1200, 230, "Chaque zone de mise en sécurité englobe une ou", 17, "#374151")
    s.texte(1200, 252, "plusieurs zones de détection ; la zone de diffusion", 17, "#374151")
    s.texte(1200, 274, "d'alarme englobe une ou plusieurs ZS.", 17, "#374151")

    # ---------------------------------------------------------------- chaîne de mise en sécurité
    s.texte(1176, 340, "La chaîne, du détecteur aux organes commandés", 21, TRAIT, gras=True)
    bloc(s, 1176, 362, 258, 96, "Détecteur ou DM", "déclencheur manuel\nou détection automatique", BLEU)
    bloc(s, 1466, 362, 258, 96, "SDI", "système de détection\nincendie — alarme restreinte", BLEU)
    bloc(s, 1176, 498, 258, 96, "CMSI", "centralisateur de mise\nen sécurité incendie", VIOLET)
    bloc(s, 1466, 498, 258, 96, "DAS et alarme", "volets, clapets, portes,\ndiffuseurs sonores", VIOLET)
    fleche_px(s, 1434, 410, 1466, 410, BLEU)
    fleche_px(s, 1595, 458, 1595, 476, BLEU)
    fleche_px(s, 1434, 546, 1466, 546, VIOLET)
    s.items.append('<path d="M1466 500 L1310 476 L1310 462" fill="none" stroke="#6D28D9" stroke-width="2.6" stroke-dasharray="7 5"/>')
    s.texte(1176, 622, "Types 1, 2 a et 2 b : l'alarme générale part automatiquement", 17, "#374151")
    s.texte(1176, 644, "au bout d'une temporisation de 5 minutes au plus (MS 66 § 3).", 17, "#374151")
    s.texte(1176, 666, "Types 3 et 4 : aucune temporisation possible (MS 62 § 2).", 17, "#374151")

    # ---------------------------------------------------------------- catégories et types
    s.texte(1176, 720, "Les cinq catégories de SSI, du plus au moins sévère", 21, TRAIT, gras=True)
    s.texte(1176, 742, "équipement d'alarme associé par la norme NF S 61-931", 16, "#6B7280")
    for i, (c, t) in enumerate([("A", "détection généralisée, CMSI, alarme de type 1"),
                                ("B", "CMSI sans détection généralisée, type 2 a"),
                                ("C", "mise en sécurité par DCM, type 2 b"),
                                ("D", "mise en sécurité par DCM, type 3"),
                                ("E", "mise en sécurité par DCMR, type 4")]):
        y = 762 + i * 38
        s.items.append(f'<rect x="1176" y="{y}" width="40" height="30" rx="6" fill="#1F2A37"/>')
        s.texte(1196, y + 22, c, 19, "#FFFFFF", gras=True, ancre="middle")
        s.texte(1230, y + 22, t, 17, "#374151")

    s.legende(1176, 968, [
        (ZD_FILL, "zone de détection (ZD)"),
        (ZS_FILL, "zone de mise en sécurité (ZS)"),
        ("#FFFFFF", "zone de diffusion d'alarme (ZA)"),
    ], titre="Découpages", largeur=430)

    s.bandeau([
        ("MS 54 — Les zones de détection, de mise en sécurité et de diffusion d'alarme n'ont pas nécessairement les mêmes limites géographiques.", 19, TRAIT),
        ("Une zone peut être un local, un niveau, une cage d'escalier, un canton, un secteur, un compartiment, ou le bâtiment entier.", 19, TRAIT),
        ("Le découpage est proposé par le concepteur ou l'exploitant à la commission de sécurité dans le cadre de GE 2 (MS 55 § 2, MS 64 § 2).", 19, TRAIT),
        ("Chaque zone de détection doit pouvoir être inspectée rapidement par la personne alertée (MS 55 § 3).", 19, "#9A3412"),
    ])
    return s
