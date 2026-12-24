# Protocole d'import OWTrackers — conception et garde-fous

Ce document décrit le protocole d'import Cloudflare. Le Worker possède maintenant les routes de prévisualisation, préparation, état, réception de lots, finalisation et rollback vérifié. La préparation crée uniquement le verrou et les métadonnées ; les lots ne sont écrits que lorsqu'un administrateur les envoie. Le service client `src/services/cloudflareMigrationService.ts` sait maintenant préparer, reprendre, envoyer les lots, finaliser et demander un rollback. Le parcours React n'est pas encore intégré : `App.tsx` utilise toujours le stockage local et les clients d'authentification/données Cloudflare ne sont pas encore raccordés à l'application. Aucun import réel ni déploiement n'a été effectué.

## Principes obligatoires

1. Le fichier JSON original reste sur le poste de l'administrateur. Le serveur ne conserve jamais la sauvegarde complète ni un fichier contenant les hashes.
2. Un import ne peut commencer qu'après une prévisualisation serveur valide, une réconciliation de tous les comptes, la validation de toutes les relations et la confirmation explicite du mapping de l'administrateur principal.
3. Les comptes Cloudflare déjà existants conservent leur ID et leur mot de passe. Seuls les nouveaux comptes avec un hash reconnu peuvent être créés automatiquement. Les comptes sans hash reconnu restent bloqués jusqu'à une procédure de réinitialisation.
4. Les données métier sont converties via une liste blanche fixe de collections. Aucun nom de table ou de collection fourni librement par le navigateur ne devient une requête SQL.
5. Aucun UPDATE ou REPLACE aveugle sur les données métier. Une collision avec un enregistrement déjà présent bloque le lot concerné ; elle ne l'écrase pas.
6. L'import se fait par petits lots indépendants. Chaque lot et son reçu d'idempotence sont écrits dans la même transaction D1. Une reprise renvoie le même lot : si son reçu et son empreinte correspondent, le serveur répond « déjà importé » sans réécrire.
7. Le navigateur conserve la sauvegarde source. Après interruption, l'administrateur sélectionne de nouveau le même fichier ; le serveur retourne les lots déjà confirmés et seuls les lots manquants sont renvoyés.
8. Le lot ne passe à completed qu'après confirmation de tous les lots du manifeste et vérification des comptes et enregistrements attendus.
9. Tant qu'un lot est `running` ou `failed`, le bootstrap métier renvoie `503 migration_in_progress` : aucun poste ne peut lire un état partiel. L'accès reprend uniquement après reprise complète ou rollback vérifié.
9. L'import n'efface jamais le localStorage. Le basculement du frontend ne sera envisagé qu'après vérification de la cohérence du bootstrap Cloudflare et des données sur plusieurs sessions/appareils.

## Verrouillage des écritures existantes

Le Worker refuse désormais les opérations administratives d'écriture lorsque le lot est `running` ou `failed` : création et modification de comptes, modification des permissions superviseur et de l'accès planning, ainsi que l'initialisation. Les lectures administratives restent disponibles pour diagnostiquer la situation. Les connexions restent possibles afin que l'administrateur puisse reprendre l'import ; une mise à niveau opportuniste d'un ancien hash de mot de passe est différée pendant le blocage.

Le contrôle préliminaire donne un refus rapide à l'interface. En complément, les écritures administratives existantes intègrent maintenant le garde-fou directement dans leurs instructions SQL : création/initialisation et modification des comptes, remplacement des permissions superviseur et UPSERT de l'accès planning. Les écritures d'audit sont conditionnées à la mutation protégée, et les routes vérifient qu'une mutation a effectivement été appliquée avant de répondre avec succès. Les écritures de session de révocation sont également liées à la modification de compte.

La protection SQL est complétée par une acquisition atomique du verrou : la préparation crée le lot `running` et son manifeste dans un seul `D1Database.batch()`, puis relit les identités de destination. Si elles ont changé entre le premier relevé et l'acquisition, le lot est marqué `failed` et reste bloquant au lieu d'importer avec un mapping périmé. Les instructions administratives conditionnelles empêchent une écriture concurrente de passer après l'acquisition.

