# Credentials directory: VM rollout and rollback

Clack keeps every credential (Slack, GitHub App, the `.env`, service-account files) in one credentials directory, set by `CLACK_SECURE_DIR` (default `./secure`), under `auth/`. Encrypted stores go in `secrets/`. The directory lies outside `data/`, so nothing rooted in `data/` (agents, MCP servers, sync scripts, sidecars) reaches it. Boot refuses a `CLACK_SECURE_DIR` that equals, lies inside, or contains `data/`.

This note is for the operator rolling it out on the GCE VM. Paths below use the placeholders from `data/gce.env`:

- `<secure-host>` = `GCE_SECURE_HOST_DIR` (on the VM, beside `data/` on the data disk)
- `<secure-container>` = `GCE_SECURE_CONTAINER_DIR` (inside the app container; it becomes `CLACK_SECURE_DIR`)
- `<data>` = the VM data directory (`/mnt/disks/clack-data/data`)

## 1. Set the paths

Add both settings to the local `data/gce.env` (see `data/gce.env.example`):

```bash
GCE_SECURE_HOST_DIR=/mnt/disks/clack-data/secure
GCE_SECURE_CONTAINER_DIR=/app/secure
```

`scripts/gce-deploy.sh` stops before touching any container when either is missing, relative, or overlaps the data directory, and names the setting.

## 2. Deploy

```bash
scripts/gce-deploy.sh
```

What the deploy does with credentials:

1. **Before pulling the image** (the old container still runs), it checks every file in `<data>/auth` against `<secure-host>/auth`. A file present in both with different content is a conflict: the deploy stops, names the file, and changes nothing. It also stops when no `.env` exists in either place.
2. **While the old container still runs, immediately before stopping it**, it moves the credentials on the host, file by file, walking subfolders (symlinks, `MOVED.txt`, `.gitkeep` and `*.example*` files stay where they are):
   - only in `<data>/auth` → copied to `<secure-host>/auth` with mode `0600`, verified, then removed from `<data>/auth`;
   - in both with identical content → removed from `<data>/auth`;
   - in both with different content → conflict, nothing is overwritten;
   - a copy that fails verification is removed, keeping the source.

   It leaves a `MOVED.txt` pointer in `<data>/auth`, rewrites references to moved files in `<secure-host>/auth/.env` to `<secure-container>/auth/` — both `data/auth/...` spellings and relative values (such as `../auth/sa.json`) that resolve into `<data>/auth` from the MCP cwd (`<data>/repositories`) or the app cwd (docker reads `--env-file` before the app starts), and resets the directory to `0700` and its files to `0600`, all owned by the container user (uid 1001). A failed move aborts the deploy with the old container still up and nothing stopped.

3. It stops the old container, then starts the app container with `--env-file <secure-host>/auth/.env`, `-e CLACK_SECURE_DIR=<secure-container>`, and `-v <secure-host>:<secure-container>`. The Playwright sidecar, the `clack-svc-launcher` sidecar, and the `clack-svc-*` tester services never get that mount or any folder above it.

At startup the app runs its own relocation (`relocateLegacyCredentials`) before reading any credential. After the host move it finds nothing to move; it still rewrites old-location references in `.env` and the `privateKeyPath` in `github.json`. In `.env` that covers `data/auth/...` spellings and relative values that resolve into `data/auth` from the MCP cwd (`data/repositories`) or the app cwd; a rewritten variable the process environment still holds at its old value (set by `--env-file`) is updated to the new path. It applies the same per-file rules, so an interrupted move resumes on the next start and a conflict stops boot naming the file.

Right after the relocation, at startup and on every soft restart, `warnMissingCredentialPaths` logs a warning naming each `.env` variable that points at a credential path where nothing exists (a key ending in `_CREDENTIALS`, `_FILE`, `_PATH`, `_KEY_FILE` or `_DIR`, or a `.json`/`.pem`/`.key` value; relative paths are tried against both cwds), with the resolved path.

`--provision` on an empty VM seeds `<secure-host>` from the local credentials directory (`CLACK_SECURE_DIR`, default `./secure`) when the VM's is empty.

## 3. Tighten previously pushed files (once)

Files pushed to the VM before this change can be group- or world-readable; `scripts/gce-push.sh` only sets owner-only modes on files it writes. Run once:

```bash
source scripts/gce-common.sh
gce_ssh --command="sudo find /mnt/disks/clack-data/data /mnt/disks/clack-data/.gce-sync-backups -path /mnt/disks/clack-data/data/tester/recordings -prune -o -exec chmod go-rwx {} +"
```

`data/tester/recordings` is skipped: the Playwright sidecar writes there as a different user.

## 4. Verify

- **Slack connects**: the deploy reaches `Clack is ready` and the bot answers a DM.
- **GitHub works**: ask a question that lists repositories or reads `git log`; for the Changes Workflow, a PR action succeeds.
- **MCP servers list tools**: no owner DM about a server that can't list its tools or was refused at load; `attach_integration` on an on-demand server works.
- **A credential read is refused**: ask Clack to read `<secure-container>/auth/.env`; the answer reports that credentials are not readable by agents.
- **Nothing left in data**: `<data>/auth` holds only `MOVED.txt` (`sudo ls -la <data>/auth`).
- **Modes**: `sudo ls -la <secure-host> <secure-host>/auth` shows `drwx------` directories and `-rw-------` files owned by 1001.
- **Playwright sidecar has no credentials mount** (tester enabled):

  ```bash
  gce_ssh --command="docker inspect clack-playwright --format '{{range .Mounts}}{{.Source}} {{end}}'"
  ```

  The output lists only the recordings folder and the Playwright config, nothing at or above `<secure-host>`.

## Rollback

The previous image reads `<data>/auth`, so the files go back before it starts.

1. On the VM, copy the credentials back and undo the path rewrites:

   ```bash
   sudo cp -p <secure-host>/auth/* <secure-host>/auth/.env <data>/auth/
   sudo rm -f <data>/auth/MOVED.txt
   sudo sed -i 's#<secure-container>/auth/#/app/data/auth/#g' <data>/auth/.env <data>/auth/github.json
   ```

2. Deploy the previous commit: check it out and run `scripts/gce-deploy.sh --allow-rollback`. That version of the script uses `--env-file <data>/auth/.env` and mounts only `data/`.
3. To roll forward again, remove the `<data>/auth` copies first (keeping `<secure-host>/auth` as the current set). A file present in both with different content stops the deploy as a conflict.

Locally, the same applies: move `secure/auth/*` back to `data/auth/`, change `secure/auth/` paths in `.env` and `github.json` back to `data/auth/`, and run the previous commit.
