# Playbook: Pre-UAT / Pre-Demo Checklist

Run this before any client sees the build. Most escalations trace back to a
line on this list.

## Data and fields

- [ ] Every field has a caption a non-technical user understands
- [ ] Every field has a description explaining why it exists
- [ ] Display order set deliberately; no field sitting in creation order
- [ ] No orphan test fields (`test`, `zz`, `tmp`) left in the build
- [ ] Required fields genuinely required; validation messages readable
- [ ] Select lists complete, correctly ordered, no duplicate options

## Permissions — test with real accounts, never as admin

- [ ] Each role × each status walked through the record
- [ ] Confidential fields restricted by **role/status permission**, not merely
      hidden by a condition
- [ ] Applicant cannot see internal/reviewer content
- [ ] Edit rights close down at the correct status

## Conditions

- [ ] Every Visibility/Edit Condition verified against its truth table
- [ ] Behaviour correct on a **new** record, not just an existing one
- [ ] Conditions reference field IDs where names may change

## Variables and templates

- [ ] No raw `@variable@` text visible anywhere on screen
- [ ] Emails and merge documents rendered with real record data
- [ ] Unsaved-field cases produce sensible output, not variable text

## Layout

- [ ] Page walked at a narrow window width
- [ ] Sections and tabs grouped by user task
- [ ] First screen short and unintimidating

## Reporting

- [ ] Key fields appear in the reports/list views the client asked for
- [ ] Nothing critical stored in a type that cannot be reported on

## Handover

- [ ] `notes/clients/<client>.md` updated: fields, IDs, permissions, gotchas
- [ ] Known limitations written down and communicated
