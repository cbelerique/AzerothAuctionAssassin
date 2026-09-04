# Field Display, Visibility and Edit Behaviour

> **Status:** curated. Authoritative source after sync:
> "Custom Field Display Settings Reference" on the Support Hub.
> `kb search display settings reference`

Display settings control how a field is arranged and behaves on a record page.
They are set when creating or editing the custom field.

## The four independent gates

A field appears and is editable only if **all** applicable gates allow it.
Debug them in this order — this ordering is the single most useful thing on
this page:

1. **Role field permissions** — which roles may view and/or modify the field.
   If the role cannot view, nothing else matters.
2. **Status-based permissions** — whether the field is viewable/modifiable at
   the record's current status.
3. **Visibility Condition** — a conditional statement; when false the field is
   not rendered at all.
4. **Edit Condition** — same syntax as the Visibility Condition. True → the
   field is editable; false → it renders read-only.
   **If the Visibility Condition is false, the Edit Condition is ignored**,
   because the field never reaches the page.

`Read Only` as a plain setting prevents the value from being changed by the
user unconditionally. Use the Edit Condition instead when read-only depends on
status, role, or another field's value.

## New-record behaviour

Visibility for new records is set explicitly:

- **Always Display**
- **Hide on New Record** — for fields only meaningful after first save (IDs,
  calculated values, reviewer-only content)
- **Only Show on New Record** — one-time intake questions

This matters because variables referencing an unsaved field return the literal
variable text, so a field that depends on saved data usually wants
*Hide on New Record*.

## Layout controls

- **Display order** determines sequence on the page.
- Fields can be grouped onto **tabs** and rendered in **multiple columns** to
  avoid a single overwhelming column.
- **Display – Text** fields act as section headers and inline instructions.
- Captions can be overridden per field; for standard fields the Caption setting
  renames the label without changing the underlying field.

## Practical rules

- Prefer a Visibility Condition over building parallel near-duplicate forms.
- Conditional fields that must react instantly to a selection typically need a
  save to occur — consider `Special – Auto Save` on the controlling field.
- Never rely on hiding a field for security. Hidden is not permission-denied;
  use role and status permissions for anything sensitive.
- Record which gate you used and why in the field description — the next
  consultant will thank you.

## Related

- `playbooks/field-not-showing.md` — the debug decision tree
- `reference/variables-and-syntax.md` — writing the conditions
