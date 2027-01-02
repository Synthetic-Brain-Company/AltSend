# Deployment

**Status: Proposed.** Mridu has not confirmed this page. It covers four CI jobs: the one for `infra/` (D-039, AWS), the one that deploys the Workers (D-040, Cloudflare), the one that updates the live database (D-042) and the three checks on pull requests: the migration label (D-043), edits to a migration that is already in `main` (D-044) and changes that can weaken the tests (D-046).

The infra job is first on this page. The Workers deploy job starts at "Deploying the Workers". The database job starts at "Updating the live database". The label check starts at "The migration label check".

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
- It does not change the database. A separate job does that, and it waits for your approval (see "Updating the live database" below).
- It does not set Worker secrets or Worker settings. You set them by hand in Cloudflare (step 4 below). A deploy never removes a secret. It also keeps the plain settings you typed in, because every Worker config has `keep_vars` set to `true`.
- It does not give any Worker a public address (see "The public address" below).
- It does not roll back. A person does that in the Cloudflare dashboard.

### Before you turn it on

Do these in order. Set `DEPLOY_ENABLED` last. Nothing here is in the repo.

**1. Make the Cloudflare resources.** In the Cloudflare dashboard, make:
- An R2 bucket named `altsend-bodies`. This is **not** the bucket for the OpenTofu state.
- Six queues: `altsend-transactional`, `altsend-transactional-dlq`, `altsend-marketing`, `altsend-marketing-dlq`, `altsend-ses-events` and `altsend-ses-events-dlq`. The `altsend-ses-events-dlq` queue is read by the pipeline Worker (D-057). The two dead-letter queues for sending (transactional and marketing) are not read, on purpose: the email stays `queued` in Postgres and the sweep puts a new job back. The API Worker puts broadcast emails on `altsend-marketing` (D-105). The pipeline Worker reads it and sends them (D-106).

If a queue is missing, the deploy fails with a clear error. The names come from the `wrangler.jsonc` files.

**2. Make a Cloudflare API token.** In the dashboard, go to Manage account, Account API tokens, Create token, and choose a custom token. Give it **Account, Workers Scripts, Edit**, and limit it to our one account. This is **a first draft that I could not test**, because I have no Cloudflare login here. Cloudflare's docs say a deploy needs no rights on the bound resources, but they say nothing about queue consumers. If the first deploy says "authorization error" about a queue, add **Account, Queues, Edit** and run it again.

**3. Make the GitHub environment.** Under Settings, Environments, make **`cloudflare-production`**.
- No required reviewer.
- Deployment branches: only `main`. This way a pull request or another branch can never use the token.
- Environment secrets: `CLOUDFLARE_API_TOKEN` (the token from step 2) and `CLOUDFLARE_ACCOUNT_ID` (your Cloudflare account ID).

**4. Set the Worker settings by hand.** In the dashboard, open each Worker, then Settings, Variables and Secrets. Use the type **Secret** for keys. The values are not in the repo. Example values are in each app's `.dev.vars.example`. **Do not set `ENV` in production.** `ENV=test` switches on the test outbox (D-143): emails are saved and not sent. A scan test fails if a committed Worker config or workflow sets `ENV`.

