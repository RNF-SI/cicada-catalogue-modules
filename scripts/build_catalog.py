#!/usr/bin/env python3
"""
Générateur du catalogue statique des modules CICADA (`site/catalog.json`).

Lit `registry.json`, récupère les métadonnées OCI (`LABEL org.cicada.module.*`)
dans le `Dockerfile` ainsi que les GitHub Releases de chaque dépôt déclaré,
valide la conformité avec la liste blanche de registres GHCR et produit un
fichier `catalog.json` consommable à la fois par la page vitrine GitHub Pages
et par les instances CICADA.

Aucune dépendance tierce : bibliothèque standard Python 3 uniquement.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shlex
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

LABEL_PREFIX = "org.cicada.module."
VALID_COLORS = frozenset({"primary", "salmon", "terra-cotta", "yellow"})
RE_ICON = re.compile(r"^fi-rr-[a-z0-9-]+$")
RE_REPO = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
RE_CODE = re.compile(r"^[a-z][a-z0-9_-]{1,49}$")
RE_SEMVER_TAG = re.compile(r"^v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$")
GITHUB_API_BASE = "https://api.github.com"
MAX_RELEASES_HISTORY = 20


class CatalogBuildError(Exception):
    """Erreur levée lors de la validation ou de la génération du catalogue."""


def normalize_code(value: str) -> str:
    code = re.sub(r"[^a-z0-9_-]+", "_", (value or "").lower().strip()).strip("_-")
    return code[:50]


def _join_dockerfile_continuations(content: str) -> list[str]:
    """Assemble les lignes continuées par `\\` dans un Dockerfile."""
    logical_lines: list[str] = []
    buffer: list[str] = []
    for raw_line in content.splitlines():
        stripped = raw_line.strip()
        if not buffer and (not stripped or stripped.startswith("#")):
            continue
        if stripped.endswith("\\"):
            buffer.append(stripped[:-1].rstrip())
        else:
            buffer.append(stripped)
            logical_lines.append(" ".join(part for part in buffer if part))
            buffer = []
    if buffer:
        logical_lines.append(" ".join(part for part in buffer if part))
    return logical_lines


def parse_dockerfile_labels(content: str) -> dict[str, str]:
    """Extrait tous les `LABEL` OCI d'un Dockerfile (mono ou multi-paires)."""
    labels: dict[str, str] = {}
    for line in _join_dockerfile_continuations(content):
        if not re.match(r"^LABEL\s+", line, re.IGNORECASE):
            continue
        rest = re.sub(r"^LABEL\s+", "", line, count=1, flags=re.IGNORECASE).strip()
        if not rest:
            continue
        try:
            tokens = shlex.split(rest, posix=True)
        except ValueError:
            # Repli robuste sur regex si une ligne contient des guillemets non standards
            for match in re.finditer(r'([A-Za-z0-9._-]+)\s*=\s*"([^"]*)"', rest):
                labels[match.group(1)] = match.group(2)
            continue

        # Syntaxe moderne `LABEL k1=v1 k2="v2"` ou ancienne `LABEL k v`
        if any("=" in tok for tok in tokens):
            for tok in tokens:
                if "=" in tok:
                    key, val = tok.split("=", 1)
                    if key:
                        labels[key.strip()] = val
        elif len(tokens) >= 2:
            labels[tokens[0].strip()] = " ".join(tokens[1:])
    return labels


def extract_oci_metadata(labels: dict[str, str], repository: str) -> dict[str, Any]:
    """Normalise les labels `org.cicada.module.*` selon le contrat CICADA."""

    def _lbl(key: str, default: str = "") -> str:
        val = labels.get(f"{LABEL_PREFIX}{key}")
        return str(val).strip() if val is not None else default

    raw_code = _lbl("code")
    if not raw_code:
        raise CatalogBuildError(
            f"Le Dockerfile de {repository} ne déclare pas LABEL {LABEL_PREFIX}code."
        )
    code = normalize_code(raw_code)
    if not RE_CODE.match(code):
        raise CatalogBuildError(
            f"Code module OCI invalide pour {repository} : {code!r}."
        )

    name = (_lbl("name") or code.replace("_", " ").replace("-", " ").title())[:100]
    description = _lbl("description")
    version = (_lbl("version") or "0.1.0")[:50]

    icon = _lbl("icon", "fi-rr-box")
    if not RE_ICON.match(icon):
        icon = "fi-rr-box"

    color = _lbl("color", "primary")
    if color not in VALID_COLORS:
        color = "primary"

    port = 8080
    raw_port = _lbl("port")
    if raw_port.isdigit() and 1 <= int(raw_port) <= 65535:
        port = int(raw_port)

    requires_access = _lbl("requires_access", "false").lower() in ("1", "true", "yes", "oui")
    access_mode = _lbl("access_mode", "module").lower()
    if access_mode not in ("module", "resource"):
        access_mode = "module"

    database = _lbl("database", "").lower()
    if database not in ("", "postgres"):
        database = ""

    storage = _lbl("storage", "").lower()
    if storage not in ("", "volume"):
        storage = ""

    memory = _lbl("memory", "512M") or "512M"
    cpus = _lbl("cpus", "1.0") or "1.0"

    return {
        "code": code,
        "name": name,
        "description": description,
        "version": version,
        "ui": {
            "icon": icon,
            "color": color,
        },
        "runtime": {
            "port": port,
            "requires_access": requires_access,
            "access_mode": access_mode,
            "database": database,
            "storage": storage,
            "memory": memory,
            "cpus": cpus,
        },
    }


