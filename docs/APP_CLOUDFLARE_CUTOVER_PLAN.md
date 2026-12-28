# OWTrackers — Plan de bascule de l’application vers Cloudflare

### Completeness of version 1 backups

The version 1 exporter always writes every static data key, using explicit defaults
when a localStorage key is absent. The local parser and Worker envelope validator
therefore reject a version 1 backup that omits any static section. Empty arrays and
empty objects are valid; an omitted section is not silently interpreted as empty.
Per-user activity and shift-state keys remain dynamic and are included only when
present in the source browser storage.

## État actuel

- Le Worker et les migrations D1 disposent de l’authentification/session, de l’administration des comptes, du bootstrap en lecture seule et du protocole d’import/reprise/finalisation/rollback.
- Le panneau CloudflareMigrationPanel est intégré aux paramètres administrateur, mais il sert uniquement à préparer et exécuter l’import. Il ne remplace pas la connexion principale de l’application.
- App.tsx et storageService.ts utilisent encore localStorage comme source active. cloudflareDataService.ts expose désormais le bootstrap, les mutations globales, les comptes, les permissions superviseur, les minuteries et les flux métier dédiés, mais il n'est pas encore raccordé au parcours principal.
- Les tests CI exécutent maintenant un parcours complet sur D1 local via Wrangler. Aucun Worker, D1 distant, Pages ou secret de production n’a été provisionné.

## Inventaire détaillé des mutations

Le relevé des méthodes de `storageService.ts`, de leurs collections, des écritures composées et des lacunes d'API est conservé dans [docs/STORAGE_MUTATION_INVENTORY.md](./STORAGE_MUTATION_INVENTORY.md). Il sert de checklist avant toute connexion de l'interface : en particulier, les mutations composées doivent être une seule transaction D1 et les getters qui initialisent des valeurs locales ne doivent pas être synchronisés comme des actions utilisateur.

## Correspondance du stockage local

| Clé / source locale | Stockage Cloudflare prévu | Nature |
|---|---|---|
| ACCOUNTS | table users | comptes, rôles, statut et hash de mot de passe |
| ACTIVITIES_PREFIX | app_records / activities | activités d’un employé |
| SHIFT_STATE_PREFIX | app_records / shift_states | état de session de travail d’un employé |
| ADMIN_CONFIG | app_records / admin_config | configuration globale |
| SCHEDULES | app_records / schedules | horaires |
| OUTING_REQUESTS | app_records / outing_requests | demandes de sortie |
| COMPANIES | app_records / companies | référentiel clients/entreprises |
| TASKS | app_records / tasks | référentiel des tâches |
| COMPANY_TASK_MAP | app_records / company_task_map | association entreprises-tâches |
| TEAMS | app_records / teams | équipes et responsables |
| SUPERVISOR_PERMS | table supervisor_permissions | permissions configurables des superviseurs |
| REFERENCE_TIMES | app_records / reference_times | temps de référence |
| OBJECTIVES | app_records / objectives | objectifs individuels ou d’équipe |
| QUALITY_CRITERIA | app_records / quality_criteria | critères qualité |
| QUALITY_CONTROLS | app_records / quality_records | contrôles qualité |
| CORRECTION_REQUESTS | app_records / correction_requests | demandes de correction |
| AUDIT_LOGS | app_records / legacy_audit_logs à l’import ; table audit_logs pour les événements serveur | historique importé et audit de sécurité |
| PROJECTS | app_records / projects | projets et affectations |
| FORM_TEMPLATES | app_records / form_templates | modèles de formulaires |
| LEAVES | app_records / leaves | congés |
| PLANNING_MANUAL_ROWS | app_records / planning_manual_rows | lignes de planning manuel |
| PLANNING_DAY_ROW_COUNTS | app_records / planning_day_counts | compteurs journaliers agrégés |
| PLANNING_ACCESS_USERS | table planning_access | autorisation d’accès au planning |
| SESSION_USER_ID | cookie de session HttpOnly Cloudflare | session, plus de session principale dans localStorage |
| SYSTEM_INITIALIZED / LEGACY_PURGED_V2 | état local transitoire, puis supprimable après cutover validé | drapeaux techniques |
| THEME_USER_PREFIX / LAST_THEME | localStorage | préférence d’interface non métier |

