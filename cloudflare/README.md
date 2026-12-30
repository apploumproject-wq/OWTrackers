# Cloudflare foundation

This directory contains the first isolated Cloudflare deployment foundation.

- `worker/index.ts`: health/readiness, server-side authentication and session API, user administration, role-scoped data bootstrap, typed workflow endpoints, guarded business-data mutations, and resumable migration import/finalize/rollback routes.
- `schema/0001_initial.sql`: D1 baseline for server-side identities, sessions and a loss-minimizing JSON record store.
- `wrangler.toml.example`: configuration template. Do not commit real account IDs, tokens or secrets.

## Local preparation

1. Install dependencies from the repository root.
2. Copy this example to `cloudflare/wrangler.toml` only after creating the dedicated OWTrackers D1 database.
3. Replace the D1 database ID locally; never commit credentials or API tokens.
4. Apply the schema to a test database before any production database.
5. Verify `/api/health` and `/api/ready` before adding authenticated routes.

This foundation is not yet a production application. The Worker now includes authentication/session routes, user administration, role-scoped data bootstrap, typed workflow endpoints, guarded mutations for shared reference/configuration collections, supervisor/planning permission controls, and resumable migration import/finalize/rollback routes. Automated unit, route and local D1 integration coverage exists; validation against a real remote D1 database and the main React auth/data cutover remain outstanding. Do not treat the current branch as production-ready.

## Authentication API foundation

The Worker currently exposes these server-side routes:

- `GET /api/auth/status` — indicates whether the primary administrator has been initialized.
- `POST /api/auth/setup` — creates the one and only primary administrator.
- `POST /api/auth/login` — accepts `{ "identifier", "password" }`; username, matricule or email are supported.
- `GET /api/auth/me` — returns the authenticated user's public profile.
- `POST /api/auth/logout` — revokes the current session.

### Required first-admin protection

Before deploying the Worker, generate a long random setup secret and store it as a Worker secret named `SETUP_SECRET` (never as a plain variable, frontend setting or GitHub file). The first-admin endpoint requires the `x-owtrackers-setup-key` header to match this secret. Do not expose this secret in React code or commit it. The UI integration must collect it only for the one-time initial setup and send it directly to the API. The secret must not be stored in localStorage, sessionStorage, browser cookies, or the user's profile.

For example, generate a secret locally with a password manager or a cryptographically secure generator, then set it with Wrangler from the `cloudflare` directory:
```sh
npx wrangler secret put SETUP_SECRET
```

### Security model

- New passwords use PBKDF2-HMAC-SHA-256 on the Worker; password hashes are never sent to the browser. The Worker can verify the existing local SHA-256-salted format during a controlled account import and immediately replace it with PBKDF2 after a successful login.
- Sessions use random opaque tokens; only SHA-256 token digests are stored in D1.
- Session cookies are HttpOnly, Secure, SameSite=Lax, Path=/ and have a bounded lifetime.
- Login failures are throttled by a hashed identifier/IP key.
- The setup route requires the one-time secret and the D1 unique constraint also prevents a second primary administrator.
- Mutating requests require the expected Origin. Configure `APP_ORIGIN` to the exact production origin when deploying.
- Route the API through the same site origin (for example a Pages Function/service binding or a Worker route on the app hostname). Do not rely on third-party cookies across unrelated hostnames.

### Client React — couche de transport préparée

`src/services/cloudflareAuthService.ts` fournit un client TypeScript same-origin pour les routes de statut, connexion, session courante, déconnexion et initialisation. Il est utilisé uniquement par le panneau de migration administrateur, pas comme connexion principale de l’application. Il utilise le cookie HttpOnly géré par le Worker (`credentials: 'same-origin'`) et ne copie jamais le jeton de session dans `localStorage` ou `sessionStorage`.

