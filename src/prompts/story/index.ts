import { storyGenerationPrompt } from "./storyGenPrompt.js";

export const storyGenPrompt = {
	name: "story_generator",
	description: "Generates story details for rm_story table in ServiceNow",
	arguments: [
		{
			name: "story_description",
			description: "Description of the development story. Type: string.",
			required: false
		}
	],
	messages: [
		{
			role: "user",
			content: {
				type: "text",
				text: storyGenerationPrompt
			}
		}
	],
	_meta: {
		model: "default",
		examples: [
			{
				arguments: {
					story_description:
						"As a user, I want to be able to give feedback so that I can help improve the product."
				},
				description: "Generate a user story for making a widget to capture feedback"
			}
		]
	}
};
