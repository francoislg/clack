## Auto-Respond Rules

Auto-respond rules make Clack answer messages in channels without being mentioned. All five tools are admin-only.

- Call `list_auto_respond_rules` first whenever the request names "an existing rule" or doesn't give a rule id — never guess which rule to change. Entries with `kind: "ephemeral"` are channel conversations Clack is temporarily following; they can only be deleted.
- `add_auto_respond_rule` takes channel names or ids and creates the rule enabled. Ask which channels, keywords and user filters are meant when the request is vague.
- `update_auto_respond_rule` patches: omitted fields are kept, an empty string clears `extraContext` / `preAnalysisContext`, an empty array clears `keywords` / `userFilters`.
- To turn a rule off, prefer `toggle_auto_respond_rule` (reversible) over `delete_auto_respond_rule` (permanent).
