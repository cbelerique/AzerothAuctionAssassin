# Playbook: "The field isn't showing up" / "I can't edit it"

The most common support question in a configuration role. Work the gates in
order — do not skip ahead, and do not test as an administrator.

## Decision tree

```
Field missing entirely for this user?
├─ Is it missing for ALL users, including a fresh admin session?
│  ├─ YES → Is it on the right entity/level and the right Type?
│  │        Is display order/tab placement putting it somewhere unexpected?
│  │        Was it saved? Is it attached to this UTA at all?
│  └─ NO (only some users) → permissions, continue below
│
├─ 1. Role field permission: does this user's role have VIEW on the field?
├─ 2. Status permission: is the field viewable at THIS record's status?
├─ 3. Visibility Condition: evaluate it by hand for this record's values.
│     Remember: an unsaved field returns the literal @variable@, not blank.
└─ 4. New-record setting: is it "Hide on New Record" on a new record?

Field visible but read-only?
├─ 1. Is the plain "Read Only" setting ticked?
├─ 2. Role field permission: view granted but MODIFY withheld?
├─ 3. Status permission: modifiable at this status?
└─ 4. Edit Condition evaluating false?
      (Note: if the Visibility Condition were false you would not see it,
       so a visible-but-locked field points at Edit Condition or permissions.)
```

## Fast triage questions to ask the reporter

1. Which user/role, on which record, at which status?
2. New record or existing?
3. Does it happen for everyone in that role, or one person?
4. Screenshot of the whole page — placement surprises are common.

## Traps that waste the most time

- **Testing as admin.** Admin often bypasses the restriction you are testing.
- **Condition depends on an unsaved value.** The controlling field must be
  saved before the dependent field re-evaluates. Consider `Special – Auto Save`
  on the controlling field.
- **Variable renamed.** A condition referencing `$Old Name$` silently stops
  matching after a rename. Reference by field ID to avoid this class of bug.
- **Right field, wrong Type.** The record's Type may not include the field.
- **Browser cache** after a configuration change — hard refresh before deep
  debugging.

## Related

- `reference/field-display-settings.md` — what each gate does
- `reference/roles-and-permissions.md` — the full permission stack
