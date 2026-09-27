# ARGAMAN — Threat Model

Status: implementation-time document. It does not change the frozen
specification; it records what this system is actually exposed to, what already
stops each thing, and what is still open.

Written for one company running one instance of this system: an Israeli
commercial-kitchen maintenance business, its own staff, and its customers'
staff. The threats worth writing down are the ones that follow from that, not a
generic catalogue. An attacker with a database credential is not modelled as a
sophisticated adversary; they are far more likely to be a former employee whose
account was never disabled, or a customer curious about another customer.

---

## 1. Trust boundaries

Six, and every one of them is a place where something must be checked again.

| # | Boundary | Crossed by | What is untrusted on the far side |
|---|---|---|---|
| 1 | Device to API | Every request from the web application and the mobile app | Everything: identity claims, ids, amounts, status transitions, file metadata |
| 2 | API to database | Every handler | Nothing — but the connection is `service_role` and bypasses RLS, which is why boundary 1 is checked first |
| 3 | Signed-in actor to another tenant | Any request naming a site id | The site id, always. Tenant scope is resolved server-side and never taken from the request |
| 4 | API to object store | Upload and download signing | The declared MIME type and size, both re-checked; the storage key is derived server-side and never accepted |
| 5 | API to notification provider | The dispatcher | The provider's availability and its response; nothing it returns is trusted as a business fact |
| 6 | Device to its own local storage | The field surface's offline cache, on a technician's phone | The device itself: it may be lost, and the cache holds real customer data |

The Admin web adds a seventh, narrower one: the browser never receives an access
token at all. The session is an httpOnly cookie, every read happens on the
server, and every write is a form post to a server action. There is no token in
`localStorage` to steal, which removes a whole class of cross-site scripting
consequence rather than mitigating it.

---

## 2. Authentication and session

**What could go wrong.** A former employee keeps working after they leave. A
stolen phone keeps a valid session. A password is guessed by trying many. An
attacker learns which e-mail addresses have accounts.

**What already stops it.**

- Identity is resolved by asking Supabase Auth on every request, not by
  decoding the token locally. A revoked token stops working immediately rather
  than at its expiry.
- The API also checks the token's own session on every request: its
  `session_id` claim against `auth.sessions`, one primary-key read
  (`packages/server-core/src/session.ts`). Sign-out here or on every device, a
  password change (Supabase ends every other session) and a disablement (the
  API ends every session) all delete that row, so a token still inside its
  1800 seconds is refused with `UNAUTHENTICATED` on its next request — whichever
  way the signature is verified. Proven against the real database in
  `tests/integration/session-revocation.test.ts`.
- Every request then resolves the actor through `GET /me`'s own path, which
  refuses a disabled employee or customer user. A disabled account fails on its
  *next* request, not at its next login. A role change applies on the next
  request too: the token carries no role.
- On that refusal the phone asks `GET /me` again and signs out, and a field
  technician's unsent work is sealed on the phone, not wiped (`DECISIONS.md`
  §23); the web's proxy finds no user and sends the browser to sign in.
- Sign-in reports one message for every failure. "No such address" and "wrong
  password" are indistinguishable, so the form cannot be used to discover who
  has an account. Supabase's throttle is reported as such: it is per source
  address, and says nothing about any account.
- Supabase Auth's own rate limits cover login, password reset and OTP; the
  checklist makes them the baseline deliberately, rather than reimplementing
  them. Pinned in `tests/unit/auth-session-config.test.ts`; on Staging one
  address was refused at the 40th password attempt in 19 seconds (2026-09-27).
- Refresh-token rotation and a shortened access-token lifetime are Supabase
  project settings, listed in §7 below as configuration to confirm per project.
- A stolen management password is not enough (Doc 2 §19.2): once an
  `owner_admin` account has a TOTP factor, the API refuses every request whose
  verified token is below `aal2` (`MFA_REQUIRED`), and Production requires
  management to enrol one (`OPERATIONS.md` §6a). The way back in when the
  authenticator is lost is a one-time recovery code, stored only as a salted
  hash, rate-limited and audited, or another owner's audited reset.

