variable "organization_id" {
  description = "Numeric Google Cloud organization ID where the CMEK policy is enforced."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+$", var.organization_id))
    error_message = "organization_id must be a numeric organization ID without the organizations/ prefix."
  }
}

variable "project_id" {
  description = "Google Cloud administration project for provider/API context."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "project_id must be a valid 6-30 character Google Cloud project ID."
  }
}


variable "github_repository" {
  description = "Exact GitHub repository allowed to request Google Cloud deployment credentials."
  type        = string
  default     = "emptyncrypt-hue/Ecosystem"

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "github_repository must be in OWNER/REPOSITORY form."
  }
}

variable "github_branch" {
  description = "Only this protected Git branch can assume the deployment identity."
  type        = string
  default     = "main"

  validation {
    condition     = can(regex("^[A-Za-z0-9._/-]+$", var.github_branch)) && !strcontains(var.github_branch, "..")
    error_message = "github_branch must be a valid branch name."
  }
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

variable "github_repository_id" {
  description = "Immutable GitHub repository ID used to prevent repository-name reuse attacks."
  type        = string
  default     = "1295627114"

  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_id))
    error_message = "github_repository_id must be numeric."
  }
}

variable "github_repository_owner_id" {
  description = "Immutable GitHub repository owner ID used to prevent owner-name reuse attacks."
  type        = string
  default     = "300857544"

  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_owner_id))
    error_message = "github_repository_owner_id must be numeric."
  }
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
