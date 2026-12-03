# code-channel-helpers Specification

## Purpose
Lets a developer make someone a helper of one code channel, so that person can steer that change's work without their global role changing.

## Requirements

### Requirement: Devs add and remove a channel's helpers

In an open code channel, a dev+ user with write access to the channel's repository SHALL be able to add a user without dev access to the channel as a helper with `/helpers add @user`, and remove one with `/helpers remove @user`. Each add and each remove SHALL post a visible line in the channel that names both users. Anyone else running these SHALL get a private refusal, and nothing changes.

#### Scenario: Dev adds a helper

- **WHEN** a dev+ user with write access runs `/helpers add @maya` in a code channel, and Maya is a member
- **THEN** Maya becomes a helper of that channel, and the channel gets a line saying the dev made Maya a helper and what a helper can do

#### Scenario: Dev removes a helper

- **WHEN** a dev+ user runs `/helpers remove @maya` in a code channel where Maya is a helper
- **THEN** Maya is no longer a helper of that channel, and the channel gets a line saying so

#### Scenario: Member tries to add a helper

- **WHEN** a member or a helper runs `/helpers add @sam`
- **THEN** they get a private refusal and Sam does not become a helper

#### Scenario: Dev without write access

- **WHEN** a dev whose role is below the repository's `write` threshold runs `/helpers add @maya` or `/helpers remove @maya`
- **THEN** they get a private refusal and the channel's helpers do not change

#### Scenario: Removing someone who is not a helper

- **WHEN** a dev runs `/helpers remove` naming a user who is not a helper of the channel
- **THEN** nothing changes and the dev gets a private note that this user is not a helper

### Requirement: Who can be a helper

A helper SHALL be a user without dev access to the channel (below dev, or a dev below the repository's `write` threshold) whose role meets the repository's `read` threshold. Adding a dev+ user with write access, a user below the read threshold, or a user who is already a helper SHALL change nothing and SHALL answer privately with the reason. Adding a helper SHALL NOT invite them to the channel.

#### Scenario: Adding a dev

- **WHEN** a dev runs `/helpers add` naming another dev with write access to the repository
- **THEN** nothing is stored and the dev gets a private note that developers already have these actions

#### Scenario: Adding a dev below the write threshold

- **WHEN** a dev runs `/helpers add` naming a dev whose role is below the repository's `write` threshold
- **THEN** that dev becomes a helper of the channel and can steer its work as one

#### Scenario: Adding a user without read access

- **WHEN** a dev runs `/helpers add` naming a user below the repository's `read` threshold
- **THEN** nothing is stored and the dev gets a private note that this user cannot read the repository

#### Scenario: Adding someone not in the channel

- **WHEN** a dev adds a helper who is not a member of the code channel
- **THEN** the helper is stored and nobody is invited to the channel

#### Scenario: No user named

- **WHEN** a dev runs `/helpers add` without naming a user
- **THEN** nothing is stored and the dev gets a private usage note

#### Scenario: Unrecognized user argument

- **WHEN** a dev runs `/helpers add` with text that is not a user mention or user id
- **THEN** nothing is stored and the dev gets the same private usage note

### Requirement: Listing a channel's helpers

`/helpers` with no argument SHALL answer privately with the channel's current helpers and who added each one. Anyone in the channel SHALL be able to list them.

#### Scenario: List helpers

- **WHEN** a member runs `/helpers` in a code channel with two helpers
- **THEN** they get a private reply that names both helpers and who added each

#### Scenario: No helpers

- **WHEN** a user runs `/helpers` in a code channel with no helpers
- **THEN** they get a private reply that the channel has no helpers

### Requirement: What a helper can do

For their channel only, a helper SHALL be able to forward work to the worker, rebase, read reviews, record, start plan steps, and ask for a merge or close, under the same rules as a dev+ user. Forwarding work SHALL also work from outside the channel, through `forward_to_code_channel`. A helper SHALL NOT be able to confirm a merge or close, run `/done`, use recovery buttons, or manage helpers. For any other channel, a helper SHALL have only their own role's access.

#### Scenario: Helper forwards a request

- **WHEN** a helper posts "make the button blue" in their code channel
- **THEN** Clack forwards the request to the channel's worker, as it would for a dev

#### Scenario: Helper forwards from outside their channel

- **WHEN** a helper asks Clack in a DM to send "make the button blue" to their code channel
- **THEN** Clack forwards the request to that channel's worker through `forward_to_code_channel`, as it would for a dev

#### Scenario: Helper asks to merge

- **WHEN** a helper runs `/merge` in their code channel
- **THEN** Clack posts the confirm button, and the merge runs only when a dev+ user clicks it

#### Scenario: Helper forwards a merge request

- **WHEN** a helper forwards "merge the PR" to the worker
- **THEN** the worker run that starts cannot merge or close the PR, and the PR stays open

#### Scenario: Helper clicks the merge confirm

- **WHEN** a helper clicks a merge confirm button
- **THEN** they get a private refusal and nothing is merged

#### Scenario: Helper runs /done

- **WHEN** a helper runs `/done`
- **THEN** they get a private refusal and the channel stays open

#### Scenario: Helper in another code channel

- **WHEN** a helper of one code channel asks for a change in another code channel where they are not a helper
- **THEN** nothing is forwarded and Clack answers that only developers can ask for changes

#### Scenario: Helper targets another channel from outside

- **WHEN** a helper of one code channel calls `forward_to_code_channel` on a channel where they are not a helper
- **THEN** that channel is reported as refused and nothing is forwarded to it

### Requirement: A helper keeps their role

Being a helper SHALL NOT change the user's role. Their turns in the channel SHALL load the instructions, MCP servers, plugin tools and repository visibility of their own role, and get only the code-channel actions on top of it.

#### Scenario: Helper turn tools

- **WHEN** a member who is a helper posts in their code channel
- **THEN** the turn has the member's instructions, MCP servers and plugin tools, plus forwarding, the recording tool and the merge or close request

### Requirement: When a helper stops counting

A helper SHALL count only while the channel is open and the dev who added them is still dev+ with write access to the repository. A helper SHALL have no expiry. Archiving the channel SHALL end every helper of that channel.

#### Scenario: Channel archived

- **WHEN** a code channel archives after its PR merges
- **THEN** none of its helpers can act in it any more

#### Scenario: Adding dev loses the role

- **WHEN** the dev who added a helper is demoted to member
- **THEN** that helper's next action in the channel is refused as if they were not a helper

#### Scenario: Repository write threshold raised

- **WHEN** the repository's `write` threshold is raised above the role of the dev who added a helper
- **THEN** that helper's next action in the channel is refused as if they were not a helper

#### Scenario: Helper becomes a dev

- **WHEN** a helper is promoted to dev
- **THEN** they act in the channel as a dev
