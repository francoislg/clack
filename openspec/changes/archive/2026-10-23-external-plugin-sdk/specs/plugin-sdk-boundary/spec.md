# Spec Delta

## ADDED Requirements

### Requirement: Façade runtime helpers on the injected SDK

Every value the SDK façade exports at module level SHALL also be a member of `ClackSdk` with the same name, the same value and the same type. A guard test SHALL fail when a façade value export has no matching `ClackSdk` member. Bundled plugins MAY keep importing the module-level exports.

#### Scenario: New façade helper without an SDK member

- **WHEN** a value export is added to the SDK façade and not to `ClackSdk`
- **THEN** the guard test fails naming the export

#### Scenario: Same implementation

- **WHEN** a plugin calls `sdk.errorResult("bad input")`
- **THEN** it runs the single `errorResult` implementation the façade exports

#### Scenario: Canonical fakes

- **WHEN** a plugin test builds its SDK from the canonical fake
- **THEN** the helper members are the real façade helpers, not mocks
