"""DECI — Implantation des points d'eau incendie et conséquence sur la manœuvre (RDDECI 33, CGCT)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from iso import *  # noqa: F403

META = {
    "id": "DECI_implantation-pei",
    "titre": "Implantation des points d'eau incendie",
    "articles": ["CCH:L2225-1", "CCH:R2225-1", "CCH:R2225-7"],
    "fiche": "RDDECI 33 III-A · III-C",
    "legende": "La distance du PEI commande la manœuvre : sous 200 m l'engin reste au point d'attaque, entre 200 et 400 m "
               "il doit se placer au point d'eau, et tout PEI à mettre en aspiration l'y oblige aussi. "
               "Besoins en eau du risque courant en Gironde : 30, 60 ou 120 m³/h selon l'enjeu.",
    "ordre": 62,
}

ROUGE = "#C1121F"
BLEU = "#1D4ED8"
VERT = "#15803D"
ORANGE = "#B45309"
EAU = ("#BFDCEB", "#9EC6DD", "#7FAECB")


def coupure(s, a, b, couleur=ROUGE):
    """Double barre de rupture : la distance est réelle, le dessin ne l'est pas."""
    (u1, v1), (u2, v2) = s.p(*a), s.p(*b)
    cu, cv = (u1 + u2) / 2, (v1 + v2) / 2
    for d in (-7, 7):
        s.items.append(f'<line x1="{cu + d - 7:.1f}" y1="{cv + 11:.1f}" x2="{cu + d + 7:.1f}" y2="{cv - 11:.1f}" '
                       f'stroke="{couleur}" stroke-width="2.6" stroke-linecap="round"/>')


def table(s, u, v, lignes, largeurs, titre=None, entete=None, taille=17):
    """Petit tableau : lignes = [[cellules]], largeurs en pixels."""
    h = taille + 16
    y = v
    if titre:
        s.items.append(f'<rect x="{u}" y="{y}" width="{sum(largeurs)}" height="{h}" fill="#1F2A37"/>')
        s.texte(u + 12, y + taille + 4, titre, taille, "#FFFFFF", gras=True)
        y += h
    if entete:
        s.items.append(f'<rect x="{u}" y="{y}" width="{sum(largeurs)}" height="{h}" fill="#E5E7EB"/>')
        x = u
        for c, w in zip(entete, largeurs):
            s.texte(x + 10, y + taille + 4, c, taille - 1, "#374151", gras=True)
            x += w
        y += h
    for i, ligne in enumerate(lignes):
        s.items.append(f'<rect x="{u}" y="{y}" width="{sum(largeurs)}" height="{h}" fill="{"#FFFFFF" if i % 2 else "#F7F8FA"}" '
                       f'stroke="#D1D5DB" stroke-width="1"/>')
        x = u
        for j, (c, w) in enumerate(zip(ligne, largeurs)):
            s.texte(x + 10, y + taille + 4, c, taille, TRAIT, gras=(j > 0))
            x += w
        y += h
    s.items.append(f'<rect x="{u}" y="{v}" width="{sum(largeurs)}" height="{y - v}" fill="none" stroke="#9CA3AF" stroke-width="1.6"/>')
    return y - v


