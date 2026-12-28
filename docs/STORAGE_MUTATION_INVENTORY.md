# Inventaire des mutations de storageService

Cet inventaire est dérivé de `src/services/storageService.ts` sur la branche `cloudflare-migration-foundation`. Il sert à préparer le cutover vers D1 ; il ne déclenche aucune écriture distante, ne modifie pas le comportement de l’application et ne supprime aucune donnée locale.

## État de la couverture serveur

| Domaine | Collections / tables | Couverture Worker actuelle | Travail restant |
|---|---|---|---|
| Référentiels globaux | `companies`, `tasks`, `company_task_map`, `teams`, `reference_times`, `objectives`, `quality_criteria`, `form_templates`, `projects`, `admin_config` | `POST /api/data/mutations` admin/manager, create/update/delete, contrôle de version, audit serveur, transaction D1 | Validation de forme/champs, reçus idempotents operationId et gardes D1 de références croisées ajoutés pour sociétés, tâches, équipes, objectifs et projets ; compléter les cas métier restants |
| Comptes | table `users` | `POST /api/users`, `/api/users/update` et `/api/users/import` ; reçus idempotents ; horaires et affectations projet atomiques ; import en lots de 10 | Branchement de l'écran Excel au transport Cloudflare ; vérification du périmètre métier complet |
| Permissions superviseur | table `supervisor_permissions` | Route dédiée admin | Vérifier l'équivalence exacte avec le modèle local et l'interface |
| Accès planning | table `planning_access` | Route dédiée admin | Vérifier l'équivalence et les changements multi-postes |
| Horaires | `app_records/schedules` | Création/mise à jour/suppression atomique via les routes de compte ; propriétaire dérivé du compte cible validé | Route autonome `saveEmployeeSchedule` (les affectations projet sont synchronisées par les routes de compte) |
| Sorties | `app_records/outing_requests` | `/api/outing-requests` crée une demande idempotente ; `/api/outing-requests/review` autorise/refuse avec droits et audit ; `/api/shift/start-outing` vérifie la demande avant le timer | Branchement de l'interface et affichage des décisions |
| Présence / minuteries | `app_records/shift_states` | `/api/shift/transition`, `/start-treatment`, `/start-pause`, `/start-outing`, `/update-active` et `/complete` sont idempotents ; les snapshots sont produits/validés côté Worker et l'état, l'activité, le contrôle qualité et les métriques sont écrits atomiquement | Branchement de l'interface employé ; reprise réseau et vérification métier de bout en bout |
| Activités | `app_records/activities` | `/api/shift/complete` crée l'activité depuis le timer serveur, avec propriétaire de session et reçu idempotent | Consultation/filtrage, corrections permises et reprise réseau côté interface |
| Qualité | `app_records/quality_records` | La fin d'un traitement crée son contrôle `en_attente` ; `/api/quality-controls/review` valide/refuse le contrôle et met à jour l'activité dans une transaction auditée | Branchement de l'interface et tests des périmètres superviseur/critères complexes |
| Corrections | `app_records/correction_requests` | `/api/correction-requests` crée une demande depuis une activité appartenant à l'employé ; `/api/correction-requests/review` traite la décision avec droits, périmètre et audit | Branchement de l'interface et éventuelle réouverture du dossier d'activité |
| Congés | `app_records/leaves` | `/api/leaves` crée une demande ; `/api/leaves/update` modifie/valide/refuse avec contrôle de chevauchement, historique, audit et reçus idempotents | Branchement de l'interface et éventuelle demande de congé autonome côté employé |
| Planning manuel | `app_records/planning_manual_rows`, `planning_day_counts` | Lecture bootstrap/import seulement | Écriture atomique des lignes et compteurs dérivés |
| Audit | table `audit_logs` | Événements serveur sur routes couvertes ; historique local importé séparément | Tous les événements métier doivent être générés côté Worker, jamais fournis librement par React |

La mutation générique actuelle est volontairement limitée aux dix collections globales listées plus haut. Elle n'autorise ni les collections employé, ni les tables de sécurité. Les écritures de données métier ne sont pas encore raccordées à `App.tsx`.

## Méthodes et effets observés

### Comptes, équipes et référentiels

