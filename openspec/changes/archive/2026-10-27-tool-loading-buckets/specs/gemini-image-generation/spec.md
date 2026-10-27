# Spec Delta

## MODIFIED Requirements

### Requirement: Generate an image from a text prompt

The `gemini-image` plugin SHALL register a member-gated tool `generate_image` on its on-demand group `gemini-image:images` (`mcp__gemini-image_images__generate_image`), available after `attach_integration("gemini-image:images")` or a cron spec pre-attaching it, that produces an original image from a text prompt by calling the Google Gemini image API.

#### Scenario: Successful text-to-image generation

- **WHEN** Claude calls `generate_image` with a non-empty `prompt` and no input image
- **THEN** the plugin calls the Gemini API with the model resolved from the `quality` tier, stores the generated image unshared in Slack, and returns its file handle (see *Stored unshared delivery*)

#### Scenario: Empty prompt rejected

- **WHEN** Claude calls `generate_image` with an empty or whitespace-only `prompt` and no input image
- **THEN** the tool returns a structured error envelope and does not call the Gemini API
