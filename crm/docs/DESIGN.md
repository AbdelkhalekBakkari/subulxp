# CRM Subul XP — conception

## Objectif
Suivre les étudiants de la résidence technique Subul XP (niveau, email, WhatsApp, statut, domaines, sujets, présences)
et organiser la collaboration entre l'**admin global**, les **project managers** et les **encadrants industriels**.

## Architecture
- **Backend** : Node 22 + Express 4, base **SQLite** via `node:sqlite` (aucune dépendance native), accès par requêtes paramétrées uniquement.
- **Frontend** : SPA vanilla (HTML/CSS/JS, sans build), servie par le backend. Tout texte dynamique est échappé (`esc()`), CSP stricte.
- **Déploiement** : conteneur Docker + Caddy (HTTPS automatique) sur `crm.smartovate.com`. Base dans un volume.
- **Intégration landing** : `POST /api/public/leads` reçoit la copie JSON du formulaire xp.subul.uk (clé partagée + CORS restreint + rate limit).

## Modèle de données
| Table | Rôle |
|---|---|
| `users` | comptes internes : `admin`, `project_manager`, `supervisor` ; mot de passe scrypt |
| `sessions` | sessions serveur (token aléatoire, cookie HttpOnly/SameSite=Strict signé HMAC) |
| `students` | fiche étudiant : identité, email, WhatsApp, statut, niveau, école, ville, étape pipeline, source, encadrant, PM, notes |
| `student_domains` | domaines (DevOps, AI & Agents, Cybersecurity, Data Analysis, Full Stack, Cloud, Système embarqué & IoT) |
| `subjects` | sujets de résidence : domaine, encadrant, PM, statut, capacité, dates |
| `student_subjects` | inscriptions étudiant ↔ sujet |
| `lab_sessions` | séances / labs : sujet, encadrant, date, durée, mode, lieu, statut |
| `attendance` | présence par séance et étudiant : `present`, `late`, `absent`, `excused` + note |
| `activities` | timeline par étudiant : note, appel, WhatsApp, email, réunion, changement d'étape, système |
| `documents` | pièces du dossier par étudiant : `cahier_des_charges`, `demande_de_stage`, `convention_de_stage`, `autre` ; fichier stocké sous `UPLOAD_DIR` (volume persistant), nom aléatoire, type MIME et taille |
| `audit_log` | journal de sécurité et de modifications |
| `settings` | clé d'intégration du formulaire landing |

Pipeline : `lead → contacted → lab_scheduled → active → completed / dropped`.

## Permissions
| Action | Admin | Project manager | Encadrant |
|---|---|---|---|
| Gérer les utilisateurs, paramètres, journal d'audit | ✔ | ✖ | ✖ |
| Créer / modifier / archiver des étudiants, import & export CSV | ✔ | ✔ | ✖ (modifie niveau, étape, notes, contact de **ses** étudiants) |
| Supprimer définitivement | ✔ | ✖ | ✖ |
| Voir les étudiants | tous | tous | ceux qui lui sont affectés ou inscrits à ses sujets |
| Sujets | tous | tous | les siens (création possible, affectation à lui-même) |
| Séances et présences | toutes | toutes | les siennes |
| Affecter encadrant / PM | ✔ | ✔ | ✖ |

Le périmètre est appliqué **côté serveur** (`src/scope.js`) dans chaque requête SQL, pas seulement dans l'interface.

## Sécurité
- Hachage scrypt, politique de mot de passe (10+ caractères, lettres et chiffres), vérification à temps constant (hash factice pour
  un email inconnu), rate limit sur la connexion (10 / 15 min / IP+email) et **verrouillage de compte** après 8 échecs en 15 minutes,
  quel que soit l'IP (compteur en base, journalisé `login.locked`). Limite globale de 600 requêtes / minute / IP sur l'API.
- Cookie de session `__Host-sxp_session` en HTTPS (`HttpOnly; SameSite=Strict; Secure; Path=/`), révocation à la déconnexion, au changement de mot de passe et à la désactivation.
- CSRF : SameSite=Strict + en-tête `X-Requested-With` obligatoire sur toute mutation + `Origin`/`Referer` vérifiés contre l'hôte du site quand le navigateur les envoie.
- Validation serveur de chaque champ (schémas dans chaque route, clés inconnues ignorées), réponses sans champs sensibles.
- En-têtes : CSP, HSTS (2 ans, preload), nosniff, frame-ancestors none, COOP/CORP same-origin, Permissions-Policy ; export CSV protégé contre l'injection de formules.
- Chaîne d'approvisionnement : une seule dépendance npm, `npm audit --audit-level=high` bloquant dans le pipeline, Dependabot (npm, GitHub Actions, Docker), permissions minimales par job (OIDC seulement pour le déploiement).
- Journal d'audit : connexions (réussies/échouées), créations, modifications, exports, pointages, dépôts/téléchargements/suppressions de documents.
- Documents : extensions limitées (pdf, doc, docx, png, jpg), signature binaire vérifiée, 15 Mo max, nom de fichier assaini, stockage hors
  du répertoire public sous un nom aléatoire, téléchargement en `attachment` avec le type MIME enregistré, suppression réservée à l'auteur,
  aux PM et aux admins.

