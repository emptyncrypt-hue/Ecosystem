# Google Cloud CMEK organization policy

This Terraform configuration enforces `gcp.restrictNonCmekServices` for Compute
Engine (`compute.googleapis.com`) and Cloud Storage (`storage.googleapis.com`) at
the specified organization. Its deny list blocks creation of supported resources
without customer-managed encryption keys. Cloud Storage buckets must have a
default Cloud KMS key. Existing resources are not retroactively encrypted. See
[Google's CMEK organization policy documentation](https://docs.cloud.google.com/kms/docs/cmek-org-policy).

Use Terraform 1.5 or newer, below 2.0. The Google provider is pinned to 6.49.2.
`organization_id` is the numeric ID without the `organizations/` prefix;
`project_id` identifies the Google Cloud administration project used by the
provider. This directory is a standalone Terraform root module.

Before planning or applying, provide Application Default Credentials or an
impersonated service account with Organization Policy Administrator
(`roles/orgpolicy.policyAdmin`) on the target organization. Enable the Organization
Policy API (`orgpolicy.googleapis.com`) in the administration/quota project and
grant the identity permission to consume API quota there. Create suitable Cloud
KMS keys separately, enable the needed service APIs, and grant the Compute Engine
and Cloud Storage service agents Cloud KMS CryptoKey Encrypter/Decrypter
(`roles/cloudkms.cryptoKeyEncrypterDecrypter`) on the applicable keys. Use keys in
locations compatible with the disks and buckets. Configure the CMEK key on new
disks and the default CMEK key on new buckets before provisioning them.
This policy does not provision KMS keys, infrastructure, or IAM grants.

Run local validation without cloud credentials:

```sh
terraform -chdir=config init -backend=false
terraform -chdir=config validate
```

Plan with your actual organization and project IDs:

```sh
terraform -chdir=config plan \
  -var='organization_id=123456789' \
  -var='project_id=your-admin-project'
  -var='artifact_registry_repository=ecosystem-images'
```

If a policy for this constraint already exists, import it into the Terraform
state before planning, then inspect the plan to preserve any existing service
restrictions:

```sh
terraform -chdir=config import \
  -var='organization_id=123456789' \
  -var='project_id=your-admin-project' \
  google_org_policy_policy.require_cmek_drives \
  organizations/123456789/policies/gcp.restrictNonCmekServices
```

The active repository workflow runs Terraform initialization and validation. It
does not apply the organization policy. Provider structure is documented in the
[Google provider resource reference](https://registry.terraform.io/providers/hashicorp/google/6.49.2/docs/resources/org_policy_policy).


## GitHub Actions → Google Cloud Workload Identity Federation

The optional `workload_identity_federation.tf` resources establish keyless federation
for the exact GitHub repository and protected branch configured by
`github_repository` and `github_branch`. The provider also requires the
`workflow_dispatch` event. It creates a dedicated deployment identity and a
separate Cloud Run runtime identity. No service-account key is generated.

The deployment identity receives `roles/run.developer` on the project, a small custom role containing only `run.services.getIamPolicy` and `run.services.setIamPolicy`, and `roles/iam.serviceAccountUser` only on the dedicated runtime identity. It does
not receive project Owner, Editor, Service Account Token Creator, or Artifact
Registry Writer. Artifact Registry Reader is granted only on the configured image
repository (`artifact_registry_repository` and `artifact_registry_location`).
Supply an immutable Artifact Registry image digest to the
manual deployment workflow; the image must already exist and be readable by the
Cloud Run service agent.

Before applying Terraform, ensure the administration identity can enable APIs,
create workload identity pools/providers and service accounts, and grant the
listed IAM roles. Review the plan and project scope. Terraform enables the
IAM, STS, Cloud Run and Artifact Registry APIs; it does not deploy a Cloud Run
service or publish an image.

After Terraform apply, configure these GitHub **Actions variables** from the
Terraform outputs / selected project:

- `GCP_PROJECT_ID`: the exact project ID used by Terraform.
- `GCP_WIF_PROVIDER`: output `github_workload_identity_provider`.
- `GCP_DEPLOYER_SERVICE_ACCOUNT`: output `github_deployer_service_account`.
- `GCP_RUNTIME_SERVICE_ACCOUNT`: output `cloud_run_runtime_service_account`.

Protect the `production` GitHub Environment with required reviewers and restrict
the `main` branch. The workflow refuses dispatches from any other ref, requires
an Artifact Registry image pinned by SHA-256 digest, and deploys Cloud Run with
unauthenticated access disabled. It is manual-only; it does not run on pull
requests or ordinary pushes.

Run `terraform -chdir=config fmt -check -recursive`,
`terraform -chdir=config init -backend=false`, and
`terraform -chdir=config validate` before planning. Review a plan with the real
project ID before any apply. The workflow does not claim that a live deployment
has occurred.


The trust condition uses immutable GitHub repository ID `1295627114` and owner ID `300857544`, not repository or owner names. This prevents a deleted-and-recreated repository name from inheriting the deployment trust. The pool admission condition additionally restricts the `main` ref and `workflow_dispatch` event.

The provider admission condition is additionally bound to the `production` GitHub Environment and the exact `.github/workflows/deploy-cloud-run.yml` workflow on `main`. Configure required reviewers and deployment branch restrictions on that environment in GitHub Settings; the workflow file alone cannot enforce reviewer approval.
