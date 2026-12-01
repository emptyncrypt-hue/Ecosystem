variable "project_id" {
  description = "Google Cloud project hosting Workload Identity Federation and Cloud Run."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "project_id must be a valid 6-30 character Google Cloud project ID."
  }
}

variable "github_repository" {
  description = "Human-readable GitHub repository name for resource descriptions."
  type        = string
  default     = "emptyncrypt-hue/Ecosystem"
}

variable "github_repository_id" {
  description = "Immutable GitHub repository ID used to prevent repository-name reuse attacks."
  type        = string
  default     = "1295627114"
}

variable "github_repository_owner_id" {
  description = "Immutable GitHub repository owner ID used to prevent owner-name reuse attacks."
  type        = string
  default     = "300857544"
}

variable "github_branch" {
  description = "Only this protected Git branch can assume the deployment identity."
  type        = string
  default     = "main"
}

variable "workload_identity_pool_id" {
  description = "Google Workload Identity Pool identifier for GitHub Actions."
  type        = string
  default     = "github-actions"
}

variable "workload_identity_provider_id" {
  description = "OIDC provider identifier inside the GitHub Actions workload identity pool."
  type        = string
  default     = "github-oidc"
}

variable "deployer_service_account_id" {
  description = "Dedicated service account used only by the protected GitHub deployment workflow."
  type        = string
  default     = "ecosystem-deployer"
}

variable "runtime_service_account_id" {
  description = "Non-human service identity used by the deployed Cloud Run service."
  type        = string
  default     = "ecosystem-runtime"
}

variable "artifact_registry_location" {
  description = "Location of the Artifact Registry repository containing immutable Cloud Run images."
  type        = string
  default     = "europe-west1"
}

variable "artifact_registry_repository" {
  description = "Existing Artifact Registry repository name from which the deployer may pull images."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,62}[a-z0-9]$", var.artifact_registry_repository))
    error_message = "artifact_registry_repository must be a valid Artifact Registry repository ID."
  }
}