## Design system (interface)
Tout est dans `public/styles.css`, organisé en tokens, base, layout, composants, utilitaires, responsive.

- **Tokens** (`:root`) : couleurs de marque et sémantiques, `--font-xs … --font-2xl`, `--space-1 … --space-10` (pas de 4 px),
  `--radius-sm/md/lg/xl/pill`, `--shadow-sm/lg`, `--duration-fast/base`. Aucune valeur de couleur, taille, espacement ou durée
  n'est écrite en dur dans les composants ; seules les largeurs calculées (barres, taux) restent en style inline.
- **Nommage** : `composant` puis `composant-variante` ou `composant-partie` (`btn btn-primary`, `card-header`, `badge badge-active`,
  `timeline-entry timeline-call`, `segmented-present`). Les états sont des pseudo-classes ou des classes `is-*` (`is-loading`).
- **États obligatoires** : hover, `:focus-visible` (anneau bleu SUBUL commun à tous les contrôles), `:disabled` (champs et boutons),
  `aria-invalid` (champs), `is-loading` + `aria-busy` (boutons de soumission via `setLoading()`), `aria-sort` (en-têtes triables),
  `aria-current="page"` (navigation), `aria-labelledby` (modales), `aria-expanded` (menu mobile).
- **Utilitaires** : `.u-nowrap`, `.u-prewrap`, `.u-truncate`, `.u-center`, `.u-self-center`, `.flex-row`, `.mt-*`, `.mb-*`, `.scroll-list`.
  Ils remplacent les styles inline dans `app.js`.
- **Mouvement** : réduit automatiquement avec `prefers-reduced-motion`.
- **Thème sombre** : tokens redéfinis sous `:root[data-theme="dark"]`, choisi par le bouton de la barre latérale (persisté dans
  `localStorage`) ou par la préférence système. La barre latérale et la page de connexion restent sombres dans les deux thèmes.
- **Identité (kit logo SUBUL)** : les couleurs officielles sont exposées telles quelles (`--subul-blue #2450FF`, `--subul-orange #FF6A1F`,
  `--subul-ink #0B0D17`, `--subul-dark #101321`, `--subul-light #F7F9FF`) et déclinées en échelles `--blue-*`, `--orange-*`, `--ink-*`.
  Les composants n'utilisent que les tokens sémantiques : `--primary` (bleu : actions, liens, focus, sélection), `--accent` (orange :
  repère actif de la navigation, compteurs, badges de niveau et d'admin, « aujourd'hui »), `--success/--warning/--danger/--info/--completed`
  avec leurs variantes `-soft`, et `--solid-*` pour les fonds pleins à texte blanc (feuille de présence, toasts). L'orange n'est jamais
  utilisé comme couleur de texte sur fond clair (contraste insuffisant) : `--accent-text` (#B8420A) sert à cela.
  Logos officiels non modifiés dans `public/assets/brand/` : `subul-logo-on-dark.svg` (barre latérale, héros de connexion),
  `subul-logo-primary.svg` (connexion mobile), `subul-icon-blue*.{svg,png}` (favicon, icône tactile, `site.webmanifest`).
  La signature Smartovate (`assets/smartovate-logo.webp`) identifie l'éditeur. Aucun dégradé : aplats bleus (`--cover-band`,
  `--kpi-accent-bg`, `--avatar-bg`) et un seul motif décoratif, la « marche » orange du logo (`.brand-caption::before`).
- **Typographie** : le lettrage du logo est vectorisé (aucune police dans le kit) ; l'interface utilise Plus Jakarta Sans, géométrique et
  proche des formes du logo, avec l'échelle `--font-xs … --font-2xl` et les graisses 400 à 800.
- **Composants v2** : recherche globale (`Ctrl K`, résultats étudiants + sujets), Kanban du pipeline avec glisser-déposer
  (`PATCH /students/:id` sur `stage`), en-tête de fiche `cover` avec anneau de présence et onglets, cartes de sujets avec jauge de
  capacité, feuille de présence avec compteurs en direct, états vides illustrés (`emptyState()`), squelettes de chargement.
- **Dataviz** (skill dataviz) : entonnoir du pipeline en rampe séquentielle bleue SUBUL (`--seq-1 … --seq-6`), anneau de domaines en palette catégorielle
  validée (`--series-1 … --series-7`, ordre fixe = ordre des domaines, légende + valeurs directes + infobulles), mini-courbe
  hebdomadaire mono-série, anneaux de taux de présence. Les textes gardent les couleurs de texte, jamais celles des séries.
