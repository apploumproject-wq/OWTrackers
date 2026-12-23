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

Ce module est une brique technique et n'est pas encore relié à un bouton dans l'interface. L'export réel devra être déclenché depuis l'espace administrateur, puis comparé à un inventaire avant tout import.

## Étapes

### Phase 1 — Fondation (branche actuelle)
- Ajouter la configuration Cloudflare sans toucher à la branche `main`.
- Préparer le schéma D1 et le squelette Worker.
- Ajouter une route de santé et des tests de base.
- Vérifier que le frontend peut être construit à la racine d'un domaine Cloudflare tout en conservant le chemin GitHub Pages actuel.

### Phase 2 — API et sécurité
- [x] Fondation authentification, initialisation du premier administrateur, sessions et profil.
- Import sécurisé des comptes locaux, puis gestion centralisée des utilisateurs, rôles et équipes.
- Gestion centralisée des utilisateurs, rôles, équipes et permissions.
- Validation serveur et journal d'audit.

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
- [ ] Tests automatisés dédiés aux règles d'accès, à l'authentification et aux migrations.
- [ ] Migration des domaines métier.