- `initializePrimaryAdmin` : crée le premier compte et l'audit local ; à remplacer par l'initialisation serveur dédiée.
- `createManagedUser` : `/api/users` crée compte + horaire + affectations projet dans une transaction idempotente. Admin peut créer tous les rôles ; manager seulement employee/supervisor. Le GET de liste reste admin-only.
- `importEmployeesFromExcel` : le backend `/api/users/import` valide les lignes, crée comptes/horaires/projets dans des lots atomiques de 10 maximum, retourne les rejets et les mots de passe provisoires ; `cloudflareDataService.importUsers` découpe et rejoue les lots. L'écran Excel doit encore appeler ce transport.
- `updateManagedUser` : `/api/users/update` met à jour compte, horaire et affectations projet dans une transaction avec contrôle de version et reçu idempotent ; manager peut modifier seulement employee/supervisor ; l'horaire est supprimé si le rôle quitte ces catégories.
- `setEmployeeAccountStatus` : couvert par `/api/users/update`, qui met à jour le statut et révoque les sessions dans la transaction.
- `saveEmployeeSchedule` : les champs horaires sont maintenant traités atomiquement par `/api/users/update` ; une route autonome dédiée à la modification d'horaire reste à ajouter si l'interface l'appelle sans modifier le compte.
- `saveTeam` : écrit `teams`, avec références superviseur et société par défaut ; vérifier ces références côté Worker.
- `saveSupervisorPermissions` et `setUserPlanningAccess` : utilisent des tables dédiées et doivent conserver les routes d'autorisation dédiées.
- `addCompany` et `addTask` : écrivent le référentiel correspondant et initialisent/modifient `company_task_map` ; transaction commune requise.
- `renameCompany`, `toggleArchiveCompany`, `renameTask`, `toggleArchiveTask`, `toggleTaskForCompany` : mutations de référentiel ou de correspondance.
- `saveReferenceTime`, `addObjective`, `deleteObjective`, `addQualityCriterion`, `toggleQualityCriterion`, `saveAdminConfig` : écritures de collections globales, à autoriser par rôle et permission métier.

### Sorties, corrections, qualité et congés

- `createOutingRequest` : création d'une demande appartenant à l'employé connecté.
- `reviewOutingRequest` : décision de validation/refus par un rôle autorisé ; vérifier l'état précédent pour empêcher une double décision.
- `createCorrectionRequest` : création par l'employé pour une activité qui lui appartient.
- `reviewCorrectionRequest` : décision gestionnaire/superviseur selon périmètre ; la décision et l'audit doivent être atomiques.
- `evaluateQualityControl` : écrit un enregistrement qualité et peut mettre à jour les activités liées ; vérifier projet, activité, employé, contrôleur et transition de statut.
- `createLeave`, `updateLeave`, `updateLeaveStatus` : écrivent les congés et leur trace d'action ; garder l'historique et contrôler chaque transition côté Worker.

### Planning, projets et formulaires

- `savePlanningManualRow`, `addPlanningDayRow`, `deletePlanningManualRow` : écrivent les lignes manuelles et/ou les compteurs journaliers. Les deux doivent rester cohérents dans une seule transaction.
- `createFormTemplate`, `updateFormTemplate` : mutations de modèles ; valider les champs, IDs et limites de formulaire.
- `createProject`, `addProjectCompany`, `updateProjectCompany`, `removeProjectCompany`, `addProjectTask`, `updateProjectTask`, `removeProjectTask`, `updateProjectInfo`, `toggleProjectActive`, `updateProjectAssignments`, `toggleEmployeeAssignmentOnProject`, `publishProjectFormVersion` : toutes modifient le document projet. Vérifier les sociétés, tâches, équipes, employés et versions de formulaire référencés ; la publication doit être append-only et versionnée.
- `_syncUserProjectAssignments` : réconciliation intégrée à `/api/users`, `/api/users/update` et `/api/users/import`, avec mises à jour de projets et audits dans la transaction du compte.

### Présence, activités et compteurs

