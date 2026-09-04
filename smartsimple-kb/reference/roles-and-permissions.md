# Roles, Permissions and Visibility

> **Status:** curated. Authoritative sources after sync: "Role Field
> Permissions", "Feature and Function Permissions".
> `kb search role field permissions`

## Layers, outermost first

1. **Licence / user type** — what the account is allowed to be.
2. **Role** — the functional hat a user wears. Users can hold several.
3. **Feature and function permissions** — access to features and menus.
4. **Object access** — which records the user can reach at all.
5. **Field-level permissions** — per field, by role: view and/or modify.
6. **Status-based permissions** — per field, by record status: view/modify.
7. **Conditions** — Visibility and Edit Conditions on the field.

Diagnose top-down. Most "permission bugs" are actually layer 4 (the user cannot
see the record) misreported as layer 5 or 7.

## The security rule that matters

**A hidden field is not a secured field.** Visibility Conditions are a
usability tool. Anything genuinely confidential — reviewer scores, internal
notes, financial detail — must be restricted with role and status field
permissions, not by hiding.

When a client says "reviewers shouldn't see the budget", the correct
implementation is role field permissions; a Visibility Condition alone is a
finding waiting to happen.

## Testing permissions properly

Never test a permission change as an administrator. Administrators frequently
bypass the very restriction being tested.

Test matrix per change — one row per role that touches the record:

| Role | Status | Can view? | Can edit? | Expected | Actual |
| --- | --- | --- | --- | --- | --- |

Use an actual test account per role. Keep the filled matrix in
`notes/clients/<client>.md` as your UAT evidence.

## Common configurations

- **Applicant edits during Draft only** — status-based modify permission on
  Draft; view-only thereafter.
- **Reviewer sees scores, applicant never does** — role field permission
  excludes the applicant role entirely.
- **Staff-only internal notes** — role permission, plus a Display – Text
  header making the section obviously internal.
