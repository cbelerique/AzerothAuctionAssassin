# Custom Field Types — Selection Guide

> **Status:** curated working reference. After `kb sync`, the authoritative
> per-type pages live under `kb/articles/` — search there before relying on a
> detail here. SmartSimple ships 50+ field types and the exact roster varies by
> version and entity.

## How to choose a type

Ask three questions in order:

1. **Is the value entered, derived, or displayed?** Entered → a standard input
   type. Derived → `Special – Calculated Value` or a rollup. Displayed only →
   a `Display` type (stores nothing).
2. **Does it need to be reportable / filterable?** Display types and some
   Special types do not store retrievable values. If it must appear in a report
   or a list view filter, it has to be a storing type.
3. **Is it one value, many values, or a related record?** One → Select One /
   Text. Many → Select Many / checkbox. Related record → a Lookup or Link type,
   never a free-text field holding a name.

## Families

| Family | Use for | Notes |
| --- | --- | --- |
| Text | Single line, multi-line, rich text | Watch storage length on long text |
| Select | Single/multiple choice from a fixed list | Best for reportable categories |
| Date/Time | Dates, deadlines, timestamps | Drives workflow and schedule logic |
| Numeric / Currency | Amounts, scores, counts | Needed for any arithmetic or rollup |
| Upload / File | Attachments, signed documents | Check per-file and per-record limits |
| Lookup | Point at Organizations, People, or external records | Preserves referential integrity |
| Link | Relate records across the system | Prefer over storing a typed-in ID |
| Display | Headings, instructions, static HTML | Stores no value — not reportable |
| Special | Calculated Value, Auto Save, Basic Data Table, Word Merge, Linked Record List | Powerful; read the specific page first |

## Types worth knowing precisely

- **Special – Calculated Value** — computes from other fields on the record.
  Recalculates on save; do not expect live recalculation while typing unless
  the configuration explicitly supports it. Supports the one-time-storage
  option, which freezes the first computed result.
- **Special – Auto Save** — forces a save when the field changes, so dependent
  visibility and calculations refresh. Useful when a conditional section must
  appear immediately after a selection.
- **Special – Basic Data Table** — a grid of repeating values inside one field.
  Convenient, but the contents are far harder to report on than Level 2/3
  records. Prefer child records when the rows matter analytically.
- **Display – Text** — layout scaffolding: section headers, instructions,
  conditional guidance. Combine with a Visibility Condition to show
  context-sensitive help.
- **Lookup – Organization / People** — use instead of a text field whenever the
  value is a real entity in the system.
- **Linked Record List** — surfaces related records inline on the parent.

## Anti-patterns

- Free-text where a Select belongs — destroys reporting, invites typos.
- A Basic Data Table standing in for Level 2 records that need workflow,
  status, or per-row permissions.
- Display-type fields used to hold values someone later tries to report on.
- Duplicating the same concept at multiple levels instead of referencing it.

## Related

- `reference/field-display-settings.md` — how the field behaves on the page
- `playbooks/add-a-field.md` — end-to-end procedure
