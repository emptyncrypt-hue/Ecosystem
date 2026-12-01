# GitHub Actions → Google Cloud Workload Identity Federation

This is a standalone Terraform root module. It is intentionally separate from
\`../\` (the CMEK organization-policy module), so a project-level WIF deployment
does not require a Google Cloud organization ID.

It creates:
- A Workload Identity Pool and GitHub OIDC provider.
- A dedicated GitHub deployment service account and a separate Cloud Run runtime service account.
- A repository-ID-bound Workload Identity User binding.
- Cloud Run Developer access, plus a custom role containing only
  \`run.services.getIamPolicy\` and \`run.services.setIamPolicy\`.
- Artifact Registry Reader on only the configured image repository.
- Service Account User on only the dedicated runtime identity.

The trust condition is pinned to immutable GitHub repository ID \`1295627114\`
and owner ID \`300857544\`, \`refs/heads/main\`, the \`workflow_dispatch\` event,
the \`production\` GitHub Environment, and the exact
\`.github/workflows/deploy-cloud-run.yml\` workflow reference. Numeric IDs avoid
repository-name reuse and cybersquatting risks. No service-account key is created.

## Prerequisites

1. A Google Cloud project and an existing Artifact Registry Docker repository
   in that same project.
2. An administration identity with permission to enable APIs, create WIF pools
   and providers, create service accounts, and grant the listed IAM roles.
3. A protected GitHub \`main\` branch and a \`production\` GitHub Environment with
   required reviewers and deployment branch restrictions.
4. An already-built and pushed container image referenced by immutable
   \`@sha256:<digest>\`; this module does not build or publish images.

## Validate and plan

\`\`\`sh
terraform -chdir=config/wif fmt -check
terraform -chdir=config/wif init -backend=false
terraform -chdir=config/wif validate
terraform -chdir=config/wif plan \\
  -var='project_id=YOUR_PROJECT_ID' \\
  -var='artifact_registry_repository=YOUR_ARTIFACT_REPOSITORY'
\`\`\`

Review the plan carefully. It enables IAM, IAM Credentials, STS, Cloud Run and
Artifact Registry APIs and creates IAM resources in the specified project.
It does not deploy a Cloud Run service or modify the CMEK organization policy.
Apply only after approval:

\`\`\`sh
terraform -chdir=config/wif apply \\
  -var='project_id=YOUR_PROJECT_ID' \\
  -var='artifact_registry_repository=YOUR_ARTIFACT_REPOSITORY'
\`\`\`

## Configure GitHub Actions variables

Use Terraform outputs to set repository or environment Actions variables:

- \`GCP_PROJECT_ID\`: exact project ID used by Terraform.
- \`GCP_WIF_PROVIDER\`: output \`github_workload_identity_provider\`.
- \`GCP_DEPLOYER_SERVICE_ACCOUNT\`: output \`github_deployer_service_account\`.
- \`GCP_RUNTIME_SERVICE_ACCOUNT\`: output \`cloud_run_runtime_service_account\`.
- \`GCP_ARTIFACT_REGISTRY_REPOSITORY\`: exact repository name passed as \`artifact_registry_repository\` to Terraform.

Protect the GitHub \`production\` Environment with required reviewers. The
manual-only deployment workflow accepts only immutable Artifact Registry
digests in this project, deploys to Cloud Run with unauthenticated invocation
disabled, and reports the resulting ready revision.

This module provisions identity and IAM configuration only. A successful
Terraform apply does not prove that the GitHub token exchange or a Cloud Run
deployment has succeeded; those require a controlled end-to-end execution and
independent runtime evidence.
