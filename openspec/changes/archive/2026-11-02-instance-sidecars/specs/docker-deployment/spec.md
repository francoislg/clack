## ADDED Requirements

### Requirement: Deploy Applies Instance Sidecars Before the Swap

`scripts/gce-deploy.sh` SHALL apply the instance sidecar list from the local `data/sidecars.json` after pulling the new app image and before stopping the old app container. It SHALL refuse to deploy when the VM's copy of `data/sidecars.json` differs from the local one. The new app container SHALL join every sidecar's network when it starts.

#### Scenario: Sidecar failure keeps the old app running

- **WHEN** applying the sidecar list fails (missing credential, unhealthy sidecar)
- **THEN** the deploy stops before the old app container is stopped

#### Scenario: Diverging list refuses the deploy

- **WHEN** the VM's `data/sidecars.json` differs from the local copy
- **THEN** the deploy refuses and points to `scripts/gce-push.sh` or `scripts/gce-pull.sh`

#### Scenario: App joins sidecar networks

- **WHEN** the new app container starts and the list has sidecars `a` and `b`
- **THEN** the container is attached to both sidecars' networks before the bot reports ready

### Requirement: Sidecar Memory Counts Toward the App Reserve

The deploy SHALL subtract the fixed per-sidecar memory cap, times the number of listed sidecars, from the memory it gives the app container, together with the existing tester sidecar reserve.

#### Scenario: Two sidecars lower the app cap

- **WHEN** the list has two sidecars
- **THEN** the printed memory line shows a sidecar reserve that includes twice the per-sidecar cap
