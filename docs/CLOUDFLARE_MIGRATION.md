# OWTrackers — plan de migration Cloudflare

## Objectif

Rendre OWTrackers accessible depuis plusieurs ordinateurs et lieux avec une base de données partagée, sans perdre les fonctions métier ni les données existantes.

## État de départ vérifié

- Frontend React 19 + TypeScript + Vite.
- Le build est actuellement configuré pour GitHub Pages avec `base: '/OWTrackers/'` dans `vite.config.ts`.
- Le workflow `.github/workflows/deploy.yml` publie actuellement sur GitHub Pages.
- La persistance métier est concentrée dans `src/services/storageService.ts` (environ 153 Ko) et utilise `window.localStorage`.
- Les données couvrent notamment les comptes, équipes, sociétés clientes, tâches, plannings, présence, activités, objectifs, contrôles qualité, corrections, audits, projets, formulaires, congés et autorisations de sortie.
- L'authentification et la vérification des mots de passe sont actuellement effectuées dans le navigateur. Le format de hash actuel est un SHA-256 salé, et ne doit pas être conservé comme mécanisme de production.
- `src/core/types.ts` indique déjà une cible backend sécurisé.

## Conception de l'API de données

Le mapping des clés locales vers les collections D1, les règles de périmètre par rôle, le contrat API envisagé et les garde-fous de synchronisation sont documentés dans [docs/DATA_API_DESIGN.md](./DATA_API_DESIGN.md). Cette conception est préparatoire : aucune route de données métier n'est encore activée et aucune donnée locale n'est importée.

## Architecture cible

- **Cloudflare Pages** : distribution du frontend React/Vite.
- **Cloudflare Workers** : API HTTPS, authentification, sessions, validation, autorisations et règles métier.
- **Cloudflare D1** : base SQLite centralisée.
- **GitHub** : code source, historique et déploiement continu.

Aucun secret, mot de passe ou clé privée ne doit être intégré au frontend ou commité dans Git.

## Principes non négociables

1. Ne pas supprimer ni vider les clés `localStorage` existantes pendant la migration.
2. Ne pas remplacer le stockage local par une API tant que les opérations équivalentes ne sont pas couvertes.
3. Prévoir un export/sauvegarde JSON des données locales avant toute importation.
4. Importer les données en conservant les identifiants et relations existants, avec détection des doublons et rapport d'import.
5. Le premier administrateur doit être créé une seule fois côté serveur, de manière atomique. Les administrateurs pourront ensuite gérer les autres comptes selon les rôles existants.
6. Les mots de passe seront hachés et vérifiés côté Worker avec un mécanisme lent (PBKDF2 via Web Crypto ou équivalent compatible Workers). Les anciens hashes ne seront acceptés que dans une procédure de migration contrôlée, puis remplacés après authentification.
7. Les sessions seront gérées côté serveur avec cookies HttpOnly, Secure et SameSite, expiration et révocation.
8. Toutes les permissions et tous les contrôles d'accès doivent être vérifiés côté API, jamais seulement dans React.
9. Les activités de présence et de traitement doivent être écrites de façon cohérente et résistante aux doubles soumissions.
10. Garder la possibilité de revenir à la version actuelle tant que la migration n'est pas validée.

## Sauvegarde locale — première brique

Le module `src/services/localMigrationBackup.ts` fournit maintenant une base d'export local :

- Liste blanche explicite des clés métier OWTrackers, y compris les clés par utilisateur pour les états de présence et les activités.
- Exclusion de la session active et des préférences de thème propres au navigateur.
- Conservation des hashes de mots de passe existants pour permettre une migration sans réinitialisation générale ; le fichier de sauvegarde est donc sensible et doit être protégé.
- Validation du format et rejet des clés inconnues avant un futur import.
- Téléchargement JSON local uniquement : aucune donnée n'est envoyée au serveur par ce module.
- L'interface affiche le nombre de rubriques et d'enregistrements inclus dans le fichier.
- Un écran de prévisualisation accepte une sauvegarde JSON locale (limite 50 Mo) et vérifie la version, les métadonnées, la liste blanche, les types de rubriques, les IDs en double, l'administrateur principal et plusieurs relations entre comptes, équipes, sociétés et tâches.
- Les anomalies bloquantes et avertissements sont présentés séparément. La validation est strictement en lecture seule.

