# Variables and Syntax

> **Status:** curated. Authoritative sources after sync: "Variable List",
> "Variable Syntax", "Variable and Syntax Examples", "Variable Processor".
> `kb search variable syntax`

The Variable Processor replaces variable references with live values wherever
they appear — field defaults, conditions, templates, emails, web page views,
documents. Same data, one syntax, many surfaces.

## Core forms

| Form | Meaning |
| --- | --- |
| `@standardfieldname@` | A standard field on the current record |
| `$Custom Field Name$` | A custom field by name |
| `$12345$` | The same custom field by **ID** |
| `@parent.name@` | Traverse to the parent record, then its field |

Referencing a custom field by **ID** is the resilient choice: renaming the
field will not break it. Referencing by name is more readable. Pick one
convention per client and stay consistent — mixed conventions are a common
source of "it worked in UAT" bugs.

## The single most common gotcha

If a value has never been saved to a field, the variable returns **the variable
text itself** (`@variable@`), not an empty string. Consequences:

- Conditions comparing against an empty value can behave unexpectedly on new
  records.
- Emails and merge documents can ship raw `@variable@` text to a client.

Mitigations: set *Hide on New Record*, guard with a condition that the record
is saved, or provide a default value.

## Traversal and lists

Reference other levels by naming the relationship, e.g. `@parent.name@` for the
owning organization's name from a user profile.

List syntax iterates related records. For Level 3 listing its Level 2 records
the shape is:

```
[@(?object=activity)~standardfieldname~ $customfieldname$@]
```

The `[@ ... @]` wrapper marks the repeating block; `~name~` refers to standard
fields and `$name$` to custom fields inside it.

## Where variables get used

- Default values on fields
- Visibility and Edit Conditions
- Calculated Value fields
- Workflow and email templates
- Web Page View fields and SmartField views
- Word/PDF merge templates
- Report and list-view column expressions

## Working practice

- Build the variable in the smallest possible surface first (a scratch
  Display – Text field), confirm it resolves, then move it into the real
  template. Debugging a merge document is far slower.
- Keep a per-client variable crib sheet in `notes/clients/<client>.md`.
