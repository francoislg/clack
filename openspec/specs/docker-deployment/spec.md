# docker-deployment Specification

## Purpose
Covers how Clack is packaged and deployed with Docker: the setup script, Dockerfile, tools base image and overlay, credential and auth layout, and the GCE deploy flow (Artifact Registry, build cache, committed-revision builds, pre-swap drain gate, and sidecars).

## Requirements

### Requirement: Docker Setup Script
The system SHALL provide an interactive setup script that configures credentials required for Docker deployment.

#### Scenario: Script creates auth directory structure
- **WHEN** `scripts/docker-setup.sh` is executed
- **THEN** the script creates `<secure>/auth/` directory, in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below), if it doesn't exist

#### Scenario: Missing config file
- **WHEN** `data/config.json` does not exist
- **THEN** the script offers to copy from `data/config.example.json`
- **AND** opens the file in `$EDITOR` for customization

#### Scenario: GitHub App credentials configuration
- **WHEN** no `<secure>/auth/github.json` exists
- **THEN** the script prompts for GitHub App ID, Installation ID, and private key path
- **AND** copies the private key to `<secure>/auth/github-app.pem`
- **AND** sets correct permissions (600 for private key)
- **AND** saves credentials to `<secure>/auth/github.json`

#### Scenario: GitHub App instructions displayed
- **WHEN** GitHub App credentials are not yet configured
- **THEN** the script displays instructions for creating a GitHub App
- **AND** lists the required permissions: `contents: read & write`, `pull_requests: read & write`, `metadata: read`
- **AND** explains how to install the app on the target organization
- **AND** explains where to find the App ID and Installation ID

#### Scenario: Slack credentials configuration
- **WHEN** no `<secure>/auth/slack.json` exists
- **THEN** the script prompts for bot token, app token, and signing secret
- **AND** validates token formats (xoxb-* for bot, xapp-* for app)
- **AND** saves credentials to `<secure>/auth/slack.json`

#### Scenario: API key configuration
- **WHEN** no `ANTHROPIC_API_KEY` is configured in `<secure>/auth/.env`
- **THEN** the script prompts for the API key
- **AND** saves it to `<secure>/auth/.env`

#### Scenario: Credential validation
- **WHEN** setup completes
- **THEN** the script validates GitHub App credentials exist and private key is present
- **AND** validates Slack tokens match expected formats
- **AND** validates Claude authentication is configured
- **AND** validates `data/config.json` exists and is readable

#### Scenario: Docker command output
- **WHEN** all validations pass
- **THEN** the script outputs the complete `docker build` and `docker run` commands

### Requirement: Dockerfile
The system SHALL provide a Dockerfile that builds a production-ready container image.

#### Scenario: Multi-stage build
- **WHEN** Docker image is built
- **THEN** TypeScript compilation occurs in a builder stage
- **AND** only production artifacts are copied to the final image

#### Scenario: Required system dependencies
- **WHEN** Docker image is built
- **THEN** the image includes git and the `github-mcp-server` binary
- **AND** those dependencies are provided by the `clack:tools` base image the production stage builds `FROM`, not installed in the application Dockerfile

#### Scenario: Non-root user
- **WHEN** container runs
- **THEN** the application runs as a non-root user named "clack"

#### Scenario: Volume mount points
- **WHEN** container runs
- **THEN** `/app/data/config.json` is mountable for configuration
- **AND** the credentials directory is mounted separately from `/app/data` at the container path given by `CLACK_SECURE_DIR`
- **AND** `/app/data/repositories/` is mountable for persistence

### Requirement: Auth Directory Structure
The system SHALL use a dedicated auth directory for all credentials.

#### Scenario: Auth directory gitignored
- **WHEN** credentials are stored in `<secure>/auth/` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below)
- **THEN** the contents are excluded from git via `.gitignore`
- **AND** example files are preserved for reference

#### Scenario: GitHub App credentials location
- **WHEN** Docker container runs
- **THEN** GitHub App config is loaded from `<secure>/auth/github.json`
- **AND** the private key is loaded from the path specified in the config

#### Scenario: Slack credentials location
- **WHEN** Docker container runs
- **THEN** Slack tokens are loaded from `<secure>/auth/slack.json`

#### Scenario: Environment file location
- **WHEN** Docker container runs
- **THEN** Claude authentication is loaded from `<secure>/auth/.env`
- **AND** supports either `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`