L'export, la validation locale et le panneau CloudflareMigrationPanel sont disponibles dans l'espace administrateur. Le panneau dispose maintenant du parcours de prévisualisation, préparation, import par lots, reprise, finalisation et rollback confirmé. Ce parcours a été exécuté par la CI sur D1 local ; il n'a pas encore été utilisé sur une base distante ni sur une sauvegarde réelle de production.

## Prévalidation côté Worker

Le Worker expose `POST /api/migration/preview`, réservé à une session administrateur et à une requête JSON de même origine. Le corps est limité à 50 Mio et les clés de sauvegarde sont contrôlées par liste blanche. Le serveur vérifie les types des principales rubriques, les identifiants des collections, le nombre d'administrateurs principaux et la cohérence du compteur d'enregistrements. Il retourne une empreinte SHA-256 de la sauvegarde pour identifier exactement le fichier contrôlé.

Cette route reste strictement en lecture seule : elle ne crée aucune ligne D1, ne modifie aucun compte et ne journalise aucune empreinte de mot de passe. Elle est suivie de routes distinctes réservées à l'administrateur : `/api/migration/prepare`, `/api/migration/state`, `/api/migration/chunk`, `/api/migration/finalize` et `/api/migration/rollback`. La préparation conserve seulement un manifeste et les correspondances, jamais le fichier de sauvegarde. Les lots sont idempotents, la finalisation vérifie tous les reçus, et le rollback vérifie les lignes avant toute suppression. Le parcours est testé sur D1 local ; aucun import distant ni déploiement n'a été effectué.

## Étapes

### Phase 1 — Fondation (branche actuelle)
- Ajouter la configuration Cloudflare sans toucher à la branche `main`.
- Préparer le schéma D1 et le squelette Worker.
- Ajouter une route de santé et des tests de base.
- Vérifier que le frontend peut être construit à la racine d'un domaine Cloudflare tout en conservant le chemin GitHub Pages actuel.

### Phase 2 — API et sécurité
- [x] Fondation authentification, initialisation du premier administrateur, sessions et profil.
- [x] Import local contrôlé, réconcilié, reprenable et annulable sur D1 local (pas encore sur D1 distant).
- [x] Gestion centralisée initiale des utilisateurs, rôles, équipes et permissions.
- [x] Validation serveur et journal d'audit pour les routes couvertes.
- [x] Première API de mutations globales avec versions attendues, validateurs de payload, reçus idempotents et gardes de références D1.
- [ ] Mutations des workflows employé et des domaines métier restants.

### Phase 3 — Migration fonctionnelle par domaines
- Référentiels : sociétés, tâches, temps de référence, objectifs.
- Présence, minuteries et activités.
- Projets, formulaires et réponses.
- Qualité, corrections, congés, sorties et plannings.
- Rapports et exports.

Chaque domaine sera migré et testé avant de passer au suivant.

### Phase 4 — Import et bascule
- Export local depuis chaque navigateur/poste qui détient des données utiles.
- Prévisualisation, sauvegarde et import contrôlé.
- Comparaison des volumes et contrôles d'intégrité.
- Tests simultanés avec plusieurs comptes et ordinateurs.
- Bascule seulement après validation explicite des tests.

## Préparation de l'import — règles établies

L'inventaire du modèle TypeScript et de `storageService` confirme que l'export doit être traité par groupes, et non comme un tableau uniforme :