Les clés de thème ne sont pas des données métier et peuvent rester locales. Les données de comptes, de planning, de production, de qualité et de gestion ne doivent pas être considérées comme synchronisées tant que leur écriture serveur n’est pas confirmée.

## Particularités de storageService.ts à traiter avant toute synchronisation

- storageService.ts contient environ 118 méthodes et effectue des écritures synchrones dans localStorage. Il ne suffit pas de remplacer un seul appel d’authentification.
- Plusieurs méthodes de lecture initialisent ou normalisent des données en écrivant depuis un getter : getUsers, getCompanies, getTasks, getCompanyTaskMap, getEmployees, getTeams, getReferenceTimes, getObjectives, getQualityCriteria, getQualityControls, getSchedules, getOutingRequests, getPlanningAuthorizedUserIds, les getters de congés/planning, getFormTemplates, getProjects, getShiftState et getActivitiesForUser. Ces écritures de démarrage ne doivent pas être envoyées comme des mutations utilisateur.
- Certaines actions modifient plusieurs collections dans un même parcours : createManagedUser (comptes et horaires), importEmployeesFromExcel (comptes, horaires et projets), saveEmployeeSchedule (horaires et compte), addCompany/addTask (référentiels et company_task_map), completeTimerSession (activité, état de shift, métriques de compte et éventuellement contrôle qualité).
- Les activités et états de shift utilisent des clés localStorage dynamiques par utilisateur, pas des tableaux globaux. Le mapping doit extraire le propriétaire depuis la clé et le vérifier côté Worker.
- AUDIT_LOGS est actuellement écrit par le navigateur via appendAuditLog. En mode Cloudflare, les événements sensibles doivent être émis par le Worker ; l’historique local importé reste distinct de l’audit serveur.
- Ne pas brancher la synchronisation réseau directement dans safeWriteJson : cette fonction ne distingue pas les données initiales, les caches, les préférences et les mutations métier. Une couche de dépôt explicite doit regrouper les opérations liées et attendre la confirmation serveur.


## Règles d’autorisation à conserver

- Les contrôles d’accès doivent rester côté Worker. Les permissions affichées dans React ne sont qu’une aide d’interface.
- Admin et manager ont actuellement un périmètre global dans data-scope.ts ; les superviseurs sont limités aux équipes et employés qui leur sont affectés ; les employés restent limités à leurs propres données.
- Les règles de lecture de data-bootstrap.ts ne suffisent pas à autoriser une écriture. Chaque mutation devra avoir sa propre règle par collection, rôle, propriétaire et état du compte.
- Un employé ne doit jamais pouvoir choisir un autre ownerUserId dans une requête. Le Worker doit dériver ou vérifier le propriétaire depuis la session et les relations persistées.
- Les événements d’audit de sécurité doivent être générés par le Worker. Le client ne doit pas pouvoir fabriquer ou modifier la table audit_logs.
- Les mises à jour doivent utiliser une version/updated_at attendue afin de détecter les modifications concurrentes plutôt que d’écraser silencieusement les données d’un autre appareil.

## API d’écriture déjà présente — contrôles restants

1. L'allowlist des collections globales et les validateurs de champs sont en place ; poursuivre les tests de couverture métier sur les champs optionnels et les références croisées.
2. L'API de mutations atomiques gère create/update/delete avec version attendue, audit et reçu idempotent ; vérifier les opérations composées restantes.
3. Les tables spécialisées users, supervisor_permissions et planning_access sont séparées de app_records ; les routes comptes et permissions utilisent des reçus idempotents.
4. Les propriétaires, équipes, projets, permissions et relations sont validés côté Worker ; poursuivre les scénarios multi-rôles et multi-appareils.
5. Le verrou de migration running/failed protège les routes et les écritures SQL. Après acquisition du verrou, un précontrôle vérifie les clés des nouveaux utilisateurs, des collections app_records, des permissions superviseur et des accès Planning. Si une clé existe déjà, ou si le contrôle échoue, le lot encore vierge est libéré en rolled_back avec audit ; aucun chunk n’est écrit. Le contrôle est répété sous verrou pour éviter une course.
6. Les réponses de conflit sont présentes ; le service de migration traduit maintenant les conflits de précontrôle et les échecs de lecture en messages explicites. Le traitement cohérent des conflits reste à généraliser dans chaque écran métier.

## Parcours client à construire

