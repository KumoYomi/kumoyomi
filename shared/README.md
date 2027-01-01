# Échanger sa bibliothèque entre Android et le navigateur

La sauvegarde Android `.bk.zip` reste le format de restauration de l’application. Elle contient les sections Usagi sélectionnées. Avec l’historique et les réglages, KumoYomi peut aussi conserver des références de chapitre dans les préférences `kumo_resume_v1_<mangaId>`. Seules les références qui correspondent encore à l’identifiant du chapitre lu sont réutilisées. Un ancien ZIP reste lisible.

L’extension garde son export JSON complet et sa synchronisation entre navigateurs, y compris les réglages propres au PC. Le fichier d’échange décrit ici sert à reprendre ses lectures sur l’autre appareil. Il ne remplace aucune de ces sauvegardes.

Les projets [Kumo pour Android](https://github.com/KumoYomi/kumoyomi-android) et [KumoYomi pour navigateur](https://github.com/KumoYomi/kumoyomi) maintiennent chacun une copie du contrat et des mêmes exemples de test.

## Utilisation

1. Dans Kumo sur Android, ouvrir **Paramètres → Sauvegarde et restauration → Échanger avec le PC**. Dans l’extension KumoYomi, ouvrir **Paramètres → Échanger avec Android**.
2. Exporter le fichier JSON depuis l’appareil qui contient les lectures à partager. Le conserver dans un emplacement privé. Les titres et les positions de lecture y figurent en clair.
3. Sur l’autre appareil, ouvrir le fichier et vérifier les changements proposés. L’aperçu ne modifie rien. Dans l’extension, une option permet aussi d’ajouter des favoris absents lorsque la source est déjà activée et qu’elle correspond sans ambiguïté.
4. Confirmer l’import. Pour les fiches non reconnues, ouvrir le titre dans la même source avant de réimporter. Une fois la série reconnue, une position peut attendre la prochaine ouverture de sa liste de chapitres. L’échange ne lance aucun téléchargement de chapitre.

## Format commun

Le document JSON UTF-8 fait au maximum 8 Mio. Il contient au plus 10 000 fiches. Les dates sont des millisecondes depuis le 1er janvier 1970 UTC. La première page porte l’indice 0. Un total de pages à 0 indique une valeur inconnue.

```json
{
  "format": "kumoyomi.library",
  "version": 1,
  "platform": "android",
  "exportedAt": 1750000000000,
  "items": [
    {
      "url": "https://example.org/series/nuit",
      "title": "Nuit",
      "favorite": true,
      "categories": ["Webtoon"],
      "updatedAt": 1749990000000,
      "progress": {
        "url": "https://example.org/read/4",
        "number": 4,
        "pageIndex": 8,
        "totalPages": 22,
        "readAt": 1749990000000
      }
    }
  ]
}
```

- `platform` vaut `browser` ou `android`. Une fiche contient un favori ou une position de lecture. Les catégories, au plus 50 par favori, sont des noms et ne contiennent aucun identifiant interne.
- Le titre sert à l’affichage. Lorsque le même titre arrive de deux sources distinctes et identifiées, l’extension garde chaque édition séparément. La correspondance repose sur l’adresse publique. Le chemin conserve sa casse. Les identifiants de connexion, chemins locaux et domaines privés courants sont refusés. Les fragments sont retirés. Seuls `title_no`, `episode_no`, `id`, `manga_id` et `chapter_id` peuvent subsister dans la requête.
- Les adresses de Webtoons tiennent compte de la langue, du catalogue Originals ou Canvas, du numéro de série et, le cas échéant, de l’épisode. Un changement de nom dans l’adresse ne suffit pas à créer un doublon.
- La position contient une adresse de chapitre ou un numéro. Une correspondance exacte a priorité. Si l’adresse manque ou si l’extension Android utilise un identifiant interne, le numéro doit être unique. Deux adresses publiques contradictoires ou plusieurs chapitres possibles empêchent une reprise automatique.
- L’import ajoute les catégories et les favoris reconnus, sans retirer les favoris locaux. Il respecte les suppressions locales connues. Il compare la date de lecture juste avant d’écrire, y compris lorsque la liste de chapitres arrive plus tard. Il ne déduit jamais la dernière page lue du seul pourcentage.
- Les cookies, jetons, comptes, paramètres réseau, extensions, couvertures, images, fichiers téléchargés et marque-pages restent en dehors de ce fichier. Android exclut les fiches rangées uniquement dans des catégories masquées.
- Les anciens identifiants, les archives et les estimations de migration n’autorisent pas à inventer une adresse ou une position. Une fiche favorite peut donc être transmise sans sa position.

## Google Drive facultatif

Le transfert est déclenché à la demande. Les clients OAuth du navigateur et d’Android doivent appartenir au même projet Google Cloud avec Drive API activée. Enregistrer le paquet Android et l’empreinte SHA‑1 du certificat qui signe l’APK installé. Utiliser le même compte Google des deux côtés. L’utilisateur peut toujours choisir le fichier JSON sans accès à Google.

Le périmètre Drive `drive.appdata` donne accès à l’espace privé de l’application. Chaque plateforme écrit son dernier envoi dans son propre fichier et peut ouvrir celui de l’autre plateforme pour le prévisualiser.

| Fichier | Qui écrit | Utilisation |
| --- | --- | --- |
| `kumoyomi-portable-android-v1.json` | Android | Envoi vers le navigateur |
| `kumoyomi-portable-browser-v1.json` | Navigateur | Envoi vers Android |
| `kumoyomi-sync-v1.json` | Navigateur | Synchronisation complète entre navigateurs, indépendante de l’échange |

Deux appareils de la même plateforme partagent le même emplacement d’envoi. Un nouvel envoi remplace le précédent de cette plateforme. L’envoi et l’import sont deux actions distinctes. En cas d’erreur d’autorisation ou d’absence de service Google, utiliser le fichier JSON.

Voir les guides de Google sur [les données d’application Drive](https://developers.google.com/workspace/drive/api/guides/appdata), [les clients d’un même projet](https://developers.google.com/identity/protocols/oauth2/cross-client-identity) et [l’empreinte du certificat Android](https://developers.google.com/android/guides/client-auth).

## Développement

Le [jeu de tests commun](fixtures/library-v1.json) contient des documents acceptés, des entrées invalides et des adresses dont les clés doivent coïncider dans les deux applications. Les implémentations se trouvent dans [portableCodec.ts](https://github.com/KumoYomi/kumoyomi/blob/main/src/core/sync/portableCodec.ts) et [PortableCodec.kt](https://github.com/KumoYomi/kumoyomi-android/blob/main/app/src/main/kotlin/org/koitharu/kotatsu/backups/portable/PortableCodec.kt).

Après chaque évolution du format, exécuter les tests ci-dessous dans les deux dépôts.

Dans le dépôt de l’extension

```sh
pnpm typecheck
pnpm test
```

Dans le dépôt Android

```sh
./gradlew :app:testDebugUnitTest --tests 'org.koitharu.kotatsu.backups.portable.*'
```

Les tests du client Drive utilisent des réponses simulées. Pour vérifier le chemin réseau réel, utiliser deux clients enregistrés dans le même projet et un compte de test. Vérifier l’envoi dans chaque sens, l’annulation de l’aperçu, la conservation de la lecture la plus récente, puis une seconde importation sans changement.
