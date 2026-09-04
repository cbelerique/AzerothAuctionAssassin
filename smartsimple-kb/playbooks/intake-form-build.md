# Playbook: Building an Intake Form End to End

The sequence that avoids rework. Resist creating fields on day one.

## 1. Lifecycle first

Write the statuses end to end before anything else:
`Draft → Submitted → Under Review → Approved / Declined → Closed`.

For each status answer: who can see the record, who can edit it, what moves it
forward. This drives permissions, conditions, and workflow later.

## 2. Field inventory

Build a table with the client — a spreadsheet, not the system:

| Question | Type | Required? | Captured at status | Visible to | Editable by | Reportable? | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |

Challenge every row: what decision does this feed? Clients routinely ask for
fields nobody ever reads. Every field you remove here is maintenance you never
pay for.

## 3. Decide shape

- Repeating things → Level 2 records.
- Distinct applicant journeys → Types.
- Derived values → Calculated Value fields, and confirm what triggers recalc.

## 4. Configure in this order

1. Statuses and Types.
2. Standard field captions.
3. Custom fields: type, caption, description, display order, tabs/columns.
4. Role and status field permissions.
5. Visibility / Edit Conditions.
6. Workflow, notifications, templates.
7. Reports and list views.

Permissions before conditions — it keeps the security model primary and the
conditions purely cosmetic.

## 5. Test matrix

Every role × every status, on a new record and an existing one. Record results
in `notes/clients/<client>.md`. See `playbooks/uat-checklist.md`.

## 6. Hand over

Document, per field: purpose, who sees it, what references it. A build nobody
can explain in six months is a liability regardless of how well it works today.