1. Ajouter un dépôt de données distant derrière une interface commune, sans modifier tout de suite le comportement local.
2. Ajouter une connexion Cloudflare principale avec cookie HttpOnly et bootstrap distant ; le panneau de migration conserve sa session distincte jusqu’au cutover.
3. Le premier adaptateur Cloudflare en lecture seule existe, désactivé par défaut et sans méthode d’écriture ; compléter l’interface commune du dépôt puis charger le bootstrap et comparer les données distantes avec les données locales.
4. Migrer progressivement les actions de storageService vers le dépôt distant et traiter les erreurs réseau/conflits explicitement.
5. Ajouter une file hors ligne uniquement après définition claire des règles de reprise et d’idempotence ; ne pas déclarer une mutation réussie avant confirmation serveur.
6. Garder une possibilité de retour au mode local pendant la période de validation, sans écraser ni supprimer la sauvegarde source.

## Ordre de réalisation

- Phase A : inventaire des mutations de storageService réalisé et maintenu dans STORAGE_MUTATION_INVENTORY.md.
- Phase B : mutations serveur pour référentiels globaux et administration implémentées ; compléter les tests et wrappers manquants au fur et à mesure.
- Phase C : les routes du cycle timer sont validées (`/api/shift/transition`, `/start-treatment`, `/start-pause`, `/start-outing`, `/update-active`, `/complete`) ainsi que les demandes de sortie, demandes de correction et revues qualité. Restent le branchement de l'interface, les autres flux employés et les scénarios métier périphériques.
- Phase D : les routes de gestion des congés, sorties, qualité, corrections, horaires (`/api/schedules/save`) et planning (`/api/planning/*`) existent avec contrôles de droits, périmètres, audit et reçus idempotents. Restent le branchement des écrans, la validation multi-utilisateur approfondie et les opérations de gestion non couvertes par le CRUD générique.
- Phase E : frontière technique Cloudflare en lecture seule créée et testée, mais non raccordée à App.tsx ; prochaine étape — définir l’interface commune avec le dépôt local, ajouter la comparaison normalisée des collections, puis raccorder progressivement les lectures avant toute écriture.
- Phase F : tests multi-comptes/multi-appareils sur D1 de staging dans le compte Cloudflare distinct d’OWTrackers.
- Phase G : bascule production seulement après validation et confirmation explicite. Ne pas réutiliser le compte Cloudflare de TLMail.


### Adaptateur local en lecture seule — 28 décembre 2026

Le module `src/services/localDataSnapshot.ts` lit explicitement les clés localStorage existantes sans appeler les getters métier de `storageService` : il ne déclenche donc pas leurs initialisations ni leurs écritures implicites. Il transforme les tableaux locaux et les clés dynamiques d'activités/états de shift en instantané normalisé.

- Les activités et états de shift sont rassemblés depuis leurs clés par utilisateur ; l'identifiant utilisateur sert d'identifiant stable à l'état de shift.
- Les horaires utilisent `userId` comme identifiant stable ; la configuration singleton utilise l'identifiant D1 confirmé `__global__` ; les compteurs de planning (map locale date→nombre) sont convertis en lignes `{id: date, count}`, comme les enregistrements D1.
- Les correspondances société-tâches sont converties en lignes avec `id` et `companyId` identiques ; les valeurs non conformes sont déclarées incomplètes.
- Les clés absentes qui ont une valeur initiale historique (configuration, sociétés, tâches, correspondances société/tâches, temps de référence, critères qualité et modèles de formulaire) sont matérialisées dans la sauvegarde et dans l’instantané en lecture seule, sans écrire dans localStorage. Les autres clés statiques absentes conservent leur valeur par défaut vide. Une clé présente mais illisible ou de structure incorrecte reste `undefined` et rend la comparaison incomplète.
- Le mapping local est en lecture seule et reçoit une interface Storage injectée ; il ne dépend pas directement de `window`, ce qui permet des tests isolés.
- Les données locales sont globales. L'instantané ne doit être comparé qu'à un bootstrap Cloudflare admin/manager du même état de données. Aucun filtrage local par rôle non-admin n'est encore appliqué.

Tests ajoutés dans `tests/local-data-snapshot.test.ts` et exécutés par la CI. Ce module n'est pas encore branché à l'interface et ne déclenche aucune requête Cloudflare.




### Comparateur branché sur le format réel du bootstrap