- `transitionServiceStatus` : `/api/shift/transition` dérive le propriétaire de la session, valide le statut depuis l'état D1 courant, recalcule la présence et les métriques du compte, et enregistre un reçu idempotent. `startTreatmentSession` : `/api/shift/start-treatment` vérifie l'affectation active, lit la version publiée du projet côté serveur et fige les champs/entreprises/tâches dans le snapshot du timer. `startPauseSession` : `/api/shift/start-pause` applique les durées de configuration et empêche de réutiliser un créneau déjà consommé ; `startOutingSession` : `/api/shift/start-outing` valide la raison et l'autorisation ; `updateActiveTimerFields` : `/api/shift/update-active` n'accepte que les champs autorisés et vérifie les snapshots ; `completeTimerSession` : `/api/shift/complete` valide les champs requis, calcule les durées/suppléments, clôt le timer, crée l'activité et éventuellement le contrôle qualité dans une seule transaction.
- `completeTimerSession` : `/api/shift/complete` réalise maintenant cette opération composée dans une transaction D1, protégée par un `operationId` stable ; les activités sont enregistrées avec `syncStatus: synchronise`.
- `syncAccountMetricsFromShift` : le Worker recalcule les métriques de statut/présence et met à jour les compteurs de productivité/pause/sortie à la clôture du timer ; le compteur dossiers est recalculé depuis les activités du jour.
- `saveShiftState` et `saveActivitiesForUser` : helpers locaux de persistance ; ne doivent pas devenir des endpoints CRUD génériques.
- `syncPendingActivitiesForUser` : déduplique localement les activités en attente ; la déduplication finale doit être garantie par une clé unique/operationId D1.

## Écritures indirectes à ne pas manquer

Les méthodes de lecture initialisent parfois des valeurs par défaut avec `safeWriteJson` : comptes, sociétés, tâches, équipes, temps de référence, objectifs, critères qualité, permissions, congés, planning, formulaires, projets, activités et états de shift. Ces écritures de démarrage sont des migrations/initialisations locales, pas des mutations utilisateur. Elles ne doivent jamais être envoyées automatiquement au serveur par un wrapper global autour de `safeWriteJson`.

Les méthodes composées qui nécessitent une transaction serveur unique sont au minimum :

1. Création de compte + horaire initial.
2. Import Excel de comptes + horaires + affectations projet.
3. Modification de compte + horaires + affectations projet.
4. Enregistrement d'horaire + mise à jour des champs horaires du compte.
5. Création de société/tâche + correspondance société-tâches.
6. Suppression/modification de ligne planning + compteur journalier.
7. Fin de traitement + activité + état de shift + métriques + éventuel contrôle qualité.
8. Décision qualité/correction/congé/sortie + audit correspondant.

## Lacunes techniques à traiter avant raccordement de React

1. **Idempotence des mutations** : `POST /api/data/mutations` exige maintenant un `operationId`, calcule une empreinte canonique des opérations et conserve un reçu atomique avec les mutations et l'audit. Un retry identique renvoie la réponse précédente ; le même ID avec un contenu ou un acteur différent est refusé.
2. **Références des payloads** : les dix collections globales ont des validateurs de forme. Les gardes D1 vérifient maintenant les références sociétés/tâches/équipes/comptes pour les correspondances, horaires de référence, objectifs et projets ; les suppressions de sociétés, tâches et équipes sont bloquées tant que des références existent. Étendre cette politique aux autres suppressions et aux collections métier.
3. **Concurrence** : conserver les versions attendues et étendre le contrôle aux transitions métier et aux opérations composées.
4. **Propriétaires** : l'API globale refuse les lignes possédées ; les futures routes employé doivent dériver `owner_user_id` de la session et vérifier les références en D1.
5. **Audit** : les événements serveur doivent être insérés dans la même transaction que la mutation ; ne pas accepter un audit fabriqué par le client.
6. **Offline** : définir une file locale d'opérations immuables avec IDs stables avant toute promesse de synchronisation hors ligne. Une mutation n'est affichée comme confirmée qu'après accusé du Worker.
7. **Comparaison** : comparer le bootstrap Cloudflare et les données locales par collection et par compte avant de rendre le dépôt distant actif.

## Ordre de réalisation proposé

- A1 : ajouter les validations de schéma par collection pour les dix collections globales déjà mutables.
- A2 : ajouter des reçus d'idempotence pour les opérations globales et tests de retry/concurrence.
- B1 : routes dédiées pour comptes + horaires + affectations, avec transactions atomiques.
- B2 : routes pour activités et états de shift, puis tester les transitions et les retries.
- B3 : sorties, corrections, qualité, congés et planning avec leurs règles de périmètre.
- C : connecter progressivement les écrans React au dépôt distant, en lecture seule d'abord, puis domaine par domaine.
- D : tests multi-rôles et multi-appareils sur D1 local puis staging ; cutover seulement après confirmation explicite.

## Garde-fous

