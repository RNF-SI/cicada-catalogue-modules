import json
import tempfile
import unittest
from pathlib import Path

from scripts.build_catalog import (
    CatalogBuildError,
    build_catalog,
    build_module_entry,
    extract_archive_info,
    extract_oci_metadata,
    parse_dockerfile_labels,
)

SAMPLE_DOCKERFILE = """
FROM python:3.12-slim

LABEL org.cicada.module.code="zonages_reglementaires"
LABEL org.cicada.module.name="Zonages réglementaires"
LABEL org.cicada.module.description="Bancarisation PostgreSQL/PostGIS des textes, zones géographiques et dispositions réglementaires."
LABEL org.cicada.module.version="0.3.0"
LABEL org.cicada.module.icon="fi-rr-layers"
LABEL org.cicada.module.color="primary"
LABEL org.cicada.module.port="8080"
LABEL org.cicada.module.requires_access="true"
LABEL org.cicada.module.access_mode="resource"
LABEL org.cicada.module.database="postgres"
LABEL org.cicada.module.storage="volume"
LABEL org.cicada.module.memory="512M"
LABEL org.cicada.module.cpus="1.0"
"""

SAMPLE_RELEASE = {
    "tag_name": "v0.3.0",
    "published_at": "2026-12-21T09:15:00Z",
    "html_url": "https://github.com/RNF-SI/cicada-module-zonage-reglementaire/releases/tag/v0.3.0",
    "body": "### Nouveautés\n- Publication initiale GHCR et archive hors-ligne.",
    "assets": [
        {
            "name": "cicada-module-zonage-reglementaire-0.3.0.tar.gz",
            "browser_download_url": "https://github.com/RNF-SI/cicada-module-zonage-reglementaire/releases/download/v0.3.0/cicada-module-zonage-reglementaire-0.3.0.tar.gz",
            "size": 48234567,
        },
        {
            "name": "cicada-module-zonage-reglementaire-0.3.0.tar.gz.sha256",
            "browser_download_url": "https://github.com/RNF-SI/cicada-module-zonage-reglementaire/releases/download/v0.3.0/cicada-module-zonage-reglementaire-0.3.0.tar.gz.sha256",
            "size": 118,
        },
    ],
}


