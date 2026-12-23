output "configuration_set_name" {
  description = "Set this as SES_CONFIGURATION_SET for the pipeline Worker. Every email must use it, or SES sends no events."
  value       = aws_sesv2_configuration_set.main.configuration_set_name
}

output "failed_events_queue_url" {
  description = "The queue that holds SES events that EventBridge could not deliver. It should stay empty."
  value       = aws_sqs_queue.failed_events.url
}