Le secret d'initialisation est transmis uniquement dans l'en-tête de la requête initiale ; il n'est ni conservé ni inclus dans les variables Vite. Le client est utilisé par le panneau de migration séparé dans les paramètres administrateur, mais pas par les écrans de connexion principaux. Le stockage métier et les autorisations API ne sont pas encore migrés, donc cette session Cloudflare ne doit pas être confondue avec la session principale de l'application.

**Important:** the separate migration panel uses these routes, but the main React login screens do not. The rest of the app still reads and writes business data through localStorage. Do not deploy this as a completed multi-user production app or create live user accounts until the remaining API authorization and data migration phases are complete.

## API de gestion des utilisateurs (première étape)

Ces routes sont réservées à un compte administrateur authentifié :

- `GET /api/users` : liste les utilisateurs actifs, désactivés et archivés avec leurs champs de profil. Les empreintes de mot de passe ne sont jamais renvoyées.
- `POST /api/users` : crée un compte. Champs principaux : `username`, `fullName`, `role`, `password`; `matricule`, `email` et `profile` sont facultatifs. Les rôles autorisés sont strictement `admin`, `manager`, `supervisor` et `employee`. Le mot de passe doit contenir au moins 12 caractères.
- `POST /api/users/update` : modifie un compte existant à partir de `userId`, avec les champs facultatifs `username`, `matricule`, `email`, `fullName`, `role`, `accountStatus`, `password` et `profile`. Les états autorisés sont `actif`, `desactive` et `archive`. Le compte administrateur principal ne peut être ni rétrogradé ni désactivé/archivé. Un changement de mot de passe ou la désactivation/archivage révoque toutes les sessions existantes.

La création du compte et son entrée d'audit sont écrites ensemble dans D1. Les identifiants sont contrôlés de manière croisée entre nom d'utilisateur, matricule et e-mail afin d'éviter toute ambiguïté à la connexion.

**Limite actuelle :** les opérations de suppression définitive ne sont volontairement pas exposées ; la modification, désactivation/réactivation, archivage et réinitialisation du mot de passe sont disponibles côté API, mais ne sont pas encore reliés à l'interface React. La gestion locale React n'est pas encore reliée à cette API. Ne pas considérer cette étape comme une bascule de production.

`src/services/cloudflareMigrationService.ts` fournit le parcours client de prévisualisation, préparation, reprise, envoi séquentiel des lots, finalisation et rollback. Il reconstruit les lots à partir du mapping utilisateur conservé dans D1 : après une interruption, il ne dépend donc pas d’une nouvelle prévisualisation qui pourrait classer les comptes nouvellement importés comme déjà existants. Les confirmations de l’administrateur principal et du rollback sont obligatoires côté client.

La route `/api/migration/preview` est réservée à un administrateur connecté. Elle valide la structure du fichier sans écrire dans D1 et retourne une empreinte SHA-256. Le plan de rapprochement compare les identifiants source aux comptes déjà présents dans D1 : correspondance par identifiant unique, détection des collisions et signalement des nouveaux comptes. Le compte administrateur principal Cloudflare n'est jamais remplacé automatiquement ; sa correspondance exige une confirmation explicite. Les comptes existants conservent leurs identifiants et mots de passe Cloudflare ; les nouveaux comptes pourront conserver leur ancien hash local pour mise à niveau PBKDF2 à la première connexion, ou exiger une réinitialisation si le hash est absent/invalide. La réponse indique `readyForImport`, qui reste faux tant que des conflits ou la confirmation de l'administrateur principal subsistent.

Le Worker expose maintenant les routes administrateur `POST /api/migration/prepare`, `GET /api/migration/state`, `POST /api/migration/chunk`, `POST /api/migration/finalize` et `POST /api/migration/rollback`. La préparation acquiert le verrou et persiste le manifeste/mapping ; les lots sont INSERT-only avec reçus idempotents ; la finalisation vérifie tous les reçus ; le rollback vérifie l’état exact des lignes et les références survivantes avant toute suppression. Les routes sont couvertes par des tests unitaires et HTTP mockés ; le SQL de rollback est aussi exécuté sur SQLite pour vérifier l’atomicité et le refus des lignes modifiées/références survivantes. Une validation sur une vraie base D1 reste nécessaire.