**What is still open.** A stolen unlocked phone with a live session is not
defended against beyond the token's lifetime and a remote disable. That is
accepted: the mitigation is the disable path, and it works on the next request.
Reads that go to PostgREST or Storage directly verify the signature only, so
there a revoked token lasts until its expiry (at most 1800 seconds). The web
signs in from a server action, so Supabase throttles web sign-ins by the
server's address, shared by every web user; forwarding the person's address
(`Sb-Forwarded-For`) needs a secret key in the web server, which this system
does not hold.

---

## 3. Tenant isolation

The single most consequential failure this system could have. One customer
reading another's tickets, charges or site list ends the business relationship,
and it is the failure the frozen documents single out for explicit testing.

**What already stops it.**

- Two independent layers. RLS decides at the data layer; the API middleware
  decides again before any handler runs. Both read the same machine-readable
  copy of the permission matrix, so they cannot drift apart in intent — and
  neither is trusted alone.
- Tenant scope is derived from the authenticated actor, never from the request.
  A site id in a URL is checked against that scope; it never establishes it.
- A cross-tenant refusal is worded as a not-found. Confirming that a record
  exists under another customer is itself a disclosure.
- The permission suites are generated from the matrix rather than written by
  hand, and every resource gets a cross-tenant negative case, not only the
  obvious ones.

**Residual risk.** A handler that forgets to call `assertAuthorized` would fall
back to RLS alone. The generated suite is what catches it, and it is the reason
that suite is generated rather than curated.

---

## 4. Admin actions and privilege

**What could go wrong.** Office staff record a payment they may not record.
A technician approves the overage they raised themselves. Somebody edits the
audit trail to cover a mistake. An account is given a role nobody granted it.

**What already stops it.**

- The matrix is enforced per action, not per screen. Role gating in the
  interface is courtesy; it is stated as courtesy in the code so nobody comes to
  rely on it.
- Separation of duty is in the state machines, not in the interface: the
  technician who raised an overage cannot approve it, manual approval is office
  staff or management only, and management review is a separate gate after
  either approval route.
- `audit_log`, `ticket_status_history`, `sos_escalation_log`,
  `overage_approvals`, `payments` and `credit_notes` reject `UPDATE` and
  `DELETE` at the table. Not by policy — by grant. Nobody can rewrite them,
  including the service role path.
- Every permission change writes an audit entry, and a change to a colleague's
  site access writes its own entry separate from an account being disabled.
- The super-admin tenant-boundary override is off by default, requires a
  separate hardened flag, and is always audited.

**What is still open.** Creating a person and resetting a password are Supabase
Auth admin operations with no endpoint here, so both happen in the Supabase
dashboard today. That is a privileged action outside the audit trail — recorded
as a gap in `docs/IMPLEMENTATION_PLAN.md` rather than papered over.

---

## 5. Finance

**What could go wrong.** A charge is raised twice for the same work. A billing
run executed twice invoices a month twice. An amount is altered between what a
customer approved and what they are billed. A rounding error accumulates.

**What already stops it.**

- Money is `numeric(12,2)` in the database and a decimal string everywhere
  above it. No float column exists anywhere, `parseFloat` is banned by a lint
  rule, and nothing on any device adds money up.
- Two unique indexes make double invoicing impossible rather than unlikely: one
  monthly plan charge per site per period, and one charge per one-off source.
  The service layer could only make it improbable.
- An overage approval snapshots the hourly rate implied by the estimate the
  customer was actually shown, so the snapshot cannot disagree with what they
  agreed to.
- A charge freezes its plan terms when issued, so a later plan change never
  rewrites an invoice already sent.
- A payment must settle its charge in full — the schema enforces
  `amount + vat_amount` — and a paid charge can never return to unpaid.
- Reading finance at all is `owner_admin` on the staff side and the account
  owner on the customer side. `office_staff` is excluded despite their breadth
  elsewhere.

