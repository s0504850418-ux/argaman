# ARGAMAN — Temporary CRM import contract

**Status: the contract the importer is built to. Recorded 2026-09-14.**

The real CRM is the one inside Argaman (`DECISIONS.md` §4, built and verified).
Until Argaman is deployed for staff use, the team works leads in a temporary
tool — Airtable, by decision (`DECISIONS.md` §20). This document is the door the
temporary tool's records come through, **once**, on cutover day. It is not an
integration: there is no live sync, no API key, and no second CRM afterwards.

What this document fixes:

1. the two CSV files the temporary tool must be able to export, column by column;
2. what the importer does with them, in the order it does it;
3. what the owner sets up in Airtable so the export matches, with no field
   invented on either side.

Everything the importer refuses, it refuses by naming the row and the column.
Nothing is coerced, nothing is guessed, and nothing is written until a person
has seen what would be written and said yes to that.

---

## 1. The shape of the import

| | |
|---|---|
| Format | **CSV, UTF-8**, RFC 4180 quoting, header row first. Excel's byte-order mark is tolerated |
| Files | `leads.csv` (required) and `activities.csv` (optional) |
| Source identifier | `airtable` — the value stored in `external_source` on every imported row |
| Who may run it | `owner_admin` only. The matrix grants `leads (C)` to the office as well; the import is confined to management by owner instruction (`IMPLEMENTATION_PLAN.md` interpretation 16) |
| Where | Admin web → לידים → **ייבוא לידים** (`/crm/import`), backed by `POST /lead-imports` and `POST /lead-imports/:id/confirm` |
| Templates | `docs/templates/temp-crm/leads.csv` and `activities.csv` — the exact headers, with invented example rows |

### 1.1 The two steps

**Preview (dry run).** Both files are read, validated and planned against the
database. The run is recorded — files, counts and the verdict on every row —
and **nothing is written to the CRM.** This step is not optional: the second
step only exists for a run that went through the first.

**Confirm.** The files stored on the previewed run are planned **again**, inside
one transaction, against what the database holds at that moment. If the plan
is still clean and still the one that was previewed, it is written; otherwise
nothing is. There is no partial import. A file with one wrong row imports zero
rows, and the errors say which row and why.

### 1.2 Idempotency and duplicates

Every imported lead and activity carries its identity in the temporary tool:
`external_source = 'airtable'` and `external_id = <the Airtable record id>`.
The pair is unique in the database. Importing the same export twice:

- a lead already imported with the same `external_id` and unchanged content is
  **skipped**;
- a lead already imported whose exported details changed is **updated**, with
  the change written to the CRM timeline and the audit log exactly as an edit
  by hand would be;
- an activity already imported is **skipped**, always — the timeline is
  append-only and an imported entry is never rewritten;
- nothing is ever created twice.

A lead that exists in Argaman but was **not** imported — opened by hand, with
no external identity — is never matched by name, telephone or e-mail. Matching
on those would be a guess, and the contract does not guess. Such a lead and an
imported one with the same business name will both exist; that is the correct
outcome for two records nobody has confirmed are the same conversation.

---

## 2. `leads.csv`

One row per lead. Column names are exact, lower-case, in any order. The four
marked **required** must be present as columns; the rest may be omitted from
the file entirely, which is the same as leaving them empty.

| Column | Required | Value | Refused when |
|---|---|---|---|
| `external_id` | **yes** | The Airtable record id (`recXXXXXXXXXXXXXX`). Up to 100 characters | empty; appears twice in the file |
| `business_name` | **yes** | Up to 200 characters | empty |
| `contact_name` | | Up to 200 | |
| `phone` | | Up to 40, stored as typed | |
| `email` | | A single e-mail address | not an address |
| `address` | | Up to 500 | |
| `service_area` | | Up to 200 | |
| `source` | **yes** | Exactly one of `website`, `whatsapp`, `phone`, `referral`, `outbound`, `other` | anything else, including a different case |
| `stage` | **yes** | Exactly one of `new`, `contacted`, `needs_discovery`, `visit_meeting`, `quote_sent`, `negotiation`, `won`, `lost` | anything else |
| `owner_email` | | The e-mail address of the Argaman employee who owns the lead. See §4 | not an address; maps to no active employee; maps to more than one |
| `notes` | | Free text, up to 4,000 | |
| `next_follow_up_at` | | Timestamp, see §2.1 | not a timestamp |
| `lost_reason` | when `stage = lost` | Up to 1,000 | empty on a lost lead; present on a lead that is not lost |
| `won_at` | when `stage = won` | Timestamp | empty on a won lead; present on a lead that is not won; before `created_at` |
| `lost_at` | when `stage = lost` | Timestamp | empty on a lost lead; present on a lead that is not lost; before `created_at` |
| `created_at` | | Timestamp. When empty, the moment of import | |
| `updated_at` | | Timestamp. When empty, `created_at` | before `created_at` |

