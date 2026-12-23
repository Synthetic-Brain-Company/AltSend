# infra

OpenTofu for our AWS setup. Today it holds one thing: the path that sends SES events (delivered, bounced, complained) to the edge Worker. The reasons are in `docs/DECISIONS.md` (D-038).

**Nobody applies this by hand.** CI applies it after a merge, and only after a person approves it in GitHub (CLAUDE.md, hard rule 1, and D-039). On your own computer, only run the checks below.

The CI job is `.github/workflows/infra.yml`. It has three jobs: `check` (the checks below, no secret), `plan` and `apply`. `plan` and `apply` stay off until the repository variable `INFRA_ENABLED` is `true`. The setup that you must do by hand is in `docs/DEPLOYMENT.md`.

## Check it

You need OpenTofu 1.10 or newer. No AWS or Cloudflare account is needed.

```bash
cd infra
tofu init -backend=false
tofu fmt -check -recursive
tofu validate
tofu test
```

`tofu test` uses a fake AWS provider, so it makes no call and builds nothing. The `-backend=false` flag keeps OpenTofu from touching the real state.

`pnpm test` also runs `infra/backend.test.ts`. It checks the state settings in `versions.tf`. Run it after any change to the `backend` block, because OpenTofu does not refuse a misspelled name there. It ignores it, and the state lock would be off.

## The state

The state is kept in a private Cloudflare R2 bucket (D-038). The bucket is made once, by hand, in the Cloudflare dashboard.

- Copy `backend.hcl.example` to `backend.hcl` and fill in the bucket name, the state key and the endpoint. Git does not track `backend.hcl`.
- Pass the R2 keys with the `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` environment variables. Scope the keys to this one bucket. Use a read-and-write key for the apply job only, and a read-only key for plans (a plan with the read-only key needs `-lock=false`).
- Start OpenTofu with `tofu init -backend-config=backend.hcl`. Only CI should do this against the real bucket.

## Values

Every value comes from outside. Nothing has a default. See `example.tfvars.example` for the four plain values. The fifth, `ses_events_secret`, is a secret: pass it with the `TF_VAR_ses_events_secret` environment variable and never write it in a file. It must match `SES_EVENTS_SECRET` on the edge Worker. The state file holds this key, so the state must be kept private and encrypted.

## After it is applied

- Set the output `configuration_set_name` as `SES_CONFIGURATION_SET` for the pipeline Worker. Every email must use it. SES sends no events for an email that does not.
- Keep an eye on the queue in the output `failed_events_queue_url`. It should stay empty. A message in it is an event that could not be delivered to the edge Worker.
