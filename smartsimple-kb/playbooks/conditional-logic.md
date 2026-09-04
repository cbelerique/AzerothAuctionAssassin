# Playbook: Conditional Logic on Forms

## Choose the mechanism

| Requirement | Use |
| --- | --- |
| Hide/show a field based on data | Visibility Condition |
| Lock a field based on data/status/role | Edit Condition |
| Hard security boundary | Role / status field permissions — **not** conditions |
| Whole different form per scenario | Record Types, not 200 conditions |
| Field must react immediately to a selection | `Special – Auto Save` on the controlling field |

## Design rules

- **Condition on saved, stable values.** Conditions reading unsaved fields
  misbehave, because an unsaved field returns its literal variable text.
- **Reference fields by ID** in conditions. Renames are inevitable.
- **Cap the depth.** If a field's visibility depends on a chain of three or
  more other conditional fields, restructure: use Types, or split into sections
  or Level 2 records. Deep chains are unmaintainable and untestable.
- **Group, don't scatter.** Put conditionally-shown fields together under a
  conditional Display – Text header so the page does not visibly jump around.
- **Document every condition** in the field description, in plain English.

## Testing a condition

Build a truth table before you configure, then verify every row:

| Controlling value | Expected visible | Expected editable | Actual |
| --- | --- | --- | --- |

Test each row on: a new record, an existing record, and at each status where
behaviour should differ — as each affected role.

## Debugging

1. Put the condition's variable into a scratch `Display – Text` field and look
   at what it actually resolves to on the record. Nine times in ten the
   condition is right and the value is not what you assumed.
2. Confirm the controlling field is saved.
3. Confirm you are not testing as an admin who bypasses the rule.
