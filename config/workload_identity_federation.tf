# Keyless GitHub Actions federation. This module creates identities and IAM only.
locals {
  required_apis = toset([
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
  ])
}

data "google_project" "current" {
  project_id = var.project_id
}

resource "google_project_service" "required" {
  for_each           = local.required_apis
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = var.workload_identity_pool_id
  display_name              = "GitHub Actions"
  description               = "Keyless deployment identity for ${var.github_repository}."
  disabled                  = false
  depends_on                = [google_project_service.required]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = var.workload_identity_provider_id
  display_name                       = "GitHub Actions OIDC"
  description                        = "Restricted to ${var.github_repository} on refs/heads/${var.github_branch} using workflow_dispatch."
  disabled                           = false

  attribute_mapping = {
    "google.subject"                = "assertion.sub"
    "attribute.repository_id"        = "assertion.repository_id"
    "attribute.repository_owner_id" = "assertion.repository_owner_id"
    "attribute.ref"                  = "assertion.ref"
    "attribute.event_name"           = "assertion.event_name"
    "attribute.environment"          = "assertion.environment"
    "attribute.workflow_ref"         = "assertion.workflow_ref"
  }

  attribute_condition = "assertion.repository_id == '${var.github_repository_id}' && assertion.repository_owner_id == '${var.github_repository_owner_id}' && assertion.ref == 'refs/heads/${var.github_branch}' && assertion.event_name == 'workflow_dispatch' && assertion.environment == 'production' && assertion.workflow_ref == 'emptyncrypt-hue/Ecosystem/.github/workflows/deploy-cloud-run.yml@refs/heads/main'"

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }

  depends_on = [google_project_service.required]
}

resource "google_service_account" "deployer" {
  project      = var.project_id
  account_id   = var.deployer_service_account_id
  display_name = "Ecosystem GitHub Actions deployer"
  description  = "Keyless deploy identity for the protected GitHub Actions workflow."
}

resource "google_service_account" "runtime" {
  project      = var.project_id
  account_id   = var.runtime_service_account_id
  display_name = "Ecosystem Cloud Run runtime"
  description  = "Non-human runtime identity for Ecosystem Cloud Run services."
}

resource "google_service_account_iam_member" "github_workload_identity_user" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository_id/${var.github_repository_id}"
}

resource "google_artifact_registry_repository_iam_member" "deployer_image_reader" {
  project    = var.project_id
  location   = var.artifact_registry_location
  repository = var.artifact_registry_repository
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_project_iam_custom_role" "cloud_run_service_policy" {
  project     = var.project_id
  role_id     = "ecosystemCloudRunServicePolicy"
  title       = "Ecosystem Cloud Run service policy manager"
  description = "Allows the protected deployment workflow to enforce private invocation policy on Cloud Run services."
  permissions = [
    "run.services.getIamPolicy",
    "run.services.setIamPolicy",
  ]
  stage = "GA"
}

resource "google_project_iam_member" "deployer_run_service_policy" {
  project = var.project_id
  role    = google_project_iam_custom_role.cloud_run_service_policy.name
  member  = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_project_iam_member" "deployer_run_developer" {
  project = var.project_id
  role    = "roles/run.developer"
  member  = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_service_account_iam_member" "deployer_runtime_user" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}
