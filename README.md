# LinguaCoach

PWA de coaching linguistique (**anglais** et **néerlandais**, NL/BE) avec des agents IA : **écriture**, **écoute**, **expression orale** et **appel vocal avec tuteur IA** (v1.1–1.2).
HTML / CSS / JavaScript modernes (modules ES), **sans framework, sans étape de build**, déployable sur n'importe quel hébergement statique HTTPS.

> **Statut honnête** : le code, les tests automatisés et les vérifications dans Chromium sont réels (voir « Tests »).
> **Non vérifié** : appels aux vraies API (aucune clé n'était disponible ici), voix/reconnaissance vocale réelles sur smartphone, Safari/iOS, Firefox. Voir « Limites connues ».

---

## 1. Lancer en local

Prérequis : un navigateur récent ; Node ≥ 20 uniquement pour les tests.

```bash
cd linguacoach
python3 -m http.server 8080      # ou : npm start
# ouvrir http://localhost:8080
```

`localhost` est considéré comme « sécurisé » par les navigateurs : service worker, micro et installation PWA fonctionnent.
Sur smartphone, `http://IP-de-l-ordinateur:8080` ne permet **pas** le micro ni le service worker (pas de HTTPS) : utilisez un tunnel HTTPS (ex. `cloudflared tunnel --url http://localhost:8080`) ou déployez (§ 6).

## 2. Structure

```
index.html · manifest.webmanifest · sw.js · css/style.css · assets/icons/
js/
  app.js            démarrage, contexte partagé, routeur (#/home …), consentement IA, PWA
  config.js         langues/accents, thèmes, profils, niveaux, préférences par défaut (registres extensibles)
  storage.js        IndexedDB (+ repli mémoire), préférences (localStorage), clés API (stockage séparé)
  backup.js         export/import JSON : version, somme de contrôle, migrations, fusion/remplacement, chiffrement optionnel
  progress.js       objectifs, série, précision locale, difficulté progressive, répétition espacée (SM-2 simplifié)
  speech.js         SpeechSynthesis (choix de voix honnête) + SpeechRecognition (repli)
  audio.js          enregistrement MediaRecorder + conversion WAV 16 kHz
  text-compare.js   comparaison mot à mot (dictée, reconnaissance)
  i18n.js · locales/{fr,en}.js    interface (français par défaut)
  ui.js · install.js
  ai/
    ai-manager.js   gestionnaire IA indépendant des modules pédagogiques
    fallback.js     retries (backoff exponentiel + jitter, Retry-After) 
    errors.js · http.js   erreurs normalisées, timeouts, annulation, SSE
    prompts.js      consignes dynamiques (thème, niveau, accent, langue maternelle, objectifs, correction, profil) + analyse des réponses
    providers/      gemini.js · openai.js · anthropic.js · custom.js · index.js (registre)
  content/          bibliothèque locale d'exercices (en.js) + sélection par thème/niveau/accent
  dialogues-utils.js  dialogues à rôles : modèle, cas, champs, traduction (fonctions pures)
  ai/dialogue-prompts.js  consignes d'import et de traduction des dialogues
  modules/          home · writing · listening · speaking · review · settings · study · lists · dialogues · dialogue-view · conversation · welcome
tests/              tests unitaires (node:test) + tests navigateur (Playwright)
```

### Étendre
- **Nouvelle langue** : entrée dans `LANGUAGES` (`config.js`, avec ses codes BCP-47) + `js/content/<code>.js` (mêmes exports que `en.js`) + enregistrement dans `content/index.js`. Le code BCP-47 choisi pilote la synthèse, la reconnaissance, les consignes IA et les exemples.
- **Nouvel accent** : une entrée dans `accents` + éventuellement une colonne dans `LEXICON` (`{lift}` → *elevator* / *lift*).
- **Nouveau profil pédagogique** : `PROFILES` (`config.js`) + texte dans `PROFILE_TEXT` (`ai/prompts.js`). Le profil est indépendant du fournisseur et du modèle.
- **Nouveau fournisseur** : un adaptateur dans `ai/providers/` (méthodes `complete`, `listModels`, `capabilities`), à enregistrer dans `providers/index.js` et `PROVIDER_IDS`.
- **Nouvelle langue d'interface** : `js/locales/<code>.js` + `UI_LANGS` (les clés manquantes retombent sur le français ; l'anglais est volontairement partiel).

