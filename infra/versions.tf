terraform {
  # 1.10 is the first version with `use_lockfile`, which locks the state in the bucket.
  required_version = ">= 1.10.0"

  # The state lives in a private Cloudflare R2 bucket (D-038). R2 speaks the S3 protocol, so we use
  # the S3 backend. The fixed R2 settings are here. The bucket name, the state key and the endpoint
  # (it holds the Cloudflare account ID) come from `backend.hcl`: see `backend.hcl.example`.
  # The R2 keys come from the AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY environment variables.
  # Do not set `encrypt`: R2 encrypts every object at rest, and we have not checked that it takes the header.
  backend "s3" {
    region                      = "auto"
    use_lockfile                = true
    use_path_style              = true
    skip_credentials_validation = true
    skip_metadata_api_check     = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }
}

provider "aws" {
  region = var.aws_region
}
