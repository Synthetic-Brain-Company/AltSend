# Tests for the SES event path. They run with a fake AWS provider, so they need no AWS account
# and make no call. Run them with `tofu test` in the infra folder. They plan only: nothing is built.

mock_provider "aws" {
  mock_data "aws_cloudwatch_event_bus" {
    defaults = {
      arn = "arn:aws:events:us-east-1:111111111111:event-bus/default"
    }
  }

  # The policy documents are checked through their inputs below. The fake provider only has to
  # return a valid JSON object for the `json` field.
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{}"
    }
  }

  mock_resource "aws_cloudwatch_event_connection" {
    defaults = {
      arn = "arn:aws:events:us-east-1:111111111111:connection/example/00000000-0000-0000-0000-000000000000"
    }
  }

  mock_resource "aws_cloudwatch_event_api_destination" {
    defaults = {
      arn = "arn:aws:events:us-east-1:111111111111:api-destination/example/00000000-0000-0000-0000-000000000000"
    }
  }

  mock_resource "aws_cloudwatch_event_rule" {
    defaults = {
      arn = "arn:aws:events:us-east-1:111111111111:rule/example-ses-events"
    }
  }

  mock_resource "aws_sqs_queue" {
    defaults = {
      arn = "arn:aws:sqs:us-east-1:111111111111:example-ses-events-failed"
      id  = "https://sqs.us-east-1.amazonaws.com/111111111111/example-ses-events-failed"
    }
  }

  mock_resource "aws_iam_role" {
    defaults = {
      arn = "arn:aws:iam::111111111111:role/example-ses-events"
    }
  }
}

variables {
  aws_region             = "us-east-1"
  configuration_set_name = "example-config-set"
  ses_events_url         = "https://edge.example.com/ses-events"
  ses_events_secret      = "example-secret-example-secret-example-secret"
  name_prefix            = "example"
}

run "sends_only_the_three_events_the_worker_uses" {
  command = plan

  assert {
    condition     = toset(aws_sesv2_configuration_set_event_destination.events.event_destination[0].matching_event_types) == toset(["DELIVERY", "BOUNCE", "COMPLAINT"])
    error_message = "The SES event destination must send DELIVERY, BOUNCE and COMPLAINT, and nothing else."
  }

  assert {
    condition     = length(aws_sesv2_configuration_set_event_destination.events.event_destination[0].matching_event_types) == 3
    error_message = "The SES event destination must list each event type once."
  }

  assert {
    condition     = aws_sesv2_configuration_set_event_destination.events.event_destination[0].enabled == true
    error_message = "The SES event destination must be on."
  }

  assert {
    condition     = aws_sesv2_configuration_set_event_destination.events.event_destination[0].event_bridge_destination[0].event_bus_arn == "arn:aws:events:us-east-1:111111111111:event-bus/default"
    error_message = "The SES event destination must send to the default event bus."
  }
}

run "uses_the_configuration_set_name_we_give" {
  command = plan

  assert {
    condition     = aws_sesv2_configuration_set.main.configuration_set_name == "example-config-set"
    error_message = "The configuration set must have the name we give."
  }

  assert {
    condition     = aws_sesv2_configuration_set_event_destination.events.configuration_set_name == "example-config-set"
    error_message = "The event destination must belong to that configuration set."
  }

  assert {
    condition     = aws_sesv2_configuration_set.main.sending_options[0].sending_enabled == true
    error_message = "Sending must be on in the configuration set."
  }

  assert {
    condition     = output.configuration_set_name == "example-config-set"
    error_message = "The output must show the configuration set name."
  }
}

run "the_rule_matches_only_the_three_ses_events" {
  command = plan

  assert {
    condition     = toset(jsondecode(aws_cloudwatch_event_rule.ses_events.event_pattern).source) == toset(["aws.ses"])
    error_message = "The rule must match only events from aws.ses."
  }

  assert {
    condition     = toset(jsondecode(aws_cloudwatch_event_rule.ses_events.event_pattern)["detail-type"]) == toset(["Email Delivered", "Email Bounced", "Email Complaint Received"])
    error_message = "The rule must match Email Delivered, Email Bounced and Email Complaint Received, and nothing else."
  }

  assert {
    condition     = length(jsondecode(aws_cloudwatch_event_rule.ses_events.event_pattern)["detail-type"]) == 3
    error_message = "The rule must list each detail type once."
  }

  assert {
    condition     = aws_cloudwatch_event_rule.ses_events.event_bus_name == "default"
    error_message = "The rule must be on the default event bus."
  }
}

run "sends_a_post_with_the_key_in_x_api_key" {
  command = plan

  assert {
    condition     = aws_cloudwatch_event_api_destination.ses_events.invocation_endpoint == "https://edge.example.com/ses-events"
    error_message = "The API destination must call the address we give."
  }

  assert {
    condition     = aws_cloudwatch_event_api_destination.ses_events.http_method == "POST"
    error_message = "The API destination must use POST."
  }

  assert {
    condition     = aws_cloudwatch_event_connection.ses_events.authorization_type == "API_KEY"
    error_message = "The connection must use an API key."
  }

  assert {
    condition     = aws_cloudwatch_event_connection.ses_events.auth_parameters[0].api_key[0].key == "x-api-key"
    error_message = "The key must go in the x-api-key header. The edge Worker reads this header."
  }

  assert {
    condition     = aws_cloudwatch_event_connection.ses_events.auth_parameters[0].api_key[0].value == "example-secret-example-secret-example-secret"
    error_message = "The connection must send the key that we give."
  }
}

