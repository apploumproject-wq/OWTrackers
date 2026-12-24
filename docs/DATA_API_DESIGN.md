# OWTrackers — conception de l'API de données centralisées

Statut : conception, non déployée. Ce document ne déclenche aucune migration et ne modifie aucune donnée utilisateur.

## Décision d'architecture

La table `app_records` est un stockage de compatibilité pour les documents métier JSON. Elle ne doit pas devenir une API CRUD générique accessible à tout compte connecté. Le Worker garde la responsabilité de choisir les collections, filtrer les lignes et autoriser chaque opération.

Les comptes restent dans `users` et les sessions dans `sessions`. Les réglages de sécurité restent dans leurs tables dédiées. Les documents métier utilisent des noms de collections internes fixes et des identifiants stables issus des modèles actuels. Les propriétés JSON non encore exploitées doivent être conservées à l'import.

## Correspondance initiale des clés locales

| Clé localStorage | Collection logique | Forme / traitement |
| --- | --- | --- |
| `owtrackers_admin_config_v1` | `admin_config` | Document singleton ; lecture/écriture administrateur |
| `owtrackers_schedules_v2` | `schedules` | Liste indexée par utilisateur ; accès selon périmètre et droits planning |
| `owtrackers_outing_requests_v2` | `outing_requests` | Liste ; employé limité à ses demandes, gestionnaires selon droit de validation |
| `owtrackers_companies_v1` | `companies` | Référentiel ; gestion selon rôle |
| `owtrackers_tasks_v1` | `tasks` | Référentiel ; gestion selon rôle |
| `owtrackers_company_task_map_v1` | `company_task_map` | Document de correspondance société/tâches |
| `owtrackers_accounts_v2` | `users` | **Ne pas stocker dans app_records** ; table users dédiée et API utilisateurs |
| `owtrackers_teams_v2` | `teams` | Référentiel ; accès selon rôle et périmètre |
| `owtrackers_supervisor_perms_v1` | `supervisor_permissions` | **Table dédiée** ; réglage administrateur |
| `owtrackers_ref_times_v1` | `reference_times` | Référentiel ; accès selon droit objectifs/statistiques |
| `owtrackers_objectives_v2` | `objectives` | Données de pilotage ; filtrage par périmètre |
| `owtrackers_qc_criteria_v1` | `quality_criteria` | Configuration qualité ; gestion selon droit qualité |
| `owtrackers_qc_records_v2` | `quality_records` | Contrôles ; périmètre d'équipe/utilisateur côté Worker |
| `owtrackers_correction_requests_v2` | `correction_requests` | Employé sur ses demandes ; traitement selon rôle/droit |
| `owtrackers_audit_logs_v2` | `legacy_audit_logs` | Historique importé en lecture seule ; journal serveur séparé |
| `owtrackers_projects_v1` | `projects` | Projets et affectations ; vérifier équipe/employé assigné |
| `owtrackers_form_templates_v1` | `form_templates` | Modèles ; modification selon droit projets |
| `owtrackers_leaves_v1` | `leaves` | Employé sur ses congés ; consultation/validation selon rôle |
| `owtrackers_planning_manual_rows_v1` | `planning_manual_rows` | Accès conditionné par autorisation planning |
| `owtrackers_planning_day_counts_v1` | `planning_day_counts` | Document de synthèse ; accès planning |
| `owtrackers_planning_access_users_v1` | `planning_access` | **Table dédiée** ; réglage administrateur |
| `owtrackers_shift_v2_<userId>` | `shift_states` | Une ligne par utilisateur ; propriétaire et superviseur autorisé |
| `owtrackers_activities_v3_<userId>` | `activities` | Enregistrements avec userId ; propriétaire et lecteurs autorisés par périmètre |

Les clés de thème, la session de navigateur et les préférences visuelles restent locales et ne sont pas synchronisées.

## Règles d'autorisation serveur

Les vérifications React ne sont jamais considérées comme une barrière de sécurité. Chaque route Worker doit retrouver l'utilisateur depuis le cookie de session, vérifier que son compte est actif, charger les droits serveur et filtrer les données avant lecture ou écriture.

- **admin** : accès global métier, gestion des comptes, configuration et audit.
- **manager** : accès multi-équipes à l'échelle de l'entreprise, conformément au comportement actuel de l'application locale (projets, congés et données de gestion). Le modèle ne contient pas encore de relation manager-équipe ; ne pas inventer un périmètre plus étroit avant qu'une affectation explicite soit ajoutée au modèle et à l'interface.
- **supervisor** : périmètre de ses équipes/utilisateurs et permissions configurables enregistrées en D1. Une configuration explicitement vide signifie aucun droit configurable, pas les valeurs par défaut.
- **employee** : ses propres activités, état de présence, demandes et profil ; aucun accès aux données privées d'un autre employé.

