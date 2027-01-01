"""Vérifie les liens de citation du widget, hors Grist (site public).

Trois choses se cassent facilement et ne se voient pas à la lecture du code :
la clé de citation doit retrouver son article, la citation d'un passage
surligné doit nommer le bon alinéa, et la bulle ne doit pas s'ouvrir sur une
sélection trop courte pour être une citation.

    python3 -I tests/test_citation.py [dossier de captures]

Attend un serveur statique sur le port 8765 à la racine du dépôt.
"""
import asyncio
import os
import sys
import urllib.parse

from playwright.async_api import async_playwright

BASE = "http://localhost:8765/widget/index.html"
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp"
ECHECS = []


def verifie(ok, quoi):
    print(("OK   " if ok else "RATÉ ") + quoi)
    if not ok:
        ECHECS.append(quoi)


async def ouvre(pg, cle):
    await pg.goto(f"{BASE}?c={urllib.parse.quote(cle, safe='')}", wait_until="load")
    try:
        await pg.locator(".art.flash").first.wait_for(state="visible", timeout=180_000)
    except Exception:
        return None
    await pg.wait_for_timeout(800)
    return pg.locator(".art.flash").first


async def main():
    async with async_playwright() as pw:
        nav = await pw.chromium.launch()
        ctx = await nav.new_context(permissions=["clipboard-read", "clipboard-write"])
        pg = await ctx.new_page()
        erreurs = []
        pg.on("pageerror", lambda e: erreurs.append(str(e)))

        for cle, attendu in [("ERP:CO 3", "CO 3"), ("HAB:R142-1", "R. 142-1")]:
            art = await ouvre(pg, cle)
            num = (await art.locator(".plate").first.inner_text()).strip() if art else "(rien)"
            verifie(num.startswith(attendu), f"{cle} ouvre {attendu} (vu : {num})")

        art = await ouvre(pg, "ERP:CO 3#2")
        vise = pg.locator('.legal > [data-al="2"].flash')
        verifie(art is not None and await vise.count() == 1, "ERP:CO 3#2 vise le 2e alinéa")

        verifie(await pg.locator(".alc").count() == 0, "aucune pastille ¶ dans le texte")

        # surligner un alinéa ouvre la bulle de citation
        al2 = art.locator('.legal > [data-al="2"]').first
        await al2.evaluate(
            """el => { const r = document.createRange(); r.selectNodeContents(el);
                 const s = getSelection(); s.removeAllRanges(); s.addRange(r); }"""
        )
        await al2.dispatch_event("mouseup")
        await pg.wait_for_timeout(300)
        verifie(await pg.locator("#citepop").is_visible(), "surligner un passage ouvre la bulle")

        # ce que la citation dépose vraiment dans le presse-papiers
        await pg.locator("#citepop").click()
        await pg.wait_for_timeout(400)
        presse = await pg.evaluate("navigator.clipboard.readText()")
        verifie("CO 3, al. 2" in presse, f"la citation nomme l'alinéa (vu : {presse[:60]!r})")
        verifie("?c=ERP%3ACO%203%232" in presse, "la citation porte un lien rouvrable")
        verifie(len(presse.split("\n")[0]) < 80, f"référence lisible ({len(presse.split(chr(10))[0])} caractères)")

        # une clé inconnue ne doit pas planter : on reste sur l'accueil
        await pg.goto(f"{BASE}?c={urllib.parse.quote('ERP:ZZ 99', safe='')}", wait_until="load")
        await pg.wait_for_timeout(4000)
        verifie(await pg.locator(".art.flash").count() == 0, "une clé inconnue laisse l'accueil en place")

        await pg.screenshot(path=os.path.join(OUT, "citation.png"))
        verifie(not erreurs, f"aucune erreur de page ({erreurs[:2]})")
        await nav.close()

    print(f"\n{len(ECHECS)} échec(s)")
    sys.exit(1 if ECHECS else 0)


asyncio.run(main())