run "the_target_is_the_api_destination_with_a_role_and_a_dead_letter_queue" {
  command = plan

  assert {
    condition     = aws_cloudwatch_event_target.ses_events.rule == aws_cloudwatch_event_rule.ses_events.name
    error_message = "The target must belong to the SES events rule."
  }

  assert {
    condition     = aws_cloudwatch_event_target.ses_events.arn == aws_cloudwatch_event_api_destination.ses_events.arn
    error_message = "The target must be the API destination."
  }

  assert {
    condition     = aws_cloudwatch_event_target.ses_events.role_arn == aws_iam_role.invoke_destination.arn
    error_message = "The target must use the role that may call the API destination."
  }

  assert {
    condition     = aws_cloudwatch_event_target.ses_events.dead_letter_config[0].arn == aws_sqs_queue.failed_events.arn
    error_message = "The target must send events that fail to the dead-letter queue."
  }

  assert {
    condition     = aws_cloudwatch_event_target.ses_events.event_bus_name == "default"
    error_message = "The target must be on the default event bus."
  }
}

run "the_role_can_only_call_the_one_destination" {
  command = plan

  assert {
    condition     = length(data.aws_iam_policy_document.invoke_destination.statement) == 1
    error_message = "The role policy must have one statement only."
  }

  assert {
    condition     = one(data.aws_iam_policy_document.invoke_destination.statement).actions == toset(["events:InvokeApiDestination"])
    error_message = "The role may only call events:InvokeApiDestination."
  }

  assert {
    condition     = one(data.aws_iam_policy_document.invoke_destination.statement).resources == toset(["arn:aws:events:us-east-1:111111111111:api-destination/example/00000000-0000-0000-0000-000000000000"])
    error_message = "The role may only call our own API destination."
  }

  assert {
    condition     = one(one(data.aws_iam_policy_document.events_assume.statement).principals).identifiers == toset(["events.amazonaws.com"])
    error_message = "Only EventBridge may use this role."
  }
}

run "the_dead_letter_queue_takes_events_only_from_our_rule" {
  command = plan

  assert {
    condition     = one(data.aws_iam_policy_document.failed_events.statement).actions == toset(["sqs:SendMessage"])
    error_message = "The queue policy may only allow sqs:SendMessage."
  }

  assert {
    condition     = one(one(data.aws_iam_policy_document.failed_events.statement).principals).identifiers == toset(["events.amazonaws.com"])
    error_message = "Only EventBridge may put messages in the dead-letter queue."
  }

  assert {
    condition     = one(one(data.aws_iam_policy_document.failed_events.statement).condition).variable == "aws:SourceArn"
    error_message = "The queue must check the source of each message."
  }

  assert {
    condition     = toset(one(one(data.aws_iam_policy_document.failed_events.statement).condition).values) == toset(["arn:aws:events:us-east-1:111111111111:rule/example-ses-events"])
    error_message = "The queue must take messages only from the SES events rule."
  }

  assert {
    condition     = aws_sqs_queue.failed_events.message_retention_seconds == 1209600
    error_message = "The dead-letter queue must keep messages for 14 days."
  }

  assert {
    condition     = aws_sqs_queue.failed_events.sqs_managed_sse_enabled == true
    error_message = "The dead-letter queue must be encrypted."
  }
}

run "every_name_starts_with_the_prefix" {
  command = plan

  assert {
    condition = alltrue([for n in [
      aws_cloudwatch_event_connection.ses_events.name,
      aws_cloudwatch_event_api_destination.ses_events.name,
      aws_cloudwatch_event_rule.ses_events.name,
      aws_iam_role.invoke_destination.name,
      aws_sqs_queue.failed_events.name,
      aws_sesv2_configuration_set_event_destination.events.event_destination_name,
    ] : startswith(n, "example-")])
    error_message = "Every resource name must start with the prefix, so two setups can live in one account."
  }
}

run "the_outputs_show_no_secret" {
  command = plan

  assert {
    condition     = !strcontains(jsonencode({ a = output.configuration_set_name, b = output.failed_events_queue_url }), "example-secret")
    error_message = "No output may show the key."
  }
}

run "refuses_an_address_that_is_not_https" {
  command = plan

  variables {
    ses_events_url = "http://edge.example.com/ses-events"
  }

  expect_failures = [var.ses_events_url]
}

run "refuses_an_address_with_no_path" {
  command = plan

  variables {
    ses_events_url = "https://edge.example.com"
  }

  expect_failures = [var.ses_events_url]
}

run "refuses_a_short_key" {
  command = plan

  variables {
    ses_events_secret = "too-short"
  }

  expect_failures = [var.ses_events_secret]
}

run "takes_the_prefix_from_the_variable" {
  command = plan

  variables {
    name_prefix = "other"
  }

  assert {
    condition     = aws_cloudwatch_event_rule.ses_events.name == "other-ses-events"
    error_message = "The prefix must come from the variable."
  }
}

run "keeps_the_key_secret_in_plans_and_logs" {
  command = plan

  assert {
    condition     = issensitive(var.ses_events_secret)
    error_message = "The key variable must be marked sensitive, so no plan or log shows it."
  }
}