class TestBuildCatalog(unittest.TestCase):
    def test_parse_dockerfile_labels_single_and_multiline(self) -> None:
        dockerfile = """
        # Commentaire
        LABEL org.cicada.module.code="test_mod" \\
              org.cicada.module.name="Module Test" \\
              org.cicada.module.port="9000"
        LABEL org.cicada.module.color="salmon"
        """
        labels = parse_dockerfile_labels(dockerfile)
        self.assertEqual(labels["org.cicada.module.code"], "test_mod")
        self.assertEqual(labels["org.cicada.module.name"], "Module Test")
        self.assertEqual(labels["org.cicada.module.port"], "9000")
        self.assertEqual(labels["org.cicada.module.color"], "salmon")

    def test_extract_oci_metadata_defaults_and_sanitization(self) -> None:
        labels = {
            "org.cicada.module.code": "Mon-Module",
            "org.cicada.module.icon": "invalid-icon",
            "org.cicada.module.color": "blue",
            "org.cicada.module.port": "99999",
            "org.cicada.module.database": "mysql",
            "org.cicada.module.storage": "host",
            "org.cicada.module.access_mode": "unknown",
        }
        meta = extract_oci_metadata(labels, "RNF-SI/cicada-module-test")
        self.assertEqual(meta["code"], "mon-module")
        self.assertEqual(meta["ui"]["icon"], "fi-rr-box")
        self.assertEqual(meta["ui"]["color"], "primary")
        self.assertEqual(meta["runtime"]["port"], 8080)
        self.assertEqual(meta["runtime"]["database"], "")
        self.assertEqual(meta["runtime"]["storage"], "")
        self.assertEqual(meta["runtime"]["access_mode"], "module")

    def test_extract_oci_metadata_requires_code(self) -> None:
        with self.assertRaises(CatalogBuildError):
            extract_oci_metadata({}, "RNF-SI/cicada-module-sans-code")

    def test_extract_archive_info(self) -> None:
        archive = extract_archive_info(SAMPLE_RELEASE)
        self.assertIsNotNone(archive)
        assert archive is not None
        self.assertEqual(archive["name"], "cicada-module-zonage-reglementaire-0.3.0.tar.gz")
        self.assertEqual(archive["size_bytes"], 48234567)
        self.assertTrue(archive["sha256_url"].endswith(".tar.gz.sha256"))

    def test_build_module_entry_complete(self) -> None:
        entry = {
            "repository": "RNF-SI/cicada-module-zonage-reglementaire",
            "official": True,
            "category": "reglementation",
            "maintainer": "Réserves Naturelles de France (RNF-SI)",
            "license": "GPL-3.0",
            "min_cicada_version": "0.1.0",
            "highlights": ["Standard ZPF"],
        }
        mod = build_module_entry(
            entry,
            allowed_registries=["ghcr.io/rnf-si/"],
            category_labels={"reglementation": "Réglementation"},
            dockerfile_content=SAMPLE_DOCKERFILE,
            releases=[SAMPLE_RELEASE],
        )
        self.assertEqual(mod["code"], "zonages_reglementaires")
        self.assertEqual(mod["version"], "0.3.0")
        self.assertEqual(
            mod["image_ref"],
            "ghcr.io/rnf-si/cicada-module-zonage-reglementaire:0.3.0",
        )
        self.assertEqual(
            mod["image_latest_ref"],
            "ghcr.io/rnf-si/cicada-module-zonage-reglementaire:latest",
        )
        self.assertEqual(mod["category_label"], "Réglementation")
        self.assertEqual(mod["runtime"]["database"], "postgres")
        self.assertEqual(mod["runtime"]["storage"], "volume")
        self.assertTrue(mod["runtime"]["requires_access"])
        self.assertEqual(mod["runtime"]["access_mode"], "resource")
        self.assertEqual(len(mod["releases"]), 1)
        self.assertEqual(
            mod["releases"][0]["archive_name"],
            "cicada-module-zonage-reglementaire-0.3.0.tar.gz",
        )
        self.assertTrue(mod["releases"][0]["archive_sha256_url"].endswith(".tar.gz.sha256"))

    def test_build_module_entry_multiple_releases_history(self) -> None:
        release_32 = {
            **SAMPLE_RELEASE,
            "tag_name": "v0.3.2",
            "published_at": "2026-12-22T10:00:00Z",
            "html_url": "https://github.com/RNF-SI/cicada-module-zonage-reglementaire/releases/tag/v0.3.2",
            "assets": [
                {
                    "name": "cicada-module-zonage-reglementaire-0.3.2.tar.gz",
                    "browser_download_url": "https://github.com/RNF-SI/cicada-module-zonage-reglementaire/releases/download/v0.3.2/cicada-module-zonage-reglementaire-0.3.2.tar.gz",
                    "size": 50000000,
                },
                {
                    "name": "cicada-module-zonage-reglementaire-0.3.2.tar.gz.sha256",
                    "browser_download_url": "https://github.com/RNF-SI/cicada-module-zonage-reglementaire/releases/download/v0.3.2/cicada-module-zonage-reglementaire-0.3.2.tar.gz.sha256",
                    "size": 118,
                },
            ],
        }
        entry = {
            "repository": "RNF-SI/cicada-module-zonage-reglementaire",
            "official": True,
            "category": "reglementation",
        }
        mod = build_module_entry(
            entry,
            allowed_registries=["ghcr.io/rnf-si/"],
            category_labels={"reglementation": "Réglementation"},
            dockerfile_content=SAMPLE_DOCKERFILE,
            releases=[release_32, SAMPLE_RELEASE],
        )
        self.assertEqual(mod["version"], "0.3.2")
        self.assertEqual([r["version"] for r in mod["releases"]], ["0.3.2", "0.3.0"])
        self.assertEqual(
            mod["releases"][1]["image_ref"],
            "ghcr.io/rnf-si/cicada-module-zonage-reglementaire:0.3.0",
        )
        self.assertEqual(
            mod["releases"][1]["archive_name"],
            "cicada-module-zonage-reglementaire-0.3.0.tar.gz",
        )
        self.assertTrue(mod["releases"][1]["archive_sha256_url"].endswith("0.3.0.tar.gz.sha256"))

    def test_reject_disallowed_registry(self) -> None:
        entry = {"repository": "evil-org/cicada-module-fake", "official": False}
        with self.assertRaises(CatalogBuildError):
            build_module_entry(
                entry,
                allowed_registries=["ghcr.io/rnf-si/"],
                category_labels={},
                dockerfile_content=SAMPLE_DOCKERFILE,
                releases=[SAMPLE_RELEASE],
            )

    def test_build_catalog_offline_and_registry_file(self) -> None:
        root = Path(__file__).resolve().parent.parent
        registry = json.loads((root / "registry.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as tmpdir:
            df_path = Path(tmpdir) / "Dockerfile"
            df_path.write_text(SAMPLE_DOCKERFILE, encoding="utf-8")
            catalog = build_catalog(
                registry,
                local_dockerfiles={"RNF-SI/cicada-module-zonage-reglementaire": df_path},
                offline=True,
                generated_at="2026-12-21T10:00:00Z",
            )
        self.assertEqual(catalog["schema_version"], 1)
        self.assertEqual(catalog["generated_at"], "2026-12-21T10:00:00Z")
        self.assertEqual(len(catalog["modules"]), 1)
        self.assertEqual(catalog["modules"][0]["code"], "zonages_reglementaires")
        self.assertTrue(
            catalog["modules"][0]["archive"]["url"].endswith(
                "/cicada-module-zonage-reglementaire-0.3.0.tar.gz"
            )
        )


if __name__ == "__main__":
    unittest.main()