## 3. Configurer les fournisseurs IA

L'application reste **entièrement utilisable sans clé** pour l'écoute, l'expression orale (comparaison de texte), la révision et la progression. L'IA ajoute : correction d'écriture, exercices d'écoute générés, conseils d'oral.

Réglages › Intelligence artificielle : fournisseur, **modèle** (aucun n'est codé en dur : saisissez-le ou cliquez *Lister les modèles*), clé, bouton **Tester**, et un **fournisseur de secours** facultatif.

| Fournisseur | Où obtenir une clé | Protocole utilisé | Notes |
|---|---|---|---|
| Google Gemini | Google AI Studio | `POST /v1beta/models/{modèle}:generateContent` (flux : `:streamGenerateContent?alt=sse`), en-tête `x-goog-api-key` | Seul fournisseur prévu pour l'**audio** (WAV en `inlineData`) |
| OpenAI | platform.openai.com | `POST /v1/chat/completions` (SSE), `Authorization: Bearer` | `max_completion_tokens`, pas de température imposée |
| Anthropic | console.anthropic.com | `POST /v1/messages` (SSE), `x-api-key` + `anthropic-version: 2023-06-01` + `anthropic-dangerous-direct-browser-access: true` (requis pour les appels directs depuis un navigateur) | Pas d'audio |
| Personnalisé | — | « OpenAI Chat Completions » uniquement (`{URL}/chat/completions`) | URL obligatoire, clé facultative (Ollama, LM Studio…). Le serveur doit autoriser le CORS ; un site HTTPS ne peut pas appeler un `http://` non local |

Les adaptateurs ont été écrits d'après la documentation officielle consultée pendant le développement (en-têtes, endpoints, événements SSE). Les API évoluent : en cas d'erreur de validation, vérifiez le nom du modèle (bouton *Lister les modèles*) puis la documentation du fournisseur.

### Bascule automatique (secours)
- Nouvelles tentatives (3 pour le principal, 2 pour le secours) avec backoff exponentiel plafonné + jitter ; `Retry-After` respecté (au-delà de 30 s : pas d'attente, bascule directe).
- Retry : seulement `429`, `5xx/529`, réseau. Bascule : ces cas + quota épuisé + délai dépassé.
- **Jamais** de retry ni de bascule pour : clé invalide, requête rejetée, refus de contenu, réponse vide, annulation.
- Si le flux a déjà commencé à s'afficher, pas de relance automatique (pas de doublon ni de double facturation) : l'erreur propose *Réessayer*.
- Une seule requête à la fois (anti double soumission). Le secours doit être complet, différent du principal et compatible (ex. pas de secours sans audio pour une analyse audio).
- Le contexte et la question sont conservés ; l'utilisateur est informé par une notification.

## 4. Sécurité et confidentialité

- **Une clé API stockée dans le navigateur n'est pas un secret sécurisé** (extensions, appareil partagé, scripts injectés). L'application le dit dans les réglages. Utilisez des clés à dépense plafonnée et ne les saisissez jamais sur un appareil non maîtrisé. Option « session seulement » pour effacer les clés à la fermeture de l'onglet.
- Aucune clé dans le code source ; les clés sont stockées à part des préférences, **jamais dans l'export JSON par défaut**. Export avec clés : option explicite, chiffrée (AES-GCM, clé dérivée PBKDF2-SHA256 250 000 itérations) avec une phrase secrète que vous choisissez et qui n'est stockée nulle part.
- Les clés sont masquées dans les messages d'erreur et ne sont jamais envoyées dans l'URL (Gemini : en-tête). Requêtes IA : `credentials: omit`, `referrerPolicy: no-referrer`, `cache: no-store`.
- **Consentement** : le premier envoi de texte à un fournisseur demande une autorisation (révocable). L'envoi **audio** redemande un consentement détaillé **à chaque fois** (taille, contenu, fournisseur). L'audio reste en mémoire, jamais écrit sur disque, supprimable à tout moment et libéré en quittant l'écran.
- Reconnaissance vocale : fournie par le navigateur ; selon le navigateur, l'audio peut être traité par un service en ligne (Chrome/Safari). C'est indiqué dans l'écran Oral.
- Contenu IA/importé : jamais interprété comme du HTML (construction DOM, pas de `innerHTML` — vérifié par un test). Politique CSP stricte (`script-src 'self'`).
- Service worker : ne met jamais en cache les requêtes cross-origin (API IA) ni non-GET.

### Version publique (sans serveur : limites)
Sans serveur, chaque utilisateur doit fournir sa propre clé, qui transite par son navigateur ; il n'y a pas d'authentification, pas de limitation de débit, pas de contrôle des coûts. Pour une diffusion publique, architecture recommandée (non incluse) :

```
Navigateur ──HTTPS──▶ Backend léger (Cloudflare Worker / Cloud Run / Node)
                       ├─ authentification (OIDC / sessions)       ├─ clés API en secrets serveur
                       ├─ quotas et limitation de débit par utilisateur ├─ journalisation sans contenu sensible
                       └─ proxy vers Gemini/OpenAI/Anthropic (SSE relayé)
```
Il suffirait d'ajouter un adaptateur `custom` pointant vers ce backend (même protocole « OpenAI Chat Completions ») : l'interface et le gestionnaire IA n'ont pas à changer.

## 5. Voix, reconnaissance et expression orale

- `pickVoice` cherche une voix **exacte** (`en-AU`), sinon de la même langue, sinon aucune. L'écran affiche la voix réellement utilisée et prévient en cas de repli : **aucun accent n'est jamais garanti**.
- Expression orale : l'écran distingue (1) la **reconnaissance des mots** (comparaison de texte, calculée localement, *pas* un score de prononciation), (2) les avis qualitatifs de l'IA sur l'intelligibilité, la prononciation, l'accentuation et le rythme, présentés comme **estimations** sans note chiffrée ; à partir d'une simple transcription, l'IA doit dire qu'elle ne peut pas juger prononciation/accent/rythme.
- Sans `SpeechRecognition` (Firefox…), l'enregistrement MediaRecorder permet de se réécouter et de comparer à l'oreille.
- Analyse audio par IA : conversion en WAV 16 kHz mono, envoi uniquement à un fournisseur déclarant `audioInput` (Gemini ici), après consentement.

### Appel vocal avec un tuteur (onglet « Parler », v1.2)

- **Tuteurs-personnages** (4, créations originales avec avatars SVG génériques) : personnalité transmise à l'IA ; la hauteur de voix varie légèrement, mais la voix réelle dépend de l'appareil.
- **Scénarios de jeu de rôle** adaptés au niveau (café, itinéraire, hôtel, entretien, réunion, médecin, débat, loisirs) ou conversation libre.
- **Écran d'appel plein écran** : avatar (la bouche s'anime pendant que l'IA parle, **sans synchronisation sur les phonèmes**), sous-titres facultatifs, gros bouton micro, durée, « Raccrocher ». Options : envoi automatique, mains libres, saisie clavier.
- Vous parlez (reconnaissance vocale du navigateur, langue/variante choisies), l'IA répond en streaming et sa réponse est **lue à voix haute phrase par phrase**. Le micro est coupé pendant que l'IA parle (écho) ; un casque reste préférable.
- **Bilan de fin de session** : statistiques locales immédiates (durée, prises de parole, mots transcrits) ; bilan IA à la demande (points forts, erreurs, vocabulaire), à partir de la transcription seule, avec ajout en un clic à **Révision**.
- L'IA ne reçoit que la **transcription** : elle ne juge pas la prononciation. Aucun audio n'est conservé ; consentement avant envoi comme ailleurs. Les sessions sont enregistrées localement (`kind: 'voice'`, avec tuteur, scénario, durée, bilan), exportées dans la sauvegarde et séparées des conversations d'écriture.

### Étudier : vocabulaire, traduction, verbes irréguliers (v1.3)

Accessible depuis l'accueil et l'écran Révision (`#/study`).
- **Vocabulaire par l'IA** : liste de mots (traduction + exemple) selon la langue, le niveau, le thème ou un sujet libre ; les mots déjà présents dans vos cartes sont exclus ; réponse JSON validée ; vous cochez les mots à ajouter à Révision. Texte envoyé au fournisseur après consentement.
- **Traduction** : de votre langue vers la langue apprise, à partir de vos cartes de Révision (hors ligne, la carte est notée selon le résultat) ou de phrases générées par l'IA. Correction locale par comparaison de mots ; une traduction juste mais différente peut être validée manuellement.
- **Verbes irréguliers** : liste fixe rédigée à la main (70 verbes anglais, 53 néerlandais avec auxiliaire), tableau et entraînement hors ligne. **Non relue par un natif** : à vérifier dans un dictionnaire avant usage sérieux.

### Listes de vocabulaire, photos et quiz (v1.5)

- **Listes nommées** (`#/lists`) : créer, renommer, supprimer ; ajouter, modifier ou retirer des mots ; **un mot peut appartenir à plusieurs listes** (une seule carte, pas de doublon : « de rivier » et « rivier » sont reconnus comme le même mot). Supprimer une liste **ne supprime jamais les cartes**. Les listes et appartenances sont dans l'export JSON ; une sauvegarde plus ancienne (sans listes) reste importable (en mode « remplacer », elle vide aussi les listes actuelles).
- **Import par photos** : une ou plusieurs photos (appareil photo ou galerie), réduites (1600 px, JPEG) puis lues par l'IA (Gemini, OpenAI ou Anthropic ; un fournisseur « custom » n'est pas considéré comme compatible). Texte imprimé **et manuscrit** conservés ; noms avec article, **verbes à l'infinitif avec la forme conjuguée vue** (« habiter — vu : bewoonden »). Vous relisez, corrigez, décochez avant d'ajouter ; les mots douteux sont signalés « à vérifier » et décochés. Consentement détaillé **à chaque envoi** de photos ; les photos ne sont pas conservées.
- **Révision par liste** (`#/review/<liste>` ou sélecteur) en **cartes** ou en **quiz** (choix multiple à 4 options, ou réponse écrite ; sens mot → traduction ou inverse). Le quiz met aussi à jour le calendrier des cartes.
- **Génération IA** jusqu'à **200 mots** (10 à 200), par lots de 50 (plusieurs requêtes), avec destination dans une liste nouvelle ou existante ; le devoir de traduction peut aussi se limiter à une liste.

### Dialogues à rôles (v1.6, lot 1)

Écran **Dialogues** (`#/dialogues`, lien sur l'accueil) : scripts d'appel, jeux de rôle, conversations types.

- **Import** par **photos** (plusieurs pages, dans l'ordre) ou par **texte collé**. L'IA structure le document en **rôles** (autant que nécessaire : Télépro, Prospect, Gérant, Serveur… ; renommables, ajoutables, fusionnables), **titres de phase**, **répliques**, **cas** (variantes « si librairie / si boucherie… » : une réplique peut ne valoir que pour un cas), **conditions libres** (« si le prospect demande plus de précisions ») et **champs à compléter** (`[Date/Heure]`).
- **Relecture obligatoire** avant enregistrement : rien n'est sauvegardé tant que vous n'avez pas validé ; les répliques dont l'IA n'était pas sûre sont signalées « à vérifier ». On peut aussi créer un dialogue à la main et modifier un dialogue existant (rôles, cas, ordre, répliques).
- **Traduction** en anglais, néerlandais ou français (hors langue d'origine), par l'IA, par lots de 50 lignes **enregistrés un par un** : si une coupure survient, le travail déjà fait est gardé et « Reprendre la traduction » ne retraduit que les lignes manquantes. La version d'origine s'affiche en dessous de chaque ligne ; la traduction est marquée **« générée par l'IA, à relire »** jusqu'à ce que vous cliquiez « Marquer comme relue » ; chaque ligne est **corrigeable** (« Corriger la traduction »). Modifier le texte d'origine retire seulement la traduction de la ligne modifiée.
- **Lecteur** : langue affichée, **choix du cas** (ne garde que ses répliques), saisie des **champs à compléter**, **choix des rôles joués par l'IA** (les autres sont « à vous » et ne sont pas lus), lecture à voix haute de tout le dialogue ou d'une réplique. Les rôles se distinguent par la **hauteur de voix** et, **si l'appareil propose plusieurs voix** pour la variante demandée, par la voix. Avec une seule voix, seule la hauteur change.
- **Confidentialité** : le texte/les photos et les traductions sont envoyés à votre fournisseur IA après consentement (photos : consentement à chaque envoi, comme pour les listes). Un script peut contenir des noms de sociétés ou de personnes : n'envoyez que des documents que vous avez le droit de partager. Les photos ne sont pas conservées. Les dialogues sont dans l'export JSON (une sauvegarde plus ancienne, sans dialogues, reste importable).
- **Pas encore fait** (prochains lots) : jeu de rôle vocal où l'IA répond en suivant le script, répétition orale avec répliques masquées, exercices écrits, extraction du vocabulaire vers les listes.

### Premier lancement et plan du jour (v1.4)

- **Assistant de premier lancement** (`#/welcome`) : langue apprise, variante, niveau, langue maternelle, objectif quotidien. Proposé par une carte sur l'accueil (non bloquant, pas de redirection) ; aucune clé n'y est demandée.
- **Plan du jour (≈ 10 min)** sur l'accueil : réviser (ou ajouter des mots si aucune carte), un exercice d'écriture ou d'écoute (celui pas encore fait aujourd'hui, le moins récent d'abord), une prise de parole avec un tuteur. Une étape n'est cochée que si l'activité est réellement enregistrée.
- **Voix « non vérifiée »** : si le navigateur n'énumère aucune voix (cas observé sur certains Android) alors que la synthèse existe, Écriture, Écoute, Oral et l'appel tentent la lecture avec la seule langue, en le signalant. S'il existe des voix mais aucune de la bonne langue, rien n'est lu.

### Néerlandais

Réglages › Apprentissage › Langue apprise. Variantes `nl-NL` et `nl-BE` (néerlandais standard flamand, pas de dialecte), lexique `{mobile}` → mobiel/gsm, friet/frieten, spoor/perron, broodje/pistolet. Contenu local : 25 phrases, 5 dialogues, 10 mini-histoires. Les consignes IA nomment la langue et la variante. Les voix `nl-BE`/`nl-NL` dépendent de l'appareil.

## 6. Déploiement HTTPS (hébergement statique)

Copier le dossier (sans `tests/`, `package.json`, `README.md` si l'on veut) sur : GitHub Pages, Netlify, Cloudflare Pages, Vercel, S3+CloudFront, nginx… HTTPS obligatoire (service worker, micro, installation).

- Servir `manifest.webmanifest` avec le type `application/manifest+json` (la plupart des hébergeurs le font).
- Déploiement dans un sous-dossier : tous les chemins sont relatifs ; `scope` et `start_url` du manifest sont `./`.
- **À chaque mise à jour des fichiers : incrémenter `VERSION` dans `sw.js`** (et ajouter les nouveaux fichiers à `PRECACHE` ; un test vérifie que la liste est complète). Les utilisateurs voient alors « Une nouvelle version est disponible » puis la page se recharge sur la nouvelle version (pas de mélange de versions).
- En-têtes recommandés côté hébergeur : `Content-Security-Policy` (déjà en `<meta>`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- **Je n'ai pas pu héberger l'application publiquement** depuis mon environnement : aucune URL publique n'est fournie.

## 7. Sauvegarde et restauration

Réglages › Données : export JSON (préférences non sensibles, conversations, activités, vocabulaire, erreurs, listes, dialogues), import avec **validation stricte** (format, version, somme de contrôle SHA-256, schéma de chaque enregistrement, doublons, tailles), **migrations** versionnées (`MIGRATIONS` dans `backup.js`, format actuel : 1), confirmation avant remplacement, **fusion** (le plus récent gagne, préférences locales conservées) ou remplacement, et **retour arrière automatique** si l'écriture échoue. Rappel de sauvegarde configurable (désactivé s'il n'y a aucune donnée).

## 8. Tests

```bash
npm test                                   # 150 tests unitaires/intégration (node:test, aucun réseau)
python3 -m http.server 8080 &              # puis, avec Playwright installé :
node tests/e2e/smoke.mjs                   # 132 vérifications dans Chromium (API IA simulées via page.route)
npm i axe-core && node tests/e2e/a11y.mjs node_modules/axe-core/axe.min.js   # audit axe-core, 22 vues (11 écrans × clair/sombre)
```

### Résultats réels (exécutés pendant le développement)

| Exigence | Vérification | Résultat |
|---|---|---|
| 1. Aucun fournisseur configuré | unitaire + navigateur (envoi désactivé, aucun appel réseau) | ✅ |
| 2-4. Gemini / OpenAI / Anthropic « fonctionnels » | **fetch simulé** : requêtes (URL, en-têtes, corps), réponses, flux SSE, listes de modèles conformes au protocole documenté | ✅ contrat simulé — ⚠️ **non testé contre les vraies API** (pas de clé) |
| 5. Principal indisponible | 503 → 3 essais (délais calculés) → bascule ; aussi dans Chromium | ✅ |
| 6. Secours indisponible | erreur finale, erreur d'origine jointe, 2 essais | ✅ |
| 7. Clé invalide | `auth` sans retry ni bascule ; clé absente des messages (aussi dans le navigateur) | ✅ |
| 8. Import JSON corrompu | vide, tronqué, mauvais format, somme de contrôle, version trop récente, enregistrements invalides, échec d'écriture avec restauration ; refus affiché dans Chromium | ✅ |
| 9. Mode hors ligne | Chromium hors ligne : rechargement depuis le cache, écoute locale, écran d'écriture, erreur réseau claire pour l'IA | ✅ |
| 10. Reconnaissance vocale indisponible | Chromium sans `SpeechRecognition` : message clair, phrase modèle disponible ; + cas « présente » simulé | ✅ |
| Autres | préférences (validation/assainissement), migrations, SSE fragmenté, timeouts/annulation/flux interrompu, anti double soumission, SM-2, série, lexique par accent, i18n complet, précache SW complet, aucune clé/`innerHTML`/modèle en dur dans le code | ✅ |
| Accessibilité | axe-core (WCAG 2.1 A/AA + bonnes pratiques) : 0 violation sur 6 écrans × clair/sombre ; clavier : lien d'évitement, focus sur le titre après navigation | ✅ (outil automatique : ne remplace pas un test avec lecteur d'écran) |

Des bugs réels trouvés et corrigés grâce à ces tests : lecture de flux muet non interruptible, bouton « Vérifier » bloqué, rechargement parasite au premier chargement (service worker), texte perdu après refus de consentement, rendus d'écrans concurrents qui s'écrasaient, contraste des liens en mode sombre.

### Tester sur mobile
1. Déployer en HTTPS (ou tunnel HTTPS), ouvrir sur le téléphone, *Ajouter à l'écran d'accueil*.
2. Réglages › Voix : vérifier la voix annoncée pour chaque accent ; Écoute : lecture, vitesse, réécoute.
3. Oral : autoriser le micro, enregistrer, vérifier la transcription (Chrome Android / Safari iOS).
4. Mode avion : relancer l'app installée ; l'écoute doit fonctionner, l'écriture afficher une erreur réseau claire.
5. Lecteur d'écran (TalkBack / VoiceOver) : parcourir la navigation, un exercice et une conversation.

## 9. Limites connues

- Pas testé avec de vraies clés ni contre les vraies API ; le streaming et les erreurs ont été vérifiés sur des réponses simulées. Les noms de modèles, quotas et comportements des API peuvent changer.
- Analyse audio par IA : seul le chemin Gemini existe ; **non testé** avec un vrai fichier audio. Les évaluations IA sont approximatives.
- Voix de synthèse et reconnaissance vocale : dépendent du système/navigateur ; sur Firefox pas de reconnaissance ; sur Chrome/Safari elle peut nécessiter Internet (donc indisponible hors ligne). Les accents `en-AU`/`en-GB` n'ont souvent pas de voix dédiée.
- Safari/iOS et Firefox n'ont pas été testés. Chromium uniquement.
- Une clé dans le navigateur reste exposée (voir § 4). Pas de backend fourni.
- Appels directs depuis le navigateur : dépendent du CORS du fournisseur (OpenAI, Gemini et Anthropic l'autorisent à ce jour avec les en-têtes utilisés ; un fournisseur personnalisé doit l'autoriser).
- Le stockage du navigateur peut être purgé (surtout iOS) : exportez régulièrement ; un bouton demande le stockage persistant.
- Interface en anglais : partielle (repli sur le français). Contenu local : 40 exercices par langue (25 phrases, 5 dialogues, 10 mini-histoires) ; contenu néerlandais écrit sans relecture par un natif ; l'IA peut en générer d'autres.
- Appel vocal : testé uniquement avec une fausse reconnaissance/synthèse et une IA simulée dans Chromium ; qualité réelle de la reconnaissance du néerlandais, latence, écho et rendu visuel de l'avatar sur mobile non vérifiés. L'audit axe couvre l'écran de préparation, pas l'écran d'appel en cours.
- Étudier : la génération IA n'a été testée qu'avec des réponses simulées (qualité réelle des mots/traductions non vérifiée) ; l'audit axe ne couvre que l'onglet Vocabulaire par défaut.
- Photos : testées avec une image minimale et une IA simulée ; la lecture réelle d'une page manuscrite (comme celle de votre cahier) n'est pas vérifiée et dépendra du modèle. Les formats HEIC ne sont lisibles que si le navigateur sait les décoder. L'audit axe couvre l'aperçu des listes, pas l'écran photo, le détail d'une liste ni le quiz.
- Dialogues : import, traduction et lecture testés avec une IA et une synthèse vocale **simulées** (Chromium) ; la lecture réelle d'une photo de script, la qualité des traductions (vocabulaire commercial en particulier) et la distinction réelle des voix sur votre téléphone ne sont pas vérifiées. Seules les langues français, anglais et néerlandais sont gérées pour les dialogues. L'audit axe couvre bibliothèque, import, relecture, lecteur et correction ; pas la lecture en cours.
- Pas de tests de charge, de revue de sécurité externe ni d'audit manuel d'accessibilité.
