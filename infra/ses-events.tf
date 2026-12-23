# The SES event path, from SES to the edge Worker (D-037, D-038).
#
#   SES configuration set -> default event bus -> rule -> API destination -> edge Worker
#
# The edge Worker checks the key and queues the event. Events that EventBridge cannot deliver go to a
# dead-letter queue, so a bounce or a complaint is not lost.

locals {
  # The only SES events the edge Worker uses. Keep these two lists in step: the first is the SES
  # event type, the second is the matching EventBridge detail-type.
  ses_event_types    = ["DELIVERY", "BOUNCE", "COMPLAINT"]
  ses_detail_types   = ["Email Delivered", "Email Bounced", "Email Complaint Received"]
  api_key_header     = "x-api-key"
  failed_events_days = 14
}

data "aws_cloudwatch_event_bus" "default" {
  name = "default"
}

# --- SES: the configuration set and where it sends events ---

resource "aws_sesv2_configuration_set" "main" {
  configuration_set_name = var.configuration_set_name

  sending_options {
    sending_enabled = true
  }
}

resource "aws_sesv2_configuration_set_event_destination" "events" {
  configuration_set_name = aws_sesv2_configuration_set.main.configuration_set_name
  event_destination_name = "${var.name_prefix}-events"

  event_destination {
    enabled              = true
    matching_event_types = local.ses_event_types

    event_bridge_destination {
      event_bus_arn = data.aws_cloudwatch_event_bus.default.arn
    }
  }
}

# --- EventBridge: the key, the address, and the rule ---

resource "aws_cloudwatch_event_connection" "ses_events" {
  name               = "${var.name_prefix}-ses-events"
  authorization_type = "API_KEY"

  auth_parameters {
    api_key {
      key   = local.api_key_header
      value = var.ses_events_secret
    }
  }
}

resource "aws_cloudwatch_event_api_destination" "ses_events" {
  name                = "${var.name_prefix}-ses-events"
  connection_arn      = aws_cloudwatch_event_connection.ses_events.arn
  invocation_endpoint = var.ses_events_url
  http_method         = "POST"
}

resource "aws_cloudwatch_event_rule" "ses_events" {
  name           = "${var.name_prefix}-ses-events"
  event_bus_name = data.aws_cloudwatch_event_bus.default.name

  event_pattern = jsonencode({
    source        = ["aws.ses"]
    "detail-type" = local.ses_detail_types
  })
}

# EventBridge needs a role to call an API destination.
data "aws_iam_policy_document" "events_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "invoke_destination" {
  statement {
    actions   = ["events:InvokeApiDestination"]
    resources = [aws_cloudwatch_event_api_destination.ses_events.arn]
  }
}

resource "aws_iam_role" "invoke_destination" {
  name               = "${var.name_prefix}-ses-events"
  assume_role_policy = data.aws_iam_policy_document.events_assume.json
}

resource "aws_iam_role_policy" "invoke_destination" {
  name   = "invoke-ses-events-destination"
  role   = aws_iam_role.invoke_destination.id
  policy = data.aws_iam_policy_document.invoke_destination.json
}

# --- Events that could not be delivered ---

resource "aws_sqs_queue" "failed_events" {
  name                      = "${var.name_prefix}-ses-events-failed"
  message_retention_seconds = local.failed_events_days * 24 * 60 * 60
  sqs_managed_sse_enabled   = true
}

data "aws_iam_policy_document" "failed_events" {
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.failed_events.arn]

    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }

    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_cloudwatch_event_rule.ses_events.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "failed_events" {
  queue_url = aws_sqs_queue.failed_events.id
  policy    = data.aws_iam_policy_document.failed_events.json
}

resource "aws_cloudwatch_event_target" "ses_events" {
  rule           = aws_cloudwatch_event_rule.ses_events.name
  event_bus_name = data.aws_cloudwatch_event_bus.default.name
  target_id      = "edge-worker"
  arn            = aws_cloudwatch_event_api_destination.ses_events.arn
  role_arn       = aws_iam_role.invoke_destination.arn

  dead_letter_config {
    arn = aws_sqs_queue.failed_events.arn
  }
}
