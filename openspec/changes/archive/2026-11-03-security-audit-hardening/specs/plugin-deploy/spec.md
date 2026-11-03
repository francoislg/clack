## MODIFIED Requirements

### Requirement: Deploy builds the plugin's committed HEAD

`scripts/gce-plugin-deploy.sh <plugin-repo-dir>` SHALL export the plugin repository's committed HEAD into a clean temporary directory, install its dependencies from its `pnpm-lock.yaml` or `package-lock.json` with install scripts disabled (refusing a repository with neither), and run its `build` script there. Uncommitted work in the plugin repository SHALL never ship; the script SHALL say so when the working tree is dirty.

#### Scenario: Dirty plugin repository

- **WHEN** the plugin repository has uncommitted changes
- **THEN** the script prints that only the committed HEAD is deployed and builds from it

#### Scenario: Not a git repository

- **WHEN** `<plugin-repo-dir>` is not a git repository or has no commit
- **THEN** the script exits non-zero naming the problem and writes nothing to the VM

#### Scenario: No recognized lockfile

- **WHEN** the plugin repository has neither `pnpm-lock.yaml` nor `package-lock.json`
- **THEN** the script exits non-zero naming the missing lockfile and writes nothing to the VM

#### Scenario: Build fails

- **WHEN** the plugin's build script exits non-zero
- **THEN** the script exits non-zero and writes nothing to the VM

#### Scenario: Dependency with a postinstall script

- **WHEN** a dependency of the plugin declares a `postinstall` script
- **THEN** the install does not run it

### Requirement: Plugin name and entry file

The plugin name SHALL be `--name <name>` when given, otherwise the plugin repository's package name without its scope. The shipped file SHALL be `--entry <path>` relative to the build output root, defaulting to `dist/index.js`. The script SHALL refuse a name that is not a plain folder name, that names a bundled plugin, or that names a VM plugin folder with no deploy record unless `--replace` is given; an entry path that resolves outside the build output; and a missing entry file.

#### Scenario: Scoped package name

- **WHEN** the plugin repository's package is named `@acme/notes` and no `--name` is given
- **THEN** the plugin deploys as `notes` to `data/plugins/notes/index.js`

#### Scenario: No resolvable name

- **WHEN** no `--name` is given and the plugin repository's `package.json` has no `name`
- **THEN** the script exits non-zero before any network call, asking for `--name`

#### Scenario: Bundled plugin name

- **WHEN** the resolved name is `trivia`
- **THEN** the script refuses before any network call

#### Scenario: Name that is not a plain folder name

- **WHEN** the resolved name contains a character outside letters, digits, `_` and `-`, such as `notes.v2`
- **THEN** the script refuses before any network call

#### Scenario: Missing entry file

- **WHEN** the build output has no file at the resolved entry path
- **THEN** the script exits non-zero naming the missing path and writes nothing to the VM

#### Scenario: Entry outside the build output

- **WHEN** `--entry ../../.ssh/id_ed25519` is given
- **THEN** the script refuses before any network call

#### Scenario: Plugin folder deployed another way

- **WHEN** `data/plugins/notes/` exists on the VM with no `.deployed.json`, and `--replace` is not given
- **THEN** the script refuses and writes nothing

### Requirement: Owner-only upload with backup

The script SHALL write the entry file to `data/plugins/<name>/index.js` on the VM in one remote operation, owned by the container user and readable only by its owner. It SHALL refuse when the plugin folder, the entry file or any ancestor below the data mount is a symlink. When a previous entry file exists, the script SHALL copy it to the sync backup folder first and SHALL refuse when that file changed on the VM after the plan was made. It SHALL then verify from inside the running container that the file is readable. It SHALL write nothing else on the data disk except the deploy record.

#### Scenario: First deploy

- **WHEN** `data/plugins/notes/` does not exist on the VM
- **THEN** the script creates it and the entry file, owned by the container user

#### Scenario: Replacing a deployed version

- **WHEN** an entry file already exists on the VM
- **THEN** it is backed up under the sync backup folder before the new file replaces it

#### Scenario: Uploaded file unreadable by the container

- **WHEN** the running container cannot read the uploaded entry file
- **THEN** the script exits non-zero naming the file

#### Scenario: Entry changed on the VM during the deploy

- **WHEN** the VM's entry file no longer matches the hash read when the plan was made
- **THEN** the script writes nothing and exits non-zero

#### Scenario: Symlinked plugin folder

- **WHEN** `data/plugins/notes` on the VM is a symlink
- **THEN** the script writes nothing and exits non-zero naming the path

### Requirement: Deploy record and redeploy guard

After a successful upload the script SHALL write `data/plugins/<name>/.deployed.json` with the plugin commit, the entry file's content hash and the deploy time. It SHALL refuse to deploy the commit the record already names unless `--redeploy` is given, and SHALL warn when the VM's entry file no longer matches the record's hash.

#### Scenario: Same commit twice

- **WHEN** the VM's deploy record names the plugin repository's current HEAD
- **THEN** the script refuses and suggests `--redeploy`

#### Scenario: Entry changed since the last deploy

- **WHEN** the VM's entry file hash differs from the hash in its deploy record
- **THEN** the plan warns that the entry was changed outside the deploy, before asking to proceed

### Requirement: Deployed file passes the local plugin scan

Before any network call, the script SHALL run the entry file through the same scan the registry applies to local plugins and SHALL refuse to deploy a file with a violation, naming each violation. The scan SHALL be documented as a lint for mistakes, not a defense against a malicious plugin: a deployed plugin is trusted code running in Clack's process.

#### Scenario: Bundle reads process.env

- **WHEN** the built entry file references `process`
- **THEN** the script exits non-zero naming the file, line and rule, and writes nothing to the VM