`compareLocalSnapshotToBootstrap` prend désormais directement `bootstrap.data`, vérifie la version de schéma (actuellement 1) et compare les vingt collections app_records prévues. Les métadonnées de session, les comptes renvoyés séparément et les informations de permissions ne sont pas mélangés aux collections métier. Une version de schéma inconnue produit un résultat incomplet, jamais un faux succès. Le comparateur ne reçoit que les données du bootstrap : aucune requête ni écriture n'est déclenchée par lui.

### Comparaison après remappage des comptes

Le plan d'import remappe les identifiants de comptes locaux vers les identifiants Cloudflare. Une comparaison après migration ne peut donc pas comparer naïvement les références utilisateur d'origine avec les nouvelles références. `readLocalDataSnapshot(storage, sourceToTargetUserIds)` accepte maintenant explicitement la table de correspondance et remappe les références utilisées par les horaires, demandes, activités, états de shift, qualité, congés, objectifs, équipes et affectations de projets. Les identifiants métier non liés aux utilisateurs restent inchangés. Si une référence obligatoire n'a pas de correspondance, la collection concernée est marquée incomplète plutôt que comparée avec une fausse équivalence.

Cette table de correspondance doit provenir du plan de migration validé ; elle ne doit jamais être devinée. L'adaptateur reste en lecture seule et n'est pas raccordé à l'interface active.

### Contrat commun de lecture (28 décembre 2026)

Le contrat `src/services/readRepository.ts` définit maintenant une interface générique `ReadRepository<TSnapshot>` avec une origine (`local` ou `cloudflare`), un état d'activation et une méthode `loadSnapshot()`. Les deux adaptateurs l'implémentent :
- `createLocalReadOnlyRepository` expose l'instantané local normalisé ;
- `createCloudflareReadOnlyRepository` expose le bootstrap Cloudflare et reste désactivé par défaut.

Les types d'instantané restent volontairement distincts : le contrat commun n'implique pas que les deux formats sont déjà équivalents. La normalisation métier partagée et le filtrage identique par périmètre utilisateur sont encore à réaliser avant toute substitution de source dans React. Aucun composant de l'application n'utilise encore ces adaptateurs.

## Contrôle de concordance après import — 28 décembre 2026

Le panneau administrateur propose un contrôle en lecture seule lorsque le lot d'import est confirmé comme terminé.

- Le mapping utilisé est celui renvoyé et conservé par la préparation du lot ; le contrôle ne le recalcule pas et ne devine aucun identifiant.
- La sauvegarde locale en mémoire est comparée au bootstrap Cloudflare pour les 20 collections métier.
- Les comptes sont comparés via la liste complète `GET /api/users`, y compris les comptes désactivés et archivés ; les mots de passe, hashes, sessions et jetons ne sont pas projetés dans le rapport.
- Les permissions superviseur et les accès Planning sont relus via leurs endpoints administrateur. Les accès Planning explicites excluent les administrateurs et les comptes inactifs, conformément au périmètre de l'API.
- Le rapport n'affiche que des états et des nombres d'enregistrements par rubrique. Il n'affiche pas le contenu des données métier.
- Les appels distants sont des lectures uniquement : bootstrap, comptes, permissions superviseur et accès Planning. Aucune écriture locale ou Cloudflare n'est effectuée.
- Une configuration globale absente est représentée par `INITIAL_ADMIN_CONFIG`, comme le getter historique ; une configuration présente doit contenir un `lunchBreakMinutes` numérique. La sauvegarde exporte cette valeur initiale sans modifier localStorage.
- Les états sont distincts : `matched` (concordance complète), `different` (écarts détectés) et `incomplete` (données, collections ou correspondances insuffisantes). Une absence de données n'est jamais interprétée silencieusement comme une concordance.
- Ce contrôle ne déclenche pas le cutover et ne modifie pas la source de données de l'application.

Le contrôle TypeScript frontend est exécuté séparément avec `tsconfig.app.json`. Les tests automatisés restent exécutés par le workflow CI.

## Critères avant cutover

- Toutes les collections métier utilisées par l’interface ont un endpoint serveur et une règle d’autorisation testée.
- Les écritures simultanées ne s’écrasent pas silencieusement ; les conflits sont détectés.
- Les flux employés (timer, pauses, activités, historique) survivent à une fermeture du navigateur et à une connexion depuis un autre appareil.
- Les règles admin/manager/supervisor/employee sont testées avec plusieurs comptes et équipes.
- Le bootstrap et les mutations ont été testés sur D1 distant de staging.
- Les sauvegardes, l’import et le rollback sont vérifiés ; aucune donnée locale n’est supprimée avant validation.
- Le compte Cloudflare utilisé est celui dédié à OWTrackers, distinct de TLMail.

