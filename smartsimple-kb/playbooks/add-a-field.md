# Playbook: Add a Field

Use for any "can you add a field for X" request. The whole point is to decide
*before* clicking, because reversing a field choice after data exists is
painful.

## 1. Interrogate the request (2 minutes, saves hours)

- What decision or report does this value feed? If nobody can answer, it may
  not need to exist.
- One value or many? Ever repeating?
- Who enters it, at what status, and who must never see it?
- Is it entered, derived from other fields, or just displayed?
- Does it already exist somewhere on the record under another name?

## 2. Decide placement

- Belongs on the parent record → field at that level.
- Repeats, or needs status/workflow/permissions of its own → Level 2/3 record.
  See `reference/uta-structure.md`.
- Simple repeating rows, no analytics → Basic Data Table.

## 3. Choose the type

`reference/custom-field-types.md`. Bias toward Select over free text whenever
the answer set is knowable — it is the difference between a reportable system
and a text dump.

## 4. Configure

1. Create the field at the correct level/entity.
2. Set caption and description. Write the description for the next consultant:
   why this exists, what depends on it.
3. Set display order and tab/column placement.
4. Set new-record behaviour (Always / Hide on New / Only on New).
5. Set role field permissions and status-based permissions.
6. Add Visibility / Edit Conditions only if genuinely needed.

## 5. Verify before declaring done

- View as **each affected role**, not as admin.
- Check the record at **each status** the field is meant to change behaviour in.
- Check a **brand new** record and an **existing** one.
- If anything references the field by name in a variable, confirm it still
  resolves — or switch that reference to the field ID.
- Confirm it appears (or is correctly absent) in relevant reports and list views.

## 6. Record it

Append to `notes/clients/<client>.md`: field name, ID, level, why, who can see
it, and anything that references it.