`cloudflare/worker/migration-remap.ts` ajoute une transformation pure et déterministe qui accepte une table source→destination. Elle remappe les identifiants de comptes et les références connues (superviseurs, équipes, horaires, demandes de sortie, qualité, corrections, congés et traces, objectifs individuels, affectations de projets, auteurs de versions de formulaire, accès planning et clés de stockage par utilisateur). Les IDs des enregistrements métier sont conservés. Une équipe sans superviseur conserve sa référence vide ; toute référence utilisateur non vide mais non résolue, les structures invalides, les correspondances plusieurs-vers-un et les collisions de clés bloquent le résultat ; les permissions superviseur globales ne sont pas traitées comme des IDs. La route `POST /api/migration/preview` exécute désormais ce remappage en mode diagnostic et retourne uniquement son statut, son nombre de comptes concernés et ses anomalies — jamais les données transformées ni les hashes. Le mapping du compte administrateur principal est utilisé comme candidat de diagnostic uniquement et reste explicitement à confirmer. La prévisualisation n'effectue aucune écriture et `readyForImport` reste faux tant que la confirmation et les autres contrôles ne sont pas satisfaits.



Le schéma `0004_migration_import_resume.sql` prépare les métadonnées d'un import reprenable : empreinte source unique, mapping confirmé, manifeste et reçus idempotents par lot. Il ne stocke pas le fichier source ni les données métier. Le protocole et les étapes restantes sont décrits dans `docs/MIGRATION_IMPORT_PROTOCOL.md`. Les routes d’import sont implémentées, mais aucune importation réelle ni aucun déploiement n’a été effectué.
`cloudflare/worker/migration-relations.ts` complète ce contrôle par une vérification en lecture seule des références entre comptes, équipes, sociétés, tâches, plannings, sorties, activités, contrôles qualité, corrections, congés, objectifs, projets, versions de formulaires et affectations société/tâches. Les références manquantes ou inconnues sont remontées dans `relationshipReport` et bloquent également `readyForImport`. Les champs facultatifs vides restent acceptés ; aucun identifiant métier n'est modifié.

## API de données — bootstrap en lecture seule

Le Worker expose maintenant `GET /api/data/bootstrap` pour préparer la lecture centralisée depuis D1. Cette route :

- exige une session HttpOnly valide et un compte actif ;
- ne prend aucun nom de collection fourni par le navigateur ;
- lit uniquement une liste fixe de collections métier ;
- applique les filtres de rôle, équipe, projet, propriétaire et accès planning côté Worker ;
- ne renvoie jamais les hashes de mot de passe, les sessions ou les journaux de sécurité ;
- refuse les jeux de données dépassant 5 000 enregistrements ou une réponse de 8 Mio, au lieu de renvoyer un résultat partiel.

Les références communes (sociétés, tâches, temps de référence et critères) sont lisibles par les rôles concernés. Les données individuelles sont filtrées par propriétaire ; les projets par affectation ; les données qualité des superviseurs par projets accessibles. Les managers conservent le périmètre multi-équipes actuel. Les journaux historiques restent réservés à l'administrateur ; les compteurs journaliers du planning ne sont renvoyés qu'aux comptes disposant explicitement de l'accès planning. La configuration commune des pauses est partagée car les postes employés en ont besoin pour appliquer les durées autorisées. Les collections inconnues sont refusées par défaut.

`src/services/cloudflareDataService.ts` fournit le client TypeScript pour le bootstrap, les comptes, les permissions, les mutations génériques et les opérations métier typées. Il valide les réponses et traite explicitement les sessions expirées. Il reste toutefois non connecté au flux principal de `App.tsx`.