## Cycle cible

- **Prévisualiser** : envoyer la sauvegarde à /api/migration/preview. Le serveur valide l'enveloppe, les identifiants, les comptes, les relations et les collisions.
- **Confirmer** : l'écran présente le compte administrateur source et le compte administrateur Cloudflare cible. L'administrateur confirme explicitement cette paire.
- **Préparer** : `/api/migration/prepare` revalide la sauvegarde et son digest canonique, exige la confirmation explicite de l'administrateur principal et un mapping complet, construit un manifeste déterministe, puis crée le lot `running`. Le même digest retrouve le lot existant avant de recalculer un mapping susceptible d'avoir changé.
- **Importer les comptes** : créer uniquement les comptes source classés create_new, avant les données qui les référencent. Les comptes existants et l'administrateur principal ne sont jamais réécrits.
- **Importer les données** : envoyer les lots dans un ordre fixe. Chaque lot vérifie son empreinte, son index, son nombre d'enregistrements et ses IDs attendus avant d'écrire.
- **Reprendre** : `/api/migration/state` renvoie les reçus confirmés ; `/api/migration/chunk` n'accepte que les lots dont la clé, l'ordre, les IDs, le nombre et le digest correspondent au manifeste. Les lots utilisateurs doivent être reçus avant les lots qui peuvent les référencer. Un digest différent pour un lot déjà reçu est une erreur bloquante.
- **Finaliser** : `/api/migration/finalize` effectue une transition SQL conditionnelle atomique. Chaque chunk attendu doit avoir exactement un reçu avec le digest et le nombre de lignes attendus ; aucun reçu supplémentaire n'est admis.
- **Annuler** : `/api/migration/rollback` exige de nouveau le même fichier, reconstruit le manifeste et vérifie chaque reçu. Une assertion SQL volontairement conflictuelle fait échouer toute la transaction si un reçu ou une ligne importée manque ou a changé. Les suppressions exactes, le passage à `rolled_back` et l'audit sont regroupés dans un seul `D1Database.batch()`.

## Tables préparées

- migration_batches.source_digest empêche de créer accidentellement plusieurs imports pour le même fichier. Un lot `rolled_back` libère toutefois cette empreinte : le même fichier peut être réessayé après un rollback intégral vérifié. Les lots `running`, `failed` et `completed` conservent l'unicité.
- migration_import_state conserve le manifeste attendu, le mapping des identifiants et la paire d'administrateur confirmée.
- migration_import_chunks conserve un reçu durable par lot : clé, empreinte, nombre de lignes et date d'import.

Le schéma ne stocke pas le contenu des lots. Les routes devront vérifier l'authentification administrateur, l'origine, les limites de taille, les digests, le manifeste et les collisions à chaque étape. Le bootstrap bloque désormais les lectures pendant un import `running` ou `failed`, afin qu'aucun client ne voie un état partiel.

## Collections et cas spéciaux

- owtrackers_accounts_v2 alimente la table users ; elle n'est pas copiée dans app_records.
- owtrackers_supervisor_perms_v1 et owtrackers_planning_access_users_v1 alimentent respectivement supervisor_permissions et planning_access.
- Les autres collections autorisées alimentent app_records avec un propriétaire serveur déterminé à partir des champs connus (userId, employeeId, etc.).
- Les états de présence et activités sont indexés par utilisateur ; leurs suffixes de clé et champs propriétaires doivent correspondre après remappage.
- Les objets globaux (admin_config, company_task_map, planning_day_counts) nécessitent une conversion explicite et réversible vers les collections du bootstrap. Ils ne doivent pas être sérialisés arbitrairement comme des lignes métier ordinaires.

## Ce qui reste à faire avant l'import réel

