# Spec Delta

## ADDED Requirements

### Requirement: Private downloads folders
The downloads root SHALL hold, beside the shared `<sessionId>/` folders, private folders `private+<userId>+<sessionId>/` for files fetched with a user's own connection. A private file SHALL be created and tagged like any managed file, owned by that folder, and swept by the downloads retention windows; a live run of the folder's session SHALL keep it from being deleted.

#### Scenario: Private file swept
- **WHEN** a never-uploaded file in `private+U1+S1/` is older than the downloads `keepUnuploaded` window and session S1 has no live run
- **THEN** the sweep deletes it and removes the emptied folder

#### Scenario: Live run protects it
- **WHEN** the sweep runs while session S1 has a live run
- **THEN** files in `private+U1+S1/` are not deleted in that sweep
