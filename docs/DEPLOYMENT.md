# Deployment

**Status: Proposed.** Mridu has not confirmed this page. It covers two CI jobs: the one for `infra/` (D-039, AWS) and the one that deploys the Workers (D-040, Cloudflare). Changing the production database from CI is not built yet. When it is built, it goes here.

The infra job is first on this page. The Workers deploy job starts at "Deploying the Workers".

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

## Risks to know (infra job)

- Anyone who can push a branch to this repository can change the workflow, and the workflow on a pull request runs with the `infra-plan` environment. That environment is read-only for AWS and R2, but it can read the state. Keep write access to this repository small.
- The apply role can change SES and EventBridge resources whose names start with the prefix, and nothing else. It cannot send email.
- If Cloudflare is down, the job cannot read the state, so it cannot change AWS until Cloudflare is back. Email sending is not affected.

## Deploying the Workers

The workflow is `.github/workflows/deploy.yml`. It runs when a change touches `apps/`, `packages/` or the lockfile. (D-040)

| Job | When | Needs | What it does |
|---|---|---|---|
| `build` | Every pull request, and every push to `main`, that touches the Workers | Nothing. No secret, no account | Builds the three Workers without sending them anywhere (a dry run). It catches code that cannot be built |
| `deploy` | Only after a merge to `main`, once `DEPLOY_ENABLED` is `true` | The `cloudflare-production` environment | Sends the Workers to Cloudflare, one at a time: `pipeline`, then `edge`, then `api` |

**There is no approve button.** You read and merge every pull request, and the checks must be green first. The merge is the approval.

**What the deploy does not do**
- It does not change the database. That is a later piece, with its own approval.
- It does not set Worker secrets or Worker settings. You set them by hand in Cloudflare (step 4 below). A deploy never removes a secret. It also keeps the plain settings you typed in, because every Worker config has `keep_vars` set to `true`.
- It does not give any Worker a public address (see "The public address" below).
- It does not roll back. A person does that in the Cloudflare dashboard.

### Before you turn it on

Do these in order. Set `DEPLOY_ENABLED` last. Nothing here is in the repo.

**1. Make the Cloudflare resources.** In the Cloudflare dashboard, make:
- An R2 bucket named `altsend-bodies`. This is **not** the bucket for the OpenTofu state.
- Four queues: `altsend-transactional`, `altsend-transactional-dlq`, `altsend-ses-events` and `altsend-ses-events-dlq`.

If a queue is missing, the deploy fails with a clear error. The names come from the `wrangler.jsonc` files.

**2. Make a Cloudflare API token.** In the dashboard, go to Manage account, Account API tokens, Create token, and choose a custom token. Give it **Account, Workers Scripts, Edit**, and limit it to our one account. This is **a first draft that I could not test**, because I have no Cloudflare login here. Cloudflare's docs say a deploy needs no rights on the bound resources, but they say nothing about queue consumers. If the first deploy says "authorization error" about a queue, add **Account, Queues, Edit** and run it again.

**3. Make the GitHub environment.** Under Settings, Environments, make **`cloudflare-production`**.
- No required reviewer.
- Deployment branches: only `main`. This way a pull request or another branch can never use the token.
- Environment secrets: `CLOUDFLARE_API_TOKEN` (the token from step 2) and `CLOUDFLARE_ACCOUNT_ID` (your Cloudflare account ID).

**4. Set the Worker settings by hand.** In the dashboard, open each Worker, then Settings, Variables and Secrets. Use the type **Secret** for keys. The values are not in the repo. Example values are in each app's `.dev.vars.example`. **Do not set `ENV` in production.**

| Worker | Name | Type | What it is |
|---|---|---|---|
| `altsend-pipeline` | `SES_REGION` | Plain | The SES region. The same as `INFRA_AWS_REGION` |
| | `SES_ACCESS_KEY_ID` | Secret | The AWS key that sends email |
| | `SES_SECRET_ACCESS_KEY` | Secret | Its secret part |
| | `SES_SESSION_TOKEN` | Secret | Only if the AWS key is short-lived |
| | `SES_CONFIGURATION_SET` | Plain | The same as `INFRA_CONFIGURATION_SET_NAME` |
| | `SES_RATE_PER_SECOND`, `SES_BURST`, `MARKETING_DAILY_CAP` | Plain | Your numbers (D-029) |
| | `PAUSED_RETRY_AFTER_MS`, `SES_RETRY_AFTER_MS` | Plain | How long a held job waits (D-032) |
| | `SWEEP_MIN_AGE_MS`, `SWEEP_BATCH_SIZE`, `STUCK_CLAIM_MIN_AGE_MS` | Plain | The sweep (D-036) |
| `altsend-edge` | `SES_EVENTS_SECRET` | Secret | The same value as the GitHub secret `SES_EVENTS_SECRET` of the infra job |
| | `SES_EVENTS_MAX_BYTES` | Plain | The largest body it accepts (D-037) |
| `altsend-api` | `MAX_REQUEST_BYTES` | Plain | The largest request body (D-035) |

**5. Make the Hyperdrive config, and put its ID in two files.** The `api` and `pipeline` Workers reach the database through Hyperdrive (D-041). Their configs have the binding, but its ID is a **placeholder of all zeros**, because only you can make the real one.
- Make the config in the Cloudflare dashboard (Storage and databases, Hyperdrive), with the connection string of your database host. **Turn query caching OFF.** A cached answer must never reach another account (`CLAUDE.md`, Gotchas). From your own computer, the command is `wrangler hyperdrive create <name> --connection-string="<your connection string>" --caching-disabled`. Keep the connection string private. It holds the database password.
- Copy the ID from the result. The ID is not a secret.
- In a pull request, replace the all-zero ID with the real one in `apps/api/wrangler.jsonc` and in `apps/pipeline/wrangler.jsonc`. Both Workers use the same ID. (I can make that pull request when you send me the ID.)
- **The deploy job stops before it sends anything while an all-zero ID is still in either file.** So you cannot deploy by mistake with the placeholder. It cannot check that caching is off. That is a setting in Cloudflare, so check it there.

Each of the two configs also has `localConnectionString`. It is the made-up local address from `compose.yaml` and CI (`altsend` on `localhost:5432`). Cloudflare uses it for local development, and the Workers tests need it to start. Never write a real address there.

**6. Set the repository variable `DEPLOY_ENABLED` to `true`.** The next merge that touches the Workers deploys them.

### The public address

All three Workers have `workers_dev` and `preview_urls` set to `false`. Without that, Cloudflare gives a Worker with no route a public `workers.dev` address at its first deploy, before anyone chose a real one. So after the first deploy nothing is reachable on the web.

When you choose the domains, a pull request adds a `routes` entry to the `edge` config (this is the address for `INFRA_SES_EVENTS_URL`) and to the `api` config. The `pipeline` Worker never needs one. It only reads queues and runs on a timer.

### If a deploy fails

The steps after the failed one do not run. Those Workers keep their old version, so the three Workers can be on different versions for a while. Fix the cause and merge again, or run the failed workflow again from the Actions page. To go back to an older version of one Worker, use Deployments in the Cloudflare dashboard. A rollback does not touch the database.

### Risks to know (Workers deploy)

- The token can change any Worker in our Cloudflare account. The environment lets only `main` use it. Keep write access to the repository small, and make sure that no one can push straight to `main`.
- The build job runs the code of a pull request with no secret and no environment.
- With `keep_vars`, a setting that you remove from a config file stays in Cloudflare until you remove it there by hand.
- The pipeline Worker is deployed first, so it can already read the queues before the Workers that fill them are updated.