- `cloudflare/worker/migration-import-plan.ts` fournit maintenant un premier convertisseur pur : il remappe les identités, sépare les comptes à créer des comptes existants, convertit les clés métier autorisées et construit des lots déterministes. Il n'effectue aucune écriture et conserve les hashes uniquement dans les objets internes destinés à l'insertion D1.
- `cloudflare/worker/migration-import-manifest.ts` construit un manifeste déterministe contenant uniquement les clés de lots, les cibles, les IDs, les nombres et les empreintes SHA-256. Les contenus métier et les hashes de mots de passe ne sont pas stockés dans le manifeste ; chaque lot renvoyé peut être comparé à son empreinte avant écriture.
- `cloudflare/worker/migration-import-acquire.ts` réserve le lot `running` et enregistre son manifeste/mapping dans un seul `D1Database.batch()`. La création est conditionnée à l'absence d'un autre lot `running`/`failed`, et le même digest retrouve le lot existant. Un lot `rolled_back` libère bien le digest pour une nouvelle tentative. Ce helper n'est pas encore exposé par une route HTTP.
- `cloudflare/worker/migration-import-write.ts` prépare les requêtes SQL d'un lot avec des `INSERT` stricts (aucun `UPDATE`, `REPLACE`, `UPSERT` ou `OR IGNORE`). Le reçu d'idempotence est la dernière requête du même `D1Database.batch()`, de sorte qu'une erreur d'insertion ne doit pas accuser réception du lot. Les collisions restent des erreurs, et le module refuse les cibles/collections non autorisées.
- Compléter et tester ce plan de conversion avec les vraies sauvegardes de référence, puis le brancher aux routes d'import.
- Ajouter des tests de routes pour l'état, la réception de chunks et la finalisation ; les tests de préparation, d'acquisition et de finalisation atomique sont déjà présents.
- Ajouter des tests d'intégration D1 simulant une interruption entre lots, un renvoi identique, un digest différent, une collision d'ID, une erreur de contrainte, une finalisation incomplète et un rollback refusé après modification d'une ligne. Les tests unitaires actuels ne remplacent pas encore ces essais sur D1 réel.
- Vérifier le schéma et le bootstrap sur une base D1 de test.
- Construire l'interface d'import avec confirmation explicite, progression et reprise.
- Ne connecter l'authentification React ni les écritures métier qu'après ces validations.

Aucun import réel, déploiement Cloudflare ou changement de données n'est effectué par cette préparation.

## Politique de rollback vérifié

Le rollback ne doit jamais être un `DELETE` global par collection ni une suppression fondée uniquement sur le nom du lot.

- Le manifeste constitue la liste fermée des identifiants qui auraient pu être créés par ce lot ; les reçus indiquent quels chunks ont réellement été validés.
- Avant toute suppression, le serveur doit vérifier chaque ligne candidate contre son état d'import initial : identifiant, propriétaire, horodatage d'import, auteur d'import et contenu métier attendu. Pour les comptes, vérifier également les champs d'identité, le rôle, le statut, le hash et le profil.
- Si une ligne a été modifiée depuis l'import, si elle manque alors qu'un reçu la déclare importée, ou si un identifiant ne correspond pas au manifeste, le rollback entier doit être refusé et rester bloqué pour intervention. Il ne faut pas supprimer les autres lignes en mode partiel.
- Les lignes préexistantes ne figurent jamais dans les lots créés et ne peuvent donc pas être candidates à la suppression. Les collisions d'insertion doivent échouer avant création du reçu.
- Les routes d'écriture et d'administration qui pourraient modifier les lignes importées doivent être bloquées pendant les états `running` et `failed`. Le serveur doit refaire les contrôles juste avant le rollback et exécuter validation + suppression dans une transaction D1 atomique, avec un mécanisme qui fait échouer toute la transaction si une seule précondition n'est plus vraie.
- Les reçus et l'état du lot ne sont supprimés ou marqués `rolled_back` qu'après confirmation atomique que toutes les lignes du lot ont été annulées. Un échec conserve le lot bloqué afin d'éviter de rendre visible un jeu de données partiel.

Si D1 ne permet pas de garantir ces préconditions dans une seule transaction atomique, le rollback automatique doit rester désactivé : il vaut mieux conserver le système bloqué et demander une procédure de reprise contrôlée plutôt que risquer de supprimer une modification légitime.