**Aucune bascule générale ne doit être activée tant que ces critères ne sont pas remplis.**


## Comparaison locale / Cloudflare — 28 décembre 2026

Le module pur `src/services/snapshotComparison.ts` compare deux instantanés déjà chargés, collection par collection. Il retourne uniquement des compteurs, des identifiants stables et des catégories d'écarts ; il ne retourne ni les objets métier ni leurs champs personnels.

- Les lignes sont rapprochées par leur champ `id`.
- Les lignes manquantes d'un côté, les contenus différents, les identifiants dupliqués et les lignes sans identifiant sont distingués.
- Une collection absente d'un instantané est marquée `incomplete`, jamais assimilée à une collection vide.
- Les clés d'objet sont triées avant comparaison afin de ne pas signaler un écart dû uniquement à l'ordre des propriétés.
- Les compteurs journaliers sont normalisés avec la date comme identifiant stable ; les lignes qui restent sans identifiant sont signalées.
- La configuration globale utilise l'identifiant canonique `__global__`. Si la clé locale est présente, le champ `lunchBreakMinutes` doit être numérique, conformément au contrôle historique de `getAdminConfig()`. Une valeur malformée reste incomplète et la validation de sauvegarde la refuse.
- Le comparateur n'effectue aucun accès réseau, aucune lecture/écriture localStorage et aucune mutation Cloudflare.

**Limite volontaire avant intégration :** les deux instantanés doivent représenter le même compte et le même périmètre d'accès. Le bootstrap Cloudflare applique des filtres par rôle ; comparer directement un stockage local global à un bootstrap employé/superviseur créerait de faux écarts. Les collections agrégées sans champ `id` (notamment les compteurs journaliers) sont signalées comme non rapprochées tant qu'une clé métier stable n'est pas définie.

Le comparateur reste une fonction pure. Il est maintenant utilisé par `cloudflareReconciliationService.ts` et le panneau administrateur, uniquement après confirmation d'un lot d'import terminé. Cette vérification n'active aucune synchronisation continue et ne déclenche pas le cutover.


## Réconciliation des comptes et des accès — 28 décembre 2026

Le module pur `src/services/accountAccessComparison.ts` ajoute une comparaison en lecture seule des comptes et des droits, distincte de la comparaison des vingt collections métier.

- Les comptes locaux sont rapprochés des comptes Cloudflare avec la table explicite ancien ID → nouvel ID. Les identifiants ne sont jamais devinés ; les références utilisateur `supervisorId` du profil sont également remappées avant comparaison, et une référence superviseur non résolue rend la réconciliation incomplète.
- Les champs comparés sont limités aux informations de compte et au profil métier : identifiant de connexion, matricule, e-mail, nom, rôle, statut, indicateur d'administrateur principal, équipe/superviseur, site, horaires, jours de repos, objectif quotidien et affectations de projets.
- Les mots de passe, hashes, sessions, jetons et secrets sont exclus de la projection et des résultats. Le comparateur ne les lit pas et ne les retourne jamais.
- Les comptes actifs, désactivés et archivés doivent être comparés depuis la liste complète `GET /api/users` (route client `cloudflareDataService.getUsers()`). Le bootstrap `users` n'est pas une source suffisante : il ne renvoie volontairement que les comptes actifs visibles dans le périmètre de l'acteur.
- L'unicité de l'administrateur principal est contrôlée des deux côtés, ainsi que la correspondance de son identifiant.
- Les permissions configurables des superviseurs sont comparées séparément des rôles. La comparaison tient compte du comportement de repli : lorsque la table Cloudflare est vide, l'API renvoie les permissions par défaut.
- Les accès au planning sont comparés séparément, après remappage des identifiants des utilisateurs. Côté local, les entrées orphelines bloquent la réconciliation ; les comptes inactifs et les administrateurs sont exclus de la liste explicite comparable, car le Worker ne liste que les comptes actifs et les administrateurs disposent déjà de l'accès par rôle. Les listes doivent provenir des instantanés locaux et Cloudflare complets, pas du seul booléen `canAccessPlanning` du bootstrap, qui ne décrit que l'acteur connecté.