### Requirement: Slack Credential Separation
The system SHALL load Slack credentials from a separate auth file.

#### Scenario: Slack auth file format
- **WHEN** `<secure>/auth/slack.json` in the credentials directory (`CLACK_SECURE_DIR`, `<secure>` below) is read
- **THEN** it contains `botToken`, `appToken`, and `signingSecret` fields

#### Scenario: Config file without Slack secrets
- **WHEN** `data/config.json` is read
- **THEN** it does not contain Slack token fields
- **AND** it contains only non-sensitive configuration (reactions, repos, settings)

#### Scenario: Missing Slack auth file
- **WHEN** `<secure>/auth/slack.json` does not exist
- **THEN** the application exits with clear error message
- **AND** the error message explains how to create the file or run setup script

#### Scenario: Migration from old config format
- **WHEN** setup script detects Slack tokens in `data/config.json`
- **THEN** it offers to migrate them to `<secure>/auth/slack.json`
- **AND** removes tokens from `data/config.json` after successful migration

### Requirement: Docker Ignore
The system SHALL provide a `.dockerignore` file for build optimization.

#### Scenario: Exclude development files
- **WHEN** Docker image is built
- **THEN** `node_modules/`, `dist/`, `.git/`, and IDE files are excluded from context

#### Scenario: Exclude sensitive data
- **WHEN** Docker image is built
- **THEN** `data/config.json`, the credentials directory, and `data/repositories/` are excluded from context

### Requirement: GCE Deployment Script
The system SHALL provide one deployment script for Google Compute Engine, `scripts/gce-deploy.sh`, that builds and distributes the container image via Google Artifact Registry and swaps the running container. The deploy SHALL NOT write files under the VM's data directory; data moves only through `scripts/gce-push.sh` and `scripts/gce-pull.sh`.

#### Scenario: Deploy to GCE
- **WHEN** `npm run deploy:gce` (or `scripts/gce-deploy.sh`) is executed against an existing instance
- **THEN** the script enables `artifactregistry.googleapis.com`
- **AND** builds and pushes the Docker image to an Artifact Registry Docker repository (image path `<region>-docker.pkg.dev/<project>/<repo>/clack:latest`)
- **AND** pulls the image on the VM and swaps the container, with the persistent data disk mounted at `/app/data`
- **AND** writes no file under the VM's data directory

#### Scenario: Deploy waits for idle before the swap
- **WHEN** the deploy has pulled the new image and the old container is still running
- **THEN** it waits, with the bot still accepting work, until the status endpoint reports `busy: false`
- **AND** it stops waiting after `IDLE_MAX_WAIT` seconds (default 900), or at once when the status endpoint can't be read, and proceeds to the in-process drain
- **AND** `--no-idle-wait` skips the wait

#### Scenario: GCE prerequisites check
- **WHEN** the deploy script runs
- **THEN** it verifies the GCP project and the zone are set
- **AND** verifies the instance exists, pointing to `--provision` when it does not

#### Scenario: Instance settings come from local configuration
- **WHEN** any gce-* script needs the zone, instance, project, Artifact Registry repository, machine type, or SSH source ranges
- **THEN** it reads `GCE_*` environment variables, falling back to the gitignored `data/gce.env`
- **AND** no zone, region, IP range, or project name is hardcoded in the committed scripts or docs; `data/gce.env.example` carries only example values
- **AND** a missing zone fails the run with a message naming `GCE_ZONE`

#### Scenario: VM connections go through IAP
- **WHEN** any gce-* script or the sync engine connects to the VM
- **THEN** it runs `gcloud compute ssh --tunnel-through-iap`
- **AND** provisioning creates the SSH firewall rule admitting only `GCE_SSH_SOURCE_RANGES`, refusing to create it when that setting is empty

#### Scenario: First-time provisioning
- **WHEN** `scripts/gce-deploy.sh --provision` runs
- **THEN** it creates any missing VPC network, SSH firewall rule, data disk, and VM, grants the VM service account Artifact Registry read access on VM creation, and installs the data-disk mount startup script
- **AND** it seeds the data disk from local `data/` (caches excluded) only when the remote data directory is absent or empty
- **AND** it skips the seed and says so when the remote data directory already holds files

#### Scenario: Image reference is a single source of truth
- **WHEN** any gce-* script needs the image reference
- **THEN** it reads `IMAGE_NAME` from `scripts/gce-common.sh`
- **AND** `IMAGE_NAME` resolves to the Artifact Registry path (not a `gcr.io` path)