**What is still open.** What an SOS call-out costs is undecided, so the `sos`
charge type is unreachable. That is a business decision, not a defect.

---

## 6. File uploads

**What could go wrong.** An executable uploaded as a photograph. A file large
enough to fill the bucket. A signed URL shared onward and used by somebody with
no permission. A caller writing to a storage key belonging to another ticket.

**What already stops it.**

- The storage key is derived server-side from the ticket and the attachment id.
  A caller never supplies one, so a key cannot be aimed at another ticket.
- Size and MIME type are checked before any signing happens, and again by the
  bucket's own allow-list. Buckets are private; there is no public object URL
  anywhere in the system.
- A download link is signed per request, after the same read check the ticket
  itself gets, and expires in minutes. A link that outlived its permission would
  be a permission nobody could revoke.
- The record and the bytes are created separately, and a record whose bytes
  never arrived refuses to produce a link rather than returning one that fails
  at the storage layer.
- Upload endpoints are rate-limited per actor, so a loop cannot fill the bucket.

**What is still open.** Content inspection beyond the declared MIME type — the
checklist's "real MIME-type inspection, not extension-only" — is enforced at the
bucket by Supabase's allow-list and by the declared type at the API. Deep
content sniffing of the bytes themselves is not implemented, because the API
never holds the bytes: they go from the device to the bucket directly with a
signed token. Recorded here as an accepted limitation of that design.

---

## 7. Mobile and offline data

**What could go wrong.** A lost phone with a shift's worth of customer data on
it. A former technician's device that still holds a cache. Data readable by
another app on a rooted device.

**What already stops it.**

- The local database is encrypted, with the key in the OS keychain rather than
  in the app's own storage.
- The cache is a rolling window — today plus two days — not the six-month
  schedule. A lost phone exposes three days of one technician's work, not the
  business.
- A day's cache is purged automatically 48 hours after that day has passed and
  synced. On logout or when a remote disable is detected the cached days are
  wiped; unsent changes and photos are **sealed** in that person's own
  encrypted database, not wiped (`DECISIONS.md` §23), and go to the office
  queue when somebody else signs in on the phone.
- A sync pass belongs to the person whose queue it drains: its requests carry
  that person's token or none, never the token of whoever signed in since
  (2026-09-27, `tests/offline/session-change.test.ts`).
- Beside the session, the platform secure store holds one small record for a
  field role: the auth user id, the employee id, a name and the role
  (`DECISIONS.md` §22). It lets a technician who signed in once open the
  field surface with no network and no password. It authorizes nothing —
  every request still carries the session token — it is bound to the auth
  user the session belongs to, it exists for no other role, and it is cleared
  with the cache on sign-out or when the server refuses the identity.
- Nothing financial is cached. The customer portal has no offline layer: the
  store is never opened for a customer session — nor for the office or the
  owner — and its content is approvals, balances and live emergency state,
  every one of which the offline specification excludes.

**What is still open.** A rooted or jailbroken device is not defended against
and cannot be; the keychain is the boundary. Remote wipe depends on the device
reaching the network to learn it has been disabled. A photo taken offline is a
JPEG in the app's cache directory until it uploads (`OFFLINE_SYNC_SPEC.md` §6
keeps photos on the filesystem, referenced by path), protected by the
operating system's file encryption and not by the database key; the file is
not deleted after the upload, nor when unsent work is sealed or handed over.
That SQLCipher really encrypts the file on disk, and that the key stays in the
Keychain/Keystore, is proven only on a device build.

---

## 8. Notification providers

**What could go wrong.** A provider outage silently swallows every message. A
credential leaks through a log. A message is sent twice. A provider's response
is trusted as evidence that a customer was told something.

**What already stops it.**

- Delivery is at-least-once with provider-side deduplication on
  `(channel, provider_message_id)`. A retry cannot become a second message.
- A channel that fails repeatedly in one run is released rather than retried,
  so one dead provider does not hold the working ones hostage.