Les droits planning sont vérifiés séparément dans `planning_access`. Les accès aux projets doivent également respecter les listes d'équipes et d'employés assignés. Les collections transversales (objectifs, qualité, congés, sorties, rapports) nécessitent des filtres explicites basés sur les relations du modèle ; un simple contrôle de permission ne suffit pas.

Les actions d'écriture doivent valider côté serveur les champs autorisés, l'identité du propriétaire, les transitions de statut et les références. Les champs `owner_user_id` et `updated_by` sont définis par le Worker, jamais acceptés comme autorité depuis le client.

## Contrat API — lecture et premières mutations globales


- `GET /api/data/bootstrap` : **implémenté en lecture seule**. Retourne le jeu de données filtré pour l'utilisateur connecté, ses permissions et une version de schéma. Collections autorisées fixes, filtrage côté Worker, limite de 5 000 enregistrements et de 8 Mio de réponse. Aucun export global implicite.
- `GET /api/data/collections/<collection>` : endpoint interne optionnel, collection choisie dans une liste blanche et filtrage par rôle/périmètre ; à préférer seulement si le bootstrap devient trop volumineux.
- `POST /api/data/mutations` : première API de mutations globales bornées (10 collections), admin/manager, create/update/delete, version attendue, transaction D1 et audit serveur. Les validateurs de forme par collection, les reçus `operationId` atomiques et les gardes relationnelles D1 sont ajoutés pour les référentiels globaux. Les collections employé et les transitions métier ne sont pas couvertes. La création d'un compte employee/supervisor et de son horaire initial est désormais atomique via `/api/users` ; un manager peut créer et mettre à jour uniquement les comptes employee/supervisor, tandis que la consultation de la liste reste admin-only. La création utilise aussi un reçu idempotent avec empreinte PBKDF2 salée pour ne jamais stocker le mot de passe en clair dans le reçu. Les mises à jour de compte et d'horaire sont désormais atomiques et idempotentes ; l'API backend `/api/users/import` gère maintenant des lots idempotents de 10 lignes maximum avec comptes, horaires et projets atomiques ; le transport frontend sait maintenant découper/rejouer les lots de 10 ; l'écran Excel doit encore appeler ce transport au lieu du stockage local. Les affectations projet unitaires sont synchronisées avec les comptes.
- Les opérations de gestion des utilisateurs, permissions et planning continuent d'utiliser leurs routes spécialisées existantes.

Ne pas exposer de route `PUT /api/records` acceptant librement le nom de collection, le propriétaire ou un tableau arbitraire de documents. Ne pas autoriser une synchronisation aveugle « dernier écrit gagnant » pour les activités, les changements de statut, les congés ou les décisions qualité.

## Synchronisation et conflits

1. Chaque poste se connecte avec une session serveur ; les données partagées sont lues depuis D1.
2. Les mutations sont envoyées sous forme d'opérations métier validées, avec un `operationId` stable pour éviter les doublons après une coupure réseau.
3. Les opérations non envoyées restent dans une file locale temporaire ; elles ne remplacent pas les données centrales.
4. Le serveur retourne les conflits de version/statut au lieu d'écraser silencieusement les modifications d'un autre poste.
5. Les activités terminées sont immuables autant que possible ; corrections et décisions qualité sont des opérations séparées et auditées.
6. L'état de présence actif exige un traitement particulier des minuteries et ancres temporelles pour éviter de compter deux fois le temps lors d'une reconnexion.

## Séquence de réalisation sûre

1. Finaliser les filtres de périmètre à partir des relations réelles (manager, superviseur, équipe, projet).
2. Ajouter des tests Worker pour chaque rôle, permission, propriétaire, équipe hors périmètre, session expirée et requête falsifiée.
3. Implémenter la lecture bootstrap en lecture seule et comparer ses résultats à l'application locale.
4. Implémenter les mutations par domaine, d'abord les référentiels, puis activités/présence, puis projets, qualité, congés et planning.
5. Importer les sauvegardes par lots idempotents après rapprochement des comptes ; comparer volumes, IDs et relations.
6. Connecter l'interface seulement après couverture API équivalente. Garder localStorage intact jusqu'à validation multi-PC et retour arrière testé.

## Inventaire des méthodes locales

Voir [docs/STORAGE_MUTATION_INVENTORY.md](./STORAGE_MUTATION_INVENTORY.md) pour la correspondance détaillée entre les méthodes de `storageService.ts`, les collections D1, les opérations composées et les lacunes avant cutover.

## Garde-fous

- Aucune importation métier, mutation via le bootstrap, bascule frontend ou suppression localStorage n'est autorisée par ce document.
- Les mots de passe/hashes ne sont jamais inclus dans les collections métier, snapshots ou journaux.
- Les sessions, autorisations et journaux de sécurité ne sont jamais exposés par le bootstrap.
- Les données historiques locales sont conservées ; l'import doit être traçable, réexécutable sans doublons et réconciliable avant toute activation.
