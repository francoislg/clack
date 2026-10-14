# slack-action-values Specification

## Purpose
Defines the encoded wire format of Slack button action values and how they are decoded: a single zod schema describes the format, and decoding returns a fixed set of fields with a session-id fallback for non-encoded values.
## Requirements
### Requirement: Encoded button action-value decode is schema-driven

The encoded button-value wire format (`{ s, r, v, p, h, w, c, t, sn }`) SHALL be defined by a single `EncodedActionValue` zod schema co-located with `encodeActionValue` / `decodeActionValue`. `decodeActionValue` SHALL parse the value through that schema instead of hand-rolled per-field `typeof` checks, while preserving its exact contract.

#### Scenario: Encoded values round-trip unchanged

- **WHEN** a button value produced by `encodeActionValue` (for any `Action` type) is decoded
- **THEN** `decodeActionValue` returns the same fields it returns today, field-for-field
- **AND** the returned object is unchanged: `sessionId`, `ref`, `choiceValue`, `prompt`, `hint`, `workMode`, `targetChannel`, `targetThreadTs`, `snapshotId`

#### Scenario: Non-encoded value falls back to sessionId

- **WHEN** a button value is a bare string (not encoded JSON) or fails schema parsing
- **THEN** `decodeActionValue` returns `{ sessionId: value }`, exactly as the pre-migration fallback

