# GCE sync and deploy

The root `CLAUDE.md` holds the summary; this file holds the detail.

## GCE sync and deploy

Four commands move things to and from the GCE VM, and nothing else writes its data disk. Instance settings (`GCE_ZONE`, `GCE_INSTANCE`, `GCE_PROJECT`, `GCE_AR_REPO`, `GCE_MACHINE_TYPE`, `GCE_SSH_SOURCE_RANGES`, `GCE_SERVICE_ACCOUNT`, `GCE_SIDECAR_SECRETS_HOST_DIR`) come from the environment or the gitignored `data/gce.env` (`data/gce.env.example` lists them); committed scripts and docs carry no zone, region, IP range, or project name. Every VM connection goes through IAP (`gce_ssh` in `scripts/gce-common.sh`, `--tunnel-through-iap` in `scripts/gceSync/vm.ts`), and the SSH firewall rule admits only `GCE_SSH_SOURCE_RANGES`.

- `scripts/gce-deploy.sh` — image-only: builds the committed HEAD (`git archive`, so uncommitted work never ships), stamps it as image label `clack.build-sha`, and refuses when prod already runs HEAD (`--redeploy`), runs a commit HEAD doesn't contain (`--allow-rollback`), or carries no stamp (`--allow-unstamped`). Before swapping the container it waits, with the bot still running and accepting everything, until `/status` reports `busy: false` (capped by `IDLE_MAX_WAIT`, default 900s, then it falls through to the in-process drain; `--no-idle-wait` skips the wait), so the drain finds nothing left to wait for instead of stopping in-flight runs at its own cap. Before the swap it applies `data/sidecars.json` (`scripts/sidecars/vm.ts`): it refuses when the VM's copy differs from the local one, builds the sidecar proxy image when Artifact Registry lacks it, creates or recreates only the sidecars that changed, and waits for them to report healthy; any failure stops the deploy with the old container still running. The app container then joins each sidecar's network and runs with `CLACK_SIDECAR_NETWORK=container`; its memory cap leaves `SIDECAR_PROXY_MEM_MB` (default 128) per sidecar. Sidecar credentials live in `GCE_SIDECAR_SECRETS_HOST_DIR`, required once a sidecar is listed. See [`docs/sidecars.md`](sidecars.md). It writes no data files. `--provision` creates the VPC/firewall/disk/VM and seeds the data disk only when it is empty (`scripts/lib/gce-provision.sh`).
- `scripts/gce-push.sh` — local → VM over the `data/.deploy-include` manifest, one file at a time. Creates missing files; replaces an existing VM file only when named with `--overwrite <path>` AND its VM copy is unchanged since the last sync (re-checked on the VM right before writing); backs replaced files up to `/mnt/disks/clack-data/.gce-sync-backups/`; never deletes; rejects runtime-owned paths (`data/state`, `data/sessions`, …).
- `scripts/gce-pull.sh` — VM → local. Replaces local files the VM changed since the last sync (backing up a local copy that had its own edits to `data/.gce-sync-backups/`), keeps files changed only locally, never deletes. `--all` widens the scope to the whole data tree.
- `scripts/gce-plugin-deploy.sh <plugin-repo-dir>` — ships a plugin kept in its own repository: builds its committed HEAD in a clean export (lockfile install with lifecycle scripts disabled, `build`), scans the single entry file with the local-plugin rules (a lint, not a security boundary: a deployed plugin is trusted code), and writes `data/plugins/<name>/index.js` plus a `.deployed.json` record (commit, entry hash, time) through the sync engine's hash-checked, backed-up, owner-only upload. Refuses the commit the record already names (`--redeploy`), a VM plugin folder with files but no record (`--replace`), an `--entry` outside the build, and symlinks on the VM write path; warns when the VM entry's hash differs from the record and when `data/config.json` doesn't list the entry; takes `--dry-run`, `--name`, `--entry`. The entry watcher reloads the plugin; the entry stays out of `data/.deploy-include`. See [`docs/external-plugins.md`](external-plugins.md).

Both sync commands classify each file against a per-clone baseline of last-agreed hashes (`data/.gce-sync-baseline.json`), print the plan before acting, and take `--dry-run` / `--show <file>`. The engine is `scripts/gceSync/` (pure planner in `plan.ts`).

## VM service account

The VM runs as a dedicated service account named by `GCE_SERVICE_ACCOUNT` in `data/gce.env` (a short name, expanded to `<name>@<project>.iam.gserviceaccount.com`, or a full email), never as the default compute service account. The account holds one role, `roles/artifactregistry.reader`, bound on the image repository (`GCE_AR_REPO`), not on the project. The VM's access scopes are `cloud-platform`; the role is what bounds the account.

- `--provision` requires `GCE_SERVICE_ACCOUNT`. Before creating the VM it creates the account when missing, makes sure the Artifact Registry repository exists, binds the reader role on it, and creates the VM with `--service-account` and `--scopes=cloud-platform`.
- Every deploy reads the VM's account (`serviceAccounts[0].email`) before building. A VM running as the default compute service account (`…-compute@developer.gserviceaccount.com`) stops the deploy, which prints the move commands below with the instance's and `GCE_SERVICE_ACCOUNT`'s values filled in (with `GCE_SERVICE_ACCOUNT` unset, it asks for it instead). A VM running as an account other than `GCE_SERVICE_ACCOUNT` gets a warning and the deploy continues.

Moving an existing VM onto the account is a one-time operator step:

1. Create the account: `gcloud iam service-accounts create <name> --display-name="Clack VM" --project=<project>`.
2. Bind the role on the repository: `gcloud artifacts repositories add-iam-policy-binding <repo> --location=<region> --project=<project> --member="serviceAccount:<email>" --role=roles/artifactregistry.reader`.
3. Stop the VM: `gcloud compute instances stop <instance> --zone=<zone>`.
4. Switch its account: `gcloud compute instances set-service-account <instance> --zone=<zone> --service-account=<email> --scopes=cloud-platform`.
5. Start it: `gcloud compute instances start <instance> --zone=<zone>`.
6. Deploy: `scripts/gce-deploy.sh`.

Clack is down from the stop until the start finishes and the next deploy brings it up.
