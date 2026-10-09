## ADDED Requirements

### Requirement: Sync never touches the credentials directory
The `gce-push` / `gce-pull` manifest parser SHALL reject any entry outside the data directory, which includes every path in the credentials directory, and `gce-pull --all` SHALL only consider paths inside the data directory.

#### Scenario: Manifest lists a credential path
- **WHEN** `data/.deploy-include` contains a path inside the credentials directory
- **THEN** the sync command fails before planning, naming the entry

#### Scenario: Full pull
- **WHEN** an operator runs `gce-pull --all` with the credentials directory next to `data/`
- **THEN** no file in the credentials directory is considered

### Requirement: Owner-only writes on the VM
Files written to the VM by `gce-push` SHALL be readable only by their owner. Files pushed before this requirement are corrected by a one-time step in the rollout, since `gce-push` changes only the files it writes.

#### Scenario: Push a config file
- **WHEN** `gce-push` writes `data/config.json` on the VM
- **THEN** the written file grants no group or other read permission