### 2.1 Timestamps

**ISO 8601 with a time and an explicit offset or `Z`**, for example
`2026-09-10T08:15:00+03:00` or `2026-09-10T05:15:00Z`. A bare date
(`2026-09-10`), a date-time with no zone, or a slashed date are all refused:
each means a different instant depending on who exported it, and the importer
does not decide which. Stored in UTC.

### 2.2 What is preserved, and what is stamped

On first import a lead keeps its `created_at`, `updated_at`, `won_at` and
`lost_at` from the export; its opening timeline entry is dated `created_at` and
says it came from `airtable`. A lead that already existed and is changed by a
later import is stamped with the time of that change, exactly as any edit is.

`created_by_employee_id` is the person running the import. The temporary tool
does not record who opened a lead in a form the contract can rely on, and the
importer does not guess.

### 2.3 Stage on a re-import

The pipeline is an order (`STATE_MACHINES.md` §8), and the import obeys it:

- forward — allowed, written as a stage change with the export's dates;
- backwards — **refused** for that row (`STAGE_NOT_ALLOWED`);
- a lead already `won` or `lost` in Argaman — **refused** for any other stage
  (`STAGE_LOCKED`). An outcome recorded in the real CRM is not undone by an
  export.

### 2.4 Out of scope, deliberately

- **Conversion.** An Airtable lead that became a customer is imported as `won`.
  Turning it into a customer and a site is the explicit conversion in Argaman
  (`DECISIONS.md` §5), performed by a person after checking the details.
- **Quotes.** Not imported. A quote is a parts-and-materials record with its
  own approval rule (`DECISIONS.md` §17); the temporary tool holds none.
- **Attachments, e-mail threads, call recordings.** Not imported. The notes
  and the activities are the record.

---

## 3. `activities.csv`

One row per timeline entry. Optional as a file; when present, every row must
name a lead that is either in `leads.csv` or already imported from the same
source.

| Column | Required | Value | Refused when |
|---|---|---|---|
| `external_id` | **yes** | The Airtable record id of the activity | empty; appears twice |
| `lead_external_id` | **yes** | The `external_id` of the lead it belongs to | names no lead in the file or the database; names a lead whose own row was refused |
| `activity_type` | **yes** | One of `note_added`, `details_changed`, `assignment_changed`, `stage_changed`, `follow_up_scheduled`, `follow_up_changed`, `follow_up_completed`, `quote_linked`, `won`, `lost` | anything else; `created` and `converted`, which only the system writes |
| `body` | when `activity_type = note_added` | Free text, up to 4,000 | empty on a note |
| `occurred_at` | **yes** | Timestamp, §2.1 | empty; not a timestamp |
| `actor_email` | | The employee who did it, by e-mail, §4. Empty means the system | maps to nobody |

For most temporary-CRM histories, `note_added` is the only type that matters:
one row per call, meeting or remark, in the words the office wrote at the
time. The other types exist so a richer export can be represented; nothing
requires them.

---

## 4. Owners, by e-mail and nothing else

An `owner_email` or `actor_email` is matched, after trimming and lower-casing,
against the **address the employee signs in to Argaman with** (the Supabase
Auth identity the employee record is linked to), restricted to active
employees. The employee record carries no e-mail of its own, and none is
added: the sign-in identity is the identity. Display names are never matched.
A nearest name is never chosen.

An address that matches nobody — no such person, or a person who has since
been disabled — makes its row invalid and is listed, once, by address, under
**unmapped owners** in the run summary. The import does not proceed until every address in the file
maps, or the owner column is cleared for that row on purpose. An unassigned
lead is a legitimate state (`DECISIONS.md` §4); a wrongly assigned one is not.

Before cutover, the owner therefore checks that every employee who owned leads
in Airtable signs in to Argaman with the address the export names for them.

---

## 5. The run summary

Every run — preview or confirmation — records and shows:

| Count | Meaning |
|---|---|
| Leads: total, valid, invalid | Rows read, rows that passed every check, rows that failed one |
| Leads: would create, would update, would skip | The plan for the valid rows |
| Activities: total, valid, invalid, would create, would skip | The same, for the second file |
| Unmapped owners | Every e-mail address that mapped to nobody or to two people |
| Can import | True only when every row of both files is valid and there is at least one lead |

