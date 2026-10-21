## MODIFIED Requirements

### Requirement: Graceful degradation without an API key

The plugin SHALL read `GEMINI_API_KEY` with `sdk.secrets.get`, from `<secure>/plugins/gemini-image/.env`, and SHALL degrade gracefully when it is absent.

#### Scenario: Missing API key

- **WHEN** `generate_image` is called and `GEMINI_API_KEY` is not set
- **THEN** the tool returns a clear error envelope instructing an admin to set `GEMINI_API_KEY` in `<secure>/plugins/gemini-image/.env` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below), and the plugin's presence does not break bot startup or other plugins