- Attempts are bounded. An exhausted delivery keeps its failed status and loses
  its retry time, so it stays visible as something that never arrived, and
  `ops_undeliverable_notifications` is the query that finds it.
- Redaction is central. Tokens, keys, passwords and cookies never reach a log
  or an error report, and the redaction runs before either.
- No notification is ever treated as a business fact. Silence from a customer
  is never approval; an unanswered overage goes to a human, not to a timeout
  that approves.

**What is still open.** No provider is configured, so WhatsApp, push, SMS and
e-mail deliveries wait rather than send. The credential question is in
`docs/OPERATIONS.md`; the push device-token schema is a business decision
recorded in the implementation plan.

---

## 9. Privileged Supabase operations

The sharpest edge in the system, because it is the one place where the layered
defence does not apply.

**What is privileged.** The `service_role` key bypasses RLS entirely. It is
held by the Edge Functions runtime, by the CI/CD pipeline for migrations, and
by the business owner. Anyone holding it can read and write every row of every
customer, and no policy will stop them.

**What already stops misuse.**

- The key never leaves the Edge Functions runtime. It appears in no client
  bundle, no `NEXT_PUBLIC_*` or `EXPO_PUBLIC_*` variable, and no repository
  file.
- Because the API runs with it, every handler performs its own authorization
  check first. That is the whole reason the API layer exists as a second
  enforcement point rather than as a convenience.
- The scheduled job endpoints compare the presented token against the service
  role key in constant-ish form and are the only paths that authenticate as the
  platform rather than as a person.
- No standing interactive access to the Production database. Schema changes are
  migration files applied by the pipeline; there is no ad hoc SQL workflow.
- Production secrets are the business owner's alone. Day-to-day development,
  including AI-assisted development, runs against Dev and Staging.

**What is still open, and it is the largest residual risk in this document.**
Anyone with the Production service role key can do anything, and the audit trail
records what the *application* did, not what somebody did with a database
client. Mitigation is procedural — key custody, rotation, and no standing access
— and is written down in `docs/OPERATIONS.md` rather than enforced by code,
because it cannot be enforced by code.

---

## 10. Denial of service and abuse

**What could go wrong.** A script opening thousands of tickets. A stuck retry
loop hammering an endpoint. Search walked through the alphabet to enumerate a
customer list. A billing run triggered repeatedly.

**What already stops it.**

- Per-actor rate limits on creation, approvals, finance writes, uploads, search,
  signed download links, permission changes and the two heavy jobs. The
  counters are in the database, not in an instance's memory, so the limit holds
  across a horizontally scaled runtime. On an idempotent route a replay is
  answered from the stored response and never counted, and a request the
  schema refuses is not counted, so an emergency call resent by a failing
  phone cannot use up the allowance for the next, genuine one; the SOS refusal
  tells the person to telephone the office. There is no export endpoint (no
  CSV, XLSX or PDF is produced, and every list is paginated with a ceiling);
  signing attachment links is the only bulk-download surface, and it is
  limited. Proven in `tests/integration/sensitive-endpoint-limits.test.ts`.
- Idempotency keys on everything that creates a financial or business-critical
  record. A double submit produces one record and one stored response.
- Every list is paginated with a hard ceiling, and PostgREST enforces its own
  ceiling underneath.
- The heavy jobs are idempotent by construction, so repeated invocation is a
  load problem rather than a correctness one — and is limited as such.

**What is still open.** Unauthenticated volume against the Edge Functions
endpoint is Supabase's platform concern, not this system's; every route here
requires a verified token before it reaches a handler. There is no per-IP layer
below authentication, which is stated as a deliberate choice in
`packages/server-core/src/rate-limit.ts` rather than an omission.

---

## 11. Three surfaces added after the freeze

CRM, the push registry and the identity boundary arrived after this model was
first written. Each adds a surface, and each is here rather than folded into the
sections above so that what is new is visible.

### 11.1 CRM leads

**What is at risk.** Commercial intelligence: who Argaman is talking to, what
was quoted, and why deals were lost. Not customer data — a lead is not yet
anybody's customer — which is why it is not tenant-scoped and why its exposure
is a different shape from everything else in this model.