and, per row: the file, the row number as a spreadsheet shows it, the external
id, the action, and every error on that row with its column and code.

After a confirmation the summary also carries what was **applied**: leads
created, leads updated, activities created.

---

## 6. Audit

- Every run is a row in `lead_import_runs`, with the files it read, the counts
  and the per-row verdicts. It is never deleted.
- Every lead created by an import writes `lead.created` to the audit log with
  its external identity; every change to an existing lead writes the same audit
  entries the equivalent edit by hand would.
- Every confirmation writes one `lead.imported` audit entry naming the run and
  the counts.
- Every imported lead's timeline opens with an entry that says where it came
  from.

---

## 7. What the owner sets up in Airtable

The importer does not talk to Airtable, so the base can be shaped however the
team finds convenient — with one rule: **the export must be the two files
above, column for column.** The easiest way to guarantee that is to give the
Airtable fields the contract's names and the contract's values.

### 7.1 The Leads table

| Airtable field | Type | Maps to |
|---|---|---|
| Record ID | Formula: `RECORD_ID()` | `external_id` |
| business_name | Single line text | `business_name` |
| contact_name | Single line text | `contact_name` |
| phone | Phone | `phone` |
| email | Email | `email` |
| address | Long text | `address` |
| service_area | Single line text | `service_area` |
| source | Single select with exactly the six values in §2, spelled exactly | `source` |
| stage | Single select with exactly the eight values in §2, spelled exactly | `stage` |
| owner_email | Email — the owner's Argaman e-mail, or a lookup of it from an Owners table | `owner_email` |
| notes | Long text | `notes` |
| next_follow_up_at | Date with time, **ISO format, with the GMT/UTC option on** | `next_follow_up_at` |
| lost_reason | Long text | `lost_reason` |
| won_at, lost_at | Date with time, same setting | `won_at`, `lost_at` |
| created_at | Formula: `DATETIME_FORMAT(CREATED_TIME(), 'YYYY-MM-DDTHH:mm:ssZ')` | `created_at` |
| updated_at | Formula: `DATETIME_FORMAT(LAST_MODIFIED_TIME(), 'YYYY-MM-DDTHH:mm:ssZ')` | `updated_at` |

Views that mirror the Argaman CRM and cost nothing to keep: **Pipeline** (grouped
by stage), **Today** and **Overdue** (filtered on `next_follow_up_at`),
**Unassigned** (empty `owner_email`), **Won / Lost**.

### 7.2 The Activities table

| Airtable field | Type | Maps to |
|---|---|---|
| Record ID | Formula: `RECORD_ID()` | `external_id` |
| lead | Link to Leads | — |
| lead_external_id | Lookup of the lead's Record ID | `lead_external_id` |
| activity_type | Single select; `note_added` is enough for most bases | `activity_type` |
| body | Long text | `body` |
| occurred_at | Date with time, ISO, GMT/UTC on | `occurred_at` |
| actor_email | Email, or a lookup from Owners | `actor_email` |

### 7.3 The export

Airtable's **Download CSV** on a grid view writes the view's visible fields in
the view's order, with the view's field names as headers. So:

1. one view per table containing **exactly** the fields above and nothing else
   (an extra column is refused at the header, on purpose);
2. date fields set to ISO with the GMT/UTC option, so the timestamps carry `Z`;
3. download both views; run the preview; fix what it names; run it again until
   it is clean; confirm.

### 7.4 Cutover day

1. Freeze edits in Airtable (announce it; there is no lock).
2. Export both views.
3. Preview in Argaman. Read the unmapped owners first — they are usually the
   whole list of what needs fixing.
4. Fix in Airtable or in the employee records, export again, preview again.
5. Confirm. Note the run id.
6. Check the counts on the run against the counts in Airtable.
7. Retire the base: make it read-only, then archive it. The website lead form,
   when it exists, points at Argaman and never at Airtable (`MASTER_PLAN.md`
   phase 14).

---

## 8. What is not decided here

- **Which Airtable plan, workspace and collaborators** — the owner's, outside
  this repository (`EXTERNAL_SETUP_CHECKLIST.md` §15).
- **Whether leads with no owner are imported unassigned or held back** — the
  contract imports them unassigned when the column is empty, because an
  unassigned lead is a real state and the office assigns by hand. A lead whose
  owner column names somebody unknown is held back, because that is a mapping
  error rather than a decision.