def extract_archive_info(release: dict[str, Any]) -> dict[str, Any] | None:
    """Identifie l'archive `.tar.gz` et son empreinte `.sha256` parmi les assets d'une release."""
    assets = release.get("assets") or []
    tarball: dict[str, Any] | None = None
    sha256_url: str | None = None

    for asset in assets:
        if not isinstance(asset, dict):
            continue
        name = str(asset.get("name") or "")
        url = str(asset.get("browser_download_url") or "")
        if not url.startswith("https://"):
            continue
        if name.endswith(".tar.gz") and tarball is None:
            tarball = {
                "name": name,
                "url": url,
                "size_bytes": asset.get("size") if isinstance(asset.get("size"), int) else None,
            }

    if tarball is None:
        return None

    expected_sha = f"{tarball['name']}.sha256"
    for asset in assets:
        if not isinstance(asset, dict):
            continue
        name = str(asset.get("name") or "")
        url = str(asset.get("browser_download_url") or "")
        if not url.startswith("https://"):
            continue
        if name == expected_sha or (sha256_url is None and name.endswith(".sha256")):
            sha256_url = url

    tarball["sha256_url"] = sha256_url
    return tarball


def normalize_release_version(tag_name: str, fallback: str) -> str:
    tag = (tag_name or "").strip()
    match = RE_SEMVER_TAG.match(tag)
    if match:
        return match.group(1)
    return tag.lstrip("v") or fallback


def validate_allowed_registry(image_ref: str, allowed_registries: list[str]) -> None:
    prefixes = [p.strip().rstrip("/") + "/" for p in allowed_registries if p and p.strip()]
    if not prefixes or not any(image_ref.startswith(p) for p in prefixes):
        raise CatalogBuildError(
            f"Référence GHCR « {image_ref} » hors liste blanche ({', '.join(prefixes)})."
        )


def github_api_get(path: str, token: str | None = None) -> Any:
    url = f"{GITHUB_API_BASE}{path}"
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "cicada-catalogue-modules-builder/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers, method="GET")
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw)


def fetch_github_releases(repository: str, token: str | None = None) -> list[dict[str, Any]]:
    try:
        data = github_api_get(f"/repos/{repository}/releases?per_page=20", token=token)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return []
        raise CatalogBuildError(
            f"Erreur HTTP {exc.code} lors de la lecture des releases de {repository}."
        ) from exc
    except urllib.error.URLError as exc:
        raise CatalogBuildError(
            f"Impossible de joindre l'API GitHub pour {repository} : {exc.reason}"
        ) from exc

    if not isinstance(data, list):
        return []
    published = [r for r in data if isinstance(r, dict) and not r.get("draft")]
    stable = [r for r in published if not r.get("prerelease")]
    return stable or published


def fetch_github_dockerfile(
    repository: str,
    ref: str | None = None,
    token: str | None = None,
) -> str:
    query = f"?ref={urllib.parse.quote(ref, safe='')}" if ref else ""
    try:
        data = github_api_get(f"/repos/{repository}/contents/Dockerfile{query}", token=token)
    except urllib.error.HTTPError as exc:
        if ref and exc.code == 404:
            return fetch_github_dockerfile(repository, ref=None, token=token)
        raise CatalogBuildError(
            f"Impossible de lire Dockerfile dans {repository} (HTTP {exc.code})."
        ) from exc
    except urllib.error.URLError as exc:
        raise CatalogBuildError(
            f"Impossible de joindre l'API GitHub pour {repository} : {exc.reason}"
        ) from exc

    encoded = data.get("content") if isinstance(data, dict) else None
    if not encoded:
        raise CatalogBuildError(f"Contenu Dockerfile absent pour {repository}.")
    return base64.b64decode(encoded).decode("utf-8")


