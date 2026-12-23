# Nothing here has a default. Every value comes from the person or the CI job that runs OpenTofu.

variable "aws_region" {
  type        = string
  description = "The AWS region of our SES account, for example us-east-1."
}

variable "configuration_set_name" {
  type        = string
  description = "The name of the SES configuration set that every email we send must use. Set the same name in SES_CONFIGURATION_SET for the pipeline Worker."
}

variable "ses_events_url" {
  type        = string
  description = "The full HTTPS address of the edge Worker route that takes SES events, for example https://edge.example.com/ses-events."

  validation {
    condition     = can(regex("^https://[^/]+/.+", var.ses_events_url))
    error_message = "ses_events_url must start with https:// and include a host and a path."
  }
}

variable "ses_events_secret" {
  type        = string
  sensitive   = true
  description = "The shared key that EventBridge sends in the x-api-key header. It must match SES_EVENTS_SECRET on the edge Worker. Pass it with the TF_VAR_ses_events_secret environment variable. Never write it in a file."

  validation {
    condition     = length(var.ses_events_secret) >= 32
    error_message = "ses_events_secret must have at least 32 characters. Use a long random key."
  }
}

variable "name_prefix" {
  type        = string
  description = "A short text that starts the name of every resource this setup creates, for example altsend-prod."
}