| Worker | Name | Type | What it is |
|---|---|---|---|
| `altsend-pipeline` | `SES_REGION` | Plain | The SES region. The same as `INFRA_AWS_REGION` |
| | `SES_ACCESS_KEY_ID` | Secret | The AWS key that sends email |
| | `SES_SECRET_ACCESS_KEY` | Secret | Its secret part |
| | `SES_SESSION_TOKEN` | Secret | Only if the AWS key is short-lived |
| | `SES_CONFIGURATION_SET` | Plain | The same as `INFRA_CONFIGURATION_SET_NAME` |
| | `SES_RATE_PER_SECOND`, `SES_BURST`, `MARKETING_DAILY_CAP` | Plain | Your numbers (D-029) |
| | `SOFT_BOUNCE_LIMIT`, `SOFT_BOUNCE_WINDOW_DAYS` | Plain | The soft-bounce rule (D-135). **Optional, but both or neither.** `SOFT_BOUNCE_LIMIT` is how many soft bounces, on different emails to one address, with no delivery in between, block that address for **marketing mail** (a whole number from 2 to 100, for example `3`). `SOFT_BOUNCE_WINDOW_DAYS` is how far back a soft bounce counts (a whole number from 1 to 365, for example `7`). Neither set: the rule is off. A hard bounce and a complaint block all mail at once, as before, and this rule does not change that. Read by the `pipeline` Worker, in the job that saves the SES news. **A bad or half-set value never stops the news job**: the rule is off for that batch, the log line has `softBounceSettingInvalid: true`, and a hard bounce or a complaint is still saved and blocked. A transactional email is never held by this rule. |
| | `TRACKING_ENABLED` | Plain | Open and click tracking for **marketing** email (D-136). **Optional.** `true` adds a one-pixel picture and click links to the HTML of each marketing email. Not set, empty or `false`: no tracking, which is the default. Any other value is a mistake, and the marketing queue stops before it reads any message and says only the name of the setting. It needs `UNSUBSCRIBE_BASE_URL` and `UNSUBSCRIBE_SECRET`, which the marketing queue already needs. Read by the `pipeline` Worker. A transactional email is never tracked. **Ask a lawyer before you turn it on:** tracking an open is personal data in some places. |
| | `TRACKING_MACHINE_MIN_SECONDS` | Plain | **Optional.** A request this many seconds after the send, or sooner, is marked `likelyMachine` (D-136). A whole number from 0 to 3600. Default `10`. `0` turns this check off. Read by the `api` Worker, for the open and click links only. A bad value gives `500` on those links and says only the name of the setting. Nothing else in the API is affected. |
| | `TRACKING_MACHINE_NETWORKS` | Plain | **Optional.** Parts of network names, separated by commas, that mark a mail privacy proxy (D-136). From 1 to 20 words of 1 to 60 characters, case does not matter. Default `apple`. Read by the `api` Worker, for the open and click links only. |
| | `MARKETING_WARMUP_START`, `MARKETING_WARMUP_DAILY_CAPS` | Plain | The warm-up schedule of the marketing stream (D-132). **Optional, but both or neither.** `MARKETING_WARMUP_START` is the first day of the warm-up as `YYYY-MM-DD` in UTC (for example `2026-12-22`). `MARKETING_WARMUP_DAILY_CAPS` is the most marketing emails for each day from that day on, as whole numbers separated by commas with no spaces (for example `50,100,200,500,1000`). On a day with a number, the lower of that number and `MARKETING_DAILY_CAP` holds. Before the start day, the first number holds. After the last number the warm-up is over, and only `MARKETING_DAILY_CAP` holds. A number may be `0`, which holds all marketing that day. Read by the rate limiter object in the `pipeline` Worker, **for a marketing send only**. A bad value stops marketing mail with an error that names the setting, and **never stops a transactional send**. Up to 366 days. |
| | `MARKETING_RESERVED_SLOTS` | Plain | **Optional.** A whole number of slots of the burst (`SES_BURST`) that marketing may not take, so that **transactional goes first** when both streams wait for the send rate (D-147). Marketing needs `1` plus this many free slots, and transactional needs `1`. Not set means `0`, which means no reserve. It must be less than `SES_BURST`, or marketing never sends. I recommend about a fifth of the burst, for example `2` for a burst of `10`. Read only when a marketing email asks for a slot. A bad value stops marketing and never a transactional email. The error names the setting and not the value. |
| | `MARKETING_ACCOUNT_DAILY_CAP` | Plain | **Optional.** The most marketing emails that one account may send per UTC day, or `none` (D-147). Not set means `none`. An account over it waits until the next UTC midnight, and other accounts are not slowed. It never holds a transactional email. Read only when a marketing email asks for a slot. A bad value stops marketing and never a transactional email. |
| | `PAUSE_ALERT_FROM`, `PAUSE_ALERT_BATCH_SIZE` | Plain | The pause alert (D-148): an email to the owners and admins of an account when a stream is paused. **Optional, and off until `PAUSE_ALERT_FROM` is set.** It is one plain address, such as `alerts@example.com`, on a **domain that SES may send from**: verify that domain in SES first, or every alert fails. `PAUSE_ALERT_BATCH_SIZE` is required when the job is on. It is the most pauses that one run tells, for example `20`. The SES settings above must be set, and so must the Hyperdrive binding. A bad value stops only this job, and the error names the setting and not the value. **Set both before the first deploy**, or nobody is told when a stream pauses. |
| | `PAUSE_ALERT_FROM_NAME`, `PAUSE_ALERT_DASHBOARD_URL` | Plain | **Optional.** The name people see in their inbox, and the address of the page where a person lifts a pause. The dashboard address must start with `https://`. Without it, the email has no link (D-148). |
| | `PAUSED_RETRY_AFTER_MS`, `SES_RETRY_AFTER_MS` | Plain | How long a held job waits (D-032) |
| | `SES_BLOCK_ERROR_TYPES` | Plain | SES error names that say the whole sending account cannot send, separated by commas. I recommend `AccountSuspendedException,SendingPausedException` (D-053). **Add it before the first deploy.** Without it, the queue Worker stops at the first batch |
| | `SWEEP_MIN_AGE_MS`, `SWEEP_BATCH_SIZE`, `STUCK_CLAIM_MIN_AGE_MS` | Plain | The sweep (D-036) |
| | `UNSUBSCRIBE_SECRET` | Secret | Signs the unsubscribe link in each marketing email. 32 characters or more. **The same value as on `altsend-api`**, which reads the links (D-051, D-106). Only the marketing queue needs it |
| | `UNSUBSCRIBE_PREVIOUS_SECRETS` | Secret | Optional. Old secrets as a JSON list, the same as on `altsend-api` (D-026, D-106) |
| | `UNSUBSCRIBE_BASE_URL` | Plain | The tracking host that the unsubscribe links point to, for example `https://links.example.com`. It must be https, with no query and no login. The `altsend-api` Worker must answer on it (D-106). **Add it before the first deploy.** Without it the marketing queue throws and its jobs wait |
| | `MARKETING_QUEUE_NAME` | Plain | Set in `wrangler.jsonc` (`altsend-marketing`). It tells the Worker which batches are marketing mail (D-106). Do not change it by hand |
| | `APPROVAL_TTL_HOURS` | Plain | The approval expiry (D-114). **Optional.** When it is not set, no request ever expires. When it is set, it is a whole number of hours above 0 (for example `168`, seven days). A request that waited that long for a decision, or that a person approved and nobody used in that time, ends as `expired`. Nothing is deleted. A bad value fails the run and names the setting. I recommend `168`, but it is your call |
| | `MARKETING_CEILING_PER_MONTH` | Plain | The marketing ceiling (D-131). **Optional, and read by two Workers: `api` (the send route) and `pipeline` (the scheduled send job). Set the same value in both.** A whole number above 0 (the plan is `30`): the most marketing emails that one person gets in a calendar month (UTC). A person who got that many is left out of the next marketing send. When it is not set, or empty, there is no ceiling. It never counts or holds transactional mail. A bad value (`0`, a word, a decimal) answers `500 server_misconfigured` on the send route and fails the scheduled send job, and names the setting and never shows the value. |
| | `SCHEDULED_SEND_MAX_LATE_HOURS`, `SCHEDULED_SEND_BATCH_SIZE` | Plain | The scheduled send job (D-127). **Optional.** When `SCHEDULED_SEND_MAX_LATE_HOURS` is not set, the job is off: a broadcast draft that a key armed with `POST /v1/broadcasts/{id}/schedule` waits, and nothing starts it. When it is set, it is a whole number of hours above 0 (for example `24`) that a send may start after its time. A draft that waited longer is not sent, its arming ends, and a person must approve it again. `SCHEDULED_SEND_BATCH_SIZE` is required too (for example `20`, the most drafts one run looks at). The job uses the pipeline Worker timer and the marketing queue only. A bad value fails the run and names the setting |
| | `DOMAIN_CHECK_MAX_AGE_HOURS`, `DOMAIN_CHECK_BATCH_SIZE` | Plain | The domain check (D-122). **Optional.** When `DOMAIN_CHECK_MAX_AGE_HOURS` is not set, no domain is checked by itself, and a domain is checked only when a key calls `POST /v1/domains/{id}/verify`. When it is set, it is a whole number of hours above 0 (for example `168`, one week) that a new domain is checked, counted from when it was added. `DOMAIN_CHECK_BATCH_SIZE` is required too (for example `50`, the most domains one run asks SES about). The job needs the same SES settings as the queue Worker. A bad value fails the run and names the setting. It only reads from SES |
| | `BODY_RETENTION_DAYS`, `BODY_CLEANUP_BATCH_SIZE` | Plain | The body cleanup (D-109). **Optional.** When `BODY_RETENTION_DAYS` is not set, no body is ever deleted. When it is set, it is a whole number of days (for example `30`), and `BODY_CLEANUP_BATCH_SIZE` is required too (for example `500`, the most bodies one run deletes). A bad value fails the run and names the setting. I recommend that you decide the number of days with your lawyer before you set it. Deleting is for good |
| | `MARKETING_WORDS_RETENTION_DAYS` | Plain | The words cleanup of marketing sends (D-128). **Optional.** When it is not set, no word of a marketing send is ever deleted. When it is set, it is a whole number of days (for example `90`) after the last change of a broadcast that was sent, cancelled or discarded. It also needs `BODY_CLEANUP_BATCH_SIZE` (the most broadcasts one run wipes). A broadcast with an email still queued is never wiped. A bad value fails the run and names the setting. Decide the number of days with your lawyer before you set it. Deleting is for good |
| | `SIGN_IN_RETENTION_DAYS` | Plain | The sign-in clean-up (D-154). **Optional.** When it is not set, nothing is deleted. When it is set, it is a whole number of days (for example `30`) that a row of sign-in stays after it ended: a session that ran out, a rate limit count, a link of the email check or of a reset that ran out, and an invite that was used, ended or ran out. Some of these rows hold a network address or an email address, so do not leave it off for ever. A row that still works is never deleted. It also needs `BODY_CLEANUP_BATCH_SIZE` (the most rows of each kind one run deletes). A bad value fails the run and names the setting. Decide the number of days with your lawyer before you set it. Deleting is for good |
| | `AUTO_PAUSE_LOOKBACK_MS` | Plain | How far back the auto-pause job looks for news, in milliseconds. I recommend `900000` (D-049). **Add it before the first deploy.** Without it, no stream is judged |
| `altsend-edge` | `SES_EVENTS_SECRET` | Secret | The same value as the GitHub secret `SES_EVENTS_SECRET` of the infra job |
| | `SES_EVENTS_MAX_BYTES` | Plain | The largest body it accepts (D-037) |
| `altsend-api` | `MAX_REQUEST_BYTES` | Plain | The largest request body (D-035) |
| | `BETTER_AUTH_SECRET` | Secret | Signs the sign-in cookies (D-139). 32 characters or more. Make it at random and keep it. If it changes, everyone is signed out. Without it, sign-in answers `server_misconfigured` and the rest of the API works |
| | `AUTH_BASE_URL` | Plain | The public address of the API, for example `https://api.example.com`. https only (http works on `localhost`). No path. Sign-in cookies belong to this host (D-139) |
| | `AUTH_TRUSTED_ORIGINS` | Plain | Optional. The web addresses of the dashboard that may sign in and change things, separated by commas, for example `https://app.example.com`. The address of the API is always trusted (D-139) |
| | `SYSTEM_MAIL_ACCOUNT_ID` | Plain | Optional. The ID of an account of ours that sends the emails of sign-in (D-152). **Set it together with `SYSTEM_MAIL_FROM`, or set neither.** Make the account by signing up like a customer, and add and verify a sending domain for it (`POST /v1/domains`). Without both, there is no reset of a password by email, and sign-in works as before. With one of the two, sign-in answers `server_misconfigured` |
| | `SYSTEM_MAIL_FROM` | Plain | Optional. One plain address on a verified domain of that account, for example `no-reply@example.com` (D-152) |
| | `AUTH_REQUIRE_EMAIL_CHECK` | Plain | Optional. `true` makes a new person confirm their email address before they can sign in (D-152). It needs the two settings above. Leave it out to keep the check off. The email only works once the pipeline Worker can send through SES, so **turn it on last** |
| | `AUTH_SIGN_UP` | Plain | Optional. Who may sign up (D-154). `open` (the default) lets anyone make an account. `invite_only` lets only a person whose email address has an open invite (D-153) make one. Any other word makes sign-in answer `server_misconfigured`, and sign-up does not fall back to open. Invite-only needs team invites to be set up, or nobody can ever sign up |
| | `INVITE_ACCEPT_URL` | Plain | Optional. The page of the dashboard where a person accepts an invite, for example `https://app.example.com/accept-invite` (D-153). The email link is this address with `?token=...` added. https only (http works on `localhost`). No user name and no `#` part. **Invites also need system mail** (`SYSTEM_MAIL_ACCOUNT_ID` and `SYSTEM_MAIL_FROM`). Without both, `POST /v1/team/invites` answers `server_misconfigured` and saves nothing |
| | `TEAM_INVITES_PER_DAY` | Plain | Optional. The most invites one account may make in 24 hours, a whole number from 1 to 1000. Default 20 (D-153). Ended invites count too |
| | `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, `SES_SESSION_TOKEN`, `SES_CONFIGURATION_SET` | As for `altsend-pipeline` | The domain routes talk to SES (D-099). The AWS key also needs `ses:CreateEmailIdentity`, `ses:GetEmailIdentity` and `ses:DeleteEmailIdentity`. Without them only the domain routes answer `503`. The rest of the API works |
| | `UNSUBSCRIBE_SECRET` | Secret | Signs and reads the unsubscribe link. 32 characters or more. **The same value as the Worker that builds the links** (D-051) |
| | `UNSUBSCRIBE_PREVIOUS_SECRETS` | Secret | Optional. Old secrets, as a JSON list such as `["old-secret"]`, so old links still work (D-026, D-051) |

**5. Make the Hyperdrive config, and put its ID in two files.** The `api` and `pipeline` Workers reach the database through Hyperdrive (D-041). Their configs have the binding, but its ID is a **placeholder of all zeros**, because only you can make the real one.
- Make the config in the Cloudflare dashboard (Storage and databases, Hyperdrive), with the connection string of your database host. **Turn query caching OFF.** A cached answer must never reach another account (`CLAUDE.md`, Gotchas). From your own computer, the command is `wrangler hyperdrive create <name> --connection-string="<your connection string>" --caching-disabled`. Keep the connection string private. It holds the database password.
- Copy the ID from the result. The ID is not a secret.
- In a pull request, replace the all-zero ID with the real one in `apps/api/wrangler.jsonc` and in `apps/pipeline/wrangler.jsonc`. Both Workers use the same ID. (I can make that pull request when you send me the ID.)
- **The deploy job stops before it sends anything while an all-zero ID is still in either file.** So you cannot deploy by mistake with the placeholder. It cannot check that caching is off. That is a setting in Cloudflare, so check it there.

Each of the two configs also has `localConnectionString`. It is the made-up local address from `compose.yaml` and CI (`altsend` on `localhost:5432`). Cloudflare uses it for local development, and the Workers tests need it to start. Never write a real address there.

**6. Set the repository variable `DEPLOY_ENABLED` to `true`.** The next merge that touches the Workers deploys them. Do the setup of the database job first (see "Updating the live database"), so the tables exist when the Workers start.

### The public address

All three Workers have `workers_dev` and `preview_urls` set to `false`. Without that, Cloudflare gives a Worker with no route a public `workers.dev` address at its first deploy, before anyone chose a real one. So after the first deploy nothing is reachable on the web.

When you choose the domains, a pull request adds a `routes` entry to the `edge` config (this is the address for `INFRA_SES_EVENTS_URL`) and to the `api` config. The tracking host, where the unsubscribe links point (D-051) and, when tracking is on, the open and click links (D-136, paths `/unsubscribe/` and `/t/`), is also a route to the `api` Worker. The `pipeline` Worker never needs one. It only reads queues and runs on a timer.

### If a deploy fails

The steps after the failed one do not run. Those Workers keep their old version, so the three Workers can be on different versions for a while. Fix the cause and merge again, or run the failed workflow again from the Actions page. To go back to an older version of one Worker, use Deployments in the Cloudflare dashboard. A rollback does not touch the database.

### Risks to know (Workers deploy)

- The token can change any Worker in our Cloudflare account. The environment lets only `main` use it. Keep write access to the repository small, and make sure that no one can push straight to `main`.
- The build job runs the code of a pull request with no secret and no environment.
- With `keep_vars`, a setting that you remove from a config file stays in Cloudflare until you remove it there by hand.
- The pipeline Worker is deployed first, so it can already read the queues before the Workers that fill them are updated.

## Updating the live database

The workflow is `.github/workflows/database.yml` (D-042). It runs the files in `packages/db/migrations` against the live Postgres. **Nobody runs `pnpm db:migrate:production` or `pnpm db:pending` against the live database by hand.** Production changes happen in CI only.

| Job | When | Needs | What it does |
|---|---|---|---|
| `review` | After a push to `main` that changes `packages/db/migrations`, or when you start the workflow by hand | Nothing. No secret | Writes the SQL of the new migration files to the run summary, so you can read it before you approve |
| `migrate` | After `review`, from `main` only, once `DATABASE_ENABLED` is `true` | The `database-production` environment, with a required reviewer | **Waits until you approve in GitHub.** Then it lists what is pending, applies it, and checks that nothing is pending |

It never runs on a pull request. The update holds the live database address, and a pull request can change the workflow.

**What the update does, in order**
1. Lists the migrations that the database has not run yet (`pnpm db:pending`). It reads only the migration table and prints only file names.
2. **Stops if a pending migration deletes or changes data.** The words that stop it are `DROP`, `TRUNCATE`, `DELETE FROM`, `RENAME` and a change of a column type. The foreign key rule `ON DELETE` does not count. Words in comments and in quoted text do not count either.
3. Applies the pending migrations (`pnpm db:migrate:production`). They run in one transaction. If one fails, none of them is kept, and the database stays as it was.
4. Lists again and fails if anything is still pending.

**When a migration deletes or changes data.** The job stops at step 2, before it changes anything. Read the SQL. If it is right, open Actions, then Database, then Run workflow (on `main`), tick **allow_destructive**, and approve it again. Nobody else can allow it by accident, because only a manual start has the box. The `destructive-migration` pull request label rule in `CLAUDE.md` applies first: see "The migration label check" below. This job is a second stop, not a replacement.

**The order with the code that uses a migration.** Migrations only add things, so the old Workers keep working after one is applied. Merge the migration in its own pull request first. Approve it, and wait for the job to go green. Then merge the code that uses it. The Workers deploy job does not wait for the database job.

### Before you turn it on

Do these in order. Set `DATABASE_ENABLED` last. Nothing here is in the repo.

**1. Get a database address that can change tables.** At your database host (Neon for the beta), copy the **direct** connection string, not the pooled one. On Neon the pooled one has `-pooler` in the host name. The user in it must own the database. Keep it private. It holds the password.

**2. Make the GitHub environment.** Under Settings, Environments, make **`database-production`**.
- **Required reviewer** = you. Limit deployment branches to `main`.
- Environment secret **`DATABASE_URL`** = the connection string from step 1.

**3. Set the repository variable `DATABASE_ENABLED` to `true`.**

**4. Start the first run by hand.** The first update has no new migration file to trigger it, so open Actions, then Database, then Run workflow, on `main`. Leave the box off. Read the list, then approve. It applies all the migrations to the empty database. After that, each merge that adds a migration starts it by itself.

### If an update fails

Nothing is half done (step 3 above). Read the log. A wrong migration that was already applied must not be edited. Add a new migration that fixes it. If the database was asleep or not reachable (Neon scales to zero), run the workflow again from the Actions page. The job waits up to 60 seconds for the connection.

### Risks to know (database)

- The secret can change every table. The environment lets only `main` use it, and every run waits for you. Keep write access to the repository small.
- The word check is a net, not a proof. It does not catch an `UPDATE` that overwrites data, or SQL hidden in a `DO` block. Read the SQL in the run summary. That is what your approval is for.
- There is no roll back. A wrong update is fixed with a new migration, or from the database host's own history, if its plan keeps one.
- The review job shows only the files that changed in this push. If an earlier update was never approved, its files are still pending. The list in the `migrate` job shows them all.
- The script that lists pending migrations runs TypeScript with Node directly. It needs Node 22.18 or newer. The workflow uses the newest Node 22.
- The Workers reach the database as the same user, through Hyperdrive. A separate user with fewer rights for the Workers would be safer (D-042, question 3).

## The migration label check

The workflow is `.github/workflows/migration-label.yml` (D-043). It makes sure that a migration that deletes or changes data cannot be merged without a person saying they read it.

**What it does.** On every pull request, it looks at the migration files (`packages/db/migrations/*.sql`) that the pull request adds or changes. It uses the same word rule as the database job (`DROP`, `TRUNCATE`, `DELETE FROM`, `RENAME`, a change of a column type). If a file matches and the pull request does **not** have the label `destructive-migration`, the check fails. It prints the file name and the rule, never the SQL. A file name with special characters (a new line, a control character, a letter outside plain ASCII) is shown in quotes, with each special character written as a code, so a name cannot add fake lines to the log (D-045). It runs again when a label is added or removed, so the check turns green soon after you add the label. It does not check who added the label (Mridu's choice, D-043). The rule in `CLAUDE.md` stays: only you add the label, and I never do.

**What it does not do.** It reads no database. It does not catch an `UPDATE` that overwrites data. It does not check a deleted migration file. It does not stop you from editing a migration that already ran. Read the SQL in the pull request yourself. The label is the sign that you did.

**Why it can not be weakened by a pull request.** It runs on `pull_request_target`, so GitHub uses the workflow and the script from `main`, not the ones in the pull request. It reads the pull request's files with `git show` and runs none of them. It has no secret, no install step and read-only rights. A change to this workflow only takes effect after it is merged. For the same reason, the pull request that adds the workflow is not checked by it.

**Setup (once, by you).** The check does nothing to stop a merge until it is **required**.
1. Merge the pull request that adds the check. Open any pull request, and wait for the check named **Migration label check** to run once. GitHub only offers a check by name after it has run.
2. Under Settings, Branches (or Rulesets), edit the rule for `main`. Turn on **Require status checks to pass**, and add **Migration label check**.
3. Make sure the label `destructive-migration` exists. If it does not, make it under Issues, Labels.

It has no path filter on purpose. A required check that is skipped on some pull requests stays "pending", and those pull requests could never be merged.

**Risks to know (label check)**
- Anyone who can edit a pull request's labels can add the label. The check only sees that it is there. You read and merge every pull request, so you see it before the merge.
- The word check is a net, not a proof (see the database part above).
- If GitHub does not send the event for a label change, run the check again from the pull request page.

## The migration edit check

The workflow is `.github/workflows/migration-edit.yml` (D-044). It makes sure that nobody changes a migration file that is already in `main`. The live database runs each migration once. If the file changes later, the file and the database no longer agree, and nothing tells us. A wrong migration is fixed with a new migration.

**What it does.** On every pull request, it compares the migrations folder (`packages/db/migrations`) with the point where the pull request branch left `main`.
- A file that was there and is now **changed, deleted, renamed or replaced by a link** is a problem. This covers the SQL files and the snapshots in `meta/`.
- A **new** file is never a problem.
- The list file `meta/_journal.json` may **grow at the end**. Its old entries must stay in the same place, unchanged, and the settings at the top must not change.
- If there is a problem and the pull request has no **`approved-migration-edit`** label, the check fails. It prints the file names and a short reason, never what is in the file. Names with special characters are shown in quotes as codes, the same as in the label check (D-045).

**The label.** I add `approved-migration-edit` myself, only when the check flags a change I made on purpose and the pull request description names the file and says why (D-050, `CLAUDE.md` hard rule 7). You can add it too. Use it when you really must change a file that is in `main`, for example a typo in a migration that has not run on any database. The check does not look at who added the label. It runs again when a label is added or removed. This is a different label from `destructive-migration`: that one says that you read SQL that deletes data (see "The migration label check" above). A pull request can need both.

**What it does not do.** It does not know which migrations ran on a database. A file that is in `main` but not applied yet is locked too. It does not read the SQL. It does not stop a pull request that changes the schema file but forgets the migration (`pnpm db:check` does that in CI).

**Why it can not be weakened by a pull request.** It runs on `pull_request_target`, so GitHub uses the workflow and the script from `main`. It reads the pull request's files with `git show` and runs none of them. It has no secret, no install step and read-only rights. A change to this workflow only takes effect after it is merged. For the same reason, the pull request that adds the workflow is not checked by it.

**Setup (once, by you).** The check does nothing to stop a merge until it is **required**.
1. Merge the pull request that adds the check. Open any pull request, and wait for the check named **Migration edit check** to run once.
2. Under Settings, Branches (or Rulesets), edit the rule for `main`, and add **Migration edit check** to the required checks.
3. Make sure the label `approved-migration-edit` exists. If it does not, make it under Issues, Labels.

It has no path filter on purpose. A required check that is skipped on some pull requests stays "pending", and those pull requests could never be merged.

**Risks to know (edit check)**
- Anyone who can edit a pull request's labels can add the label. The check only sees that it is there. You read and merge every pull request, so you see it before the merge.
- If you remove the check from the required list, nothing stops an edit to an old migration.
- If GitHub does not send the event for a label change, run the check again from the pull request page.


## The test change check

The workflow is `.github/workflows/test-change.yml` (D-046). It makes sure that a pull request cannot weaken the tests without a person agreeing. `CLAUDE.md`, hard rule 7, says a person must agree to this. The check has one job, **Test change check**.

**What it does.** On every pull request, it compares the files with the point where the pull request branch left `main`. It fails the pull request, unless the label **`approved-test-change`** is on it, when it finds one of these:
- A test file was **deleted or renamed**.
- A changed test file has **fewer tests** or **fewer checks** (`expect` and `assert` calls).
- A changed test file has **more skip markers**, or a new test file has any (skip, todo, only, skipIf, runIf, fails, fixme and the old `x` forms).
- A saved **snapshot** was changed or deleted.
- A **test or lint setting file** was changed or deleted: `biome.json`, the `vitest` files, `playwright.config`, and the usual size-limit and coverage files.
- A workflow file got more **`continue-on-error`** lines.
- A workflow file in `.github/workflows` was **deleted, renamed or replaced by a link** (D-047). Any workflow file counts, not only the ones that run the tests, because each one protects the repo. Renaming one also changes the name of its checks.

New tests, new snapshots, new setting files and new or changed workflow files never fail (apart from the `continue-on-error` rule). The check prints the file names and a short reason, never what is in a file. A file name with special characters is shown in quotes (D-045).

**The label.** I add `approved-test-change` myself, only when the check flags a change I made on purpose and the pull request description names the file and says why (D-050, `CLAUDE.md` hard rule 7). A label never covers a test I skipped, removed or loosened. That still needs your plain words in the session. You can add it too. The check does not look at who added it. It runs again when a label is added or removed. It is a different label from the other two migration labels. A pull request can need more than one.

**What it does not do.** A script cannot judge if a test is weaker. It counts. A check made looser without changing the count, rows removed from an `it.each` table, a change inside an inline snapshot, a changed test script in `package.json`, and a workflow file that stays but has its test steps taken out or its trigger changed, are not caught. A person who reads the pull request must see these. It is a net, not a proof.

**When a size or coverage file is made.** The check knows the common names (`.size-limit.json`, `size-limit.config.*`, `.c8rc`, `.nycrc`). If the real file has another name, add the name to `SETTINGS_FILE` in `tests/deploy/test-change-rules.ts` in the same pull request.

**Why it can not be weakened by a pull request.** It runs on `pull_request_target`, so GitHub uses the workflow and the script from `main`. It reads the pull request's files with `git show` and runs none of them. It has no secret, no install step and read-only rights. A change to this workflow only takes effect after it is merged. For the same reason, the pull request that adds the workflow is not checked by it.

**Setup (once, by you).** The check does nothing to stop a merge until it is **required**.
1. Merge the pull request that adds the check. Open any pull request, and wait for the check named **Test change check** to run once.
2. Under Settings, Branches (or Rulesets), edit the rule for `main`, and add **Test change check** to the required checks.
3. Make sure the label `approved-test-change` exists. If it does not, make it under Issues, Labels.

It has no path filter on purpose. A required check that is skipped on some pull requests stays "pending", and those pull requests could never be merged.

**Risks to know (test change check)**
- Anyone who can edit a pull request's labels can add the label. The check only sees that it is there. You read and merge every pull request, so you see it before the merge.
- If you remove the check from the required list, nothing stops a pull request that weakens the tests.
- A real refactor that removes checks will fail the check. That is on purpose. Add the label after you have read the change.
- If GitHub does not send the event for a label change, run the check again from the pull request page.
