# CRM Subul XP

CRM interne de la résidence technique Subul XP : étudiants (niveau, email, WhatsApp, statut, domaines), sujets,
séances et présences, partagé entre l'admin global, les project managers et les encadrants industriels.
Conception détaillée : [docs/DESIGN.md](docs/DESIGN.md).

## Démarrage local

```bash
cd crm
npm install
cp .env.example .env            # puis renseigner SESSION_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run seed:demo               # (optionnel) données de démonstration, mot de passe Demo12345!
npm start                       # http://localhost:3000
```

Sans `ADMIN_EMAIL`/`ADMIN_PASSWORD`, créez le premier compte :

```bash
npm run seed -- --email admin@smartovate.com --password 'MotDePasse123' --name "Admin"
```

Tests :

```bash
npm test
```

## Déploiement sur crm.smartovate.com

### Installation en une commande (VPS Ubuntu/Debian vierge)

```bash
curl -fsSL https://raw.githubusercontent.com/AbdelkhalekBakkari/subulxp/main/crm/deploy/install.sh | sudo ADMIN_EMAIL=admin@smartovate.com bash
```

Le script installe Docker, clone le dépôt dans `/opt/subulxp`, génère `.env` (secret de session et mot de passe admin
aléatoires, affichés en fin d'installation) et lance Caddy + le CRM. Mise à jour ultérieure : `sudo /opt/subulxp/crm/deploy/update.sh`.

### Azure Container Apps (recommandé, quasi gratuit avec l'abonnement existant)

L'image est construite par GitHub Actions (`.github/workflows/crm-image.yml`) et publiée sur `ghcr.io/abdelkhalekbakkari/subulxp-crm`
à chaque push sur `main` touchant `crm/`. Le script `crm/deploy/azure.sh` crée un **nouveau resource group** (`rg-subulxp-crm`,
France Central) avec un environnement Container Apps en mode consommation (échelle à zéro), un partage Azure Files pour la base
SQLite (monté avec `nobrl`, journal `DELETE`, une seule réplique) et le Container App. À lancer dans [Azure Cloud Shell](https://shell.azure.com) :

```bash
SCRIPT=https://raw.githubusercontent.com/AbdelkhalekBakkari/subulxp/main/crm/deploy/azure.sh
ADMIN_EMAIL=admin@smartovate.com bash <(curl -fsSL $SCRIPT) deploy
```

Le script affiche l'URL provisoire, le mot de passe admin généré et les deux enregistrements DNS à créer (`CNAME crm` et `TXT asuid.crm`).
Une fois le DNS propagé : `bash <(curl -fsSL $SCRIPT) bind-domain` émet le certificat HTTPS géré par Azure.
Autres commandes : `status`, `backup` (télécharge la base), `update` (redéploie la dernière image).

**CI/CD** : `bash <(curl -fsSL $SCRIPT) cicd` crée une identité managée fédérée avec GitHub (OIDC, aucun secret stocké),
limitée au resource group du CRM, et affiche trois variables à créer dans GitHub (Settings → Secrets and variables → Actions →
Variables) : `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`. Dès qu'elles existent, le workflow « CRM CI/CD »
enchaîne à chaque push sur `main` : tests → image `ghcr.io` taguée par commit → `az containerapp update` → contrôle de santé
sur `https://crm.smartovate.com`. Les pull requests ne lancent que les tests.
Si l'image ghcr.io est privée, rendez le package public (GitHub → Packages → Package settings → Change visibility)
ou passez `GHCR_USER` et `GHCR_TOKEN` (token `read:packages`) au script.

### Plateforme branchée sur GitHub (sans serveur à gérer)

Le dépôt contient la configuration pour trois plateformes qui redéploient à chaque push sur `main` :

| Plateforme | Fichier | Démarche |
|---|---|---|
| Railway | `crm/railway.json` | New Project → Deploy from GitHub repo → Root directory `crm` → Volume monté sur `/data` → variables d'environnement → Settings → Custom domain `crm.smartovate.com` (CNAME fourni). |
| Fly.io | `crm/fly.toml` | `fly launch --copy-config --no-deploy`, `fly volumes create crm_data --size 1`, `fly secrets set SESSION_SECRET=… ADMIN_EMAIL=… ADMIN_PASSWORD=…`, `fly deploy`, `fly certs add crm.smartovate.com`. |
| Render | `crm/render.yaml` | New → Blueprint → dépôt GitHub → renseigner `ADMIN_EMAIL` / `ADMIN_PASSWORD` → Custom domain (CNAME fourni). |

Variables à définir sur la plateforme : `SESSION_SECRET` (32+ caractères), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `TRUST_PROXY=true`, `DATABASE_PATH=/data/crm.db`.
La base SQLite doit être sur un **volume persistant** monté sur `/data`, sinon les données disparaissent à chaque redéploiement.

### Installation manuelle

1. Créer l'enregistrement DNS `A` (ou `AAAA`) `crm.smartovate.com` vers le serveur.
2. Sur le serveur (Docker + Compose installés) :

```bash
git clone https://github.com/AbdelkhalekBakkari/subulxp.git && cd subulxp/crm
cp .env.example .env
```

3. Dans `.env`, définir au minimum `SESSION_SECRET` (32+ caractères aléatoires, `openssl rand -base64 48`),
   `ADMIN_EMAIL`, `ADMIN_PASSWORD` et, si besoin, `CRM_DOMAIN`.
4. Lancer :

```bash
docker compose up -d --build
```

Caddy obtient automatiquement le certificat Let's Encrypt et proxifie vers l'application. La base SQLite est dans le volume `crm-data`
(sauvegarde : `docker compose cp crm:/data/crm.db ./backup-$(date +%F).db`).

Ensuite, l'admin crée les comptes des project managers et des encadrants dans **Utilisateurs** ; un mot de passe est généré
s'il n'est pas fourni, et chacun peut le changer dans **Mon profil**.

## Brancher le formulaire landing (xp.subul.uk)

Dans **Paramètres**, copier l'URL d'intégration et la coller dans la constante `ENDPOINT` du `index.html` de la landing :

```js
const ENDPOINT = "https://crm.smartovate.com/api/public/leads?key=…";
```

Chaque demande crée alors automatiquement un lead (« Nouveau lead », source « Formulaire landing ») avec prénom, nom, email,
WhatsApp, statut, niveau et domaines, tout en continuant à ouvrir WhatsApp pour le candidat.

## Variables d'environnement

| Variable | Description |
|---|---|
| `PORT` | port HTTP (3000) |
| `DATABASE_PATH` | fichier SQLite |
| `SESSION_SECRET` | secret de signature des cookies (obligatoire en production) |
| `SESSION_HOURS` | durée de session (12) |
| `UPLOAD_DIR` | dossier des documents déposés (défaut : dossier de la base + `/uploads`, soit `/data/uploads` en production) |
| `TRUST_PROXY` | `true` derrière Caddy/Nginx (cookies Secure) |
| `INTAKE_ALLOWED_ORIGINS` | origines CORS autorisées pour `/api/public/leads` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | compte admin créé au premier démarrage si la base est vide |

## Sécurité

- Comptes : mots de passe scrypt, politique 10+ caractères, verrouillage 15 min après 8 échecs, limite 10 tentatives / 15 min / IP, vérification à temps constant.
- Sessions : cookie `__Host-` HttpOnly SameSite=Strict Secure, révoquées à la déconnexion, au changement de mot de passe et à la désactivation du compte.
- Anti-CSRF : en-tête `X-Requested-With` + contrôle `Origin`/`Referer` sur toute mutation.
- Autorisations appliquées en SQL par rôle ; journal d'audit de toutes les actions sensibles.
- En-têtes CSP / HSTS / COOP / CORP / nosniff ; limite globale `API_RATE_LIMIT_PER_MINUTE` (600 par défaut) par IP.
- Documents : formats et signatures vérifiés, 15 Mo max, stockage hors du dossier public.
- Pipeline : `npm audit` bloquant, Dependabot, permissions GitHub minimales, déploiement par OIDC sans secret stocké.
- Recommandé côté Azure : une fois le premier admin créé, retirer `ADMIN_PASSWORD` des variables du Container App et activer la sauvegarde du partage `crmdata`.

## API (résumé)

Toutes les routes sous `/api` exigent une session (cookie) et l'en-tête `X-Requested-With: XMLHttpRequest` sur les mutations.

- `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/password`
- `GET /dashboard`, `GET /meta`
- `GET|POST /users`, `PATCH /users/:id`, `GET /users/directory` (admin, sauf directory)
- `GET|POST /students`, `GET|PATCH|DELETE /students/:id`, `POST /students/:id/archive`, `POST /students/:id/activities`, `GET /students/export.csv`, `POST /students/import`
- `GET|POST /students/:id/documents` (dépôt : corps brut + `?type=&name=`), `GET /students/:id/documents/:docId/download`, `DELETE /students/:id/documents/:docId`
- `GET|POST /subjects`, `GET|PATCH|DELETE /subjects/:id`, `POST|DELETE /subjects/:id/students[/:sid]`
- `GET|POST /sessions`, `GET|PATCH|DELETE /sessions/:id`, `PUT /sessions/:id/attendance`, `DELETE /sessions/:id/attendance/:sid`
- `GET /audit`, `GET /settings`, `POST /settings/intake-key/rotate` (admin)
- `POST /public/leads` (clé d'intégration, sans session)
