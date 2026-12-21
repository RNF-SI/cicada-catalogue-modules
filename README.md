# Catalogue des modules CICADA

Ce dépôt maintient le catalogue officiel des modules externes Docker pour **CICADA** et publie sur **GitHub Pages** :

- **Page vitrine publique** : `https://rnf-si.github.io/cicada-catalogue-modules/`
- **Index JSON consommé par CICADA** : `https://rnf-si.github.io/cicada-catalogue-modules/catalog.json`

Les images Docker sont hébergées sur **GitHub Container Registry (GHCR)** (`ghcr.io/rnf-si/...`) et les archives hors-ligne (`.tar.gz` + `.sha256`) sur les **GitHub Releases** de chaque dépôt de module.

## Activation de GitHub Pages (première mise en service)

1. Poussez la branche `main` sur `RNF-SI/cicada-catalogue-modules`.
2. Dans GitHub, ouvrez **Settings → Pages**.
3. Dans **Build and deployment → Source**, sélectionnez **GitHub Actions**.
4. Lancez (ou laissez se terminer) le workflow **Générer et déployer le catalogue (GitHub Pages)**.

> Vérifiez que chaque dépôt de module référencé dans `registry.json` ainsi que son **package GHCR** sont en visibilité **Public** sur GitHub.

## Test en local

```bash
# 1. Lancer les tests unitaires
python3 -m unittest discover -s tests -v

# 2. Générer site/catalog.json (en ligne via l'API GitHub)
python3 scripts/build_catalog.py --registry registry.json --output site/catalog.json

# Ou hors-ligne à partir d'un Dockerfile local :
python3 scripts/build_catalog.py \
  --offline \
  --local-dockerfile RNF-SI/cicada-module-zonage-reglementaire=../cicada-module-zonages-reglementaires/Dockerfile \
  --output site/catalog.json

# 3. Servir le site localement
python3 -m http.server -d site 8090
# Puis ouvrir http://localhost:8090
```

## Référencer un nouveau module

1. Assurez-vous que le `Dockerfile` du module déclare les labels OCI `org.cicada.module.*` attendus par CICADA (`code`, `name`, `description`, `version`, `icon`, `color`, `port`, `requires_access`, `access_mode`, `database`, `storage`, `memory`, `cpus`) et s'exécute sous un utilisateur non-root.
2. Publiez une release sur GitHub (image GHCR publique + archive `.tar.gz` et `.sha256`).
3. Ouvrez une demande via le [formulaire « Proposer un module »](https://github.com/RNF-SI/cicada-catalogue-modules/issues/new?template=proposer-module.yml) (ou proposez directement une Pull Request sur [`registry.json`](registry.json)).
4. Une fois validé et fusionné sur `main`, GitHub Actions met automatiquement à jour `catalog.json` et la page vitrine (puis chaque jour à 05:00 UTC ou via `repository_dispatch: module-released`).

### Déclenchement immédiat depuis un dépôt de module

Pour reconstruire le catalogue dès la publication d'une nouvelle release d'un module sans attendre le cron quotidien (05:00 UTC) :

1. Créez un **Fine-grained Personal Access Token** GitHub ciblant uniquement `RNF-SI/cicada-catalogue-modules` avec la permission **Contents : Read and write**.
2. Enregistrez-le comme secret GitHub Actions **`CATALOG_DISPATCH_TOKEN`** (au niveau de l'organisation `RNF-SI` ou du dépôt du module).
3. En fin de workflow de release du module, appelez `POST https://api.github.com/repos/RNF-SI/cicada-catalogue-modules/dispatches` avec `{"event_type": "module-released"}`.
