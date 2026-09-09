# ARGAMAN — API Contracts (Pre-Implementation)

Status: FINAL FOR IMPLEMENTATION

Purpose: define the shared "language" between the three app shells (Admin/Desktop, Technician App, Customer App) and the backend, so all three are built against one agreed contract instead of improvised per-screen shapes.

## 1. General principles

- All business-logic-sensitive operations (pricing, overage, SOS, approvals, notifications, imports) go through the server-side API layer — not direct Supabase table access from the client (per Doc 2 §14).
- Simple, non-sensitive reads may go directly through Supabase + RLS where appropriate (e.g. a technician fetching their own day's visits).
- All endpoints versioned under `/api/v1/...` from day one — enables backward compatibility once mobile apps are in the field with staggered update adoption (per Doc 2 §19.14). A breaking change requires a new version path, not a silent change to `v1`.

## 2. Standard response envelope

Every API response — success or failure — uses one consistent shape (per Gap Analysis §21):

```json
// success
{
  "success": true,
  "data": { ... },
  "meta": { "request_id": "uuid" }
}

// failure
{
  "success": false,
  "error": {
    "code": "OVERAGE_APPROVAL_TIMEOUT",
    "message": "Human-readable message, safe to show to end users",
    "field": "optional_field_name_if_validation_error"
  },
  "meta": { "request_id": "uuid" }
}
```

- `error.code` is a stable machine-readable string (UPPER_SNAKE_CASE), never changes across versions once shipped — clients may branch on it.
- `request_id` ties the response to a server-side log entry (correlation ID, per Doc 2 §19.12 Observability).
- Never include stack traces, internal exceptions, or secrets in any error response.

## 3. Authentication

- All requests (except login/reset) carry a Supabase-issued JWT in the `Authorization: Bearer <token>` header.
- Server-side middleware resolves the JWT to an `actor` (either `employee` or `customer_user`) and attaches `tenant_context` (site_id or list of accessible site_ids) to the request before any handler runs — this is the enforcement point that backs up RLS, not a replacement for it.

## 4. Endpoint groups (high-level — not exhaustive param-level spec, defines shape/ownership per resource)

### Auth
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/forgot-password`
- `POST /api/v1/auth/reset-password`
- `POST /api/v1/auth/logout-all-devices` (per session-security requirement, Doc 2 §19.2)

### Sites / Customers (admin + customer-portal shared resource, different scopes)
- `GET /api/v1/sites` (admin: all in tenant scope; customer: sites the logged-in customer_user has access to)
- `GET /api/v1/sites/:id`
- `PATCH /api/v1/sites/:id` (admin only — opens as Modal per UX decision, not inline)

### Plans
- `GET /api/v1/sites/:id/plan` (current + history — versioned reads)
- `POST /api/v1/sites/:id/plan/change` (server-side enforces: upgrade-only, 30-day notice, versioning insert — never a raw UPDATE)
- `POST /api/v1/sites/:id/plan/freeze`

### Visits / Scheduling
- `GET /api/v1/visits?site_id=&from=&to=` (list/calendar views)
- `GET /api/v1/technicians/:id/day?date=` (technician's day view — offline-cacheable)
- `POST /api/v1/visits/:id/cancel` (enforces the 7-day and role-based rules from STATE_MACHINES.md)
- `POST /api/v1/visits/:id/assign` (assign/reassign technician(s) — office staff, senior tech, or management only)

### Tickets
- `POST /api/v1/tickets` (customer or technician creation — duplicate-detection check runs server-side before insert, per the double-click prevention rule)
- `PATCH /api/v1/tickets/:id/status` (enforces STATE_MACHINES.md transitions server-side, rejects illegal transitions with `error.code = INVALID_STATUS_TRANSITION`)
- `POST /api/v1/tickets/:id/attachments`
- `POST /api/v1/tickets/:id/cancel` (customer self-cancel — server enforces the 1-day/16:00 cutoff, returns `error.code = CANCELLATION_WINDOW_CLOSED` if past it)

### SOS
- `POST /api/v1/sos` (creation triggers the broadcast notification fan-out — WhatsApp + Push + In-App to technician, senior, management)
- `POST /api/v1/sos/:id/claim`
- `POST /api/v1/sos/:id/escalate` (technician-only, per state machine)

### Overages
- `POST /api/v1/overages` (technician creates from a ticket/visit/SOS — triggers customer approval request)
- `POST /api/v1/overages/:id/customer-decision` (customer app only)
- `POST /api/v1/overages/:id/manual-approval` (office staff only — enforced server-side by role check, not just UI hiding)
- `POST /api/v1/overages/:id/management-review`

### Quotes
- `POST /api/v1/quotes`
- `POST /api/v1/quotes/:id/record-outcome` (records deal closed outside the system — requires `management_approved_by` if `is_standard=false`)

### Finance
- `GET /api/v1/sites/:id/charges`
- `GET /api/v1/sites/:id/charges/:charge_id` (drill-down breakdown)
- `POST /api/v1/charges/:id/payment` (manual payment recording — **`owner_admin` only**, enforced server-side by role check per `PERMISSION_MATRIX.md`; not accessible to `office_staff` despite office_staff's broad access elsewhere, since financial/`ViewFinancials` scope is owner_admin-exclusive)
- `POST /api/v1/expenses` / `POST /api/v1/expenses/import` (the Upload→Parse→Validate→Preview→Confirm→Import flow, multi-step)
- `POST /api/v1/credit-notes` (issue a compensation/goodwill credit — **`owner_admin` only**; added during Final Architecture Freeze alongside the `credit_notes` table in `ERD.md` §8)

### Notifications
- `GET /api/v1/notifications` (read/unread list, per recipient)
- `POST /api/v1/notifications/:id/read`

### Global Search (admin only)
- `GET /api/v1/search?q=` — returns grouped results by entity type (customer, site, ticket, visit)

## 5. Idempotency

Every state-changing POST endpoint that creates a financial or business-critical record (tickets, overages, SOS, charges, quotes) requires an `Idempotency-Key` header from the client. Server stores the key with the resulting response for a rolling window (e.g. 24h) and returns the cached response on retry instead of creating a duplicate — this is the mechanism backing the "no double-click duplicate" requirement (Doc 2 §19.11).

## 6. Pagination

Every list endpoint returns:
```json
{ "data": [...], "meta": { "next_cursor": "opaque_string_or_null", "request_id": "uuid" } }
```
Cursor-based, not offset-based (avoids skip/duplicate issues under concurrent writes — relevant given visits are generated in bulk).

## 7. Backward compatibility rule

Once `/api/v1/...` ships to production and mobile apps are installed in the field:
- Additive changes only (new optional fields, new endpoints) are safe within `v1`.
- Any breaking change (removing/renaming a field, changing a field's type or meaning) requires a new `/api/v2/...` path, with `v1` kept functional until app-store adoption of the new client version is confirmed sufficient (per mobile release strategy, Doc 2 §19.15).