- **Comptes** (`owtrackers_accounts_v2`) : collection spéciale. Les identifiants, rôles, statuts, matricules, relations d'équipe/superviseur et profils doivent être conservés. Les hashes SHA-256 salés historiques sont compatibles avec la vérification de migration du Worker, puis doivent être remplacés par PBKDF2 après une connexion valide.
- **Horaires** (`owtrackers_schedules_v2`) : contrairement aux collections avec `id`, les objets locaux `EmployeeScheduleConfig` sont indexés par `userId`. L'import utilise le `userId` remappé comme `record_id` et propriétaire D1 ; il ne fabrique pas de champ `id`. Le `teamId` est une relation facultative et peut être vide si l'employé n'est pas affecté à une équipe.
- **Collections métier avec identifiant** : équipes, sociétés, tâches, temps de référence, objectifs, critères qualité, contrôles qualité, demandes de correction, projets, formulaires, congés, sorties, plannings et journaux. L'import doit vérifier l'unicité des IDs dans chaque collection et conserver les champs non encore exploités par l'API.
- **Collections indexées par utilisateur** (`owtrackers_shift_v2_*`, `owtrackers_activities_v3_*`) : la clé suffixée donne l'utilisateur propriétaire. Chaque référence utilisateur doit correspondre à un compte importé ou faire l'objet d'un rejet explicite.
- **Objets de configuration** (`owtrackers_admin_config_v1`, `owtrackers_company_task_map_v1`, `owtrackers_planning_day_counts_v1`) : ne pas les aplatir arbitrairement. Les conserver comme documents JSON stables et vérifier leurs références aux sociétés, tâches et utilisateurs.
- **Permissions superviseur et accès planning** : conserver d'abord les valeurs exactes, puis les convertir vers les tables dédiées D1 avec un contrôle d'équivalence. Une liste vide ou une configuration explicitement désactivée ne doit pas être remplacée silencieusement par les valeurs par défaut.

### Contrôle particulier du premier administrateur

Le Worker peut créer un administrateur initial avant l'import, alors que la sauvegarde locale contient déjà un compte administrateur principal. Il faut donc une étape de rapprochement explicite et idempotente : comparer les identifiants normalisés, vérifier qu'il n'existe qu'un seul administrateur principal, et définir une correspondance stable entre l'identifiant local et l'identifiant serveur. Aucun compte ne doit être écrasé, rétrogradé ou dupliqué automatiquement pour contourner l'index unique D1. Le hash du compte local ne doit jamais être exposé dans un rapport utilisateur ou un journal.

### Séquence d'import exigée

1. Lire et valider le fichier localement : version, taille, clés autorisées, types, IDs, doublons et relations.
2. Afficher un rapport de prévisualisation avec les volumes, avertissements et rejets, sans écrire dans D1.
3. Créer un lot d'import identifiable et idempotent côté serveur.
4. Importer d'abord les comptes et les références, puis les collections métier par lots bornés.
5. Contrôler les comptes, volumes et relations après écriture ; conserver un rapport final.
6. Ne jamais supprimer le stockage local. Ne basculer le frontend vers l'API qu'après tests fonctionnels sur plusieurs comptes.

Les endpoints d'import devront être réservés à l'administrateur, vérifier l'origine, borner la taille des requêtes et les lots, valider les noms de collections par liste blanche, et ne fournir aucune route de lecture globale à tous les utilisateurs connectés.

## Déploiement Cloudflare

Le nom du compte Cloudflare, le nom de projet Pages, le nom de base D1 et les éventuels domaines seront configurés après vérification du compte destiné à OWTrackers. Ne pas réutiliser automatiquement les ressources d'un autre projet.

Les quotas gratuits doivent être vérifiés au moment du déploiement. Le coût nul est un objectif sous réserve de rester dans les limites du plan gratuit.

## État

- [x] Dépôt et architecture actuelle inspectés.
- [x] Branche de travail créée : `cloudflare-migration-foundation`.
- [x] Schéma D1 initial.
- [x] Worker API initial et routes de santé.
- [x] Authentification serveur de base : initialisation protégée, login, session HttpOnly, logout, limitation des tentatives.
- [x] Migration progressive des anciens hashes SHA-256 vers PBKDF2 après une connexion réussie (une fois les comptes importés).
- [x] API d'administration pour lister, créer et mettre à jour les comptes ; import initial des comptes existants encore à réaliser.
- [x] Vérification TypeScript du Worker et build frontend par GitHub Actions sur les derniers commits de la branche.
- [x] Première version du validateur local et de la prévisualisation (métadonnées, types, IDs, doublons, relations principales).
- [ ] Import D1 par lots, idempotent et réservé à l'administrateur.
- [ ] Tests automatisés dédiés aux règles d'accès, à l'authentification et aux migrations.
- [ ] Migration des domaines métier.
- [x] Export JSON local intégré à l'interface administrateur.
