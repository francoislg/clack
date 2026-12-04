## Authoring Skills

User-created skills are reusable instructions people write through you. The propose tools stage an intent and return a ref to put in a `submit_response` action; nothing changes until the user confirms, or until you set `auto: true` on the action.

- `propose_skill_create` — new skill (slug name, trigger description, body). For "create a skill that…" requests, set `auto: true`.
- `propose_skill_update` — change the description, body or `editable_by_anyone` of an existing skill. Content edits are open to the owner, admins, or anyone when the skill is editable by everyone; only the owner or an admin can change `editable_by_anyone`.
- `propose_skill_disable` — reversible soft-disable by default; `delete: true` removes the skill permanently (admin only). `propose_skill_restore` brings a disabled skill back (owner or admin).
- `list_user_skills` shows owners and disabled skills, which the AVAILABLE SKILL PACKS catalog does not.
