# Caisse

Logiciel de caisse pour café et restaurant : simple au toucher, sécurisé, et qui fonctionne sans internet.

## Ce que fait la version 0.1

- **Salle** : plan des tables (salle, terrasse…) et commandes à emporter.
- **Prise de commande** : catégories, gros boutons, notes (« sans sucre »), bons imprimés au bar et en cuisine.
- **Encaissement** : espèces avec rendu monnaie, carte, ardoise client, paiements partiels ou mixtes.
- **Remises, annulations, transferts et fusions de tables.**
- **Caisse** : ouverture avec fond de caisse, rapport X, clôture Z avec comptage et écart. Un Z clôturé ne peut plus être modifié.
- **Rapports** : chiffre d’affaires, articles, serveurs, heures, modes de paiement, annulations, historique des Z.
- **Gestion** : menu et prix, tables, utilisateurs, rôles et droits, paramètres du ticket, imprimantes.

## Sécurité

| Protection | Comment |
|---|---|
| Base de données chiffrée | SQLCipher. La clé est protégée par le compte Windows (DPAPI). Un fichier copié est illisible. |
| Codes personnels | Chaque personne a son code (4 à 8 chiffres), stocké haché (scrypt). Blocage 2 min après 5 erreurs. |
| Droits par rôle | Vérifiés par le serveur à chaque action, pas seulement cachés à l’écran. Rôles modifiables. |
| Code gérant | Annuler un article envoyé ou faire une remise demande le code d’un responsable et un motif. |
| Journal infalsifiable | Chaque action sensible est enregistrée dans un journal chaîné (SHA-256) que la base refuse de modifier ou supprimer. |
| Verrouillage | Retour à l’écran de connexion après 3 min sans toucher l’écran (option : après chaque encaissement). |
| Sauvegardes | Copie chiffrée quotidienne, 30 jours gardés, dans le dossier de l’application. |

Rôles par défaut : **Administrateur** (tout), **Gérant** (tout sauf utilisateurs et paramètres), **Caissier** (commandes, encaissement, caisse), **Serveur** (ses propres commandes).

## Développement

```bash
npm install
npm test            # tests de l’API (sécurité, commandes, Z, synchronisation)
npm run server      # serveur local sur http://127.0.0.1:4310
npx vite            # interface en mode développement
npm start           # application de bureau (fenêtre)
npm run dist        # installateur Windows (sur Windows)
```

L’installateur Windows est aussi construit automatiquement par GitHub Actions à chaque envoi sur `main` (onglet Actions → artefact « Caisse-installateur-windows »).

## Architecture

- `server/` : serveur local (Fastify + SQLite chiffré). Toute la logique et les contrôles de droits sont ici.
- `web/` : interface tactile (React), en français.
- `electron/` : application de bureau Windows, impression silencieuse sur l’imprimante ticket.
- `supabase/` : base en ligne (tables, règles d’accès, fonctions). Testée sur PostgreSQL : `supabase/tests/run.sh`.
- `dashboard/` : site des statistiques pour le propriétaire (téléphone ou ordinateur).

## Statistiques en ligne (Supabase)

1. La caisse enregistre tout localement. Dès qu’internet est disponible, elle envoie les ventes clôturées, les Z, les règlements d’ardoise et un résumé en direct (toutes les minutes, et juste après chaque encaissement ou clôture).
2. La caisse ne possède qu’un **jeton d’appareil** : elle peut seulement appeler `sync_push`, jamais lire les données. Le jeton est stocké haché en ligne et révocable.
3. Le propriétaire se connecte au site avec son e-mail et son mot de passe. Les règles RLS ne lui montrent que ses propres cafés.

Mise en place :

```bash
# 1. Appliquer la migration sur le projet Supabase
supabase link --project-ref <ref> && supabase db push
# 2. Construire le site des statistiques
VITE_SUPABASE_URL=https://<ref>.supabase.co VITE_SUPABASE_ANON_KEY=<clé anon> npx vite build -c dashboard/vite.config.ts
# 3. Héberger dist/dashboard (site statique)
```

Ensuite, sur le site : créer le café, onglet **Caisses** → « Générer un code de liaison », et le coller sur la caisse dans **Gestion → Paramètres → Statistiques en ligne**.
