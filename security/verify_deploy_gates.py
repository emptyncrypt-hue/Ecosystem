from pathlib import Path
import re
import sys

checks = {
    ".github/workflows/deploy-cloud-run.yml": [
        (r"if:\\s*github\\.ref == ['\"]refs/heads/main['\"]", "main-only deployment"),
        (r"environment:\\s*production", "protected production environment"),
        (r"cancel-in-progress:\\s*false", "non-cancelling deployment concurrency"),
        (r'\\[\\[ "\\$SERVICE_NAME" == "plammih" \\]\\]', "plammih service pin"),
        (r'\\[\\[ "\\$REGION" == "europe-west3" \\]\\]', "europe-west3 runtime pin"),
        (r"@sha256:\\[a-f0-9\\]\\{64\\}", "immutable image digest validation"),
        (r"id-token:\\s*write", "OIDC identity federation"),
    ],
    ".github/workflows/deploy-seo-agent.yml": [
        (r"if:\\s*github\\.ref == ['\"]refs/heads/main['\"]", "main-only deployment"),
        (r"environment:\\s*seo-production", "protected SEO environment"),
        (r"cancel-in-progress:\\s*false", "non-cancelling deployment concurrency"),
    ],
    ".github/workflows/connect-seo-website.yml": [
        (r"if:\\s*github\\.ref == ['\"]refs/heads/main['\"]", "main-only injector connection"),
        (r"environment:\\s*seo-production", "protected SEO environment"),
        (r"cancel-in-progress:\\s*false", "non-cancelling deployment concurrency"),
    ],
}

errors = []
for filename, required in checks.items():
    path = Path(filename)
    if not path.is_file():
        errors.append(f"{filename}: missing")
        continue
    content = path.read_text(encoding="utf-8")
    for pattern, label in required:
        if not re.search(pattern, content):
            errors.append(f"{filename}: missing {label}")
        else:
            print(f"PASS {filename}: {label}")

if errors:
    print("\\n".join(f"FAIL {error}" for error in errors), file=sys.stderr)
    sys.exit(1)
print("All deployment security gate checks passed.")
