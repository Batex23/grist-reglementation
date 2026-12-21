# Réglementation incendie dans Grist

Base de la réglementation sécurité incendie **ERP, IGH, habitation et Code du travail**, à jour chaque jour à partir des textes officiels de Légifrance, consultable dans Grist avec :

- une **lecture continue** : on clique sur un chapitre, tous ses articles s'affichent à la suite ;
- des **références vivantes** : survoler « CO 15 » ou « R. 4227-28 » dans un texte affiche l'article cité, sans ouvrir de lien ; on peut l'épingler à côté pour comparer ;
- une **recherche par mots-clés** instantanée (synonymes métier inclus : désenfumage ↔ évacuation des fumées, UP ↔ unité de passage…) et un mode **Question** qui comprend « ERP de type L », « 5e catégorie », etc. ;
- une **recherche sémantique sans clé API** (modèle exécuté dans le navigateur), et la possibilité de brancher plus tard un LLM (Albert, Mistral…) ;
- des **commentaires illustrés** (photos, schémas) sur chaque article ;
- une **veille** : chaque modification publiée au JO est détectée avec le texte avant / après, les modifications à venir sont signalées (ex. arrêté « bois » applicable au 1er juin 2027), les **nouveaux textes du JO** qui touchent la prévention sans être suivis (habilitations, décrets modificatifs…) sont signalés le jour même de leur parution (base JORF de la DILA), et les parutions annoncées par SiteSecurite.com sont ajoutées.

## Pourquoi Légifrance plutôt que SiteSecurite.com

SiteSecurite.com est un service sur abonnement dont les conditions limitent l'accès à un usage personnel : son contenu ne peut pas être recopié dans un document partagé. Les textes officiels, eux, sont libres de réutilisation. Ils sont pris dans la base **LEGI** publiée chaque jour par la DILA en open data (aucune clé nécessaire). SiteSecurite reste accessible depuis chaque article (bouton « SiteSecurite ↗ ») pour ses commentaires et sa jurisprudence, et ses annonces de parution alimentent la veille.

## Comment ça marche

```
Journal officiel ──► base LEGI (DILA, open data) ──► GitHub, chaque matin :
                                                    textes à jour + widget publiés sur GitHub Pages
                                                                    │
GPREV (Grist) ◄── le widget compare et met à jour les tables REG_ ◄─┘
                  avec les droits de l'agent qui ouvre la page
```

**Aucune clé API, aucun compte de service.** GitHub ne touche jamais à GPREV : il ne publie que des textes publics. C'est le widget, ouvert par un agent du service, qui met les tables `REG_` à jour. La première personne qui ouvre la page dans la journée déclenche la mise à jour (quelques secondes, en arrière-plan), et la veille se remplit à ce moment-là.

## Ce que contient ce dossier

| Élément | Rôle |
|---|---|
| `widget/` | Le widget Grist (navigation, recherche, commentaires, veille, mise à jour) |
| `data/vigie.json.gz` | Le fond de la veille Vigie PREV (décisions de justice) |
| `widget/data/` | Les textes à jour au 10/11/2026 (base LEGI du 09/11/2026), régénérés chaque matin |
| `data/cibles.json` | Les textes suivis (identifiants Légifrance) |
| `sync/` | Les scripts qui préparent les textes (Python + Node) |
| `.github/workflows/veille.yml` | La préparation automatique quotidienne |
| `tests/` | Tests de la synchronisation et du widget dans un faux Grist |

## Installation dans GPREV (environ 15 minutes)

La réglementation s'installe directement dans GPREV, pour apparaître dans la barre de gauche comme les autres applications et rattacher les commentaires aux agents déjà invités. Toutes ses tables commencent par `REG_` : aucune table existante n'est modifiée.

