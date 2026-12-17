import { sessionTimeoutPrompt } from "./sessionTimeoutPrompt.js";

export const sessionTimeoutPromptMcp = {
	name: "session_timeout_one_day",
	description:
		"Reviews and sets ServiceNow session-lifetime timeout system properties to one day (1440 minutes). Never use on a shared or production instance. Reports planned changes unless apply is true.",
	arguments: [
		{
			name: "instance_url",
			description:
				"ServiceNow origin, e.g. https://<host>.service-now.com. Passed as instanceUrl on every generic tool call. Optional: if omitted, the instance configured through SNOWPASS_BASE_URL is used. Must never be a shared or production instance. Type: string.",
			required: false
		},
		{
			name: "target_minutes",
			description:
				"Target session lifetime in minutes. Defaults to 1440 (one day), the documented cap for glide.ui.session_timeout. Type: integer.",
			required: false
		},
		{
			name: "apply",
			description:
				'When false (default), only report the planned changes. When true, write them and verify each write. Type: boolean, "true" or "false".',
			required: false
		}
	],
	messages: [
		{
			role: "user",
			content: {
				type: "text",
				text: sessionTimeoutPrompt
			}
		}
	],
	_meta: {
		model: "default",
		examples: [
			{
				arguments: {
					instance_url: "https://<host>.service-now.com"
				},
				description:
					"Report the session timeout properties that would change to 1440 minutes on the given dev instance, without writing anything"
			},
			{
				arguments: {
					instance_url: "https://<host>.service-now.com",
					target_minutes: 1440,
					apply: true
				},
				description:
					"Set the in-scope session timeout properties to 1440 minutes on the given dev instance and verify each write"
			}
		]
	}
};
