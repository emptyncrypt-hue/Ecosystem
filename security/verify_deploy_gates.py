from pathlib import Path
import re
import sys

checks = {
    ".github/workflows/deploy-cloud-run.yml": [
        ("if: github.ref == 'refs/heads/main'", "main-only deployment"),
        ("environment: production", "protected production environment"),
        ("cancel-in-progress: false", "non-cancelling deployment concurrency"),
        ('[[ "$SERVICE_NAME" == "plammih" ]]', "plammih service pin"),
        ('[[ "$REGION" == "europe-west3" ]]', "europe-west3 runtime pin"),
        ("id-token: write", "OIDC identity federation"),
    ],
    ".github/workflows/deploy-seo-agent.yml": [
        ("if: github.ref == 'refs/heads/main'", "main-only deployment"),
        ("environment: seo-production", "protected SEO environment"),
        ("cancel-in-progress: false", "non-cancelling deployment concurrency"),
    ],
    ".github/workflows/connect-seo-website.yml": [
        ("if: github.ref == 'refs/heads/main'", "main-only injector connection"),
        ("environment: seo-production", "protected SEO environment"),
        ("cancel-in-progress: false", "non-cancelling deployment concurrency"),
    ],
}

errors = []
for filename, required in checks.items():
    path = Path(filename)
    if not path.is_file():
        errors.append(f"{filename}: missing")
        continue
    content = path.read_text(encoding="utf-8")
    for needle, label in required:
        if needle not in content:
            errors.append(f"{filename}: missing {label}")
        else:
            print(f"PASS {filename}: {label}")

cloud_run = Path(".github/workflows/deploy-cloud-run.yml").read_text(encoding="utf-8")
if not re.search(r"@sha256:\\[a-f0-9\\]\\{64\\}", cloud_run):
    errors.append("deploy-cloud-run.yml: immutable image digest validation")

if errors:
    print("\n".join(f"FAIL {error}" for error in errors), file=sys.stderr)
    sys.exit(1)
print("All deployment security gate checks passed.")