def build_module_entry(
    entry: dict[str, Any],
    *,
    allowed_registries: list[str],
    category_labels: dict[str, str],
    dockerfile_content: str,
    releases: list[dict[str, Any]],
) -> dict[str, Any]:
    """Assemble et valide l'entrée complète d'un module pour `catalog.json`."""
    repository = str(entry.get("repository") or "").strip()
    if not RE_REPO.match(repository):
        raise CatalogBuildError(f"Nom de dépôt GitHub invalide : {repository!r}.")

    repo_lower = repository.lower()
    package_name = repo_lower.split("/", 1)[1]
    labels = parse_dockerfile_labels(dockerfile_content)
    oci = extract_oci_metadata(labels, repository)

    latest_release = releases[0] if releases else None
    if latest_release:
        tag = str(latest_release.get("tag_name") or f"v{oci['version']}")
        version = normalize_release_version(tag, oci["version"])
        published_at = latest_release.get("published_at") or latest_release.get("created_at")
        release_url = str(
            latest_release.get("html_url")
            or f"https://github.com/{repository}/releases/tag/{tag}"
        )
        release_notes = str(latest_release.get("body") or "").strip()
        archive = extract_archive_info(latest_release)
    else:
        version = oci["version"]
        tag = f"v{version}"
        published_at = None
        release_url = f"https://github.com/{repository}/releases/tag/{tag}"
        release_notes = ""
        archive_name = f"{package_name}-{version}.tar.gz"
        archive = {
            "name": archive_name,
            "url": f"https://github.com/{repository}/releases/download/{tag}/{archive_name}",
            "sha256_url": f"https://github.com/{repository}/releases/download/{tag}/{archive_name}.sha256",
            "size_bytes": None,
        }

    image_ref = f"ghcr.io/{repo_lower}:{version}"
    image_latest_ref = f"ghcr.io/{repo_lower}:latest"
    validate_allowed_registry(image_ref, allowed_registries)
    validate_allowed_registry(image_latest_ref, allowed_registries)

    history: list[dict[str, Any]] = []
    for rel in releases[:MAX_RELEASES_HISTORY]:
        rel_tag = str(rel.get("tag_name") or "").strip()
        if not rel_tag:
            continue
        rel_ver = normalize_release_version(rel_tag, oci["version"])
        rel_archive = extract_archive_info(rel)
        history.append(
            {
                "version": rel_ver,
                "tag": rel_tag,
                "published_at": rel.get("published_at") or rel.get("created_at"),
                "image_ref": f"ghcr.io/{repo_lower}:{rel_ver}",
                "release_url": str(
                    rel.get("html_url")
                    or f"https://github.com/{repository}/releases/tag/{rel_tag}"
                ),
                "archive_name": rel_archive["name"] if rel_archive else None,
                "archive_url": rel_archive["url"] if rel_archive else None,
                "archive_sha256_url": rel_archive["sha256_url"] if rel_archive else None,
                "archive_size_bytes": rel_archive["size_bytes"] if rel_archive else None,
            }
        )

    if not history:
        history.append(
            {
                "version": version,
                "tag": tag,
                "published_at": published_at,
                "image_ref": image_ref,
                "release_url": release_url,
                "archive_name": archive["name"] if archive else None,
                "archive_url": archive["url"] if archive else None,
                "archive_sha256_url": archive["sha256_url"] if archive else None,
                "archive_size_bytes": archive["size_bytes"] if archive else None,
            }
        )

    category_id = str(entry.get("category") or "outils").strip()
    category_label = category_labels.get(category_id, category_id.capitalize())
    highlights = [
        str(item).strip()
        for item in (entry.get("highlights") or [])
        if str(item).strip()
    ]

    return {
        "code": oci["code"],
        "name": oci["name"],
        "description": oci["description"],
        "version": version,
        "tag": tag,
        "published_at": published_at,
        "official": bool(entry.get("official", False)),
        "category": category_id,
        "category_label": category_label,
        "maintainer": str(entry.get("maintainer") or repository.split("/", 1)[0]).strip(),
        "license": str(entry.get("license") or "GPL-3.0").strip(),
        "min_cicada_version": str(entry.get("min_cicada_version") or "0.1.0").strip(),
        "highlights": highlights,
        "repository": repository,
        "repository_url": f"https://github.com/{repository}",
        "release_url": release_url,
        "ghcr_package_url": f"https://github.com/{repository}/pkgs/container/{package_name}",
        "image_ref": image_ref,
        "image_latest_ref": image_latest_ref,
        "archive": archive,
        "ui": oci["ui"],
        "runtime": oci["runtime"],
        "release_notes": release_notes,
        "releases": history,
    }


