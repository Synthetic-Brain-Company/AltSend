# infra

OpenTofu for our AWS setup. Today it holds one thing: the path that sends SES events (delivered, bounced, complained) to the edge Worker. The reasons are in `docs/DECISIONS.md` (D-038).

**Nobody applies this by hand.** CI applies it after a merge (CLAUDE.md, hard rule 1). On your own computer, only run the checks below.

## Check it

You need OpenTofu 1.8 or newer. No AWS account is needed.

```bash
cd infra
tofu init -backend=false
tofu fmt -check -recursive
tofu validate
tofu test
```

`tofu test` uses a fake AWS provider, so it makes no call and builds nothing.

## Values

Every value comes from outside. Nothing has a default. See `example.tfvars.example` for the four plain values. The fifth, `ses_events_secret`, is a secret: pass it with the `TF_VAR_ses_events_secret` environment variable and never write it in a file. It must match `SES_EVENTS_SECRET` on the edge Worker. The state file holds this key, so the state must be kept private and encrypted.

## After it is applied

- Set the output `configuration_set_name` as `SES_CONFIGURATION_SET` for the pipeline Worker. Every email must use it. SES sends no events for an email that does not.
- Keep an eye on the queue in the output `failed_events_queue_url`. It should stay empty. A message in it is an event that could not be delivered to the edge Worker.
