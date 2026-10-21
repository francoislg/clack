## MODIFIED Requirements

### Requirement: API key via environment
The plugin SHALL read its Tenor API key `GIF_TENOR_API_KEY` with `sdk.secrets.get`, from `<secure>/plugins/tenor-gif/.env`, and the non-secret `client_key` identifier MUST be set to `clack`.

#### Scenario: Key present
- **WHEN** `GIF_TENOR_API_KEY` is set in `<secure>/plugins/tenor-gif/.env` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below) and the bot starts
- **THEN** the plugin uses that key on every Tenor request and includes `client_key=clack`

#### Scenario: Key missing
- **WHEN** `GIF_TENOR_API_KEY` is unset and Claude calls `find_gif`
- **THEN** the plugin loads normally but the tool call returns an error result explaining the missing key and pointing to the setup location (`<secure>/plugins/tenor-gif/.env`)