def build_catalog(
    registry: dict[str, Any],
    *,
    token: str | None = None,
    local_dockerfiles: dict[str, Path] | None = None,
    offline: bool = False,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """Construit l'objet complet `catalog.json` à partir de `registry.json`."""
    allowed_registries = list(registry.get("allowed_registries") or ["ghcr.io/rnf-si/"])
    categories = [
        {"id": str(cat["id"]), "label": str(cat["label"])}
        for cat in (registry.get("categories") or [])
        if isinstance(cat, dict) and cat.get("id") and cat.get("label")
    ]
    category_labels = {cat["id"]: cat["label"] for cat in categories}
    local_map = {k.lower(): v for k, v in (local_dockerfiles or {}).items()}

    modules: list[dict[str, Any]] = []
    seen_codes: set[str] = set()

    for raw_entry in registry.get("modules") or []:
        if not isinstance(raw_entry, dict):
            continue
        repository = str(raw_entry.get("repository") or "").strip()
        local_df_path = local_map.get(repository.lower())

        if offline:
            if not local_df_path:
                raise CatalogBuildError(
                    f"Mode hors-ligne actif mais aucun --local-dockerfile fourni pour {repository}."
                )
            releases: list[dict[str, Any]] = []
            dockerfile_content = local_df_path.read_text(encoding="utf-8")
        else:
            releases = fetch_github_releases(repository, token=token)
            ref = str(releases[0].get("tag_name")) if releases else None
            if local_df_path:
                dockerfile_content = local_df_path.read_text(encoding="utf-8")
            else:
                dockerfile_content = fetch_github_dockerfile(repository, ref=ref, token=token)

        mod = build_module_entry(
            raw_entry,
            allowed_registries=allowed_registries,
            category_labels=category_labels,
            dockerfile_content=dockerfile_content,
            releases=releases,
        )
        if mod["code"] in seen_codes:
            raise CatalogBuildError(f"Code de module en doublon dans le catalogue : {mod['code']}.")
        seen_codes.add(mod["code"])
        modules.append(mod)

    modules.sort(key=lambda m: (not m["official"], m["name"].lower()))

    timestamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "schema_version": int(registry.get("schema_version") or 1),
        "generated_at": timestamp,
        "source_repository": str(
            registry.get("source_repository") or "RNF-SI/cicada-catalogue-modules"
        ),
        "allowed_registries": allowed_registries,
        "categories": categories,
        "modules": modules,
    }


def _parse_local_dockerfile_args(items: list[str] | None) -> dict[str, Path]:
    mapping: dict[str, Path] = {}
    for item in items or []:
        if "=" not in item:
            raise CatalogBuildError(
                f"Format --local-dockerfile invalide ({item!r}) : attendu OWNER/REPO=/chemin/Dockerfile."
            )
        repo, path_str = item.split("=", 1)
        path = Path(path_str).expanduser().resolve()
        if not path.is_file():
            raise CatalogBuildError(f"Dockerfile local introuvable : {path}")
        mapping[repo.strip()] = path
    return mapping


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Génère site/catalog.json à partir de registry.json et de l'API GitHub."
    )
    parser.add_argument(
        "--registry",
        default="registry.json",
        help="Chemin vers registry.json (défaut : registry.json).",
    )
    parser.add_argument(
        "--output",
        default="site/catalog.json",
        help="Chemin du fichier catalog.json à générer (défaut : site/catalog.json).",
    )
    parser.add_argument(
        "--local-dockerfile",
        action="append",
        default=[],
        help="Remplace la lecture GitHub du Dockerfile : OWNER/REPO=/chemin/Dockerfile.",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Ne contacte pas l'API GitHub (nécessite --local-dockerfile pour chaque module).",
    )
    args = parser.parse_args(argv)

    registry_path = Path(args.registry)
    output_path = Path(args.output)
    registry = json.loads(registry_path.read_text(encoding="utf-8"))
    local_dockerfiles = _parse_local_dockerfile_args(args.local_dockerfile)
    token = os.environ.get("GITHUB_TOKEN", "").strip() or None

    catalog = build_catalog(
        registry,
        token=token,
        local_dockerfiles=local_dockerfiles,
        offline=args.offline,
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Catalogue généré : {output_path} ({len(catalog['modules'])} module(s)).")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except CatalogBuildError as exc:
        print(f"Erreur : {exc}", file=sys.stderr)
        raise SystemExit(1)