Le comparateur est une fonction pure : aucune requête, écriture ou modification d'état n'est déclenchée. Il retourne des identifiants et des noms de champs en écart, jamais les valeurs de comptes. Tests dédiés dans `tests/account-access-comparison.test.ts`.

L'orchestration `cloudflareReconciliationService.ts` charge les quatre sources Cloudflare en lecture seule et compare la sauvegarde locale avec le mapping renvoyé par le lot. Le panneau administrateur affiche le rapport après import terminé. Tests dédiés dans `tests/cloudflare-reconciliation-service.test.ts`.

**Limite restante :** cette vérification valide une sauvegarde importée ; elle ne remplace pas encore le stockage local comme source active de l'application. Aucune bascule de lecture/écriture de l'application n'est activée.


### Lecture des accès Planning — ajout du 28 décembre 2026

Le client `cloudflareDataService.getPlanningAccess()` lit maintenant `GET /api/access/planning` et valide strictement la réponse : identifiant unique, nom, rôle reconnu et booléen `enabled`. Une réponse malformée ou contenant des doublons est rejetée. Cette route est réservée à l'administrateur et ne modifie aucune donnée.

Le endpoint renvoie les comptes **actifs uniquement** avec leur indicateur d'accès. Pour la comparaison, il faut donc :
- remapper les identifiants locaux avec la table validée ;
- comparer les utilisateurs non-admin actifs, en utilisant les identifiants dont `enabled === true` côté Cloudflare ;
- traiter séparément les comptes désactivés/archivés dans la comparaison générale des comptes ;
- ne pas assimiler le booléen `canAccessPlanning` du bootstrap (accès de l'acteur connecté) à la liste globale des autorisations.

Les tests du client couvrent la lecture, les options de requête, les réponses invalides et les identifiants dupliqués. Le test est déjà inclus dans le workflow CI existant.


Le helper `extractEnabledNonAdminPlanningAccessIds()` transforme la réponse validée de `getPlanningAccess()` en liste d'identifiants autorisés exploitable par le comparateur. Il ignore les lignes admin, car le rôle admin donne accès au planning indépendamment de l'indicateur stocké, et ne retient que les utilisateurs non-admin dont `enabled === true`. Il signale les lignes invalides et les identifiants dupliqués au lieu de produire silencieusement une liste partielle. Tests dédiés ajoutés.


### Instantané local des accès — 28 décembre 2026

Le module `src/services/localAccessSnapshot.ts` complète la comparaison des comptes sans mélanger les autorisations aux vingt collections métier :

- `owtrackers_supervisor_perms_v1` est lu séparément. Le stockage historique peut contenir à la fois les droits fixes du rôle superviseur et les options configurables ; l'instantané et le plan d'import projettent donc les valeurs locales sur la seule liste `CONFIGURABLE_SUPERVISOR_PERMISSIONS`, identique au périmètre exposé par le Worker. Les quatre droits hérités fixes connus sont acceptés mais ne sont pas copiés dans la table D1 configurable. Si la clé est absente, la sauvegarde matérialise ces cinq options issues du repli historique `BASE_ROLE_PERMISSIONS.supervisor`, sans écriture locale. Une valeur présente contenant un droit inconnu ou mal formée reste incomplète ; aucun repli silencieux n'est appliqué.
- `owtrackers_planning_access_users_v1` est lu séparément. Si la clé est absente, la liste vide reproduit le comportement de `getPlanningAuthorizedUserIds()`.
- Les références utilisateur du Planning sont remappées uniquement avec la table explicite issue du plan de migration validé. Si la liste locale contient au moins un utilisateur et qu'aucune table n'est fournie, l'instantané reste incomplet ; une référence non mappée ou une collision après remappage rend également cette partie incomplète. Une liste vide n'exige pas de mapping.
- Le lecteur utilise l'interface Storage injectée, n'appelle aucun getter de `storageService` et n'écrit rien dans localStorage.

Les deux comparaisons restent indépendantes : les permissions configurables des superviseurs ne sont pas les autorisations nominatives d'accès au Planning. Les données lues par cet adaptateur doivent être transmises séparément à `compareAccountsAndAccess`, avec les listes Cloudflare validées par leurs endpoints respectifs. Tests dédiés dans `tests/local-access-snapshot.test.ts`, désormais inclus dans la commande de tests du workflow `.github/workflows/cloudflare-migration-ci.yml`.