def dessiner():
    s = Scene(1760, 1360, echelle=11.4, origine=(640, 300))
    s.cartouche("Implantation des points d'eau incendie", "Distance, nature du PEI et conséquence sur la manœuvre — DECI",
                "RDDECI 33 · CGCT")

    s.sol(-16, -14, 102, 58, VERT_GAZON, trait=None)
    s.sol(-16, 26, 102, 7, ENROBE, ep=1.4)                       # rue
    for x in range(-14, 84, 10):
        s.sol(x, 29.1, 4.4, 0.6, "#FFFFFF", trait=None)

    # ---------------------------------------------------------------- risque à défendre
    s.boite(30, 4, 0, 16, 12, 8, BEIGE)
    s.fenetres_y(30, 16, 0, 16, 8, 4, 2)
    s.fenetres_x(46, 4, 0, 12, 8, 3, 2)
    s.icone("feu_01", (38, 16, 0), 74, ancre=(0.5, 0.9))
    s.repere((38, 10, 8), "risque à défendre", -40, -104, TRAIT, 20)

    # ---------------------------------------------------------------- cas 1 : PI sous pression à moins de 200 m
    s.icone("pei-rouge", (16, 27.5, 0), 44)
    s.icone("SP_fpt_02", (34, 21, 0), 120, ancre=(0.5, 0.80))
    s.chemin([(17.5, 27.5, 0.2), (24, 25, 0.2), (31, 22.5, 0.2)], BLEU, 4.2, fleche=False)
    s.cote((16, 33.6, 0), (34, 33.6, 0), "moins de 200 m", (0, 1.6, 0), BLEU, rappel=False)

    # ---------------------------------------------------------------- cas 2 : même PI, mais de 200 à 400 m
    s.icone("pei-rouge", (78, 27.5, 0), 44)
    s.icone("SP_fpt_01", (72, 21.5, 0), 120, ancre=(0.5, 0.80))
    s.chemin([(74, 24, 0.2), (64, 22, 0.2), (56, 19, 0.2), (48, 15, 0.2)], ORANGE, 4.2, fleche=False)
    coupure(s, (58, 33.6, 0), (64, 33.6, 0))
    s.cote((46, 33.6, 0), (78, 33.6, 0), "de 200 à 400 m", (0, 1.6, 0), ORANGE, rappel=False)

    # ---------------------------------------------------------------- cas 3 : PEI à mettre en aspiration
    s.boite(-13, 33, 0, 15, 10, 2.4, EAU, ep=2.0)
    s.sol(-13, 33, 15, 10, "#8FC4DE", trait="#2B6E8F", ep=1.6, z=2.45)
    s.repere((-5.5, 38, 2.5), "réserve incendie 120 m³", -30, -102, "#1F5C7A", 18)
    s.sol(2.5, 34, 11, 7, ENROBE_CLAIR, ep=1.5)                  # aire d'aspiration
    s.icone("SP_fpt_03", (8, 37.5, 0), 120, ancre=(0.5, 0.80))
    s.repere((6, 41, 0), "aire d'aspiration", 30, 86, "#374151", 17)
    s.chemin([(9, 36, 0.2), (20, 28, 0.2), (31, 21, 0.2)], VERT, 4.2, fleche=False)

    for (x, y) in [(-8, 10), (84, 4), (60, -10), (24, -12)]:
        s.icone("arbre_01", (x, y, 0), 46)

    # ---------------------------------------------------------------- commentaires des trois cas
    s.etiquette(560, 1010, "cas 1 — poteau ou bouche sous pression à moins de 200 m\n"
                           "l'engin reste au point d'attaque : l'alimentation se fait\n"
                           "en même temps que l'attaque, avec l'eau du fourgon", BLEU, 17, gras=False)
    s.etiquette(1352, 952, "cas 2 — même poteau, mais entre 200 et 400 m\n"
                           "la pression ne compense plus les pertes de charge :\n"
                           "l'engin doit se placer au point d'eau et l'attaque\n"
                           "attend l'établissement des tuyaux", ORANGE, 17, gras=False)
    s.etiquette(380, 1118, "cas 3 — réserve, bâche ou point d'eau naturel\n"
                           "quelle que soit la distance, l'engin pompe se place\n"
                           "obligatoirement au point d'eau", VERT, 17, gras=False)

    # ---------------------------------------------------------------- grille du risque courant
    table(s, 1222, 128, [
        ["Très faible", "30 m³/h", "1 h", "400 m"],
        ["Faible", "30 m³/h", "1 h", "200 m"],
        ["Ordinaire", "60 m³/h", "2 h", "200 m"],
        ["Important", "120 m³/h", "2 h", "200 m"],
    ], [180, 110, 72, 100], titre="Risque courant — besoins en eau", entete=["Niveau", "Débit", "Durée", "Distance"])
    for k, t in enumerate([
        "Très faible : habitat diffus, 1ʳᵉ famille,",
        "ERP sans sommeil ou code du travail < 250 m².",
        "Faible : lotissement, exploitation agricole,",
        "camping, PRL, aire d'accueil et de grand passage.",
        "Ordinaire : 2ᵉ et 3ᵉ familles, ERP et habitations",
        "en bande R+1, bâtiments de 250 à 1 000 m².",
        "Important : au-delà. Le risque particulier",
        "relève d'une étude propre au cas par cas.",
    ]):
        s.texte(1222, 356 + k * 23, t, 16, "#4B5563")

    s.bandeau([
        ("Un PEI n'est retenu que s'il offre 30 m³/h sous 1 bar de pression dynamique, ou 30 m³ utilisables d'un seul tenant.", 19, TRAIT),
        ("Accessibilité permanente, efficacité non réduite par le gel ou la sécheresse, signalisation conforme au RDDECI.", 19, TRAIT),
        ("Camping, aire d'accueil, PRL : un PEI à l'entrée, puis un PEI par tranche de 250 emplacements ou 3 hectares.", 19, TRAIT),
        ("Les distances sont mesurées par les voies praticables par les engins, et non à vol d'oiseau. Croquis hors échelle.", 19, "#9A3412"),
    ])
    return s
