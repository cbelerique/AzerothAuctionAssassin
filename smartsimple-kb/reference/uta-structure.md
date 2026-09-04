# UTA Structure — Levels, Types, Statuses

> **Status:** curated. Authoritative sources after sync: "UTA Settings",
> "UTA Standard Field Settings", "Adding Standard and Custom Fields to Level 1".
> `kb search UTA settings entity`

The Universal Tracking Application is the container almost every SmartSimple
implementation is built inside. Getting its shape right at the start is the
highest-leverage decision in a build; changing it later is expensive.

## The three levels

| Level | Typical meaning | Has |
| --- | --- | --- |
| Level 1 | The main record — application, grant, case, project | Standard + custom fields |
| Level 2 | Activities/events belonging to a Level 1 — reviews, payments, milestones | Standard + custom fields |
| Level 3 | Detail under a Level 2 — line items, individual scores | Standard + custom fields |

Each level has its own standard fields and its own custom fields, configured
independently.

## Types and statuses

- **Types** partition records within a level so they can carry different
  fields, statuses, and permissions. One UTA, several behaviours.
- **Statuses** drive the record lifecycle. Status is the backbone of
  permissions, workflow triggers, and conditional visibility — design statuses
  before designing fields.

A workable design sequence:

1. Name the lifecycle (statuses) end to end.
2. Decide what distinct Types exist, if any.
3. Map which fields are captured at which status, by whom.
4. Only then create fields.

## Where to configure

Configuration menu → **Tracking Applications** → *Edit* on the application.
From there: entity/level settings, standard field settings, custom fields,
statuses, types, and templates.

**Standard fields:** click the standard field name, set **Caption** to change
the displayed label, save. Renaming a caption does not change the underlying
field or any variable referencing it.

## Level vs. field decision

Use a **Level 2/3 record** rather than fields on the parent when the thing:

- repeats an unknown number of times,
- needs its own status or workflow,
- needs its own permissions,
- must be reported on as a row in its own right.

Use **fields on the parent** when there is exactly one, always.

A `Special – Basic Data Table` sits between the two: repeating rows without a
real record. Convenient for simple lists, poor for anything analytical.

## Related

- `reference/roles-and-permissions.md`
- `playbooks/intake-form-build.md`