#### Scenario: VM authenticates to Artifact Registry
- **WHEN** the VM pulls the image during a deploy
- **THEN** the Docker credential helper is configured for the Artifact Registry host (`<region>-docker.pkg.dev`)
- **AND** the VM service account has at least `roles/artifactregistry.reader` covering the repository (granted at project or repository scope — project-level by default per design)

#### Scenario: VM service account lacks read access
- **WHEN** the VM pulls the image but its service account lacks `roles/artifactregistry.reader`
- **THEN** the pull fails with a 403 error (Artifact Registry is strictly IAM-gated, unlike GCR's backing bucket)
- **AND** the operator must grant the role before the pull can succeed

### Requirement: Artifact Registry Repository Provisioning
The deployment process SHALL provision a Google Artifact Registry Docker repository before the first image push, since Artifact Registry does not auto-create repositories.

#### Scenario: Repository created once in the deploy region
- **WHEN** the AR repository does not yet exist
- **THEN** a one-time `gcloud artifacts repositories create` step creates a Docker-format repository in the same region as the VM zone
- **AND** subsequent deploys reuse the existing repository without recreating it

#### Scenario: Region matches the VM zone
- **WHEN** the Artifact Registry repository is created
- **THEN** its location is the region derived from the VM `ZONE` by removing the trailing zone-letter suffix (e.g. `us-central1-a` → `us-central1`)
- **AND** the image path region in `IMAGE_NAME` matches that location

### Requirement: Change Workflow Setup Instructions

The system SHALL provide setup instructions for enabling the change request workflow.

#### Scenario: Docker setup prompts for change workflow
- **WHEN** running `scripts/docker-setup.sh`
- **THEN** the script asks if the user wants to enable change requests
- **AND** explains that this allows devs to create PRs through Slack
- **AND** warns about the additional permissions required

#### Scenario: GitHub App write permissions for changes
- **GIVEN** the user enables change workflow
- **WHEN** the setup script runs
- **THEN** it explains that the GitHub App needs Contents: Read & write permission
- **AND** explains that the GitHub App needs Pull requests: Read & write permission

### Requirement: Worktree Volume Mount

The system SHALL support volume mounting for worktrees in Docker.

#### Scenario: Worktree volume in docker run command
- **GIVEN** change workflow is enabled
- **WHEN** the setup script outputs docker commands
- **THEN** it includes a volume mount for `data/worktrees/`
- **AND** the mount is read-write (not `:ro`)

#### Scenario: Worktree directory permissions
- **WHEN** the Docker container runs with change workflow enabled
- **THEN** the `clack` user has write permissions to `data/worktrees/`
- **AND** can create and delete directories

### Requirement: GitHub API Access via Octokit

The system SHALL use the Octokit library with GitHub App authentication for all GitHub API operations.

#### Scenario: Octokit client initialization
- **WHEN** the application starts
- **THEN** it validates GitHub App credentials (App ID, Installation ID, private key)
- **AND** generates a test installation token to verify access

#### Scenario: PR operations via Octokit
- **WHEN** change workflow is enabled
- **THEN** PR creation, merge, close, and review operations use Octokit API calls
- **AND** no external CLI tools are required for GitHub operations

### Requirement: GitHub MCP Server Binary

The system SHALL include the `github-mcp-server` binary in the Docker image, provided via the `clack:tools` base image.

#### Scenario: Binary installed in the tools base image
- **WHEN** the `clack:tools-base` image is built from `Dockerfile.tools`
- **THEN** the `github-mcp-server` static binary is downloaded from the official GitHub releases
- **AND** installed to `/usr/local/bin/github-mcp-server`
- **AND** the version is controlled by a build arg `GITHUB_MCP_SERVER_VERSION`
- **AND** the application image inherits the binary by building `FROM clack:tools`

#### Scenario: Binary works on Alpine
- **WHEN** the binary is downloaded
- **THEN** it is the `Linux_x86_64` variant (statically compiled, no glibc dependency)
- **AND** it runs correctly on the `node:22-alpine` tools base image

### Requirement: Status Port Published to Loopback

The GCE deploy SHALL run the container with the runtime status port published to the VM's loopback interface only, so the deploy script can poll `GET /status` from the VM host. The port SHALL NOT be published on a public interface.

#### Scenario: Container publishes status port to localhost

- **WHEN** `scripts/gce-deploy.sh` runs the new container
- **THEN** the `docker run` command publishes the status port as `127.0.0.1:<port>:<port>`
- **AND** the port is reachable as `localhost:<port>` from the VM host
- **AND** it is not bound to a public address

### Requirement: Pre-Swap Drain Gate

Before starting the new container, the deploy SHALL drain the running bot by stopping the old container with a bounded stop timeout (`docker stop -t <budget>`), delegating the drain to the in-process graceful-shutdown sequence. The stop timeout SHALL be at least the process grace budget so the process is allowed to finish in-flight runs and exit cleanly before Docker escalates to SIGKILL. The deploy SHALL NOT poll `GET /status` externally to gate the swap.

#### Scenario: Old container stopped with a bounded timeout

- **WHEN** the deploy reaches the container swap
- **THEN** it stops the old container with `docker stop -t <budget>`, where `<budget>` is at least the process grace budget
- **AND** the process drains its in-flight runs in-process before exiting

#### Scenario: Idle bot exits promptly

- **WHEN** the old container is stopped
- **AND** the process has no in-flight runs
- **THEN** the process exits promptly and the deploy proceeds to start the new container without waiting the full timeout

#### Scenario: Busy bot is allowed to finish within the timeout

- **WHEN** the old container is stopped
- **AND** in-flight runs are still executing
- **THEN** the process is allowed up to its grace budget to finish those runs
- **AND** the deploy proceeds to start the new container once the process has exited

#### Scenario: Wedged run does not block the deploy indefinitely

- **WHEN** in-flight runs have not finished by the grace budget
- **THEN** the process stops the stragglers and exits
- **AND** Docker's stop timeout ensures the swap proceeds regardless

### Requirement: Deploy Skill Surfaces the Drain Phase

The `/deploy` skill SHALL surface the drain phase to the operator: its Monitor output filter SHALL match the deploy script's drain-phase marker (the progress line the script prints before the bounded `docker stop -t`), and its phase-acknowledgement guidance SHALL include the drain phase.

#### Scenario: Skill acknowledges the drain phase

- **WHEN** the deploy prints its drain-phase marker before stopping the old container
- **THEN** the skill's Monitor filter captures that marker
- **AND** the skill has a phase-acknowledgement entry for the drain phase, so the operator understands why the deploy may pause on `docker stop` before the swap
- **AND** the filter keys off the script marker because the in-process drain's own log lines go to `docker logs`, not the deploy script's stdout

### Requirement: Tools Base Image

The system SHALL provide a pinned tools base image (`clack:tools`) that carries the rarely-changing system layer, and the application image SHALL build `FROM` it rather than installing those layers directly.

#### Scenario: Image names denote registry-qualified references

- **WHEN** this capability names `clack:tools` or `clack:tools-base`
- **THEN** the name denotes the Artifact-Registry-qualified image reference (`<region>-docker.pkg.dev/<project>/<repo>/clack:tools` and `…/clack:tools-base`)
- **AND** every Docker `FROM` clause uses the full reference, since a bare name would resolve to Docker Hub

#### Scenario: Generic tools image contents

- **WHEN** the generic tools image (`clack:tools-base`) is built from `Dockerfile.tools`
- **THEN** it is based on `node:22-alpine`
- **AND** it installs `git`, `curl`, `bash`, `ffmpeg`, and `lsof`
- **AND** it enables `corepack`
- **AND** it installs the `github-mcp-server` binary at `/usr/local/bin/github-mcp-server`, its version controlled by the `GITHUB_MCP_SERVER_VERSION` build arg

#### Scenario: Application image builds from the tools image

- **WHEN** the application `Dockerfile` production stage is built
- **THEN** it bases `FROM ${TOOLS_IMAGE}`, a global build arg defaulting to the bare `clack:tools` and supplied by the deploy as the AR-qualified reference via `--build-arg`
- **AND** the checked-in `Dockerfile` contains no hardcoded Artifact Registry path
- **AND** it does not re-run `apk add` for the tools-image system dependencies
- **AND** it does not download the `github-mcp-server` binary
- **AND** the builder stage remains `node:22-alpine`, matching the tools base image's Node major version

#### Scenario: Runtime container behavior unchanged

- **WHEN** the resulting application image runs
- **THEN** the application runs as the non-root `clack` user
- **AND** the same volume mount points, published status port, and data-disk behavior apply as before this change

### Requirement: Conditional Tools Image Rebuild

The GCE deploy SHALL rebuild and push the tools image only when its inputs change, and SHALL otherwise reuse the already-pushed tools image, so a code-only deploy runs a single application build.

#### Scenario: Tools inputs unchanged — reuse

- **WHEN** `scripts/gce-deploy.sh` runs
- **AND** an image tagged with the current tools content hash (`clack:tools-<hash>`) already exists in Artifact Registry
- **THEN** the script does not rebuild the tools image
- **AND** it runs a single application build producing `clack:latest`, passing `--build-arg TOOLS_IMAGE=…/clack:tools-<hash>`

#### Scenario: Tools inputs changed — rebuild

- **WHEN** `scripts/gce-deploy.sh` runs
- **AND** no image tagged with the current tools content hash exists in Artifact Registry
- **THEN** the script builds the tools image and pushes it as `clack:tools-<hash>` (content-addressed; no mutable `clack:tools` tag)
- **AND** it then runs the application build with `--build-arg TOOLS_IMAGE=…/clack:tools-<hash>`

#### Scenario: Content hash covers tools inputs

- **WHEN** the tools content hash is computed
- **THEN** it is a SHA-256 digest derived from the full contents of `Dockerfile.tools`
- **AND** when the per-instance overlay directory (`data/docker/`) is present, the contents of every file under it are included in the hash (a superset of the overlay build inputs — an edit to an unbuilt file such as the README merely triggers a harmless extra tools rebuild)
- **AND** an edit to the system-dependency list or the `github-mcp-server` version changes the hash

#### Scenario: Bootstrap on a fresh registry

- **WHEN** `scripts/gce-deploy.sh` runs against an Artifact Registry with no tools image
- **THEN** the tools image is built and pushed before the application build
- **AND** the application build succeeds with `--build-arg TOOLS_IMAGE=…/clack:tools-<hash>`

#### Scenario: Existence check is inconclusive

- **WHEN** the check for `clack:tools-<hash>` in Artifact Registry cannot confirm the tag exists (registry unreachable, credential error, or any non-success result)
- **THEN** the script treats the tools image as missing and rebuilds it
- **AND** it does not silently reuse a possibly-absent image

#### Scenario: Tools build or push failure aborts the deploy

- **WHEN** the tools image build or its push fails
- **THEN** the script aborts before the application build (it runs under `set -e`)
- **AND** a tools image that was already pushed under its content-hash tag before the failure is safely reused on the next run, since its hash is unchanged

### Requirement: Per-Instance Tools Overlay

When a per-instance overlay Dockerfile is present, it SHALL layer on the tools base image (not on the deployed application image) and be rebuilt only together with the tools image, preserving the in-image hook path referenced by worker settings.

#### Scenario: Overlay present

- **WHEN** `data/docker/Dockerfile.custom` exists and the tools image is (re)built
- **THEN** the generic tools image is pushed to the mutable `clack:tools-base` and the overlay is built `FROM clack:tools-base`
- **AND** it installs `jq` and the `claude-dont` hook at `/opt/worker-hooks/claude-dont/`, staying root (the app stage owns the final `USER clack` switch)
- **AND** the overlay result is pushed as the content-addressed `clack:tools-<hash>`
- **AND** no separate overlay build runs on top of the application image

#### Scenario: Overlay absent

- **WHEN** `data/docker/Dockerfile.custom` does not exist
- **THEN** `Dockerfile.tools` is built straight to `clack:tools-<hash>` with no second build
- **AND** the application image builds `FROM` that same `clack:tools-<hash>` exactly as with an overlay present

#### Scenario: Overlay rebuilt only with tools inputs

- **WHEN** only application source changes between deploys and the overlay tree is unchanged
- **THEN** the overlay is not rebuilt (the tools content hash is unchanged, so the tools tag already exists)
- **AND** the deploy runs a single application build `FROM` the existing `clack:tools-<hash>`

### Requirement: Application Build Uses a Registry Build Cache

The GCE deploy SHALL build the application image with a BuildKit registry cache backed by Artifact Registry, so that a build whose `package-lock.json` is unchanged restores the `npm ci` layers from cache instead of reinstalling dependencies. The cache SHALL NOT alter the contents or size of the deployed image.

#### Scenario: Cache imported and exported on every app build

- **WHEN** `scripts/gce-deploy.sh` builds the application image
- **THEN** it runs `docker buildx build` with `--cache-from type=registry,ref=…/clack:buildcache`
- **AND** `--cache-to type=registry,ref=…/clack:buildcache,mode=max,ignore-error=true`
- **AND** it passes `--build-arg TOOLS_IMAGE=…/clack:tools-<hash>` and pushes `clack:latest` to Artifact Registry

#### Scenario: mode=max caches both dependency stages

- **WHEN** the registry cache is exported
- **THEN** it includes the builder stage's full `npm ci` layer and the runtime stage's `npm ci --omit=dev` layer (not only the final stage)

#### Scenario: Unchanged lockfile restores npm ci from cache

- **WHEN** a deploy runs and `package-lock.json` is unchanged since the cached build
- **AND** the tools image it builds `FROM` is unchanged
- **THEN** both `npm ci` layers are restored from the registry cache (shown as `CACHED` in the build output) rather than reinstalling from the npm registry

#### Scenario: First build on a cold registry populates the cache

- **WHEN** a deploy runs against an Artifact Registry with no `clack:buildcache` tag
- **THEN** the `npm ci` layers run in full (no cache hit)
- **AND** the cache is exported to `clack:buildcache` for subsequent builds

#### Scenario: Changed lockfile reinstalls and refreshes the cache

- **WHEN** a deploy runs and `package-lock.json` has changed
- **THEN** `npm ci` reruns for the affected stage(s)
- **AND** the refreshed cache is exported to `clack:buildcache` for subsequent builds

#### Scenario: Cache export failure does not fail the deploy

- **WHEN** the cache export to the registry fails (transient error, auth/permission denied)
- **THEN** the `ignore-error=true` on `--cache-to` keeps the failure a warning rather than a build error
- **AND** the build still pushes `clack:latest` and the deploy proceeds

#### Scenario: Deployed image is unchanged by caching

- **WHEN** the cached build produces `clack:latest`
- **THEN** the image contains only prod `node_modules` and the compiled `dist` (the builder stage's devDeps are not shipped)
- **AND** its contents and size are identical to a build produced without the cache

#### Scenario: Cache backend requires the container driver

- **WHEN** the app-build step configures buildx
- **THEN** it creates and uses a `docker-container`-driver builder (required for `--cache-to type=registry`) in the same build step
- **AND** it builds for `linux/amd64`

#### Scenario: Cache artifact is never deployed

- **WHEN** the VM pulls the deployed image
- **THEN** it pulls only `clack:latest`
- **AND** it never pulls `clack:buildcache` (a build-time cache artifact)

### Requirement: Deploy Builds a Committed Revision

`scripts/gce-deploy.sh` SHALL build the image from `git archive HEAD` (never from the working tree) and SHALL record the commit SHA as the image label `clack.build-sha`. Before building, it SHALL read that label from the running container and refuse to deploy when prod runs HEAD already (unless `--redeploy`), when prod runs a commit that is not an ancestor of HEAD (unless `--allow-rollback`), or when prod's image carries no SHA (unless `--allow-unstamped`).

#### Scenario: Uncommitted changes are not shipped

- **WHEN** the working tree has uncommitted changes to `src/`
- **THEN** the deployed image contains only the committed HEAD sources

#### Scenario: Prod runs a commit HEAD does not contain

- **WHEN** the running container's `clack.build-sha` is not an ancestor of HEAD
- **THEN** the deploy aborts before building, naming both commits

#### Scenario: Prod runs HEAD already

- **WHEN** the running container's `clack.build-sha` equals HEAD
- **THEN** the deploy aborts before building unless `--redeploy` is passed

### Requirement: Sidecars Change Only With Cause

When the tester is enabled, the deploy SHALL create the `clack-playwright` sidecar only when it is missing, and SHALL recreate it only when the Playwright config file's content differs from the copy on the VM. It SHALL pull a sidecar image only when that image is absent on the VM, or when `--refresh-sidecars` is passed. The Playwright config SHALL be written to the VM only when its content differs.

#### Scenario: Unchanged sidecar left running

- **WHEN** the deploy runs, the Playwright sidecar is running, and the config file is identical on both sides
- **THEN** the sidecar is not stopped, recreated, or re-pulled

#### Scenario: Changed config recreates the sidecar

- **WHEN** the Playwright config file differs from the VM copy
- **THEN** the new config is written and the sidecar is recreated on its existing image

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