**What stops it.** The API refuses every role but `owner_admin` and
`office_staff`, and the RLS policy names those two roles explicitly rather than
leaning on site scope. There is no branch a customer role could satisfy, at
either layer, because a lead has no site to be scoped by. Both technician roles
are refused as well: no technician holds a commercial row anywhere in the
matrix, and CRM did not become the first.

**What is not covered.** A member of the office with legitimate access can read
the whole pipeline. That is the job, and the audit log records who read nothing
— reads are not audited anywhere in this system, which is stated in §4 and is
unchanged here.

**One deliberate narrowing.** A note somebody types about a telephone call is
kept in `lead_activities` and **not** copied to `audit_log`. Doc 2 §9 lists what
the audit log must cover and free customer-supplied text is not among it;
copying it there would put arbitrary text into the one table from which no row
can ever be deleted.

### 11.2 The push device registry

**What is at risk.** A push token is a bearer value: whoever holds it can send a
notification to that device through the provider. A leaked registry is a
phishing surface delivered to a lock screen.

**What stops it.** The table has RLS enabled, **no policy at all**, and no grant
to `authenticated` — so no client reads it, not even the owner of the row. The
API answers for a person after checking who is asking, and never returns the
token itself in any response. Every query is scoped to the caller inside its
WHERE clause rather than checked beforehand, so there is no window between
deciding and acting.

**The shared-handset case.** The token is unique per row, so registering one
that belonged to somebody else moves it rather than duplicating it. Without
that, a technician's phone passed to a colleague would deliver the first
person's notifications to the second indefinitely.

**The disabled-account case.** Push is the one channel that does not pass
through either enforcement layer: a queued message reaches a lock screen whether
or not the account behind it still works. Disabling an account therefore revokes
its devices in the same transaction as the status change, and the delivery
worker reads the registry at send time with the owner's status joined in — two
independent places, because this one is easy to get right once and lose later.

**What is not covered.** A device that is lost while its owner's account is
still active keeps receiving until somebody revokes it or the account is
disabled. There is no remote wipe of a notification already delivered.

### 11.3 Identity operations

**What is at risk.** The ability to create an account, or to redirect somebody's
account recovery. Both are privilege escalation if they can be aimed.

**What stops it.** Inviting a member of staff is `owner_admin` alone, because
creating one is choosing what they may do. Inviting a customer user is the
office's `customer_users` manage row. A reset uses **the address on the record
and never one the caller supplies** — the endpoint takes no address at all,
which is what closes the attack: redirecting a recovery e-mail needs no password
and would otherwise be a support action.

**No password crosses the boundary in either direction.** There is no password
parameter on any of these endpoints, nothing is generated, and nothing is
stored. An invitation and a reset are both a link the provider sends, and the
person chooses their own secret at the far end. This codebase cannot leak a
credential it never holds.

**Ordering, and what a partial failure leaves.** The identity is created first,
because `auth_user_id` is `NOT NULL` and there is no row to write until the
provider has answered. If the row then fails to insert, an invited identity
exists with no record behind it — and that identity is inert: `resolveActor`
refuses any caller with no active employee or customer user, and every RLS
helper resolves them to NULL. The failure is reported and retried; nothing is
left half-usable.

**A deployment with no adapter** answers `NOT_CONFIGURED` rather than pretending
an invitation was sent, so a misconfigured environment is a visible refusal
instead of a person who never receives their e-mail and nobody notices.

---

## 12. What this model does not cover

- **Physical and social**: somebody in the office being persuaded to read out a
  password. Out of scope for a document about software, and the mitigation is
  the same one every business has.
- **Supply chain**: Dependabot and `npm audit` in CI are the baseline the
  checklist chose. No lockfile attestation or provenance verification.
- **Availability targets**: recovery objectives are operational configuration
  and live in `docs/OPERATIONS.md`. No uptime commitment is made anywhere,
  because no document in the frozen specification makes one.
