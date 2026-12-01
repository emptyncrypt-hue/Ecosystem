output "github_workload_identity_provider" {
  description = "Set as the GitHub Actions variable GCP_WIF_PROVIDER."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "github_deployer_service_account" {
  description = "Set as the GitHub Actions variable GCP_DEPLOYER_SERVICE_ACCOUNT."
  value       = google_service_account.deployer.email
}

output "cloud_run_runtime_service_account" {
  description = "Set as the GitHub Actions variable GCP_RUNTIME_SERVICE_ACCOUNT."
  value       = google_service_account.runtime.email
}

output "google_project_number" {
  description = "Google Cloud project number used in the WIF principal resource name."
  value       = data.google_project.current.number
}