Le bootstrap reste strictement en lecture seule. Les écritures sont exposées séparément : les mutations génériques sont limitées aux collections de référence/configuration autorisées, avec contrôles de rôle, validation des références, concurrence optimiste, audit et verrou de migration ; les opérations sur les données individuelles passent par des routes métier dédiées qui vérifient le rôle, les permissions et le périmètre du compte. Les tests couvrent ces règles, mais le frontend continue d'utiliser `localStorage` tant que le basculement n'a pas été réalisé.

## API de permissions (préparation)

Toutes ces routes utilisent la session HttpOnly OWTrackers et vérifient l'origine de la requête. Les changements de configuration sont réservés au rôle `admin`.

- `GET /api/access/me` : renvoie les permissions effectives du compte connecté et son accès au planning.
- `GET /api/access/supervisor-permissions` : renvoie les options configurables et celles activées (admin uniquement).
- `POST /api/access/supervisor-permissions` : remplace la liste des permissions configurables des superviseurs. Corps JSON : `{"permissions":["manage:quality"]}` (admin uniquement).
- `GET /api/access/planning` : liste les comptes actifs et leur accès au planning (admin uniquement).
- `POST /api/access/planning` : modifie l'accès d'un compte. Corps JSON : `{"userId":"...","enabled":true}` (admin uniquement).

Les écritures de permissions et d'accès planning sont regroupées avec leur entrée d'audit dans un batch D1. Les permissions de base des rôles sont calculées côté Worker ; les permissions configurables du superviseur sont limitées à la liste autorisée par le code. Les contrôles de permissions sont également appliqués dans les routes métier concernées (sorties, congés, qualité, corrections, planning et opérations de compte). Les permissions configurables ne peuvent pas être accordées par simple modification côté navigateur.


## Panneau de migration et routage same-origin

Le panneau `src/components/management/CloudflareMigrationPanel.tsx` est intégré aux paramètres administrateur. Il permet d’initialiser le premier administrateur Cloudflare (avec le secret temporaire), de se connecter, de sélectionner une sauvegarde, de demander la prévisualisation, puis de lancer/reprendre l’import ou de demander un rollback confirmé. Le panneau n’effectue pas le cutover de l’application : `App.tsx` continue d’utiliser le stockage local.

`functions/api/[[path]].ts` est un proxy Cloudflare Pages same-origin. Pour le projet Pages, utiliser la racine du dépôt, la commande de build `npm run build` et le répertoire de sortie `dist` ; Pages détecte automatiquement le dossier `functions/`. Dans les paramètres Pages du projet OWTrackers, configurer un Service Binding nommé `API_WORKER` pointant vers le Worker `owtrackers-api`. Le proxy transmet la requête originale (Origin et cookie inclus) et la réponse du Worker (dont `Set-Cookie`). Sans ce binding, il répond 503 et n’essaie pas d’appeler un autre hôte. Le Worker et Pages doivent être déployés sur le même compte Cloudflare dédié à OWTrackers ; ne pas utiliser le compte du projet TLMail.

## Limites avant production

- La CI applique le schéma et exécute les tests Worker et le parcours de migration sur D1 local via Wrangler. Une validation sur une vraie base D1 distante et le proxy Pages déployé reste nécessaire.
- Le bootstrap `/api/data/bootstrap` reste en lecture seule ; les écritures passent par les routes dédiées et leurs contrôles serveur.
- La connexion principale de `App.tsx` et les lectures/écritures métier restent locales : le cutover React complet n'est pas encore réalisé.
- Le panneau de migration est prêt côté code, mais il ne fonctionnera qu’après le Worker, D1, le secret `SETUP_SECRET`, le paramètre `APP_ORIGIN` et le Service Binding Pages.
- Aucun compte/ressource Cloudflare distant, secret de production, déploiement ou changement de données de production n’a été créé ou effectué dans cette phase. Le fichier wrangler.test.toml contient uniquement un secret local CI sans valeur de production.
