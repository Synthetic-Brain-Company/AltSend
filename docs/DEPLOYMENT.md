# Deployment

**Status: Proposed.** Mridu has not confirmed this page. Today it covers only the CI job for `infra/` (D-039). Deploying the Workers from CI is not built yet. When it is built, it goes here.

Production changes happen in CI only (`CLAUDE.md`, hard rule 1). Nobody applies infra by hand.

## The infra job

The workflow is `.github/workflows/infra.yml`. It runs when a change touches `infra/` (or the workflow file itself).

| Job | When | Needs | What it does |
|---|---|---|---|
| `check` | Every pull request and every push to `main` that touches `infra/` | Nothing. No secret, no account | `tofu fmt`, `validate`, `test` |
| `plan` | The same, once `INFRA_ENABLED` is `true` | The `infra-plan` environment | Shows what would change in AWS. Changes nothing. Read-only logins |
| `apply` | Only after a merge to `main`, once `INFRA_ENABLED` is `true` | The `infra-production` environment, with a required reviewer | Changes AWS. **Waits until a person approves in GitHub** |

`plan` and `apply` stay off until you set the repository variable `INFRA_ENABLED` to `true`. Set it last, after all the steps below.

The apply job plans again inside the apply, with the state lock on. The `plan` job shows the change at merge time. If AWS changed in between, read the log before you approve.

## One-time setup, by hand

Do these in order. I did not do any of them. No step needs a secret in the repo.

### 1. The R2 bucket and its keys (Cloudflare)

1. Make a private R2 bucket for the OpenTofu state.
2. Make two R2 API tokens, both scoped to that bucket only: **Object Read & Write** (for apply) and **Object Read only** (for plan).

### 2. AWS: let GitHub log in without a stored key

1. In IAM, add an **OpenID Connect identity provider**: URL `https://token.actions.githubusercontent.com`, audience `sts.amazonaws.com`.
2. Make two roles. Each has its own trust policy. Replace `ACCOUNT_ID` and `ORG/REPO` (our GitHub organization and repository).

**Plan role** (`ci-infra-plan`), trust policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:ORG/REPO:environment:infra-plan"
      }
    }
  }]
}
```

**Apply role** (`ci-infra-apply`): the same, with `environment:infra-production` as the `sub`. Only a job that GitHub has approved can get this role.

Permissions. These are **a first draft that I could not test**, because I have no AWS account here. The first real plan and apply will show any missing action as an error. Add what is missing and no more. `PREFIX` is the value of `INFRA_NAME_PREFIX`.

Plan role: read actions only.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "ses:GetConfigurationSet", "ses:GetConfigurationSetEventDestinations", "ses:ListTagsForResource",
      "events:DescribeEventBus", "events:DescribeRule", "events:DescribeConnection",
      "events:DescribeApiDestination", "events:ListTargetsByRule", "events:ListTagsForResource",
      "iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "sqs:GetQueueUrl", "sqs:GetQueueAttributes", "sqs:ListQueueTags"
    ],
    "Resource": "*"
  }]
}
```