| Table | Contenu |
|---|---|
| `REG_Articles` | Les textes (mis à jour par le widget ; seuls les mots-clés se modifient à la main) |
| `REG_Commentaires` | Commentaires et images ; l'auteur et son e-mail sont remplis automatiquement |
| `REG_Veille` | Journal de veille (statut, analyse d'impact) |
| `REG_Synonymes` | Synonymes métier utilisés par la recherche, modifiables |
| `REG_Parametres` | Version des textes chargés (usage interne) |

### 1. Publier le widget sur GitHub

1. Créez un dépôt GitHub (public ou privé selon votre offre GitHub : Pages sur un dépôt privé demande un compte payant) et envoyez-y le contenu de ce dossier.
2. *Settings → Pages* : source **GitHub Actions**.
3. Onglet *Actions* → « Veille réglementaire incendie » → **Run workflow**.
   La première exécution télécharge la base Légifrance (environ 15 minutes), puis publie le widget. Son adresse s'affiche à la fin : `https://<compte>.github.io/<dépôt>/`.
   Ensuite, elle tourne seule chaque matin. Aucun secret à configurer.

### 2. Ajouter la page dans GPREV

1. Dans GPREV : **Ajouter** → **Ajouter une page**.
2. « Choisir la vue » : **Personnalisée** ; « Choisir les données source » : n'importe quelle table pour l'instant (par exemple *Commentaire*) → *Ajouter une page*.
3. Panneau de droite : *URL personnalisée* = l'adresse du widget ; *Accès* = **Accès complet au document**.
4. Le widget propose **Installer et charger les textes** : cliquez (il faut être propriétaire ou éditeur de GPREV). Les 5 tables `REG_` sont créées et les textes chargés en une à deux minutes.
5. Dans le panneau de droite, changez la table source du widget pour **REG_Commentaires** (les nouveaux commentaires s'afficheront ainsi immédiatement chez tous).
6. Renommez la page (par exemple « 🔥 Réglementation incendie ») et agrandissez le widget en pleine page.

Le widget ne lit que les tables `REG_` ; l'accès complet est nécessaire pour enregistrer commentaires, images et mises à jour.

### 3. Vérifier les droits des agents

- Pour **consulter et commenter** : lire `REG_Articles`, `REG_Veille`, `REG_Synonymes`, et ajouter des lignes dans `REG_Commentaires`.
- Pour que la **mise à jour quotidienne** se fasse, au moins un agent qui ouvre la page doit pouvoir modifier `REG_Articles`, `REG_Veille` et `REG_Parametres` (un éditeur suffit). Un agent en lecture seule consulte normalement ; la mise à jour attend simplement le passage d'un éditeur.

Si GPREV n'a pas de règles d'accès particulières, il n'y a rien à faire : les éditeurs ont déjà ces droits.

Pour relier un commentaire à la fiche de l'agent, ajoutez dans `REG_Commentaires` une colonne de référence vers votre table du personnel, avec une formule du type `Personnel_du_GPREV.lookupOne(Email=$Auteur_email)` (adaptez le nom de la table et de la colonne e-mail).

## Utilisation

**Naviguer par codes, comme dans le règlement**
- L'accueil propose un panneau par réglementation. Le panneau **ERP** ouvre le **tableau des codes** : GN, dispositions générales (GE, CO, AM, DF, CH, GZ, EL, EC, AS, GC, MS), types (J à Y), 5e catégorie (PE, PO, PU, PX) et établissements spéciaux (PA, CTS, SG, OA, REF, PS, GA…). Chaque tuile indique la plage d'articles et le nombre d'articles modifiés prochainement.
- Pendant la lecture, la **barre des codes** reste affichée en haut : un clic passe de CO à GZ ou au type L.
- L'en-tête d'un chapitre donne son **sommaire en tuiles** (« CO 11–15 Résistance au feu des structures »), la **grille de tous les numéros** et un champ **Aller à** : tapez « 43 » dans le chapitre CO pour arriver sur CO 43.
- La barre de gauche reprend la même liste de codes ; le plan officiel des textes reste accessible en dessous.
- IGH, habitation et Code du travail ont le même principe, avec leurs chapitres (GH, classes GH A à ITGH, titres de l'arrêté de 1986, R. 4216 / R. 4227).

**Aller vite**
- **/** ou **Ctrl+K** : rechercher. « CO 15 » ou « R. 4227-28 » ouvre l'article ; « CO », « GZ », « L » ou « type L » ouvre le chapitre.
- **j / k** : article suivant / précédent.
- Survoler une référence citée (« article CO 13 ») affiche l'article sans quitter la page ; on peut l'épingler pour comparer.

**SiteSecurite en un clic**
- Chaque article a un bouton **SiteSecurite · CO 11 à 15 ↗** qui ouvre directement la page SiteSecurite contenant cet article (avec votre abonnement).
- Chaque chapitre a son bouton **Ouvrir CO sur SiteSecurite ↗**, et chaque partie du sommaire son lien **SS ↗**.
- Le plan des pages SiteSecurite (adresses uniquement, aucun contenu) est actualisé chaque matin.

**Commenter, rechercher, veiller**
- Chaque commentaire affiche la **photo, le grade et le nom de l'agent**, repris de la table `Personnel_du_GPREV` (colonne Agent de `REG_Commentaires`, sinon e-mail du compte Grist). L'agent connecté est reconnu par la table `Identite`, comme dans GPREV Connect : « Publier en tant que… ». Photos acceptées : pièce jointe Grist, lien web ou lien Google Drive.
- **Mots-clés / Question** : le mode Question classe les articles selon ce qui est compris de la question (réglementation, type d'ERP, catégorie, notions) et montre les deux phrases les plus pertinentes de chaque article.
- Cliquer sur la plaque d'un article ouvre ses commentaires, son historique (textes modificatifs) et la comparaison avec la version à venir.
- **Rechercher un décret ou un arrêté modificatif** : tapez son numéro (« 2025-1100 ») ou sa date (« décret du 19 novembre 2025 »). Ces textes ne sont pas suivis en tant que tels (leur contenu est intégré aux codes et arrêtés suivis) : la recherche liste les articles qu'ils créent, modifient ou abrogent, avec leur date d'effet. Un texte suivi s'ouvre directement.
- Les images se déposent par glisser-déposer ou copier-coller dans le formulaire de commentaire ; elles sont redimensionnées avant envoi.
- La page d'accueil indique la date de la base Légifrance chargée ; une petite notification signale les mises à jour appliquées.
- **Réglages** (roue dentée) : activer la recherche sémantique (téléchargement unique d'environ 120 Mo, puis en cache), brancher un LLM compatible OpenAI si vous en obtenez l'accès plus tard (la clé reste dans votre navigateur).

## Doctrine & guides

L'onglet **Doctrine & guides** réunit guides pratiques et doctrines, découpés en fiches comme les articles :

- chaque fiche suit les titres du document (« 2.1 Dégagements et issues de secours »), avec son texte cherchable, l'image des pages du PDF (schémas et tableaux conservés, clic pour agrandir) et un lien vers le PDF à la bonne page ;
- les articles cités dans une fiche (« Article M 2 ») s'ouvrent au survol, et chaque article du règlement affiche en tête **Commenté dans : M §1.4…** ;
- les fiches se commentent et s'illustrent comme les articles ; la veille signale chaque nouveau document ou nouvelle version.

**Ajouter un document** : déposer le PDF dans le dossier `documents/` du dépôt (Add file → Upload files). La publication se relance seule et le document apparaît après quelques minutes. Facultatif : une entrée dans `documents/catalogue.json` pour fixer son code (affiché sur la tuile), son titre, sa catégorie, sa date d'édition et sa source. Les PDF scannés sont lus par OCR ; si le découpage automatique ne convient pas, `sections` dans le catalogue l'impose (voir l'exemple de la doctrine bois).

Documents actuels : guide pratique type M (DGSCGC, déc. 2017), guide pratique type PS (DGSCGC, janv. 2018), doctrine CCDSA Gironde bâtiments bois > 8 m (nov. 2020), principes opérationnels à l'usage des exploitants (SDIS 33).

## Vigie PREV France

La tuile **Vigie PREV** de l'accueil ouvre une veille des **décisions de justice** utiles à la prévention incendie en ERP : avis et rôle des commissions de sécurité, fermetures et police du maire, permis et autorisations de travaux, responsabilités, sanctions.

**Recherche dans le texte intégral** : la recherche de la Vigie, comme la recherche générale, interroge aussi le texte complet des décisions (open data de la justice administrative, décisions depuis 2021). Un nom d'établissement, d'exploitant ou de commune absent des fiches (les résumés ne citent pas les noms) retrouve ainsi sa décision, signalée « Dans le texte intégral » ; le texte s'ouvre sur le passage. Pendant une recherche, toutes les pertinences sont affichées, hors sujet compris.

- **Cartes résumées par IA** : pour chaque décision, deux phrases sur les faits et la solution, une ligne **« À retenir »** pour le préventionniste, le type d'établissement et le lieu de l'affaire. Les passages de la décision, la solution du juge et le texte intégral restent à un clic.
- **Pertinence pour le service** (Essentiel, Utile, À la marge, Hors sujet) donnée par l'IA : par défaut, seules les décisions utiles et essentielles s'affichent.
- **★ Gironde** : seules les affaires situées en Gironde sont mises en avant (commune girondine, préfet ou SDIS de la Gironde, lieu confirmé par l'IA), quel que soit le tribunal. Le TA et la CAA de Bordeaux jugent aussi d'autres départements : ces affaires-là ne sont pas étoilées.
- **Sources, sans clé** : l'open data de la justice administrative (Conseil d'État depuis le 30/09/2021, CAA depuis le 31/03/2022, TA depuis le 30/06/2022) et la base **JADE** de la DILA (Conseil d'État et cours administratives d'appel) pour 2016-2021, plus les arrêts publiés au recueil Lebon avant 2016.

### Mise à jour quotidienne

Chaque matin, avec le reste de la veille :

1. `sync/vigie_prev.py maj` lit les nouvelles décisions ;
2. `sync/vigie_prev.py resumer` les fait résumer par **Albert** (IA de l'État, DINUM) : les nouveautés d'abord, puis la Gironde, puis l'historique non encore résumé, 150 décisions par jour au plus ;
3. `sync/vigie_prev.py publier` met la page à jour.

Les résumés déjà rédigés ne sont jamais refaits : ils sont gardés dans le cache, et à défaut repris de la version en ligne.

**Réglage nécessaire, une seule fois** : dans le dépôt GitHub, *Settings → Secrets and variables → Actions → New repository secret*, nom `ALBERT_API_KEY`, valeur : la clé API Albert. Sans ce secret, les nouvelles décisions s'affichent quand même, avec leurs passages clés et un bouton « Résumer avec Albert ». Variable facultative `ALBERT_MODEL` (défaut `openweight-large`).

Le fond historique, résumés compris, est versionné dans `data/vigie.json.gz`. Pour le reconstruire (une fois, ou pour changer le filtre défini en tête de `sync/vigie_prev.py`) :

```bash
python -I sync/vigie_prev.py historique --depuis 2021-09-01   # justice administrative (≈ 1 h)
python -I sync/vigie_prev.py jade --depuis 2016-01-01          # archive JADE, 1,2 Go lus en flux (≈ 1 h)
python -I sync/vigie_prev.py relire --source ja                # lieu (Gironde) et passages clés
python -I sync/vigie_prev.py resumer --max 5000                # résumés Albert (clé ALBERT_API_KEY)
python -I sync/vigie_prev.py publier                           # écrit widget/data/vigie.json
```

Les résumés et le classement sont une aide au tri : lisez toujours la décision avant de la citer. Conditions de réutilisation : licence Etalab 2.0 ; l'identité des magistrats n'est ni reprise ni utilisée, les résumés ne nomment aucune personne physique.

## Ce qui est suivi

| Domaine | Texte |
|---|---|
| ERP | Arrêté du 25 juin 1980 (dispositions générales, particulières, 5e catégorie, établissements spéciaux) |
| IGH | Arrêté du 30 décembre 2011 |
| Habitation | Arrêté du 31 janvier 1986 |
| Code du travail | Articles R. 4216-1 et suivants (maître d'ouvrage), R. 4227-1 et suivants (employeur), arrêté du 5 août 1992 |
| CCH | Articles L. 141-1 à R. 146 (dispositions incendie du Code de la construction) |

Pour suivre un autre texte (une instruction technique, par exemple), ajoutez son identifiant à `data/cibles.json` et videz le cache GitHub (*Actions → Caches*) : il sera extrait à la prochaine exécution, puis chargé dans GPREV par le widget.

## Lancer à la main (sans GitHub)

Sur un poste avec Python 3 et Node 22, puis hébergez le dossier `widget/` sur n'importe quel serveur web en HTTPS :

```bash
pip install lxml
npm install --prefix sync @huggingface/transformers@3
python -I sync/legi_scan.py bootstrap cache/legi data/cibles.json   # une seule fois (1,2 Go téléchargés)
python -I sync/grist_sync.py extraire                                # applique les parutions du JO
(cd sync && node embed.mjs ../data/reglementation.json ../data/vecteurs.json)
python -I sync/grist_sync.py publier                                 # écrit widget/data/
```

Tests : `python -I tests/test_sync.py`, puis, en servant la racine du projet sur le port 8765, `python tests/test_widget.py`.

## Limites à connaître

- La recherche « Question » sans LLM est une recherche documentaire : elle trouve et surligne les passages, elle ne rédige pas de réponse. Lisez toujours l'article complet.
- Les schémas et figures des textes ne sont pas repris : le lien Légifrance de chaque article permet de les voir.
- Les jours sans visite d'un éditeur, la mise à jour attend : les textes affichés restent ceux du dernier passage (la date est indiquée sur l'accueil).
- Les instructions techniques (IT 246, IT 247…), circulaires et réponses ministérielles ne sont pas incluses par défaut.
