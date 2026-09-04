# Playbook: Page Layout, Tabs and Sections

Layout is what clients actually judge the build on. It is also where scope
quietly explodes, so decide the pattern once and apply it consistently.

## Structure a long form

1. **Group by the user's task**, not by data model. "About your organization",
   "Your project", "Budget", "Attachments" — not "Level 1 custom fields A–M".
2. **Tabs** for distinct phases or audiences (Application / Review / Payments).
3. **Display – Text** fields as section headers and inline instructions inside
   a tab.
4. **Multiple columns** for short related inputs (city / region / postcode) to
   stop the page becoming a single endless column.
5. **Display order** deliberately set — never left as creation order.

## Rules that keep it maintainable

- One concept per section; if a section needs a scroll bar, it is two sections.
- Instructions belong next to the field, not in a wall of text at the top.
- Keep the *first* screen short. Intake abandonment happens above the fold.
- Reviewer-facing and applicant-facing content should be visually distinct —
  different tab, clear internal-only header.
- Do not use empty Display fields as spacers everywhere; it becomes noise.

## Ordering convention worth adopting

Reserve display-order bands so inserting a field later does not require
renumbering:

| Band | Purpose |
| --- | --- |
| 100–199 | Identity / key fields |
| 200–399 | Main data capture |
| 400–599 | Supporting detail, attachments |
| 600–799 | Internal / staff-only |
| 800+ | System, calculated, audit |

Leave gaps of 10 between fields.

## Before showing the client

- Walk the form as each role, at each status.
- Check on a narrow window — column layouts reflow.
- Read every caption aloud; inconsistent capitalisation and jargon are the
  most-commented items in UAT.
- Confirm required-field behaviour and validation messages read like English.