- Garder `localStorage` intact pendant la migration et la période de comparaison.
- Ne jamais envoyer les valeurs par défaut créées par les getters comme des changements métier.
- Ne jamais synchroniser les données de plusieurs collections par une série de requêtes indépendantes si elles représentent une seule action utilisateur.
- Ne pas déployer, créer de ressources Cloudflare ou modifier les données distantes dans le cadre de cette phase GitHub.

## Vérification du code — 28 décembre 2026

Cette section remplace les statuts plus anciens du tableau ci-dessus lorsque ceux-ci se contredisent avec les routes effectivement présentes dans la branche.

### Ce qui existe déjà côté Worker et transport

| Domaine | Routes Worker présentes | Méthodes du transport client présentes | État |
|---|---|---|---|
| Authentification | `/auth/status`, `/auth/setup`, `/auth/login`, `/auth/me`, `/auth/logout` | `cloudflareAuthService` | Client utilisé uniquement dans les écrans de migration/configuration ; pas encore le login principal de l'application |
| Chargement des données | `GET /data/bootstrap`, `GET /access/me` | `getBootstrap` | Lecture serveur disponible ; l'application principale lit encore localStorage |
| Référentiels globaux | `POST /data/mutations` | `mutate` | CRUD global borné, validation, version attendue, audit et reçu idempotent ; pas encore appelé par les écrans métier |
| Comptes | `POST /users`, `POST /users/update`, `POST /users/import` | `importUsers` seulement | Création/modification serveur disponibles ; wrappers client de création et mise à jour encore manquants |
| Permissions superviseur | `GET/POST /access/supervisor-permissions` | `getSupervisorPermissions`, `saveSupervisorPermissions` | Lecture/écriture disponibles ; POST idempotent par `operationId`, avec reçu atomique et audit |
| Accès planning | `GET /access/planning`, `POST /access/planning` et `POST /planning/access` | `setPlanningAccess` | Écriture disponible ; harmoniser la lecture et éviter les deux chemins d'écriture concurrents |
| Horaires | `POST /schedules/save` et transaction compte | `saveEmployeeSchedule` | Écriture disponible |
| Planning manuel | `POST /planning/manual-row`, `/planning/day-row/add`, `/planning/manual-row/delete` | trois méthodes dédiées | Écriture atomique des lignes et compteurs disponible |
| Présence / traitement | `/shift/transition`, `/shift/start-treatment`, `/shift/start-pause`, `/shift/start-outing`, `/shift/update-active`, `/shift/complete` | méthodes de minuterie dédiées | Transitions, snapshots serveur, activité et métriques transactionnels disponibles |
| Sorties, congés, qualité, corrections | routes de création et de décision dédiées | méthodes de création/décision correspondantes | Logique serveur disponible ; affichage et actions React encore locaux |
| Migration de sauvegarde | `/migration/preview`, `prepare`, `state`, `chunk`, `finalize`, `rollback` | `cloudflareMigrationService` | Cycle d'import/reprise/retour arrière disponible ; reste à valider par les tests de bout en bout |

### État réel du branchement React

- `src/App.tsx` importe et utilise `storageService` directement pour l'authentification, l'état global, les lectures et les mutations.
- `src/App.tsx` n'importe pas `cloudflareDataService` ; le transport métier Cloudflare n'est donc pas encore le dépôt actif de l'application.
- `cloudflareAuthService` et `cloudflareMigrationService` sont des clients distincts ; leur présence ne signifie pas que le login ou les écrans métier ont basculé vers D1.
- Le localStorage doit rester intact jusqu'à la comparaison des données, au branchement progressif et à la validation multi-comptes/multi-appareils.

### Prochain ordre de travail

1. Stabiliser la CI complète, y compris les tests SQLite du rollback et l'intégration D1 locale.
2. Compléter les wrappers client manquants pour la création et la mise à jour des comptes ; les permissions superviseur disposent maintenant de wrappers et d'une idempotence serveur par `operationId`.
3. Établir un adaptateur de dépôt avec un mode Cloudflare explicitement désactivé par défaut, sans modifier le comportement local actuel.
4. Connecter d'abord la lecture bootstrap dans un parcours de test isolé, comparer les nombres et les identifiants par collection, puis brancher les mutations domaine par domaine.
5. Garder le cutover, la création de ressources Cloudflare et le déploiement derrière une confirmation explicite.

**Règle de sécurité :** aucun écran React ne doit afficher une mutation comme enregistrée tant que le Worker ne l'a pas confirmée. Aucun getter local qui initialise une valeur par défaut ne doit être interprété comme une modification métier à synchroniser.