Apply role: the read actions above, and these write actions limited to our names.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ses:CreateConfigurationSet", "ses:DeleteConfigurationSet", "ses:PutConfigurationSetSendingOptions",
        "ses:CreateConfigurationSetEventDestination", "ses:UpdateConfigurationSetEventDestination",
        "ses:DeleteConfigurationSetEventDestination", "ses:TagResource", "ses:UntagResource"
      ],
      "Resource": "arn:aws:ses:REGION:ACCOUNT_ID:configuration-set/*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "events:PutRule", "events:DeleteRule", "events:PutTargets", "events:RemoveTargets",
        "events:CreateConnection", "events:UpdateConnection", "events:DeleteConnection",
        "events:CreateApiDestination", "events:UpdateApiDestination", "events:DeleteApiDestination",
        "events:TagResource", "events:UntagResource"
      ],
      "Resource": [
        "arn:aws:events:REGION:ACCOUNT_ID:rule/PREFIX-*",
        "arn:aws:events:REGION:ACCOUNT_ID:connection/PREFIX-*",
        "arn:aws:events:REGION:ACCOUNT_ID:api-destination/PREFIX-*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "secretsmanager:CreateSecret", "secretsmanager:UpdateSecret", "secretsmanager:PutSecretValue",
        "secretsmanager:DescribeSecret", "secretsmanager:GetSecretValue", "secretsmanager:DeleteSecret",
        "secretsmanager:TagResource"
      ],
      "Resource": "arn:aws:secretsmanager:REGION:ACCOUNT_ID:secret:events!connection/PREFIX-*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "iam:CreateRole", "iam:DeleteRole", "iam:UpdateAssumeRolePolicy", "iam:PutRolePolicy",
        "iam:DeleteRolePolicy", "iam:TagRole", "iam:UntagRole"
      ],
      "Resource": "arn:aws:iam::ACCOUNT_ID:role/PREFIX-*"
    },
    {
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::ACCOUNT_ID:role/PREFIX-*",
      "Condition": { "StringEquals": { "iam:PassedToService": "events.amazonaws.com" } }
    },
    {
      "Effect": "Allow",
      "Action": [
        "sqs:CreateQueue", "sqs:DeleteQueue", "sqs:SetQueueAttributes", "sqs:TagQueue", "sqs:UntagQueue"
      ],
      "Resource": "arn:aws:sqs:REGION:ACCOUNT_ID:PREFIX-*"
    }
  ]
}
```

Two things in this draft I am not sure about: whether EventBridge needs the Secrets Manager actions from the caller when it makes a connection, and whether SES needs another action when it adds an EventBridge event destination. A real run settles both.

### 3. GitHub

Under **Settings, Environments**, make two environments.

- **`infra-plan`**: no reviewer. Environment variable `INFRA_AWS_ROLE_ARN` = the plan role ARN. Environment secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` = the **read-only** R2 token.
- **`infra-production`**: **required reviewer** = Mridu. Limit deployment branches to `main`. Environment variable `INFRA_AWS_ROLE_ARN` = the apply role ARN. Environment secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` = the **read-and-write** R2 token.
- In **both** environments: the environment secret `SES_EVENTS_SECRET` = the long random key (at least 32 characters). It must match `SES_EVENTS_SECRET` on the edge Worker. The read-only R2 token can already read the state, and the state holds this key, so the plan environment gets no new exposure.

Under **Settings, Secrets and variables, Actions, Variables**, add these repository variables:

| Variable | Value |
|---|---|
| `INFRA_AWS_REGION` | The SES region, for example `us-east-1` |
| `INFRA_NAME_PREFIX` | A short prefix for every resource name, for example `altsend-prod` |
| `INFRA_CONFIGURATION_SET_NAME` | The SES configuration set name. Use the same name for `SES_CONFIGURATION_SET` on the pipeline Worker |
| `INFRA_SES_EVENTS_URL` | The full `https://` address of the edge Worker route, with the path `/ses-events` |
| `INFRA_STATE_BUCKET` | The R2 bucket name |
| `INFRA_STATE_KEY` | The state file name inside the bucket, for example `infra/terraform.tfstate` |
| `INFRA_R2_ENDPOINT` | `https://<Cloudflare account ID>.r2.cloudflarestorage.com` |
| `INFRA_ENABLED` | `true`. **Set this last** |

### 4. The first run

1. Set `INFRA_ENABLED` to `true`.
2. Open a pull request that touches `infra/`. The `plan` job shows the whole setup as "to create".
3. Merge it. The `apply` job waits for you. Read its log, then approve.
4. Set the new output `configuration_set_name` as `SES_CONFIGURATION_SET` on the pipeline Worker if it does not match yet.

## Risks to know

- Anyone who can push a branch to this repository can change the workflow, and the workflow on a pull request runs with the `infra-plan` environment. That environment is read-only for AWS and R2, but it can read the state. Keep write access to this repository small.
- The apply role can change SES and EventBridge resources whose names start with the prefix, and nothing else. It cannot send email.
- If Cloudflare is down, the job cannot read the state, so it cannot change AWS until Cloudflare is back. Email sending is not affected.
