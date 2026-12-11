# Spec Delta

## ADDED Requirements

### Requirement: Byte responses
`sdk.connections.fetchBytes(ctx, provider, url, init)` SHALL return the response body as bytes, undecoded, while `sdk.connections.fetch` returns it as UTF-8 text. Every other rule of connection requests, the 25 MB body limit included, SHALL apply to both; `fetchBytes` SHALL allow a longer timeout, sized for file downloads.

#### Scenario: Downloading a PDF
- **WHEN** a plugin fetches a Drive file's content with `fetchBytes`
- **THEN** the body it receives is byte-for-byte the file Google sent

#### Scenario: Text by default
- **WHEN** a plugin fetches a JSON endpoint with `fetch`
- **THEN** the body is a UTF-8 string

#### Scenario: Oversized byte response
- **WHEN** a `fetchBytes` response is larger than 25 MB
- **THEN** the tool receives an error naming the limit and no partial body
