## ADDED Requirements

### Requirement: Dedicated minimal VM service account

`--provision` SHALL create the VM with a dedicated service account (name from `GCE_SERVICE_ACCOUNT`, created when missing) holding only Artifact Registry read on the image repository, bound on that repository, plus secret access on the secrets-key secret once that secret is configured. It SHALL never use the default compute service account; the account's roles, not access scopes, bound what the VM can do.

#### Scenario: Fresh provision

- **WHEN** `--provision` runs in a project with no Clack VM and no secrets-key secret configured
- **THEN** the VM runs as the dedicated account, and that account's only grant is Artifact Registry read on the image repository

#### Scenario: Existing VM on the default account

- **WHEN** the deploy finds the VM running as the default compute service account
- **THEN** it prints the commands that move the VM to the dedicated account and stops before swapping the container

### Requirement: Containers cannot reach the metadata server

The VM startup script SHALL install, before any container starts and on every boot, a firewall rule that rejects TCP traffic from every docker network to the metadata server address, except DNS on port 53 (the same address is the VM's resolver). The deploy SHALL verify from inside the app container that the metadata server is unreachable, and stop with an error otherwise.

#### Scenario: Probe from the app container

- **WHEN** the deploy probes `http://169.254.169.254/` from inside the app container
- **THEN** the connection fails and the deploy continues

#### Scenario: Rule missing

- **WHEN** the probe succeeds
- **THEN** the deploy stops before reporting success and names the missing rule

### Requirement: Secrets key held outside the container environment

On the VM, `CLACK_SECRETS_KEY` SHALL live in `<secure>/auth/secrets-key` (`0600`, owned by the container user), and the container SHALL read it through `CLACK_SECRETS_KEY_FILE`. The key SHALL never be in `auth/.env`, the image or the container environment.

#### Scenario: Container start

- **WHEN** the app container starts on the VM
- **THEN** `docker inspect` shows no `CLACK_SECRETS_KEY` value and the app reads the key from the file

#### Scenario: Key still in the credentials env file

- **WHEN** the deploy finds `CLACK_SECRETS_KEY` in the VM's `auth/.env`
- **THEN** it moves the value to `<secure>/auth/secrets-key` and removes the line before the swap

#### Scenario: Differing key file

- **WHEN** the deploy finds `CLACK_SECRETS_KEY` in `auth/.env` and an existing key file with a different value
- **THEN** it stops with nothing changed

### Requirement: Data disk owned by the container user

Provisioning and deploys SHALL make the data mount and Clack's data directory owned by the container user with mode `0750`, never world-writable. Writable sidecar folders (recordings) SHALL be owned by the uid that writes them, mode `0770` or narrower.

#### Scenario: After provision

- **WHEN** `--provision` mounts the data disk
- **THEN** the mount point is owned by the container uid and is not writable by other users

### Requirement: App container runs hardened

The app container SHALL run with all capabilities dropped, `no-new-privileges`, a PID limit and a zero core-dump limit.

#### Scenario: Container flags

- **WHEN** the deploy starts the app container
- **THEN** `docker inspect` shows `CapDrop: ["ALL"]`, `no-new-privileges`, a PID limit and `core=0`

### Requirement: Sidecar images pinned

The Playwright sidecar image SHALL be referenced by an exact version or digest set in one place shared by the deploy scripts and the compose file, never by `latest`. The service launcher SHALL run from the app image of the deployed revision.

#### Scenario: Deploy pulls sidecars

- **WHEN** the deploy pulls a sidecar image
- **THEN** it pulls the pinned reference
