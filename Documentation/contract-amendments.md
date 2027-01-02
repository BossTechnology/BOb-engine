# Contract amendments and findings

**Why this file exists.** A slice is complete when its acceptance criteria pass,
tenancy passes, the rebuild test passes, and **no contract was amended — or the
amendment is written down.**

BOb is the first application on BzzzBX. The real test is whether one projection
schema and one binding model serve both BOb and Momentum without amendment.
Every place BOb needs the contract changed is evidence about whether the
standard holds. Recorded here; not quietly worked around.

Two registers:

- **A-nn · Amendments** — the specification says one thing, the build does
  another, deliberately.
- **F-nn · Findings** — something is wrong or unresolved and no amendment fixes
  it yet.

---

## Slice 0 · Foundations

### A-01 · `organizations.slug` already exists

**Contract:** Implementation Handoff §4.2 writes
`ALTER TABLE organizations ADD COLUMN slug TEXT NOT NULL`.

**Repository:** the column has existed since `20260606120000_initial_schema.sql`
as `slug TEXT NOT NULL UNIQUE`.

**Amendment:** migration 2 adds only the shape constraint and the immutability
guarantee. The `ADD COLUMN` would fail.

**Weight:** low. The Handoff describes the target state and was written without
the repository open. Not evidence against the standard.

---

### A-02 · Slug immutability is gated on a marker BOb owns

**Contract:** Handoff §4.2 and Migration Order step 2 — the slug is immutable
"once telemetry has been emitted under it", enforced by trigger.

**Problem:** BOb cannot evaluate that condition. Whether telemetry exists is a
fact in the truth store, and the rule that generates the other five is that BOb
never queries the truth store. A Postgres trigger in Supabase has no path to the
answer.

**Amendment (D-18, ruled):** `organizations.telemetry_started_at`. NULL means no
telemetry as far as BOb has been told; once set, the slug freezes. The marker is
itself protected — it cannot be cleared or moved, or the gate would be a
formality.

**Weight: this is real evidence.** The contract states a condition in terms of
platform state that an application is forbidden from reading. Momentum will hit
the same wall on the same column. **The platform should say who sets this marker
and when**, rather than each application inventing its own.

---

### A-03 · `provider` is an open column, so R-01 removes a CHECK rather than correcting one

**Contract:** Decision Sheet R-01 says to correct `'bzzzbox'` to `'bzzzbx'` in
the CHECK and the DEFAULT. Data Model §3.4 defines `provider TEXT NOT NULL` with
no CHECK, commented `bzzzbx | customer | named integration`.

**Amendment (D-20, ruled):** the CHECK is removed, the DEFAULT is corrected. A
two-value enumeration would reject a customer's own RPA vendor, which §3.4
explicitly permits. The misspelling is now caught by
`tests/naming.test.mjs`, which is a stronger guard than the CHECK was — it
covers the whole repository rather than one column.

**Weight:** low, but note that the string is no longer protected by a database
constraint. If the naming test is ever deleted, nothing catches the next one.

---

### A-04 · `channels.lag_seconds` is nullable, amending Handoff §4.2

**Contract:** Handoff §4.2 specifies `lag_seconds INTEGER NOT NULL DEFAULT 0`.

**Amendment (D-25, ruled):** nullable, no default. NULL means **not declared**.

**Why the Handoff is wrong here.** Zero is not the absence of a declaration; it
is a declaration that the channel is live. A voice channel is not live — a
twelve-minute call produces its facts after it ends — so a zero default asserts
something about every channel that nobody has checked. This is the PR-10
absent-versus-zero trap one level down, in the column that decides whether a
threshold may evaluate against an open bucket (PR-7). Being wrong here fires
alerts on incomplete data.

**Obligation this creates on Slice 5.** The evaluator must refuse to evaluate an
open bucket for a channel whose lag is undeclared, rather than treating NULL as
zero. That is not enforced by the schema and must be enforced by the evaluator.

---

### A-05 · PR-4 is enforced on one path of two — UNBLOCKED, NOT CLOSED

**Contract:** PR-4 — BOb never writes a projection table, enforced by a Postgres
grant rather than convention.

**What shipped:** `bob_app`, `bob_feeder` and `bob_ai_ro` with correct grants,
and `bob_grant_projection()` applying the pattern to each projection table in
Slice 2 — including a revoke against `authenticated`, the role PostgREST
switches to. Without that revoke, Supabase's own default privileges would make
the grant on `bob_app` decorative.

**What is still not covered:** the service role, used across 25 route files. It
bypasses RLS and holds broad grants.

**N-04 is now CLOSED** — full stack on the VPS, direct Postgres connection. That
makes A-05 **fixable, and does not fix it.** Two things must happen, neither of
which belongs in a migration:

1. `bob_app` becomes a LOGIN role with a credential, and BOb's connection string
   uses it. A password cannot be invented in a migration.
2. The service-role read paths move to the user-scoped client, so
   `authenticated` is the effective role on every read.

**Scheduled for Slice 2**, alongside the schema move to `bob`.

**Do not record A-05 as closed until both are done.** The claim "PR-4 is
enforced by grant" is currently true of one path out of two, and a document
saying otherwise would describe a guarantee the database does not provide.

---

### F-02 · `/api/cron/cleanup` deletes across all tenants

Deletes from `audit_log` and `notification_log` by timestamp with no `org_id`
predicate, as the service role. Correct behaviour for a platform retention
sweep, but it is a cross-tenant DELETE and nothing says so. Moves to `pg_cron`
in Slice 5; the tenant dimension should be explicit when it does.

---

### F-03 · `/api/interactions/batch` takes the tenant from the caller

Inserts a caller-supplied array into `interactions` as the service role, behind
a shared service token. The `org_id` on each row is whatever the caller writes,
so a single leaked token writes to any tenant.

**Disposition:** superseded. `interactions` leaves BOb at Migration Order step
18 and returns as `proj_metric_counts`, written by the feeder with the tenant
fixed by parameter. Not fixed in Slice 0; recorded so the removal is deliberate.

---

### F-04 · `/api/metrics/snapshot` takes the tenant from the request body

Same shape as F-03: `body.org_id` behind a shared service token.

**Disposition:** superseded. `metric_snapshots` is replaced by the projection
layer in Slice 2.

---

### F-05 · ID-11 is only partially provable in Slice 0

Registry scope never crosses a tenant boundary. Provable now against
`autobotz.scope_kind`, which lands in migration 1, and against
`notification_channels` at the row level. `threshold_configs`, `anomaly_rules`
and `text_rules` do not gain `scope_kind` until Migration Order Phase C, so
full coverage completes in Slice 6.

---

### F-06 · `channel_actor_mix` does not exist in the repository

Handoff §4.1 lists it under Configuration and C-07 rules `present` load-bearing
for FR-11, UI-03 and PR-10. There is no such table in any migration. It is
needed by Slice 1 or Slice 2 and has no step in the Migration Order.

---

### F-07 · Existing AutoBotz bindings carry no BR-3 ruling

`autobotz.mutative` ships with no default, and the constraint enforcing it is
`NOT VALID` — enforced on every insert and update, exempting rows that predate
the migration. Those rows are unruled rather than defaulted to `false`, because
a default would assert something about them that nobody has checked.

```sql
SELECT id, label, type FROM autobotz WHERE mutative IS NULL;
-- once each is ruled:
ALTER TABLE autobotz VALIDATE CONSTRAINT autobotz_mutative_declared;
```

---

## Slice 1 · Actors and Availability

### A-06 · Migration Order step 5 is deleted

`interaction_actors` is not built (D-30 / Q14, ruled: the feeder's).

Handoff §4.1's state contract lists live state explicitly and does not include
it. It is not among the eight projection tables either. Its foreign key pointed
at `interactions`, which is dropped at step 18. Per-interaction grain is
truth-store grain.

**Weight: this is evidence.** It is the one place the Data Model and the
Handoff's state contract disagreed about *ownership* rather than about wiring.

---

### A-07 · Data Model §5.3 is superseded in full

It specifies a table BOb will not build. Follows from A-06.

---

### A-08 · `channel_actor_mix` created with no step in the Migration Order

Closes F-06. Listed in Handoff §4.1 under Configuration, ruled load-bearing by
C-07, and present in no migration. Built in Slice 1 rather than Slice 2 because
`buildHumanRoster()` scopes human availability to channels whose mix carries
humans, and FR-23's required explanation is read off this table. There is no
other source for it.

Per Q13 it carries `present` and nothing else. No `share`, `bias` or `weight`:
attribution reads the observed split from `proj_metric_counts`, and multiplying
an observed split by an assumed one double-counts.

---

### A-09 · `actor_shifts.status` drops `'live'`

D-26 / Q11, ruled: liveness is derived. A stored `'live'` beside `starts_at` and
`ends_at` is a second answer to a question the timestamps already answer, and
the two disagree the moment a shift ends with nothing to update the row.
Availability would report agents who went home — plausibly, with nothing looking
broken.

Removed for the same reason R-03 removed `'pending'`.

---

### A-10 · `actors` carries ASA instance counts

D-27 / Q12. Data Model §5.1 gives ASA rows only `build_version` and `provider`.
ASA availability sums live instances, so FR-21 could not be built as specified.
`instances_total` and `instances_live` added, constrained to ASA rows.

---

### F-08 · `channel_type` had no value for a website — CLOSED

The Product Document names a website as an ASA. The CHECK admitted bot,
whatsapp, voice, app, forms, email, social, retail, google, tickets, chat and
reddit, and nothing for the most common static surface a business has.

**Ruled (a): `website` added**, in `20260903100400_channel_type_website.sql`.

Folding it into `forms` or `app` was the alternative and it is worse than it
looks: FR-11 and UI-03 report per channel, so a website, a contact form and a
Google business listing collapsed into one bucket would be visible to a customer
as three surfaces reporting as one — with no way to separate them afterwards
without a data migration.

---

### F-09 · The test suite could report green while a third of it did not run

Found by inspection during Slice 1, not by a failure.

Every test file loads fixtures into the same database and fixture loading
deletes before it inserts. Under `node --test`'s default parallel file
execution, two files deadlock. Node reports the casualties as
`cancelledByParent`, **which does not increment the failure count** — the run
printed `# pass 43 # fail 0` while twenty-four assertions never executed.

A tenancy suite that goes quietly green while not running is the exact failure
ID-12 exists to prevent.

**Fixed at two levels.** The npm scripts and CI pass
`--test-concurrency=1`. Independently, `connect()` takes a session-scoped
advisory lock, so that anyone changing that flag later gets a slow suite rather
than a dishonest one. Verified: forced concurrency 8 now yields 67 tests,
0 cancelled.

---

### D-03 should be re-scoped on the Decision Sheet

It is written as blocking `interaction_actors.contribution`. That column now
never exists in BOb. D-03 becomes a projection-contract question — what
`proj_actor_metrics` carries beyond `handled_count` — to be answered with the
BzzzBX team rather than inside BOb. Still open, still blocking CF-12 and v1.1,
but currently filed against the wrong owner.

---

### D-02 scope extended

`actors.instances_live` is BOb's live state, but the truth about how many ASA
instances are running comes from a deployment registry. At connection something
must keep this column current or ASA availability freezes at its seeded value —
silently and plausibly, which is the FR-20 failure mode in different clothes.

---

## Slice 1b · Findings from applying Slices 0 and 1

All four found by the developer during application. Three are defects in what
was delivered.

### F-10 · The naming test skipped `public/`, where the misspelling lived

`tests/naming.test.mjs` excluded `public/` to avoid scanning build output.
`public/dashboard.html` carried `'bzzzbox'` six times — including at the payload
its backend bridge POSTs to `/api/config/autobotz`.

**This is worse than a missed occurrence.** A-03 removed the `provider` CHECK
constraint on the explicit argument that the naming test "covers the whole
repository rather than one column." It did not. A database constraint was
removed on the strength of a guard with a hole, and the hole was exactly where
the defect lived. Persisting a binding would have reintroduced R-01.

**Fixed.** `public` is scanned; build output is excluded by extension instead.
`.html` added to the scanned set. Verified by sabotage: reintroducing the string
turns the suite red.

---

### F-11 · A fourth consumer of the AutoBotz API was missed

The Slice 0 handoff named three route files as affected by the rename. There
were four consumers. `public/dashboard.html` has a live backend bridge that
sends `client_id`, `scope`, `ref` and `config`, sends no `mutative`, and reads
`row.client_id`, `row.scope`, `row.ref` and `row.verify_ts` back.

After the rename, create and update would have returned 400 on the BR-3 check
and the read path would have found nothing. **CI was green throughout**, because
the suite covered schema, tenancy and availability and nothing looked at
`public/`.

**Fixed** under ruling B(a): the bridge is aligned rather than disabled, because
it is the only working AutoBotz configuration path until Slice 6 builds the real
one.

**New permanent guard:** `tests/simulator-bridge.test.mjs` reads the actual
column list from the database and asserts the bridge names nothing that no
longer exists. The next rename fails there rather than at runtime.

---

### F-07 · Superseded — five bindings, not four, and none persisted

F-07 stated that four AutoBotz bindings carried no BR-3 ruling and gave a
`SELECT` to list them. **The table is empty.** There are five, they are `ab1`
through `ab5` seeded in `window._autoBotz`, and they had never been persisted.
The claim inferred database state from a migration comment rather than checking.

**Ruled and recorded in the seed:**

| | Type | `mutative` | Reason |
|---|---|---|---|
| ab1 · Auto-Scale Webhook | webhook | **true** | Scales infrastructure |
| ab2 · Incident Bridge | webhook | **true** | Creates an incident |
| ab3 · Checkout Flow Check | synthetics | **true** | See below |
| ab4 · CRM Case Opener | rpa | **true** | Opens a case |
| ab5 · Root-Cause Triage | agent | **false** | Analyses, changes nothing |

**ab3 is BR-3's own example and the ruling is deliberate.** The check walks the
checkout to completion, because a monitor that stops before payment does not
tell you payments work — and payment failures are the ones that cost money and
hide best. Every run therefore creates a real order. It ships with
`requires_approval` set.

**This is the first mutative binding in the example set**, which means the
fixture now exercises the harder path rather than the easy one.

**New in the interface:** the create form has a BR-3 control with no default,
and `addAB` refuses to create a binding without a ruling. `persistAB` refuses to
send one. The server-side constraint was already there; nothing upstream of it
asked the question.

---

### F-12 · `Documentation/` is gitignored, so the handover artifact was untracked

`.gitignore` excluded `Documentation/*` except `New/*.docx`. **This file** — the
one the new-session prompt instructs the next session to read from the
repository — was not tracked.

**Fixed:** an exception for `Documentation/contract-amendments.md`.

---

### D-31 · What does `mutative = true` cause BOb to do? — CLOSED in Slice 6 (see the end of this file)

BR-3 says BOb refuses to register a binding without a ruling. It does not say
what BOb does with the ruling once it has it.

This did not matter while every example binding was inert. ab3 is mutative and
attachable to a response rule, so it does now: a rule that runs the checkout
check when abandonment breaches would create one real order per firing.

`requires_approval`, `rate_limit_per_hour`, `concurrency_limit` and
`invocation_cap_daily` exist for this and nothing yet reads them.

**Blocks Slice 6, not Slice 2.** AutoBotz execution is out of v1 and the outbox
drains to a stub, so nothing fires today. The rule needs deciding before it can.

---

## Environment findings

**Postgres 17.6, not 15 or 16.** The suite passes on 15 and 17.6, so 16 is safe
by interpolation. The environment is Supabase Cloud while X-01 and X-03 specify
self-hosted on the VPS, so it is interim by definition. **Ruled: leave 17.6
alone; revisit the fleet pin when the first VPS instance is built.**
`config.toml` is unchanged.

**`package.json` was shipped as a full-file replacement** and would have
reverted dependency bumps already on `main` — `next` 16.3.3→16.2.6,
`@supabase/ssr` 0.12.5→0.5.2, `react` 19.2.8→19.2.4. It was merged instead, with
only the test scripts and `pg` taken. **The package should have shipped a patch
instruction, not a file.**

**N-08 has a concrete instance behind it.** One organization and five channels
exist in the hosted environment. System Flows §3 identifies configuration and
live state as the only data that cannot be rebuilt, and its backup has no named
owner. Migrations were correctly not applied there. **Ruled: the developer owns
the backups.** See *Rulings after the Slice 2 questions*.

**Three of the four CI actions still declared Node 20.** In run 34563860302 the
`supabase/setup-cli@v1` step printed "Node 20 is being deprecated. This workflow
is running with Node 24 by default" — the runner was overriding what the
actions declare. Once Node 20 is removed
from the runners, all four required checks depend on that override. Read from
each `action.yml` at the referenced major:

| Action | Was | Runtime | Now | Runtime |
|---|---|---|---|---|
| `actions/checkout` | v4 | node20 | v5 | node24 |
| `actions/setup-node` | v4 | node20 | v5 | node24 |
| `supabase/setup-cli` | v1 | node20 | v2 | composite, `oven-sh/setup-bun` on node24 |
| `pnpm/action-setup` | v6 | node24 | v6 | unchanged |

**Each bump is the lowest major on Node 24, so behavior stays the same.**
- `checkout` v5 changes only the runtime. v6 moves persisted credentials out of
  `.git/config`, which is not needed here.
- `setup-node` v5 turns on caching automatically when `package.json` has a
  `packageManager` field, and this one does. The jobs already set `cache: pnpm`
  explicitly, so nothing changes. `node-version` stays `'22'`.
- `setup-cli` v2 finds the CLI version in the lockfile only when `version` is
  omitted. The jobs keep `version: latest`. v3 would install the CLI from npm
  instead of GitHub releases and removes the `github-token` input. That is a
  change of source with no reason behind it, so v3 was not taken.
  *Superseded by F-16: the jobs no longer use `latest`.*

No job was renamed, so the four required status checks are unaffected. Every
action is still referenced by a moving major tag, not a commit SHA. That is
unchanged, and not ruled on.

---

## Repository split · BOb v1 moves to BOb-engine

BOb v1 is built as a new application in `BossTechnology/BOb-engine`.
`BossTechnology/Bob-New` remains the demo. This repository was imported from
`Bob-New@edd53ad` — Slices 0, 1 and 1b — with fresh history. The commits behind
each finding above are in Bob-New.

### Two guards retired, and why

**`tests/simulator-bridge.test.mjs` (F-11).** It guarded `public/dashboard.html`,
the demo's simulator, against the `autobotz` rename. The simulator stays in the
demo, and Bob-New's `main` never received the v1 migrations, so the demo's
bridge still matches the demo's schema. There is no bridge here to guard.

**`tests/service-role-inventory.test.mjs` and its allowlist (D-24).** They
inventoried the demo's route handlers that use the service client. This
repository has no route handlers. **A-05 therefore reduces to one step until an
application layer exists here:** `bob_app` becomes a login role with a
credential. Moving service-role reads to the user-scoped client has no code to
act on yet, and returns with the first route handler.

### CI

`Lint and build` is removed: there is nothing to lint or build until an
application exists. Four jobs remain, and all four should be required status
checks. The job returns with the application layer.

### Counts

The 74 tests in Bob-New become **67** here: the bridge guard's 3 and the
inventory's 4 stay behind. Slice 1c brings the suite to 70.

### Open — needs a ruling

- **The five AutoBotz bindings.** Ruled in Slice 1b, they were to be persisted
  through the demo's bridge and then `VALIDATE CONSTRAINT`. That path is not in
  this repository. **Ruled: a migration and a fixture here.** See *Rulings
  after the Slice 2 questions*.
- **Visibility.** This repository is public, and the build documents are marked
  internal. This file was already public on Bob-New's branch. **Ruled:
  public, deliberately.** See *Rulings after Slice 1c*.
- **References.** The handoffs and the Slice 2 session prompt name Bob-New. The
  next package, and the fresh repository zip, should come from BOb-engine.
  **Ruled: Slice 2 targets BOb-engine.** See *Rulings after Slice 1c*.

---

## Slice 1c · Two guards that did not guard

Both found by the developer while applying Slice 1b in Bob-New, and both share a
root cause with the defect they were built to fix. Applied here after the split,
adapted to this repository.

### F-13 · The naming test read the filesystem, not the repository

After F-10 removed the `public/` skip, the test walked the tree with
`readdirSync`, so it read **untracked** files. Archived material in a working
tree turned it red locally while CI, checking out a clean tree, stayed green. A
suite that is red locally and green on the branch is one people learn to ignore,
which is F-09 in different clothes.

**Fixed by discovery rather than enumeration:** `git ls-files`. If git is
unavailable, the test fails loudly rather than falling back to a walk.

**Two adaptations here:**
- `git ls-files` still lists a tracked file deleted locally but not yet staged,
  and reading it failed with `ENOENT` — red locally, green in CI, the same
  inversion. Those paths are subtracted with `git ls-files --deleted`.
- The package asserted that more than fifty files were scanned. This repository
  has fewer than forty, so the test now asserts that the discovery found files it
  cannot miss — `package.json` and the migrations — instead of a count that
  depends on the repository's size.

### F-14 · The bridge guard ran in no CI job

In Bob-New, `tests/simulator-bridge.test.mjs` entered only through the
`tests/*.test.mjs` glob in the `test` script, which no job called: visible
rather than blocking. The cause is the same as F-10 and F-13 — the workflow
enumerates test files by name, so anything new is orphaned by default.

The bridge guard stayed in the demo (see *Repository split*).
`tests/ci-coverage.test.mjs` is taken as delivered: it asserts that every test
file is invoked by some job, following `npm run` into `package.json`, which also
matches `pnpm run` by substring.

**Known limits, reported and not yet ruled on.** `ci-coverage` reads the
workflow with regular expressions, not as YAML. It reports a guard as covered
when its step is commented out, marked `continue-on-error: true` or `if: false`,
or moved to a job that is not a required check, and when any comment in the
workflow mentions `npm test`. It does not discover test files in subdirectories
or with other suffixes. Its check on itself fires only locally: if its own step
is removed, CI simply stops running it.

### The required-checks list

The package named five required checks. Here there are four: `Lint and build`
has no application to lint or build yet. `ci.yml` names the four, and
`ci-coverage` asserts that the comment exists. It does not yet assert that the
list matches the job names.

---

## CI · A step that asserted nothing

### F-15 · "Assert no migration was skipped" compared nothing

Found by inspection of the workflow, not by a failure. No migration has been
skipped so far: run 34527093909 on `main` applied 18 of 18.

The `migrations` job ended in a step named *Assert no migration was skipped*. It
ran `supabase db reset --no-seed` a second time and echoed a line. Nothing was
compared, and no test compared `supabase_migrations.schema_migrations` with the
files either.

**The CLI skips a migration without failing.** It applies a file from
`supabase/migrations/` only when the name matches `^([0-9]+)_(.*)\.sql$`, and
skips anything else with a warning on stderr. A `<timestamp>_init.sql` that
sorts first and predates 2021-12-09 is skipped as a legacy baseline.
Subdirectories are passed over with no output at all.

Reproduced locally on CLI 2.101.0 with three probes: a malformed name, an
`init` file and a file in a subdirectory. `supabase db reset --no-seed` exited
0, printed two warnings and said nothing about the third. None of the three
reached the database, and `schema_migrations` held the chain's 18. A misnamed
migration would have left the job green over a database that did not contain
it, and the other three jobs would have tested that database.

**Fixed by discovery rather than enumeration:**
`tests/migrations-applied.test.mjs`, run as the last step of the `migrations`
job, which now installs Node for it.

- Every `.sql` file under `supabase/migrations/`, subdirectories included, must
  have a name the CLI applies: `^[0-9]+_.+\.sql$`, not `init`, not nested. That
  is stricter than the CLI in two places, a version with no name and `init`
  wherever it sorts, because neither is ever intended.
- `schema_migrations` must hold exactly the versions on disk, in both
  directions.
- A second block proves both checks go red, on names built in memory, so the
  proof never writes into the chain.

It reads the directory rather than `git ls-files`, unlike the naming test
(F-13), because the CLI reads the directory. An untracked file there is applied
or skipped by every local reset, and the database half compares against what
that reset did.

The guard does not depend on the CLI's rules staying put. CI installs the CLI
at `latest`, and those rules were read at v2.101.0. A file a later CLI stops
applying shows up either as a name the naming half rejects or as a version
missing from `schema_migrations`; a name it starts accepting that the naming
half rejects still fails that half.

**The second reset is gone.** `supabase start` already applies the chain on a
fresh stack, so the job's first reset was the second application from empty and
the removed step the third. Its echo claimed idempotence, which no number of
resets can show: each one starts from an empty database. The step is replaced,
not renamed, and no job is renamed. All four job names are required status
checks.

**Duplicate versions are not the same gap.** The CLI records each migration
with a plain `INSERT` into a table keyed on `version`, so two files sharing one
fail the reset loudly. Read from the CLI source, not exercised.

**Verified by sabotage**, each case after a real `supabase db reset --no-seed`
that exited 0, on CLI 2.101.0:

- A malformed name, `2026-09-10_sabotage_probe.sql`. The naming half went red
  and named the file. The database half stayed green, as it should: a file with
  no version cannot be missing from `schema_migrations`, which is why the
  naming half exists.
- An `init` file that sorts first, `20210101000000_init.sql`. The CLI skipped
  it and both halves went red, the database half reporting `20210101000000` on
  disk and not applied.

With the probes removed and the database reset, the check is green again.

**Known limits.**
- Only the `migrations` job runs it. The other three reset their own database
  and do not check. A skipped migration blocks the build through that job, but
  the other jobs' results in the same run describe a database without it.
- It considers `.sql` files only, in any case. A migration saved under another
  extension is invisible to it and to the CLI alike.
- Locally, `pnpm test` goes red when the database is behind the files. That is
  deliberate, since every other result would be about a stale schema, and the
  message says to reset.
- The F-14 limits of `ci-coverage` apply to this step as to any other: commented
  out or marked `continue-on-error`, it would still read as covered.

**Counts.** The suite goes from 70 tests to 74: the two checks, and the two
that prove they go red.

---

## Branch protection · ID-12's other half

### `main` is protected

Configured by the account owner, who is the only account with admin on this
repository. Read back on 2026-09-15 through the branch API with a token that
has push and not admin:

- `protected: true`
- enforcement `everyone`, so the owner is not exempt either
- four required contexts, byte-identical to the four job names in `ci.yml`

**This is the half of ID-12 the workflow cannot assert about itself.** A
workflow can make a check visible; only this setting makes it blocking. It is
now set, and the four jobs are the gate.

**Every change enters through a pull request, and an approving review is
required.** Pull requests #2 and #3 each stayed blocked on *review required*
until the owner approved them. That was not the intent recorded when the rule
was drafted, which was to require no approvals and let the four checks be the
gate, with the developer merging his own work once they are green. Because the
owner is the only other account with write access, every pull request now waits
on one person.

**Open — needs a ruling.** Keep the approving review, or set it to zero. Both
are defensible. What is not defensible is leaving it as it is without anyone
having decided it.

**Ruled: no approving review.** See *Rulings after Slice 1c*.

**What a non-admin cannot read** is the rest of the rule: how many approvals,
whether stale reviews are dismissed, whether force pushes and deletions are
blocked. Only the owner can confirm those.

### The required-checks list is asserted against the jobs

Closes the gap left open under *Slice 1c · The required-checks list*: `ci.yml`
named the four checks and `ci-coverage` asserted only that the comment existed,
not that it matched the jobs.

`ci-coverage` now reads the names out of that comment and the `name:` of every
job, and fails when the two differ. The failure it prevents is a renamed job:
branch protection keeps the old name, no check ever reports under it, and every
pull request blocks waiting for something that will not arrive. The comment's
list is read without depending on its indentation, so reformatting it cannot
quietly empty the list and pass.

**Verified by sabotage.** Renaming a job turned only that test red, and so did
deleting one name from the comment. Each message prints both lists.

**Known limits.**
- It compares the comment with the workflow, not with GitHub. A workflow cannot
  read its own branch protection without admin credentials, so the list being
  right and the setting being right stay two separate facts. The setting was
  verified by hand, above, and nothing keeps it verified.
- Regular expressions, not YAML: the F-14 limits of `ci-coverage` still apply.
- The sentence above the list still says "ALL FOUR JOBS". A fifth job would be
  caught by this test only if it were also added to the list; the word is not
  checked.

**Counts.** The suite goes from 74 tests to 75. The `README.md` example carries
the new number.

---

## Rulings after Slice 1c

Four items left open above were ruled in the reply that closed Slice 1c.

**Visibility: public, deliberately.** That is how this work is meant to be
done. The rules on what may be committed here stay as they are: no
attribution, nothing sensitive staged, explicit paths only.

**No approving review on `main`.** The four required checks are the gate, to be
revisited when there is a second developer. Applying it is a change to the
branch rule that only the owner can make: the approval count goes to zero, and
the four required contexts and the absence of any bypass stay as they are.

**Postgres 17.6 stays.** This reconfirms the ruling under *Environment
findings*: `config.toml` stays at 15, and the fleet pin is revisited when the
first VPS instance is built.

**Slice 2 targets BOb-engine.** Its package comes from this repository, not
from Bob-New.

**Still open: the five AutoBotz bindings.** The path to persisting them depends
on the state of Bob-New after the split and on which Supabase project it points
at, both asked in the same reply. This repository's half of the second question
is settled: nothing in it points at a hosted project. No project reference is
tracked, the local checkout has never been linked, and CI only ever targets the
local stack at `127.0.0.1:54322`. Ruled since: see below.

---

## Rulings after the Slice 2 questions

The developer's answers to the eight questions asked before Slice 2. Three are
rulings; the rest are findings that bear on them.

### Bob-New never received the v1 chain

The Slices 0 and 1 pull request on Bob-New (#21, head `edd53ad`, the commit
this repository was imported from) was closed unmerged on 2026-09-10. Bob-New's
`main` ends at `20260830100000_autobotz_bindings.sql`: the pre-rename schema,
with `client_id` and no `mutative`. It has no workflow, only `dependabot.yml`,
and no test scripts. **`simulator-bridge` and `service-role-inventory` run
nowhere.** They exist only on the closed branch, last run green on 2026-09-10.

### Rulings

**One hosted Supabase project, and it is this repository's target.** Today only
the Bob-New demo is connected to it. This repository is not linked to it and no
migration has been applied there. **Applying this chain there breaks the demo's
bridge**, which still speaks the pre-rename schema: the F-11 failure, on the
live project. The bridge guard as a committed contract file should exist first.

**N-08: the developer owns the backups of the hosted project.** No migration
goes there before a backup exists.

**The five AutoBotz bindings: a migration and a fixture here.**
`VALIDATE CONSTRAINT autobotz_mutative_declared` ships as a plain migration in
this repository, and the five rulings under F-07 become a fixture. They cannot
be persisted in Bob-New, whose `main` has no `mutative` column. `NOT VALID`
exempts nothing anywhere: the hosted bindings table had 0 rows on 2026-09-06,
and a database built from this chain starts empty.

### Since: the thirteen-month TTL

**Ruled and applied.** Bzzz D39, signed 2026-10-12, sets `business_events` to
395 days on every box and supersedes D34.4. Read from `system.tables` on
2026-10-12: `toIntervalDay(395)` on the lab box from 21:34 UTC and on the
reference box from 21:31 UTC. The client box was scheduled for 2026-10-13. The
history starts 30 days before each box's date: what had already expired does
not come back.

---

## CI · A check that failed on GitHub's rate limit

### F-16 · `version: latest` made every required check depend on an unauthenticated API call

On 2026-10-11, run 38144661320 (pull request #5, a documentation-only change)
failed *Contracts, schema and naming* at the `supabase/setup-cli@v2` step:
"Failed to resolve latest Supabase CLI release: rate limit exceeded". The other
three jobs passed the same step in the same run, and the re-run passed. The
failure had nothing to do with the change under test.

**Cause, read from the action's `src/main.ts` at v2.** With `version: latest`
the action asks `api.github.com/repos/supabase/cli/releases/latest` for a tag,
and sends a token only if `github-token` is set. No job set it, so the request
was unauthenticated and shared the runner IP's 60-an-hour limit with whoever
else had that IP. Any of the four required checks could fail this way. With a
concrete version the action makes no API call at all: it downloads the release
archive directly.

**Two fixes weighed.**
- *Pass `github-token: ${{ github.token }}`.* The lookup is authenticated and
  moves to the repository's own limit, and the jobs keep tracking `latest`. It
  fixes the rate limit and nothing else. A new CLI release can still turn all
  four checks red on a pull request that did not cause it, and the four jobs of
  one run can resolve different versions if a release lands mid-run. It also
  depends on an input that v3 removes.
- *Pin a concrete version.* No lookup to fail, the same CLI in all four jobs,
  and a CLI change arrives as its own pull request. It works the same on v3,
  which installs a pinned version from npm. The cost is that someone has to
  bump it.

**Ruled by this change: pin.** `SUPABASE_CLI_VERSION: 2.120.0` is set once, in
the workflow-level `env` of `ci.yml`, and every setup-cli step reads it. 2.120.0
is what `latest` resolved to when this was written: the newest release,
published 2026-10-06, so the jobs test exactly what they tested before. No
token is passed, because with a pinned version the action never uses it.

Omitting `version` does not help. The action then looks for a `supabase`
dependency in the lockfile, and this repository has none, so it falls back to
`latest`. Adding `supabase` as a dev dependency would make the lockfile the one
place, but it puts a second CLI download into `pnpm install` for every job, for
a binary CI already gets from the action.

**How it gets bumped.** By hand, in a pull request that changes only that line
and records the new version here. The four checks are the test of the bump.
Nothing schedules it, and Dependabot does not read workflow `env` values. Bump
when a CLI fix is needed, or when the local stack should track a newer Postgres
image. The version on a developer's machine is not affected: locally it is
whatever `supabase --version` says, 2.119.0 on the machine this was written on.

**Guarded.** `ci-coverage` gains a test that the workflow env holds a concrete
`x.y.z` and that every `supabase/setup-cli` step, discovered rather than listed,
passes `version: ${{ env.SUPABASE_CLI_VERSION }}`. Verified by sabotage: setting
the env to `latest`, setting one step to `latest`, and removing one step's
`version` each turned that test red, and only that test.

**Known limits.**
- The F-14 limits apply: regular expressions, not YAML.
- The archive still comes from GitHub releases, and the Docker images from
  their registries. Those are downloads, not API calls, and are outside the
  limit that failed here. An outage of either still fails a check.

No job was renamed, so the four required status checks are unaffected.

**Counts.** The suite goes from 75 tests to 76. The `README.md` example carries
the new number.

---

## BR-3 · The mutative exemption is closed

### F-07 · Closed — VALIDATE ships as a migration, the rulings as a fixture

Ruled in BOB-4 (23 Oct 2026). The five rulings could not be persisted through
the demo's bridge: Bob-New's `main` is pre-rename, with no `mutative` column, and
the bridge is now disabled (BOB-4, ruling 1). They also cannot be persisted
anywhere by a migration without putting example rows in production. So the two
halves go where each belongs.

**Migration** `20261025100000_autobotz_validate_mutative.sql` runs
`ALTER TABLE autobotz VALIDATE CONSTRAINT autobotz_mutative_declared`, the step
20260902100000 named. Before it, a guard lists every row with
`mutative IS NULL` by id, label and type and stops. `VALIDATE` alone would fail
on such a row too, but only with the constraint's name. The migration never
rules on a row itself. Nothing is exempted today: the hosted bindings table held
0 rows on 6 Sep, and this chain starts empty.

**Fixture** `supabase/tests/fixtures/autobotz_br3.sql` holds `ab1` to `ab5` for
tenant A with the rulings in the table above, and `requires_approval` set on the
checkout check. Shape choices that are not rulings: provider follows the seed,
corrected to `bzzzbx`; `scope_kind` is `company` for all five, because the seed
gives `ab3` a scope (`aba`) outside the §3.4 set; `ab2`'s URL moves to a fake
host.

**Guarded** by `tests/autobotz-br3.test.mjs`, in the "Contracts, schema and
naming" job:
- the constraint is validated;
- the migration, run inside a rolled-back transaction over a reopened exemption,
  refuses an unruled row and names it, and validates once every row is ruled;
- a ruled binding cannot be set back to `NULL`;
- the fixture's label, type and ruling match the F-07 table in this file, read
  from here rather than copied into the test;
- the checkout check is mutative and requires approval.

The migration is found by the statement it executes, not by its file name.
Verified by sabotage: leaving the constraint `NOT VALID`, removing the guard, and
ruling `ab5` mutative in the fixture each turned exactly one test red.

No job was renamed, so the four required status checks are unaffected.

**Counts.** The suite goes from 76 tests to 82. The `README.md` example carries
the new number.

---

## Guards made to fail before Slice 2

Requested in BOB-7 (27 Oct 2026) as its own package ahead of the Slice 2
proposal: items (a) and (c) of the scope-map review, with what came cheaply
from (b), (e) and (f). Rule applied: a guard is not trusted until it has been
made to fail on purpose.

### F-17 · Tenancy discovery was pinned to `public`

`tenantTables()`, the policy read in `structuralFindings()`, PR-4's query and
the cross-tenant read all named the literal `'public'`. On main at `aed52ba`,
moving the 26 tenant tables to `bob` inside a transaction takes discovery from
26 tables to 0; every tenancy assertion then loops over nothing and passes. The
meta-tests did not notice, because their probes were created in `public`.

**Fixed.** Discovery spans every schema except `pg_*` and `information_schema`,
found by prefix, so a schema nobody has named yet is included by default. Tables
are carried schema-qualified, and policies are matched by schema and table.

**Floor.** `TENANCY_FLOOR` in `tests/helpers/db.mjs` names six tables the
tenancy tests and the fixture use. A new test fails when any of them is missing
from what discovery found. It is a lower bound, not the set: a table missing
from it is still discovered and checked.

**Probes in the target schema.** Every meta-test probe runs twice, in `public`
and in `bob`. A further meta-test moves every real tenant table to `bob` inside
a rolled-back transaction and asserts discovery returns the same set, none of it
in `public`, with no structural finding.

### F-18 · PR-4 found projections by name, and could not see partitions

PR-4 looked only at tables named `proj_%`, only at grants recorded in
`information_schema` for `anon`, `authenticated` and `bob_app`, and never asked
whether `bob_feeder` could write.

**Fixed.** A table is a projection if its name starts with `proj_`, if
`bob_feeder` holds a write grant on it, or if it is a partition, at any depth,
of one of those. Privileges are read with `has_table_privilege`, the check
Postgres itself makes, so grants to PUBLIC and grants inherited through a role
count. Each projection must give no write to PUBLIC, `anon`, `authenticated` or
`bob_app`, and must give `bob_feeder` SELECT, INSERT, UPDATE and DELETE.

**Partitions.** Postgres does not copy grants from a parent to a partition
created later, and in `public` Supabase's default privileges grant `anon` and
`authenticated` full rights on every new table. A meta-test passes a partitioned
parent through `bob_grant_projection()`, creates a month after it under a name
without the prefix, and asserts the month is reported and the parent is not. In
`bob` no default privileges apply, and the forgotten month is caught only by the
feeder check: the schema move removes the over-grant, not the need to grant.

Partitions also do not inherit RLS. A partition of a guarded `org_id` table is
readable across tenants when queried directly. `tenantTables()` includes
partitions, and a meta-test asserts one without RLS is reported.

**Still for Slice 2.** Whatever creates a partition calls
`bob_grant_projection()` on it and enables RLS on it. Asserting there are
exactly eight projections waits for the published contract to say which.

### F-19 · Three more hand-written lists

- **The aggregate-leak test** counted four named tables. It is now
  `aggregateLeakFindings()` over every discovered table: what a tenant counts
  must not exceed what it owns, counted outside RLS. A meta-test feeds it a
  policy that names `org_id` and still lets every row through, which the
  structural check accepts.
- **The fixture's DELETE list** named nine tables. `loadFixture()` now deletes
  the two organisations and lets the foreign keys cascade, then sweeps every
  discovered tenant table. The sweep matters: seven tables carry `org_id` with
  no foreign key to `organizations` (`audit_log`, `baselines`,
  `metric_snapshots`, `notification_log`, `patterns`, `rootcause_log`,
  `sentiment_readings`), all inherited from Bob-New, and the cascade cannot
  reach them.
- **Test discovery was one level deep.** `package.json` runs
  `'tests/**/*.test.mjs'`, quoted so that node expands it: `sh` has no
  globstar and would expand an unquoted `**` as a single level, skipping the
  top. `ci-coverage` reads `tests/` recursively, so a test file in a
  subdirectory that no CI job names fails the build.

**Not in this package.** The `bob_app` grants are still listed by hand in
`20260902100300_roles_and_grants.sql` and nothing checks them. Two absence
checks in `slice0-schema` (no `autobotz_bindings` table or policy) still look
only in `public`, and pass trivially after a move. Both ride with Slice 2.

### Verified by sabotage

Each change below was made alone to the helpers, the tenancy suites run, and the
file restored. Only the named tests went red.

| Sabotage | Red |
|---|---|
| Discovery pinned back to `public` | the four structural probes in `bob`, the aggregate probe in `bob`, the move rehearsal |
| Discovery looking in `bob` while the tables are in `public` | the floor; the aggregate test, which finds no tenant-B rows |
| Policies read from `public` only | the open-policy probe in `bob` |
| Partitions dropped from projection discovery | the late-partition probe, in both schemas |
| Partitions dropped from tenant discovery | the partition-without-RLS probe, in both schemas |
| Projections found by `proj_` only | the unprefixed-projection probe, in both schemas |
| PUBLIC left out of the check | the PUBLIC probe, in both schemas |
| Feeder write not checked | the starved-feeder probe in both schemas, and the late-partition probe in `bob` |
| Aggregate check back to the four named tables | the aggregate probe, in both schemas |

For (f), with a probe at `tests/zz-sub/zz-probe.test.mjs` that no job names:
`ci-coverage` as on main stays green; on this branch it fails and names the
file. Node's glob finds 9 files for `tests/*.test.mjs` and 10 for
`tests/**/*.test.mjs`.

No job was renamed, so the four required status checks are unaffected.

**Counts.** The suite goes from 82 tests to 100: the floor, and the tenancy
meta-tests from 4 to 21. The `README.md` example carries the new number.

### Branch protection, read back on 2026-10-28

The branch API reports `enforcement_level: non_admins` on `main`, so an admin
can merge past the four checks. It read `everyone` on 2026-09-15. The ruling is
the four checks enforced for everyone, admins included. Closing it needs "Do
not allow bypassing the above settings" on the `main` rule, which only an admin
can set.

Read back again on 2026-10-29, after the BossTechnology account set it:
`enforcement_level: everyone`, with the same four required contexts. Closed.

---

## Slice 5 · Cooldown and escalation

### D-05 · Closed — 30-minute cooldown, two-hour escalation, a 300-second floor

Ruled in BOB-9 (27 Oct 2026). Migration Order step 6a added in BOB-7 the same
day. Not built yet: it ships with Slice 5.

- **Cooldown:** one system default of 1800 seconds, overridable per threshold.
  Not per metric: there is no alert volume to tune five numbers from (C-09).
- **Key:** the composite subject, `evaluation_state.subject_key`. One problem on
  four channels produces four alerts. Recognising them as one incident is
  correlation, which v1 does not do.
- **Escalation:** severity rises once (RS-04) after 7200 seconds sustained. It
  is severity, not routing.
- **Defaults, not authored-with-no-default.** A wrong cooldown is noise, not an
  irreversible act, so the BR-3 precedent does not apply.
- **Recovery has no cooldown.**
- **Floor:** a CHECK refuses a cooldown below 300 seconds. Below one base
  bucket (C-13), pg_cron re-evaluates the same sealed bucket and a shorter
  cooldown is inert, not aggressive.
- **Step 6a:** `cooldown_seconds` and `escalation_after_seconds` on
  `threshold_configs`, defaults 1800 and 7200, CHECK `>= 300`.

Structural, not configuration: the floor (changing it means changing C-13 and
rebuilding the projections) and the key (changing it means changing how breach
state is tracked). Everything else is soft.

**Inherited obligation (A-04, D-25).** The evaluator refuses to evaluate an open
bucket for a channel whose `lag_seconds` is NULL. The schema cannot enforce it.
The fixture already carries an undeclared channel to test against
(`supabase/tests/fixtures/roster.sql:36`).

### Checked against the schema at `aed52ba` — open before step 6a is written

1. **A column DEFAULT does not move existing thresholds.** With
   `DEFAULT 1800`, every threshold created before a change of default stores
   1800 literally, and is then indistinguishable from one a customer set to
   1800 on purpose. Changing the default in one line moves only new thresholds.
   The alternative is the D-25 shape: nullable, NULL inherits the system
   default, and the default lives in one place.
2. **The floor covers only the cooldown.** An `escalation_after_seconds` below
   300 is inert for the same reason.
3. **Two threshold models coexist.** `notification_rules`
   (`20260606120000_initial_schema.sql:209`) has its own `suppression_min`
   (default 15) and `escalation_min` (default 30) at lines 229-230, no floor,
   and feeds `alerts`, which carries `acknowledged_at` (line 265).
   `threshold_configs` (`20260729130000_v3_config_persistence.sql:43`) feeds
   `alert_log` (line 94). `bob_app` holds grants on both
   (`20260902100300_roles_and_grants.sql:75-80`). Step 6a adds to one and
   leaves the other's defaults standing.
4. **Sustained or unacknowledged.** BOB-9 asked "after how long
   unacknowledged"; the ruling says two hours sustained. Read as: escalation
   does not depend on acknowledgement, so Slice 5 needs no acknowledgement
   column. `alert_log` has none today.
5. **Recovery followed by a re-breach inside the cooldown.** The re-breach is
   suppressed, so the last visible event is a recovery while the subject is
   breached: the mirror of the case uncooled recovery exists to avoid. Not
   ruled: whether a recovery ends the subject's cooldown.
6. **Granularity until Phase C.** `threshold_configs` is
   `UNIQUE(org_id, metric_id)` (line 53), so "per threshold" means per metric
   per organisation. Voice and WhatsApp share a cooldown until scope columns
   land (F-05). `evaluation_state` does not exist yet; Slice 5 creates it.

---

## Slice 2 · The projection read contract, drafted

Slice 2 opens by publishing the read contract (BOB-6, BOB-7 ruling (d)) before
any migration. Draft 0.2 is `docs/contracts/projection-contract.md`. It is a
draft until Henry signs it on BOB-6; no migration is written against it before
then.

**What it fixes from the package.** The eight names (Migration Order step 14),
the `proj_response_time` columns verbatim, C-11 to C-15, the five feeder
obligations, and `org_id UUID` as the tenant key with RLS on every table and
every partition.

### F-20 · Handoff §3.3 is cited for the projection columns and is not in the package

The Migration Order replaces `sketch BYTEA` "in Handoff §3.3", which places the
projection column lists there. No package received so far (Slices 0 and 1, 1b,
1c) contains it. Seven of the eight column lists in the draft are therefore
proposals, marked **[PROPOSED]**, and so are two of the three provenance
column names: step 14 requires three and names none, and the Build Brief names
only `feeder_version`.

**Disposition:** open. Either §3.3 is produced and the draft is checked against
it, or the published contract replaces it and §3.3 is recorded as superseded.

### Two choices in the draft that bear on the guards

- **The watermark travels on the rows** (`source_watermark`), read back as its
  maximum. A watermark table written by `bob_feeder` would be a projection to
  the F-18 guard, and "exactly eight" would fail.
- **`hist_scale` is not pinned to 4.** The Migration Order stores it per row so
  rows at an older scale can be down-scaled before merging. A `CHECK
  (hist_scale = 4)` would make that impossible.

### Carried into the Slice 2 migrations

From ESTADO and F-18/F-19, each to be seen failing before it is trusted:
`bob_grant_projection()` and RLS on every partition; exactly eight projections,
read from the contract file rather than copied into the test; a test over the
`bob_app` grants replacing the hand list in `20260902100300`; the two
`autobotz_bindings` absence checks in `slice0-schema` widened past `public`.

---

## Slice 2 · The projection read contract, 0.3

Draft 0.3 replaces 0.2 in `docs/contracts/projection-contract.md`. It is still a
draft: Henry signs it on BOB-6, and no migration is written before then.
Federico closed everything on his side on 10 Nov ("Write 0.3. Nothing is left
on Federico's side for the contract"). Every item below was checked against the
BOB-6 thread, and against BOB-10, BOB-12 and BOB-13 where they rule, before it
went into the draft.

### F-20 · Closed — Handoff §3.3 arrived, and it governs with five supersessions

§3.3 is section 3.3, "The tables", of `BOb_Implementation_Handoff_v1_2.docx`. It
was in the document set the whole time and never reached this build. It was
attached to BOB-6 on 10 Nov as `BOb_Handoff_3_3_The_Tables.md` (16,183 bytes,
md5 `eb89363d41da5c8e9f11df8c905d7f3c`, checked on download).

It is not committed here: it is reference material under the `Documentation/`
rule. The contract cites it by name and hash.

**Ruling (10 Nov):** §3.3 is authoritative for the column lists, except where a
later decision supersedes it. The supersessions are named, so that no stale part
ships unmarked:

| # | Where | Change |
|---|---|---|
| S1 | `proj_response_time` | C-15's OTel exponential histogram and `n`, `sum_ms`, `min_ms`, `max_ms` replace `sketch BYTEA`. Draft 0.2 already carried them |
| S2 | `proj_channel_health` | `latency_p50_ms` and `latency_p95_ms` are a defect, contradicting §3.3's own boxed note. They are replaced by the same histogram shape |
| S3 | `proj_channel_health` | `health_pct` dropped. Channel status is derived at read time as the worst breaching component |
| S4 | four tables | Columns from later rulings: `identity_rung_at_interaction` (D-12); abstained (A-09 as Relevo numbers it) and classifier-down counts; conversation-grain count-and-sum (D-15); `hist_scale` and `hist_offset` |
| S5 | prose | `actor_type`'s member value is `'user'`, as the schema has always said |

§3.3's "all six" is a miscount; there are eight. Federico's post counts "four
supersessions plus this fifth", with `health_pct` as the fifth. The table above
lists the same changes without relying on that count.

Seven [PROPOSED] column lists and the [PROPOSED] provenance names
(`computed_at`, `source_watermark`) are gone. The provenance names are §3.3's.

### Rulings written into 0.3

From BOB-6 unless stated otherwise.

- **D-12 (4 Nov).** A linkage rewrites a sealed bucket, by rebuild and never
  by patch. **Sealed means complete, not immutable.** The rebuild window is
  bounded by the linked identity's earliest interaction and by retention. It
  runs in the background, and alerts already fired are not re-evaluated.
- **Henry's catch on D-12, accepted 10 Nov as a defect in the ruling.** A rebuild
  from current identity state cannot recover the rung as it was. 0.3 names a
  dated linkage history and a rebuild test with a linkage inside the window.
- **D-03 (10 Nov).** A metric attributes to the actor that produced the event it
  counts. `handled_count` and `event_count` stop overlapping. `proj_actor_metrics`
  and CF-12 are unblocked.
- **`hallucinations` applies to all four actor types (10 Nov).** This reverses
  the ASA-only ruling of 5 Nov on BOB-12. It is stored as `hallucinations` and
  displayed as "Unfounded claims". It renders absent until D-29's knowledge
  notes give it a ground truth.
- **A-07 as Relevo numbers it (10 Nov).** "Who was affected" is a drill-through
  named in the contract, `affected_members(frame, filter)`, and not per-member
  projection rows. Members come back as rows and anonymous traffic as an
  interaction count: interactions, not visitors. D47 stays as signed. Henry's
  correction stands: for members, the ref is `attributes['miembro.id']`, not
  `entity_id`.
- **0.2 §11 Q1, Q2, Q8, Q9** closed with §3.3 and the Data Model. **Q10** closed
  with D-03 and A-07.
- **Q3.** A response-time window closes on the first turn from the other side,
  and consecutive same-side turns move its start. It is measured in both
  directions and attributed to whoever responded. It lands in the closing
  turn's bucket. It is **never merged across `actor_type`**, and that is a test,
  not a sentence. A gap is a response time or an abandonment, never both. There
  are three ways to detect an abandonment: explicit, superseded and idle. The
  idle bound is per channel.
- **Q4.** Liveness comes from the instrumentation heartbeat, declared per channel
  through `channel_capabilities`. No instrumentation means *not configured*
  (D-14's third state), which is different from not observed.
- **Q5.** Event time. The lateness bound is the channel's declared lag (D-25).
  Past the seal, a late event is a rebuild trigger.
- **Q6.** Unmapped events are emitted to the bus, not stored. A ninth table is
  ruled out because the event has no `org_id`, so the count of eight survives.
- **Q7.** The feeder creates each partition idempotently, in the function that
  grants it and enables RLS. That closes F-18's remaining half by
  construction. Nothing drops a partition before Slice 5, and **until then
  retention is not enforced**, which the contract now says outright.
- **`health_pct` (10 Nov).** Dropped. The ruling ends composing standard
  components into a stored percentage. For an API-mediated channel, health is
  the health of our integration. How many display states there are is a
  Slice 7 question.
- **BOB-10 (4 and 10 Nov).** `channel_capabilities (org_id, channel_id,
  capability)` is presence only and configuration, not projection. A guard
  asserts that no code path maps a channel type to capabilities.
- **BOB-12 (D-15).** The conversation grain lands in the bucket the conversation
  closed in. Resolution is closed without escalation for v1, with closing
  sentiment beside it, never blended. Coherence is deferred.
- **BOB-13 (10 Nov).** `actor_external_refs (org_id, actor_id, ref)`, `(org_id,
  ref)` UNIQUE, covers all four actor types. Agent refs are namespaced by the
  discovered `source_key`. An unmapped identifier never becomes an actor. The
  customer's own record is the authority for links, and BOb never infers one.

### The two homes the round left to us

Federico's last post names two items as "ours, not the contract's". 0.3 places
both, as proposals.

- **The per-channel idle bound.** It goes in `channels.idle_bound_seconds INTEGER`,
  nullable, no default, `CHECK (> 0)`, beside `lag_seconds`, and is exposed
  through `v_feeder_channel_map`.
  - Not in `channel_capabilities`: a number there is the `enabled` column C-16
    refused.
  - The feeder already reads per-channel declarations from that view, so it
    still reads exactly two things from BOb.
  - What NULL does is open (contract §11 Q11).
- **The never-merge-across-`actor_type` guard.** It is a Slice 2 guard in contract
  §10.
  - Structural half: `actor_type` is `NOT NULL` and part of
    `proj_response_time`'s key.
  - Behavioural half: every view or function discovered as reading
    `proj_response_time` returns `user` and `human` rows as separate
    distributions.
  - Slice 2 has no reader, so the behavioural half must not pass over nothing
    (contract §11 Q16).

### Where 0.3 departs from 0.2, and why

- **Columns follow §3.3:**
  - `proj_sentiment` uses `source IN ('orga','meca')` and `state` `s0`–`s4`,
    not four sources and five labels;
  - `proj_metric_counts` is keyed by `metric_id`, not by the
    `interactions`/`duration` columns 0.2 proposed;
  - `proj_channel_health` loses `events_received`/`events_rejected`.
- **`sealed` is stored**, as §3.3 has it, with a guard that it never disagrees
  with `source_watermark`. 0.2 derived it. Open as contract §11 Q1.
- **`proj_detections` and `proj_deliveries` are event-grained** in §3.3, with
  `correlation_id` on the row. So the grain CHECK and "no correlation_id in any
  projection" now apply to six tables. Open as contract §11 Q2.
- **No foreign key from `org_id` to `organizations`**, as in §3.3. 0.2's proposed
  cascade is withdrawn, and the F-19 sweep covers the fixture.
- **The partition function is `SECURITY DEFINER`.** `bob_feeder` owns no parent
  and cannot execute `bob_grant_projection()` (revoked from PUBLIC in
  `20260902100300`), so Q7's one function has to run as the owner. Proposed.

### Found while writing it — open on BOB-6

Sixteen questions are in contract §11. None reopens a ruling. Each is a place
where two sources disagree, or a ruling leaves a choice the contract has to
make. The ones that change a column, or would make code wrong:

- FR-22's average duration has no source in §3.3 (Q3).
- D-03 and Q3 attribute an abandonment differently, and a queue abandonment
  has no table (Q4).
- None of the six capabilities declares health, so "not configured" cannot be
  read from `channel_capabilities` yet (Q9).
- `error_rate` and `uptime_pct` are stored ratios (Q10).
- The bus that Q6 emits to is Slice 8 (Q12).
- Nobody may create a ghost member's actor (Q13).

**Letters that collide.** Relevo's A-07 and A-09 are not A-07 (Data Model §5.3)
and A-09 (`actor_shifts.status`) in this file. The contract says which it means
each time.

---

## Slice 2 · The projection read contract, 0.4

Draft 0.4 replaces 0.3 in `docs/contracts/projection-contract.md`, on the same
branch and PR. It is still a draft: Henry signs it on BOB-6, and no migration is
written before then. Federico closed all sixteen of 0.3's §11 questions on
11 Nov, Q4 at 06:08 and the other fifteen at 06:49, and wrote "Nothing is left
on Federico's side for this contract. Write 0.4". Every item below was checked
against those two posts before it went into the draft.

**One property runs through five of the answers.** A projection stores counts,
sums and distributions. It never stores a figure derived from them. That is the
reasoning that dropped the t-digest, `health_pct` and stored percentiles, now
reaching columns nobody had checked against it.

### Identifiers · the A-07 / A-09 collision, resolved

Federico left the numbering to this side. The rule: **this file is the register
of A-numbers, and a number here is permanent.** A ruling made on Relevo under a
number the register already uses is entered at the next free number, and cited
by that number from then on. A-10 is taken (`actors` carries ASA instance
counts). A-11 and A-12 are unused here and on Relevo (searched 11 Nov).

### A-11 · "Who was affected" is a drill-through named in the contract

Called A-07 on BOB-6. Raised 4 Nov and ruled 10 Nov:

- `affected_members(frame, filter)` returns members as rows and anonymous
  traffic as an interaction count.
- It is a named interface in the contract, not per-member projection rows.

Refined 11 Nov (Q15):

- The filter selects by `metric_id` through the feeder's own event mapping,
  plus optionally `actor_type` and `detection_id`, never `event_name`.
- It is a third deliverable of 3.7.
- A test asserts that member count plus anonymous count equals the cell's count.

Contract §7.3.

### A-12 · Abstained is counted, and is never a sentiment state

Called A-09 on BOB-6 (§3.3 supersession note 3). Ruled 10 Nov as a count beside
the five states. Moved on 11 Nov (Q6) to a `metric_id` in `proj_metric_counts`,
with `classifier_down` beside it. Contract §6.1.

### Rulings written into 0.4

- **Q4 · abandonment attributes to the side that owed the next turn.**
  - D-03's wording ("the actor holding the interaction when the customer left")
    is superseded. It named a bystander. Q3's attribution stands.
  - `abandoned_in_queue` is a second `metric_id`, always `user`. A constraint
    and a test assert the degenerate actor.
- **Q1 · `sealed` is stored**, because `lag_seconds` can change and a derived flag
  would un-seal history retroactively.
  - The guard moves to write time.
  - The sealing rule now includes the channel's declared lag. 0.3's guard
    ignored it.
- **Q2 · event grain confirmed** for `proj_detections` and `proj_deliveries`.
  C-11 is about ownership, not presence. `correlation_id` on `proj_deliveries` is
  the Slice 8 chain join and is recorded as deliberate.
- **Q16 · accepted.** The behavioural half reports `todo`, printed and counted in
  CI. The floor is part of A-05b's definition of done and lands in the first
  route handler's commit.
- **Q3 · duration is a second `measure`** in the duration table, which is renamed
  `proj_durations`. FR-22 gets a distribution. The never-merge guard extends to
  `measure`.
- **Q6 · `abstained` and `classifier_down` are `metric_id`s**, always `user`.
  Their `session_count` is the true denominator D-17's acceptance example needs.
- **Q7 · `closing_count`** sits on `proj_sentiment` beside `reading_count`. It is
  stored per state as counts, never a sum, for ORGA only.
- **Q8 · `proj_actor_metrics`.**
  - (a) The rung stays in the key, paired with `actor_type` by a constraint.
    `actor_type` is denormalised onto the row for that.
  - (b) `handled_count` is dropped in favour of a reserved `metric_id`.
  - (c) `metric_id` takes a CHECK.
- **Q10 · numerator and denominator.**
  - `error_n`/`request_n` and `uptime_seconds`/`observed_seconds` replace
    `error_rate` and `uptime_pct`.
  - `proj_channel_health` stores no derived figure.
  - The guard's grep gains `_rate` and `_pct`.
- **Q5 · an abandonment lands at the conversation's last activity**, for all
  three detections.
  - It usually arrives behind the seal, which is the rebuild path.
  - Lag shorter than the idle bound means constant rebuilds. Federico asked for
    a CHECK or at least a declared relationship.
- **Q9 · four health capabilities:** `health_latency`, `health_errors`,
  `health_uptime`, `health_disconnects`. Liveness comes from `health_uptime`.
- **Q11 · with no idle bound, refuse the metric, not the channel.** No
  `abandoned` rows are written, partial ones included, and it renders not
  configured.
- **Q12 · unmapped events are counted and returned, never stored**, until the bus
  in Slice 8. A test asserts zero against the fixture, after an injected
  unmappable event is seen to make it non-zero.
- **Q13 · the never-create rule splits by actor type.**
  - Unmapped agent and ASA refs are emitted, never created.
  - An unmapped member ref is a ghost, created by a BOb-side reconciliation as
    `bob_app`, never by the feeder. A guard restricts that path to `user`.
  - Ghost creation is a linkage event and triggers the rebuild.
- **Q14 · identity refs.**
  - `actors.external_ref` is dropped in Slice 2.
  - ASA refs are namespaced by the platform on the deployment record.
  - There is no source registry yet.
  - A guard forbids namespace literals in code.

### Choices 0.4 makes that the rulings left open

- **Rung for non-member actors** (Q8a: "the exact DDL is yours"):
  - the value is `'not_applicable'`;
  - `CHECK ((actor_type = 'user') = (rung <> 'not_applicable'))`;
  - a composite foreign key `(actor_id, actor_type)` to `actors`, which needs
    `UNIQUE (id, actor_type)` there.
- **The reserved metric** (Q8b) is named `handled`.
- **The degenerate actors** (Q4, Q6) and **ORGA-only `closing_count`** (Q7) are
  table CHECKs, each with a test that sees it refuse a bad row. The rulings asked
  for a test, and Q8 for a constraint rather than a convention, so both are
  carried.
- **Lag versus idle bound** (Q5) is a declared relationship, not a CHECK.
  - A CHECK forcing `lag_seconds >= idle_bound_seconds` would delay evaluation of
    every open bucket on the channel by the idle bound. On WhatsApp that is
    hours.
  - Slice 2 reports channels where the lag is below the bound.
- **The ASA namespace source** (Q14b) is `actors.provider`, the existing ASA-only
  column, as the candidate.

### Open after 0.4 — on BOB-6

Five, in contract §11. None reopens a ruling.

- **O1:** sealing on a channel whose lag is NULL.
- **O2:** which `actor_type` `interaction_duration` rows carry.
- **O3:** whether Q11's refusal reaches `abandoned_in_queue`.
- **O4:** where the ghost reconciliation reads unmapped member refs from, given
  that the feeder returns only a count in Slice 2.
- **O5:** the unit of the `affected_members` count equality (interactions or
  events).

---

## P5 · The application layer, inputs

Federico asked on BZZ-3 (10 Nov) for the whole application layer: the
projection schema, the three roles and their grants, and the migration
mechanism. The inputs are `docs/p5-application-layer.md`. The decision is a
BzzzBX one, numbered **D62** in the BzzzBX register (18 Nov; D60, first
promised for it on BZZ-19, was signed the same day for another decision), and
is unsigned. Nothing below writes a migration.

Reading the Slice 0 grants against the roles that will hold them turned up two
defects. Both were found by reading the migration, not by running it.

### F-21 · The feeder cannot read `v_feeder_channel_map`

`20260902100300` creates the view `WITH (security_invoker = true)` and grants
`bob_feeder` SELECT on the view alone. With an invoker view, Postgres checks
the base tables against the caller's privileges, so a read as `bob_feeder` is
refused on `channels`. Granting `channels` would not help: its RLS policy needs
an `org_id` claim, and the feeder needs the map across every tenant before it
knows the `org_id`. No test reads the view as `bob_feeder`.

**Proposed** (inputs §3.3): recreate both feeder views as definer views owned by
the migration owner, exposing only their named columns. Add a guard that reads
them as `bob_feeder` over the two-tenant fixture and is refused on the base
tables. **Disposition:** open, for the Slice 2 migrations.

### F-22 · The tenant policy refuses the feeder's writes

Contract §2 puts `org_id = (auth.jwt() ->> 'org_id')::uuid` on every
projection and partition. `bob_feeder` is `NOBYPASSRLS` and sets no claim, so
`WITH CHECK` refuses every insert.

**Proposed** (inputs §3.3): the feeder writes one tenant per transaction and
sets that tenant's claim with `set_config(…, true)`. The policy and the
contract stay as they are.
- `BYPASSRLS` is rejected: it removes the protection from the role that writes
  the most rows.
- A permissive policy for `bob_feeder` is rejected: it is what the tenancy
  suite's open-policy probe exists to catch.

A guard asserts that, holding tenant A's claim, a tenant B row is refused.
**Disposition:** open, for the Slice 2 migrations.

---

## Slice 2 · The projection read contract, 0.5

Draft 0.5 replaces 0.4 in `docs/contracts/projection-contract.md`. It is still
a draft: Henry signs it on BOB-6, and no migration is written before then.
Federico ruled O1 to O5 on 12 Nov (08:23), accepted the A-11/A-12 numbering and
the five choices 0.4 made, and asked for two things: §7.2 split into its two
routes, and the shape of the D-25 cut. Every item below was checked against that
post and against BOB-14's of 12 Nov (08:17).

### Rulings written into 0.5

- **O1 · NULL lag never seals.** Rows are still written and rendered; only
  sealing and evaluation stop. The channel is surfaced as "lag not declared",
  and Slice 2 reports a count of channels with NULL lag. Contract §4, §5.
- **O2 · `interaction_duration` is always `user`.** A conversation's length
  belongs to the conversation. Per-actor split would need a sum across
  `actor_type`, which the never-merge rule forbids. Third degenerate actor: a
  CHECK on `proj_durations` and a test. Per-actor held time, if wanted, is a new
  `measure`. Contract §6.3.
- **O3 · Q11's refusal does not reach `abandoned_in_queue`.** Queue abandonment
  is an explicit event and never reads the idle bound. Caveat: on Febor voice it
  is theory until the call-label problem resolves. Contract §9.2.
- **O4 · two routes, and the collision was in the ruling.** An unmapped event
  has no `org_id` (Q12 unchanged). An unresolved actor ref has one. The ghost
  reconciliation does its own windowed discovery as `bob_app`: no new table, no
  change to the feeder's grants, no dependence on the Slice 8 bus. Contract §7.2.
- **O5 · interactions on both sides.** The panel's "47 members" is distinct
  members, deliberately a different number from the one the test balances.
  Contract §7.3.
- **Accepted, no longer proposals:** `'not_applicable'` with the composite
  foreign key, `handled`, the table CHECKs for the degenerate actors and
  ORGA-only `closing_count`, lag versus idle bound as a declared relationship,
  `actors.provider` as the ASA namespace.

### Proposed in 0.5

- **§4.1 · the channel-lag section.** Voice at Febor is ~5–10 min end to end
  (1.5–6 min delivery and ~3.5 min Whisper, measured; the provider round trip,
  ~5 s median, is estimated and does not matter). It misses the 30-second
  watermark and the five-minute bucket with or without a provider. A voice
  channel's lag must cover the slowest leg behind any fact the eight tables
  read from it. Lag is declared from the measured tail, not the median.
- **§4.1 · the D-25 cut.** The cut is the seal. A customer turn still unlabelled
  when its bucket seals is counted as a new `metric_id`, `label_missing`
  (degenerate `user`). A label arriving after the cut is a late event and a
  rebuild. At seal, every customer turn is in exactly one of the five states,
  `abstained`, `classifier_down` or `label_missing`, and a guard asserts it.
  Three choices in it are open as C1–C3.
- **§7.3a · `member_refs_seen(frame)`.** What the reconciliation asks the truth
  store, as its own named interface. Open as O6 against `affected_members` with
  no filter.
- **§8.6 · two counts, not one.** The interim feeder returns unmapped events and
  unresolved agent and ASA refs separately. Unresolved member refs are in
  neither.

### Open after 0.5 — on BOB-6, as posted

- **C1:** where the cut sits (seal / second declaration / constant).
- **C2:** `label_missing` or folded into `classifier_down`.
- **C3:** a label after the cut rebuilds, or stays a failure.
- **O6:** `member_refs_seen` as its own interface, or `affected_members`
  without a filter.

### Ruled on 13 Nov — written into 0.5

Federico ruled all four on BOB-6 (13 Nov, 21:26) and accepted the two-count
proposal with one condition. He treated the 12 Nov 15:02 and 13 Nov 05:18 posts
as one round (same text). (a) on all four; where his reasons differ from the
draft's, his are the ones recorded, since the reason is what carries into the
next decision. The draft's own reasons are kept where they still hold.

- **C1 · the cut is the seal.** The draft argued "no new setting". The stronger
  reason: a per-channel `label_cutoff_seconds` makes a bucket complete for
  counts and incomplete for labels at once, so "sealed" means two things and
  every consumer must know which (two sources of truth about one fact, the
  defect `actors.external_ref` was dropped to avoid). It would also be two
  authored numbers per channel that must agree, with nothing asserting it. A
  channel whose labels need longer gets a longer declared lag. Cost, accepted:
  a classifier slower than the lag yields `label_missing` systematically until
  the lag is raised, a configuration error that shows in a product figure.
  (c) stays out on the idle-bound precedent. Contract §4.1.
- **C2 · `label_missing` is its own `metric_id`.** It follows from the 5 Nov
  finding that split `classifier_down` from `abstained`, one rung further out.
  Folding it into `classifier_down` asserts a cause nobody observed (the
  classifier, the drone, the relay, the merge step, or a link between them).
  The three absences have three owners: `abstained` tuning, `classifier_down`
  operations, `label_missing` plumbing. Contract §4.1, §6.1.
- **C3 · a label after the cut triggers a rebuild.** D-12's bounded rebuild
  already exists; (b) would store an arrival timestamp on every label and make
  the first reading final, so a classifier recovering from an outage would
  never repair its history. Alerts already fired stay, made a rule: un-firing
  is worse. Consequence stated: an alert can cite 12% while the panel reads 9%.
  The data to explain it exists (`computed_at` past the seal,
  `source_watermark`); no schema change. **Whether Slice 7 renders "this bucket
  was rebuilt after it sealed" is not decided here: it is one more input to
  D-33, which stays open.** Contract §4.1, §11.
- **O6 · `member_refs_seen(frame)`, its own interface.** The draft framed it as
  a fourth deliverable against reuse. The deciding factor is what
  `affected_members` is for: it sits on the reveal path (A-11/A-12, ID-04
  audit), and the reconciliation is an unattended scheduled job as `bob_app`.
  Not the same door; the narrow interface exposes less. Also: reuse would
  couple the two, and "no filter" does not scale from Febor's 482 members to
  eighty thousand. Cost: a fourth deliverable on 3.7. Contract §7.3a, §7.5.
- **Two counts until the bus · accepted, with an end condition.** O4 arriving
  at its consequence: the two routes are different failures with different
  owners, and one count re-merges them (the same objection as BOB-13's
  `pbx:h:…` against `pbx:42`). The condition: an interim shape must carry what
  changes when it ends, or it is correct-when-written. Written into §8.6: the
  interim ends when the Slice 8 bus accepts events from the feeder (X-10). In
  one change, under a new contract version, the feeder stops returning the
  counts and emits one event per failure (never both at once); the routes are
  two event kinds on the bus (shapes proposed); the §10 route guard is
  rewritten against the bus and seen failing first; the §11 interim row goes.
  Unchanged: member refs, the reconciliation, nothing stored, eight
  projections. Contract §8.6, §11.

`[PROPOSED]` markers removed for these: the cut's shape and the
`label_missing` name (§4.1), `member_refs_seen` (§7.2, §7.3a), the two counts
(§8.6). §10's "if C1–C3 stand" is gone. Markers that no ruling touched stay.

### Open after 0.5 — on BOB-6

- Nothing on Federico's side for 0.5.
- D-33 gains an input (C3); it stays open by design.
- Henry signs 0.5 on BOB-6. No migration before that.

## Slice 2 · The projection read contract, 0.5.1

Henry's review before signing (18 Nov). Read against the chain on `main`
(`roles_and_grants`, `actors`) and the 0.5 text. No ruling changes. Four
`[PROPOSED]` choices that no ruling touched each had a gap; they are tightened
and stay `[PROPOSED]`, tagged H1–H4, until the signature. The other four
markers (partition name, `latency_` prefix, the bus event shapes, the linkage
history table) stand as written.

- **H1 · the partition function refuses anything else (§3, §10).** It is
  `SECURITY DEFINER` and `bob_feeder` can call it. "Takes a parent from the
  eight and a month" said what it is for, not what it rejects: as written, any
  partitioned table could be handed to it and get a partition with the
  definer's grants. It now checks the parent by OID against the eight in `bob`,
  and the month as the first day of a UTC month, and raises otherwise. New
  guard, seen failing first.
- **H2 · "the measured tail" is p99 over seven days (§4.1).** Without a
  percentile, a window and an owner the rule could not be checked. The operator
  measures event time to arrival on the box; the figure, window and date are
  written beside `lag_seconds`. No measurement means no declared lag, and O1
  applies: an estimate is not a measurement.
- **H3 · the ghost window trails and overlaps (§7.2).** "Starts where the last
  run ended" needed a cursor, which "no new table" rules out, and a window
  starting exactly at the previous end misses a late member ref (voice, ~10
  min). Now each run covers `interval + L` (L = the tenant's largest declared
  lag); ghost creation is idempotent, so the overlap is free. A slower sweep
  over retention covers missed runs, raised lags and first runs. Its schedule
  and cost are open for 3.7 (§11); they do not block the signature.
- **H4 · `valid_to` is derived (§7.4).** `v_feeder_actor_map` listed
  `valid_to`; §9.4's `actor_ref_history` has `valid_from` only. The view derives
  it as the next `valid_from` of the same ref, NULL for the current row and for
  agent and ASA refs.

Also corrected here: the P5 section above said the decision "takes the next
free number"; it is D62.

### Open after 0.5.1

- H3's sweep: schedule and ClickHouse cost, for 3.7 on BOB-6.
- D-33 as after 0.5.
- Henry signs 0.5.1 on BOB-6. No migration before that.

---

## Slice 2 · The projection schema, built

Built against contract 0.5.1 as signed by Henry on Relevo task 6 (18 Nov),
branch `slice-2-projection-schema`. This is the first of two pull requests:
the schema, the partition function, the actor refs, the feeder views and every
§10 guard that needs no feeder. The reference feeder and the guards that need
rows it writes come in the second.

Three migrations:

- `20261118100000_bob_schema.sql`: the 27 tables and 2 views move from
  `public` to `bob`.
- `20261118100100_actor_refs_and_feeder_views.sql`: §9.2, §9.3, §9.4, §7.4,
  and the fix for F-21.
- `20261118100200_projections.sql`: the eight tables of §6 and
  `bob.proj_ensure_partition()` with H1's checks.

### Choices the contract left to the build

- **The functions stay in `public`.** GoTrue calls the access-token hook at the
  address in `config.toml`, and the suite and the application call the rest by
  name. Each function that reads a table gets `search_path = bob, public`. The
  two whose bodies named `public.users` (`handle_new_auth_user`,
  `custom_access_token_hook`) are recreated naming `bob.users`. The six
  availability functions had no pinned `search_path` and now have one.
- **Who reaches `bob`.** USAGE goes to the three roles, `authenticated` and
  `supabase_auth_admin`. `anon` and `service_role` get none (P5 inputs §3.2,
  §3.4). The table grants Supabase's defaults gave them in `public` are
  revoked on the moved tables, so a later USAGE grant cannot bring them back.
- **The tables are named in the move, and discovered in the guard.** A
  migration records what it did. The guard asserts that nothing is left in
  `public`.
- **`actor_ref_history` is append-only by trigger, not by grant.** Contract
  §10 asserts that `bob_app` holds SELECT, INSERT, UPDATE and DELETE on every
  non-projection. P5's matrix (proposed) withholds UPDATE and DELETE on the
  history instead. The contract wins over P5 where they differ, so the grant
  is uniform and a trigger refuses UPDATE, and any DELETE that is not a cascade
  from the organisation or the actor. The trigger also refuses a non-`user`
  actor (§9.4: members only). It binds every role, the owner included, which
  a grant does not.
- **`authenticated` gets on `actor_external_refs` and `actor_ref_history` what
  it has on every other configuration table.** Whether user reads go through
  PostgREST at all is A-05b's choice.
- **`v_feeder_actor_map` gives agent and ASA refs the rung `'not_applicable'`**,
  the value the feeder writes for them (§6.6 (a)). The feeder then holds no
  rule of its own about which actor types have a rung.
- **The partition function takes `(regclass, date)`.** A `date` has no zone,
  and the bounds are midnight UTC. A `timestamptz` does not resolve to it,
  because the cast to `date` is not implicit.
- **The partition name is `<parent>_yYYYYmMM`** (§3, `[PROPOSED]`).

### F-21 · Closed

Both feeder views are definer views (`security_invoker = false`), owned by the
migration owner. They expose their named columns and grant SELECT to
`bob_feeder` alone. Read as `bob_feeder`, both return rows from both fixture
tenants, and every other table and view in `bob` refuses it.

One more thing turned up: a definer view in `public` would have carried
Supabase's default `anon` and `service_role` grants. That would have handed the
cross-tenant channel map to the API's anonymous role. The grants are revoked
explicitly. A guard asserts that no role gains cross-tenant reach through
either view unless it could already read the tables behind it.

### F-22 · Closed in the schema; exercised by the feeder in the second PR

The policy is unchanged. As `bob_feeder`, holding tenant A's claim, a tenant A
row is accepted and a tenant B row is refused. With no claim, every write is
refused. A direct write to the partition is held to the same claim, because
the partition function gives every month its own policy.

### F-23 · The grain CHECK rounded — CLOSED in 0.5.2

§3 writes the CHECK as `extract(epoch FROM bucket_start)::bigint % 300 = 0`.
`extract` returns `numeric`, and the cast rounds. So `14:05:00.4` passes, and
becomes a second bucket next to `14:05:00` under the same primary key. The
migration takes the remainder of the exact epoch,
`extract(epoch FROM bucket_start) % 300 = 0`, which refuses it. On whole
seconds it accepts exactly what the contract's form accepts. A guard inserts
the fraction, and goes red against the contract's form (table below).
**Disposition:** accepted by Henry on 18 Nov and written into contract 0.5.2
§3.

### F-24 · §6.7 and §6.8 cannot be created as written — CLOSED in 0.5.2

`proj_detections` keys on `(org_id, detection_id)` and partitions by
`detected_at`. `proj_deliveries` keys on `(org_id, attempt_id)` and partitions
by `attempted_at`. Postgres requires the partition key in every primary key and
unique constraint of a partitioned table, so neither DDL runs. The options:

- **(a), built here, and accepted by Henry on 18 Nov.** Add the partition column to the
  key: `(org_id, detection_id, detected_at)` and
  `(org_id, attempt_id, attempted_at)`. Uniqueness then holds within a month,
  and a feeder that upserts on event time sees no difference.
- **(b)** Do not partition the two. That contradicts §3: all eight are
  partitioned, and retention is by partition.
- **(c)** Partition them with no primary key, and leave uniqueness to the
  feeder.

Henry accepted (a) with a condition, written into 0.5.2 as §8.7. An id's event
time never changes. If it did, (a) would hold two rows for one id. A guard
checks it (see "0.5.2" below).

### Found by the guards

- **`bob_app` held nothing on six tables inherited from Bob-New**:
  `baselines`, `interactions`, `metric_snapshots`, `patterns`,
  `rootcause_log` and `sentiment_readings`. The hand list in `20260902100300`
  had missed them since Slice 0. The discovered guard found them, and they are
  granted. The hand list stays in its migration, which is append-only, and the
  guard replaces it as the check.

### Verified by sabotage

Each defect below was applied alone to the database, these four files were run
(`slice2-schema`, `slice0-schema`, `tenancy`, `tenancy-meta`), and the defect
was undone. The red column lists what failed. No row came back with nothing red.

| Sabotage | Red |
|---|---|
| H1's two checks removed from the partition function | all five refusals: a ninth parent in `bob`, a same-named table in `public`, a configuration table, mid-month, last day of the month |
| The function skips `bob_grant_projection()` | run twice: one partition, granted, with RLS; a month of every projection passes PR-4; the `bob_app` grants |
| The function skips RLS and the policy | run twice; a month of every projection; a direct write to the partition is held to the claim |
| A projection renamed (a ninth name, one of the eight missing) | exactly eight, and every test that names that table |
| A table left in `public` | nothing BOb owns is left in `public` |
| `bob_app` loses DELETE on a configuration table | the `bob_app` grants |
| `bob_app` gains INSERT on a projection | the `bob_app` grants; PR-4 on the partitions; the tenancy suite's PR-4 test |
| The grain CHECK dropped | the grain CHECK is present; an off-boundary bucket is refused |
| The grain CHECK in the contract's `::bigint` form (F-23) | an off-boundary bucket is refused (the fraction) |
| A derived column, `error_rate` | no derived figures |
| `feeder_version` made nullable | provenance |
| `sealed` dropped | sealed is stored |
| A `tenant_slug` column | tenant key |
| `measure` taken out of the `proj_durations` key | never merged, structural |
| A view that reads `proj_durations` | never merged, behavioural: no longer `todo`, red until it is written |
| The degenerate-actor CHECK dropped | the four user-only metrics |
| The `interaction_duration` CHECK dropped | `interaction_duration` is user only (O2) |
| The closing-is-ORGA CHECK dropped | closing is ORGA |
| The rung-pairs CHECK dropped | rung pairs with type |
| The composite actor foreign key dropped | rung pairs with type (the type that differs from the actor's) |
| F-21 as found: the channel map back to an invoker view | as `bob_feeder`, both views return rows |
| A definer view granted to `authenticated` | no role but `bob_feeder` gains reach through the views |
| `bob_feeder` granted SELECT on `channels` | as `bob_feeder`, every other table refuses |
| F-22's rejected fix: a permissive policy for `bob_feeder` | tenant B refused under A's claim; no claim, refused |
| The history trigger disabled | the history is append-only, and members only |
| `valid_to` returned as NULL | the actor map derives `valid_to` (H4) |
| `autobotz_bindings` recreated in `bob` | pre-rename absence, now over every schema |

The two file guards, no namespace literal and no capability from channel type,
carry their own probes in the test file. Each probe shape must be reported,
and a source-key-built ref must not be.

### Not in this pull request

- **The reference feeder**, with the guards that need rows it writes:
  - sealed at write time;
  - every turn accounted at seal;
  - lag not declared, and the count of such channels;
  - unmapped is counted, by route (the two counts);
  - the ghost path through a `member_refs_seen` stand-in;
  - rebuild with linkage.
- **`affected_members` count equality.** It runs against 3.7's endpoint and
  waits for it.
- **`channel_capabilities` (§9.1) is not in the chain.** The guard against
  deriving capabilities from `channel_type` therefore has nothing in the
  schema to read yet. It reads every tracked file, with a probe, and will
  read the table's views and functions once they exist.
- **Where the p99 measurement of H2 is written** beside `lag_seconds` is not
  decided: a column or the operator's record. Nothing is added to the schema
  for it here.
- **The contract's status line** read "not published, not signed". 0.5.2
  corrects it.

**Counts.** The suite goes from 100 tests to 140: 139 pass and 1 is `todo`.
The `todo` is the behavioural half of the never-merge guard, as §10 requires.



## Slice 2 · The projection read contract, 0.5.2

Henry accepted both build findings from Slice 2's first pull request on 18 Nov
("Sí, acepto ambos"), relayed from the session he drives. 0.5.2 writes them
into the contract, in the same change as the migrations that already follow
them. No ruling changes.

- **F-24 → §6.7, §6.8.** The keys become `(org_id, detection_id, detected_at)`
  and `(org_id, attempt_id, attempted_at)`.
- **F-24's condition → §8.7, new.** For one id, the event time never changes.
  The feeder and 3.7 both owe it. A correction to an event's time is a new id.
- **F-23 → §3.** The grain CHECK is `extract(epoch FROM bucket_start) % 300 = 0`,
  with no cast.
- **§10 gains one row, and one row is extended.**
  - Event time is immutable (new).
  - Grain names the 14:00:00.4 case.
- **The status line** says what is true: 0.5.1 is signed, and 0.5.2 carries the
  two accepted corrections.

### The event-time guard, seen failing first

`eventTimeFindings()` in `tests/slice2-schema.test.mjs` groups each
event-grained projection by `(org_id, <id>)` and reports any group with more
than one time. The tables and their id columns are found from the primary key:
the key's columns, minus `org_id` and minus the partition column. They are not
listed.

| Sabotage | Red |
|---|---|
| The finding groups by the whole key, time included, so a second time is a second group | an id written with two times is reported, for both tables |
| The finding reads only `proj_detections` | the same test, for `proj_deliveries` |

The grain test now inserts 14:00:00.4 as well as 14:05:00.4. Under 0.5.1's
`::bigint` form 14:00:00.4 is accepted, and the test goes red on it. Under
0.5.2's form both are refused.

**Counts.** 140 → 142: 141 pass and 1 is `todo`.

### For 3.7

The keys, and the condition that comes with them, are what 3.7 implements
against. A draft note to Federico on Relevo task 6 is prepared for Henry, and
is not posted.

## Slice 2 · The reference feeder, built

The second pull request of Slice 2, against contract 0.5.2. It adds the
reference feeder (`feeder/reference-feeder.mjs`), an in-memory stand-in for the
truth store (`feeder/memory-truth-store.mjs`), the ghost reconciliation
(`reconciliation/ghosts.mjs`), one migration, and the §10 guards that need rows
the feeder wrote (`tests/slice2-feeder.test.mjs`).

What the reference feeder covers:
- §8's obligations over customer and business turns, ORGA labels, closes,
  detections and delivery attempts. It fills `proj_metric_counts`,
  `proj_sentiment`, `proj_actor_metrics`, `proj_detections` and
  `proj_deliveries`.
- It writes no `proj_durations`, `proj_channel_health` or `proj_rum_signals`
  rows. The fixture models no instrumentation for them, and the feeder writes
  no zeros it did not observe (§5).

How it works:
- One tenant per transaction, under that tenant's claim (F-22).
- Partitions through `bob.proj_ensure_partition`.
- Delete-and-refill of a five-minute-aligned window, so one code path serves
  the run, the replay and the rebuild (§8.5).
- `sealed` by the rule of §4; `label_missing` only at seal and only on
  channels declaring `orga_conversation` (§4.1).
- The two counts of §8.6 returned apart.
- §8.7 checked before the window is cleared, against everything stored for the
  tenant.

### F-25 · The feeder cannot see `orga_conversation` — CLOSED in 0.5.3

§4.1 writes `label_missing` only on a channel that declares `orga_conversation`
(§9.1). §7.4 gives the feeder exactly two views, and neither carries
capabilities. `channel_capabilities` was not in the migration chain at all.
Henry chose option (a), and the contract goes to 0.5.3 ("Opción (a), 0.5.3"):
- `bob.channel_capabilities` per §9.1, with RLS. SIUD goes to `bob_app` and
  `authenticated`.
- `v_feeder_channel_map` gains one column, `capabilities TEXT[]`. The column
  is the channel's capabilities, sorted. Still two views, still a definer view
  readable by `bob_feeder` alone (F-21).
- `tests/slice2-schema.test.mjs` asserts the new column list.

The other options put to Henry:
- (b) write `label_missing` everywhere and filter at read time. That writes a
  "zero" where §5 says "not configured".
- (c) defer the label cut.

§7.4 and §9.1 change in 0.5.3, in this pull request (the section below).

### F-26 · `bob_app` cannot name its tenant — accepted as a finding

The reconciliation runs as `bob_app` (§7.2), and needs the tenant's slug for
the `member_refs_seen` frame (§7.3a). `organizations` is readable under RLS by
`authenticated` and `supabase_auth_admin` only, so `bob_app` can neither list
tenants nor read a slug. That is right for a tenant-scoped credential.
- What was built: the reconciliation's scheduler hands it
  `(org_id, tenant_slug)`. It reads `channels` itself, under the claim.
- No grant was widened. Henry agreed that the reconciliation receives its
  list of `org_id`s from whoever schedules it.
- Who runs the scheduler, and from where it reads the tenant list, is a P5
  (D62) question.

### The declaration report

`bob.v_channel_declaration_gaps` is an invoker view, so each tenant sees its
own channels. It lists channels whose lag is not declared (O1: never sealed,
never evaluated) and channels whose lag is below their idle bound (§9.2). It
reports them and refuses nothing.

### Choices the contract left to the build

- **Conversation context.** A window that cuts through a conversation still
  needs the conversation's last ORGA state and its actors. The feeder reads
  24 hours before the window, and up to the watermark for labels that arrive
  after their turn. It keeps only the rows inside the window.
  - A conversation longer than 24 hours is the reference feeder's limit.
    3.7 keeps conversation state in the truth store.
- **The rung of a member** is taken at the member's turn, from the linkage
  history as of event time. The actor is the one the ref points to now
  (§6.6, D-12).
- **`handled`** is one per actor per interaction, at the close's bucket.
- **Ghost display ids** are `GH-` and twelve hex digits of a hash of
  `(org_id, ref)`. They are stable for a ref and carry nothing about the
  person.
- **Ghost creation and linkage return the window to rebuild**, aligned to five
  minutes, starting at the ref's first `valid_from`.
- **§8.7 is stricter than "reported".** The feeder refuses the run for that
  tenant, and the transaction rolls back.

### Verified by sabotage

Each case was applied to the feeder, to the reconciliation or to the database.
Then `tests/slice2-feeder.test.mjs` was run, and the change was undone.

| Sabotage | Red |
|---|---|
| Sealing ignores the declared lag | every bucketed row is sealed exactly when its channel lag and watermark say (**first run: nothing red**, see below) |
| NULL lag seals (O1 dropped) | the website writes rows and none of them is sealed |
| `label_missing` written before the seal | `label_missing` exists only at seal |
| An unlabelled turn is not counted as `label_missing` | the accounting adds up; the withheld label lands in `label_missing` |
| Label accounting written on every channel | no label accounting on a channel that does not expect labels (**first run: nothing red**, see below); `label_missing` on a channel with `orga_conversation`, never on one without |
| No label accounting even with `orga_conversation` | the accounting adds up; `label_missing` only at seal; `label_missing` on a channel with `orga_conversation`, never on one without; the withheld label |
| The two counts summed into one | an unmappable event moves route A only |
| An unresolved member ref counted in route B | zero against the fixture; the three injections |
| The rung taken from the current mapping, not event time | the rung stays as it was at event time |
| §8.7 check removed | an id that comes back with another time is refused |
| §8.7 check after the window delete | the same test: a rebuild could move an id inside its own window |
| F-22: every tenant written under the first tenant's claim | every insert runs under the claim of the tenant it writes, and the rest of the file |
| The watermark stamped as the time of the run | sealed at write time; provenance; replay; render identical |
| A replay inserts without clearing its window | replay; the injections; the late label; the linkage rebuild |
| A ghost created at rung `identified` | member refs only, all at rung ghost, never a non-user actor |
| The reconciliation creates a non-user actor | the same test, and the rest of the ghost path |
| The trailing window ignores the declared lag (H3) | the window trails by interval plus the largest declared lag |
| The declaration report drops undeclared lag | the declaration report names the channel, per tenant |

**Two guards were blind on their first run, and were rewritten.**
- *Sealed at write time* compared each row to the feeder's own `isSealed()`.
  It asked the feeder whether the feeder was right, so it passed any rule the
  feeder chose. It now writes §4's rule again in SQL.
- *`label_missing` only where labels are expected* looked at `label_missing`
  rows only. With the sabotage, voice got zero-valued `abstained` and
  `classifier_down` rows, and its one bucket was unsealed. The guard now
  refuses any label accounting, including orga sentiment, on a channel
  without `orga_conversation`.

### Found by the guards

- **The capability-from-type guard** (Relevo task 10) flagged this pull
  request's own migration. The comment on `channel_capabilities` named
  `channel_type` ("never mapped from channel_type"). The guard reads tracked
  files only, so it saw the migration once it was committed, and CI went red.
  The comment was reworded. A guard that matches on words cannot tell a
  derivation from a sentence that forbids one, and that is the trade it makes
  on purpose: a human looks.

### F-22, exercised

The feeder writes tenants A and B in separate transactions. A wrapper on its
connection asserts that every `INSERT` carries the `org_id` of the claim set in
that transaction. A run under one claim for both tenants is refused by RLS,
and the guard goes red.

### Not in this pull request

- The bus emission of the two counts (§8.6's end condition, Slice 8).
- The sweep's schedule, and its cost on ClickHouse (H3, for 3.7).
- `proj_durations`, `proj_channel_health` and `proj_rum_signals` rows: no
  fixture instrumentation.

**Counts.** 142 → 167: 166 pass and 1 is `todo`.

## Slice 2 · The projection read contract, 0.5.3

Henry chose option (a) for F-25 ("Opción (a), 0.5.3"), relayed from the
session he drives. 0.5.3 writes it into the contract, in the same change as the
migration that already follows it. No ruling changes.

- **F-25 → §7.4.** `v_feeder_channel_map` gains `capabilities TEXT[]`. It holds
  the channel's capabilities, sorted, and is empty when the channel declares
  none. The feeder still reads two views.
- **F-25 → §9.1.** `channel_capabilities` is created in Slice 2. `bob_app`
  writes it, under RLS by `org_id`.
- **§10.** The accounting row names both sides of the capability.

### The capability guard, seen failing on both sides

The fixture gains t9: an unlabelled customer turn on voice at 14:02. Voice
declares no `orga_conversation`, and its 900 s lag seals the 14:00 bucket at
14:20. Only the capability can keep `label_missing` out of it. On the other
side, t4 is unlabelled on WhatsApp, in a sealed bucket.

| Sabotage | Red |
|---|---|
| The feeder ignores the capability | `label_missing` on a channel with `orga_conversation`, never on one without (voice writes) |
| The feeder looks for a capability no channel declares | the same test (WhatsApp does not write), and the accounting guards |

**Counts.** 167: 166 pass and 1 is `todo`.

### For 3.7

The new column of `v_feeder_channel_map` is what 3.7 reads to know where
`label_missing` is written. A draft note to Federico on Relevo task 6 is
prepared for Henry, and is not posted.

## P5 · The role guards, built

The three guards of P5 §6.3 that Slice 2 did not build, and the two guards that
the answer to objection 3 (P5 §8) proposes. No migration and no contract change.
- `tests/p5-roles.test.mjs`: three roles and no more, `bob_ai_ro` reads views
  only, no egress, and the tests of the box check.
- `scripts/box-checks.mjs`: the queries. Shared by the suite and the box.
- `scripts/box-check.mjs`: the read-only check a customer box runs after its
  migration step (P5 §6.2).
- `feeder/reference-feeder.mjs`: the `boxTenant` option. Its guard is in
  `tests/slice2-feeder.test.mjs`.

### What each guard asserts

- **Three roles, no more.** Every role that holds anything in `bob` is found
  from the catalog: ownership, grants on the schema, relations, columns,
  sequences and functions, default privileges, and membership. Membership
  counts with or without INHERIT, because a member can SET ROLE. Leaving out
  `pg_*` and Supabase's own roles, what is found must be exactly `bob_app`,
  `bob_feeder` and `bob_ai_ro`. Equal, not a subset, so finding nothing is red.
  - The check covers NOLOGIN roles too. In the repository the three are
    NOLOGIN, so a check restricted to LOGIN roles would read an empty set. A
    LOGIN role is held to the same rule.
  - The three are NOSUPERUSER, NOBYPASSRLS, NOCREATEDB and NOCREATEROLE
    (§3.2), and none is a member of any other role.
  - Supabase's roles are a fixed list. It fails closed: a role missing from it
    is reported, never passed.
- **`bob_ai_ro` reads views only.** As `bob_ai_ro`, every base table and
  partition refuses SELECT and UPDATE, in every schema that is not a catalog.
  - The set of tables is checked first against every `org_id` table and the
    tenancy floor.
  - Writes on other columns, and INSERT, DELETE and TRUNCATE, are read from the
    catalog.
  - No `v_ai_*` view exists yet. The guard asserts that what `bob_ai_ro` can
    read equals the `v_ai_*` views. Today that set is empty, and with no views
    the role reads nothing at all, which is checked rather than assumed. When
    a view appears, it must be readable.
- **No egress.** Over the functions of `pg_net` and `http`, found by their
  extension dependency wherever they are installed: none of the three holds
  EXECUTE, PUBLIC included.
  - A second test installs both in a transaction that rolls back, `http` in
    an unexpected schema, and asserts that discovery finds both.
- **One organization per box.** `organizations` has exactly one row, and its
  `slug` is the box's `bzzz.tenant`.
  - Where it lives: in `scripts/box-check.mjs`, not in the suite, because the
    fixture holds two tenants on purpose.
  - P5 §6.2 already names "a read-only check against the box" after the
    migration step, as the migration owner, the one credential that can read
    `organizations` across RLS. The script runs in one `READ ONLY`
    transaction, and it also runs the two role guards that need no fixture.
  - The suite tests the check: it refuses the fixture, passes with one
    organization whose slug matches, and refuses a wrong slug, none, or no
    tenant given.
- **The feeder sends a foreign tenant to route A.** Run with `boxTenant`, every
  event of another `bzzz.tenant` is counted in route A and never mapped. That
  holds even when BOb holds a channel for that tenant. The box tenant's rows
  are identical to a run for it alone.
  - A run without `boxTenant` must write tenant B, so the test cannot pass
    against a fixture with nothing to refuse.

### F-27 · `pg_net` and `http` are executable by PUBLIC once installed — closed by (c)

P5 §3.2 says `pg_net` and `http` "are not granted to any of the three". Measured
on the local Supabase, which runs the same image as CI, by installing both in
a transaction that was rolled back:
- every function of both extensions is executable by PUBLIC, so all three
  roles can call them (12 in `pg_net`, 19 in `http`);
- schema `net` gives USAGE to PUBLIC, and `bob_ai_ro` can read `pg_net`'s
  tables.

Neither extension is installed locally or in CI, so the guard over what is
installed is green. What protects BOb today is "not installed", not "not
granted". Self-hosted Supabase installs `pg_net` for webhooks, and whether the
box has it has not been checked. The box check prints which egress extensions
are installed.

The installed case is in the suite as a `todo` that fails. The options put to
Henry:
- (a) leave it as it is: the guard covers what is installed, and the `todo`
  stays until there is a decision;
- (b) a migration that, where the extensions are installed, revokes EXECUTE
  from PUBLIC and grants it back to Supabase's roles only. A later install is
  not covered;
- (c) the guard requires that neither extension is installed.

**Decided** (Henry, 2026-11-20, relayed): **(a)**. The guard checks effective
EXECUTE, PUBLIC included, on `pg_net` and `http` wherever they are installed.
It runs in CI and in the box check. The rolled-back install probe stays in CI as
a `todo`. How F-27 closes, (b) or (c), stays open until it is known whether
`pg_net` is already on lab-02. The lab-02 rehearsal kit has to check that
(P5 §6.2).

### Verified by sabotage

Each change was applied to the database or to the code. The suite was run, and
the change was undone.

| Sabotage | Red |
|---|---|
| A LOGIN role with USAGE on `bob` | three roles, no more |
| `bob_app` BYPASSRLS | the same |
| `bob_feeder` a member of `service_role` | the same |
| A role holding only a default privilege in `bob` | the same |
| A role holding only a column grant | the same |
| The Supabase list widened to swallow every role | a fourth role is reported |
| Membership read as USAGE (a NOINHERIT member missed) | the same |
| `bob_ai_ro` SELECT on `channels` | every base table refuses SELECT; reads exactly the `v_ai_*` views |
| `bob_ai_ro` UPDATE on `alerts` | every base table refuses UPDATE (**first run: nothing red**, see below) |
| `bob_ai_ro` UPDATE on one column that is not the first | no write privilege on any column |
| `bob_ai_ro` INSERT on `alerts` | the same |
| A `v_ai_*` view `bob_ai_ro` cannot read | reads exactly the `v_ai_*` views (granted, it goes green) |
| Base-table discovery narrowed to `public` | the base tables found include every tenant table |
| `http` installed, committed | none of the three can execute, as installed |
| `pg_net` installed, committed | the same, and three `bob_ai_ro` tests (its tables) |
| The feeder ignores `boxTenant` | boxed to tenant A; boxed to a tenant BOb does not hold |
| `boxTenant` filters but does not count | the same |
| `boxTenant` not passed through to the projection | the same |
| The box check against the two-tenant database | exit 1: `organizations holds 2 rows` |

**One guard was blind on its first run, and was rewritten.** The UPDATE probe
wrote `SET c = c`. Reading `c` needs SELECT, so the probe was refused even with
UPDATE granted, and it passed. It now writes `SET c = DEFAULT WHERE false`,
which needs only the UPDATE grant. Because the probe touches one column per
table, a catalog check covers the other columns.

**Not seen failing.** If the egress filter ignored PUBLIC, nothing in CI would
go red, because nothing is installed there. That is F-27, and the `todo`
covers it until F-27 closes by (b) or (c).

**Counts.** 167 → 186: 184 pass and 2 are `todo`.


## Slice 3 · The absent-not-zero state, spec (proposed for 0.6)

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

Decided by Henry in the Slice 3 grill on 20 Nov (G1 to G15), from the thin
Performance matrix (Bob-New PR #29) read over the reference feeder's output.
The spec is `docs/slice-3-absent-not-zero.md`. **Nothing is built and the
contract stays at 0.5.3** (superseded by Henry's decision of 29 Nov: 0.6 accepted). The seven changes below are proposed for 0.6. They
go to Federico on Relevo task 6, and the draft note is prepared for Henry and
is not posted. They are written into the contract when accepted, in the Slice 3
implementation PR.

### F-28 · §5, §8 · Liveness has two sources; the feeder writes the observed zero

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

The matrix showed no zero at all. §5 ties liveness to `health_uptime`, and no
channel declares it, so "not observed" and "observed, none" were both "no row".
- **Traffic**: an interaction with activity in the bucket is evidence of
  liveness for that bucket, for every capability the channel declares.
- **Probe**: Q9's `health_uptime` stays the source when there is no traffic.
- At seal, the feeder writes the zero: `proj_metric_counts` with
  `event_count = 0` and the bucket's `session_count`, and `proj_durations` with
  `n = 0`. Never on an undeclared capability, never without liveness.
- 3.7 owes it as much as the reference feeder does.

### F-29 · §9.1 · Three capabilities

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

Disambiguation, escalations and abandoned in queue had no capability, so they
could never render not configured. With F-28 they would have received zeros
that nobody observed. New: `disambiguation`, `escalation`, `queue`. Presence
only, declared per channel, never mapped from `channel_type`. The catalog goes
from ten capabilities to thirteen. Mapping them from `channel_actor_mix` was
refused: two actors present does not prove a handoff path.

### F-30 · §9.1 · The union becomes union plus coverage

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

"The drill-down reads the union of capabilities" let Voice leave the
label-failure total unannounced. The union now decides whether a row is shown.
The total sums only the observed cells and carries coverage: "n of m channels",
with each excluded channel and its state and reasons.

### F-31 · §5 · The cell vocabulary and where it lives

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

Six states, evaluated in order: `not_applicable`, `not_configured`, `pending`,
`not_observed`, `observed`, plus `off_shift` in the per-actor drill-down.
- An ordered list of reasons. `provisional` is a flag on `observed` (O1 keeps
  unsealed rows rendered).
- D-14's markers come first: `telemetry_started_at` (D-18) and
  `bob_source_key_unset()` (D-19, SR-2).
- The em dash serves both `not_observed` (D-14) and `off_shift` (Relevo task
  10), told apart by state, never by glyph.
- It lives in the database: `bob.v_cell_state`, `bob_cell_rollup()` and
  `v_ai_cell_state` for BObee. The application only paints.

D-14 is applied, not amended.

### F-32 · §5 · A declared-absent actor is an observed zero

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

FR-11 asks for exactly 0 when an actor is absent from every selected channel,
and UI-03 asks every zero to explain itself. A `present = false` row in
`channel_actor_mix` gives `observed` 0 with `actor_not_present`. An undeclared
mix gives `not_configured` with `mix_not_declared`, which is the PR-10 split
FR-23 already uses.

### F-33 · §6.1 · Three metrics never attribute to `user`

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

Resolved, disambiguation and escalations attribute to whoever did them, and
§6.1 did not forbid the customer. The cells are `not_applicable` under `user`,
and a guard fails if the feeder ever writes such a row.

### F-34 · §7.2 · AREP ref resolution is open

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

"Inherits the ASA shape when it exists" leaves how an AREP ref resolves
unwritten. Slice 3 needs nothing more: AREP cells follow the same rules, and
the matrix shows the column only when some selected channel declares AREP
present. Named as open, outside Slice 3.

---

## P5 · The lab-02 rehearsal kit, built

P5 §6.2 owes two things before the first window: the rehearsal on lab-02, and a
written procedure for a migration that fails. Objection 2 settled the procedure
(fix forward; otherwise restore `bob` alone and rebuild). Objection 5 set the
rehearsal on lab-02, and objection 6 moved the migration credential to a file
of its own. This change builds the kit. Henry runs it; nothing here has run on
a box.

- `scripts/ensayo-migracion-lab.sh`, with `--dry-run`, `--ejecutar` and
  `--deshacer`. It refuses any host that is not `bzzz-lab-02`, a CLI that is
  not the one CI pins, a credential file not at mode 600, and a box that
  already has `bob`.
- `docs/p5-failed-migration-procedure.md`, the procedure.
- `scripts/ensayo-migracion-lab/probar-local.sh`, which runs the kit end to end
  on a disposable copy of lab-02's identity stack (the same Postgres and
  GoTrue digests as Bzzz `compose/l6-supabase.yml`), and sees each check fail.
- Bzzz `scripts/backup.sh` gains `bob.sql.gz`, a dump of `bob` without
  `proj_*` data, checked against the live counts. That is its own pull request
  in Bzzz.

### Measured on the box's image (`supabase/postgres:17.6.1.136`, CLI 2.120.0)

- **The CLI runs each migration file as one transaction.** A rigged file
  without `BEGIN … COMMIT`, among the nine old unwrapped ones, created a table
  and then raised. Afterwards the table did not exist, and the version was not
  recorded. A rigged file wrapped in `BEGIN … COMMIT` behaved the same.
  The files before the failing one stayed applied and recorded, and nothing
  after it ran. P5 §6.2's worry about the nine unwrapped files does not arise
  with this CLI. The kit checks it on every run, because another CLI version
  could differ.
- **`auth` is untouched** by every push, by the drop and by the restore of
  `bob`. The kit compares a hash of `auth`'s shape and rows at every step.
- **`DROP SCHEMA bob CASCADE` reaches nothing outside `bob`.** 44 objects, all
  in `bob`. BOb's functions in `public` survive it. The trigger on
  `auth.users` survives it too. While `bob` is gone, creating a portal account
  fails, because that trigger writes `bob.users`.
- **`bob.sql.gz` restores `bob` exactly**, as `supabase_admin` in one
  transaction: owners, grants, default privileges, the two definer views, the
  `SECURITY DEFINER` functions, policies, triggers, constraints, indexes,
  sequences, comments and every row outside `proj_*`. The publication
  membership is the exception (F-36).
- **The reference feeder rebuilds the projections identically**, row for row,
  `computed_at` aside.

### F-35 · `GRANT <role> TO current_user` terminates the server on the box's image — finding

On `17.6.1.136`, with `supautils` loaded, `GRANT bob_feeder TO current_user`
run as `postgres` ends every connection, and the server goes through recovery.
Naming the role (`GRANT bob_feeder TO postgres`) works. The CI image (15.x)
does not crash.

- Where it matters: `tests/slice2-feeder.test.mjs` and `tests/p5-roles.test.mjs`
  use `TO current_user`. Neither runs on a box (§6.2), so CI is not affected.
  The kit's Node helper names the role.
- On a box it would take down the portal's logins with it. The procedure lists
  it under "never done".
- Not changed here: the suite. If the CI image moves to 17.x, those tests will
  need to name the role.

### F-36 · `pg_dump -n bob` does not carry the publication membership — finding

`bob.alerts`, `bob.anomalies`, `bob.metric_snapshots` and
`bob.sentiment_readings` are in `supabase_realtime`. `pg_dump -n bob` writes no
`ALTER PUBLICATION … ADD TABLE`. After a restore the tables are back, but
Realtime no longer sees them, and nothing reports an error.

- The fix, in both places: Bzzz `backup.sh` writes `bob_publicaciones.txt`
  beside the dump, and the procedure adds the membership back from it. The kit
  does the same, and its fingerprint covers publication membership.
- Seen failing: with the membership not added back, the fingerprint differs.

### F-37 · CI applies the chain on Postgres 15, and the boxes run 17.6 — finding

`supabase/config.toml` and CI use `major_version = 15`. lab-02 runs
`supabase/postgres:17.6.1.136`. Measured: the whole chain applies cleanly on
17.6, and on that image the migration role `postgres` is not a superuser, has
CREATEROLE and has BYPASSRLS. F-35 is a difference between the two that CI
cannot see. Moving CI to 17.x is not part of this change; it is for Henry to
decide.

### What the kit records, and how each check was seen failing

The bench (`probar-local.sh`) runs the kit against the local copy, then once
per sabotage, and undoes each run with `--deshacer`.

| Sabotage (`ENSAYO_P5_SABOTAJE`, local only) | Red |
|---|---|
| The rigged unwrapped file does not fail | the push exits non-zero |
| A table left behind in `public` | the wrapped rigged file left nothing |
| The restore skips the data | every configuration and live-state row comes back |
| A definer view made `security_invoker` after the restore | the fingerprint of `bob` is identical |
| `proj_ensure_partition` made `SECURITY INVOKER` | the same |
| The publication membership not added back | the same |
| The projections not rebuilt | the rebuilt projections equal those before |
| A fourth LOGIN role with USAGE on `bob` | box check: three roles, no more |

The refusals each exit 2: a CLI that is not CI's, a credential file at 644, a
wrong password, `--objetivo lab-02` on another host, a sabotage switch outside
`local`, and `--ejecutar` on a box that already has `bob`. The bench also
checks that the migration password appears in no evidence file.

**F-27 on lab-02.** The kit records, read-only, whether `pg_net` or `http`
is installed or only available, in which schema, and how many of each one's
functions PUBLIC can execute. It does so in preflight (also on `--dry-run`)
and after the chain, and installs nothing. It also
runs `scripts/box-check.mjs`. On the rehearsal box no tenant is provisioned,
so "one organization" fails on purpose; the kit counts only the role guard and
the egress guard.

**Not rehearsed.** Removing the `schema_migrations` rows of versions newer than
the dump (procedure §4.4), recreating `bob.users` rows for accounts made after
the dump (§4.5), and a fix-forward migration with `--include-all` (§3). The
procedure marks each one.


## Slice 3 · The spec's review, corrections (proposed for 0.6)

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

PR #27 merged on 20 Nov before its review was addressed. The review
(PR #27, comment of 20 Nov) found two blocking contract gaps, four design gaps
and one wording point. The two blocking gaps are corrected in the spec and
here. The rest are questions R3 to R7 for Henry, in the spec's §11. Nothing is
built, and the contract stays at 0.5.3 (superseded by Henry's decision of 29 Nov: 0.6 accepted).

### F-28, corrected · Metrics with a precondition get no zero

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

As written, F-28 would have written `event_count = 0` in two cases where
nothing could be measured:
- `hallucinations` on a channel that declares `hallucination` but has no
  ground truth (D-29);
- `abandoned` on a channel whose `idle_bound_seconds` is NULL.

That breaks §5. `v_cell_state` would mask them, but `bob_app` and
`authenticated` read the tables directly, so the exclusion belongs in the write
rule. The list is explicit and closed:
- `hallucinations` gets no zero, ever, under F-28. The feeder cannot see the
  ground truth through its two views.
- `abandoned` gets no row while the bound is NULL, which is §9.2 as it stands.

A guard compares the feeder's list with the catalog's preconditioned metrics.
The label failures stay under §4.1.

### F-38 · §7.4 · The feeder learns which actor types are present

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

A zero row carries an `actor_type`, and the feeder cannot see
`channel_actor_mix`. `v_feeder_channel_map` (migration `20261119100000`)
exposes the lag, the idle bound and the capabilities, and §7.4 limits the
feeder to two views.

**Proposed:**
- the view gains `actor_types TEXT[]`: the channel's mix rows with
  `present = true`, sorted, and empty when none is declared present;
- zeros are written only for those actor types, and only for applicable pairs
  (§6.1 with F-33);
- degenerate metrics write `user` only;
- a declared-absent actor gets no row: its observed 0 comes from the mix.

This is F-25's pattern, and the feeder still reads two views. Fixing the actors
per metric was refused, because it writes zeros for actors nobody declared.

### F-31, reworded · D-14 is extended

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

F-31 said "D-14 is applied, not amended". It is extended. D-14's three states
become six (`not_applicable`, `pending` and `off_shift` are added), and F-31
should be signed as a change to D-14.

### Decided by Henry on 21 Nov (spec §11)

All five were decided with the recommended option:
- **R3:** `pending` on a no-row cell follows today's lag. This is accepted and
  written down. §4's rule protects stored history, and a cell with no row
  stores nothing. A test raises a lag and asserts that only the cells inside
  the new window change.
- **R4:** the mechanism is a set-returning function,
  `bob_cell_state(org, channels[], from, to)`. It is invoker, under RLS. It
  replaces the view `v_cell_state`, which would have enumerated thirteen
  months.
- **R5 → F-39 · §9.1, §6.3** (0.6, aceptado por Henry, 29 nov)**:** `interaction_duration` requires `resolution`.
  It lands at the close, and `resolution` declares that a close exists.
- **R6:** `v_ai_cell_state` is a definer view, owned by the migration owner
  and granted to `bob_ai_ro` alone. It reads the function for the current day,
  filters explicitly on the caller's `org_id` claim, and never exposes
  `display_name`. The tenancy suite and the P5 guard cover it. This is the
  shape of F-21.
- **R7:** `no_channels_selected` becomes `not_applicable`, with its own
  reason. This changes G9.

### Second read of the spec, 21 Nov

Four mistakes in the spec itself, corrected. No contract change, and nothing
for 3.7.
- **A declared-absent actor would have rendered as `not_observed`.** It has no
  row, and none is written (F-38). The no-row steps came before it, so they
  took it. It is now step 3, before `pending` and `not_observed`. FR-11 is
  tested in sealed and unsealed buckets.
- **`mix_not_declared` would have hidden the label failures.** Those rows are
  written for `user` whatever the mix says (§4.1). The reason no longer
  reaches the degenerate metrics: the customer is present in every
  conversation.
- **`pg_depend` does not see inside a plpgsql function.** With R4 the
  mechanism is a function, so the single-implementation tests would have had
  nothing to read. The functions use SQL-standard bodies (`BEGIN ATOMIC`,
  Postgres 14 and later), and a guard checks it.
- **Two leftovers from the view:** the rollup's signature, and UI-03's
  "the whole view".

### The 0.6 notice already posted

The notice on Relevo task 6 (20 Nov) carries F-28 as first written and says
D-14's markers come first without saying D-14 is extended. The correction
(F-28 corrected, F-38, F-39, F-31 reworded) was posted there on 21 Nov, by
Henry's order.

---

## P5 · Q6 reopened: the feeder runs the ghost reconciliation

Henry, 2026-11-21: «El feeder». The ghost reconciliation asks the truth store
(ClickHouse) for `member_refs_seen` (`reconciliation/ghosts.mjs`), and P5 §5.2
keeps the BOb application off `bzzz-data`. So the 19 Nov answer to Q6, a timer
in the BOb container, could not read what it reconciles. The feeder container
already reads ClickHouse and runs it instead. This changes a P5 answer. D62
is still unsigned.

### F-40 · The feeder cannot run the reconciliation as built without a new grant — finding

- As built on `main` (`742aa37`), the reconciliation runs as `bob_app`, one
  tenant per transaction under the `org_id` claim. It reads `channels` and
  `actor_external_refs`, inserts into `actors`, `actor_external_refs` and
  `actor_ref_history`, and deletes the `actors` row it made when it loses a
  race. `linkMemberRef` updates `actor_external_refs`.
- `bob_feeder` holds none of that, by design: Q13 (11 Nov) says the feeder
  never creates an actor, and P5 §3.2 gives it no grant on `channels` or
  `actors`.
- **No grant was widened, and no code or migration changed.** The options
  put to Henry, in P5 §7, Q6:
  - **(a) recommended:** the feeder writes `member_refs_seen` into a new `bob`
    table (INSERT only, under the tenant's claim), and `bob_app` reconciles
    from it in the BOb container. Q13 stands. One table, one INSERT grant, one
    migration, and an amendment to contract §7.2 and §7.3a;
  - **(b)** a `SECURITY DEFINER` function the feeder calls. It needs no table
    grant, but it reverses Q13 in substance;
  - **(c)** the feeder container also holds `bob_app`. It needs no grant, but it
    is a second reader of `bob/app.env` (P5 §4);
  - **(d)** widen `bob_feeder` on the actor tables and `channels`. It reverses
    Q13.
- **Answered** (Henry, 2026-11-21): «Go with (a)». Not built yet. Building it
  needs the table, its INSERT grant to `bob_feeder`, the migration, the change
  to `reconciliation/ghosts.mjs` (read the table, not `truth.memberRefsSeen`),
  the feeder's write, and the contract amendment to §7.2 and §7.3a.

## P5 · Q6 (a), built: the feeder stages the member refs, `bob_app` makes the ghosts

Henry, 2026-11-21: «Go with (a)» (F-40; P5 §7, Q6). Built on branch
`p5-q6a-staged-member-refs`, on top of PR #29, not merged and not applied to
any box. D62 is still unsigned.

What was built:
- `supabase/migrations/20261121140000_member_refs_seen.sql`: the table
  `bob.member_refs_seen` (`org_id`, `channel_id`, `ref`, `first_seen`,
  `last_seen`, `window_from`, `window_to`, `staged_at`), RLS by the `org_id`
  claim as on every tenant table, and the grant helper
  `bob_grant_feeder_staging()`. INSERT for `bob_feeder`, SELECT and DELETE for
  `bob_app`, nothing for anyone else. `channels` gains `UNIQUE (id, org_id)`
  so the staged row's channel key carries its tenant.
- `feeder/reference-feeder.mjs`, `stageMemberRefs`: for each channel BOb maps,
  it asks the truth store for `member_refs_seen` over `[from, to)`, leaves out
  the refs `v_feeder_actor_map` already maps, and stages the rest. One tenant
  per transaction under its claim (F-22). It honours `boxTenant` (objection
  3). A replayed window stages nothing twice.
- `reconciliation/ghosts.mjs`: reads the table instead of
  `truth.memberRefsSeen`, still as `bob_app`, one tenant per transaction. It
  consumes the staged rows in its window with one `DELETE … RETURNING`, so a
  failed run leaves them staged. The guard stays: member refs only, rung
  `ghost`, never a non-`user` actor, the refs BOb knows subtracted. The
  trailing window of H3 stays, and the sweep keeps the 395-day retention
  window (C-14). The sweep also deletes staged rows last seen before
  retention, with no ghost. The functions no longer take a truth store, and
  the tenant is `{ orgId }`: the slug was only for the truth store's frame.

### F-41 · Contract §7.2 and §7.3a: the reconciliation's window comes from `bob.member_refs_seen` — proposed

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

- **§7.2** said the reconciliation "runs as `bob_app` … it asks the truth
  store which member refs were seen in the window", with "no new table" and
  "no change to the feeder's grants". Under Q6 (a) the feeder asks, and
  stages; `bob_app` reads the window from the table and deletes what it
  consumed. One new table, and one new grant: INSERT for `bob_feeder` on it.
- **§7.3a.** The frame, the output and the paging are unchanged. The caller is
  the feeder, with its read-only ClickHouse role, not the BOb application. For
  3.7 the deliverable is the same; who calls it is not.
- **§7.4.** Unchanged: the feeder reads exactly two views. It writes the
  staging table and cannot read it.
- **§10.** A new guard row, "Staged refs", and the ghost path row now reads
  through the table.
- Written into `docs/contracts/projection-contract.md` marked
  **[PROPOSED, F-41]**, with the replaced text struck through. The version
  stays 0.5.3 until it is accepted (superseded by Henry's decision of 29 Nov: 0.6 accepted). Sent to Federico on Relevo task 6 on
  21 Nov, by Henry's order, with the question on the window CHECK; the turn
  is his. It went up twice by mistake (13:31 and 13:32, identical), and a
  short note there says to read the first.

### How the guards find the table

- **By its grants, not its name.** A feeder staging table is a base table,
  outside the `proj_` names, that `bob_feeder` can write (after the review:
  INSERT, UPDATE, DELETE or TRUNCATE) and cannot SELECT from (`feederStagingTables()` in `tests/helpers/rls.mjs`). Every one
  found is held to exactly INSERT for `bob_feeder`, SELECT and DELETE for
  `bob_app`, and nothing for `bob_ai_ro`, `anon`, `authenticated`,
  `service_role` or PUBLIC, on the table and on every column
  (`stagingGrantFindings()`). It must carry `org_id`.
- **PR-4's discovery** took any table the feeder can write as a projection.
  It now leaves out a table the feeder cannot read; a `proj_` table stays a
  projection by name whatever its grants. Granting the feeder SELECT on the
  staging table turns it back into a projection, and PR-4 reports it.
- **Q13.** An INSERT grant on `actors` to `bob_feeder` makes `actors` look
  like a staging table, and the staging rule reports it, since `bob_app`
  holds INSERT and UPDATE there.
- **`bob_app` grants (§10).** The discovered staging tables are the third
  kind: SELECT and DELETE.
- **Tenancy (ID-10).** The leak checks read every tenant table as
  `authenticated`. A table `authenticated` cannot read cannot leak to it, and
  reading it would only raise, so the checks leave such tables out. A new
  test pins that set to the staging tables: a table that loses its grant by
  accident appears there instead of vanishing from the leak checks.
- **"The feeder reads nothing else" (F-21)** is unchanged, and passes: an
  INSERT grant gives no read.

### Seen failing

Each guard was seen red before it was trusted. Measured on the local
Supabase, one sabotage at a time, each reverted before the next. A run is
the five files that touch the table: `p5-q6-member-refs`, `slice2-schema`,
`slice2-feeder`, `tenancy` and `p5-roles`. The column says what went red.

| Sabotage | Red |
|---|---|
| None (the baseline) | nothing (the F-27 `todo` only) |
| Before the migration: the table does not exist | every test in `p5-q6-member-refs` |
| `bob_feeder` SELECT on the table | found as staging; SELECT is refused; exactly eight (it became a projection) |
| `bob_feeder` UPDATE | every staging table holds exactly its grants; UPDATE is refused |
| `bob_feeder` DELETE | the same; DELETE is refused |
| The policy ignores the claim (`USING (true)`) | a tenant B row refused; no claim refused; `bob_app` sees and deletes its own tenant only; every `org_id` table has a tenant-scoped policy (ID-10) |
| The channel key without `org_id` | a tenant A row naming a tenant B channel is refused |
| `authenticated` SELECT | exact grants; `authenticated` refused; the API-unreadable set is the staging tables (ID-10) |
| `bob_app` INSERT | exact grants; `bob_app` INSERT refused; `bob_app` grants (§10) |
| `bob_feeder` INSERT on `actors` (Q13) | exact grants (`actors` reported); `bob_app` grants (§10); the API-unreadable set |
| `bob_feeder` loses INSERT | found as staging, and every test that writes as the feeder |
| Another tenant table unreadable to `authenticated` (`channels`) | the API-unreadable set is the staging tables, and only those (ID-10) |
| The reconciliation reads the rows and does not delete them | the ghost path, four tests: what it consumed is still staged |
| No retention clamp | the sweep makes a ghost for a ref past retention; the trailing window |
| The reconciliation ignores its trailing window | the trailing window (H3); the sweep |
| The feeder stages refs it already maps | it leaves out the refs it maps; the ghost path; the claim and box tests |
| The feeder ignores `boxTenant` when staging | boxed to tenant A, nothing of tenant B is staged |
| PR-4's discovery without the staging exception | not a projection; exactly eight; partitions granted; `bob_app` grants; provenance; PR-4 (tenancy) |

One test was wrong on its first run and was corrected, not loosened. "PUBLIC
given SELECT" expected the staging rule to report it. A grant to PUBLIC is a
grant to `bob_feeder` too, so the table stops being staging and becomes a
projection by its grants, and PR-4 reports `bob_app` holding DELETE on it.
The test now asserts that.

Where it ran: `supabase db reset --no-seed` and `pnpm test` on the local
stack, after rebasing onto `main` (`9b900a1`): 264 tests, 261 pass, 0 fail,
3 `todo`. The full chain was also reset on a second, separate local stack
before the rebase. Nothing was run against any box.

### Review of PR #33 — fixed on the same branch

Two reviews, one from the peer session and three points from Henry («Send
them to fix»). Every fix landed test first, and every new guard was seen red.

- **Discovery (high).** A staging table was a table the feeder could INSERT
  into and not read. A DELETE on `actors` fell through both discoveries. Now
  any write counts (INSERT, UPDATE, DELETE or TRUNCATE, on the table or a
  column), and the staging rule reports the extra privilege.
- **Grantees (medium).** `stagingGrantFindings()` read the roles it named.
  It now also reads every grantee from the table's and its columns' ACLs, and
  a role it does not know is a finding.
- **Ref shape (medium).** `ref` is held to `^m:.` and 256 characters by a
  CHECK, and `isMemberRef()` in `reconciliation/ghosts.mjs` checks it again
  before a ghost is made.
- **A run leaves a mark (low).** `bob.member_refs_runs`, a second staging
  table: one row per tenant per run, even with nothing staged, in the same
  transaction as the last batch. `stagingRunWarnings()` in
  `scripts/box-checks.mjs` warns on a tenant with no run or an old one, and
  `box-check.mjs` prints it as a warning that does not fail the check
  (`--staging-max-age-hours`, default 24).
- **A test that could not fail (low).** "A second run creates nothing" now
  stages a known ref by hand and asserts the reconciliation creates nothing
  and consumes it.
- **Expiry before the early return (low).** The sweep now expires by
  retention even for a tenant with no channel. Unreachable today: the channel
  key cascades, and `source_key` is NOT NULL. No test, said so here.
- **Per-tenant errors.** One tenant's failure is returned as `error` on that
  tenant, without a run row, and the others stage.
- **Cadence (Henry).** Contract §7.2 now says the feeder stages the trailing
  window at least as often as `bob_app` reconciles. A row staged later than
  that waits for the sweep: a delay, not a loss. A test stages one behind the
  window and sees the frequent run leave it and the sweep take it.
- **Sweep size (Henry).** `stageMemberRefs` writes as it reads, `batchSize`
  rows per transaction (2,000 by default), each under the claim. The counts it
  returns are unchanged.
- **`service_role` (Henry).** `bob_grant_feeder_staging()` had EXECUTE
  revoked from PUBLIC, `anon` and `authenticated` only. `service_role` is
  added. The migration had not run anywhere shared (it is not on `main`), so
  it was edited in place. A test reads the function's ACL and accepts its
  owner alone.

**For Federico, not changed.** The table refuses a row whose `first_seen` is
before the window asked for or whose `last_seen` is at or after its end. That
holds if §7.3a's `member_refs_seen` reports first and last seen *within* the
frame. If ClickHouse reports them over all time, every such tenant's staging
fails (and is reported, without stopping the others). Which it is decides
whether the CHECK stays. To ask on Relevo task 6 with the F-41 notice.

Seen failing, after the review (shared local stack, one at a time, each
reverted):

| Sabotage | Red |
|---|---|
| Tests written, code not yet changed | 13: discovery finds both tables; DELETE on `actors`, UPDATE (`actor_id`) on `actor_external_refs`, TRUNCATE on `actor_ref_history`; an unknown role's table and column grants; the ref CHECK; `isMemberRef`; the three run-row and warning tests; a run row per tenant; per-tenant isolation |
| `service_role` given EXECUTE on the helper | the helper is executable by its owner alone |
| The feeder writes in one transaction | more refs than one batch are written in several transactions |
| The frequent run ignores its trailing window | the late-staged ref waits for the sweep; H3; the sweep; the known-ref test; the batch test |
| The reconciliation trusts any staged ref | the reconciliation's own check agrees with the table's |
| The feeder writes no run row | one run row per tenant per run; the batch test; F-22 |
| One tenant's failure stops the rest | a failing tenant is reported and the other stages |

Where it ran: `supabase db reset --no-seed` and `pnpm test` on the shared
local stack: 279 tests, 276 pass, 0 fail, 3 `todo`. Nothing was run against
any box.

---

## Slice 6 · Registries and the outbox, built

Three migrations, `20261121100000` to `20261121100200`, and
`tests/slice6-registries-outbox.test.mjs`. RS-30 to RS-35 are cited by ID only:
the Behavioural Rules document is internal and this repository is public.

### D-31 · Closed — what BOb writes, and when it refuses to write

Settled in the scope map and built here. BOb never executes and never holds a
customer credential; it writes an intention to `bob.outbound_queue` and
something else transmits it.
- **Limits at write time.** `rate_limit_per_hour` (rolling hour),
  `invocation_cap_daily` (rolling 24 hours) and `concurrency_limit` (written and
  not yet drained) are checked when the intention is inserted, under a lock on
  the binding. With ten an hour, the eleventh is refused. The intention's time
  is the database's, so it cannot be backdated out of the window.
- **Approval.** A binding with `requires_approval` gets its intention written
  `awaiting_approval`. Nothing drains that state and nothing leaves it.
  Approving one is not in v1.
- **A limit before attaching.** An Action response cannot attach a mutative
  binding that declares neither `rate_limit_per_hour` nor
  `invocation_cap_daily`, and an attached binding cannot lose its limit.
  `concurrency_limit` does not count: it bounds how many run at once, not how
  many there are.
- **The causing alert.** `alert_log_id` is NOT NULL and keyed by organization.

### Choices the build made — for Henry

1. **Moved webhooks are ruled on the refusing side.** BR-3 never asked these
   entries whether they change the world. They move `mutative = true`,
   `requires_approval = true`, with the reason in `verify_msg`. The migration
   rules on nothing in the other direction. Nothing moves on the chain as it
   starts.
2. **The move stops and names rows** for a webhook entry without exactly one
   address, for an Alert or Alarm response that sends to a webhook, and for an
   Action response that does not name exactly one webhook of its own
   organization.
3. **Exempt attachments.** A moved webhook attached before migration 2 has no
   limit. It is exempt from the attach rule, the same way the BR-3 constraint
   exempted rows that came before it, and migration 3 refuses an intention for
   it anyway. The query that lists them is in migration 2.
4. **A failed verification is a `warning`** in `alert_log` (`alert_type
   'verification_failed'`, `autobotz_id` set). RS-25 asks that an execution
   failure be as prominent as a threshold breach; this is a verification
   failure, and the severity is open.
5. **The freshness window is 30 days**, one function
   (`bob_autobotz_freshness_window()`), taken from the original migration's
   comment.
6. **The stub drain runs as `bob_app`**, under the box's single claim. Which
   role the real transmitter holds is a P5 question, not a fourth role.
7. **`proj_deliveries.outbound_id` still has no foreign key.** The outcome
   joins the outbox by value, and the read-back test joins it.

### ID-11 completes (F-05)

`threshold_configs`, `anomaly_rules` and `text_rules` gain `scope_kind`
(default `company`) and `scope_ref`. The tenancy test discovers every table
with `scope_kind`, has a floor of four, requires each to be a tenant table, and
needs tenant B to own a company-scoped row in each. The two-tenant fixture gains
one row per tenant in the three tables.

### Not testable until execution exists

The outbox drains to a stub (`outbox/stub-drainer.mjs`), the stub reports a
`delivery_attempt` event, and the reference feeder writes it to
`proj_deliveries`, read back as `bob_app`. That a drained intention reaches a
real provider and its outcome returns is a `todo` in the suite, stated rather
than claimed. Execution must not be switched on before the emission slice.

### Consumer impact

`response_rules.webhook_url`, `webhook_method` and `webhook_payload` are
dropped, and `notification_channels` refuses `type = 'webhook'`. Any client
that wrote those columns or that type needs to follow (the F-11 lesson). Bob-New
is outside this repository and was not changed.

### `supabase test db`

The bare command fails on `main` too: it runs `supabase/tests/fixtures/*.sql`
as pgTAP and finds no plan. pgTAP now lives in `supabase/tests/database/`, and
CI runs `supabase test db supabase/tests/database`.

### Verified by sabotage

Each change was applied to the database, or to a copy of the code, then the
suite was run and the change undone.

| Sabotage | Red |
|---|---|
| The rate check removed from admission | the eleventh is refused; no backdating |
| Approval ignored on admission | written awaiting approval; the read-back |
| The drain takes `awaiting_approval`, transition guard off | the same, and "moves once" |
| The RS-32 trigger off | four RS-32 cases |
| The RS-33 trigger off | both RS-33 cases, and RS-35 (the failure changes no table) |
| Stale never derived | RS-30 (both), RS-31 |
| The attach-limit trigger off | attached only with a limit |
| The picker not security-invoker | RS-34 (shows another tenant) |
| The outbox without RLS | ID-10 structural (discovered, no new code) |
| Scope discovery pinned to `public` | ID-11 discovery floor |
| The move forgets inline webhooks | the replayed move |
| A column `api_token` | the credential guard (a test of its own) |

**One guard was wrong on its first run.** The credential pattern took `token`
anywhere and reported `bobee_conversations.token_count`. Now it matches `token`
only at the end of a name. And the cross-tenant attach probe was
refused by the limit rule before the tenant key could refuse it. It now gives
tenant B's binding a limit first, so only the key is left to refuse.

**Caught in CI by an existing guard.** The stub built its ids as
`` `stub:${id}` ``, which slice2-schema's namespace-literal guard refuses.
Locally the guard ran before the stub was tracked, so it never saw the file. The
stub now uses the intention's id with no namespace.

**Counts.** 186 → 221: 218 pass and 3 are `todo`. pgTAP: 9. After the review below: 230, 227 pass, 3 `todo`.

---

## Slice 6 · An independent review of the pull request, applied

The three Slice 6 migrations were edited in place, not appended to. They have
run nowhere shared (the local stack only), so the append-only rule does not
apply yet. Each fix went test first, and each new guard was seen failing.

### Fixed

1. **No DELETE on the outbox.** `bob_app` and `authenticated` held DELETE on
   `outbound_queue`. Deleting an intention gave its binding room under its
   limit again and lost the trace from intention to alert. Both lose DELETE and
   TRUNCATE. A guard discovers every table that keys `alert_log` and refuses
   DELETE and TRUNCATE to the application's roles. The F-19 grants test now
   expects SELECT, INSERT and UPDATE on those tables.
2. **Only `bob_app` updates an intention.** `authenticated` could
   `SET state = 'drained'` directly, which made the drain's REVOKE meaningless.
   UPDATE is now `bob_app`'s alone, and the "moves once" test runs as `bob_app`.
3. **Only Verify writes a verdict (RS-30, RS-31).**
   - `verify_state`, `verified_at` and `verify_msg` are no longer writable by
     `bob_app` or `authenticated`: INSERT and UPDATE are granted per column,
     without those three.
   - A binding is born unverified, whatever an INSERT says.
   - A verification time in the future is refused. Dated ten years ahead, a
     binding would never go stale.
   - `bob_autobotz_record_verification()` no longer takes a time. It stamps
     `clock_timestamp()`, runs SECURITY DEFINER, and scopes itself to the
     caller's claim.
   - A column added to `autobotz` later gets no grant until a migration gives
     it one.
   - The F-19 grants test now reads INSERT and UPDATE per column.
4. **The statement's clock.** Admission stamps `created_at`, and measures the
   hour and the 24 hours, with `clock_timestamp()`, and the drain stamps
   `drained_at` the same way. Under `now()`, a long transaction dated its
   intentions at its own start.
5. **No write skew between attaching and removing a limit.** The attach
   trigger takes `FOR SHARE` on the binding before it checks. The order is the
   fix: the review asked for the lock, and taking it after the check would
   still lose the race.
6. **Concurrency, tested.** Two `bob_app` connections: with a limit of one an
   hour, the second of two concurrent intentions is refused. An attach and a
   limit removal cannot both win. The "one transaction" test now checks the
   file's statements (BEGIN first, COMMIT last, nothing else), and a replay
   that fails at its last step leaves no binding and no repointed response.

### Verified by sabotage, after the review

| Sabotage | Red |
|---|---|
| DELETE on the outbox to `bob_app` | the trace guard; F-19 |
| UPDATE on the outbox to `authenticated` | the trace guard; drain directly as a tenant |
| UPDATE (`verify_state`) to `authenticated` | the verdict-column guard; claiming a verification directly |
| INSERT not forced to unverified | the state and its time cannot disagree |
| A future verification time allowed | the same |
| Admission stamping `now()` | the clock is the statement's |
| Admission without `FOR UPDATE` on the binding | the concurrent limit of one |
| The attach trigger without `FOR SHARE` | attach and limit removal cannot both win |
| Verify not scoped to the claim | cannot reach another tenant's binding |
| A `COMMIT; BEGIN;` inside the move | the file is one transaction |

### Questions for Henry (from the review, not changed)

- **An Action with an inline `webhook_url` and another organization's id in
  `channel_ids`.** The move counts the inline one as the single webhook and
  leaves the foreign id in `channel_ids`. Should it refuse instead?
- **RS-32 and scope.** Changing `scope_kind` or `scope_ref` does not invalidate
  a verification, because scope says where a binding applies, not what it
  invokes. Is that the reading?
- **The stub drains before it reports.** `drained` is committed before any
  `delivery_attempt` exists, so if the stub dies in between, an intention is
  drained with no outcome. The real transmitter will have to answer this.
  Should the outbox carry a claimed state?
- **Admission does not look at `verify_state`.** An unverified, failed or stale
  binding still gets intentions. Should one need to be verified, and fresh?

**Counts.** 221 → 230: 227 pass and 3 are `todo`. pgTAP: 9.


## Slice 6 · Henry's rulings on the review, 21 Nov

PR #26 merged (`d86eb08`) with all four checks green. Henry answered the four
questions and two of the seven build choices:

- **Admission needs a verified, fresh binding — ruled (a), built.** Migration
  `20261121100300` replaces `bob_outbox_admit()`: a binding that was never
  verified, failed its last verification, or is stale gets no intention. The
  state is the derived one (RS-31), read with the statement's clock. An edit
  that invalidates a verification (RS-32) stops new intentions until Verify
  passes again. Intentions already written are not touched. Seen failing first
  (the two new tests accepted the intention before the migration).
- **A claimed state in the outbox — deferred to P5.** The stub still marks
  `drained` before the `delivery_attempt` exists. The real transmitter answers
  this; it stays open here.
- **Severity of a failed verification — stays `warning`** (build choice 4). It
  is a verification failure, not an execution failure; RS-25 covers execution.
- **Inline webhook with a foreign id in `channel_ids`, and RS-32 and scope —
  kept as built.** Henry did not ask to change either.
- **Merge** authorized by Henry, done at the reviewed head.

Consumer impact: Bob-New, or anything that writes intentions, must call Verify
and get `ok` before the first intention, and again after any edit to the binding.

**Counts.** 230 → 232: 229 pass and 3 are `todo`. pgTAP: 9.


## Who may sign in to a box · bob.users for bob_app

bob-web in a box answers 403 to a GoTrue account with no row in `bob.users`, or
with `active = false` (Henry, 21 Nov: "no row, 403"; Bob-New PR #30). Until now
`bob_app` held table grants on `bob.users` and no policy reached it (P-1 of that
PR), so every read came back empty and nobody could have signed in.

Henry's rulings, 21 Nov:

- **bob_app reads its organization's users and stamps `last_login_at`.** Nothing
  else: no insert, no delete, no change to role, `active`, email, name or
  organization. Migration `20261121130000`, policies `app_reads_org_users` and
  `app_stamps_org_login`, both by the claim's `org_id`.
- **The signup trigger goes.** `on_auth_user_created` copied `org_id`, `role` and
  `full_name` from a new account's `raw_user_meta_data`, which the person signing
  up writes. Anyone who could sign up could pick an organization and `admin`, and
  "no row, 403" would never fire. Dropped with its function. Existing accounts
  and rows are untouched.
- **Provisioning is a script the operator runs**, `scripts/provision-user.mjs`,
  with the migration owner's credential (`bob/migrador.env`), never the service
  role. It finds the GoTrue account by email, which must already exist; puts its
  id into the organization whose slug is the tenant, as `admin`, `analyst` or
  `viewer`; is dry unless given `--ejecutar`; and can `--desactivar`. It
  refuses, and writes nothing, for an unknown account or tenant, a row in
  another organization, or another role.
- **The box check warns** (does not fail) when the organization has no active
  user: a box just migrated has none until someone is provisioned.

### F-42 · §10 · bob_app's grants on bob.users — contract change

§10 gives `bob_app` SELECT, INSERT, UPDATE and DELETE on every non-projection
tenant table. `bob.users` is now the exception: SELECT, and UPDATE of
`last_login_at` only, because who may sign in is the operator's to write. The
§10 grants test names it (`SIGN_IN` in `tests/slice2-schema.test.mjs`).

### F-43 · bob.audit_log · bob_app is granted writes that RLS refuses — closed, revoked

`audit_log`'s only policy is `org_audit_read`, FOR SELECT. `bob_app` holds
INSERT, UPDATE and DELETE on it (§10), and RLS refuses all three. Not changed
here. To rule on: revoke the writes (an audit log nobody in the app writes or
edits), or add an INSERT policy for `bob_app` (the app appends, never edits).

### The guard that would have caught it

`structuralFindings` now also reports a tenant table that `bob_app` is granted
and that no policy reaches: for SELECT, per command (an UPDATE policy does not
let a read through, and an empty read is how sign-in broke); for writes, any
policy reaching the role. Discovered from the catalog, not listed. A `bob_app`
policy must constrain `org_id` like a public-facing one. A new test reads every
discovered tenant table as `bob_app` under one tenant's claim and finds no other
tenant's rows. F-43 is why writes are checked more loosely: per command,
`audit_log` would be red today.

### Verified by sabotage

| Sabotage | Seen red |
|---|---|
| Drop `app_reads_org_users` | the users read test; the structural guard (only after it checked SELECT per command: the UPDATE policy had hidden the gap) |
| `app_reads_org_users` `USING (true)` | the structural guard; the cross-tenant read as `bob_app` |
| Grant `bob_app` INSERT and UPDATE (role) | the "cannot create or change" test |
| Put the signup trigger back | both signing-up tests |
| Silence the box warning | the box warning test |
| Commit on a dry run | the dry-run test |
| A table granted to `bob_app` with only an `authenticated` policy; a `bob_app` policy `USING (true)` | the two new meta probes, in `public` and in `bob` |

**Counts.** Node: 9 new tests in `tests/users-access.test.mjs`, 1 in
`tests/tenancy.test.mjs`, 4 meta probes. pgTAP: 6 new (15 in all).


## F-43 · closed: bob_app reads audit_log and writes nothing

Ruled by Henry on 21 Nov: revoke. Migration `20261121150000` revokes INSERT,
UPDATE, DELETE and TRUNCATE on `bob.audit_log` from `bob_app`, which keeps
SELECT. The initial schema meant this from the start: its only policy is
`org_audit_read`, FOR SELECT, and nobody in the application writes the trail.

- **§10 again.** `audit_log` joins `bob.users` as a named exception in the
  grants test (`READ_ONLY`, SELECT only).
- **The guard now checks writes per command too.** With F-43 closed, nothing
  needs the looser rule: a write granted to `bob_app` with no policy for that
  command (or ALL) is reported, like a read. New meta probe: an INSERT granted
  with only a SELECT policy, in `public` and in `bob`.
- **Seen failing first.** Before the migration, the new probe and pgTAP's
  "bob_app writes nothing to bob.audit_log" both failed. The green run is CI's:
  the shared local stack (`bob-v1`) had been removed by the time the migration
  was written, and no other stack was touched.
- `authenticated` still holds table-level writes on `audit_log` that RLS
  refuses. Not changed here.


## F-43 · second half: members write nothing to audit_log either

Ruled by Henry on 21 Nov. Migration `20261121160000` revokes INSERT, UPDATE,
DELETE and TRUNCATE on `bob.audit_log` from `authenticated` (Supabase's default
grants), which keeps SELECT under `org_audit_read`. pgTAP's
`audit_log_read_only` gains the case; it failed before the migration and passed
after, on the shared local stack (18 of 18).

Looking for the same pattern turned up two more and one larger thing, none
changed here:

- `authenticated` also holds INSERT, UPDATE and DELETE that RLS refuses on
  `bob.users` (only SELECT policies; F-42 made `bob_app`'s side exact, not this
  one) and on `bob.baselines` (deny-all on purpose).

### F-44 · `authenticated` holds TRUNCATE on 26 tables in `bob` — closed, revoked

TRUNCATE does not go through row-level security. `authenticated` holds it on 26
tables in `bob`, among them `organizations`, `users`, `actors`, `alert_log` and
`interactions` (Supabase's default grants, carried by the move to `bob`). It is
not reachable today: PostgREST never issues TRUNCATE. Anything that ever runs
SQL as `authenticated` (an invoker function with dynamic SQL, a direct
connection) could empty every tenant's rows in one statement, which ID-10 calls
a defect whether or not a path exists yet. `anon` holds it on none.

To rule on: revoke TRUNCATE from `authenticated` on all of `bob` (and the
default privileges that hand it out), with a discovered guard that no
application-facing role holds TRUNCATE on a tenant table.


## F-44 · closed: no role the application runs as can TRUNCATE

Ruled by Henry on 21 Nov: revoke, and stop handing it out. Migration
`20261121170000`:

- revokes TRUNCATE on every table in `bob` from PUBLIC, `anon`,
  `authenticated`, `bob_app`, `bob_feeder` and `bob_ai_ro`. Only
  `authenticated` held it (26 tables, no partitions); every other privilege is
  untouched;
- stops the migration owner's default privileges in `public` from giving
  TRUNCATE to `anon` and `authenticated`, which is where the 26 got it.

Two discovered guards in `tests/tenancy.test.mjs` (helpers in `rls.mjs`):

- no role in `NEVER_TRUNCATES` holds TRUNCATE on any table carrying `org_id`,
  in any schema, partitions included, read with `has_table_privilege` (PUBLIC
  and role membership count);
- the migration owner's default privileges hand TRUNCATE to none of them, in
  `public` and in any schema that holds a tenant table. Supabase's own schemas
  (`storage` keeps such a default) hold no tenant table and are left alone.

Seen failing: both guards before the migration (the 26 tables; the default in
`public`); the meta probes, in `public` and in `bob`, for a granted TRUNCATE and
a default one (in `public` the probe also shows `anon` getting it by default);
and, after the migration, three sabotages: TRUNCATE back on `users` for
`authenticated`, TRUNCATE on `actors` to PUBLIC, and the `public` default back.
pgTAP 18 of 18 on the shared local stack; the suite's clean run is CI's.


## F-47 · restoring `bob` alone dropped what depends on it outside `bob` — closed in the procedure

Found running the P5 lab-02 rehearsal kit locally on `main` (`a5bfc7f`) on
21 Nov: 2 of its 36 checks failed. `DROP SCHEMA bob CASCADE` also drops every
object outside `bob` that depends on a `bob` object, and `pg_dump -n bob` does
not carry it back. On `main` that was `public.bob_outbox_drain(integer)`
(Slice 6), which `RETURNS SETOF bob.outbound_queue`: after the restore it was
gone, and the fingerprint of `public` differed. The procedure's line
"BOb's functions in `public` survive it, because they reference `bob` by name
and not by type" stopped being true with Slice 6. PR #40 (Slice 3) adds five
more, written with `BEGIN ATOMIC` so that `pg_depend` sees them on purpose.

Ruled by Henry on 21 Nov: fix the procedure, not the functions («En el
procedimiento»). Done:

- `scripts/bob-dependientes.sh`, used by the procedure (§4.3) and by the kit.
  Before the drop it finds the dependents in `pg_depend`, transitively from
  every relation, type and function in `bob`, discovered, not listed, and
  saves their definitions from the box itself: `pg_dump --schema-only` of
  their schemas, filtered with `pg_restore -L` to each object's CREATE, owner,
  grants and comments. After `bob.sql.gz` it puts them back in one
  transaction. Recreated as the superuser, a function also picked up the
  default privileges of `public` (EXECUTE for `anon`, `authenticated` and
  `service_role`), which pg_dump's grants do not undo, since they only state
  the difference from the built-in default; seen on the first run. So the
  file resets each object's ACL to that default before the dumped grants. It knows functions and views; anything else (`otro|…`: a
  trigger, a policy, a default) stops it, to be decided by hand.
- The kit saves them before the drop, checks that the CASCADE takes outside
  `bob` exactly what was saved, puts them back, and the fingerprint must be
  identical. A new sabotage, `sin-dependientes`, skips the put-back and sees
  the fingerprint check fail.
- The procedure's §4.2, §4.3 and §4.5 no longer describe the
  `on_auth_user_created` trigger, which 20261121130000 dropped: `bob.users` is
  written only by `scripts/provision-user.mjs`.
- While reading the fingerprint: `service_role` held EXECUTE on
  `bob_outbox_drain`, from Supabase's default privileges in `public`.
  `service_role` bypasses RLS, so it could drain every organization's queue.
  Migration `20261121190000` revokes it, and a discovered guard in
  `tests/slice6-registries-outbox.test.mjs` says that of the roles that are
  not superusers and do not own it, only `bob_app` can call it.

Measured on the local bench (same digests as lab-02, CLI 2.120.0):
- the kit, 40 checks, all as expected; the fingerprint of `public` identical
  after the restore, `bob_outbox_drain` with `{postgres, bob_app}` only;
- the bench, 21 cases, all matching, among them the new `sin-dependientes`
  sabotage, which fails the fingerprint check;
- with PR #40 merged on top (throwaway, not pushed): the script finds and
  saves the five dependents (`bob_outbox_drain` and Slice 3's
  `bob_cell_state`, `bob_cell_rollup`, `bob_actor_cell_state`,
  `bob_ai_cell_state`), but **the restore of `bob.sql.gz` fails**:
  `bob.v_ai_cell_state` selects from `public.bob_ai_cell_state()`, which
  reads `bob` tables. The view lives in `bob` and the function outside it,
  so the bob-only dump cannot be restored before the function exists, and
  the function cannot be created before `bob`'s tables do. It is the only
  object in `bob` that depends on a function outside it.

Ruled by Henry on 21 Nov: both in `bob`, in PR #40. The cycle runs through
`public.bob_cell_state` too (`bob_ai_cell_state` calls it), so every Slice 3
function that reads `bob` moves into `bob`, and the dump carries them. Pure
helpers that read nothing in `bob` may stay in `public`. PR #40 adds a
discovered guard: no object in `bob` depends on an object outside `bob` that
depends on `bob`. Until PR #40 lands that way, the rehearsal on lab-02 is
run from a `main` without it.

**Closed in PR #40.** The five functions are created in `bob`, and
`restoreCycleFindings` (`scripts/box-checks.mjs`, run by `box-check` and by
`tests/p5-roles.test.mjs`) is the guard, seen red on the `public` layout and
green after the move. See "In `bob`, so `bob` restores alone" under Slice 3.

Limit: Postgres lists at most 100 objects in the CASCADE's notice. The kit's
count check would fail past that, loudly, not silently.

## P5 · the rehearsal on lab-02 — run

Run on bzzz-lab-02 on 21 Nov, on Henry's authorization, from BOb-engine
`5e5b9be` (after F-47, before Slice 3), CLI 2.120.0, box image
`supabase/postgres:17.6.1.136`. `--dry-run`: 5 checks, all as expected, 33
migrations to push. `--ejecutar`: 41 checks, all as expected. The two rigged
migrations left nothing, `schema_migrations` stopped just before each, F-15
held at the end, the CASCADE took outside `bob` exactly the one dependent saved
(`public.bob_outbox_drain`), the fingerprint of `bob` and `public` was
identical after the restore, the projections were rebuilt row for row,
`auth.users` (5 accounts) was untouched from start to finish, and box-check
passed. BOb's chain stays applied on lab-02, without synthetic data.

F-27: on lab-02 `http` and `pg_net` are available and not installed, before
and after the chain.

Found on the box: the kit compared inventories with `comm`, which wants the
shell's collation, while the inventory comes in the database's. On lab-02
(`en_US.UTF-8`) `comm` warned that its input was not sorted. Today's listing
was right (105 lines either way), but `--deshacer` reads the same comparison
to decide what to drop. Both sides are now sorted bytewise before `comm`.

The Bzzz side: lab-02 runs Bzzz `main` at `ec8a17c`, without bzzz#365. The
new `backup.sh` was run once without installing it, from `main` at `945859b`:
it exits 0 and its manifest says `postgres:bob tablas=33 filas=0
publicaciones=4 archivo=bob.sql.gz`, the 33 tables matching what is live. The
nightly backup is still the installed one. Deploying Bzzz `main` there is
separate: its plan brings up `compose/l7-bob.yml`, which needs a bob-web
image lab-02 does not have.

## Slice 3 · The absent-not-zero state, built

Built from `docs/slice-3-absent-not-zero.md` with F-28 (corrected), F-29 to
F-34, F-38 and F-39. **The contract stays at 0.5.3** (superseded by Henry's decision of 29 Nov: 0.6 accepted): Federico has not
accepted 0.6, so its text is not written into the contract here. It goes in
when he accepts, and anything he changes comes back as a migration.

Two migrations, append-only, numbered after `20261121190000` (PR #41): lab-02
has the chain applied through it, and `supabase db push` refuses a file older
than the last one applied unless told `--include-all`.

- `20261121200000_slice3_catalog_and_feeder_map.sql`: the three capabilities
  (F-29, thirteen in all), `bob.cell_catalog` (one row per metric: source,
  actor grain, applicable actor types, required capabilities, precondition,
  degenerate, undefined-by), and `actor_types` on `v_feeder_channel_map`
  (F-38), still granted to `bob_feeder` only.
- `20261121200100_slice3_cell_state.sql`: `bob.bob_cell_state(org,
  channels[], from, to)`, `bob_cell_rollup` with coverage (F-30),
  `bob_available_state` (FR-23's reasons translated, `no_channels_selected` to
  `not_applicable`), `bob_actor_cell_state` (the per-actor drill-down with
  `off_shift`), and BObee's `bob.v_ai_cell_state`. Every one is `LANGUAGE sql`
  with a `BEGIN ATOMIC` body, so `pg_depend` records what it reads. The cell
  functions are invoker and run under RLS. BObee's view is a definer view over a
  definer function that filters on the caller's `org_id` claim (R6), granted to
  `bob_ai_ro` only. All of them live in `bob` (see "In `bob`, so `bob`
  restores alone" below).

The reference feeder writes the observed zero at seal (F-28): only with
liveness (traffic, or an uptime probe), only on a declared capability, never
for a preconditioned metric (`ZERO_PRECONDITIONS`: `hallucinations`,
`abandoned`), and only for the actor types the channel declares present (F-38),
`user` only for the degenerate metrics. It now also writes `proj_durations`
(response time, interaction duration; OTel exponential histogram at scale 4)
and `proj_channel_health` from probes, which lifts two of the limits recorded
for Slice 2.

### F-45 · Website MECA is `pending`, not `not_observed` — spec vs R3, fixed in the spec

Spec §8.2 expects the website's MECA cell to be `not_observed`. The fixture's
website has `lag_seconds` NULL, and R3 (decided after the spec's table was
written) makes a no-row cell with an undeclared lag `pending` with
`lag_not_declared`: the bucket can never be known sealed. The test asserts
`pending`, and the chat channel (which declares a lag and meca_rum, and gets no
RUM row) carries `not_observed` instead, so the state still appears. No
contract change. **Corrected** (Henry, 21 Nov): the spec's §8 FR-32 bullet
now says `pending` (`lag_not_declared`) for the website.

### F-46 · `bob_app` could not read its own organization — finding, fixed

`bob.organizations` had no policy reaching `bob_app`, so an invoker function
reading `telemetry_started_at` as `bob_app` got no row and every cell came back
empty. The tenancy guard did not see it: it discovers tenant tables by
`org_id`, and `organizations` is keyed by `id`. The second migration adds
`bob_app_reads_own_org` (FOR SELECT TO bob_app, `id` equal to the claim).
Extending the discovery to tables keyed by their own `id` is left open; closed
in "F-46 · closed: the tenancy guard sees the tables a tenant is" below.

### In `bob`, so `bob` restores alone — closes F-47's open case

The first cut put the cell functions in `public`, beside `bob_availability()`.
The P5 restore (`docs/p5-failed-migration-procedure.md` §4.3) drops `bob` with
CASCADE and restores `pg_dump -n bob`: `bob.v_ai_cell_state` read
`public.bob_ai_cell_state()`, which read `bob` through a `BEGIN ATOMIC` body,
so the CASCADE took the function, the dump did not carry it, and the view
could not be restored. Found by running the lab-02 rehearsal kit locally, on
a throwaway tree with PR #41 merged in; not by a run on lab-02 itself.
Henry's ruling: "Both in bob".

- `bob_cell_state`, `bob_cell_rollup`, `bob_available_state`,
  `bob_actor_cell_state` and `bob_ai_cell_state` are created in `bob`, with the
  same `BEGIN ATOMIC` bodies and the same grants: `bob_app` and
  `authenticated` on the four, `bob_ai_ro` alone on BObee's, nothing to
  `service_role`. `bob` has no default privileges; the revoke names every role
  anyway.
- They still call three helpers in `public`: `bob_source_key_unset()` and
  `bob_shift_is_live()` read no table, and `bob_availability()` is plpgsql,
  which records no dependency. All three survive the CASCADE.
- No caller in this repository reached them through PostgREST in `public`:
  they exist only in this PR. bob-web was not read from here (it is outside
  this repository, CLAUDE.md); whatever it writes against the spec should call
  `bob.bob_cell_state` and the others through the `bob` schema.
- **New guard, discovered:** `restoreCycleFindings` in `scripts/box-checks.mjs`,
  run by `scripts/box-check.mjs` and tested in `tests/p5-roles.test.mjs`. From
  `pg_depend`: no object in `bob` depends on an object outside `bob` (system
  schemas and extension members aside) that itself reaches `bob`. A rule,
  default, trigger, policy or constraint counts as its table. Seen red on the
  `public` layout with exactly one finding (`bob.v_ai_cell_state` →
  `public.bob_ai_cell_state()`), green after the move. Its probes create a view
  and a column default that reach `bob` through `public` (both found) and a view
  over `bob_source_key_unset()` (not found).
- **The lab-02 rehearsal read `bob.cell_catalog` as fixture rows.** Step 5's
  "sin filas del fixture en bob" expected every non-projection table in `bob`
  to be empty, and the catalog's 20 rows are configuration the chain seeds.
  `scripts/ensayo-migracion-lab.sh` now records the counts right after the
  chain is applied, before any fixture, and step 5 checks that `bob` is back to
  exactly those. Still discovered, and a fixture row left anywhere (including
  `organizations`) still fails it.
- **The rehearsal, end to end.** `probar-local.sh` with Supabase CLI 2.120.0,
  on this branch with PR #41 merged in (throwaway tree, not pushed): every case
  matches, the bob-alone restore included.

### Build choices — confirmed by Henry, 21 Nov

Henry confirmed all thirteen as built ("Confirmar todas"). The merge still
waits for Federico to accept 0.6 in task 6.

- **A feeder writes the zero only for a metric it has a counting path for**
  (the review of PR #40, approved by Henry). The first cut wrote zeros for
  every metric of `ZERO_RULES`, including `abandoned`, `disambiguation` and
  `abandoned_in_queue`, which the reference feeder never counts: it has no
  idle detection, no disambiguation event and no queue event. WhatsApp
  declares all three (with an idle bound), so every live, sealed bucket read
  "observed, none" even if an abandonment happened. `MEASURED`
  (`feeder/event-mapping.mjs`) now gates the zero: `resolved`, `escalations`,
  `response_time`, `interaction_duration`. The other three get no row and
  render `not_observed`. A metric joins `MEASURED` in the change that gives it
  a counting path. The tests see each `MEASURED` metric counted above zero from
  the fixture, no row at all for the others, and their WhatsApp cells
  `not_observed` on a live, sealed bucket. **3.7 must copy this:** no zero for
  a metric it does not count.
- A zero row's `session_count` is the metric's own denominator (closes in the
  bucket), not "the bucket's interactions".
- When a bucket has neither traffic nor a probe row, `liveness_source` falls
  back to `traffic` on an observed row (the row itself is the activity).
- The tenant's watermark for R3 is the greatest `source_watermark` across its
  projections.
- Channel-grain metrics carry `actor_type` NULL.
- UI-03 is asserted over every cell except `not_applicable`, which §3 gives no
  reasons.
- `no_ground_truth` is unconditional: there is no table for D-29's knowledge
  note yet, so `hallucinations` is `not_configured` everywhere.
- In the per-actor cells, `off_shift` comes before `pending` for a no-row cell,
  judged at `bucket_start`.
- `value` is the additive figure: the count, or `n` for durations.
- `bob_available_state` covers `user`, `asa` and `human`, the actors
  `bob_availability` already returns.
- Probe rows write `health_latency` and `health_errors` as 0.
- The claim BObee filters on is the one `bob_ai_ro`'s connection sets itself,
  the same shape as F-21.

### Performance

`EXPLAIN ANALYZE` on the fixture, tenant A, five channels:

| Frame | Cells | Time |
|---|---|---|
| 1 hour | 3,240 | 13 ms |
| 15 hours | 48,600 | 149 ms |
| 18 days | 1,399,680 | 3.4 s |

The first cut took 2.1 s for 15 hours. The planner inlined the per-channel
declaration CTE and ran the capability anti-join once per cell (32,400
loops); `declared AS MATERIALIZED` judges it once per channel, metric and
actor. Materializing `bob_cell_state` itself (spec §10) is not needed at this
size.

**Re-measured on 23 Nov, with the functions in `bob`** (Postgres 15.19, the
same fixture and frames). The plan keeps its shape: `declared` is materialized
once (270 rows), and the capability subquery runs 270 times, once per channel,
metric and actor, not once per cell. The deployed body, read back with
`pg_get_functiondef` and explained the way the table above was: 15 hours in
84 ms. The machine was loaded at the time (load average 35 to 52 on 8 cores,
from other projects), so calls through the function, five runs each, varied
widely, as the owner and as `bob_app` under the claim: 1 hour 17 to 316 ms, 15
hours 126 to 455 ms, 18 days 2.8 to 13 s. The minimums match the table; the
spread is the machine, not the move.

### Verified by sabotage

Each guard was seen failing, then restored and seen passing.

| # | Sabotage | Turned red |
|---|---|---|
| S1 | The sentinel re-implemented instead of calling `bob_source_key_unset()` | SR-2 `pg_depend` |
| S2 | Declared-absent moved after `pending` | FR-11, G8, the fuzz property |
| S3 | The mix reaches the degenerate metrics | The degenerate-metric test |
| S4 | `pending` ignores the current lag | R3, the fuzz property |
| S5 | The rollup sums every cell | FR-32 rollup, the sum test |
| S6 | BObee's function drops the claim filter | Tenancy R6 |
| S7 | The rollup with a plpgsql body | `pg_depend`, `BEGIN ATOMIC` discovery |
| S8 | The catalog loses `handled` | Catalog completeness |
| S9 | The feeder ignores `ZERO_PRECONDITIONS` | Preconditioned metrics, liveness and capability |
| S10 | Zeros without liveness | PR-10, the liveness test |
| S11 | A zero on an undeclared capability | The liveness and capability test |
| S12 | Actor types fixed per metric | The F-38 tests |
| S13 | Applicability ignored | The never-`user` test (F-33) |
| S14 | `ZERO_PRECONDITIONS` loses `abandoned` | Catalog equality, the abandoned test |
| S15 | The feeder drops the `MEASURED` filter | No row for an unmeasured metric; their cells `not_observed` |
| S16 | `MEASURED` gains `abandoned`, which nothing counts | The counting-path test, and the two above |

The fuzz test draws 160 seeded cases (lags, marks, mixes, capabilities) and
compares `bob_cell_state` with a JavaScript oracle of §3's order.

### Two Slice 2 guards caught the new files once they were tracked

Both scan tracked files only, so they stayed green until the commit.

- **The namespace-literal guard** read `'capability_not_declared:' || cap`
  and `'no_definition:' || …` as refs with a literal namespace. These are §3's
  reason codes, not refs. The guard now names the two reason prefixes it skips
  (`REASON_PREFIXES`), so a new one turns it red until someone looks. A new
  probe checks that a real namespace on the same line is still found.
- **The capability-from-type guard** split the fuzz test on `;` and found a
  channel insert naming `channel_type` beside a capability insert. The
  capability there is drawn at random. The insert now ends its statement, with
  a note saying so. The guard is unchanged.

### Counts

After merging `main` (with #35, #37, #39 and #41), on a fresh `supabase db
reset --no-seed` of a stack of its own: `pnpm test` 354 tests, 351 pass, 0
fail, 3 `todo` (with the move to `bob`, the restore guard and `MEASURED`). pgTAP over `supabase/tests/database`: 18 of 18. The shared stack was
not touched.

After merging `main` at `5600867` (#44, #45 and #46): 354 tests, 352 pass, 0
fail, 2 `todo` (#44 turned the installed-egress probe from a `todo` into a
test). pgTAP 18 of 18.

The rehearsal bench (`scripts/ensayo-migracion-lab/probar-local.sh`, CLI
2.120.0, a disposable copy of lab-02's identity stack) at `7542401`, after
`MEASURED` and the renumbering: every case matches, the bob-alone restore and
the nine sabotages included. Not a run on lab-02.

---

*Boss.Technology · BOb v1 · Internal only*

## F-46 · closed: the tenancy guard sees the tables a tenant is

The structural tenancy check discovered tenant tables by an `org_id` column,
so `bob.organizations`, keyed by its own `id`, was never checked, and
`bob_app` read it as empty (F-46). The guard now discovers it.

- **Discovered, not named.** `tenantRootTables()` (`tests/helpers/db.mjs`)
  finds every table, in any schema, whose single-column primary key is what
  some other table's `org_id` points to through a foreign key, and that
  carries no `org_id` itself. Today that is `bob.organizations`, keyed by `id`.
  Each row carries `tenant_key`, the column its policies must constrain.
- **Same checks.** `structuralFindings()` runs those tables through the same
  loop as the `org_id` tables: RLS enabled, at least one policy (or
  `DELIBERATE_DENY_ALL`), every grant to `bob_app` reached per command by a
  policy for that command, and every policy reachable by `public`, `anon`,
  `authenticated` or `bob_app` constrains the tenant key. The key was first
  matched as a word; the review below replaced that with a comparison against
  the claim.
- **Floor.** `tests/tenancy.test.mjs` asserts the discovery finds
  `organizations` keyed by `id`, so a discovery that goes empty fails first.
- **Meta probes**, in `public` and in `bob` (`tests/tenancy-meta.test.mjs`): a
  table keyed by `id`, pointed to by a child's `org_id`, granted SELECT to
  `bob_app` with only an `authenticated` policy (reported, "bob_app is granted
  SELECT but no SELECT policy reaches it"); and one with a `bob_app` policy
  that reads the claim but not `id` (reported, "does not constrain id").
- **Seen red.** With the old `structuralFindings`, all four probes fail (two
  per schema: the table was never looked at). With the new guard on the chain
  as PR #40 leaves it, the tenancy suite reports `organizations` for INSERT,
  UPDATE and DELETE (below). With the revoke applied and PR #40's
  `bob_app_reads_own_org` dropped, it reports `organizations` for SELECT, and
  only that.
- **Run.** Own local stack (`bob-v1-idkeyed`, port 61322), `db reset
  --no-seed` over the whole chain: `pnpm test` 359 tests, 356 pass, 0 fail,
  3 `todo`; pgTAP 18 of 18.
- **What it found on the way.** `bob_app` also held INSERT, UPDATE and DELETE
  on `organizations` since `20260902100300`, with no policy for any of them:
  RLS refused every write, the shape of F-43. Revoked in
  `20261121210000_organizations_read_only_for_bob_app.sql`. Nothing changes in
  behaviour: the operator creates and changes an organization through the
  service role, and nothing in this repository writes it as `bob_app`.
  **Confirmed** by Henry, 21 Nov ("Revocar"), over write policies on `id`.
  *After #40 merged (2026-11-25):* #40 already carried the same revoke as
  `20261121200200_organizations_read_only_for_bob_app.sql` (M-5, with
  TRUNCATE), so this branch drops its own copy when it merges `main`.
- **Not extended at first:** `truncateFindings` and `aggregateLeakFindings`.
  The review below extended both. TRUNCATE on `organizations` is not held by
  any application role today.

## F-46 · an independent review of PR #43, applied

Relayed by the session that owns the release, 21 Nov. Each point has a meta
probe in `tests/tenancy-meta.test.mjs` that fails against the guard as it was
and passes after.

- **Medium · naming the key is not constraining it.** The check accepted any
  policy whose expression mentioned the key as a word, so `id IS NOT NULL`,
  `->> 'id'` or `EXISTS (SELECT 1 FROM users u WHERE u.id = auth.uid())`
  passed for `organizations`. `constrainsTenant` (`tests/helpers/rls.mjs`) now
  splits the deparsed expression into the conditions AND-ed at its top and
  requires one of them to be, whole and unqualified,
  `key = ((auth.jwt() ->> 'org_id'::text))::uuid`. So a comparison inside a
  subquery, an OR, a NOT, a CASE, a COALESCE or an IS NOT TRUE does not
  count. USING and WITH CHECK are judged each on its own, and a policy with
  neither is a finding. Every policy in the chain already had that shape,
  `org_id` tables included, so the stricter rule holds for both kinds and
  nothing went red. Probes: a `bob_app` policy over a subquery on `u.id`, one
  with no expression (both in public and bob), and a table of expressions for
  the matcher, the review's examples among them.
- **Medium · roots reached only through a single-column primary key.**
  `tenantRootTables` (`tests/helpers/db.mjs`) now reads every foreign key in
  which `org_id` takes part, single or composite, to whatever unique key it
  references; the tenant key is the column `org_id` lands on, and a table
  reached through several keys carries them all (`tenant_keys`). Probes: a
  root reached through a unique `slug`, and one through `(region, org_id)` →
  `(region, id)`. An `org_id` with no foreign key names no table, and 22
  tables have none (the projections, the logs), so the check fails closed
  instead: tenant tables and no root is a finding. Probe: every foreign key on
  `org_id` dropped in a rolled-back transaction. A root that only FK-less
  columns point to is still not seen.
- **Low · `bob_feeder`.** It joins `bob_app` in the per-command reach check
  and among the roles whose policies must constrain the key. It holds no
  grant on `organizations`: `v_feeder_channel_map` is `security_invoker=false`
  (a definer view), so it reads `organizations` as the view's owner, not as
  `bob_feeder`; the review's premise that it reads it as invoker does not hold.
  Its grants on the projections are all reached by `public` policies. Probe: a
  table granted to `bob_feeder` that no policy reaches.
- **Low · `truncateFindings` and `aggregateLeakFindings`** include the roots,
  counted by their tenant key. Probes: TRUNCATE on a root granted to
  `bob_app`; a root whose policy lets `authenticated` count both tenants.
- **Low · the key is never a pattern.** It is compared as text, with no
  regular expression, and quoted before it goes into SQL. Cases: the keys
  `i.` and `(id`.
- **Run.** Own local stack, `db reset --no-seed` over #40's head (`2647fce`)
  plus this branch: `pnpm test` 376 tests, 374 pass, 0 fail, 2 `todo`; pgTAP
  18 of 18.
- **Found re-reading the fix, before it was reported.** The first cut
  (`59179a4`) searched for the comparison anywhere outside a subquery, so
  CASE, COALESCE and IS NOT TRUE passed; it stopped reporting a policy with no
  expression; and it counted the other tenant's organization row in
  `otherRows`, which made the "something to leak" floor of the aggregate
  check always true. All three have tests seen red against `59179a4`.

## F-27 · closed by (c): no egress extension may be installed

lab-02's rehearsal showed `http` and `pg_net` available and not installed,
before and after the chain. With that known, Henry closed F-27 by (c) on 21
Nov, over (b): a revoke from PUBLIC would not cover a later install.

- `egressFindings` (`scripts/box-checks.mjs`) reports each installed egress
  extension, in any schema, as a finding of its own ("pg_net is installed (in
  net); no egress extension may be (F-27)"), and still reports every function
  the three can EXECUTE beside it. The same function runs in CI
  (`tests/p5-roles.test.mjs`) and in `scripts/box-check.mjs`, so a box with
  either one installed fails "no egress from the database". The rehearsal kit
  reads that line, so it fails too.
- The probe that installs both and rolls back (pg_net in `net`, http in a
  schema nobody would guess) was a `todo`. It is now the seen-red test: it
  asserts both installs are reported. The suite's `todo` count drops by one.
- **Seen red:** with the install findings removed, that probe fails; restored,
  it passes. On the chain, with nothing installed, the guard is green.
- **Run.** Own local stack (port 61322, not the shared one), `db reset
  --no-seed` over `main`'s chain: `pnpm test` 302 tests, 300 pass, 0 fail,
  2 `todo`; pgTAP 18 of 18.
- Nothing is uninstalled or revoked by a migration. If a box ever needs one of
  them (self-hosted Supabase installs `pg_net` for webhooks), that is a new
  decision, not a guard to relax.
- **Measured on lab-02 only.** On model-01 and Febor it is not known whether
  either extension is installed. Their first window runs the box check, and a
  red "no egress from the database" there is a finding to rule on before going
  on, not something to uninstall in the window.

## F-27 · the egress guard fails closed (review of PR #44)

An independent review found, high: the guard that closed F-27 named two
extensions, `http` and `pg_net`, so `dblink`, `postgres_fdw`, `wrappers` or an
untrusted language opened a way out and "no egress from the database" still
read ok. It enumerated what is dangerous instead of failing on what is not
known.

- `egressFindings` (`scripts/box-checks.mjs`) now fails on any installed
  extension outside `APPROVED_EXTENSIONS`, on any row in `pg_foreign_server`,
  and on any untrusted language other than `c` and `internal`. CI and
  `scripts/box-check.mjs` run the same function. `EGRESS_EXTENSIONS` remains
  only to list who could EXECUTE what; the verdict does not read it.
- **Where the approved list comes from.** `SELECT extname FROM pg_extension`
  after `supabase db reset --no-seed` of `main`'s chain, on
  `public.ecr.aws/supabase/postgres:15.19.0.002` (CLI 2.119.0):
  `pg_stat_statements`, `pgcrypto`, `plpgsql`, `supabase_vault`, `uuid-ossp`.
  No migration creates an extension, so all five are the image's. The same
  catalog had no foreign server and no untrusted language but `c` and
  `internal`. CI (CLI 2.120.0, a full `supabase start`) asserts the same.
- **Seen red.** Four probes, each installing for real and rolling back, fail
  against the guard as merged in #44 and pass now: `dblink`; `fuzzystrmatch`
  (an extension nobody would name); a `postgres_fdw` foreign server; an
  untrusted language, which needs a superuser and so runs as the local
  stack's `supabase_admin`.
- **Run.** Own local stack (port 61322), `db reset --no-seed` over `main`'s
  chain: `pnpm test` 306 tests, 304 pass, 0 fail, 2 `todo`; pgTAP 18 of 18;
  `box-check` ok on egress. The rehearsal kit was not run.
- **Not covered:** what a superuser can do without installing anything
  (`COPY … TO PROGRAM`, a C function loaded by hand), and what an approved
  extension could do.
- **Likely red on model-01 and Febor** (noted for PR #46, since merged). F-27 above records
  that self-hosted Supabase installs `pg_net` for webhooks, and only lab-02
  was measured. A box built that way fails this check, and a self-hosted image
  may install others outside the five (`pg_graphql`, `pgsodium`, `pgjwt` are
  possible; none was measured). Read `SELECT extname FROM pg_extension` on
  each box before relying on this check there. lab-02's full list is not
  recorded either, only `http` and `pg_net`, so its recorded green predates
  this guard. Adding an extension to the list is Henry's decision per
  extension, per box, before that box's window.

### Second review of PR #47, applied

Relayed by the session that owns the release, 23 Nov. Nothing high.

- **Medium · the rehearsal kit.** `scripts/ensayo-migracion-lab.sh` still
  read the egress line as "over what is installed" and its header spoke only
  of `pg_net` and `http`. The header, the step-6 label and its comment now say
  the check fails closed, and that a box with an extension outside the five
  is red on purpose, the run with it: lab-02's 41/41 predates this guard and
  its full list was never recorded, so a rerun there may be red until each
  extension is ruled on. The kit now records every installed extension, at
  the start and after the chain. Not run: there is no lab-02 window here.
- **Medium · the text.** P5 §3.2 said the five were "the Supabase image"'s.
  They are the local CLI image's; self-hosted installs `pg_net`. §3.2 now says
  so, with the expected red on model-01 and Febor and that each extension per
  box is Henry's call before its window. The §6.3 matrix row for this guard
  states what it asserts now.
- **Low · box-check.mjs end to end.** No test ran the script. One now does,
  as the operator would, against a scratch database on the same cluster
  (`bob_box_check_e2e`, created and dropped by the test) holding the least a
  box has, so every other check is green: exit 0, then `fuzzystrmatch`
  installed, `FAIL  no egress from the database` and exit 1. The suite's own
  database could not serve, its two tenants make "one organization" fail.
  Seen red: with egress findings left out of the exit code, it fails on
  `0 !== 1`; restored, it passes.
- **Low · noted.** The check reads only the database it connects to:
  `pg_extension` and `pg_foreign_server` are per database, so an extension in
  another database of the same cluster is not seen. BOb's boxes hold one.

## O-3 · the chain applied by its own owner — measured, decided

D77 (Henry, 24 Nov) puts BOb beside the box's apps, on the box's database and
GoTrue, with one schema per neighbour app, and its §2.8 names the owner
`bob_migrador`. Objection O-3: the chain is applied today by `postgres`, which
can touch every schema, `auth` included. Measured in CI on PR #48, a Supabase
stack started with no migration: `bob_migrador` applies 12 of the 33 files and
stops at 21. Five causes, none cleared by a grant D77 allows: creating in
`public` (17 files), the trigger on `auth.users`, the `supabase_realtime`
publication, `CREATE ROLE` and `CREATE SCHEMA IF NOT EXISTS`. And the one grant
that is needed outside `bob`, USAGE on `auth`, only `supabase_admin` can give,
not `postgres`. The table, `bob.sql`'s measured content and the guard are in
P5 §6.2, "Applied by `bob_migrador`". The guard is
`scripts/owner-chain-check.mjs`, a CI job that Henry has still to make a required check.

Decided by Henry on 2026-11-24, in the Relevo chat: «postgres una vez, luego
migrador». On the USAGE grant on `auth`: «Nota en D77: ese grant con
supabase_admin»; the note is D77 77.21 and 77.22 (bzzz#442, `b483d7b9`).
Pending, no date: a baseline migration that does not leave `bob`, after 0.6.

### O-3 · independent review of PR #48, applied

A review at `89e6f78` found that the check measured a state no box will have.
Each point was verified first:
- The O-3 job is not a required check: `main` requires four. The text now says
  it is still to be made one by Henry.
- Phase B ran over a `bob` the fallback had given to `bob_migrador`. On a box,
  `postgres` applies the install chain and owns all of `bob`, so the
  migrations of PR #40 and PR #43 would have stopped with 42501. Nothing said
  how ownership passes.
- A new migration dated before the cut-off fell in phase A, past every check.
- An edited install file passed, since only names were compared.
- The file regex was narrower than the CLI's.
- The footprint missed privileges on objects, `rolreplication`, members of
  the role, and other databases.
- `GRANT bob_migrador TO postgres` was permanent.
- The warning regex missed «not all privileges were granted».

Now:
- `postgres` applies the install chain, a closed list with sha256 hashes
  (`supabase/provision/install-chain.sha256`).
- `bob` and everything in it pass to `bob_migrador`, idempotently. At first
  `supabase_admin` did this, since CI ran Postgres 15. After the second
  review it follows Bzzz's alta (bzzz#450): `postgres` does it, in one
  transaction, on 17.6.1.136.
- Every other migration the CLI would apply runs as `bob_migrador` alone,
  whatever its date.
- The footprint reads `pg_shdepend`, with memberships both ways. Nobody is
  granted membership.

Not measured:
- Postgres 17 (F-37). On 16 and later the creator of a role gets ADMIN on it.
- What `bob` opens to `anon` or PUBLIC. Pending.

P5 §6.2 has the detail and the red runs.

### O-3 · second independent review of PR #48, applied

The review at `a041bd3` confirmed the earlier fixes. Each new point was
verified first:
- **A, blocking.** The hand-over broke `bob.proj_ensure_partition`. It is
  SECURITY DEFINER, and after the hand-over it runs as `bob_migrador`, which
  cannot execute `public.bob_grant_projection` (EXECUTE revoked from PUBLIC).
  The feeder would have failed with 42501 on the first new month. Fixed with
  a grant in `supabase/provision/bob.sql`, which is Bzzz's `config/supabase/vecinas/bob.sql`, kept identical. It is part of the expected footprint. The check now
  finds any definer in `bob` that calls a function outside it without
  EXECUTE, and creates a new month as `bob_migrador`.
- **B.** The install list could be edited in the same PR. Now a CI step fails
  on any change to it unless it carries the label `install-chain-change`,
  applied by the login in the repository variable `INSTALL_CHAIN_APPROVER`,
  for Henry to set. A CODEOWNERS file was not chosen: it binds only with
  required reviews, and `main` has none.
- **C.** The box procedure did not exist. It is now
  `scripts/instalar-bob.sh`, and CI runs it unchanged. The CLI cannot push as
  `bob_migrador` (42501 on `supabase_migrations`, shared). So step 3 applies
  each file with `psql` as `bob_migrador`, and `postgres` records it.
- **D.** The reader check now also follows a function's own `search_path`.
  Names built with `EXECUTE format(…)` stay unseen.
- **E.** What `bob` opens to `anon`, `authenticated` or PUBLIC is still
  pending.

Measured as well:
- Default privileges, with or without a schema: both show in the footprint.

Aligned with Bzzz's alta (bzzz#450, measured on `supabase/postgres:17.6.1.136`).
In that alta, `postgres` does the hand-over inside one transaction. It takes
`GRANT bob_migrador TO postgres WITH INHERIT FALSE, SET TRUE` and CREATE on
the database for `bob_migrador`, and revokes both before the COMMIT. That
works because on Postgres 16+ the creator of a role holds ADMIN on it.
`supabase_admin` only grants USAGE on `auth` (77.22).

`supabase/provision/` in BOb-engine is now a CI stand-in for that alta. It
keeps the same names as `bob.conf`, the same order and the same transaction.
What counts on a box is the alta. The O-3 job runs on 17.6.1.136, checked from
the container. There, `postgres` holding ADMIN on `bob_migrador`, without
INHERIT or SET, is the one membership expected. The second job on stock 17 was
dropped.

Then the review of #450 asked for three changes, all now in #48:
- `instalar-bob.sh` uses the alta's names (`MIGRADOR_USUARIO`, `MIGRADOR_CLAVE`,
  `MIGRADOR_HOST`, `MIGRADOR_RED`) and its path,
  `/opt/bob/secrets/migrador.env`.
- `instalar-bob.sh` never sets the password and creates no role or schema.
- `supabase/provision/bob.sql` is the base of #450's
  `config/supabase/vecinas/bob.sql`, PR-4 EXECUTE included, kept identical.

### O-3 · third independent review of PR #48, applied

The review at `203da29` (CI green at `8e95759`) raised three points. Each was
verified first.

- **1 · A PR that edits the workflow switches the control off.** True: the
  list guard is a step of `ci.yml`, and the same PR can change it.
  - `.github/CODEOWNERS` puts `.github/`, `scripts/owner-chain-check.mjs`,
    `scripts/instalar-bob.sh` and `supabase/provision/` under Henry. It binds
    only when code-owner review is required on `main`, which is Henry's
    setting.
  - The approval is bound to the list. The step reads the label
    `install-chain-change` from the PR at run time, not from an event, and
    requires a comment by `INSTALL_CHAIN_APPROVER` naming the sha256 of the
    exact list under test. Any push that touches the list changes that hash.
    A review was not used: GitHub does not let an author approve their own
    PR, and Henry authors these.
  - The workflow declares `permissions: contents: read, pull-requests: read,
    issues: read`.
- **2 · `resto` applied files half-way.** True: `bob_migrador` applied a file,
  then `postgres` recorded it in a second connection; a failure between the
  two left a file applied and not recorded. Now one psql as `bob_migrador`
  reads, on stdin, the file, the CLI's `INSERT` into
  `supabase_migrations.schema_migrations`, and one `COMMIT`. For that,
  `bob.sql` gives `bob_migrador` USAGE on `supabase_migrations` and INSERT on
  `schema_migrations`, inside a `DO` that checks the table exists. This
  changed `bob.sql`. *Superseded by the fourth review below: the history moved
  to `bob.schema_migrations` and `bob.sql` is back to #450's.*
  - Before anything runs, a file is refused if it has a backslash outside a
    dollar-quoted body or comment, or transaction control other than one
    leading `BEGIN` and one closing `COMMIT`. All 33 current files pass (9
    bare, 24 wrapped); CI runs `instalar-bob.sh revisar` on every migration.
  - CI tests `resto` with sample files after the check: two good ones apply
    and are recorded, one failing on its second statement leaves neither its
    first statement nor a record, and one with `\!` is refused and its
    command never runs.
- **3 · The `postgres` password was in argv.** True: `POSTGRES_URL` carried it
  into `psql` and `supabase db push`, and `docker run -e PGPASSWORD` put
  `bob_migrador`'s into the container's `Config.Env`. Now both are read with
  `sudo` from files (`POSTGRES_ENV`, the alta's `migrador.env`), by key, into
  pgpass files, mode 600, in a private tmpfs directory removed on exit. The
  container gets that directory mounted read-only. No URL carries a password.

Not changed: `scripts/ensayo-migracion-lab.sh` still passes `PGPASSWORD` to
`docker exec -e`. That does not reach `Config.Env`, but it shows in the exec's
inspect while it runs. It is a follow-up.

### O-3 · fourth independent review of PR #48, applied

The review at `c2b05f7`, measured with psql on PG16, found three blockers and
four further points. Each was verified first.

- **B3 · the guard in front of `resto` could be bypassed, and psql ran a
  shell.** True. The awk guard did not know strings or `/* */` comments.
  Measured against it: `\!` between two `/* $$ */` comments, and between two
  `'$$'` strings, passed as "bare", and psql would have run them as Henry.
  `SELECT '--'; COMMIT;` and `/* -- */ COMMIT;` passed too, and `END WORK;`
  was not seen. Fixed by not parsing SQL:
  - `scripts/aplicar-migraciones.mjs` applies each file with node-postgres,
    one simple-protocol query, which runs SQL only;
  - a backslash anywhere in a file refuses it before it is sent;
  - a LOCAL value set before the file and read after it catches a file that
    ends the transaction however it is written. It is then not recorded and
    the run fails. The session is read-only by default, so nothing after that
    end writes. What ran before it stays committed, and the failure says so.
  - CI runs every case above as a sample file and sees each refused or
    caught, the shell never run, nothing recorded.
- **I1 and B1 · the history in a shared table.** True. INSERT on
  `supabase_migrations.schema_migrations` let `bob_migrador` record future
  versions for any CLI user, and the primary key answered which exist. And
  `bob.sql` stopped matching #450. Now `resto` records in
  `bob.schema_migrations`, owned by `bob_migrador`, made by its first run,
  with no grant to anyone (as opsRUN's `opsrun.schema_migration`). The CLI's
  history holds the install chain only. `bob.sql` is back to #450 at
  `7429eec`, byte for byte (`ad9adf91…2605`), and the check pins that hash.
  The check reads both histories: the chain in the CLI's, the rest in
  `bob.schema_migrations`, nothing outside the chain in the CLI's. With the
  CLI's history holding only the chain, `cadena` run again is a no-op,
  measured in CI.
- **I2.** An edited approval comment is not accepted (`created_at` must equal
  `updated_at`), and `\r\n` is normalised. *Superseded by B2 below: there is
  no comment any more.*
- **I3.** The approved digest covers the install list, `instalar-bob.sh`,
  `aplicar-migraciones.mjs`, `owner-chain-check.mjs`, `bob.sql` and the guard
  itself. A change to any of them needs the approval. *Kept under B2, with
  the cover discovered from `supabase/provision/` plus one list.*
- **I4.** Without tmpfs (`$XDG_RUNTIME_DIR` or `/dev/shm`, checked as tmpfs on
  Linux), the script stops. It no longer falls back to `/tmp`.
- **Minor.** `name` and the rest of the record go as bound parameters.
- **B2 · who signs the approval.** The `gh` the agents use is signed in as
  Henry's login, so an agent could write the comment. Henry decided: «Firma con
  llave que pide toque». Applied:
  - the comment approval is gone;
  - Henry signs the digest with `ssh-keygen -Y sign -n bob-install-chain` and a
    security key, through `scripts/firmar-instalacion.sh`, into
    `supabase/provision/aprobaciones/<digest>.sig`. A file, not a comment: it
    is reviewed, merged and kept on `main`, while a comment can change after
    the run that read it;
  - `install-approval.yml` runs on `pull_request_target`. Workflow, scripts
    and `firmantes_instalacion` come from `main`, and the PR is read through
    the API, never checked out;
  - the verifier accepts only `sk-` keys bound to the namespace and never
    `no-touch-required`, and fails closed with no key;
  - the format reuses Bzzz's `config/bob/firmantes_imagen` (`allowed_signers`,
    `namespaces=`, empty until Henry adds his key);
  - the digest covers `supabase/provision/` (minus `aprobaciones/`) and what
    `cubre-la-firma` lists; a test keeps that list under `CODEOWNERS`.

  Measured without a key, in `tests/install-approval.test.mjs`: the digest
  moves with each covered file and not otherwise, and the verifier refuses no
  key, a plain key that did sign, `no-touch-required`, a missing namespace and
  an unlisted signer. Not measured: a good signature by a real security key.
  Henry's key goes into `firmantes_instalacion` in #48 itself, since with an
  empty file on `main` nobody could sign its addition.

### O-3 · fifth independent review of PR #48, applied

The review at `0031b6a` found two blockers and four further points. Each was
verified first.

- **B2-1 · the digest did not cover code the box ran.** True. `resto` ran
  node with `pg` from `node_modules` after `pnpm install`, and neither
  `package.json` (a `preinstall` runs at install), the lockfile nor
  `supabase/config.toml` was covered. Fixed by removing what ran uncovered:
  `resto` applies each file with `psql -c` (one simple query, no metacommand,
  measured), with no node and no pnpm on the box; `aplicar-migraciones.mjs`,
  `huella-instalacion.mjs` and `NODE_IMAGE` are gone. The digest now covers
  `package.json`, `pnpm-lock.yaml`, `.npmrc`, `pnpm-workspace.yaml`,
  `.pnpmfile.cjs`, `supabase/config.toml` and every tracked `node_modules/`
  file, by mode, path and sha256. A directory in `cubre-la-firma`, a symlink
  and a submodule are refused. The record in `bob.schema_migrations` holds
  the file's sha256 instead of its text.
- **B2-2 · the signature was checked only in CI.** True, and CI can be
  spoofed. Now root's copy of `scripts/firma-instalacion.sh`
  (`/opt/bob/bin/firma-instalacion caja`) checks it on the box before
  anything runs, against `/opt/bob/firmantes_instalacion` (root's, 644), with
  the digest it computes itself; a dirty checkout or a missing signature
  installs nothing. `instalar-bob.sh` run directly hands itself to that copy.
  CI adds `edited` and `synchronize` and fails if the base is not `main`.
- **I-a · replay.** Henry signs the pair base → new, and the box keeps its
  last signed state (`/opt/bob/instalacion-firmada`); an approval whose base
  is not that state is refused.
- **I-b · how Henry signs.** `scripts/firmar-instalacion.sh <branch>` runs
  from a clean `main`, computes both digests with `main`'s script against the
  PR's ref, shows the diff of what is covered, asks before the touch, and
  signs in its own namespace (`bob-install-chain`). The key is not the one in
  `firmantes_imagen`.
- **I-c · bootstrap.** Documented in P5 §6.2: the key goes in #48 (later,
  in a PR with only that change), Henry checks the fingerprint against the
  physical key; `sk-` does not prove hardware, and FIDO attestation is not
  verified here (`-O write-attestation` keeps the proof).
- **I-d · the transaction check can be dodged.** True. The promise is
  lowered: a file that ends the transaction is detected and reported, not
  prevented. Comments, P5 and the CI bank say so.
- **Minor.** `huella-instalacion.mjs`'s `argv[1]` guard is gone with the
  file.

Measured in `tests/install-approval.test.mjs`, without a database: each
digest case, each refusal of the verifier, and `caja` refusing a dirty
checkout, a missing or foreign approval and signers that are not root's,
with nothing run. Not measured: a good signature by a real security key, and
`caja` on a real box.

### O-3 · sixth independent review of PR #48, applied

The review at `fa08b18` found one blocker and three further points, each seen
failing; each was verified first. The reviewer's design, which closes all
four at once, was applied, with one change noted.

- **B · `resto` installed migrations the signature did not cover.** True: the
  digest covered `supabase/provision/` and a list, not
  `supabase/migrations/`. A new `29990101000000_atk.sql` (`GRANT ALL … TO
  anon`) left the digest unchanged and ran under the old approval. Now the
  digest is the whole tree (all but `supabase/provision/aprobaciones/`);
  `cubre-la-firma` is gone. Symlinks, submodules and odd paths are refused
  anywhere. Every PR to `main` that changes anything needs Henry's signature.
- **I1 · `.gitattributes` with `eol=crlf`** changed what ran without moving
  the digest. Now nothing is read from a working tree: the box writes the tree
  byte for byte from the blobs (`git cat-file blob`), and hashes those bytes.
  *Changed from the proposal:* not `git archive`, which applies the tree's
  `.gitattributes` (eol, `export-subst`, `export-ignore`) and so can make what
  is written differ from the blobs.
- **I2 · the clean-checkout check failed open** (a corrupt index, rc 128 and
  empty output; `skip-worktree`; `core.fsmonitor` running code inside `git
  status`). The check is gone, since nothing of the checkout is read: the
  commit is fetched by its sha into a new repository of root's, with git run
  with no fsmonitor, hooks or untracked cache, and every exit status checked.
- **I3 · TOCTOU**: `caja` ran as Henry and exec'd from the working tree. Now
  `caja` runs as root, under `env -i` with a fixed `PATH` and five checked
  variables, and runs `instalar-bob.sh` from root's directory, 700, removed
  after.
- **I4 · state.** `/opt/bob/instalacion-firmada` must exist (Henry writes it
  once); `/opt`, `/opt/bob`, `/opt/bob/bin` and the script must be root's and
  not writable by others; the new state is written only after an install
  that ends well.
- **Minor.** `verify-required` is required and `cert-authority` refused;
  `cadena` needs the `supabase` CLI to be the version CI pins (2.120.0);
  approvals are named by the pair (`<base>-<nueva>.aprobacion`), so several
  can reach one digest; `resto` refuses a file holding a NUL byte (CI bank
  case added).

Measured in `tests/install-approval.test.mjs` with `caja-prueba` (the same
code, not as root, a directory for `/opt/bob`, any listed key): every case of
the review seen refused or harmless, the committed tree run from root's
directory with a clean environment, the state moved only after success. The
sixth-review case was seen failing with the digest made to skip the new
migration. Not measured: a real security key, and `caja` as root on a box.

### O-3 · seventh independent review of PR #48, applied

The review at `434d528` found nothing blocking. Henry decided when he signs:
«Al instalar en la caja». The box always demands the signature; the CI check
is informative («Install signature, informative (O-3)», never failing, never
required); the only required O-3 check is «Chain applies as bob_migrador
(O-3)». `firmar-instalacion.sh <commit> --base <commit>` now writes the
approval for the box's `/opt/bob/aprobaciones/` and commits nothing.

- **I1 · an approval cannot be revoked.** True. `caja` now shows the commit,
  the pair and the log (non-printing characters removed) and installs only if
  Henry types `instalo` at a terminal; and it refuses an approval of a digest
  or pair listed in `/opt/bob/aprobaciones-revocadas` (root's, required).
- **I2 · programs run as root from a PATH starting at `/usr/local`.** True
  (on the reviewer's machine `/usr/local/bin` is not root's). The PATH now
  puts system directories first, and every program `caja` or
  `instalar-bob.sh` runs, where found, must be root's and not writable by
  others along its whole path and through every link.
- **I3.** `#!/bin/bash -p`, `bash -p` on every re-exec, and P5 says never
  `SETENV` or `env_keep` in sudoers for this command: the connection settings
  now go as `VAR=value` arguments, not through sudo's environment.
- **Minor, all applied.** `transfer.fsckObjects` on the fetch, and
  `git-upload-pack` as the caller through `setpriv` (`SUDO_UID`); the
  connection files must be root's and not writable by others; a host starting
  with `-` is refused; `flock` on `/opt/bob/.instalando` and old `trabajo.*`
  removed; `instalar-bob.sh` checks it is root, in `/opt/bob/trabajo.*/arbol`,
  root's, not only that a variable is set.

Measured in `tests/install-approval.test.mjs` with `caja-prueba`. Not
measured: `setpriv`, `flock` and `caja` as root on a box, and a real security
key; ESTADO lists them as follow-ups.

### O-3 · final verification of PR #48, applied

The verification at `7f1da5c` found nothing blocking, two important points
and minors; each was verified first.

- **Settings not shown; passwords to any host.** True: `POSTGRES_HOST=evil` in
  a prepared command would have had root send `postgres`'s password away. The
  `instalo` screen now shows the settings and where passwords go, and root
  sends them only to loopback or a host in `/opt/bob/hosts-permitidos`
  (root's), checked in `caja` and again in `instalar-bob.sh`, for
  `POSTGRES_HOST` and the alta's `MIGRADOR_HOST`. `psql` runs with
  `PGREQUIREAUTH=scram-sha-256`; `cadena`'s `supabase db push` does not read
  it, and keeps the host check.
- **A listed set of programs.** True, against «discover, do not enumerate».
  Now every directory of the fixed `PATH` and `git --exec-path`, every file in
  them and every link target is checked; the comment no longer says «every
  program».
- **Minor.** The commit, the pair and the settings are shown again after the
  log; the connection files are checked along their whole path; `FIRMA_GID`
  must be non-zero; `firmar-instalacion.sh` writes under `$TMPDIR` by default;
  P5 says `instalo` is a last look, not proof of presence: the barrier is the
  signature.
- **Last check at `a54723b`.** Two importants, applied: every link on the
  `PATH` is checked hop by hop with `cadena_propia`, not only its final
  target; psql is called by its real binary (`/usr/lib/postgresql/<v>/bin/psql`,
  checked with its directory), not through `pg_wrapper`. P5 says what is not
  checked: shared libraries, the loader, what an interpreter loads, and `sudo`
  and the `#!/bin/bash -p` that run before any check. Minors: `resto` refuses
  a missing `MIGRADOR_ENV` file; a connection file readable by a group or
  others is refused; the screen shows `MIGRADOR_RED`; a `find` error on the
  `PATH` fails with its message; P5 says `PGREQUIREAUTH` does not act with the
  container's libpq 15.

- **Check at `c46d125`.** No blockers. Applied: `caja` fails when no psql is found, and
  `instalar-bob.sh` in a signed tree requires an absolute `BOB_PSQL`; the screen
  shows the `MIGRADOR_USUARIO` read from the file; the chain list is read once
  into a variable instead of `chain_files | grep -q` under pipefail.

## Slice 3 · Fitted to the O-3 install chain (#48)

Measured on 25 Nov: #40 merged without committing into #48 (`a54723b`), on
the box's image (`supabase/postgres:17.6.1.136`), a disposable local stack,
CLI 2.119.0. CI's pinned 2.120.0 was not used. Steps as #48's CI job runs
them: `instalar-bob.sh cadena`, `alta-ci.sql` with its `supabase_admin` half,
then `instalar-bob.sh resto`.
- **How the two migrations go in.** `20261121200000` and `20261121200100` are
  not in `install-chain.sha256`, so step 3 (`resto`) applies them as
  `bob_migrador`, after the chain, in version order, and records them in
  `bob.schema_migrations`. `2 applied, 0 already recorded.` Neither file has a
  backslash, both are under the 120 000-byte limit (10 KB and 32 KB), and
  their `BEGIN;`/`COMMIT;` are on their first and last lines, which `resto`
  blanks. `owner-chain-check.mjs`: `35 migration file(s), 33 in the install
  chain, 33 in the CLI's history, 2 in bob.schema_migrations`, no findings.
- **lab-02.** It has the chain through `20261121190000` from `db push`. With
  #48 in, `cadena` is a no-op there and `resto` applies only these two.
  Nothing renumbers.
- **The definer view runs as its owner.** With the files applied by
  `bob_migrador`, `bob.v_ai_cell_state` and `bob.bob_ai_cell_state()` are owned
  by it. `tests/slice3-cell-state.test.mjs` on that database: 45 of 45. The
  R6 tenancy tests read the view as `bob_ai_ro` under one tenant's claim and
  see its rows only, so `bob_migrador` can execute everything the view
  reaches.
- **One guard named the owner.** The R6 test "nothing else reads it"
  excluded `postgres` by name, and failed on that layout with `bob_migrador`
  listed. It now excludes the view's owner from `pg_class`, so it behaves the
  same on both layouts. Seen red: `bob_app` granted the view and the function
  by hand gives `['bob_ai_ro', 'bob_app']`. Revoked, green.
- **Not from #40.** On that layout the suites need a fixture loader that can
  write `bob` (`postgres` no longer owns it; they were run as
  `supabase_admin`). The F-44 default-privileges test then reads
  `supabase_admin`'s defaults. Both come from where the suite is run, not
  from the migrations.
- **Expected when `main` brings #48 into this PR.** One textual conflict,
  `ESTADO.md`. And #48's CI step "resto applies a file whole or not at all"
  asserts `^0 applied, 2 already recorded\.$` and says every migration is in
  the chain. With Slice 3 there are four recorded: the two Slice 3 files and
  the two samples. The tree digest also changes, so Henry signs a new
  base-to-new pair for each box before its window.
- **Done on 25 Nov, when #48 merged (`6d88bd6`).** `main` was merged in. It
  conflicted in `ESTADO.md`, `CHANGELOG.md` and this file, and all three keep
  both sides. The CI line no longer says `2`. It counts the files that are
  not in `install-chain.sha256` and expects `0 applied, <that> already
  recorded.`, so the next migration does not break it.

## Slice 3 · Independent security review of #40 (`cca541e`), applied

No blockers. Measured with two organizations: no cross-tenant read through
any cell function, and none through F-46's policy.
- **I-1 · the claim is the whole boundary of `v_ai_cell_state`, written down.**
  `bob.bob_ai_cell_state()` takes the tenant from `auth.jwt()`, which reads the
  GUCs `request.jwt.claim` and `request.jwt.claims`. Any role can set either
  one, even with `set_config` inside a SELECT. Measured by the review:
  `bob_ai_ro` with A's claim reads B's 918 rows after setting B's, and the
  singular `request.jwt.claim` takes precedence. Not usable today, because
  `bob_ai_ro` is NOLOGIN with CONNECTION LIMIT 0. P5 §3.3 and §4 now make three
  things the condition for giving it LOGIN (tasks 5.7 and 5.9): the model never
  composes SQL; the claim is set with `set_config(…, true)` per transaction;
  and `request.jwt.claim` is cleared in the same transaction.
- **M-1 · the R6 guard discovers.** "Only bob_ai_ro reads it" covered one view
  and one function, by name. It now covers every `v_ai_*` view, and for each
  one every SECURITY DEFINER function its rewrite rule depends on (from
  `pg_depend`). `aiViews()` used to drop a view without `org_id`, which left
  that view unchecked. Now such a view fails.
- **M-2 · owners.** Each `v_ai_*` view and its definer functions share one
  owner, either `postgres` or `bob_migrador`. A test checks that
  `v_ai_cell_state` has a definer function, so the owner check always has
  something to check. The R6 and F-46 groups also run in
  "Chain applies as bob_migrador (O-3)", on the database `bob_migrador`
  installs, with `supabase_admin` loading the fixture.
- **M-3.** P5 §3.3 said the `v_ai_*` views are invoker. They are definer (R6),
  and the text now says so.
- **M-5 · migration `20261121200200`.** It revokes INSERT, UPDATE and DELETE
  on `bob.organizations` from `bob_app`, granted in Slice 1. The only
  `bob_app` policy there is F-46's SELECT, so RLS already refused the writes.
  Nothing in BOb-engine or bob-web writes an organization as `bob_app`. The
  demo's signup and seed go through the service role. `resto` applies it as
  `bob_migrador` (`3 applied`).
- **Seen red**, each against the `bob_migrador` layout (17.6.1.136, local):

  | Sabotage | Caught by |
  |---|---|
  | `bob_ai_cell_state()` handed to `postgres` | the owner test, and "only bob_ai_ro reads it" |
  | `bob_app` granted the view and the function | "only bob_ai_ro reads it" |
  | a `v_ai_*` view with no `org_id` | discovery, and the name test |
  | `bob_app` granted UPDATE on `organizations` | the F-46 write test |

  Clean, before and after: 8 of 8. A first run was red on the guard itself:
  `regprocedure` prints a function without its schema when the schema is on
  the `search_path`. The function name is now built from `pg_namespace`.
- **To follow up, not built:**
  - **M-4.** `bob_available_state` answers the same for an organization that
    is not the caller's: it does not refuse a foreign `org`. It leaks nothing
    measured, but it does not say "not yours" either.
  - **M-6.** PUBLIC holds TEMP on the database, so any role can create
    temporary objects.

## O-3 · The install signature accepts a presence-only key (ADR 0001)

Henry decided on 26 Nov that the install approval is signed with the Secure
Enclave key of his Mac: there will be no FIDO2 key with a PIN. Measured that
day with `/usr/bin/ssh-keygen -Y sign -n bob-install-chain -w
/usr/lib/ssh-keychain.dylib`: the key is `sk-ecdsa-sha2-nistp256@openssh.com`,
resident; creating it with `-O verify-required` fails ("requested feature not
supported"); two test signatures carry flags 0x21 (UP on, UV off) and counter
1, and macOS asked for Touch ID both times. Under the rule of #51 no signature
of his could verify.

- **Amendment.** A line of `firmantes_instalacion` carries exactly one of
  `verify-required` (UP and UV, unchanged) or `presence-only` (UP only, said
  in the open). Neither, both, or one twice is refused, in `caja` and in
  `caja-prueba` alike. Everything else stands for `presence-only`: an `sk-`
  key, the namespace on the line and in the signature, no `no-touch-required`,
  no `cert-authority`, no other option. UV follows the line of the key that
  signed: a key on any `verify-required` line needs it, and a key on no line
  is refused before ssh-keygen runs.
- **What is given up.** The box cannot check that Touch ID was asked for; that
  rests on the Secure Enclave and on Henry's own record. The counter stays at
  1; `verificar` never read it. Going back: a FIDO2 key with a PIN, its line
  with `verify-required`, the `presence-only` line removed, a new ADR.
- **Seen red.** On main's script, 16 of the 20 new or changed cases fail (the
  four that pass are refusals main already made for another reason). With the
  fix, five sabotages, each red: a `verify-required` line no longer winning
  over a `presence-only` one for the same key (6 cases), both marks allowed
  (2), neither required (5), UP not checked (6), UV always required (4).
- **`firmar-instalacion.sh` signs with Henry's key.** It signed with
  `ssh-keygen -Y sign -f "${FIRMA_LLAVE:-~/.ssh/id_ed25519_sk}"` and no `-w`,
  so it could not reach a resident Secure Enclave key. Now `--llave` (or
  `FIRMA_LLAVE`) is required and no key is assumed; `--proveedor` (or
  `SSH_SK_PROVIDER`) goes to ssh-keygen as `-w`; `--ssh-keygen` (or
  `FIRMA_SSH_KEYGEN`) picks the program, for Apple's `/usr/bin/ssh-keygen`.
  After signing it runs `verificar` against main's signers file and reports a
  signature a box would refuse instead of «Signed». Tested with a stand-in for
  ssh-keygen that signs with an emulated key and records its arguments: the
  six new cases fail on the old script; three sabotages (no `-w`, the old
  default key, no self-check), each red.
- **Not measured:** a signature by Henry's Secure Enclave key through
  `firmar-instalacion.sh` and `verificar` (needs his Touch ID).
- **Independent security review of `ca7239d`, applied (docs only).** The code
  is unchanged. ADR 0001 and the header of `firmantes_instalacion` claimed
  more than a box checks. With `/usr/lib/ssh-keychain.dylib`, the flags byte
  and the counter are most likely set by that library, which is macOS
  software, not by the Secure Enclave, which only signs a P-256 digest. The
  signs: the counter is always 1 and the flags always 0x21. So for this key
  the UP a box checks is close to a constant. This is inferred, not
  measured. The measurement, for Henry: a test key made with this provider
  and `-O no-touch-required`, to see whether its signatures also carry 0x21.
  What shows a person was there is the key's access policy and macOS's
  prompt, and no box sees either. The prompt does not show what is signed.
  `firmar-instalacion.sh` printing the diff, the two digests and the
  ssh-keygen command is a partial mitigation. The `caja-prueba` test was
  renamed to say it checks parsing only: flags are not read there.

## O-3 · `cadena` reaches a box database without TLS

Where it was found: lab-02, 26 nov, the first `cadena` run by
`firma-instalacion caja` with `POSTGRES_HOST=172.19.0.3` (the address of
`bzzz-supabase-db` on the box's docker network). After «instalo», step 1
failed: `failed to connect to host=172.19.0.3 user=postgres database=postgres:
tls error (The server does not support SSL connections)`, and the CLI's hint
«Set sslmode=disable on the connection string». The box's database has
`ssl` off. `psql` was fine (libpq's default `sslmode=prefer` falls back to
plain text); the Supabase CLI wants TLS from any host that is not loopback.
Nothing was applied; lab-02 stays at its base.

- **The fix (Henry's decision).** `instalar-bob.sh cadena` pushes with
  `?sslmode=disable` on its `--db-url`. The password does not leave the
  server: `PG_HOST` is loopback or a host in `/opt/bob/hosts-permitidos`,
  root's, which is the box's own docker network. The CLI does not read
  `PGREQUIREAUTH`, so that host check is what guards the password, as
  before. `scripts/ensayo-migracion-lab.sh` already pushed this way.
- **Every connection in the install path, searched.** Searched for the CLI's
  connections (`--db-url`, `db push`, `db diff`, `migration`, `link`,
  `inspect`) and for connection strings and `sslmode` across the repository.
  In the install path (`firma-instalacion.sh`, which runs only
  `instalar-bob.sh`, and `instalar-bob.sh`), the one CLI connection is that
  push. The rest are `psql` (libpq, `prefer`): `as_postgres`, and `resto`'s
  `psql` as `bob_migrador` inside the database's own image. The install path
  runs no node.
- **Tests, each red on `main`'s script.** The stub `supabase` of «the empty
  base, against the database» records its arguments; a new case requires
  every connection string it gets to say `sslmode=disable`. CI's
  «Chain applies as bob_migrador» now runs step 1 over the db container's own
  address and port 5432, not loopback, after checking that `SHOW ssl` there
  is `off`: the box's case. The later `cadena` run again still goes over
  `127.0.0.1`.
- **The tree's digest changes:** Henry signs again for lab-02.

## Who may sign in · A BzzzBX session takes a viewer seat (`bob.claim_viewer_seat`)

Henry, 26 Nov, on Bob-New P-1: «para entrar al bob deben tener el login de
bzzzbx si esta loguea al bzzzbx puede entrar al bob … se quita el login de bob
asi debe funcionar en todas las cajas», and for an account with no row, «Alta
sola, como viewer». He chose the engine function over provisioning each person
by hand («A: función en el engine»). This changes the 21 Nov ruling «no row,
403» for an account with no row only. A row with `active = false` still gets 403,
and `admin` and `analyst` are still given by `scripts/provision-user.mjs`.

- **The door.** Migration `20261126100000_claim_viewer_seat.sql`, and
  `20261126110000_claim_viewer_seat_lower_email.sql`, which replaces the body
  so the email is stored in lower case (review of #59; same signature and ACL).
  `bob.claim_viewer_seat(p_user uuid, p_email text) → boolean` is SECURITY
  DEFINER with a pinned `search_path` (`bob, pg_temp`), and `bob_app` alone
  holds EXECUTE: it is revoked from PUBLIC, anon, authenticated, service_role,
  bob_feeder and bob_ai_ro by name. It inserts `(p_user, claim org_id, p_email,
  'viewer', true)` with `ON CONFLICT DO NOTHING`. It never takes a role or an
  organization from the caller. It stores the email trimmed and in lower case. It does nothing with no claim, an unknown
  organization, no id or a blank email. A row that exists, by id or by email,
  in this organization or another, inactive or not, is left as it is. `bob_app`
  still holds no INSERT on `bob.users`.
- **Where the GoTrue check lives.** The function reads nothing outside `bob`.
  Reading `auth.users` would need a grant on schema `auth` from
  `supabase_admin`, beyond `bob_migrador`'s O-3 footprint (USAGE on `auth`
  only): a change to Bzzz's `bob.sql` and a `FUERA=` line. That grant would
  widen the owner's reach to every GoTrue account. The database cannot verify a
  session anyway: it already trusts `bob_app` for the organization claim. So
  the id and email are the ones GoTrue answers to bob-web's `getUser` on every
  request, as for the 403 check today. That is the proposal; Henry signs it.
- **Tests, each seen red first.** In `tests/users-access.test.mjs`:
  - a new account gets an active viewer row in the claim's organization, and a
    second visit changes nothing;
  - an active admin stays an active admin;
  - an inactive analyst row stays inactive analyst;
  - another organization's row is untouched, and so is an email held by
    another account;
  - no claim, an unknown organization, a null id, or a null or blank email
    each make nothing;
  - the function's signature takes no role and no organization, and its
    search_path is pinned;
  - only `bob_app` executes it.

  pgTAP in `users_access.test.sql`: the function exists, is a definer, and
  `bob_app` executes it while anon, authenticated and service_role do not.
  Direct INSERT stays refused.
- **The tree's digest changes (O-3):** Henry signs a new approval for each box.
  The function lives in `bob`, so Bzzz's `bob.conf` needs no `FUERA=` line.

## Demo seed for lab-02 (`scripts/demo/`), outside the chain

Henry, 27 Nov: BOb should show content in lab-02 before Monday, with invented
data shaped like a medium business, and nothing of it may reach a customer box.
Nothing in the contract changes. Recorded here because the seed found two
things about the boxes:

- **`postgres` is not a member of `bob_app` or `bob_feeder`.** The chain never
  grants it; the suite grants it in each test file. A script that wants to
  write as the feeder or the application from the box's `postgres` login has
  to take the membership. The seed borrows it inside its own transaction
  (`GRANT bob_app TO <name>`, by name because of F-35) and revokes it before
  COMMIT; a ROLLBACK removes it too. A membership that already existed stays.
- **Without `organizations.telemetry_started_at`, every cell is
  `not_configured`** (`telemetry_not_started`), whatever the projections hold.
  The seed does not set it: `bob_app` cannot write `organizations`, and the
  column is set once and never changed (it also freezes the slug). The seed's
  summary warns when it is NULL. Whether lab-02's organization gets it is
  Henry's call; the PR asks.

- **A destination flag proves nothing about the database.** An independent
  review of #61 found that `--caja lab-02` only checked the hostname of the
  machine running psql. The database now has to say it: G8 requires the
  organization's `settings.bob_demo_caja` to equal the destination. Only
  Henry sets it, by hand, in the lab box. A customer box has no such key, so
  the guard fails closed.
- **ON DELETE CASCADE reaches rows the seed never wrote.** `actor_shifts`,
  `actor_channel_skills`, `actor_ref_history` and `member_refs_seen` cascade
  from actors and channels. Before deleting, `--quitar` reads every foreign key
  to `bob.channels` and `bob.actors` from the catalog, and G9 refuses if any
  row the seed did not write hangs off a demo channel or actor.
- **Correction, 27 Nov: on Postgres 16+ membership is not the right to
  `SET ROLE`.** The first bullet holds on CI's 15. On lab-02 (17.6) `postgres`
  IS a member of `bob_app` and `bob_feeder`: `supabase_admin` granted it when
  `postgres` created them under CREATEROLE, with `admin_option = t`,
  `inherit_option = f`, `set_option = f`. The same row appears on a fresh
  local stack on `17.6.1.136`. G5 asked `pg_has_role(…, 'MEMBER')`, got true,
  lent nothing, and the dry run on lab-02 died at `semilla.sql`'s first
  `SET LOCAL ROLE bob_app` (`permission denied to set role`), with nothing
  written. G5 now asks for `'SET'` on 16+ (`'MEMBER'` on 15, where membership
  always allows it). When it is missing, `postgres` grants itself the role
  `WITH INHERIT FALSE, SET TRUE GRANTED BY postgres`, which its ADMIN option
  allows. `devolver.sql` revokes only that grant (`REVOKE … GRANTED BY
  postgres`) before COMMIT, so `supabase_admin`'s grant stays as it was.
  Without ADMIN there is no grant to make, and G5 refuses. `--quitar` goes
  through the same G5, so the fix covers it too. CI's main stack is 15 and
  cannot show this, so the job on the box's image ("Chain applies as
  bob_migrador") runs the case, and a skip there fails. Seen red against the
  previous G5 on a local 17.6 stack, with lab-02's exact error.

The seed writes channels, capabilities, mix, actors and refs as `bob_app` under
the organization's claim, and the projections as `bob_feeder`, creating the
months through `bob.proj_ensure_partition`, as the feeder would. Every row is
marked (`feeder_version = 'bob-demo/1'`; channels `demo-…` with
`adapter_kind = 'synthetic'` and `config.bob_demo`; actors `demo-…` with
`attributes.bob_demo`), and `--quitar` deletes only marked rows. It refuses
outside lab-02 (or a loopback database for the suite), with more than one
organization, with any projection row or interaction it did not write, and as
an API role or a role that reads under RLS. `tests/demo-semilla.test.mjs`
covers each guard; each was seen red by sabotage.

The files live in the repository tree, so merging changes the digest an
install approval covers, as any commit does. Febor installs the signed commit
`00f79b7`, and the seed reaches lab-02 by copying `scripts/demo/` alone. Nothing
in the install path names it; the test asserts it.

## Rehearsal uninstall of model-01 (`scripts/ensayo/`), outside the chain

Febor goes on Monday 30 Nov in one step, from the empty base to `544fe970…`
(engine `00f79b7`) with the approval `e3b0c442…-544fe970…`. model-01 reached
the same digest in two steps. To rehearse Febor's exact path there,
`scripts/ensayo/desinstalar-bob.sh` leaves model-01 as it was before its first
install. It runs only on model-01, by Henry, as root; nothing in the install
path names it. Nothing in the contract changes. Recorded here because
measuring what the first install leaves found these things about the box
layout. The measurement compared a fresh `17.6.1.136` stack with the same
stack after `cadena`, the alta's CI stand-in, `resto`, B8 and B8b:

- **The alta's `GRANT USAGE ON SCHEMA auth TO bob_migrador` can only be
  removed by `supabase_admin`.** It is granted as `supabase_admin` (77.22). As
  `postgres`, `REVOKE` quietly removes nothing (`no privileges could be
  revoked`), `DROP OWNED BY bob_migrador` leaves it, and `DROP ROLE
  bob_migrador` fails on it. The uninstall therefore opens its one transaction
  as `supabase_admin`, as the alta does. It runs everything else under `SET
  LOCAL ROLE postgres` or as the owner of `bob`, and resets only for that
  REVOKE. It never uses the service role.
- **The chain changes four things outside `bob` that `DROP SCHEMA bob CASCADE`
  does not undo:**
  - 25 functions in `public`, owned by `postgres` (`bob_*`, `update_updated_at`,
    `cap_alert_log`, `enforce_slug_immutability`, `custom_access_token_hook`).
    `public.bob_outbox_drain` goes with the cascade (F-47).
  - `USAGE` on `public` for `supabase_auth_admin` (`20260606120001`) and for
    `bob_app`, `bob_feeder` and `bob_ai_ro`. The uninstall leaves
    `supabase_auth_admin`'s (see the second review below).
  - `postgres`'s default privileges in `public`: `20261121170000` took TRUNCATE
    from `anon` and `authenticated`. The uninstall grants it back, so the
    catalog matches the fresh one.
  - The schema `supabase_migrations`, which did not exist before the first
    `cadena` (B0 measured it absent on model-01 and Febor).

  The four `bob` tables in `supabase_realtime` leave the publication with the
  cascade. The publication stays.
- **The ADMIN rows for `postgres` (16+) go with `DROP ROLE`.** Each role the
  chain creates under CREATEROLE leaves `bob_* → postgres` with `admin_option =
  t`, `inherit_option = f`, `set_option = f`, granted by `supabase_admin`. The
  uninstall lists them as expected; any other membership stops it.
- **Nothing in `auth` is BOb's.** The chain creates no users and no claims:
  `on_auth_user_created` is created by `20260606120000` and dropped by
  `20261121130000`. Bzzz does not use BOb's custom access token hook.
- **`pg_identify_object` gives no schema for defaults, constraints, triggers,
  policies or rules.** A dependency guard that trusts its `schema` column sees
  every column default of `bob` as foreign. The uninstall reads each object's
  namespace from its own catalog (`pg_attrdef.adrelid`, `pg_trigger.tgrelid`,
  `pg_policy.polrelid`, `pg_rewrite.ev_class`, and so on). A Bzzz view over
  `bob` shows up as its `_RETURN` rule, and stops it (G6).
- **The rehearsal differs from Febor at B6, on Bzzz's side.** Bzzz has no way
  to remove a neighbour. The network `bzzz-vecina-bob` and the neighbours'
  pg_hba stay on model-01, so the alta there exits 0 without `--reiniciar`;
  on Febor it exits 3 the first time and asks for `--reiniciar [ventana]`.
  `BZZZ_HOST_BOB` (B10) can be removed with Bzzz's own commands. The script
  prints them, and does not run them.

The uninstall is fail-closed. The map is the migrations of the installed
commit, whose digest must equal `instalacion-firmada`. Anything not in the map
stops it before anything is written: a file, a container, a role, a grant, a
dependent object, a CLI history version. The transaction rebuilds the plan and
compares its md5 with the one shown. Before COMMIT, and again after it in a
new session, `cadena`'s empty-base check (`BOB_BASE_VACIA=1`) must find
nothing. If the transaction fails, `/opt/bob`, `/root/bob-install` and
`bob-web` are put back.

`tests/ensayo-desinstalar.test.mjs` runs in its own CI job on the box's image.
After `--ejecutar`, the catalog equals the pre-install one line for line, with
Bzzz's planted objects (another neighbour, an `auth` account, a table and a
function in `public`) untouched. A real `instalar-bob.sh cadena` from the
empty base then accepts the database. Each guard was seen red by sabotage.

### Rehearsal uninstall · independent security review of #64 (`e13452b`), applied

- **`DROP SCHEMA supabase_migrations CASCADE` skipped the dependency check.**
  G6 looked only at what hangs from `bob` and from the `public` functions. A
  Bzzz view, foreign key or function over `supabase_migrations` would have
  gone with the cascade, silently. The CLI history schema and everything in it
  now join the map that the dependency check reads, and a foreign view over
  `schema_migrations` stops the run.
- **`public` functions were matched by name alone.** Any `postgres`-owned
  function in `public` with a name from the migrations would have been
  dropped, whatever its arguments. That includes generic names like
  `update_updated_at` or `custom_access_token_hook`. The map now holds the
  exact signatures the chain creates, read from the migrations (input types
  only, without parameter names, defaults or OUT) and resolved with
  `to_regprocedure`. Any other overload of the same name is unknown, and the
  run stops (G7). A signature that cannot be resolved does not count as the
  chain's, so it fails closed.
- **The README's recovery misled after a death between COMMIT and `rm`.**
  Putting `/opt/bob` back there would declare `544fe970…` over an empty
  database. Right after COMMIT the script now writes `BASE-YA-VACIADA` into
  each folder it set aside. The next run reads that mark before anything else
  and stops, saying to delete them, not restore them. The README checks the
  mark and `to_regnamespace('bob')` before any `mv`. Tested by killing the run
  at its first `docker rm`.
- **The clone was read twice** (once for the digest, once for the map). It is
  now copied once into the script's own folder (`git clone --no-checkout
  --no-local`), and both come from that copy. Not `--bare`: with
  `safe.bareRepository=explicit`, git will not open a bare repository by `-C`.
- **`rm -rf` now carries `--one-file-system`.** On a box a `rm` without it
  stops the script; only test mode falls back, on a machine whose `rm` lacks
  it.

Each fix has its own test, and each was seen red by sabotage.

### Rehearsal uninstall · second review of #64 (`915c950`), applied

- **`supabase_auth_admin`'s `USAGE` on `public` is left in place.** The chain
  grants it as `postgres` (`20260606120001`), but Postgres records the grantor
  as `pg_database_owner`. It would record the same grantor if Bzzz granted it
  as `supabase_admin` for an auth hook of its own. So the grantor cannot tell
  BOb's grant from Bzzz's, and revoking Bzzz's would break the portal's
  sign-in. Stopping on it instead would block every run on model-01, where
  BOb's grant is always there. The uninstall keeps the grant, says so in the
  plan, and prints the `REVOKE` for Henry to run once he has checked that no
  Bzzz auth hook lives in `public`. The chain grants it again without error.
  The test plants that grant before BOb's install, as Bzzz would, and the
  catalog after `--ejecutar` still equals the pre-install one line for line.
- **After a `kill -9`, the script's `psql` can outlive it and COMMIT later.**
  Every session of the script now carries `application_name =
  desinstalar-bob`. Before reading the mark or the database, the README's
  recovery waits until neither the `docker exec … psql` process nor a
  `desinstalar-bob` row in `pg_stat_activity` remains. If one hangs, it can be
  cut with `pg_terminate_backend`. The test holds the script's transaction on a
  lock and finds it there by that name.

### Rehearsal uninstall · third review of #64 (`afbea5e`), applied

- **GoTrue calls `public.custom_access_token_hook` by name.** The URI is
  `pg-functions://postgres/public/custom_access_token_hook`
  (`supabase/config.toml`). If Bzzz's GoTrue on model-01 has that hook on, the
  uninstall's `DROP FUNCTION` makes every token issuance fail after the COMMIT.
  Nobody could then sign in, the Bzzz portal included, until BOb is
  reinstalled. New guard G8 reads the environment of every container, with no
  list of hooks. Any variable whose value is `pg-functions://<db>/public/<fn>`
  with `<fn>` among the chain's public functions stops the run, unless the
  variable ends in `_URI` and its `<prefix>_ENABLED` is exactly `false` or
  `0`. A missing `_ENABLED` counts as on, so the guard fails closed. The guard
  stops instead of warning. Stopping touches nothing. Going on would leave the
  box without sign-in, and the only way back is a reinstall. Turning the hook
  off is Bzzz's call: the stop message and the README give the exact step.
- **G2 matched a substring**, so `model-010` and `febor-ex-model-01` passed.
  It now needs the short hostname (`uname -n` up to its first dot, the same as
  `hostname -s`) to be exactly `bzzz-model-01`, which is what the box answers
  (checked read-only). The box's logical name (`--caja model-01`,
  `CAJA_ENSAYO`) and its expected hostname (`MAQUINA_ENSAYO`) are now two
  constants. `model-01` alone, `model-010`, `bzzz-model-010`,
  `bzzz-model-01x` and `febor-ex-model-01` are refused.
- **Giving `TRUNCATE` back to `anon` and `authenticated`** in `postgres`'s
  default privileges on `public` undoes F-44 for every table `postgres`
  creates there later, Bzzz's included, until the chain's B5 removes it again.
  It is the pre-install state, so it stays, but the plan and the README now
  say so.
- Tests: G8 on (`true`, `TRUE`, `1`, no `_ENABLED`) and in another variable
  or container stops; a hook on a function that is not the chain's does not;
  off shows as info. G2 refuses each of those names and
  `bzzz-model-010.example.com`, and takes `bzzz-model-01.example.com`. Box mode run without root stops. Each guard was seen
  red by sabotage. The `-t 0` check of G4 only runs in box mode, which a test
  cannot reach without root, so it has no test.

---

## Slice 5 · Thresholds and their evaluator, spec

`docs/slice-5-thresholds.md`, decided by Henry in the Slice 5 grill
(27 Nov, S1 to S13, each with the recommended option). Nothing is built.

### F-48 · D-05 point 6 rested on a step that did not happen — finding

Federico ruled (10 Nov) that step 6 drops `UNIQUE (org_id, metric_id)` on
`threshold_configs`, so "per threshold" is per threshold by the time step 6a
lands. Slice 6 added `scope_kind` and `scope_ref`
(`20261121100100_registry_verification_and_scope.sql:46`) and left the
constraint (`20260729130000_v3_config_persistence.sql:53`). Slice 5 replaces it
with a unique index on `(org_id, metric_id, scope_kind, COALESCE(scope_ref, ''))`
(spec §2). An upsert in Bob-New on `ON CONFLICT (org_id, metric_id)` would stop
matching; that repository is outside this one.

### F-49 · The D-31 refusal was built as an error, not a row — finding

BOB-11 item 1: "a refusal is recorded as a row with its reason — a suppressed
intent — never silence", placed in step 19. Slice 6's `bob_outbox_admit()`
raises. Slice 5 adds `suppressed` to `outbound_queue.state` with
`suppressed_reason`, written for limit and verification refusals. Structural
errors still raise (spec §8). Consumer impact: a direct INSERT over a limit
returns a suppressed row instead of an error.

### Proposed for 0.6 · retention moves to P5

Contract §11 lists "retention is not enforced" as superseded in Slice 5 by
`pg_cron`. pg_cron is not on P5 §6.3's approved list, and on a box it would run
from one database of Bzzz's Postgres. The evaluator's scheduler and retention
move together to P5, after the Febor window (spec §9, §11). To Federico.

### Build readings of rulings carried over unchanged

- Proximity, at D-05's two levels (20 % and 10 % inside the bound), is a
  display state, `near`, and writes no alert.
- The recovery dwell's 300 s default is one bucket, so under the default a
  metric alternating between breached and inside buckets writes breach,
  recovery, breach on every alternation. Only a dwell longer than one bucket
  damps it. Stated for Federico, who ruled "default one base bucket".
- One escalation per subject and breach, not per response; and neither an
  escalation nor a recovery row without an alert fired in the breach (spec §7).
- `peak_mode = 'observed'` is not evaluated in v1; it is reported with the
  reason `peak_observed_unsupported`. `manual` windows move state and write
  nothing.

---

## Slice 5 · Thresholds and their evaluator, built

Six migrations, `20261127100000` to `20261127100500`, and
`tests/slice5-thresholds.test.mjs` (41 tests), against the spec as corrected
after its review and approved by Henry on 27 Nov. None of them is in the O-3
install chain (`supabase/provision/install-chain.sha256`): they are the resto,
pushed by bob_migrador. Henry decided on 27 Nov to bring Slice 5 to Febor, so
a box installs them only after his signed base → new approval of the tree.

### Seen failing first

Against the chain without the six migrations, 37 of 39 failed. The two that
passed did so for the wrong reason (a missing column or function also raises),
and each is covered again by a sabotage below. The four added after the
review (15, 15a, 15b, 17) were seen failing against the evaluator as first
written, or by the sabotage in the table.

### Verified by sabotage

Each one applied to the database, the suite file run, and the change undone.

| Sabotage | Red |
|---|---|
| A provisional cell counted as evaluable | a provisional bucket on a declared channel |
| The evaluator does not stop at an unsealed bucket | A-04 (it advanced past an unsealed bucket) |
| `bob_threshold_status` joins `evaluation_state` | the pg_depend guard |
| Escalation per response, not per subject | 15 |
| Escalation with no alert fired in the breach | 15a |
| Recovery row with no alert fired in the breach | 15b; sustained 600 |
| Recovery keeps the cooldown | 16; 17 |
| The recovery dwell ignored | 17 |
| `last_fired_at` on the wall clock, not the bucket's | six buckets at 300; the eleventh firing; the daily cap |
| A default function that skips the floor (120) | the defaults; the pg_depend floor guard; six tests that read the default |
| EXECUTE on `bob_evaluate` to `bob_app` | the discovered EXECUTE guard |
| DELETE on `alert_log` to `bob_app` | the Slice 6 trace guard |

A-04 has two layers, and each sabotage removes one: the status refuses a
provisional cell, and the evaluator stops at the first unsealed bucket. On a
channel whose lag is NULL the buckets before the first row are already
`pending`, so the stop alone keeps A-04 green when the status is broken. The
declared-channel test is the one that sees the status layer.

### F-50 · Alerts could be deleted by the application — closed

An escalation keys the alert it raises (`alert_log.escalates_alert_id`), so the
Slice 6 trace guard, which discovers every table that keys `alert_log`, found
`alert_log` itself: `bob_app` and `authenticated` held DELETE, `authenticated`
held UPDATE. Deleting an alert would leave an escalation, an intention or a
breach state without its cause. Revoked in migration 4. Found by an existing
guard with no new code, which is the point of discovering rather than listing.
Consumer impact: anything in Bob-New that deletes or updates alerts as a member
must stop.

### F-51 · The resto created functions in public — closed

CI's O-3 probe ("Chain applies as bob_migrador") failed on migration 2:
`permission denied for schema public`. Every migration outside the install
chain is pushed on a box by bob_migrador, which owns schema bob and holds no
CREATE on public; a local stack pushes everything as postgres and never sees
it. Two files did it: the trigger function of `trigger_level` (new) and the
replacement of `public.bob_outbox_admit` (owned by the chain's postgres, so
bob_migrador could not replace it even with CREATE). Both now live in bob:
`bob.bob_response_level_check()` and `bob.bob_outbox_admit()`, and
`trg_outbox_admit` is dropped and recreated to point at the latter. The old
`public.bob_outbox_admit` stays, unreferenced; dropping it waits for the next
signature of the install chain.
New guard, `tests/install-approval.test.mjs` («the resto (F-51)»), discovers the resto as every
migration not in `supabase/provision/install-chain.sha256` and refuses any
CREATE, REPLACE, ALTER or DROP of an object in public; seen red on exactly
these two files before the fix. Consumer impact: none; the trigger keeps its
name and behaviour.
Sabotaged once in CI: 6207ae2 put `bob_response_level_check` back in public.
"Chain applies as bob_migrador (O-3)" failed with `permission denied for schema
public` and the guard named the file; d118c98 restored it, a tree identical to
5d06893, where O-3 had passed.

### Security review of ee90c6b (27 Nov) · four fixes and the nits

An independent review approved with nits. #63 was merged at `ee90c6b`
before the fixes were written, so they come in a migration of their own,
`20261127110000_slice5_review_fixes.sql`, after it (Febor's box has viewers
on Monday). Each has a test in
`tests/slice5-thresholds.test.mjs` («Review of 27 Nov»), seen red by sabotage
on the local stack and green after restoring.

- **F-52 · A viewer could fill the outbox without end (high).** A refusal is a
  row that counts toward no limit (F-49), and `authenticated` still held
  INSERT on `bob.outbound_queue` from Slice 6. Revoked. The
  evaluator writes intentions; `bob_app` keeps the INSERT Slice 6 gave it.
  Sabotage: GRANT it back, R1 red.
- **F-53 · A forged alert could silence a real escalation (high).** The
  evaluator reads `alert_log` for a breach's first alert and its escalation,
  and `authenticated` and `bob_app` held INSERT (and `bob_app` UPDATE, which
  forges the same). `alert_log` is now written only as the owner: by the
  evaluator and by the RS-33 trigger (inside the definer that records a
  verification). Nothing in this repository writes it as `bob_app`; the demo
  seed does not touch it. Revoked from both, and `alert_log`
  joins `evaluation_state` and `audit_log` in the Slice 2 read-only set.
  Consumer check, outside this repository: anything in bob-web or Bob-New
  that inserts or updates `alert_log` as `bob_app` or as a member. Sabotage:
  INSERT to authenticated, and UPDATE to bob_app, each turns R2 red.
- **F-54 · A malformed `peak_windows` broke the whole organization (medium).**
  An object, `25:00` or a missing end made `bob_threshold_status` raise, and
  with it the evaluator of every threshold of the organization. A CHECK,
  `bob.bob_peak_windows_valid`: an array of objects whose `start` and `end`
  are `HH:MM`, 00:00 to 23:59, validated (a malformed row stops the install). Sabotage: drop it, R3 red.
- **F-55 · Two concurrent evaluations could pass the cooldown (medium).** Both
  read the state before either wrote it. `bob_evaluate_at` takes
  `pg_advisory_xact_lock` keyed on the organization when it enters (the
  function is replaced whole); another organization is not held. Sabotage: the function without the
  lock, R4 red (the second evaluation no longer waits).
- **F-58 · A member could attach a trigger to any bob table (critical; review
  of `8ab846e`).** `authenticated` held TRIGGER and REFERENCES on 28 tables in
  bob. No BOb migration granted them: the tables were created in public, where
  Supabase's default privileges for `postgres` give `authenticated` `arwdxt`,
  then moved to bob with that ACL, and Slice 2 revoked the four DML rights
  only. As tenant A, `CREATE TRIGGER … ON bob.alert_log` succeeded, and every
  later insert of any tenant failed; only the owner can drop it. Revoked on
  every relation in bob from PUBLIC, anon, authenticated, service_role and the
  three bob roles; the migration itself raises if any is still held, since on
  a box bob_migrador pushes it and a REVOKE it cannot perform only warns.
  Schema bob has no default privileges, so a later table gets none. EXECUTE on
  bob's trigger functions is also taken from PUBLIC (those owned by the
  migration owner, discovered); the ones in public belong to the install
  chain. Guards, discovering tables, functions and roles: no role but the owner
  and superusers holds TRIGGER or REFERENCES on a bob relation, or EXECUTE on a
  bob trigger function, and a member's `CREATE TRIGGER` on `alert_log` is
  refused (with a trigger function it may execute, so the refusal is the
  privilege's). In the signed commit `00f79b7` the grant is already there, and
  the box is the Supabase image, where `authenticated` exists.
- **F-59 · Moving a bound could leave a trigger_level inside it (minor).**
  `bob_response_level_check` ran when the response was written. A trigger on
  `threshold_configs` refuses an update of the bounds that would put a
  response's level inside them.
- **Nits.** `alert_log.threshold_id` and `response_id` are composite foreign
  keys on `(org_id, …)`, so an alert cannot name another organization's
  threshold or response (`threshold_configs` gains `UNIQUE (org_id, id)`;
  `evaluation_state.threshold_id` goes composite too). The §9 test discovers
  the roles (every role that is not a superuser, a `pg_` role or the owner)
  instead of listing five. The two definers end their search_path with
  `pg_temp`. The F-51 guard also refuses `CREATE INDEX … ON
  public.`, GRANT or REVOKE on an object in public or on all of it, and a
  CREATE with no schema; seen red on a planted file with one of each, and a
  `bob.` object and a commented line did not trip it.
- **Pending, not in this change.** `bob_app` can still insert intentions
  over a limit as `suppressed` rows (spam within its own organization; it is
  the server). The trigger functions in public keep EXECUTE for PUBLIC until
  the install chain is next signed. `postgres`'s default privileges in public
  still give `authenticated` everything on a new table there; the resto
  creates none (F-51).
- **Counts.** 575 → 590 on a fresh local stack: 588 pass, 2 `todo`. Fourteen
  sabotages against `20261127110000`, each red and green again after
  restoring; the in-migration F-58 check raises on a planted grant.
- **Tests that changed with it.** Slice 6 writes its probe alerts as the
  owner and its intentions as `bob_app` (it wrote some as `authenticated`).
  The namespace guard refused the lock key `'bob.bob_evaluate:'`, now
  `'bob_evaluate '`.

### F-49, built · Slice 6's tests now expect the row

The seven Slice 6 tests that expected an error from a limit or an unverified,
failed, stale or disabled binding now expect a `suppressed` row with its
reason, including the concurrent case. The structural refusals (another
organization, a binding the response does not attach, no limit declared, a
duplicate key) still raise and their tests are unchanged. A twelfth intention
after a suppressed eleventh is suppressed by the limit, not by the eleventh.

### Choices the build made — for Henry

- **`bob.evaluation_state` is read-only for `bob_app`**, added to the §10
  grants guard's `READ_ONLY` beside `audit_log`, because only the evaluator
  writes it.
- **The evaluator reports a structural refusal of an intention** as
  `fired_intention_refused` with the error, and goes on: one broken Action
  response does not stop the organization's evaluation. The alert is written.
- **`idempotency_key` of an evaluator intention is the alert's id.** One alert,
  one intention per response.
- **Peak windows are `[{"start": "HH:MM", "end": "HH:MM"}]` in UTC.** The shape
  is BOb's reading; nothing in this repository wrote one before. Bob-New's
  shape, if it has one, must match.
- **Scope:** `entity` names a channel by id, `actor` an `actor_type`; `company`
  and `metric` reach everything.

**Counts.** 532 → 575: 573 pass and 2 are `todo`, on the local stack `bob-v1-slice5` (Postgres 17, a fresh `supabase start`). Slice 5 adds 41, the F-51 guard 2; Slice 6 keeps its count with eight assertions rewritten.

---

## Slice 7 · Drill-downs, spec

`docs/slice-7-drilldowns.md`, decided by Henry in the Slice 7 grill (27 Nov, T1
to T8, each with the recommended option). Nothing is built. Drawn ahead of
D-33, which stays open on Relevo task 19.

### Slice 3 §10 closed · the per-actor zero is derived at read time

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

`bob_actor_cell_state` derives `observed` 0 for a human with no row, skilled on
the channel, on shift at `bucket_start` (`bob_shift_is_live()`), under a channel
cell that is `observed` from a row. It carries `none_observed` and the new
`liveness_source = 'shift'`. ASA and members are never given a derived zero:
nothing proves they were there. No row is written. Proposed for 0.6 as a
clarification of contract §5: "the feeder must never write a zero it did not
observe" stands, and the drill-down derives one it can prove (spec §2).

### The unattributed remainder

Actors of a type add up to at most their channel cell. The difference is a row,
`unattributed`, and a negative one is `actor_sum_exceeds_channel`, never
clamped (spec §4). Route B's unresolved refs are the expected cause on a box.

### F-56 · Extending `bob_actor_cell_state` changes its return type — finding

Adding `liveness_source` needs DROP and CREATE, with the grants, in one
transaction. A caller selecting `*` gets one more column; bob-web is outside
this repository (spec §3, §9).

### F-57 · The rebuilt marker reads today's lag — finding

Under D-33 Q1 (a), "rebuilt" is a sealed row with
`computed_at > bucket_start + 5 min + lag_seconds + 5 min`. Raising a lag later
hides old markers. The alert's own flag (`computed_at > alert_log.created_at`)
is unaffected. Storing the seal instant would fix it and is not proposed
(spec §8.2).

### D-33 · implemented at option (a), isolated

Q1 (a): a quiet "rebuilt at <time>" marker, and the alert shows the figure at
firing (`alert_log.value`) beside the current one. Q2 (a): `observed` with an
`unvouched` marker, per source once it emits coverage records (D63 in BzzzBX);
false everywhere in v1. Both live in one function, `bob_cell_markers`, one
migration and one test block (D1–D5). Under Q2 (b) the change leaves that
section: `bob_cell_state` itself would turn unvouched buckets `not_observed`
(spec §8.3). To Federico on Relevo task 19.

### Migration numbers

`20261128100000` and `20261128100100`, above Slice 5's `20261127100000` to
`20261127100500` and its review fixes (`20261127110000`, F-52 to F-55). `bob_cell_alerts` reads Slice 5's `alert_log` columns, so
Slice 7 is built after Slice 5 merges. Not part of the Febor window; nothing
touches the O-3 chain or `/opt/bob`.

---

## F-58 · Table privileges beyond SELECT, INSERT, UPDATE and DELETE on bob, closed for Febor by a separate step

The security review of `8ab846e` found that `authenticated` holds TRIGGER and
REFERENCES on 28 tables in bob. They were created in public, where Supabase's
default privileges for `postgres` give `anon`, `authenticated` and
`service_role` `arwdDxtm` (measured on the box image, 17.6.1.136: TRUNCATE and
MAINTAIN too), and moved to bob with that ACL. A member could attach a trigger
to `bob.alert_log` and make every later insert fail, for every tenant, or lock
a table with MAINTAIN. The grant is in the signed commit `00f79b7` that Febor
installs on Monday; the box is the Supabase image, where `authenticated`
exists (measured: 56 grants on a local stack installed from `00f79b7`).

Henry, 27 Nov: «Paso REVOKE aparte», then «00f79b7 + REVOKE». The install
chain is not changed and `00f79b7` is not signed again. `scripts/f58/revocar.sql`
runs once after the install, through `scripts/f58/revocar.sh`, and takes from
every application role (PUBLIC, `anon`, `authenticated`, `service_role`,
`bob_app`, `bob_feeder`, `bob_ai_ro`, those the server has) every table
privilege on bob but SELECT, INSERT, UPDATE and DELETE, table-wide and on
columns. The relations and the privilege types are discovered (`pg_class`,
`aclexplode`), so MAINTAIN on 17 is taken without being named. One
transaction, idempotent. It raises, and changes nothing, if anything is left
or if any SELECT, INSERT, UPDATE or DELETE changed (the viewer's reads); the
wrapper then exits 3.

It runs as `bob_migrador`, not `postgres`: after the alta `bob_migrador` owns
bob and its tables and is the grantor in their ACL, and a REVOKE takes only
the runner's own grants; `postgres` on the Supabase image is neither superuser
nor a member of `bob_migrador`. The SQL refuses any role that does not own bob;
the wrapper refuses the service role and every `bob_*` role, sends the password
only to loopback or `/opt/bob/hosts-permitidos`, and SCRAM only. One command
from `~/bob-engine`, which leaves the checkout and `/opt/bob` untouched
(`git archive <commit> scripts/f58` into a temporary directory). Runbook in
Spanish: `scripts/f58/README.md`. Henry runs it in Febor; agents only in the
lab-02 and model-01 rehearsals.

Tested in `tests/slice2-schema.test.mjs` («F-58 · the separate REVOKE step»),
through the wrapper, on a stack installed from `00f79b7` and on `main`:
- held before (TRIGGER, REFERENCES and TRUNCATE planted, a column REFERENCES,
  and MAINTAIN on 17), none after, and a second run is a no-op;
- the viewer keeps reading: every role's SELECT, INSERT, UPDATE and DELETE on
  every relation, and what a member (authenticated, as admin and as viewer)
  reads from every relation it may read, row counts included, are the same
  after;
- a grant by another grantor fails the step and nothing changes;
- it refuses the service role.

Each was seen red once under a sabotage of the SQL: it also revoked SELECT
with its own check off, or it left TRUNCATE. Run by hand on
`supabase/postgres:17.6.1.136` as `bob_migrador`: `arwdDxtm` became `arwd`, the
column REFERENCES went, and a second run said `before: 0`. Nothing under
`supabase/` changes: `install-chain.sha256` is the same, and the digest of
`00f79b7` stays `544fe970…`.

Independent review of #67 at `0483c09`, «aprobar con nits», fixed before
Henry's OK, each with a test seen red under its sabotage:
1. The wrapper sends the password only to loopback or a host in
   `/opt/bob/hosts-permitidos`, and requires SCRAM on both paths (with and
   without `MIGRADOR_RED`).
2. The pgpass lives on tmpfs (`$XDG_RUNTIME_DIR` or `/dev/shm`), and the
   wrapper stops when there is none, as `instalar-bob.sh` does.
3. The runbook is one command from `~/bob-engine` at the commit, with no `scp`
   and no `/tmp`. Root runs only root's copies (`install -o root` into
   `/root/f58`, mode 700), and the wrapper refuses files or a directory that
   anyone but the runner can write.
4. A `bob` with no relation is a failure, not «0 grants left».
5. The step reports, as a WARNING, any default privileges (`pg_default_acl`,
   in bob or in every schema) of the owner of bob, or of the runner, that
   would give an application role or PUBLIC more than SELECT, INSERT, UPDATE
   and DELETE on future tables. It does not change them.

Re-review of #67 at `2c737b0`, «aprobar con nits», fixed, each with a test
seen red under its sabotage:
1. The runbook command takes the full 40-character SHA in `C` and refuses
   anything else, the placeholder included. It checks `git rev-parse HEAD`
   against `C` before installing anything, and leaves `~/bob-engine` on the
   branch or commit it was on, whether the step passes or fails (`trap …
   EXIT`). The test runs the README's own line against a throwaway clone.
2. `MIGRADOR_PUERTO` must be a number from 1 to 65535 before it reaches the
   pgpass line.
3. A host listed in hosts-permitidos is accepted, and an unlisted one is
   refused. For a non-root run only, the list can be another file
   (`F58_HOSTS_PERMITIDOS`); as root it is always `/opt/bob/hosts-permitidos`.

The lasting fix is migration `20261127110000` in PR #66. Both are idempotent,
so running this step and later that migration is fine.

Aligned with this SQL after #67 merged (`ed00dd2`). The migration's F-58 block
now takes the same: every table privilege but the four, discovered from the
ACLs (MAINTAIN on 17, service_role's TRUNCATE, column REFERENCES). It refuses
an empty bob, and it compares SELECT, INSERT, UPDATE and DELETE before and
after the block; F-52 and F-53, which revoke DML on purpose, come after it.

It is written as one DO block with no temporary objects, since it runs as a
migration. Its test plants TRUNCATE for `authenticated` and `service_role`, a
column REFERENCES for `bob_app`, and MAINTAIN on 17. It then re-runs the
migration's own block, read from the file, in a rolled-back transaction:
nothing is left and the four are unchanged.

A second test plants grants, runs `scripts/f58/revocar.sql` and then the
migration's block, and requires every ACL of bob, table and column, to be
identical after the block: on Febor the migration after the step is a no-op.

Seen red under four sabotages: the block leaves TRUNCATE, skips the column
REFERENCES, revokes SELECT, or grants anything at all after the step. Its own check catches the last one even with
the test's comparison off. Run by hand on `supabase/postgres:17.6.1.136` as
`bob_migrador`: `arwdDxtm` became `arwd`, and the column REFERENCES went.

## Slice 7 · Drill-downs, built

Spec: `docs/slice-7-drilldowns.md`, approved by Henry on 27 Nov (PR #65). Built
test first on top of Slice 5 and its review fixes (`d235954`). Three migrations,
`20261128100000` to `20261128100200`, and `tests/slice7-drilldowns.test.mjs`.
Not for the Febor window: nothing here touches the install chain, `scripts/f58/`
or `supabase/provision/`.

- **F-63 · The detail and the alerts come after the markers (spec §12 had them
  first).** A SQL-standard body is bound when the function is created, so
  `bob_cell_detail` cannot be created before `bob_cell_markers`, which it calls.
  The chain is: `100000` the actor level (`bob_actor_cell_state` recreated,
  `bob_actor_unattributed`, and `bob_cell_provenance`, which the detail, the
  alerts and the markers all read); `100100` `bob_cell_markers`, the one D-33
  file; `100200` `bob_cell_detail` and `bob_cell_alerts`. Under (b) or (c) of
  D-33 the markers file is rewritten whole (it has not shipped) and the D-33
  columns leave `bob_cell_detail` (`rebuilt_at`, `unvouched`) and
  `bob_cell_alerts` (`rebuilt_after_firing`, and `value_now` under (c)), as the
  table in spec §8 says. `bob_cell_provenance` is one function more than the
  spec names; it exists so provenance is read once and not three times.
- **F-56 · built as specified.** `bob_actor_cell_state` is dropped and recreated
  with `liveness_source` in the last position, with its grants, in one
  transaction. The migration first checks `pg_depend` and refuses if anything
  depends on it (nothing does). bob-web is outside this repository: the PR names
  the check (a caller that selects `*` gets one more column) and does not make
  it.
- **F-57 · built as specified.** `rebuilt_at` reads today's lag; stated in the
  migration, not fixed.
- **The derived zero.** The order inside `bob_actor_cell_state` is the spec's:
  channel's `not_applicable`/`not_configured`, a row, the declared-absent zero,
  `off_shift`, `pending`, the derived zero, `not_observed`. The shift rule is
  `public.bob_shift_is_live`, called; test 8 reads `pg_depend` and refuses an
  inline copy. "Skilled on the channel" (§2 rule 2) holds by construction: the
  function's `who` is the skilled actors plus whoever has a row, and an actor
  with a row never reaches the derived step, so there is no separate check to
  sabotage. A derived zero is `provisional` exactly when its channel row is.
  Humans only; an ASA and a member with no row stay `not_observed`.
- **The remainder** is computed for every channel cell that is `observed` from
  a row and whose metric is a per-actor count, whatever the actor type. On the
  fixture, after the reference feeder, it returns nothing for either tenant
  (test 10), so the feeder's two counts agree there. A negative figure is
  returned as it is.
- **Tenancy.** All six new functions are invoker, `BEGIN ATOMIC`, STABLE,
  `search_path = bob, public`, granted to `bob_app` and `authenticated` and to
  no other role, discovered by prefix (`bob_cell_*`, `bob_actor_*`) and compared
  with `bob_cell_state`'s holders. Test 22 calls each discovered function with
  the arguments its own signature names, as tenant A asking for tenant B's
  organization, and fails if no function returned a row for its own tenant
  (so it cannot pass empty). BObee gets nothing.

Sabotages, each seen turning the named test red and then restored (the run after
the last restore is green, 40 of 40):

| | Sabotage | Red |
|---|---|---|
| S1 | the shift window compared inline instead of `bob_shift_is_live` | 8 |
| S2 | the derived zero for every actor type | 4 |
| S3 | the derived zero never provisional | 7 |
| S4 | the remainder clamped at 0 | 12 |
| S5 | the derived zero labelled `traffic` | 1, 7 |
| S6 | the derived zero taken before `pending` | 3, 6 |
| S7 | the marker without the feeder-cycle grace | D2 |
| S8 | `unvouched` true | D5 |
| S9 | `rebuilt_after_firing` with `>=` | D4 |
| S10 | a NULL lag shown as 0 | 15 |
| S11 | an `event_name` in the affected frame | 16 |
| S12 | `bob_cell_detail` as SECURITY DEFINER | 21, 22 |
| S13 | `value_now` read from the alert's own figure | D3 |

Before any migration existed, 29 of the 40 tests failed; the 11 that passed
were the ones that describe what Slice 3 already does (a human off shift, an
ASA with no row, the declared-absent zero, the permissions of the existing
functions).

**D-33 ruled by Federico on 28 Nov (Relevo task 19), built.** Q1 (a): the marker, the
cell stays `observed`, the six states of F-31 unchanged; his added reason is
that a channel with many rebuilt cells has its lag declared too low, and the
marker is what shows it. Q2 (a) with no new switch: the fourteenth capability
`coverage_records` in `channel_capabilities` (the check constraint is widened in
the markers migration). Absent: no marker; present with a record: nothing;
present with no record: `unvouched`, for cells with counts. The record is D63
and does not exist, so until it does every such cell is unvouched; no channel
declares the capability, so none is. Derived per-actor zeros approved on one
condition, the shift judged at the bucket's instant: test 2e moves shifts around
the bucket and a shift current at reading time but not at the bucket gives
`off_shift`. Sabotages: S14 (the shift read at `now()`) red on 1, 2e, 3, 7; S15
(the capability ignored) red on D6. The tests are now 42.

## Slice 4 · Sentiment, the part that does not wait for D55 — spec (27 Nov)

`docs/slice-4-sentiment.md`. Spec only, proposed, nothing built. D55 («The AI
drone», Relevo task 14) is unsigned; the spec separates what the reading side
needs (the five states, the blend, the label failures, FR-35) from what D55
decides (who produces the label, the switch, the auto-off, the consumer) and
writes the second as an **Open** section with a recommended option each.

Decided by Henry on 27 Nov, with the recommended option:
- **U1.** The mechanical weight is one number per organization in
  `bob.sentiment_config`; NULL means no blend.
- **U2.** Deriving a MECA state from RUM signals is outside the slice. Until
  Federico gives the rule, nothing writes `meca` rows.

Findings proposed, none of them confirmed by a test yet:
- **F-60.** The MECA branch of `bob_cell_state` emits a placeholder figure (`0`);
  whether it collides with the `proj_sentiment` `meca` branch is for the first
  build test to settle. A bug goes in a replacing migration.
- **F-61.** The «configured mechanical weight» of §6.2 has no home in the
  schema. Proposed for 0.6.
- **F-62.** The contract gives no function from `proj_rum_signals` to a MECA
  state.

Read: the chain, the contract and the D55 thread through the Federico reply of
23 Nov. The highest F-NN in `main` and in the open branches was F-59.

## Slice 4 · Sentiment, built (28 Nov)

Spec: `docs/slice-4-sentiment.md`, §13. Henry decided on 28 Nov to build the part
that does not wait for D55 («Lanza la parte del Slice 4 sin D55»); D55-c says
that is a priority call and it is his. Built test first, on `main` at `6fac70d`.
Three migrations, `20261128110000` to `20261128110200`, and
`tests/slice4-sentiment.test.mjs`. Not for the Febor window of 30 Nov: nothing
here touches the install chain, `scripts/f58/` or `supabase/provision/`, and
the three files are installed only after Henry signs the new fingerprint.

**Nothing of D55 is built:** no switch, no auto-off, no relay, no tests 22 and
23. The MECA rule from RUM signals (F-62, U2) is Federico's and is still
missing, so MECA is absent by construction: the feeder writes no `meca` rows.

### F-60 · verified · one defect, not the one the spec feared

The first build test of §8 (1 and 9) measured `bob_cell_state` as
`20261121200100` applied it:

| Case | Applied function | Now |
|---|---|---|
| MECA readings and a RUM row in one bucket | one cell, figure = the readings (the RUM branch adds 0): **no collision** | same |
| a RUM row and no MECA reading | `observed`, value `0` (a zero nobody observed) | `pending` or `not_observed` by the seal |
| RUM row unsealed, readings sealed | the cell provisional (`bool_and` of both) | not provisional |

The second row is the defect. The fix is `20261128110100`, `CREATE OR REPLACE
FUNCTION bob.bob_cell_state` with the same signature and columns, so the rollup,
the per-actor cells, the markers, `v_ai_cell_state` and the panel keep their
`pg_depend` edge. The applied migration is not edited. RUM rows leave `facts`
(they make no MECA cell and carry no figure) and stay in `traffic`. Seen red
before the migration (two tests: RUM alone, and the seal), green after, and red
again with the old branch put back (sabotage 14 below).

### Proposed for 0.6 (propuesto) · not accepted by Federico

**0.6, aceptado por Henry (29 nov).** Cambia la versión a 0.6; lo que Federico cambie llega como migración.

None of these is contract until Federico accepts it (superseded by Henry's decision of 29 Nov: 0.6 accepted). They are written here so
the build and the text move together.

1. **F-61 · the mechanical weight.** §6.2 says the blend is computed «from the
   configured mechanical weight» and nothing configured one. Proposed: one
   number per organization, `bob.sentiment_config.mechanical_weight`, 0 to 1,
   NULL meaning no blend, read when the panel runs and never stored on a
   reading. Decided by Henry (U1, 27 Nov).
2. **F-60 · the MECA cell's figure.** Proposed wording for the §6.5 row of the
   Slice 3 matrix: the figure of a MECA cell is its `proj_sentiment` readings
   (`source = 'meca'`); `proj_rum_signals` rows are inputs that show traffic and
   make no cell, until a rule from signals to a state exists (F-62).
3. **The panel's vocabulary.** Three reason names the contract does not have:
   `accounting_gap` (the identity of §4.1 failed on a sealed bucket),
   `blend_source_absent:orga` and `:meca` (a blended figure with a source
   missing), and the rollup's `blend_partial` (the channels the blend left out).
   `blended` is a third value of the panel's `source`, never of
   `proj_sentiment.source`.

### Choices the build made, for Henry

The seven readings are in the spec, §13. The ones with a consequence:

- A blended row exists whenever a weight is set, with no figure unless both
  sources are observed with `labelled > 0`. The spec says «no blended row» and
  «the reasons say which one is missing» together; a reason needs a row.
- `accounting_gap` is appended to the cell's reasons, not substituted for them.
- Failure counts show even when no sentiment row exists, and then the ORGA cell
  reads `not_observed` beside non-NULL counts (a bucket where every turn
  failed). Whether the feeder should write a zero sentiment row there is open.
- `.github/workflows/ci.yml` needs the step for the new test file, and
  `ci-coverage` fails the PR until it is staged. The edit is in the working
  tree and was not staged here: `git add .github/workflows/ci.yml`.

### Guards that moved with the table

- `tests/slice2-schema.test.mjs`, «§10 · bob_app grants»: a per-organization
  setting, found by its primary key being `org_id` alone, holds SELECT, INSERT
  and UPDATE and no DELETE. Discovered, not listed; red until added.
- The F-58 guard of the Slice 5 suite («no role … executes a trigger function in
  bob») caught the first draft of the table's `updated_at` trigger, whose
  function PUBLIC could execute. Now revoked in the migration.

### Seen failing first

30 tests in `tests/slice4-sentiment.test.mjs`. **29 were red against the chain
without the Slice 4 migrations** (the table and the functions did not exist);
**one was green from the start**, on purpose: «readings and a RUM row: one cell,
its figure the readings», which describes what the applied function already did
and is the half of F-60 that found no bug. Two F-60 tests were red until
`20261128110100`. The two guards above were red before they were fixed.

### Verified by sabotage

Each applied to the live function or table, the named test seen red, then
restored; the run after the last restore is green, 30 of 30.

| | Sabotage | Red |
|---|---|---|
| 1 | blend on counts, not shares | 13 |
| 2 | ORGA renormalised when MECA is absent | 15 |
| 3 | a NULL weight read as 0.5 | 16 |
| 4 | `labelled` leaves out `s4` | 6 |
| 5 | a state with no row is NULL on an observed cell | 7 |
| 6 | the accounting identity never checked | 10, 10b |
| 7 | `not_configured` shown as `not_observed` | 1, 3, 9 |
| 8 | a column named `s5_count` | 12 |
| 9 | the panel as SECURITY DEFINER | 18, 19 |
| 10 | MECA closing counts returned | 8 |
| 11 | the rollup does not sum counts first | 17 |
| 12 | the rollup names no channel left out | 17 |
| 13 | failure counts leak onto MECA | 11 |
| 14 | F-60: the RUM branch put back in the cell | F-60 (two) |
| 15 | the policy lets every organization read every weight | 19, 20 |
| 16 | `bob_app` may DELETE | 20 (and the grants guard) |
| 17 | `bob_app` may TRUNCATE | 20 |
| 18 | `bob_feeder` reads the weight | 20 |
| 19 | the weight CHECK dropped | 21 |
| 20 | `bob_ai_ro` executes the panel | 18c |
| 21 | the weight defaults to 0.5 | 21b |
| 22 | a weight change rewrites `proj_sentiment` | 14 |
| 23 | a plpgsql `bob_sentiment_` function appears | 18 |
| 24 | a definer `bob_sentiment_` function appears in `public` | 18 |

### What is left

- **D55:** the switch (D55-a), the auto-off counted as `classifier_down`
  (D55-b), the consumer (D55-c), what the provider returns (D55-d), the
  reference feeder's writer (D55-e), tests 22 and 23. Spec §9. *Built on
  29 Nov: see «Slice 4 · D55, built (29 Nov), and F-62» below.*
- **Federico:** the rule from RUM signals to a MECA state (F-62); acceptance of
  the three 0.6 proposals above.
- **bob-web:** the panel, the weight's screen, the reading of `blended`.

## Slice 4 · D55, built (29 Nov), and F-62

Henry signed D55 on Relevo task 14 (the text is the one he signed: chat always enters
the box; the relay, with no salt, no `miembro.id` and no phone, sends
best-effort redacted text to a provider the customer already contracts; what
comes back is untrusted, passes Presidio, and returns in the closed form, the
five states plus `abstained` and `classifier_down`, asynchronously; `fallo` is
never added to `abstencion`; the `sentimiento` switch is turned on only with
the customer's written acceptance and switches itself off, visibly the same
day, while the bench has not been re-run for the model and version in use;
the signature turns nothing on). His one reading on the build: **the automatic
switch-off is counted as `classifier_down`**, the spec's D55-b recommendation.

Built test first on `release/febor-v2` (`f105457`), branch `slice4-d55`. Two
migrations in `resto`, pushed by `bob_migrador`, in `bob` only, no SECURITY
DEFINER, no grant to anon or PUBLIC; the install chain and its
`install-chain.sha256` are unchanged:

| | Contents |
|---|---|
| `20261130100000_slice4_d55_sentiment_switch` | `bob.sentiment_switch`, per `(org_id, channel_id)`: `switched_on` (default false), `acceptance_ref` (8+ characters, required to switch on), `changed_by`, `changed_at`. RLS on `org_id`; writes by `bob_app` under an admin's claim only; `authenticated` reads on/off by column grant; no TRUNCATE; nobody else. A trigger checks the channel is the organization's and stamps who and when; its function is executed by nobody |
| `20261130100100_slice4_d55_cell_state_switch` | `CREATE OR REPLACE` of `bob_cell_state`, same signature and columns: a metric requiring `orga_conversation` (ORGA, `abstained`, `classifier_down`, `label_missing`) on a channel that declares it and whose switch is not on is `not_configured`, reason `sentiment_switch_off`, after the capability reasons |

### Readings the build took (Henry to confirm; none is contract)

1. **D55-a takes the spec's «to change it» option, a row in the database.**
   The recommended option (no database object; the feeder drops
   `orga_conversation`) cannot give test 22's reason: a dropped capability reads
   `capability_not_declared:orga_conversation`, the same as a voice channel, and
   nothing tells the two apart. The reason needs the database to know.
2. **Off by default.** No row, or `switched_on = false`, is off. The signature
   turns nothing on, and the switch is turned on only with the written
   acceptance, so the build cannot assume one. On a box this changes what an
   existing channel declaring `orga_conversation` shows: its ORGA cell and its
   three label failures go from what they were to `not_configured`,
   `sentiment_switch_off`, until someone records the acceptance. The fixtures
   and the lab demo seed turn it on, from the declarations, with an invented
   reference.
3. **Per channel, not per source kind.** The signature says «por fuente»; the
   spec says a per-channel row. A channel carries one source, so per channel
   is at least as fine. Febor and `ycloud` are the scope by the signature, not
   by a constraint.
4. **The auto-off is not the switch.** Turning ORGA `not_configured` would hide
   the failure counts (test 11) and make the auto-off silent. It is an
   operations failure: the relay keeps the turns and reports them
   `classifier_down`, the cell stays observed, the identity of §5 holds, and a
   Slice 5 threshold on `classifier_down` breaches the same day (test 23). The
   switch a person turns off is not a failure and does not breach.
5. **What stays outside the database:** the bench (2 % lateral error, 70 %
   accuracy, on redacted text), the model and version in use, the role address
   for the provider's notices, the relay, Presidio, the term matcher on its
   `internal: true` network. The relay has no role in `bob` (D55-e: a second
   producer through the feeder, unchanged).
6. **Who writes the switch:** `bob_app`, under its organization's claim with
   `app_role = 'admin'` (review of #84, M2). The database checks that an
   acceptance reference exists, not that the document is real.
7. **A switch row naming another organization's channel** is refused by the
   trigger (review of #84, Low 5), and the cell also reads the switch with the
   channel's own organization. No constraint was added to `bob.channels`, so
   as not to collide with Slice 4b.
8. **Known limit, unchanged (§13 reading 5).** A bucket whose every turn failed
   and that has no sentiment row reads `not_observed`, `no_liveness`, beside
   non-NULL failure counts. Test 23 writes the observed zero the producer
   should write in that case; whether the reference feeder writes it is still
   the feeder's rule, not built here.

### Tests, seen failing first

`tests/slice4-sentiment.test.mjs`, «D55 · the sentimiento switch»: 22, 22b to
22e, 23. Pushed before the migrations (commit `test(slice4): D55 tests 22 and
23…`): CI's «Contracts, schema and naming» ran 36, **6 red** (the six above),
30 green. Then green with the two migrations. 22e is a guard that discovers
every function whose definition writes `sentiment_switch_off` and finds
`bob_cell_state` alone (spec D55-a: one constant).

### Review of #84 at `bd176f4` (29 Nov)

Nothing Critical or High. Fixed test first in the two `20261130…` migrations;
each new test was seen red once on `bd176f4` with the breakage planted (draft
PR #86, closed unmerged), then green here.

- **M2 · who may turn it on.** Writes to `bob.sentiment_switch` need the
  claim's `app_role = 'admin'` (the claim the access-token hook copies from
  `bob.users.role`), beside `org_id`: a viewer's claim, or one with no
  `app_role`, writes nothing. The trigger stamps `changed_by` (the claim's
  `sub`) and `changed_at`; on needs a `changed_by` (CHECK), and
  `acceptance_ref` is at least 8 characters once trimmed. Tests 22c, 22d.
  bob-web therefore has to carry the signed-in admin's `sub` and `app_role` in
  the claim it writes under. Turning off by DELETE records no one; by UPDATE it
  does.
- **Low 5 · probing another organization's channel ids.** A trigger checks
  that `(org_id, channel_id)` is a channel of that organization before the
  foreign key runs, and refuses a missing channel and another organization's
  with the same SQLSTATE and words, the owner included. No constraint is
  added to `bob.channels` (Slice 4b, #85, merges after this). Test 22f.
- **Low 6 · who reads the acceptance reference.** `authenticated` holds
  column grants on `org_id`, `channel_id`, `switched_on` and `changed_at` only,
  which `bob_cell_state` needs; `acceptance_ref` and `changed_by` are
  `bob_app`'s. The tenancy suite's «unreadable by the API» discovery now reads
  `has_any_column_privilege`, so a column grant counts as a read. Test 22g.
- **M4 · F-62b proved little.** It now says what it is: the reference feeder
  has **no RUM or MECA input path** (`kindOf` maps no such event,
  `proj_sentiment` rows are `orga` by construction, nothing builds
  `proj_rum_signals`), and the test pins that absence, red the day a path is
  added. F-62a now also covers the actor cells, the threshold status and
  BObee's view.
- **M1 · the switch does not stop text going to the provider** —
  *pendiente de confirmación de Henry.* Today the row only hides labels: the
  relay that sends text does not exist in this repository and reads nothing
  in `bob`. **The future relay MUST read `bob.sentiment_switch` and send
  nothing for a channel that is off**, so the switch has one owner and the
  database and the relay cannot disagree. How it reads it (a view for a role
  of its own, or through the feeder) is P5's to decide, with D55-e.

### F-62 · propuesto, aceptado por Henry (29 nov)

Version A of the text Henry was given, accepted on 29 Nov («Avanza lo que más
podamos de esta forma»). Henry can still change it before he gives the merge OK.

> **F-62 · propuesto, aceptado por Henry (29 nov).** Mientras Federico no
> entregue la regla que lleva las señales de `proj_rum_signals` a un estado de
> sentimiento, ninguna función de la base ni del alimentador deriva un estado
> MECA. El alimentador no escribe filas `source = 'meca'` ni
> `proj_rum_signals`; MECA se pinta `not_observed` donde `meca_rum` está
> declarada y el bucket está sellado, `pending` donde no hay rezago declarado,
> y `not_configured` donde no se declara `meca_rum`, nunca cero. La mezcla
> ORGA/MECA queda sin cifra (`blend_source_absent:meca`) y no se renormaliza.
> Cuando Federico entregue la regla, entra como migración y reemplaza este
> texto.

The code already behaved so (F-60, spec §7), so nothing was built for it. Two
tests pin it, «F-62 · MECA derives no state from RUM»: F-62a (RUM rows alone,
on a sealed `meca_rum` channel, one with no lag and one without `meca_rum`:
the three states above, no count, no share and no 0 in the panel, the cells,
the blend and the rollup) and F-62b (the reference feeder, over both event
fixtures and RUM-like and MECA-like events on the website, writes no
non-ORGA sentiment row and no `proj_rum_signals`). Pushed alone on the code
before the D55 migrations, where they pass, as a description of behaviour
that exists should. Proposed for 0.6, to Federico; not accepted by him.

### What is left

- **Henry:** confirm readings 1 to 8; sign the new fingerprint before a box
  installs the two migrations; F-62 can still change before the merge OK.
- **Febor:** the written acceptance (Diana's mail of 19 Nov, unanswered on
  28 Nov). Until it arrives, nothing is switched on.
- **The relay, the bench, the consumer (D55-c), D55-d:** outside this
  repository or outside Slice 4, as the spec says.
- **Federico:** the MECA rule (F-62); acceptance of the 0.6 proposals.

## Task 3.7 · The vecinos adapter (28 Nov)

`feeder/vecinos-truth-store.mjs`, `feeder/main.mjs`, `feeder/README.md`,
`.env.example`. Built test first. It changes no contract text and no migration:
the interface was already implicit in `MemoryTruthStore`, and this is its second
implementation, reading through `bzzz-vecinos` (Bzzz `vecinos/servicio/vistas.py`,
`docs/OPERACION_vecinos.md` §5, read at `origin/main` on 28 Nov, #485).

What it reads: `v1/bob/eventos` and `v1/bob/marca_de_agua`, the two views
Wednesday needs (Federico, 28 Nov, 08:44; confirmed by Henry). Not
`miembros_vistos`, `detecciones`, the evidence packages or `affected_members`.

Decided, in the open:
- **The watermark is the minimum of `ingerido_hasta` across the sources of the
  box's channels** (Federico, 28 Nov, BZZ-19 point 2). The watermark does not
  decide when to seal, the declared lag does; it checks that the declaration
  holds. So `main.mjs` reports a channel whose `source_key` has no source, a
  source in no channel, and a source whose newest arrival is older than its
  channel's declared lag. SR-2 says `source_key` = `bzzz.source` and nothing
  checked it. A missing expected source is reported and the minimum is taken over
  the rest; with no expected source present the store throws instead of guessing.
- **The window is configuration** (`BOB_VECINOS_WINDOW_SECONDS`, one day by
  default, a multiple of 300). The service wants the five-minute grain and the
  feeder's `to` is a watermark, so the store rounds out to the grain and drops
  what falls outside `[from, to)`.
- **Order is not trusted.** The response-time rule depends on event order, so the
  store sorts by `(event_time, clave)`, counts a row the view repeated once, and
  reports where the view broke its order. That is the empirical half of the open
  question below.
- **`memberRefsSeen` fails by name** (`MemberRefsNotAvailable`), and
  `stageMemberRefs` reports it per tenant without stopping the run. An empty
  answer would have read as "no member was seen".
- **`runFeeder` awaits the store** (the two `await` that were missing) and takes
  `readAheadSeconds`. Without it every run reads up to the watermark, so a rebuild
  of a year by day reads every day since, for each day. Unset it is the old
  behaviour; the entry point exposes it as `BOB_FEEDER_READ_AHEAD_SECONDS`, unset
  by default. A label later than it reads as missing at seal. **Proposed, not
  decided: the value for Febor's first rebuild is Henry's.**
- **`main.mjs` always passes `boxTenant`** (the tenant is required configuration),
  so an event of another tenant is counted as unmapped and never written.
- **No new dependency**: `pg` moves from `devDependencies` to `dependencies`, since
  the entry point connects as `bob_feeder` at runtime. The lockfile changes by that
  one key.
- `.env.example` is now tracked (`.gitignore` ignored every `.env*`).

Federico's question, answered: **does an interrupted rebuild resume or start
over?** Both. A cut inside a call that the retries cover resumes at the page (the
retry carries the same cursor). Between calls the cursor is saved nowhere, and
nothing persisted could be used: the service's cursor is signed for one window's
parameters. A rebuild runs in steps, each one transaction per tenant; the steps
before a failure are committed, the failed one starts over from its first page,
and `step_failed` prints the `--from` to resume with. The replay is safe because
the feeder deletes the window and refills it (§8.5). Tested with the real feeder
on a database: a rebuild in two steps writes the rows of one run.

Known limits, documented in `feeder/README.md` and tested where they can be:
- **`value` arrives as 0 when it was missing**, and the view cannot tell the two
  apart (Henry, 27 Nov; accepted as a known limit by Federico, 28 Nov). The store
  passes it through and never reads it; the feeder does not read it; a test sees
  the projection identical with `value` 0, 12345 or 999. First reader of a zero
  there is looking at "0 or absent".
- **Not measured:** the service as a whole through this path (mTLS, the audit
  write, the 20 s per request), Febor's volume and attributes. The rebuild
  guarantee "from what `bzzz-vecinos` exposes" (Federico, 28 Nov, 09:01) is
  stated and **not verified through this path**: the test of record is owed, and
  this store is what makes it possible. With the default context a day-step reads
  about two days, so a thirteen-month rebuild should be expected to take about
  twice the bench's ninety minutes. Not measured.
- **Tested against a fake**, written from the service's source, not against a
  running `bzzz-vecinos`. Two behaviours are assumed and not seen: `Retry-After`
  on a 429 (the service may not send it; the store then backs off), and
  ClickHouse's `DateTime64` as `YYYY-MM-DD hh:mm:ss.mmm` in `eventos`.
- **No test marker.** Nothing says where a test event is marked or by whom
  (Federico, 28 Nov: no test events in Febor's stream).

Open for Federico, as asked:
1. **Does `eventos` order by `event_time` across pages?** Its `clave` is the time
   in milliseconds plus `event_id`, so within the key it should; the store does not
   depend on it and `report.anomalies` counts the breaks on the first real run.
2. **Does `miembro.id` travel in `attributes`?** `miembros_vistos` reads
   `attributes['miembro.id']`, so the view says so; the store hands `attributes`
   over whole and the feeder reads D47's key from there. Seen on no real row.

Seen failing, each on purpose, before it was trusted (38 sabotages; the two
that made the store hang now fail by a test timeout):

| Guard | Sabotage | Caught by |
|---|---|---|
| runFeeder awaits the watermark and the events | each `await` removed | `feeder-awaits` (the first red, before the fix, was a `TypeError` reading a Promise as a Date) |
| `readAheadSeconds` | ignored; allowed to read less than the window | `feeder-awaits` |
| mutual TLS | the agent sends no client certificate | the store suite (31 tests) |
| a tenant is never asked for | the store adds `tenant` | the fake answers 400, as the service does |
| paging | cursor not sent; same cursor accepted twice; page limit fixed at 100 | the 1 200-event paging test; the loop guard; the 250-source watermark |
| paging, one instant split across pages | dedupe by event time instead of `clave` | the 26-event test with eleven events at one instant and a page of 4 (seen failing, 28 Nov) |
| windows | window fixed at one day; no rounding out to the grain | the six-hour and the off-grain tests |
| watermark | maximum instead of minimum; unexpected source counted; no row guessed | the watermark tests |
| retries | none; 429 not retried; 400 retried; Retry-After ignored | the cut and 429 tests |
| timeout | the timer removed | the timeout tests |
| `value` | turned into null when 0 | the known-limit test |
| order and repeats | no sort; no dedupe | the order tests |
| shape | a missing column unchecked | the shape test |
| member refs | answers empty instead of failing | `feeder-awaits` |
| entry point | no `boxTenant`; keeps going after a failed step; wrong resume line; `readAhead` dropped; stages without the flag; logs the database URL; tenant optional; window unchecked; plain http accepted; store not given the channels' sources | `feeder-main` |
| source checks | stale check off; source-in-no-channel off; NULL lag judged | `feeder-main` |
| box tenant in the feeder | the `boxTenant` test in `project` off | `vecinos-feeder` (the other tenant's rows reach the tables) |

`.env.example` names every variable `main.mjs` reads, found in the code: a test
fails if one is not documented.

**Audit of 28 Nov against `bzzz-vecinos` at Bzzz `origin/main` (`vistas.py`, `servidor.py`,
`auditoria.py`).** The store matches the views (`eventos`, `marca_de_agua`, parameter and
column names, cursor as `cursor`/`siguiente`, `limite` 500 and 100). Two readings worth
keeping, neither a code change:

- The 600 of `VECINOS_FILAS_MINUTO` counts **audit rows, one per request**, not rows read.
  A page of 500 events is one. 600 requests a minute is far above what one feeder makes,
  so a 429 means another reader or a loop, not a heavy rebuild.
- The service sends **no `Retry-After`** on 429, and its minute is a fixed one (the
  counter resets at the next minute of its own clock). The store's default backoff
  (1, 2, 4 s) is 7 s in all, so a 429 mostly outlasts the retries and the call fails,
  loudly. That is the wanted side of the choice (no sealing on partial data); a run
  that hits it is re-run, and the step is idempotent.
- The store's default per-request timeout is 30 s, above the service's own cut
  (10 s per query, 20 s per request): the service's answer arrives first.


## P-H8 · The feeder's image (28 Nov)

`Dockerfile`, `.dockerignore`, `tests/feeder-image.test.mjs`. No contract text,
no migration. It is what Bzzz's `scripts/construir-imagen-bob.sh` builds with
`SERVICIO=bob-feeder` (bzzz#504); Henry decided on 28 Nov that it lives here,
next to the feeder's code.

- **Path: `Dockerfile` at the root.** The script's default is `DOCKERFILE=Dockerfile`,
  relative to the root of the commit, and the context is the root. No variable
  needed. (bzzz#504 proposed `feeder/Dockerfile` with `DOCKERFILE=feeder/Dockerfile`;
  the script takes both, the root one needs nothing from whoever builds.)
- **Base** `node:22.21.1-alpine` by digest, the same as `bob-web`. pnpm goes in
  with `npm install -g pnpm@12.3.4`: `corepack enable` does not find the binary of
  that version. Two stages: dependencies (`pnpm install --prod --frozen-lockfile`,
  so `pg` and nothing else) and the run image with `feeder/`, `package.json` and
  `node_modules`. Nothing from `tests/`, `supabase/`, `scripts/`, `docs/`.
- **User 65534, code owned by root.** The first draft (bzzz#504) copied with
  `--chown=65534`; measured, `/app/feeder` was then writable by the user that runs
  it on a box that mounts the root read-write. Without `--chown` it is not.
- **`--help` does not exist.** `main.mjs` reads `--from`, `--to` and `--member-refs`
  and refuses anything else by name: `--help` exits 2 with
  `{"event":"config_error","message":"unknown argument --help"}`. The test takes
  that as the answer (it proves the entry point loads, `pg` resolves and the
  configuration is read before any connection); it does not add a `--help` to the
  feeder.
- **Secrets stay out by construction and by guard.** The Dockerfile copies three
  paths by name; `.dockerignore` keeps `.env*`, keys, certificates, `.npmrc` and
  the rest of the repository out of the context. `.env.example` is tracked and is
  not in the image either. The guard (`findLeaks`, run on the real image) fails on
  any `.env*`, `.npmrc`, `.netrc`, `id_*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`,
  `*.crt`, `*.jks` file in `/app`, `/root`, `/home`, or any `.env*`/`.npmrc` anywhere
  in the image outside npm's own, and on text in `/app` that looks like a private key,
  a service-role mention, a Postgres URL with a password or a JWT.
- **Seen failing.** With the Dockerfile made to `COPY . ./all`, the `.dockerignore`
  stripped and a planted `.env.sabotaje`, the guard failed naming
  `/app/all/.env.example` and `/app/all/.env.sabotaje`, and the "only the feeder"
  test failed with it; both restored. The guard itself is also tested against
  planted names without docker.
- **Not proved.** The image was not run against a real `bzzz-vecinos` or a real
  database: the container reaches no network in the test. The signature is
  Henry's (`firmar-atestacion-bob.sh`); his public key is not yet in
  `firmantes_imagen`. The build needs network (npm, the registry); the digest is
  the one bzzz#504 measured, built here on linux/arm64, not on the box's platform.

## Feeder: the database password from a `KEY=VALUE` file (BOb-engine#76)

- **Why.** The box's isolation check (`comprobar-aislamiento.sh`, Bob-New) refuses any
  mounted file that holds a URL with a password, so `BOB_FEEDER_DB_URL_FILE` cannot be
  mounted there. It accepts a `KEY=VALUE` file with the container's own login.
- **What `readConfig` does now.** Order: `BOB_FEEDER_DB_URL_FILE`, then `BOB_FEEDER_DB_URL`
  (laboratory, unchanged), then `BOB_FEEDER_ENV_FILE` (key `BOB_FEEDER_CLAVE`) plus
  `BOB_FEEDER_DB_HOST` (required), `BOB_FEEDER_DB_PORT` (5432), `BOB_FEEDER_DB_NAME`
  (postgres), `BOB_FEEDER_DB_USER` (bob_feeder). User, password and name are
  percent-escaped. An unreadable file, a missing or empty key, a missing host or a bad
  port is a `ConfigError` (exit 2) that names variable and path, never the password.
- **Seen failing.** The new tests failed against the old `readConfig` (6 of 7), and the
  `.env.example` guard failed until the variables were documented. Sabotages, each turning its test
  red: password not escaped, the empty-key check removed, the port not validated, the
  `BOB_FEEDER_DB_URL` fallback removed. Not sabotaged: the rule that no message carries the
  password (the messages only ever use `e.code`).
- **Not proved.** Not run against a box or a real database.

## Feeder: the KEY=VALUE login, after the security review of #77

- **Why.** The review of #77 (merged as 5b2e37c) found three medium issues in `readDbUrl`:
  the host was neither validated nor escaped (`BOB_FEEDER_DB_HOST='x@evil.example'` makes
  pg-connection-string connect to `evil.example` with the password; `/`, `?`, `#` change
  host, `sslmode` and `options`), the three login modes combined silently (a URL won over
  the file), and nothing stopped `BOB_FEEDER_CLAVE` from coming from the environment.
- **What `readConfig` does now.** Exactly one of `BOB_FEEDER_DB_URL_FILE`, `BOB_FEEDER_DB_URL`,
  `BOB_FEEDER_ENV_FILE`; two or more is a `ConfigError` naming them. This also changes the
  old rule that the URL file won over the URL variable. `BOB_FEEDER_CLAVE` in the environment is a
  `ConfigError` in every mode. The host must match `^[A-Za-z0-9.-]+$` or
  `^\[[0-9a-fA-F:]+\]$`; the port must be digits, 1 to 65535. Name and user are escaped and
  kept only if pg's own decoder gives them back (`decodeURI` for the name,
  `decodeURIComponent` for the user). The password file (and the URL file) is read by
  `readSecretFile`: a regular file checked on the open descriptor, at most 4096 bytes.
  Error messages name variables and paths, never values.
- **Seen failing.** The nine new or changed tests failed against 5b2e37c (with the new
  exports stubbed so the file loaded). Then each guard was removed on its own and its test
  turned red: host, port, name/user round trip, the mode check, the environment check, the
  size check, the regular-file check, and a message that echoed the host (caught by the test
  that looks for a sentinel password in every error message). The tests parse the URL with
  the pg-connection-string that pg uses, not with `new URL`.
- **Not proved.** Not run against a box or a real database. A bracketed IPv6 host passes the
  check, but pg-connection-string hands it to pg with its brackets; that it connects was not
  tried. `.env.example` still shows `BOB_FEEDER_CLAVE=` as if it were a variable (left to
  Henry; the `.env.example` guard now skips that key).

---

## Contrato 0.6 · aceptado por Henry (29 nov)

Henry decidió el 29 nov aceptar la 0.6 y el Slice 3 él mismo, sin esperar a
Federico: «contrato 0.6 «aceptado por Henry»» y «slice 3 «aceptado por
Henry»». La cabecera de `docs/contracts/projection-contract.md` pasa de 0.5.3 a
0.6. Antes decía «se queda en 0.5.3 hasta que Federico acepte»; esa condición
la reemplaza esta decisión.

Marcado «0.6, aceptado por Henry (29 nov)»:

- F-28 (corregida), F-29, F-30, F-31 (reformulada), F-32, F-33, F-34, F-38, F-39
  y F-41: el Slice 3 y su spec, `docs/slice-3-absent-not-zero.md`.
- La aclaración del §10 del Slice 3: el cero por actor se deriva al leer.
- Lo que propuso el Slice 4: F-61 (el peso mecánico), F-60 (la cifra de la celda
  MECA) y el vocabulario del panel.

**Lo que Federico cambie después llega como migración**, como se hizo con el
Slice 3: el contrato no se reabre, y un cambio suyo es una migración nueva.

Fuera de 0.6, sin cambio:

- **F-62** (la regla de las señales de RUM a un estado MECA) sigue siendo de
  Federico. Decisión de Henry del 29 nov, retransmitida: «F-62 enters with the
  same mark if Federico doesn't deliver it in time».
- «Proposed for 0.6 · retention moves to P5» (Slice 5): no estaba en la lista de
  Henry y queda como estaba hasta que él diga otra cosa.
- F-34 lleva la marca, pero su contenido es que cómo se resuelve una ref de AREP
  sigue abierto, fuera del Slice 3: se acepta que esté abierto, no una solución.

## Feeder: el vocabulario de Febor (1 dic)

**Hallazgo.** En la caja de Febor, el backfill del 8 oct al 1 dic terminó con
`ok:true` y las ocho tablas `bob.proj_*` quedaron en 0: `kindOf()` solo conocía
los nombres nativos (`turn`, `conversation_close`, …) y los conectores de Febor
(`pbx`, `ycloud`, `ycloud-atencion`) escriben los suyos en
`bzzz.business_events`, sin traducir.

**Cambio.** `translate()` en `feeder/event-mapping.mjs`, antes de `kindOf()`,
con una tabla explícita (`FEBOR_VOCABULARY`). Los nombres nativos y los
desconocidos pasan sin tocar; un desconocido sigue siendo `other`. El evento
traducido conserva sus atributos crudos y lleva `bob.mapped_from`. Propuesto
para que Henry lo firme en el PR:

| Nombre del conector | Clase | Qué afirma |
|---|---|---|
| `whatsapp.inbound_message.received`, `whatsapp.mensaje.recibido` | customer_turn | escribió un cliente |
| `whatsapp.message.updated` con `whatsapp.estado = sent`, `whatsapp.estado.sent` | business_turn | la empresa envió; delivered, read y failed son el mismo mensaje: `other` |
| `atencion.conversacion.resuelta` | close, `resolved` | human (ref `atencion.asesor.id`) si hay `atencion.ultimo.asesor`, si no asa |
| `pbx.llamada.contestada` | close, `resolved` | human (ref `pbx.agente.id`) |

Fuera: `business.failed` (mezcla llamada perdida, conversación sin respuesta y
WhatsApp fallido; `proj_deliveries` guarda los intentos de la cola de salida de
BOb, no esos), `pbx.cola.foto` y los demás resultados.

**Regla nueva en el feeder.** Un cierre traducido que es el primer evento de su
conversación no escribe `interaction_duration` (sería 0 ms): en Febor el cierre
viaja solo, con su propia correlación. Los cierres nativos no cambian.

`MEASURED`, `ZERO_RULES` y `kindOf()` no cambian; `tests/slice3-cell-state.test.mjs`
sigue cuadrando. Pruebas: `tests/feeder-febor-vocabulary.test.mjs`.

**Revisión de #89.** Un turno de negocio traducido no trae `actor.type`, y
`proj_durations.actor_type` es NOT NULL: si un entrante y un `sent` compartieran
conversación, el insert de toda la pasada fallaría. Ahora el turno traducido
sin tipo no escribe `response_time` y se cuenta en `untypedTurns`; el tipo es
el parámetro `actorType` de la fila de la tabla (hoy `null`). Un evento
traducido que no trae `actor.ref` no suma a la ruta B (`unresolvedAgentRefs`):
va a `translatedWithoutRef`. Los dos contadores salen en `step_done`.

**Decisión de Henry (1 dic):** «Sin atribuir por ahora». Los envíos de WhatsApp
de Febor quedan sin `actor.type` (`actorType: null` en las dos filas de
`sent`): no escriben `response_time` y se cuentan en `untypedTurns`.

## Feeder: los abandonos del PBX de Febor en `abandoned_in_queue` (1 dic)

**Hallazgo.** En la caja de Febor, del 8 oct al 1 dic, la fuente `pbx-febor`
trae `business.failed` 1388, `pbx.llamada.exitwithkey` 421, `desconocido` 319,
`exitempty` 10, `failed` 8 y `busy` 4, y ningún `pbx.llamada.abandonada` ni
`expirada`. El feeder no tenía camino de conteo para `abandoned_in_queue`:
estaba fuera de `MEASURED` y nunca se escribía.

**Por código, no por la caja.** El conector `pbx` de Bzzz
(`conectores/fuentes/pbx.json` y `nucleo/mapeo.py`, `_nombre`) emite **un
evento por llamada**: `business.failed` si `resultado` es `abandonada` o
`expirada`, y `pbx.llamada.<resultado>` en otro caso, nunca los dos. El
resultado viaja siempre en `pbx.llamada.resultado`. Por eso no hay doble
conteo, y el `business.failed` de otra fuente (ycloud, ycloud-atencion, el
canario) no lleva ese atributo y sigue en `other`.

**Cambio.** Propuesto para que Henry lo firme en el PR:

| Nombre del conector | Clase | Métrica |
|---|---|---|
| `business.failed` con `pbx.llamada.resultado` = `abandonada` o `expirada` | queue_abandon | `abandoned_in_queue`, `user` |
| `pbx.llamada.exitwithkey` | queue_abandon | `abandoned_in_queue`, `user` |
| `pbx.llamada.exitempty` | queue_abandon | `abandoned_in_queue`, `user` |
| `pbx.llamada.busy`, `.failed`, `.desconocido` | other | — (pregunta para Henry) |

- Camino de conteo: la clase `queue_abandon` (el feeder la lee del nombre
  propio `queue_abandoned`, que solo produce `translate()`) suma
  `abandoned_in_queue` con `user`, como las métricas del cierre. Es tráfico
  (liveness). `abandoned_in_queue` entra en `MEASURED` en este mismo cambio. Su
  `ZERO_RULES` no cambia: capacidad `queue`, `user`, degenerada, sin
  precondición de `idle_bound`.
- `abandoned` (el de `idle_bound`) no se toca. Los nombres nativos de BOb no
  cambian de sentido.
- Guarda: `tests/slice3-cell-state.test.mjs` y su fixture ganan un abandono
  nativo en el bucket 03:10 de WhatsApp. `abandoned_in_queue` sale de la lista
  de no medidas, y el bucket de solo sonda, que declara `queue`, pasa a leer un
  cero observado.

## Feeder: una llamada del PBX, un conteo (1 dic)

**Hallazgo.** El conector `pbx` emite un evento por llamada, pero el tercero
puede reenviar el mismo id de llamada (`correlation_id`, el `linkedid`) con
otro resultado. `project()` contaba eventos, no llamadas: un
`business.failed` (`abandonada`) seguido de `pbx.llamada.contestada` con el
mismo id sumaba en `abandoned_in_queue` **y** en `resolved`. La nota "no hay
doble conteo" de la sección anterior vale para el conector, no para el
tercero.

**Cambio.** `latestPbxCalls()` (`feeder/event-mapping.mjs`) corre en
`project()` antes de `translate()` y deja un solo evento por llamada del PBX
por (tenant, `source_key`, `correlation_id`): el último en llegar, como las
alertas 23 y 24 de Bzzz.

- Llamada del PBX: un evento con `pbx.llamada.resultado`, que no es
  `pbx.llamada.transcrita` ni `pbx.cola.foto`, y con `correlation_id`. Los
  eventos nativos de BOb y las otras fuentes de Febor no llevan ese atributo y
  no se tocan: dos cierres nativos en una correlación siguen contando dos.
- "El último en llegar": `ingested_at` cuando los dos eventos lo traen (el
  truth store de vecinos lo pasa tal cual, puede venir nulo); si no,
  `event_time`; si empatan, el orden de entrada.
- Contador nuevo `supersededCalls`: los eventos descartados dentro de la
  ventana. Lo devuelve `runFeeder` y lo registra `step_done` en
  `feeder/main.mjs`, como `untypedTurns`.

**Límite.** La deduplicación vale dentro de una lectura (contexto, ventana y
lectura adelantada). Si el reenvío llega después de que la ventana del primer
resultado ya se escribió, esa ventana conserva el primer conteo hasta que se
reconstruya.

## Feeder: tiempos del PBX y de WhatsApp de Febor (1 dic, tarde)

**Decisiones de Henry (1 dic):**
1. `pbx.espera_s` es el `response_time` del agente humano (`human`) en `pbx-febor`.
2. `pbx.conversacion_s` alimenta `interaction_duration` (`user`).
3. Todo envío de WhatsApp de Febor (`ycloud-febor`) se atribuye a `human`; los
   recibidos son `user`. Esto reemplaza «Sin atribuir por ahora» de la mañana.

**Unidades, del conector** (Bzzz `conectores/fuentes/pbx.json` y
`altas/pbx.md` §2): `espera_s` y `conversacion_s` son segundos enteros (la
forma admite decimales); `entrada`, `respuesta` y `fin` son horas unix en
segundos.

**Cambio.**
- `pbx.llamada.contestada` lleva lo que midió el conector, en ms:
  `bob.response_ms` (de `espera_s`) y `bob.duration_ms` (de `conversacion_s`).
  Solo un número positivo es una medida: vacío, 0 o mal formado no escribe
  nada. El feeder los usa en el cierre: `response_time` bajo el tipo del cierre
  (`human`) si el canal declara `response_time`, e `interaction_duration`
  (`user`) si declara `resolution`, en lugar del tiempo desde el primer evento.
  Una llamada abandonada tiene espera pero no respuesta: no escribe
  `response_time`.
- WhatsApp: los dos nombres de envío pasan a `actorType: 'human'`. El mecanismo
  de `untypedTurns` sigue para una fila con `actorType: null`.
- **El hilo de WhatsApp.** ycloud correlaciona cada evento por su `wamid`, uno
  por mensaje (`ycloud.json`, `"correlacion": "wamid"`), y no trae id de
  conversación. Los dos tipos de evento llevan `miembro.id`, sacado del teléfono
  del cliente (`from` en el entrante, `to` en el estado). La traducción mueve la
  correlación a ese contacto (el propio `miembro.id`) y guarda el `wamid` en
  `bob.correlation_from`. Así un entrante y el siguiente envío al mismo contacto
  se emparejan. No se inventa una conversación: es el hilo del contacto en ese
  canal, y sin `miembro.id` no se empareja nada.

**Lo que no sale, y por qué:** el conteo de turnos de WhatsApp solo se escribe
en un canal con `orga_conversation`, como denominador de las etiquetas ORGA.
Declararla en Febor, que no tiene clasificador, escribiría `label_missing` en el
100 % de los turnos. No se propone; los turnos dan liveness y emparejan el
tiempo de respuesta.

**Revisión independiente de #92 (APTO, con arreglos antes del deploy).**
- **M1:** más de 24 h no es una medida (`MAX_MEASURED_MS`). Un `espera_s` de 20
  cifras desbordaba la suma BIGINT y revertía la corrida del tenant.
- **B1:** la medida se comprueba después de redondear a ms: 0,0001 s es 0 ms y
  no se escribe.
- **B2:** el feeder usa `bob.response_ms` y `bob.duration_ms` solo en un evento
  traducido y solo si son un número finito, positivo y dentro del tope. La
  traducción pisa siempre las dos claves, así que un valor crudo del conector
  nunca llega.
- **M2, propuesto para que Henry lo firme:** el hilo por contacto espera como
  mucho 24 h (`THREAD_MAX_WAIT_MS`). Un envío contesta los mensajes sin
  contestar de las 24 h anteriores, desde el más antiguo de ellos; los más
  viejos se descartan. La cifra depende solo de [envío − 24 h, envío], que las
  24 h de contexto del feeder siempre leen: la misma ventana da lo mismo en cada
  recarga. Un «gracias» de ayer sin respuesta ya no infla la espera de hoy. Los
  turnos nativos no cambian.

## Feeder: los agentes del PBX de Febor, con la ref de §7.2 (1 dic)

**Hallazgo.** El feeder daba unas 120 `unresolvedAgentRefs` al día en Febor y
`proj_actor_metrics` salía vacío. La traducción de #89 ponía como `actor.ref` el
id del agente tal cual (`pbx.agente.id`, `atencion.asesor.id`). Pero el contrato
(§7.2) dice que la ref de un `human` es `<source_key>:<external id>`, con el
namespace tomado de `channels.source_key`. Con el id sin prefijo, ningún agente
dado de alta según el contrato podía coincidir.

**Cambio.** `translate()` arma la ref de un humano como `<source_key>:<id>`, con
el `source_key` del propio evento (= `channels.source_key`), sin namespace
escrito en el código. Sin id no hay ref, y el evento se cuenta en
`translatedWithoutRef`.

**El alta no es código.** Un agente se da de alta con datos en la caja: una fila
en `bob.actors` (`human`, `display_id` = el valor de `agente` como alias, sin
nombre) y otra en `bob.actor_external_refs` con la ref de arriba. Las escribe
`bob_app` con el claim de la organización. Henry tiene el script, idempotente y
probado contra la base local.

**Identidad.** En Bzzz, `pbx.agente.id` es el «id interno» del agente que manda
el tercero. Pasa en claro si cumple `^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}`; si no, se
seudonimiza. Un nombre de una sola palabra también cumple esa forma, y la nota
D47 de Bzzz dice que nada lo comprueba. Antes del alta, el script cuenta las
formas de los valores (solo cifras, seudonimizados, con letras en claro) y para
si hay letras en claro.
## Febor B6 · `bob_autobotz_record_verification` moves into bob, for Bzzz's V15

Found in the rehearsal of Febor's first install on model-01, 29 Nov 2026:
Bzzz 8e7b793, engine d235954. `cadena` applied; the alta (B6) refused with
rc=1, both findings V15, and rolled back. Bzzz commits cde0bef, 3bb0f5f,
c411413 and b83c4e4 run V13 to V15 inside the alta's rehearsal, after the
hand-over. V15 has two looks at SECURITY DEFINER code outside a neighbour's
schemas:

- text: a definer function owned by a superuser or a member of
  `pg_read_all_data` / `pg_write_all_data`, outside bob, whose body, SQL body
  or `SET search_path` names bob;
- effect: a role that is not bob's and not a superuser, owner of any definer
  function outside bob, that can reach something in bob.

`public.bob_autobotz_record_verification` (RS-35) matched both: postgres's,
definer, in public, writing `bob.autobotz`. The effect look listed the 42
relations of bob because postgres can reach them, not because it owns them:
the alta had already handed every one of them to `bob_migrador`. It is the
only definer function postgres owns outside bob, so with it gone the effect
look has no owner to name.

The fix, release/febor-v1 only: `20261121195000_record_verification_into_bob.sql`
moves it with `SET SCHEMA bob`, appended to the install chain, since only
postgres can move it and bob_migrador cannot touch public. It keeps its body,
its search_path, SECURITY DEFINER, and its ACL. The alta then hands it to
bob_migrador, and V15 does not look inside bob. It fails on a box where the
alta already ran (postgres holds no CREATE on bob there), so lab-02 and a
port to main need another path.

Guard: `scripts/owner-chain-check.mjs` §V runs both looks on the box layout
(CI job "Chain applies as bob_migrador (O-3)"). The text look counts any owner
that is not bob's, which is stricter than V15. The self-checks plant a definer
function of postgres and one of supabase_admin, plus a relation of bob handed
back to postgres, and each is seen. The guard was red on the commit before the
fix.

## Slice 4b · Topics and terms, the part that does not wait for D55 — built (29 Nov)

Spec: `docs/slice-4b-topics.md` (#79). Henry's answers of 29 Nov: P1 a, P2 a,
P3 b, P4 c, P5 a, P6 a, P7 a, P8 a, P9 a, P10 a, P11 a, P12 a; the P11 value,
5, the same day. Built on `release/febor-v2` (`f105457`), test first. Three
migrations in the resto, `20261201100000` to `20261201100200`, applied as
`bob_migrador`; nothing in `supabase/provision/` and the install chain does not
change. Tests: `tests/slice4b-topics.test.mjs` (database) and
`tests/slice4b-terms.test.mjs` (the feeder's rules, no database).

**Nothing of D55 is built:** no projection (`proj_topics_conversation`,
`proj_topics_turn`, `proj_terms`), no read function, no row of
`bob.cell_catalog`, no writer of terms. The count of eight does not move, so P1
changes nothing yet. Guards G1 to G4, G16's projection half, G17, G18 and G20's
database half wait with them.

### Proposed for 0.6 · accepted by Henry, not by Federico

1. **F-70 · three capabilities (P6 a) — contract change, §9.1.** The CHECK of
   `channel_capabilities` goes from fourteen values to seventeen:
   `topics_conversation`, `topics_turn` and `terms`. A voice channel that does
   not declare `topics_turn` shows its questions and actions as «not
   configured», by declaration and never by its channel type (Relevo task 10).
   Proposed under 0.6, **aceptado por Henry** (29 Nov, his answer to P6). No
   metric of the catalog requires them yet. `20261201100200`.
2. **F-65 · the feeder writes one configuration datum (P2 a).** §1 and §9 say
   configuration is written by `bob_app`. A proposed topic is written by the
   feeder, through one named definer, `bob.topic_register_proposed(org, label)`,
   and through nothing else.
3. **F-64, its first half · the bob_app grants guard (§10).** A per-organization
   configuration with a composite key (`bob.topics`, and every non-projection
   table with a foreign key to it) holds SELECT, INSERT and UPDATE and no
   DELETE; `bob.topic_rejections` is read-only for bob_app. The «eight» of §6
   and §10 stays until a projection arrives.
4. **F-68 · folding without an approved extension (P7 a).**
   `bob.topic_label_norm` is `IMMUTABLE`, `lower()` and `translate()` over a fixed
   map; `unaccent` is not installed. The feeder's copy is `feeder/terms.mjs`,
   compared with it on a shared list (§12).
5. **F-71, in part · text in bob (P9 a), retention and offboarding (P12 a).**
   `topics.label` and `topic_rejections.label_norm` take drone text, redacted
   upstream; the database cannot check it. `bob.topic_rejections_prune()`
   (13 months by `last_seen_at`, not scheduled until the P5 timer exists) and
   `bob.topic_registry_offboard(org)` run as their owner; no running role holds
   DELETE.
6. **F-72 · the first state is `proposed`, not `pending`.**
7. **P11 a · the term minimum.** `bob.topic_config.term_min_count`, default 5
   (Henry, 29 Nov), NULL allowed. That default is the one place the value is
   set. An organization with no `topic_config` row, or with NULL, has declared
   nothing and no term is written. The feeder applies it before writing
   (`termsToWrite` in `feeder/terms.mjs`), folding and summing first; how it
   reads the value is the drone's frontier (§12), not built.

### Choices the build made, for Henry

- **The version of the term list has no column.** §7 puts
  `topic_config.term_list_version` behind a definer trigger, and P2 a allows one
  definer in this slice. So each topic and alias carries `list_changes`, moved
  by one by an invoker trigger when the row enters or leaves the drone's list,
  and `bob.topic_term_list_version(org)` sums them. It moves by one per change,
  and no role writes it, the owner included (G21).
- **Who may propose.** A topic is born `proposed` only through the function
  (the trigger checks that the writer is the table's owner); a person's topic
  is born `registered`, a drone's `proposed`, nothing is born `retired`.
- **`cap` on a rejection** is recorded only for `cap_reached`; NULL for the
  other three reasons.
- **The function holds the feeder to its claim** (F-22): another organization
  than the claim's, or no claim, raises 42501. That is its only error.
- **Term discards** are counted by distinct folded term, with two reasons the
  spec does not list: `term_empty` and `min_count_not_declared`.
- **The alias lock.** The two triggers and the function take the same advisory
  lock per organization, so a label and an alias written at once cannot both
  pass the collision check.

### Seen failing first — in part

Both test files were committed before the migrations (`396e844`). The pure
file (`slice4b-terms`) was red locally, with no module. In CI (run
46319092197) the schema job went red on the first guard that moved, the bob_app
grants guard in `slice2-schema` («the registry discovery found nothing»), and
the job stops at its first red step: **`slice3-cell-state` (the count of 17)
and `slice4b-topics` did not run on that commit, so they were not seen red one
by one.** A temporary commit that ran them first was not made: the edit of
`.github/workflows/ci.yml` it needed was refused in that session, and it was
left to Henry. The discovery guards (G6, G9, G13) carry a self-check that plants
the spec's sabotage in a rolled-back transaction and must see it.

### Review of 7ce2c95, applied

No finding Critical or High. Applied in one commit, test first; each new test
carries the breakage planted in a rolled-back transaction and must see it.

- **M1 · a bad label is a row, never an error.** An empty label, or one over 120
  characters once folded, was 22023, which aborts the tenant's batch and every
  rebuild after it. Now it is a rejection row with a fifth reason,
  `label_invalid` (its `label_norm` cut to 120), and the function returns NULL.
  The length is measured after the fold, and a proposed label is stored with its
  whitespace collapsed, so a label of 121 characters that folds to 3 is valid.
  Planted: the version that raised.
- **M2 · guards that could pass while broken.** The test header now says which
  tests were seen red and which were not (above). The executors of
  `topic_register_proposed`, the prune and the offboarding are read over
  discovered roles, with a floor of the six, and a planted GRANT EXECUTE to
  `bob_app` must be seen. G6 discovers its roles the same way (every role not a
  superuser, not `pg_*`, not the owner nor a member of it) instead of a fixed
  list.
- **M3 · known gap: the 13-month retention of `topic_rejections` is not
  enforced.** `bob.topic_rejections_prune()` exists and is tested, and nothing
  calls it. There is no scheduled path in this repository that can call it
  safely: the ghost reconciliation (`reconciliation/ghosts.mjs`) is driven by
  the application's timer, which is not here (P5 §4), and runs as `bob_app`,
  while the prune runs as the owner only. Follow-up: when the P5 timer exists,
  it runs the prune as the owner (or a later decision gives it a named path),
  with a test that the timer calls it; until then rejection rows accumulate,
  one per label and reason.
- **Low · the suite with `bob_migrador` as owner.** Not added. The only job
  with that layout is «Chain applies as bob_migrador (O-3)», and running this
  file there needs a step in `.github/workflows/ci.yml`, which this change does
  not touch. The O-3 job already checks what matters about the definer on that
  layout (owner, search_path, 0 V15 findings). For Henry: one step running
  `tests/slice4b-topics.test.mjs` in that job, connecting as `supabase_admin`
  like the R6 step.

## La foto de la cola: una novena proyección, `proj_queue_snapshot` (1 dic) **[PROPUESTA · la firma Federico]**

**Hallazgo.** El PBX de Febor manda `pbx.cola.foto` cada 5 min por cola, con
`pbx.cola.en_espera`, `pbx.agentes.con_sesion`, `pbx.agentes.disponibles` y
`pbx.agentes.en_llamada`. El feeder lo descartaba, y ninguna tabla podía
guardarlo con honestidad:
- La fila «Disponibles» Human es FR-20: un conteo **distinto** de actores con un
  turno vivo en `actor_shifts`. Esa tabla es intención autorada («NOT liveness»,
  dice su migración) y la escribe la caja, no el feeder.
- La foto trae conteos por cola, sin identidades. Convertirla en turnos sería
  inventar actores.
- Sumar los agentes libres de varias colas es justo el defecto de FR-20: un
  agente en dos colas cuenta dos veces.
- Usarla como `uptime_probe` daría liveness, pero no «Disponibles» ni el estado
  de la cola. Además, varias colas de una misma central en el mismo instante
  inflarían el uptime.

**Enmienda (contrato §6.9, migración `20261201110000_queue_snapshot.sql`).**
- **`bob.proj_queue_snapshot`.** Una fila por (canal, cola, bucket de 5 min), con
  la última foto del bucket. Las cuatro cifras son `INTEGER >= 0` y valen NULL
  cuando la foto no las trae (PR-10). Lleva `sealed`, procedencia y la CHECK del
  grano, y el instante cae dentro de su bucket. Tiene particiones, PR-4 y RLS
  como las otras ocho, y `proj_ensure_partition` acepta ahora nueve.
- **Son medidores, no conteos.** No se suman entre buckets ni entre colas.
- **`bob.bob_queue_state(org, channels[], at)`.** INVOKER, bajo RLS, ejecutable
  por `bob_app` y `authenticated`. Da la última foto de cada cola: `observed` si
  tiene como mucho 10 min (dos fotos); si es más vieja, `not_observed` con
  `snapshot_stale` y sin cifras. Una fila por cola, sin total.
- **El feeder.** `pbx.cola.foto` se traduce a la clase nativa `queue_snapshot`.
  Se escribe solo en un canal que declara `queue` (F-29: el canal tiene cola).
  - Una cifra que no sea un entero de 0 a 1 000 000 no se escribe (NULL), nunca
    cuenta como 0.
  - Sin nombre de cola no hay fila.
  - No da liveness ni escribe ceros: no es una sonda.
- **FR-20 no cambia.** La fila «Disponibles» Human sigue siendo el conteo
  distinto de actores en turno. La cola es una fila aparte. Que «Disponibles» lea
  la foto sería un cambio de FR-20, y no se propone.

**Las guardas, sin número (P1 de `docs/slice-4b-topics.md`).** §6 del contrato se
titula ahora «The projection tables». `contractProjectionNames()`, en
`tests/helpers/db.mjs`, lee de ahí la lista. Las guardas de `slice2-schema`,
`slice2-feeder` y `vecinos-feeder` comparan lo que hay en `bob` con esa lista,
en vez de con un 8 escrito a mano.

**En la caja, después del deploy.** Hay que declarar la capacidad `queue` en el
canal `pbx-febor`, si no está ya por #90, y recargar la historia.

### La foto de la cola, renumerada para la caja de Febor, y la revisión de #94 (1 dic)

**Por qué cambia la versión.** `release/febor-v2` trae
`20261201100000_slice4b_topics_registry.sql`, la misma versión que tenía la foto
de la cola en #94. La caja de Febor ya aplicó hasta `20261201100200`, y `resto`
solo descubre versiones mayores que `max(bob.schema_migrations)`. Con la versión
de #94, la migración ni se descubría ni podía convivir con la de la release.
Pasa a `20261201110000_queue_snapshot.sql`. El contenido no cambia, salvo la
cabecera. #94 no corrió en ninguna caja, así que renombrarla no reescribe nada
aplicado.

**Cómo se deshace.** DROP de `bob.bob_queue_state` y de `bob.proj_queue_snapshot`
(con sus particiones), y recrear `bob.proj_ensure_partition` con las ocho
proyecciones de `20261118100200`. Está escrito en la cabecera de la migración.

**Hallazgos de la revisión independiente de #94.**
- **Medio. Un nombre de cola largo hacía fallar la transacción del tenant.**
  La CHECK es `length(queue_ref) BETWEEN 1 AND 128`. Ahora el feeder descarta la
  foto si `pbx.cola` pasa de 128 caracteres, contados como los cuenta `length()`
  (puntos de código, no unidades UTF-16). Un `queue_snapshot` nativo, que llega
  sin traducir, pasa por el mismo límite y por la misma validación de cifras
  antes de escribirse. Un nombre que no es texto ni número tampoco se escribe.
- **Bajo. La prueba de tenant probaba el filtro, no la RLS.** Ahora llama con el
  claim de B y `p_org = A`: el `WHERE` deja pasar las filas de A y solo la RLS
  las oculta.
- **Bajo. Dos títulos de `tests/feeder-febor-vocabulary.test.mjs` ya no decían
  lo que comprobaban.** Se reescribieron.
- **Informativo (§6.9).** Una foto de 10 min o más ya cuenta como vieja. Una
  cola sin foto en las últimas 24 h no aparece, ni siquiera como `not_observed`.

**En `release/febor-v2` (rama `febor-v2-cola`).** La misma migración, con la
versión `20261201110000`, encima de las seis migraciones de la release, de las
que la última aplicada en Febor es `20261201100200`. La rama no lleva el feeder:
el feeder se despliega desde main, como imagen. Por eso
`tests/pbx-queue-snapshot.test.mjs` escribe aquí las filas como `bob_feeder`,
con el claim del tenant y `proj_ensure_partition`, en vez de con `runFeeder`.
Las pruebas de la tabla y de `bob_queue_state` son las de main. Las guardas de
§6 (`contractProjectionNames`) y los cambios de `slice2-schema`, `slice2-feeder`
y `vecinos-feeder` son los de #94.

**Seguimiento de la revisión de #95: un NUL en el nombre de la cola (2 dic).** El
texto de Postgres no admite el carácter NUL (error 22021). JSON sí lo admite, así
que un `pbx.cola` como `"servicio\u0000"` pasaba el límite de 128 caracteres y
hacía fallar el INSERT y, con él, la transacción entera del tenant. Ahora el
feeder descarta esa foto, traducida o nativa, igual que un nombre de más de 128
caracteres. El mismo hueco puede existir en otras columnas de texto que escribe
el feeder. Esto solo cierra el de la cola, que era el que señaló la revisión.

### Quién cierra una atención de Febor: `atencion.atiende` (2 dic)

**Por qué.** La entrada del 1 dic atribuye `atencion.conversacion.resuelta` a
`human` si trae `atencion.ultimo.asesor`, y si no a `asa`. En la caja de Febor
los 30 cierres traen esa marca y `atencion.asesor.id`, también los que cerró la
IA, así que los 30 iban a `human` y la IA salía en 0. `atencion.atiende` dice
quién cerró: `IA` en 24 y `ASESOR` en 6.

**Cambio.** Decide `atencion.atiende`, sin espacios y sin distinguir mayúsculas:
`IA` → `asa`, sin ref; `ASESOR` → `human`, ref `<source_key>:atencion.asesor.id`.
Sin `atiende`, o con otro valor, se aplica la regla del 1 dic tal cual. Mapeo
firmado por Henry el 2 dic. `atencion.paso_a_humano` sigue fuera: 17 cierres lo
traen y solo 6 los cierra un asesor; falta decidir qué cuenta como escalada.

**Riesgo conocido.** Un valor nuevo de `atiende` (p. ej. `BOT`) cae a la regla
del 1 dic, que en Febor da `human`. No se avisa todavía.

**En la caja, después del deploy.** Declarar el canal `ycloud-atencion-febor`
(capacidad `resolution`; actores `user`, `human` y `asa` presentes, `arep` no) y
recargar la historia.

## Slice 8 fase 1: anomalías con nombre y AutoBotz no mutativo (9 dic) **[DECIDIDA · Henry, 9 dic: A1–A12 con la opción recomendada]**

Spec en `docs/slice-8-anomalies-autobotz.md`, sobre la ADR 0004. Solo documento:
ninguna migración ni test todavía. Dos hallazgos (F-64 a F-72 ya están en `main`; F-80 en adelante los usa #102, que deja F-73 a F-79 para las specs del 9 dic):

- **F-73 · el drain nunca miró `mutative`.** Desde Slice 6, un binding mutativo
  sin `requires_approval` escribe su intención `queued` y `bob_outbox_drain` la
  devuelve. Con el stub no ejecuta nada; con un transmisor real ejecutaría una
  acción mutativa que nadie aprobó. La spec lo cierra en admisión (queda
  `awaiting_approval` y la fila guarda `mutative`, con las filas previas
  marcadas como mutativas) y en la transición (se niega `drained`), y
  `bob_app` deja de poder cambiar `autobotz.mutative`. Cambiar `mutative`
  devuelve el binding a `unverified`, como RS-32 ya hace con `type`,
  `reference` y `binding`. Todos los roles salvo el dueño (`service_role` incluido) pierden EXECUTE sobre
  `bob_autobotz_record_verification`, porque si no la aplicación podría
  declarar, verificar y drenar por su cuenta: verificar pasa a ser del dueño
  (A12). Todo antes de que exista transmisor (§7).
- **F-74 · `bob.anomaly_rules` tiene la forma de Bob-New y ninguna línea base.**
  `rule_type`, `condition`, `keywords` y `freq_threshold` describen reglas de
  palabras y de frecuencia; `name` es `''` por defecto, y nada en este repo la
  lee. La spec la extiende en su sitio, con `enabled` en false por defecto, y
  deja esas columnas sin leer hasta revisar qué escribe Bob-New (§2).

Para Federico, cuando Henry firme: los valores por defecto de §3.3 (3.5 / 5,
14 días, 48 celdas) y una señal de vida de las detecciones por tenant, sin la
cual un Flink conectado y callado se lee como ausente (§6).

## Slice 8 phase 1 · built (11 dic)

Construida sobre la spec de arriba, test primero. Seis migraciones:

| Migración | Qué hace |
|---|---|
| `20261211210000_slice8_anomaly_rules` | Columnas de la regla con nombre, su CHECK, el trigger del catálogo, `bob_effective_anomaly_durations` y el CHECK de `response_rules` (una respuesta sobre una regla de anomalía no lleva `trigger_level`: dispara en el `deviation` de la regla). |
| `20261211210100_slice8_anomaly_status` | `bob_anomaly_status`: lee `bob_cell_state` una sola vez y arma la línea base con un join; solo celdas `observed`, no provisionales y sin `actor_not_present`, y nunca la celda juzgada. |
| `20261211210200_slice8_anomaly_state_and_alerts` | `bob.anomaly_evaluation_state`, y las columnas y CHECKs de `alert_log` para alertas de anomalía. |
| `20261211210300_slice8_anomaly_evaluate` | `bob_anomaly_evaluation_input`, `bob_evaluate_anomalies_at` (mismo lock que la mitad de umbrales) y `bob_evaluate` reemplazado: las dos mitades en un solo instante y una sola transacción. |
| `20261211210400_slice8_detections_read` | `bob_detections`: las detecciones de Flink, solo para leer, sin alertar. |
| `20261211210500_slice8_outbox_non_mutative` | §7 y F-73: admisión, transición y `bob.bob_outbox_drain` dejan salir solo intenciones no mutativas de un binding habilitado y verificado; `bob_app` pierde UPDATE sobre `autobotz.mutative`; verificar pasa a ser del dueño. |

**En rojo antes de verde.** `tests/slice8-anomalies.test.mjs` (pruebas 1–28 del §9
y los guards del §8): 38 de 39 fallaron contra la cadena sin las migraciones; la
que pasó es el guard de grants, que sin funciones nuevas no comprueba nada.
`tests/slice8-outbox.test.mjs` (29–35, 32a–32e, §8.4, §8.5): las 16 originales
fallaron sin `210500`; el aviso A8 y F-86 los vi fallar por sabotaje.

**Sabotajes.** Cada uno aplicado sobre la cadena completa y revertido después:

| Sabotaje | Cae |
|---|---|
| El drain ignora `mutative` | 31, 32 |
| La transición ignora `mutative` | 31, 32, §8.4 |
| `mutative` fuera de la tupla que invalida la verificación | 32b (era un hueco; añadí el caso) |
| La admisión sin `b.mutative OR` | 29 |
| La admisión conserva el `mutative` del escritor | 34 |
| RS-32 sin `mutative` | 32c |
| `bob_app` conserva UPDATE(`mutative`) | 32a, 32d |
| `bob_app` conserva EXECUTE de `bob_autobotz_record_verification` | las dos 32e |
| PUBLIC ejecuta `bob.bob_outbox_drain` | 35 |
| Un grant de otro grantor en `mutative` o en verificar | el check de la migración (32d, 32e) |
| La línea base toma toda celda, en cualquier estado | 5, 6, 7, 8, 10, 15 |
| La celda juzgada dentro de su propia línea base | 5, 6, 7, 8, 10, 15 |
| `bob_anomaly_status` lee `proj_detections` | guard de `pg_depend` |
| `bob_evaluador` ejecuta `bob_evaluate_anomalies_at` | 21, guard de grants |
| Sin `pg_advisory_xact_lock` en la mitad de anomalías | 22 |

La 22 sobrevivió al principio: esperaba 300 ms fijos antes del commit de la
primera pasada, y la lectura de la segunda (`bob_cell_state` es lenta) terminaba
después, veía el estado ya escrito y no disparaba. Ahora la prueba espera en
`pg_locks` a que la segunda pasada quede bloqueada y exige que sea en el lock
advisory. Sin el lock, la segunda escribe su alerta y se bloquea en el upsert
del estado: dos alertas.

**Tests de Slice 6.** Con F-73 cerrado, AB1 (mutativo) queda en
`awaiting_approval`. `tests/slice6-registries-outbox.test.mjs` verifica como
dueño (`ownerDoes`), usa AB5 donde la intención debe quedar `queued` o drenar, y
gana un caso: el tenant ya no puede verificar (42501). Slice 5 no cambió.

**A11 · los valores del §3.3 no son default de columna.** `deviation`,
`critical_deviation`, `baseline_days` y `min_baseline_n` no tienen DEFAULT: cada
regla los declara. Los números de la spec (3.5 / 5, 14 días, 48 celdas) esperan
a Federico; cuando los confirme se cargan como configuración, no se inventan.

**Aviso A8.** `scripts/box-checks.mjs` gana `queuedIntentionWarnings` (intenciones
`queued` de más de una hora, con el binding y el motivo) y `scripts/box-check.mjs`
lo imprime como WARN.

Tres hallazgos (F-88 y F-89 quedan libres):

- **F-85 · `bob_migrador` no puede reemplazar `public.bob_outbox_drain`.** El
  drenaje bueno vive en `bob.bob_outbox_drain`, solo para `bob_app`; la versión de
  `public` falla cerrada por la transición. `outbox/stub-drainer.mjs` ya usa la
  de `bob`.
- **F-86 · el REVOKE de `bob_autobotz_record_verification` solo lo hace el
  dueño.** La migración descubre por el ACL quién conserva EXECUTE y falla si es
  alguien distinto del dueño. El REVOKE va en `supabase/provision/alta-ci.sql`,
  como el de `bob_evaluador`, protegido por `to_regprocedure`. `bob.sql` no se
  toca: es idéntico byte a byte al de Bzzz. En cambio, el UPDATE(`mutative`) sí
  lo revoca `bob_migrador`: tras ALTER OWNER el grantor pasa al dueño nuevo
  (comprobado con ROLLBACK).
- **F-87 · el costo de `bob_cell_state`.** No filtra por métrica: sobre un canal
  (WhatsApp) tarda unos 300 ms con 1 día de ventana y unos 2,5 s con 15 días. El
  fixture tiene 5 canales. `bob_anomaly_status` lo lee una sola vez por llamada,
  solo para los canales que alcanza una regla habilitada y sobre la ventana
  ampliada por la `baseline_days` más larga, así que el costo crece con esa
  ventana y con el número de canales.

**Consumer checks.** Bob-New: el botón Verify deja de funcionar como tenant
(verificar es del dueño). `deploy/caja`: el drenador llama a
`bob.bob_outbox_drain`; la versión de `public` lanza un error (23514) en cuanto
hay en cola una intención que la transición rechaza, y no drena nada, así que
un transmisor que siga en `public` deja de drenar también las válidas. Bzzz: su
alta necesita el mismo REVOKE de `bob_autobotz_record_verification` que
`alta-ci.sql`. Los dos del §10 que faltaban:

- **F-73.** Los bindings de los fixtures de Bob-New que son mutativos y no
  tienen `requires_approval` ahora escriben `awaiting_approval`, no `queued`.
- **F-74.** Qué escribe Bob-New en las columnas legadas de `anomaly_rules`
  (`rule_type`, `condition`, `keywords`, `freq_threshold`), antes de una
  migración que las elimine. `enabled` tiene ahora DEFAULT false: una fila que
  Bob-New cree sin `enabled` no se evalúa nunca.

**Interino.** `public.bob_outbox_drain` falla cerrada y no tiene dueño de
retiro propio: lo reemplaza el REVOKE del dueño, en la próxima firma de la
cadena o en el alta (`docs/slice-8-anomalies-autobotz.md` §12).

## BObee y el productor de sentimiento: specs para construir apagado (9 dic) **[PROPUESTA · Henry decide; F-82 y F-83 van a Federico]**

Dos specs nuevas, solo documentos, sobre las ADR 0002 y 0003 (PR #100):
`docs/bobee-inference.md` y `docs/slice-4-sentiment-producer.md`. No se
construye nada. Los hallazgos se numeran desde F-80 para no chocar con las specs
abiertas el 9 dic (el más alto en las ramas es F-72).

- **F-80 · La base no rechaza por su lado un claim singular ni uno de sesión.**
  `bob.bob_ai_cell_state()` lee `auth.jwt()`, que prefiere `request.jwt.claim`
  y acepta un claim fijado con `set_config(…, false)` en una transacción
  anterior. La prueba de base que pide la ADR 0003 no puede pasar sin un cambio
  en la base. Propuesta: `bob.ai_org()` (solo el plural, singular vacío y un
  sello de la transacción en curso) en una migración del PR que trae el servicio; el LOGIN
  de `bob_ai_ro` es un paso de aprovisionamiento aparte. `docs/bobee-inference.md` §6.
- **F-81 · Un relay en su propio contenedor sería un segundo lector de
  `feeder.env`** (P5 §4). Propuesta: el relay corre dentro de `bob-feeder`.
  `docs/slice-4-sentiment-producer.md` §3.
- **F-82 · Nada define de dónde lee la caja el texto del chat.** Hace falta un
  endpoint de `bzzz-vecinos` que no existe. Es de Federico.
  `docs/slice-4-sentiment-producer.md` SQ-2.
- **F-83 · El ORGA de chat no se reconstruye desde `bzzz-vecinos`**, porque las
  etiquetas vienen del drone. Propuesta: `bob.orga_labels`, un libro de
  etiquetas sin texto, del que se reconstruye `proj_sentiment`. Es una enmienda
  al contrato (§6.2 y la regla de reconstrucción).
  `docs/slice-4-sentiment-producer.md` §6.
- **F-84 · `bob-feeder` gana una salida a internet** hacia su drone, contra
  D77 y P5 §5.2. Propuesta: limitada por el cortafuegos del host. Lo mismo
  aplica al servicio de inferencia, que P5 no ubicaba.
  `docs/slice-4-sentiment-producer.md` SQ-10.
- **Revisión del PR #102 (9 dic), aplicada en el mismo PR.** El LOGIN de
  `bob_ai_ro` sale de la migración a un paso de aprovisionamiento: `bob_migrador`
  es `NOCREATEROLE` y la cadena se aplica entera (desvío de la letra de la ADR
  0003, no de su intención). El helper de R6 tiene que fijar el sello. BS-1 se
  ve fallar por la lectura de vuelta del servicio. El apagado automático escribe
  `classifier_down` sin pedir texto. `label_missing` negativo es
  `accounting_gap`. Las versiones del modelo se acotan con un CHECK.
- **Corrección de texto, sin número.** `docs/slice-4-sentiment.md` §9 D55-a dice
  que el alimentador declara el apagado quitando `orga_conversation`. La ADR
  0002 lo corrige: la capacidad la escribe `bob_app`. La spec del productor
  sigue a la ADR; la del Slice 4 no se reescribe.

## BObee y el productor de sentimiento: specs decididas (12 dic) **[DECIDIDA · Henry, 12 dic: BQ-1 a BQ-8 y SQ-1 a SQ-10 con la opción recomendada; SQ-2, SQ-3 y SQ-10 esperan a Federico]**

Las dos specs pasan de PROPUESTA a DECIDIDA y se construyen apagadas. Lo marcado
**[PROPUESTA]** que BQ/SQ no cubren sigue abierto: el alias `canal-n`, el *long
poll*, el contenedor `bob-presidio`, las cifras de los bancos de BObee (§7.2) y
`label_lag` de 5 minutos. Se quitan las referencias a «PR #100 sin fusionar» (las
ADR 0002 y 0003 ya están en `main`). Numeración desde F-90 (F-80 a F-89 ya usados).

- **F-90 · El LOGIN de `bob_ai_ro` contradice la letra de la ADR 0003.** La ADR
  dice «una migración en el mismo PR»; `bob_migrador` es `NOCREATEROLE` y P5 §4
  pone el LOGIN al aprovisionar. Cuando una spec se aparta de una ADR firmada
  hace falta otra ADR: `docs/adr/0008-login-bob-ai-ro-por-aprovisionamiento.md`,
  en estado PROPUESTA, la firma Henry.
- **F-91 · Nada en la base produce `sentiment_switch_off`.** No aparece en ninguna
  migración ni test de `main`. Un canal sin `orga_conversation` sale hoy como
  `capability_not_declared:orga_conversation`, y la base no distingue un
  «apagado» de un «nunca declarado» sin un dato más. La prueba 22 del Slice 4
  exige `sentiment_switch_off`. **ABIERTO · decide Henry:** (a) la 22 acepta
  `capability_not_declared:orga_conversation` y se enmienda el texto de la ADR
  0002 y del Slice 4 §9; o (b) se añade un dato que lo distinga, lo que pide una
  migración y probablemente toca el contrato (Federico).
- **F-92 · Pruebas fuera de `tests/` quedarían huérfanas.** Las specs ponían las
  del servicio en `inferencia/test/` y las del relay en `feeder/relay/test/`;
  `ci-coverage` solo descubre `tests/**`, así que no correrían en CI sin que
  nadie lo notara (contra «discover, do not enumerate»). Las dos specs pasan a
  `tests/`.
- **F-93 · El `Dockerfile` raíz copia solo `feeder/`.** `inferencia/` necesita una
  imagen propia. Además `feeder/relay/banco/` acabaría dentro de la imagen del
  feeder: o se saca a un directorio aparte o se acepta y se mide en
  `feeder-image.test`. `scripts/construir-imagen-bob.sh` es de Bzzz.
- **F-94 · Bob-New conserva un BObee y un sentimiento viejos que contradicen las
  ADR 0002 y 0003.** Llaman a un modelo desde la web, guardan el texto de la
  conversación con el cliente de service role y clasifican texto fuera del
  drone; `/api/ai` está en `PUBLIC_PATHS` fuera de la caja. **Pendiente de
  comprobar** que la caja cierra esas rutas (`proxy.ts`); no está verificado.
- **F-95 · P5 §4 no nombra los secretos nuevos.** Faltan `drone-inferencia.env`,
  `drone-relay.env`, `inferencia.conf` y `relay.conf`, cada uno con un lector.
  Va en el pedido a Federico (enmienda a D77 y P5 §5.2).

## Decisiones de los módulos de IA: D55, BObee, anomalías, temas, verdad de referencia (7 dic) **[las de contrato, PROPUESTA · la firma Federico]**

**Por qué.** Henry firmó el 7 dic las decisiones que bloqueaban sentimiento,
temas, BObee, anomalías y coherencia. Lo de arquitectura está en las ADR 0002 a
0007. Esta entrada lista solo lo que toca el contrato. Nada de esto está
construido.

**Lo que firma Henry y no cambia el contrato:**
- D55 (ADR 0002): el drone es un VPS por cliente; toda conexión sale de la caja y
  el drone nunca toca Postgres; Claude con la cuenta del cliente; solo chat
  redactado, por fuente, con aceptación escrita; la voz nunca sale. Slice 4 §9,
  D55-a, b, d y e, tal como los recomienda la spec: sin columna ni tabla nueva;
  el motivo `sentiment_switch_off` y el apagado automático contado como
  `classifier_down`.
- BObee (ADR 0003): `bob_ai_ro` pasa a LOGIN solo en el PR del servicio, con las
  tres condiciones de P5 §3.3 probadas por un test de base y uno de integración.
- Anomalías (ADR 0004): `bob_evaluate` lo llama un timer en `/opt/bob`, no
  `pg_cron`, con un rol de un solo uso que es el único con EXECUTE sobre
  `bob_evaluate` y las podas; el guard de Slice 5 §9 se amplía para admitirlo. Slice 8 ejecuta solo `mutative = false`.

**Cambios de contrato que se proponen a Federico (Slice 4b, ADR 0005):**
- **§6 gana dos proyecciones de temas, no tres** (sin `proj_terms`; `topics` es
  configuración, no proyección). El encabezado ya no lleva número y los guards
  ya comparan nombres, así que basta con nombrarlas en §6. Con
  `proj_queue_snapshot` (1 dic, propuesta) serían once; sin ella, diez.
- **`metric_id` nuevo, `topics_analyzed`**, en `proj_metric_counts`: el «analicé
  N» del drone por canal y bucket. Es un cambio de CHECK. Sin ese conteo, un
  bucket sin temas es `pending` o `not_observed`, nunca cero.
- **Tres capacidades nuevas** en §9.1: `topics_conversation`, `topics_turn` y
  `terms`. La CHECK de `channel_capabilities` crece. `terms` queda reservada:
  sin `proj_terms` en v1, ningún canal la declara.
- **Texto en `bob`:** solo `topics.label` y `topic_rejections.label_norm`, solo
  redactado, con un filtro de forma en la base que rechaza `@` y secuencias de
  siete o más dígitos. «Las proyecciones guardan conteos, nunca texto» sigue en
  pie: `proj_terms` no entra en v1.
- **`text_rules`:** `temas` pasa a `topic_id`, y `words` se retira.

**Verdad de referencia (ADR 0006).** `hallucinations` se mide contra notas de
conocimiento firmadas por una persona del cliente (D-29). Sin notas firmadas
sigue `not_configured`. Coherencia es un conteo de contradicciones dentro de una
conversación, lo que redefine la capacidad `coherence` de §9.1 («el texto propio
del negocio»); se propone a Federico. Necesita su propia spec antes de cualquier cambio de contrato.

**Abierto, con dueño Henry:** el riesgo legal de enviar texto de clientes a un
proveedor extranjero, antes de encender cualquier fuente.

## bob_evaluador: el cuarto rol (ADR 0004, 9 dic)

**Enmienda a P5 §6.3, por decisión de Henry del 9 dic (ADR 0004, PR #100).** El
guard firmado «tres roles, no más» pasa a **cuatro roles**. El cuarto,
`bob_evaluador`, es el rol del timer que corre `bob.bob_evaluate(org)` cada 60 s
en la caja, y está acotado:
- NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION,
  CONNECTION LIMIT 1. En la caja lo crea el alta de Bzzz (`bob.conf`, `ROLES=`,
  PR aparte en Bzzz); en CI, `supabase/provision/alta-ci.sql`. La credencial
  LOGIN del timer queda pendiente para ese alta.
- USAGE en el esquema `bob` y EXECUTE en `bob.bob_evaluate(uuid)`, los dos sin
  opción de concesión. Nada más: ninguna tabla, ninguna otra función (en
  especial no `bob_evaluate_at`, que mueve el reloj), ninguna pertenencia a otro
  rol, ningún privilegio por defecto, ningún ajuste de rol.
- Ningún otro rol (`bob_app`, `bob_feeder`, `bob_ai_ro`, `authenticated`,
  `anon`, `service_role`, PUBLIC) gana EXECUTE sobre `bob_evaluate*`. Slice 5 §9
  sigue en pie para ellos; su guard admite solo a `bob_evaluador` y solo sobre
  `bob_evaluate(uuid)`.
- El timer no usa la credencial del dueño (P5 §3.4): `bob_evaluate` es SECURITY
  DEFINER. El id de la organización sale de `BOB_ORG_ID` en un fichero
  `KEY=VALUE`; el rol no lee ninguna tabla.

**Migración `20261209100000_evaluador_role.sql`** (resto, no la cadena de
instalación, que sigue fijada por sha256). Crea el rol si falta y quien la corre
puede crear roles (CI y local, como `postgres`). En la caja `resto` la corre
`bob_migrador`, NOCREATEROLE: si el alta no creó el rol, la migración lanza
`insufficient_privilege` y no se concede ni se anota nada (falla cerrada). Si el
rol existe con SUPERUSER, BYPASSRLS, CREATEDB, CREATEROLE o REPLICATION, también
lanza. El `COMMENT ON ROLE` va solo donde la migración crea el rol, porque pide
CREATEROLE. La versión es mayor que todas las de `main` y que la
`20261201100200` de `release/febor-v2`, así que `resto` la descubre.

**El guard.** `scripts/box-checks.mjs`:
- `BOB_ROLES` suma `bob_evaluador`, y `threeRolesFindings` pasa a
  `bobRolesFindings`. `box-check.mjs` imprime «four roles, no more», y
  `ensayo-migracion-lab.sh` lo busca así.
- `evaluadorFindings` descubre la huella del rol en `pg_shdepend` (esta base y
  los objetos compartidos): dueño, permisos (también de columna), políticas y
  privilegios por defecto. Además mira atributos, límite de conexión,
  pertenencias y ajustes de rol, que lo esperado sea exacto (sin CREATE, sin
  opción de concesión) y quién más puede ejecutar cualquier `bob_evaluate*`.
  `bobRolesFindings` lo incluye, así que la caja lo corre.
- Otra base del mismo clúster no se lee: el chequeo de caja lee la base a la
  que se conecta.
- Un `GRANT CONNECT ON DATABASE … TO bob_evaluador` por nombre es un hallazgo.
  Si el alta de Bzzz concede CONNECT por rol, el chequeo de caja sale rojo y hay
  que decidir.

**El guion y las unidades** (`scripts/caja/`, solo `psql` en la caja):
- `evaluar-bob.sh` lee `BOB_ORG_ID` por clave (nunca `source`) y exige que sea
  un uuid. Lee la credencial (`EVALUADOR_USUARIO`, `EVALUADOR_CLAVE`,
  `EVALUADOR_HOST`, `EVALUADOR_PUERTO`, `EVALUADOR_BASE`) de
  `$CREDENTIALS_DIRECTORY/evaluador.env`, que da `LoadCredential`.
- Rechaza `PGPASSWORD` en el entorno y borra toda variable `PG*` (`PGOPTIONS`
  podía hacer SET ROLE). Escribe un pgpass en un directorio privado y exige
  SCRAM.
- Corre un solo `psql -X -1 -v ON_ERROR_STOP=1`, con la organización como
  variable ligada (`:'org'`) en un heredoc entre comillas. Antes de evaluar se
  niega si la sesión es superusuario o dueña de `bob_evaluate` (o puede actuar
  como ella). Sale con 2 si rechaza la configuración y con el código de psql si
  falla, nunca 0.
- `bob-evaluar.service`: oneshot, `DynamicUser`, `NoNewPrivileges`,
  `ProtectSystem=strict`, `PrivateTmp`, sin capacidades, `LoadCredential`,
  `TimeoutStartSec=55s`. `bob-evaluar.timer`: `OnUnitActiveSec=60s`.
- Empaquetarlo en Bob-New `deploy/caja` es otro PR.

**Dónde corren las pruebas.** Al final de `tests/p5-roles.test.mjs`, que el job
«Contracts, schema and naming» ya corre. No hay archivo de test nuevo porque
este cambio no toca `.github/workflows/ci.yml`: el agente no pudo stagearlo, y
un archivo nuevo sin paso dejaría rojo «Every guard runs in CI». El nombre del
paso de p5-roles en `ci.yml` todavía dice «three roles»; renombrarlo queda para
Henry. En CI el guion corre con el `psql` del runner, como en la caja.

**Listas de roles extendidas** (para que no queden ciegas al cuarto):
- `tests/helpers/rls.mjs`: `NEVER_TRUNCATES` y `STAGING_GRANTS`.
- `tests/slice2-schema.test.mjs` (F-58) y `tests/slice5-thresholds.test.mjs`
  (R2, F-58).
- `tests/slice4-sentiment.test.mjs`, `tests/slice7-drilldowns.test.mjs`,
  `tests/users-access.test.mjs` y `tests/p5-q6-member-refs.test.mjs`.
- `scripts/f58/revocar.sql`, `revocar.sh` y su README.
- El desinstalar del ensayo (`scripts/ensayo/desinstalar-bob.sh`) ya descubría
  los roles de los `CREATE ROLE` de las migraciones. Quita `bob_evaluador` sin
  cambiar código; su test lo comprueba ahora.
- `scripts/demo` no enumera roles más allá de los que usa (`bob_app`,
  `bob_feeder`): no cambia.
- `supabase/provision/bob.sql` no cambia: sigue idéntico al de bzzz#450.

### Vistos fallar

Cada sabotaje se aplicó al código o a la base viva, se vio rojo el test
nombrado y se deshizo. La corrida de después es verde.

| | Sabotaje | Rojo |
|---|---|---|
| 1 | `evaluadorFindings` no lee `pg_shdepend` | SELECT en tabla, permiso de columna, función fuera de `bob`, privilegio por defecto, CONNECT en la base (5) |
| 2 | no mira otro privilegio en el esquema | CREATE en el esquema `bob` |
| 3 | no mira la opción de concesión | EXECUTE WITH GRANT OPTION |
| 4 | no mira quién más ejecuta `bob_evaluate*` | otro rol gana EXECUTE (`bob_app`, PUBLIC) |
| 5 | sin atributos / sin límite de conexión | BYPASSRLS, REPLICATION, límite 5 |
| 6 | sin pertenencias | pertenencia a `bob_app` |
| 7 | sin ajustes de rol | `ALTER ROLE … SET` |
| 8 | un rol que falta da verde | «a missing bob_evaluador» |
| 9 | no avisa si falta lo esperado | **ciego en la primera corrida**; se agregó «without its EXECUTE», que lo ve |
| 10 | `bobRolesFindings` sin `evaluadorFindings` | **ciego en la primera corrida**; se agregó «the roles guard the box runs carries the bound», que lo ve |
| 11 | `BOB_ROLES` sin `bob_evaluador` | `p5-roles`: «four roles» y el box-check de punta a punta |
| 12 | la migración sigue sin el rol (sin lanzar, GRANT condicional) | «without the role, as a NOCREATEROLE owner» |
| 13 | la migración no mira atributos de más | «with the role present but privileged» |
| 14 | EXECUTE en `bob_evaluate_at` para `bob_evaluador` (base viva) | Slice 5 §9 |
| 15 | sin EXECUTE en `bob_evaluate(uuid)` para `bob_evaluador` (base viva) | Slice 5 §9 |
| 16 | guion sin guarda de superusuario | «as a superuser» |
| 17 | guion sin guarda de dueño | «as the owner» |
| 18 | guion sin validar el uuid | los cuatro BOB_ORG_ID malos |
| 19 | guion que no borra `PG*` | «PGOPTIONS … not obeyed» |
| 20 | heredoc sin comillas / org interpolado | «binds the organization» (2) |
| 21 | sin ON_ERROR_STOP | organización inexistente sale 0; «binds» |
| 22 | credencial legible por otros aceptada | «readable by others» |
| 23 | PGPASSWORD aceptado | «a password in the environment» |
| 24 | timer a 120 s; NoNewPrivileges=no; clave por Environment | las dos pruebas de las unidades |
| 25 | `bob_evaluador` con ALL en las tablas y EXECUTE en todas las funciones de `bob` (base viva) | cada lista extendida: Slice 5 (5), users-access, Slice 4 (2), Slice 7 21b, P5 Q6 (2), tenancy TRUNCATE, p5-roles, evaluador (6) |
| 26 | `revocar.sql` sin `bob_evaluador`, con esos permisos puestos | F-58 de `slice2-schema` (2) |

Los dos ciegos (9 y 10) se cerraron antes de dar el guard por bueno.

### Revisión independiente de #101 (NO APTO), corregida

- **Bloqueante · la credencial de systemd se rechazaba.** Con `DynamicUser=yes`,
  systemd ≥ 254 en kernel ≥ 6.3 deja la credencial `root:root 0400` con una ACL
  de lectura, y el modo se lee 0440. El guion la rechazaba por el bit de grupo
  y salía con 2 en cada pasada. Ahora, dentro de `$CREDENTIALS_DIRECTORY`, exige
  que nadie más que su dueño pueda escribirla y que el dueño sea root o quien
  corre el guion. La configuración sigue con la regla estricta.
- **Baja · el host en el pgpass.** `:` y `\` se escapan también en el host, como
  pide el formato. El libpq de hoy encuentra `::1` sin escapar porque compara
  carácter a carácter. Por eso el test lee la línea con un `psql` falso.
- **Baja · libpq < 16 ignora `PGREQUIREAUTH`.** El guion lee la versión de
  `psql` y falla cerrado (exit 2) por debajo de 16.
- **Info · tiempos.** `statement_timeout` pasa a 30 s y `TimeoutStartSec` a
  50 s, por encima de la conexión (10 s) más la consulta y por debajo de los
  60 s del timer.

| | Sabotaje | Rojo |
|---|---|---|
| 27 | sin arreglo: 0440 en la credencial (antes del cambio) | «reads 0440 … is accepted» |
| 28 | la credencial escribible por el grupo o por otros, aceptada | «writable by others» |
| 29 | el host sin escapar (y antes del cambio) | «the pgpass line escapes» |
| 30 | psql 15 aceptado (y antes del cambio) | «older than 16» |
| 31 | `TimeoutStartSec=35s` (y 55 s con 10 + 50 antes del cambio) | «TimeoutStartSec is above» |

La comprobación del dueño (root o quien corre el guion) no se puede ver fallar
sin root en el test: queda sin sabotaje.

## ADR 0007 · the fragment guard (9 dic)

**Por qué.** La ADR 0007 (firmada por Henry el 7 dic) hace obligatorios los
fragmentos: cada PR que cambia algo trae su `changes/<rama>.md` de una línea, y
un guard de CI falla si falta. Hasta aquí nada lo exigía.

**Qué exige** (`scripts/changes-fragment-check.mjs`, paso «Every change brings
its changes/ fragment (ADR 0007)» del job «Contracts, schema and naming», que ya
es obligatorio en la rama protegida):

- En `pull_request`, el diff va de la base de fusión al head del PR
  (`base...head`, sin renombres). Si está vacío, no hace falta fragmento.
- Si cambia algo, el PR añade exactamente un `changes/*.md` nuevo, directo bajo
  `changes/`, de una línea y no vacío. Las líneas en blanco cuentan como líneas;
  un salto de línea final (LF o CRLF) no. Se lee del commit head, no del disco.
- Editar o borrar un fragmento existente no cuenta como traer uno. La liberación
  que los junta en `CHANGELOG.md` también trae el suyo: la ADR no la exceptúa.
- No exige que el nombre sea el de la rama: `fase-febor-atencion-atiende-v2`
  trajo `febor-atencion-atiende.md`, y una rama con `/` no da un nombre de
  fichero. Si Henry lo quiere estricto, es una línea más.

**Decidido aquí, para que Henry lo confirme:**

- **Push a `main`** (o cualquier evento que no sea `pull_request`): el paso dice
  «fragment not checked on push» y pasa. No hay PR contra el que comparar, y lo
  que llega a `main` pasó por un PR que lo comprobó.
- **Dependabot**: sin excepción, porque la ADR no nombra ninguna. Hoy el repo no
  tiene `dependabot.yml`; si se activa, sus PR salen en rojo hasta que alguien
  les añada el fragmento (o Henry decide eximirlos).
- Un `pull_request` sin `BASE_SHA` o `HEAD_SHA`, con un sha que git no resuelve,
  o sin `GITHUB_EVENT_NAME`, sale en rojo: un guard que no puede mirar no pasa.

**Para que no quede huérfano.** `tests/changes-fragment.test.mjs` corre en el
mismo job; `ci-coverage` exige su paso (quitarlo lo pone en rojo, visto). El
checkout del job pasa a `fetch-depth: 0` para tener la base de fusión.

### Verified by sabotage

En local, cada mutación del guard por separado, con el test:

| Sabotage | Seen red |
|---|---|
| Un PR sin fragmento pasa | 6 tests |
| El fragmento vacío pasa | 8 tests |
| Dos fragmentos pasan | 2 tests |
| Un fragmento de dos líneas pasa | 2 tests |
| Un `.md` en una subcarpeta de `changes/` cuenta | 1 test |
| Un fragmento editado (M) cuenta como nuevo | 2 tests |
| Diff `base..head` en vez de `base...head` | «a release on main after the fork» (la primera versión del test no lo veía; se añadió ese caso) |
| El fragmento se lee del disco y no del head | 4 tests |
| Un `pull_request` sin shas pasa | 1 test |
| Sin `GITHUB_EVENT_NAME` pasa | 1 test |
| Dependabot exento | 1 test |
| Quitar el paso del test de `ci.yml` | `ci-coverage` |

En el CI de este mismo PR, un commit por sabotaje:

| Sabotage | Seen red |
|---|---|
| Sin fragmento (`009f604`) | el paso, run 48466480444: «this PR changes something and adds no new changes/*.md» |
| Fragmento vacío (`078259d`) | el paso, run 48467157531: «changes/fragmentos-guard.md is empty» |
| Dos fragmentos | el paso, run 48468075967: «this PR adds 2 new fragments» |

El fragmento definitivo es `changes/fragmentos-guard.md`; el segundo se quitó en
el commit siguiente, y con eso el paso pasa.

**Fuera de este cambio.** El job de `install-approval.yml`
(`pull_request_target`) sale con `startup_failure` en este PR y en otros PR
abiertos de antes; no lo toca este guard.

## Slice 3: seguimientos de la revisión de #40 (9 dic)

Tres cosas que la revisión del #40 dejó anotadas («To follow up, not built»,
arriba) y una que pidió bob-web (Bob-New `ESTADO.md`, «P-3 · Slice 3»). Test
primero, sobre un stack local propio (15.19). Ningún cambio de contrato: la
función nueva es de lectura y no toca proyecciones.

### F-77 · M-4 · `bob_available_state` rechaza una organización que el llamador no ve

**Antes.** Con el claim de A, `bob_available_state(B, …)` respondía:
`bob_availability()` no veía ninguna fila de B bajo RLS y decía lo mismo que de
una organización propia sin configurar (`mix_not_declared`, ceros observados).
No filtraba nada medido, pero tampoco decía «no es tuya».

**Ahora** (`20261209120000_available_refuses_foreign_org.sql`). NULL, una
organización que no existe y una ajena dan el mismo error, `22023`
(`invalid_parameter_value`), con el mismo mensaje salvo el uuid dado: el rechazo
no dice si la otra organización existe. «La ve» es RLS sobre
`bob.organizations` con el claim del llamador (F-46 para `bob_app`, la política
de siempre para `authenticated`), como `bob_evaluate` rechaza NULL y una
desconocida. El chequeo es `bob.bob_require_visible_org(uuid)`, plpgsql,
invoker, en `bob` (lee `bob`; F-47), porque un cuerpo `BEGIN ATOMIC` no puede
lanzar un error; `bob_available_state` lo llama como filtro de una sola vez y
conserva su cuerpo `BEGIN ATOMIC`, su firma, sus columnas y sus permisos. Nadie
en bob-web la llama; sus consumidores son los tests del Slice 3.

**El total nuevo también rechaza.** `bob_cell_row_total` llama al mismo
chequeo, con canales y sin ellos (segunda revisión de #103). Si la organización
es la del llamador pero no ve ninguno de los canales pedidos, o el marco está
vacío, responde cero filas: ni R7 ni rechazo. Una fila que falta no es un 0;
bob-web tiene que pintarla como sin dato. Un total observado distinto de cero
puede traer `none_observed`, porque junta los motivos de todas sus celdas
observadas y algunas son cero (el rollup hace lo mismo): bob-web no debe leer ese
motivo como «la cifra es cero».

**No cambia.** `bob_cell_state` y `bob_cell_rollup` no rechazan una
organización ajena. Con canales, responden vacío para los de otra organización
(RLS). Con la selección vacía, el rollup responde la fila R7 de cada métrica
(`not_applicable`, `no_channels_selected`) con el `org_id` que se le dio,
exista o no: nada medido y nada que distinga si existe. Si se quiere el mismo
rechazo en ellas, es otra migración.

### F-75 · M-6 · PUBLIC tiene TEMP en la base, y `bob_migrador` no lo puede quitar · para Bzzz y Henry

**Medido.** La base `postgres` tiene `=Tc/postgres`: PUBLIC puede conectarse y
crear objetos temporales. Como `bob_migrador` (NOSUPERUSER, NOCREATEROLE, con
CREATE en la base), `REVOKE TEMP ON DATABASE postgres FROM PUBLIC` **no falla**:
Postgres emite `WARNING: no privileges could be revoked for "postgres"`, termina
en `REVOKE` y el ACL queda igual. Solo el dueño de la base (o quien concedió el
privilegio) lo quita; `GRANTED BY postgres` da `grantor must be current user`.
Medido en 15.19 (stack local) y en un Postgres 16 limpio con un dueño de la base
que no es superusuario; la regla del grantor no cambia en 17.

**Por eso no va como migración de `bob`.** En la caja la aplicaría
`bob_migrador` y quedaría como aplicada sin haber quitado nada. No se rodea
(con un rol más alto, con `SET ROLE`, ni con un paso en `instalar-bob.sh`).

**Qué hace falta.** Que lo decida y lo haga quien es dueño de la base en la
caja, en el alta de Bzzz (`generar-secretos-vecina.sh`), como el `GRANT CREATE`
de #450: `REVOKE TEMPORARY ON DATABASE postgres FROM PUBLIC` como `postgres`, y
`GRANT TEMPORARY` solo a los roles que lo necesiten. Antes, medir quién usa
tablas temporales (PostgREST, GoTrue, Realtime, el alimentador): si alguno las
usa, el revoke lo rompe. P5 (`docs/p5-application-layer.md`, la matriz de
permisos) lista hoy CONNECT y TEMPORARY para los roles de la aplicación.

### El total de la fila: `bob_cell_row_total`

**Por qué.** `bob_cell_rollup` es por `(metric, actor_type)`. El total de cada
fila de la matriz no tenía rollup, y bob-web lo pintaba con una regla propia en
TypeScript (`totalState` en `lib/bob/matrix.ts`), contra el §7 de la spec («no
rule lives in TypeScript»).

**Qué es** (`20261209120100_slice3_row_total.sql`). El §6 también sobre los
tipos de actor, leído de `bob_cell_state`: una fila por métrica con
`org_id, metric, state, reasons, value, provisional, coverage`.
- En cada canal cuentan las celdas de los actores que pueden producir la
  métrica y no están declarados ausentes. Si no hay ninguna, las de los
  ausentes (`observed` 0 con `actor_not_present`: el 0 observado del canal,
  FR-11); si tampoco, las `not_applicable`. `not_applicable` es del par `(metric, actor_type)`
  (§3, paso 1): si contara, el total de Resolved sería siempre
  `not_applicable`, porque el cliente no resuelve (la web ya lo dejaba fuera).
  El cero de un ausente tampoco puede pintar la fila observada mientras el actor
  que trabaja el canal está pendiente o sin configurar: ausente no es cero (§2).
  La primera versión lo contaba, y la revisión de #103 lo encontró (WEBSITE,
  `resolved`, 16:00–17:00 del 18 nov: salía `observed` 0 con cobertura 1 de 1;
  ahora sale `not_configured` con `mix_not_declared`).
- `observed` si alguna celda lo está; si no, el primer estado en el orden del §2.
- `value`: la suma de las celdas observadas; NULL si no hay ninguna.
- `provisional` si alguna observada lo es. `reasons`: primero en el orden del
  §3, paso 2 (quién puede arreglarlo, §2), y los demás por posición, primer
  bucket y nombre. La posición dentro de una celda no basta al juntar actores
  con listas distintas: la tercera revisión de #103 midió el total de
  `abandoned` en WEBSITE con `idle_bound_not_declared` antes de
  `mix_not_declared`, al revés que cada celda. `coverage`: `n` son los canales con alguna
  celda observada; `m`, los que devuelve `bob_cell_state` para la métrica (los
  seleccionados que el llamador ve, no todos los seleccionados), como en el
  rollup.
- Selección vacía (R7): `not_applicable` con `no_channels_selected`, una fila
  por métrica, la respuesta del rollup.
- En `bob`, invoker bajo RLS, cuerpo `BEGIN ATOMIC`, EXECUTE para `bob_app` y
  `authenticated` y nadie más, como el rollup.

**Diferencia con la regla de la web.** La web tomaba la cobertura del primer
actor observado y contaba el cero de un ausente; aquí la cobertura es de la
fila y el ausente no decide el estado.

**Rendimiento** (stack local, 5 canales, como `bob_app`). Los motivos se
agregan con `GROUP BY`, no con una subconsulta por grupo (la revisión midió
15,8 s para dos días). Dos días, 155 520 celdas: 0,7 s. Un mes, 2,4 millones de
celdas: 16,6 s, con `bob_cell_state` sola en 3,3 s. Para marcos de un mes queda
abierto lo del §10 (materializar si el `EXPLAIN` lo pide). `bob_cell_rollup`
tiene el patrón de subconsultas que se quitó aquí; no se toca en este PR.
`authenticated` tiene `statement_timeout` de 8 s en la base local: un marco de
un mes por PostgREST fallaría (57014). bob-web lee como `bob_app` desde el
servidor, pero el marco que pida tiene que caber en su propio límite.

**Lo que no se ejercita.** La rama «todas las celdas de un canal son
`not_applicable`» no se alcanza con el catálogo de hoy (toda métrica con grano
de actor tiene un actor aplicable). Dos mutantes dan lo mismo y no pueden verse:
poner al ausente en el mismo nivel que el `not_applicable` (sus celdas no traen
motivos ni valor, y la observada gana igual) y quitar el rechazo solo de la rama
R7 (el filtro de la otra rama se evalúa una vez, sin filas, y ya rechaza).

**Tests** (`tests/slice3-cell-state.test.mjs`, dos bloques nuevos, 17 tests;
los dos que comprueban que la organización propia sigue respondiendo son de no
regresión y pasaban antes, el resto se vio en rojo): el total contra un oráculo escrito otra
vez en JS desde la regla sobre las celdas de `bob_cell_state` (nueve selecciones
y marcos; los motivos se comparan como conjuntos), un test de orden por pares
(el total nunca invierte dos motivos del §3 paso 2 que una celda trae en orden), el caso de la revisión escrito a
mano, un canal con todos sus actores declarados ausentes (FR-11, escrito a mano
en una transacción, porque el fixture siempre tiene un actor sin mezcla), contra el rollup por actor, R7, tenancy, `pg_depend` y permisos; y
M-4 con `bob_app` y `authenticated`, también con la selección vacía o NULL.

**Sabotajes, todos en rojo** (y vueltos atrás: 63 de 63):

| Sabotaje | Lo atrapa |
|---|---|
| el chequeo devuelve `true` sin mirar | los cuatro de M-4 |
| el chequeo solo mira NULL | los cuatro de M-4 |
| el total cuenta las celdas `not_applicable` | el oráculo y el acuerdo con el rollup |
| `value` 0 cuando nada está observado | el oráculo y el acuerdo con el rollup |
| `provisional` siempre falso | el oráculo y el acuerdo con el rollup |
| `n` cuenta todos los canales | el oráculo |
| sin R7 | R7 |
| EXECUTE a PUBLIC | permisos |
| el ausente cuenta en el pool | el oráculo y el caso escrito a mano |
| el `not_applicable` cuenta en el pool | el oráculo, el rollup y el caso a mano |
| motivos en orden alfabético, o por posición como el rollup | el test de orden |
| `n` cuenta todos los canales (regla nueva) | el oráculo y el caso a mano |
| el ausente por debajo del `not_applicable` | FR-11 a mano |
| el total sin rechazo de organización | el rechazo del total |

Dos mutantes no se ven y no pueden verse: sumar `value` sin filtrar por
`observed`, y `provisional` sobre todas las celdas. Las celdas sin observar
traen `value` NULL y `provisional` falso, así que dan lo mismo.

**En bob-web, después de fusionar.** Un PR de Bob-New que mueve
`BOB_ENGINE_REF` al commit de `main` y cambia `totalState` por una lectura de
`bob.bob_cell_row_total` (ADR 0007). No se abre hasta que Henry fusione este.

### F-76 · `bob_cell_rollup` ordena los motivos por posición, no por el §3

La tercera revisión de #103 lo encontró en el total y el total ya lo corrige
(arriba). El rollup por actor tiene la misma regla entre canales: junta los
motivos por la posición mínima que ocupan en alguna celda, el primer bucket y
el nombre. Si dos canales dan listas distintas, puede poner un motivo que el
cliente no arregla (`no_ground_truth`, `no_definition:*`) delante de uno que sí
(`source_key_unset`). La interfaz muestra el primero y «and N more». Fuera de
la lista del §3 paso 2 (`not_sealed`, `none_observed`, `lag_not_declared`) la
spec no fija orden, y el total, como el rollup, sigue por posición, primer bucket
y nombre. No se
cambia aquí: es `CREATE OR REPLACE` de una función que bob-web ya lee, y va en
su propia migración, con el mismo test de orden que tiene el total.

**Cerrado** (migración `20261211200000_cell_rollup_reason_order.sql`). El rollup
ordena ahora los motivos, los suyos y los de cada canal excluido, por el §3
paso 2 (`telemetry_not_started`, `source_key_unset`, `mix_not_declared`,
`capability_not_declared:*`, `idle_bound_not_declared`, `no_ground_truth`,
`no_definition:*`), y fuera de esa lista por posición, primer bucket y nombre,
igual que `bob_cell_row_total`. Es `CREATE OR REPLACE` con la misma firma y las
mismas columnas: bob-web la sigue leyendo sin cambios. El test
`the per-actor rollup keeps the order every cell gives the reasons` falla contra
`main` (`mix_not_declared` después de `capability_not_declared:coherence` en
`response_quality/human`) y pasa con la migración.

## BOB-41 · Prueba 23 del Slice 4

La prueba 23 (`tests/slice4-sentiment.test.mjs`, «D55 · an auto-off period»)
corre el alimentador de referencia con etiquetas ficticias: turnos del cliente
con `orga.outcome = classifier_down` en un bucket mezclado, una abstención real
en otro y un bucket totalmente apagado en un tercero. Afirma que el apagado se
cuenta como `classifier_down` y nunca como `abstained`, y que
`labelled + abstained + classifier_down + label_missing = customer_turns` cierra
en cada bucket `observed`. La prueba 22 no entra (espera a Henry, F-91). No hay
migración ni cambio de código.

**Visto en rojo.** Sabotaje: el alimentador escribe `abstained` en lugar del
`orga.outcome` que lee. La 23 cae (`classifier_down` esperado 2, leído 0). Con el
alimentador restaurado pasa. Contra `main` pasa sin cambio de código.

- **F-96 · Un periodo totalmente apagado solo se lee `not_observed`, no
  `observed`.** Abierto, decide Henry. La spec del productor §4.4 dice que, con
  la capacidad declarada y el apagado solo, la celda ORGA es `observed` con los
  turnos en `classifier_down`. Con el alimentador de referencia, un bucket sellado
  cuyos turnos del cliente son todos `classifier_down` queda en `not_observed`,
  motivo `no_liveness`, y `labelled = NULL`. Los conteos sí salen bien
  (`classifier_down = 3`, `abstained = 0`, `label_missing = 0`,
  `customer_turns = 3`). **Causa:** `rowsOf` en `feeder/reference-feeder.mjs` escribe
  ceros observados en `proj_metric_counts` y `proj_durations`, nunca en
  `proj_sentiment`, y `bob_cell_state` devuelve `not_observed` / `no_liveness`
  cuando no hay fila en `proj_sentiment`. Con un solo turno etiquetado en el
  bucket la celda es `observed` y la identidad cierra. **Dos salidas:** (a) el
  alimentador escribe filas con cero en `proj_sentiment` en buckets sellados con
  turnos del cliente en canales con `orga_conversation`; (b) la lectura cambia
  (`bob_cell_state`, en su propia migración) para que los conteos de fallo cuenten
  como evidencia de que el bucket se observó, o la spec acepta `not_observed` con
  los conteos visibles. La prueba `23b` está marcada `todo` con la expectativa de
  la spec (`observed`); no afirma `not_observed` como correcto y no pone el CI en
  rojo.

**Limpieza (revisión NO APTO sobre `983a0a0`).** La prueba borraba solo
`proj_sentiment` y `proj_metric_counts`, y el alimentador también deja ceros
observados en `proj_durations` (12 filas de WhatsApp en la ventana). Ahora borra
la ventana en todas las proyecciones con `org_id` y `bucket_start`, descubiertas
en el catálogo, y un guard falla si queda una fila, antes o después de la
corrida. Visto en rojo: con `proj_durations` fuera de la limpieza el guard falla
(`proj_durations: 12`).

## BOb-40 · Presidio compartido: reconocedores colombianos (12 dic)

Se construye apagado (D55): `presidio/recognizers.yaml` es la configuración del
analizador de `bob-presidio` (`docs/bobee-inference.md` §7.1,
`docs/slice-4-sentiment-producer.md` §5) y nada la monta todavía. No cambia el
contrato de `bob`. Tres hallazgos para quien construya el contenedor:

- **La imagen oficial no trae el modelo en español.** `presidio-analyzer` viene
  con el modelo en inglés; `es_core_news_md` hay que descargarlo. La imagen de
  `bob-presidio` tendrá que traerlo dentro, porque el contenedor no tiene red de
  salida y no puede bajarlo al arrancar. Sin verificar en el runner de CI; la
  medición con contenedor queda como paso manual en `presidio/README.md`.
- **Sin red solo se miden los patrones.** El test mide `PHONE_NUMBER`,
  `CO_CEDULA`, `CO_NIT`, `CO_PASSPORT`, `CO_ADDRESS` y `CO_BANK_ACCOUNT` sobre el
  juego ficticio, aproximando el realce por contexto. `PERSON` (NER),
  `EMAIL_ADDRESS` y `CREDIT_CARD` quedan sin medir hasta el paso manual. Lo
  reporta y no lo afirma (ADR 0002).
- **Una cédula sin la palabra «cédula» no se redacta, y un monto con puntos
  cerca de ella sí.** Los dígitos sueltos y los miles con puntos (`1.500.000`)
  se confunden con cédula y cuenta; el patrón tiene puntuación baja y solo pasa
  el umbral con contexto. En el juego actual: cédula 3 de 4, ninguna redacción
  de más. El banco decide si basta.

Medición con contenedor (12 dic, `presidio-analyzer` 2.2.362, spaCy 3.8.11,
`es_core_news_md` 3.8.0; el detalle está en `presidio/README.md`). Tres hallazgos más:

- **La primera versión no arrancaba.** Presidio valida el registro sin claves
  de más, y `load_predefined_recognizers` no es una de ellas: el analizador se
  negaba a cargar el archivo. Se quitó la clave, porque un registro leído de
  configuración ya carga solo lo que lista. Ahora el test rechaza cualquier
  clave que Presidio no acepte.
- **La imagen ignora el archivo único si no se vacían dos variables.**
  `NLP_CONF_FILE` y `RECOGNIZER_REGISTRY_CONF_FILE` vienen definidas en la
  imagen y le ganan a `nlp_configuration` y `recognizer_registry`. La imagen de
  `bob-presidio` tiene que dejarlas vacías o apuntarlas a este archivo.
- **Los nombres son el punto débil: 2 de 6.** El modelo ve «Cliente Demo»
  como entidad, pero la etiqueta `MISC`, y `MISC` se ignora para no redactar
  marcas ni productos. El resto: teléfono 5/5, correo 3/3, cédula 3/4, NIT 2/2,
  pasaporte 1/1, dirección 3/3, cuenta 2/2, tarjeta 1/1, ninguna redacción de
  más. Un correo en `.invalid` no se detecta (Presidio exige un TLD real), así
  que el juego usa `example.org`. Si basta, o si hace falta `es_core_news_lg` u
  otro modelo para nombres, lo decide el banco.

## BOb-39 · T-1 · BObee en la base: bob.ai_org() y el sello (12 dic)

Construye en la base lo que `docs/bobee-inference.md` §6.1, §6.2, §6.4 y §6.5
piden (BQ-2, F-80), apagado: nada aquí da LOGIN a `bob_ai_ro`. El paso de §6.3
y la segunda mitad de BI-3 son de otra tarjeta; la ADR 0008 sigue en PROPUESTA.

- `20261212100000_bobee_ai_org_seal.sql`: `bob.ai_tx_seal()` (invoker,
  `BEGIN ATOMIC`, `search_path = bob, pg_catalog`, EXECUTE para `bob_ai_ro`) y
  `bob.ai_org()` (definer, `BEGIN ATOMIC`, el mismo `search_path`, EXECUTE solo
  para el dueño). `ai_org()` devuelve el `org_id` del claim plural solo si el
  singular está vacío o sin fijar y `bob_tx` es el sello de esta transacción;
  si no, NULL.
- `20261212100100_bobee_ai_cell_state_ai_org.sql`: `CREATE OR REPLACE` de
  `bob.bob_ai_cell_state()`, misma firma, columnas, dueño y permisos; el tenant
  sale de `bob.ai_org()` y no de `auth.jwt()`.
- `tests/bobee-inference.test.mjs`: BI-1 a, b y c; BI-2; la primera mitad de
  BI-3; BI-4 con sus sabotajes; BI-5.
- `tests/tenancy.test.mjs`, bloque R6: el helper fija el claim con el sello, en
  la transacción (§6.5).

**F-80, lado de la base: cerrado.** Queda el del servicio (BS-1), con
`inferencia/`.

**Desvíos de la letra de la spec, dichos por su nombre.**

- **El sello usa la época, no el texto de `transaction_timestamp()`.**
  `extract(epoch FROM transaction_timestamp())::text || '/' || pg_backend_pid()`.
  El texto de un `timestamptz` cambia con `TimeZone` y `DateStyle`; la época
  no. Sigue siendo la transacción en curso y el backend.
- **Un `org_id` mal formado da NULL; un claim que no es JSON lanza error.** En
  `BEGIN ATOMIC` no hay `EXCEPTION`, y `pg_input_is_valid` e `IS JSON` no
  existen en Postgres 15 (CI). El `org_id` se valida con una expresión regular
  antes del cast. Un claim que no es JSON también rompe `auth.jwt()`, y solo el
  servicio lo escribe.
- **BI-3, primera mitad: `rolconnlimit <= 0`, no `= 0`.** El límite 0 lo pone
  `supabase/provision/alta-ci.sql`, que el job `schema` no corre: ahí el rol lo
  hizo `supabase db reset` y queda en -1. Ninguno de los dos deja entrar sin
  LOGIN. Se suma una lectura de todas las migraciones (descubiertas, no
  listadas): ninguna da a `bob_ai_ro` LOGIN, contraseña ni límite.
- **BI-4 pide además un cuerpo atómico.** Un cuerpo plpgsql no deja nada en
  `pg_depend`, así que podría leer `auth.jwt()` sin que el guard lo viera. La
  función definer detrás de cada `v_ai_*` debe tener `BEGIN ATOMIC`, depender
  de `bob.ai_org()` y no de `auth.jwt()`; la vista tampoco puede leer
  `auth.jwt()` directo.

**Vistos en rojo antes de confiar en ellos.** Contra la cadena de `main`
(b3cb62d), sin las dos migraciones, salvo donde se dice otro sabotaje.

| Prueba | Rojo |
|---|---|
| BI-1 a (plural A sellado, singular B) | `function bob.ai_tx_seal() does not exist` |
| BI-1 b (claim de A en la sesión) | devuelve las 12 420 filas de A |
| BI-1 c (claim bien fijado) | `function bob.ai_tx_seal() does not exist` |
| BI-2 (sello de otra transacción) | `function bob.ai_tx_seal() does not exist` |
| BI-2 (claim sin `bob_tx`) | devuelve las filas de A |
| BI-3 (LOGIN y límite) | sabotaje: `ALTER ROLE bob_ai_ro LOGIN CONNECTION LIMIT 4` en la base local |
| BI-3 (ninguna migración da LOGIN) | sabotaje: una migración temporal con `ALTER ROLE bob_ai_ro LOGIN CONNECTION LIMIT 4` |
| BI-3 (ninguna tabla base) | sabotaje: `GRANT SELECT ON bob.channels TO bob_ai_ro` |
| BI-4 (sin hallazgos) | `bob_ai_cell_state() does not read bob.ai_org()` y `… reads auth.jwt()` |
| BI-4 (sabotaje `v_ai_prueba`, definer que lee `auth.jwt()`) | el guard da los dos hallazgos de `v_ai_prueba` |
| BI-4 (sabotaje `v_ai_prueba`, cuerpo plpgsql) | el guard da `has no atomic body` |
| BI-5 (en `bob`, `BEGIN ATOMIC`, `search_path`) | las funciones no existen |
| BI-5 (EXECUTE) | `function "bob.ai_org()" does not exist` |
| R6, con el helper viejo y las migraciones | `returns nothing, so it proves nothing` |

**Pendiente de Henry: la línea de `.github/workflows/ci.yml`.**
`tests/ci-coverage.test.mjs` queda en rojo hasta que el job `schema` corra el
archivo nuevo. Va después del paso de `tests/p5-roles.test.mjs`:

```yaml
      - name: BObee in the base · bob.ai_org() and the seal, BI-1, BI-2, BI-3 (first half), BI-4, BI-5
        env:
          SUPABASE_DB_URL: postgresql://postgres:postgres@127.0.0.1:54322/postgres
        run: node --test --test-concurrency=1 tests/bobee-inference.test.mjs
```

## BOb-45 · T-3 · El núcleo del servicio de inferencia de BObee (12 dic)

Construye el núcleo del servicio que `docs/bobee-inference.md` §3, §4 y §5
piden (BQ-3), apagado: sin `encendido` el interruptor está apagado para toda
organización, y nada aquí da LOGIN a `bob_ai_ro`. GoTrue, Presidio y el drone
entran por puertos con falsos de prueba: no se llama a ningún modelo ni a
ningún Presidio real, no se abre red y no hay llaves. Los bordes (BS-4, BS-5,
BS-6, BS-9: Presidio, drone, GoTrue, interruptor y banco) son de T-4.

- `inferencia/catalogo.mjs`: las cuatro consultas de §4.2 (`canales`,
  `estado_metrica`, `celdas_por_estado`, `resumen_hoy`) sobre
  `bob.v_ai_cell_state`, textos constantes con `$1…$n`, y las listas cerradas
  `metric`, `actor_type` y `state`.
- `inferencia/plan.mjs`: `validarPlan`, estricto. El id en el catálogo, cada
  parámetro en su lista, ninguna clave de más ni heredada, y `canal` como un
  alias de esta respuesta. Rechazo con un código, sin segundo intento.
- `inferencia/consulta.mjs`: `BEGIN READ ONLY`, `statement_timeout`, el
  singular vacío, el plural local con `bob.ai_tx_seal()`, la lectura de vuelta,
  la consulta y `COMMIT`. Ante cualquier fallo, `ROLLBACK` y la conexión se
  descarta del pool (`release(true)`).
- `inferencia/servicio.mjs`: los siete pasos de §2, los límites de §3 (500
  caracteres, 2 s, 500 filas) y un registro por pregunta sin texto.
- `tests/bobee-service.test.mjs` con sus falsos en `tests/helpers-inferencia/`:
  BS-1 (con el sabotaje `false`), BS-2, BS-3, BS-7 y BS-8. El servicio se
  conecta como un usuario de prueba miembro de `bob_ai_ro`, que el test crea y
  borra.

**F-80, lado del servicio: cerrado.** BS-1 pasa y su sabotaje se ve caer en la
lectura de vuelta.

**Seguimiento del APTO de T-1 (un claim que no es JSON hace lanzar a
`bob.ai_org()`).** El servicio no puede escribir uno: el claim lo arma la base
con `json_build_object` sobre un `uuid`, y un `org_id` del token que no es UUID
termina en `no_autorizado` sin abrir conexión. Si uno estuviera ahí, la lectura
de vuelta lo rechaza antes de la consulta, la respuesta es el texto fijo «BObee
no está disponible.» y el registro lleva solo el código `claim`: ni el modelo ni
el usuario ven el error de Postgres. Las dos cosas tienen su prueba en BS-1.

**Desvíos de la letra de la spec, dichos por su nombre.**

- **Dos transacciones por pregunta, no una.** `canales` tiene que correr antes
  de que el drone elija (sus alias van en el catálogo que ve el modelo), y la
  consulta del plan después. Tener una transacción abierta durante la llamada
  al drone no tiene sentido, así que cada una es su propia transacción sellada,
  con su lectura de vuelta, en la conexión que el pool dé.
- **El sabotaje de BS-1 se salta el `set_config` en el primer llamado de otro
  tenant**, no en el segundo llamado a secas: una pregunta corre dos
  transacciones, y saltarlo en la segunda del mismo request abortaría a A por el
  sello, no a B por el tenant.
- **`statement_timeout` con `set_config(…, true)` y un parámetro**, no con
  `SET LOCAL … = '2s'`: es el mismo ajuste local, sin texto armado. 2 s es el
  valor por defecto (`TIMEOUT_MS`) y tiene su prueba; el resto de la suite usa
  60 s (F-98).
- **`estado_metrica` exige `actor_type`**, como dice §4.2, así que las métricas
  de canal (`orga`, `meca`, `health_*`), que llevan `actor_type` NULL, solo se
  ven en `celdas_por_estado` y `resumen_hoy`. No se cambia el catálogo aquí:
  queda anotado para quien lo haga crecer.
- **La lista `metric` es la de la vista**, las 18 métricas que da
  `bob.v_ai_cell_state` (sin `available` ni `handled`, que no son celdas de
  canal), y BS-3 la compara con lo que la vista devuelve, no con
  `bob.cell_catalog` entero. `state` se compara con la tabla de Slice 3 §2,
  leída del documento, y cada estado tiene que aparecer en alguna función de
  `bob`; `actor_type`, con el CHECK de `bob.cell_catalog`.

**Hallazgo.**

- **F-98 · `bob.v_ai_cell_state` puede pasar de los 2 s de §3.** La vista
  calcula el día entero del tenant en cada lectura (`bob_cell_state` sobre
  todos sus canales, todas las métricas y todos los buckets de hoy), y el
  filtro de la consulta se aplica después. Con el fixture de dos tenants, en la
  base local, `SELECT count(*)` como `bob_ai_ro` tardó de 0,7 s a 12 s (14 364
  celdas para A) según la carga de la máquina. En una caja con más canales y al
  final del día crece. Con 2 s, BObee contestaría «no disponible» a ratos. No se
  cambia aquí (la vista es una migración y esta tarjeta no toca `supabase/**`);
  queda para decidir antes de encender: medir en una caja, subir el límite o
  darle a la vista una ventana más corta.

**Pruebas vistas en rojo.** Primero sin `inferencia/` (todas caen con
`ERR_MODULE_NOT_FOUND`), y después con un sabotaje por prueba sobre el código
terminado:

| Prueba | Sabotaje | Qué cae |
|---|---|---|
| BS-1 | el servicio no lee de vuelta el claim | el sabotaje `false`: B contesta en vez de abortar; y la de la transacción: `no read-back` |
| BS-1 | el sabotaje `false` de la spec, con la lectura de vuelta | B aborta con `claim`, ninguna consulta del catálogo corre y la conexión se descarta (la prueba pasa: es lo que comprueba) |
| BS-2 | el validador acepta cualquier valor y claves de más | 7 de los 14 planes malos corren |
| BS-3 | `canales` lee `bob.channels` | `reads bob.channels` y la corrida como `bob_ai_ro` |
| BS-3 | una interpolación en `estado_metrica` | `a template interpolation` |
| BS-3 | `available` en `METRICS` | la lista no coincide con la de la vista |
| BS-7 | el tenant sale de `cuerpo.org_id` | contesta con los canales de B |
| BS-8 | el registro lleva la pregunta y la respuesta | las tres pruebas caen |

**Pendiente de Henry: la línea de `.github/workflows/ci.yml`.**
`tests/ci-coverage.test.mjs` queda en rojo hasta que el job `schema` corra el
archivo nuevo. Va después del paso de `tests/bobee-inference.test.mjs`:

```yaml
      - name: BObee service core · BS-1, BS-2, BS-3, BS-7, BS-8
        env:
          SUPABASE_DB_URL: postgresql://postgres:postgres@127.0.0.1:54322/postgres
        run: node --test --test-concurrency=1 tests/bobee-service.test.mjs
```

## BOb-44 · T-2 · El paso de LOGIN de bob_ai_ro, fuera de la cadena (12 dic)

La segunda mitad de BI-3 (`docs/bobee-inference.md` §6.3 y §8.1, BQ-7).

**Lo que trae.**
- `supabase/provision/bob-ai-ro-login.sql`, al lado de `bob.sql`: `ALTER ROLE
  bob_ai_ro LOGIN PASSWORD NULL CONNECTION LIMIT 4`, que corre `postgres`
  después de la cadena y fuera de ella. Antes comprueba que el rol existe y que
  no lee ninguna tabla base en ningún esquema (descubiertas en `pg_class`, no
  listadas); si lee alguna, se niega y no cambia nada. Un solo bloque `DO`, sin
  `BEGIN`, `COMMIT`, `SET ROLE` ni metacomandos, como `bob.sql`. Correrlo otra
  vez deja lo mismo. No lleva ningún secreto.
- `tests/bobee-inference.test.mjs`: «BI-3 (second half)», que solo corre con
  `BOB_AI_RO_LOGIN_APPLIED=1` y se salta en los demás jobs, donde la primera
  mitad (NOLOGIN tras la cadena sola) sigue igual. Lee `pg_authid` (LOGIN,
  límite 4, `rolpassword` NULL), que no haya tabla base legible y que toda
  `v_ai_*` sí lo sea, y que el paso se niegue ante un `GRANT SELECT` sobre una
  tabla base.
- `.github/workflows/ci.yml`: un paso nuevo, el último de «Chain applies as
  bob_migrador (O-3)». Es el job con la forma de una caja (Postgres 17, `bob`
  de `bob_migrador`, `postgres` sin superusuario): corre el SQL como `postgres`
  y luego esa mitad como `supabase_admin`, porque `pg_authid` es de superusuario.
  Va el último para que ningún paso anterior vea el LOGIN. No cambia jobs,
  permisos ni disparadores, así que la lista de checks requeridos no se mueve.

**Construido apagado.** En la cadena el rol sigue NOLOGIN y ninguna migración da
LOGIN (BI-3, primera mitad). Hasta que Henry corra este fichero en una caja,
BObee no entra a la base.

**Lo que tiene que poner la caja (Bzzz), no este repo.** La línea de `pg_hba`
que admite a `bob_ai_ro` solo desde `bzzz-vecina-bob` (77.13), con un método
que no sea `trust`, y que ninguna línea `trust` anterior lo cubra. Con
`PASSWORD NULL` el rol no tiene contraseña en la base: un método `scram` o
`md5` lo rechaza siempre, así que la caja autentica por otro medio (p. ej.
certificado). Hasta que esa línea exista, el rol con LOGIN no puede entrar.

**F-97 · §6.3 dice que Henry «fija la contraseña aparte» y la guarda en
`/opt/bob/secrets/ai-ro.env`; §8.1 (BI-3) y BOb-44 dicen sin contraseña.**
Este PR sigue a BOb-44 y a §8.1: `PASSWORD NULL`, y la prueba exige
`rolpassword` NULL. Si Henry decide que el rol entra con contraseña, cambian
el texto de §6.3, la línea de `pg_hba` de la caja y la aserción de
`no_password`; el fichero de aprovisionamiento seguiría sin llevarla. Abierto
para Henry; no bloquea el paso.

**Vistos en rojo antes de confiar en ellos.**

| Prueba | Rojo |
|---|---|
| LOGIN, sin contraseña, límite 4 | con `BOB_AI_RO_LOGIN_APPLIED=1` y sin el paso: `rolcanlogin false`, `rolconnlimit -1` |
| ninguna tabla base, toda `v_ai_*` | sabotaje: `GRANT SELECT ON bob.proj_queue_snapshot TO bob_ai_ro` |
| el paso se niega ante una tabla base legible | sabotaje: el fichero sin la comprobación da LOGIN y la prueba queda en rojo |

## BOb-48 · F-99 · La tenancy de bob.channel_capabilities (13 dic)

**F-99 · CERRADO en la tabla y en `v_feeder_channel_map`.** Lo trajo BOb-46
(#119): `bob.channel_capabilities` tenía FK simples a `organizations` y a
`channels`, y su política solo compara `org_id` con el claim. `bob_app` del
tenant A podía escribir (A, canal de B, `orga_conversation`), y
`v_feeder_channel_map`, que casa `capabilities` solo por `channel_id`, la
publicaba como capacidad del canal de B.

**Opción: FK compuesta, no política ni trigger.** La migración
`20261213100000_channel_capabilities_tenant_fk.sql` cambia la FK simple a
`channels` por `(channel_id, org_id) → bob.channels (id, org_id)`, ON DELETE
CASCADE. Es el patrón de `member_refs_seen` (20261121140000, que creó el
`UNIQUE (id, org_id)` de `channels` para eso). Por qué:
- La FK ata a todos los roles: `bob_app`, `authenticated`, `service_role`, el
  owner y las migraciones. Una política solo ata a los roles a los que aplica
  la RLS, y un trigger se puede desactivar y repetiría lo que ya hace la FK.
- Con la FK, los lectores que casan solo por `channel_id` (`bob_cell_state`,
  los marcadores de Slice 7) quedan correctos sin tocarlos.
- `v_feeder_channel_map` casa igual por (`channel_id`, `org_id`): no cambia
  ningún resultado con la FK puesta, pero la vista dice de qué depende y la
  prueba la fija sin la FK.

**Datos existentes: falla, no borra.** Antes del `ALTER`, la migración cuenta
las filas cruzadas. Si hay alguna, aborta con
`F-99: bob.channel_capabilities holds N row(s) declaring a capability on
another organization's channel`, el DETAIL con la primera (org_id, channel_id,
organización del canal, capacidad) y el HINT `Nothing was changed…`. La
transacción no deja nada a medias. El operador decide qué era cada fila, la
corrige o la borra y corre la migración otra vez.

**Pruebas** (`tests/tenancy.test.mjs`, «F-99»; ya corre en CI con
`test:tenancy`, sin línea nueva en `ci.yml`). Verificadas en el CI de #121:
Docker local no respondía en esta sesión. La columna dice qué pone cada prueba
en rojo; los rojos sin la migración no se corrieron aparte.

| Prueba | Rojo |
|---|---|
| `bob_app` de A no escribe (A, canal de B) | sin la migración: el INSERT pasa (lo que SP-11 de #119 reproducía) |
| ni mueve una fila propia al canal de B (UPDATE) | sin la migración: el UPDATE pasa |
| el owner tampoco: la FK ata a todos los roles | sin la migración: el INSERT pasa |
| `v_feeder_channel_map` no da al canal de B la capacidad escrita bajo A | quitando la FK en la prueba, con la vista de 20261121200000: `capabilities` de B = `{orga_conversation}` |
| la migración se detiene ante una fila cruzada, la nombra y no borra; sin ella, aplica | con la tabla de antes de la migración y una fila cruzada |
| guard: toda FK entre dos tablas con `org_id` lleva `org_id → org_id`, salvo las de F-100 | descubre desde `pg_constraint`; `channel_capabilities` con la FK simple da rojo |

`tests/tenancy-meta.test.mjs` prueba que el guard (`crossTenantKeyFindings`
en `tests/helpers/rls.mjs`) se pone en rojo, en `public` y en `bob`: reporta
una FK simple a una tabla con `org_id` y una compuesta que lleva `org_id` a
otra columna, y no reporta la compuesta correcta ni una FK a una tabla sin
`org_id`.

El guard de `tests/slice2-schema.test.mjs` («no code path … derives
capabilities from channel_type») parte cada archivo por `;`. `tenancy.test.mjs`
no usaba punto y coma, así que todo el archivo contaba como una sola
sentencia con `channel_capabilities` y el `channel_type` de un INSERT de ID-10.
Ese INSERT termina ahora en `;`, y el guard queda igual.

**Con #119.** SP-11 «a pair whose channel is another tenant's does not reach
the view» exige que `bob_app` de A **pueda** escribir la fila cruzada
(`refusal(...) === null`). Con esta FK la escritura falla con `23503` y esa
prueba queda en rojo. Al traer `main` con #119 fusionado, esa aserción pasa a
esperar `23503`; la vista sigue cerrada por su `JOIN`.

**F-100 · ABIERTO · otras FK entre tablas de tenant sin `org_id`.** El guard
nuevo descubre el mismo hueco de F-99 en otras tablas. No se cierran aquí: la
lista de abajo es la de hoy, `F100_OPEN` en `tests/tenancy.test.mjs`, y solo
puede encogerse (una FK nueva sin `org_id` da rojo, y una de la lista que ya
no aparece también, para que se borre su línea).
`sentiment_switch_channel_id_fkey` (`bob.sentiment_switch`, D55, viene de
`release/febor-v2` con BOb-49) entra en la lista, pero no es un hueco: el
trigger `bob.sentiment_switch_stamp` comprueba (`org_id`, `channel_id`) y
rechaza un canal de otra organización con 23503 (`ba01a17`, revisión de #84,
Low 5). Lo fija el test 22f de `tests/slice4-sentiment.test.mjs`.

Hoy son 23 FK, todas en `bob`, todas de una sola columna hacia una tabla que
también tiene `org_id`:

- **Proyecciones** (las escribe solo `bob_feeder`, PR-4; `bob_app` solo lee):
  `proj_actor_metrics` (`channel_id`, y `actor_type` hacia `actors`),
  `proj_channel_health`, `proj_detections`, `proj_durations`,
  `proj_metric_counts`, `proj_queue_snapshot`, `proj_rum_signals` y
  `proj_sentiment` (`channel_id` → `channels`).
- **Configuración y registros** (tablas que no son proyecciones; los grants de
  `bob_app` en §10 dan escritura sobre ellas):
  `channel_actor_mix.channel_id` → `channels` (alimenta `actor_types` en
  `v_feeder_channel_map`, la misma vista de F-99);
  `actor_channel_skills` (`actor_id` → `actors`, `channel_id` → `channels`);
  `actor_shifts.actor_id`, `actor_external_refs.actor_id` y
  `actor_ref_history.actor_id` → `actors`; `bobee_conversations.user_id` →
  `users`; `alerts.rule_id` → `notification_rules`;
  `notification_log.alert_id` → `alerts`; `anomalies.parent_id` →
  `anomalies`; `alert_log.anomaly_rule_id` → `anomaly_rules`;
  `response_rules` (`threshold_id`, `anomaly_rule_id`, `text_rule_id`).

Cerrar cada una pide un `UNIQUE (id, org_id)` en la tabla referida (donde no
lo hay), comprobar en la caja que no hay filas cruzadas y la FK compuesta, como
aquí. Va en tarjetas aparte, con prioridad para `channel_actor_mix` y
`actor_channel_skills`, que `bob_app` escribe y el alimentador lee. Las FK que
una partición hereda no se cuentan dos veces: el guard ignora las que tienen
`conparentid`.

## BOb-46 · T-6 · La vista de las dos llaves: bob.v_feeder_orga_channels (12 dic)

**Qué.** Spec del productor (`docs/slice-4-sentiment-producer.md`) §4.3, SQ-4.
La migración `20261212100200_slice4_feeder_orga_channels.sql` crea
`bob.v_feeder_orga_channels` (`org_id`, `channel_id`): los canales que
declaran `orga_conversation` en `bob.channel_capabilities`. Es la segunda
llave: el relay envía los turnos de un canal solo si está encendido en
`relay.conf` **y** aparece en la vista. El relay (T-8) no es de esta tarjeta.

**Patrón de F-21**, el mismo de `v_feeder_channel_map`: vista definer
(`security_invoker = false`), SELECT solo para `bob_feeder`, que sigue sin
poder leer `bob.channel_capabilities`. REVOKE explícito a PUBLIC, `anon`,
`authenticated`, `service_role`, `bob_app`, `bob_ai_ro` y `bob_evaluador`.
Dos columnas y nada más: el relay no necesita más para decidir. Solo salen
parejas cuyo canal es de esa organización (`JOIN bob.channels` por `id` y
`org_id`; F-99).

**SP-11** (`tests/slice4-producer.test.mjs`), vista en rojo contra la cadena
de `main` (0395733) sin la migración:

| Prueba | Rojo |
|---|---|
| `bob_feeder` lee los canales `orga_conversation` de los dos tenants, y nada más | `relation "bob.v_feeder_orga_channels" does not exist` |
| Si `bob_app` quita `orga_conversation`, el canal sale de la vista | `relation … does not exist`. Tras la revisión de #119, el test borra la fila como `bob_app` bajo el claim de A y lee después como `bob_feeder` |
| Una pareja con el canal de otro tenant no llega a la vista (F-99) | con la vista de 086b666: `bob_app` de A escribe (A, canal de B) y la vista la publica con `org_id` A |
| `bob_feeder` sigue sin leer `channel_capabilities` (F-21) | pasaba ya: es la línea base |
| Es definer y ningún otro rol tiene privilegios sobre ella | `relation … does not exist` |
| PUBLIC, `anon`, `authenticated`, `service_role`, `bob_app`, `bob_ai_ro` y `bob_evaluador` no la leen | `relation … does not exist` |

Con la migración: 6/6, y `pnpm run test:tenancy` 77/0 (los guards de tenancy
no exigen nada de la vista).

**Enmienda a F-21, abierta para Henry: el alimentador lee tres vistas, no dos.**
F-21 decía que `bob_feeder` lee dos vistas definer y nada más. Por SQ-4 y el
§4.3 del productor pasa a leer tres: `v_feeder_channel_map`,
`v_feeder_actor_map` y `v_feeder_orga_channels`. El guard de F-21 en
`tests/slice2-schema.test.mjs` la descubría y fallaba
(`bob_feeder reads configuration beyond its two views`, con
`bob.v_feeder_orga_channels`). Cambios en ese archivo, y solo estos:

- «Every other table and view refuses SELECT» añade `v_feeder_orga_channels` a
  su lista de excepciones. Sigue descubriendo por `pg_class`: una cuarta vista
  inventada (`bob.v_feeder_inventada`, definer con SELECT para `bob_feeder`)
  da rojo con `'bob.v_feeder_inventada'`.
- «No role but bob_feeder gains cross-tenant reach» añade la vista nueva a su
  lista, y la exención exige además SELECT sobre `bob.channel_capabilities`,
  la tabla de detrás. Solo endurece: la suite completa sigue en verde y ningún
  rol existente cambia de resultado. Rojo visto: con
  `GRANT SELECT ON bob.v_feeder_orga_channels TO bob_app` da `bob_app` con
  `bob.v_feeder_orga_channels`.
- El título del `describe` y el mensaje del guard dicen «three views».

Lo que `bob_feeder` ve con la vista (solo `org_id` y `channel_id`, solo
`orga_conversation`) lo cubre SP-11, no se duplica en slice2.

**Pendiente de Henry: la línea de `.github/workflows/ci.yml`.**
`tests/ci-coverage.test.mjs` queda en rojo hasta que el job `schema` corra el
archivo nuevo. Va después del paso de `tests/slice4-sentiment.test.mjs`:

```yaml
      - name: Slice 4 · the sentiment producer, SP-11 the view of the two keys (SQ-4)
        env:
          SUPABASE_DB_URL: postgresql://postgres:postgres@127.0.0.1:54322/postgres
        run: node --test --test-concurrency=1 tests/slice4-producer.test.mjs
```

**F-99 · ABIERTO · `channel_capabilities` no ata el canal a la organización.**
*(Actualización 13 dic: cerrado por #121, ver «BOb-48 · F-99» más arriba; el texto de abajo es el estado en #119.)*
Visto en la revisión de #119. `bob.channel_capabilities` tiene FK simples a
`organizations` y a `channels`, sin FK compuesta, y su política RLS solo
compara `org_id` con el claim. Por eso `bob_app` (o `authenticated`) del
tenant A puede escribir (A, canal de B, `orga_conversation`): SP-11 lo hace
como `bob_app` bajo el claim de A, y la RLS y las FK lo dejan pasar.
- En esta vista queda cerrado con el `JOIN bob.channels` por (`id`, `org_id`).
  Rojo visto con la vista de 086b666: la fila cruzada salía con `org_id` A.
- **Sigue abierto en la tabla y en `v_feeder_channel_map`**, que casa sus
  `capabilities` solo por `channel_id`. El hueco es anterior a este PR y va en
  una tarjeta aparte: una FK compuesta (`org_id`, `channel_id`) →
  `bob.channels (org_id, id)`, o una política que lo compruebe, y el mismo
  casado en `v_feeder_channel_map`. Este PR no toca la tabla, su RLS ni esa
  vista.
- Para T-8: el relay casa por la pareja (`org_id`, `channel_id`), no solo por
  `channel_id`.

## F-101 · `main` aplica sobre Febor: `20261211210500` encuentra Verify en `public` o en `bob` (BOb-49, 16 dic)

**Hallazgo.** `release/febor-v2` (`04cf13f`, lo que corre la caja de Febor) movió
`bob_autobotz_record_verification(uuid, boolean, text)` de `public` a `bob` en la
cadena (`20261121195000`, Febor B6). `main` no traía ese archivo, y
`20261211210500_slice8_outbox_non_mutative.sql` nombra la función como
`'public.…'::regprocedure` en sus dos bloques de ACL. Sobre la base de Febor,
`resto` aplicaba hasta `20261211210400` y se paraba ahí («function
public.bob_autobotz_record_verification(uuid,boolean,text) does not exist»).
Con la release fusionada en `main`, lo mismo pasa desde cero, porque la cadena
la mueve antes de `resto`. Una migración nueva posterior no sirve: `resto`
aplica por versión, y `20261211210500` corre antes.

**Decisión de Henry (16 dic), excepción a append-only.** Se edita
`20261211210500` solo en sus dos bloques de ACL: la función se resuelve con
`coalesce(to_regprocedure('public.…'), to_regprocedure('bob.…'))`, el REVOKE va
sobre ese oid, y si no está en ninguno de los dos esquemas, la migración se
para. El resto del archivo no cambia. En `public` (lab-02, model-01) hace lo
mismo que antes. En `bob` (Febor, base vacía), `bob_migrador`, que es el dueño
después del alta, revoca a todos los demás: A12 se mantiene. Los tests que
llamaban a `public.bob_autobotz_record_verification` la llaman ahora en `bob`.

**El sha256 cambia.** Antes:
`ead78a42140f6eb5a5175e6cd970907798188cd48bd35b33708326f316674238`. Ahora:
`d8bf7efd6b32f51a57c16340486197205bf2e0c926669db35d9c4832a39cd2d9`. lab-02,
model-01 y CI ya tienen registrada la versión `20261211210500` con el valor
anterior, y `resto` no la vuelve a aplicar. Nada se reaplica, pero la columna
`sha256` de `bob.schema_migrations` deja de coincidir con el archivo en esas
bases. Hoy ninguna comprobación compara esa columna.

**Prerrequisito fuera de BOb-engine.** `20261209100000` necesita el rol
`bob_evaluador`, que crea el alta de Bzzz (`bob_evaluador:1` en `bob.conf`,
tarjeta BZZ-83). La base de Febor no lo tiene. Sin él, `resto` se para en
`20261209100000` (a propósito: falla cerrada). Va antes de `resto`.

**Abierto, solo documentado: lab-02 y model-01.** Con `20261121195000` en
`install-chain.sha256` de `main`, `resto` se niega en una base cuya historia
del CLI no la tiene («in the install chain and not applied: run step 1
first»). Ahí `cadena` tampoco puede aplicarla: después del alta, `postgres` ya
no tiene CREATE en `bob`. Es el «another path» que ya pedía la sección de
Febor B6. No se arregla aquí.

**Medido.** Stack propio `bob49` (supabase/postgres 17.6.1.136) armado desde
una copia de `release/febor-v2`: `cadena` + alta + `resto` dan 34 y 24
versiones, con máximos `20261121195000` y `20261201110000`, como en Febor.
Después, con esta rama: el alta con `bob_evaluador`, `cadena` (sin cambios) y
`resto`, que aplica las 14 en orden (`14 applied, 24 already recorded`).
Resultado: Verify solo la ejecuta su dueño, y `owner-chain-check.mjs` no da
hallazgos. Desde cero (`supabase db reset --no-seed` + `pnpm test`): manda el
CI del PR, en PG 15. La corrida local en PG 17 se cortó a medias cuando se cayó
Docker. Antes del corte, los tests de BObee fallaban con «Client has
encountered a connection error», sin diagnosticar. Bob-New `38a3fb8`, con `npm test` y `BOB_REQUIRE_LIVE=1` contra la
base de Febor ya actualizada: 588 pasan, 0 fallan.

## F-102 · `bob_cell_rollup` en una sola pasada (16 dic)

**Hallazgo, medido en una caja de cliente** (motor `main` `2d96ecb`, datos
reales; aquí solo tiempos y conteos). Periodo de 3 días con todos los canales
de la organización: `bob_cell_state` devuelve 152 118 filas en 273 ms,
`bob_cell_row_total` tarda 709 ms, `bob_available_state` 4 ms y
`bob_cell_rollup` 6 479 ms. bob-web lee el rollup con `statement_timeout` de
5 s, así que el panel cae por tiempo y muestra «No se pudo leer bob».

**Causa.** La definición de F-76 (`20261211200000`) arma cada lista de motivos
con una subconsulta correlacionada que vuelve a recorrer el CTE `cell` entero
(`unnest(reasons)`): una vez por (métrica, actor, canal) para los canales
excluidos y otra por (métrica, actor) para el rollup. n, m y
`coverage.excluded` hacen lo mismo sobre `per_channel`. Es cuadrático en las
celdas del periodo.

**Cambio.** `20261216100000_cell_rollup_single_pass.sql`, CREATE OR REPLACE
con la misma firma, el mismo tipo de retorno, SECURITY INVOKER,
`search_path = bob, public`, BEGIN ATOMIC y los mismos permisos (los conserva
el CREATE OR REPLACE, como en F-76). Las celdas se leen una sola vez y se
pliegan por (org, métrica, actor, canal, rango, lista de motivos), con su
primer bucket, la suma y el provisional de las observadas. De ahí salen el
rango por canal y por métrica, un solo `unnest` agregado por (métrica, actor,
canal, rango, motivo) y por (métrica, actor, rango, motivo), y las listas con
`array_agg(... ORDER BY canon NULLS LAST, pos, first_at, reason)`, el mismo
orden de F-76. n, m y `excluded` salen de un GROUP BY sobre `per_channel` con
FILTER. Donde la subconsulta no encontraba motivos daba `'{}'`; aquí se
coalesce a `'{}'`. `bob_cell_state` no cambia. El contrato no cambia.

**Equivalencia.** `tests/rollup-single-pass.test.mjs` crea la definición de
F-76, leída de su propio archivo, con otro nombre dentro de una transacción
que se deshace, y compara las dos como bob_app con el claim de cada tenant del
fixture de dos tenants (mundo del Slice 3), con EXCEPT ALL en los dos
sentidos: 2 tenants × 3 a 5 selecciones (todas, dos, una, ninguna, un canal
ajeno) × 3 periodos. `text[]` y `jsonb` comparan con orden, así que un motivo
o un canal excluido fuera de lugar es una diferencia. La prueba exige que haya
filas, celdas observadas, rollups con más de un motivo y más de un canal
excluido. También comprueba que la función sigue SECURITY INVOKER, STABLE,
BEGIN ATOMIC, con el mismo `search_path`, el mismo tipo de retorno y EXECUTE
solo para bob_app y authenticated.

**Medido en local.** Contenedor propio `supabase/postgres:15.19.0.002`, cadena
completa, mundo de `scripts/demo/bob-demo.sh --caja local` (28 días, cinco
canales), todos los canales, como bob_app con el claim. La máquina estaba
cargada con otros stacks; dos corridas intercaladas de cada una:

| Periodo | celdas de `bob_cell_state` | `bob_cell_state` | F-76 | F-102 |
|---|---|---|---|---|
| 3 días | 233 280 | 1,3 s | 13,7 s / 11,2 s | 1,09 s / 1,17 s |
| 7 días | 544 320 | 1,3 s | 25,6 s / 28,0 s | 2,79 s / 2,29 s |

Las dos definiciones devuelven lo mismo en ese mundo (EXCEPT ALL en los dos
sentidos: 0 y 0, a 3 y a 7 días). El rollup queda en el orden de
`bob_cell_state` más un GROUP BY de sus filas. En la caja, con 152 118 celdas
en 273 ms, se espera muy por debajo de 1 s; falta medirlo allí.

## BOb-50 · Spec de Sesiones (16 dic)

Spec: `docs/sesiones.md`. Solo documento; sin código ni migración.

### F-107 · La definición de Sesión entra al contrato, y el alimentador no la puede contar todavía

**Definición (Henry, 16 dic, tarjeta BOb-50).** «Sesión son las conversaciones
que está atendiendo un agente». Se lee: cuenta conversaciones, no agentes;
agente es humano o ASA; la que espera en cola no cuenta; una conversación es una
sesión aunque la atiendan dos. Reemplaza «sesión es igual agente». Por confirmar
por Henry (spec §6, preguntas 1 a 3).

**Hallazgo.** El alimentador no sabe qué conversaciones están abiertas y
atendidas en un instante. `atencion.conversacion.abierta` se descarta a
propósito (`tests/feeder-febor-vocabulary.test.mjs:93-97`); no hay evento de
toma ni traspaso a humano o ASA (`feeder/event-mapping.mjs:264-283`); la
conversación solo se ve al cerrar; WhatsApp no tiene id de conversación. Ninguna
proyección guarda conversaciones distintas atendidas: `handled` es por actor y
al cierre, y `session_count` es el denominador del bucket. `agents_on_call` de
la foto de la cola es solo voz, solo humanos y por cola.

**Propuesta.** «Ahora»: una foto nueva por canal y bucket de las conversaciones
abiertas y atendidas, que necesita un hecho de toma y suelta en `bzzz-vecinos`
(pregunta a Federico, spec §6.4). Hoy, Semana y Mes: las conversaciones atendidas
por primera vez en el periodo, contadas en el bucket de la primera atención, que
se suma sin contar dos veces. Hasta entonces la casilla dice que no hay dato;
nunca 0 (D-14).

## BOb-50 · 0.2 · El umbral de duración compara el promedio (16 dic)

Spec: `docs/umbral-duracion.md`. Migración `20261216110000_threshold_duration_mean.sql`.
Tests: `tests/threshold-duration-mean.test.mjs`.

### F-103 · Cambio de contrato: el valor de un umbral de duración es el promedio en segundos

**Hallazgo.** `bob_threshold_status` comparaba el `value` de `bob_cell_state`, que
para una celda de `proj_durations` es `n`, la cantidad de muestras. Un límite de
30 en `response_time` se incumplía con 31 respuestas rápidas y no con una sola
lenta. Visto fallar con la cadena sin `20261216110000`: 100 respuestas de 2 s
daban `breach` con valor 100; 1 de 120 s, `ok` con valor 1.

**Cambio de contrato.** Para una métrica cuya fuente en `bob.cell_catalog` es
`proj_durations`, el valor que compara un umbral, y que el evaluador escribe en
`alert_log.value`, es `sum_ms / n / 1000`: el promedio en segundos del bucket,
de la misma fila que leyó la celda. Con `n = 0` o sin fila no hay promedio: el
umbral da `not_evaluated` con el motivo nuevo `no_samples`; no es cero y no
dispara ningún límite. La unidad queda escrita en la columna nueva
`bob.cell_catalog.threshold_unit` (`seconds` o `count`; `NULL` solo con fuente
`none`), que `bob_app` lee. El `trigger_level` de una respuesta va en esa misma
unidad.

**Lo que no cambia.** `bob_cell_state` sigue dando `n` para una duración, y con
él el rollup, el total de la fila, las celdas por actor, los marcadores, el
detalle, la lectura de BObee y la línea base de anomalías. La tabla de lectores
está en la spec, §3.

**Umbrales que ya existen.** Un umbral de duración guardado antes de esta
migración se escribió contra una cantidad de muestras y ahora se lee en
segundos. La migración no los toca. La consulta para encontrarlos, con sus
respuestas, está en la spec, §4; revisarlos al instalar. Febor corre `2d96ecb`
y no recibe esto antes de la demo; entra con una instalación firmada nueva.

**Medido.** Contenedor propio `supabase/postgres:15.19.0.002` con la cadena
completa de `main` (`00b2a88`) más esta migración:
`threshold-duration-mean.test.mjs` (9) y `slice5-thresholds.test.mjs` (58)
pasan. Sin la migración, 7 de los 9 nuevos fallan.

### F-104 · Abierto: `health_latency` compara la cantidad de muestras

El valor de la celda `health_latency` es `proj_channel_health.latency_n`. Un
umbral sobre ella tiene el mismo defecto que F-103, y `threshold_unit` lo dice
con honestidad: `count`. El arreglo es el mismo (`latency_sum_ms / latency_n`),
pero falta confirmar con Federico la fuente de la latencia antes de cambiarle
el significado. No se arregla aquí.

### F-105 · Abierto: las anomalías sobre una duración juzgan `n`

`bob_anomaly_status` lee el `value` de `bob_cell_state`. Una regla de anomalía
sobre `response_time` juzga hoy la cantidad de respuestas por bucket, no su
duración. Puede ser útil como volumen, pero no es lo que dice su nombre. Queda
para decidir si la regla de anomalía de una duración usa el promedio, como el
umbral. No se cambia aquí. **Cerrado por F-111 (Henry, 16 dic: el promedio).**

## BOb-50 · 3.5 · Hora pico con días de la semana y zona horaria (16 dic)

Spec: `docs/hora-pico.md`. Migraciones `20261216120000_peak_days_timezone.sql` y
`20261216120100_threshold_status_peak_local.sql`. Tests:
`tests/threshold-peak-days-timezone.test.mjs`. Va encima de 0.2.

### F-106 · Las ventanas de hora pico tienen días y zona horaria

**Hallazgo.** Una ventana manual era solo inicio y fin, en UTC, todos los días.
El demo deja elegir días y piensa en la hora local («9–11 y 14–16»). En Bogotá,
una ventana de 9 a 11 había que escribirla 14:00–16:00, y no había forma de
dejar fuera el fin de semana.

**Cambio de contrato.** Columna nueva `threshold_configs.peak_timezone` (IANA,
`NOT NULL DEFAULT 'UTC'`, revisada por un trigger contra `pg_timezone_names`) y
llave opcional `days` en cada ventana (días ISO 1–7, sin repetir, no vacía; sin
la llave, todos). Un bucket está en hora pico si su inicio en hora local cae en
`[start, end)` en uno de los días; una ventana que cruza la medianoche es del día
en que empieza. Se sigue el horario de verano de la zona. `bob_peak_windows_valid`
se amplía (sigue `IMMUTABLE`, sigue en el CHECK de F-54). `observed` sigue sin
soporte (`peak_observed_unsupported`).

**Lo guardado sigue igual.** Sin `days` y con `UTC`, la expresión es la de antes.
La migración revisa cada fila con el validador nuevo y detiene la instalación si
alguna no pasa. Medido: cadena hasta 0.2, tres umbrales en formato viejo con
respuesta y un día de buckets sellados; después de aplicar 3.5, los 2592 estados
de `bob_threshold_status` son idénticos (408 en hora pico), todos los umbrales en
`UTC`, y `bob_evaluate_at` y `bob_evaluate` corren. Sin las dos migraciones, 15
de los 19 tests nuevos fallan.

**Para Bob-New.** La pantalla de Umbrales escribe `peak_timezone` y `days`. Los
permisos de `bob_app` sobre `threshold_configs` son de tabla, así que la columna
nueva ya le llega.

## BOb-50 · M1 · El panel de sentimiento sin el cuadrado del periodo (16 dic)

Migración `20261216130000_sentiment_panel_single_pass.sql`. Test:
`tests/sentiment-panel-single-pass.test.mjs`.

### F-108 · `bob_sentiment_rollup` crecía con el cuadrado del periodo

**Hallazgo** (sesión del tablero en Bob-New, base local con datos inventados):
`bob_sentiment_rollup` tardaba 58 ms en 9 h, 4,7 s en 7 días y 36 s en 17 días.
bob-web lo lee con `statement_timeout` de 5 s, así que el panel cae. Repetido
aquí con la semilla demo estirada a 35 días (cinco canales, sin peso): 1 día
0,96 s, 3 días 4,7 s, 7 días 31,5 s.

**Causa, con EXPLAIN.** El rollup lee `bob_sentiment_panel`, y el tiempo está ahí:

1. La mezcla une `checked` consigo mismo por (canal, bucket). El planificador no
   ve dentro de `bob_cell_state`, estima 10 filas y elige un nested loop: a 3
   días, 4 320 × 4 320 = 18,6 M comparaciones (4,8 s de 5,5 s). Corría aunque la
   organización no tuviera peso: el peso se miraba después del join.
2. El panel necesita dos métricas y pedía a `bob_cell_state` todas, para tirar
   el 96 % (233 280 celdas a 8 640 a 3 días). Con todas las métricas,
   `bob_cell_state` tarda 12,9 s en 31 días en esa base.

**Cambio.** Sin cambio de contrato:
- `bob_cell_state(org, canales[], desde, hasta, métricas[])`, nueva: el cuerpo de
  D55-a (`20261130100100`) tal cual, con dos filtros (las filas del catálogo y
  los hechos que se vuelven celda son los de `métricas`; NULL es todas). Todo
  hecho sigue contando como tráfico, así que la vivacidad de una celda no depende
  de qué métricas se pidan. Mismo nombre: sigue habiendo una sola implementación.
- `bob_cell_state(org, canales[], desde, hasta)`: misma firma y columnas; ahora
  es la de cinco argumentos con NULL. Sus lectores reciben lo mismo.
- `bob_sentiment_panel` pide solo ORGA y MECA, y arma la mezcla con un GROUP BY
  por (canal, bucket) con FILTER; el HAVING conserva la regla del join (sin fila
  mezclada si falta una de las dos fuentes). El resto del cuerpo es el de
  `20261128110200`. `bob_sentiment_rollup` no cambia.
- Permisos: CREATE OR REPLACE conserva los de las dos reemplazadas; la nueva se
  concede como `bob_cell_state` (bob_app y authenticated).
- `tests/slice8-anomalies.test.mjs` (25) contaba las llamadas por nombre; ahora
  cuenta las de la firma de cuatro argumentos, que es lo que quería decir: el
  envoltorio y su cuerpo comparten nombre.

**Equivalencia.** El test crea las definiciones anteriores (celda de D55-a,
panel y rollup del Slice 4), leídas de sus propios archivos, con otro nombre
dentro de una transacción que se deshace, y compara panel, rollup y celda como
bob_app con EXCEPT ALL en los dos sentidos: peso sin poner, 0 y 0,3 × cuatro
selecciones × dos periodos. El mundo trae abstención, clasificador caído,
etiqueta perdida, hueco de cuentas, bucket provisional, bucket sin MECA e
interruptor encendido y apagado; el test exige haber visto cada caso. Visto
fallar con un sabotaje de la regla de la mezcla (`ol >= 0`).

**Medido en local** (stack propio del CLI, puerto aparte, semilla demo a 35 días,
peso 0,3, todos los canales, como bob_app). La máquina estaba compartida con
otros stacks y la medida varía con la carga:

| Periodo | antes | después, carga ~14 | después, carga 28–37 |
|---|---|---|---|
| 3 días | 4,7 s | 0,44 s | — |
| 7 días | 31,5 s | 0,87 s | — |
| 31 días | no medido (> 1 min esperado) | 1,3 / 1,5 / 1,6 s | 2,3 / 3,1 / 6,9 s |

El resto del costo es `bob_cell_state` de dos métricas (lee todas las
proyecciones para el tráfico y la marca de agua del tenant). Falta medirlo sin
carga y en la caja.

## BOb-50 · M2 · `bob_cell_rollup` de un mes sin las celdas del mes (16 dic)

Migración `20261216140000_cell_rollup_month.sql`. Test: `tests/rollup-month.test.mjs`.

### F-109 · Después de F-102, el rollup de 31 días seguía pagando todas las celdas

**Hallazgo.** En la caja del cliente, la vista «Este Mes» del tablero tarda unos
6 s contra el corte de 5 s de bob-web. F-102 dejó el rollup en una pasada sobre
las celdas, y las celdas son el costo: `bob_cell_state` arma una fila por
(canal, métrica, actor, bucket de cinco minutos), cada terna declarada cruzada
con los 8 928 buckets de 31 días, y cada una unida a los hechos, al tráfico y a
las sondas. En la semilla demo estirada a 35 días (cinco canales, 416 553 filas
de proyección) son 2 410 560 celdas a 31 días; en la caja, ~1,6 M (152 118 a 3
días). `bob_cell_state` solo tarda 6,0 s a 31 días en esa base; el rollup de
F-102, 8,3 s.

**Causa, con EXPLAIN.** De los 8,3 s del rollup de F-102 a 31 días, el Function
Scan de `bob_cell_state` (2,41 M filas) es casi todo; plegarlas es el resto. No
es un índice ni un plan: es el tamaño de lo que se arma.

**Cambio.** Sin cambio de contrato. CREATE OR REPLACE de `bob_cell_rollup` con la
misma firma, columnas, SECURITY INVOKER, `search_path`, BEGIN ATOMIC y permisos.
El rollup sigue leyendo `bob_cell_state`, pero dos buckets y no los 8 928 del
mes; arma los pliegues que leía de ella así:
- §3 pasos 1 a 3 (no aplica, no configurado, ausente declarado) no dependen del
  bucket: `bob_cell_state` sobre el primer bucket del periodo da el pliegue de
  cada terna, con sus motivos en orden. §3 sigue en un solo lugar.
- Un bucket con fila es observado, con los motivos de su fila. Las filas se
  agrupan por bucket como en `bob_cell_state` y después por hash según lo que
  decide esos motivos (un cero, una fila sin sellar): primer bucket, suma,
  provisional.
- Un bucket sin fila es `not_observed` mientras la marca de agua lo sella y
  `pending` después. Esas celdas solo importan en una terna sin ninguna fila en
  el periodo: una terna con fila es observada, y el rollup no lee nada más de
  una terna observada (per_channel y per_metric toman el rango 5 y solo unen
  los motivos de ese rango). Para una terna sin filas, `bob_cell_state` sobre
  el primer y el último bucket da todos los estados que alcanza, porque
  `sealed_now` cambia una sola vez en el periodo. El pliegue pendiente queda
  fechado en el último bucket y no en el primero sin sellar: solo el orden de
  una lista de motivos pendientes podría verlo, y no puede (una terna cuyo
  canal no declara lag está pendiente desde el primer bucket, así que
  `lag_not_declared` va primero de todos modos, y la lista no tiene otro
  motivo).
- De `folded` en adelante, el cuerpo de F-102 sin cambios.

Lo que el rollup hace por su cuenta: leer los hechos (las mismas fuentes que
`bob_cell_state`) y los motivos de una fila observada (`none_observed`,
`not_sealed`, `lag_not_declared`). La guarda es el test, que compara con la
definición de F-102 sobre el `bob_cell_state` vigente: un cambio futuro de la
celda que el rollup no siga sale ahí. Las guardas de una sola implementación
siguen pasando (`tests/slice3-cell-state.test.mjs`, «one implementation, not
four»; `tests/slice4-sentiment.test.mjs` 22e, `sentiment_switch_off` escrito en
un solo lugar). Una primera versión copiaba las declaraciones de §3 en el
rollup y las rompía; se descartó.

**Equivalencia.** `tests/rollup-month.test.mjs` crea la definición de F-102,
leída de su archivo, con otro nombre dentro de una transacción que se deshace,
y compara las dos como bob_app con el claim de cada tenant, con EXCEPT ALL en
los dos sentidos: 2 tenants × 3 a 5 selecciones × 9 periodos (alineados y no,
sin ningún bucket, todo sellado, pasado de la marca de agua, dentro de un hueco
de filas, cruzando el sello), primero en el mundo del Slice 3 y después con
filas añadidas en la transacción (ceros, filas sin sellar, huecos, un canal sin
`lag_seconds`). Exige que las celdas comparadas hayan pasado por cada estado y
motivo que el rollup deriva solo. Visto fallar con seis sabotajes: sin el
último bucket, sin `none_observed`, sin `lag_not_declared` en una fila, `max`
en vez de `min` del primer bucket observado, el ausente tratado como terna viva,
y los estados sin fila solo del primer bucket. También comprueba firma,
SECURITY INVOKER, STABLE, `search_path` y permisos.

**Medido en local** (stack propio del CLI, semilla demo estirada a 35 días,
cinco canales, todos seleccionados, como bob_app con el claim; EXPLAIN ANALYZE
del cuerpo con TIMING OFF, dos corridas). La máquina estaba compartida con
otros stacks (carga 6 a 13):

| Periodo | celdas | F-102 | F-109 |
|---|---|---|---|
| 3 días | 233 280 | 1,03 / 0,67 s | 0,21 / 0,26 s |
| 7 días | 544 320 | 1,66 / 1,55 s | 0,35 / 0,32 s |
| 31 días | 2 410 560 | 8,18 / 8,01 s | 1,42 / 1,15 s |

La llamada a la función a 31 días, desde psql: 1,55 / 1,24 / 1,11 s.

Lo que queda a 31 días: leer y agrupar las ~353 000 filas de hechos del periodo
(~0,9 s) y la marca de agua del tenant (~0,19 s por cada una de las dos
llamadas a `bob_cell_state`), que recorre toda la historia de las cinco
proyecciones porque no hay índice en `source_watermark`; crece con la historia,
no con el periodo, y también la paga `bob_cell_state` sola. No se indexa
aquí: el alimentador reescribe `source_watermark` en cada corrida, y un índice
sobre esa columna quitaría las actualizaciones HOT de las proyecciones. Falta
medir en la caja.

## BOb-50 · M5 · Sesiones: atendidas y cerradas en el periodo (16 dic)

Spec: `docs/sesiones.md` (§2, §3 y §6 corregidos). Migración
`20261216150000_sessions_attended_closed.sql`. Tests: `tests/sessions.test.mjs`.
Va encima de #128 (`20261216130000`) y de M2 (`20261216140000`), que fusionan antes.

### F-110 · Sesiones de Hoy, Semana y Mes son los cierres del periodo

**Decisión (Henry, 16 dic, opción B).** Sesiones en un periodo = conversaciones
atendidas y cerradas en él. Humano o IA, sin la cola, una vez aunque la atiendan
dos; ARep no va aparte. «Ahora» sigue sin dato. La opción A (primera atención en
el periodo) queda como meta de largo plazo. Responde las preguntas 1 a 3 de F-107.

**La fuente.** YCloud (`ycloud-atencion`) manda un evento por conversación, al
cierre (`atencion.conversacion.resuelta`, con id, `atencion.atiende` y la hora del
paso a humano). El alimentador ya lo cuenta: un `resolved` del tipo de actor que
cerró (`IA` → `asa`, `ASESOR` → `human`), en el bucket del cierre. Una llamada
contestada del PBX es un `resolved` de `human`, una por llamada. No cambia el
alimentador ni ninguna proyección.

**Cambio.** Función nueva `bob.bob_sessions(org, canales[], desde, hasta)`: la
fila de `resolved` de `bob_cell_row_total`, sin columna de métrica. Suma los
cierres sobre los tipos de actor que pueden producirla y sobre canales y buckets;
cada cierre es de un solo tipo de actor, así que una conversación cuenta una vez.
Hereda del total de la fila el estado, los motivos (ausente no es cero, D-14), la
marca provisional, la cobertura «n de m», el rechazo de una organización ajena
(22023) y R7. Invoker, `BEGIN ATOMIC`, EXECUTE solo para `bob_app` y
`authenticated`. No hay umbral sobre el total de Sesiones (el de `resolved` es por
tipo de actor).

**Lectura conservadora, pregunta abierta para Henry.**
- «Cerrada» = `resolved`. `escalations` **no** se suma: por el contrato (§6.1),
  el ASA que traspasa anota una `escalations` y el humano que cierra un
  `resolved`; sumar las dos contaría la conversación dos veces. Pierde una
  escalada que nunca se resuelve en el canal. En Febor no hay escaladas: los
  cierres de `ycloud-atencion` y del PBX son todos `resolved`.
- Un cierre repetido de la misma conversación (el tercero reenvía la
  `resuelta`) cuenta dos veces: el alimentador deduplica las llamadas del PBX,
  no los cierres de `ycloud-atencion`. No se ha visto en la caja.
- Hoy Sesiones del periodo es igual al total de Resueltos. Si deben diferir
  (p. ej. cierres por abandono), hace falta una fuente nueva.

**Costo.** Lee `bob_cell_row_total`, que lee `bob_cell_state` entero para el
periodo. En la caja, 3 días tardaban 709 ms (F-102); un Mes no se ha medido.

## BOb-50 · M4 · Las anomalías sobre una duración juzgan el promedio (16 dic)

Migración `20261216160000_anomaly_duration_mean.sql`. Tests:
`tests/anomaly-duration-mean.test.mjs`. Va encima de #128 (`20261216130000`), M2
(`20261216140000`) y M5 (`20261216150000`), que fusionan antes.

### F-111 · Cambio de contrato: una regla de anomalía sobre una duración juzga el promedio en segundos

**Decisión (Henry, 16 dic).** Las anomalías sobre métricas de duración usan el
promedio, como el umbral de F-103. Cierra F-105.

**Hallazgo.** `bob_anomaly_status` juzgaba el `value` de `bob_cell_state`, que para
una celda de `proj_durations` es `n`. Una regla sobre `response_time` marcaba una
ráfaga de respuestas rápidas y no veía un bucket lento.

**Cambio de contrato.** Para una métrica cuya fuente en `bob.cell_catalog` es
`proj_durations`, el valor juzgado, cada valor de la línea base y el valor que el
evaluador escribe en `alert_log.value` son el promedio en segundos del bucket,
`sum_ms / n / 1000`, de la misma fila que leyó la celda. Con `n = 0` o sin fila
no hay promedio: la celda no se juzga (`not_evaluated`, motivo `no_samples`) y no
entra en ninguna línea base. No es cero. El `min_abs_delta` de una regla sobre una
duración se lee en segundos (`threshold_unit`). La estadística (mediana, MAD,
`robust_z`) no cambia. `CREATE OR REPLACE` con la misma firma: el evaluador la
sigue leyendo y los permisos se conservan.

**Lo que no cambia.** Las métricas de conteo; `bob_cell_state` (para una duración
sigue dando `n`) y todo lo que la lee; `health_latency` sigue contando muestras
(F-104, abierto).

**Reglas que ya existen.** Una regla de anomalía sobre una duración guardada antes
se juzga ahora sobre el promedio; su `min_abs_delta`, si lo tiene, pasa a leerse
en segundos. La migración no las toca. Para encontrarlas al instalar:
`SELECT a.* FROM bob.anomaly_rules a JOIN bob.cell_catalog k ON k.metric =
a.metric_id WHERE k.source = 'proj_durations';`

## BOb-50 · Los cierres repetidos de YCloud, a la vista (16 dic)

Sin migración. Código: `feeder/reference-feeder.mjs` (`repeatedCloses`),
`feeder/main.mjs`. Tests: `tests/feeder-febor-vocabulary.test.mjs`,
`tests/feeder-main.test.mjs`.

### F-112 · El alimentador informa los cierres repetidos de `ycloud-atencion`

**Por qué.** Sesiones = Resueltos (Henry, 16 dic; F-110). YCloud manda un cierre por
conversación, pero si reenvía la `atencion.conversacion.resuelta` de la misma
conversación, la conversación cuenta dos veces. El alimentador deduplica las
llamadas del PBX (`supersededCalls`), no esos cierres. Henry decidió dejarlos
contados como están y vigilarlos. Las proyecciones no guardan el id de la
conversación, así que una consulta SQL en la caja no lo puede ver: lo cuenta el
alimentador, que sí lo lee.

**Cambio.** Contador nuevo `repeatedCloses` en cada corrida: los cierres
traducidos de `atencion.conversacion.resuelta` cuya conversación (organización,
canal, `correlation_id`) ya había cerrado antes en lo que la corrida leyó. El
primero es el más antiguo por `event_time`, luego por orden de entrada. Se cuenta
cuando el repetido cae en la ventana, así que dos pasos seguidos no lo informan
dos veces. Un cierre sin `correlation_id` no es repetido. No toca el PBX ni los
cierres nativos. Sale en la línea `step_done` del log de `bob-feeder`
(`repeatedCloses`), como `supersededCalls`. La cifra no cambia: el cierre
repetido se sigue contando.

**Límite.** Solo ve lo que la corrida leyó: la ventana más el contexto (24 h por
defecto). Un primer cierre más viejo que eso no se ve, y su repetido no se informa.

**Qué hacer si sale distinto de 0.** Hay conversaciones contadas dos veces en
Sesiones y en Resueltos de ese paso. Preguntar a Federico por qué YCloud reenvía el
cierre, y decidir si el alimentador lo deduplica como las llamadas del PBX.

## BOb-50 · T-8 · El núcleo del relay de sentimiento (23 dic)

Sin migración. Código: `feeder/relay/` (`configuracion.mjs`, `canales.mjs`,
`relay.mjs`). Pruebas: `tests/relay-sentimiento.test.mjs` (SP-1 a SP-6, SP-12,
SP-13 y la mitad de código de SP-14) y un caso más en `tests/slice4-producer.test.mjs`.

**Apagado.** `feeder/main.mjs` no lo importa. La fuente de texto, Presidio, el drone
y el libro de etiquetas son puertos con falsos: no abre red, no tiene llaves y no
escribe en ninguna tabla. Los adaptadores reales esperan a SQ-2 (F-82), SQ-3 (F-83)
y SQ-10 (F-84), que son de Federico, y a que exista el drone. Por eso faltan SP-7 a
SP-10 y SP-15 (piden `bob.orga_labels`) y la mitad de SP-14 que mira el compose.

**Lo que el núcleo fija y la spec no decía [PROPUESTA].**
- El drone dice su versión **antes** de que el relay pida un texto (`drone.version()`).
  Con otra versión no sale ni un turno; la etiqueta que vuelve se comprueba igual.
- La fuente tiene dos lecturas: las referencias de los turnos, sin texto, y el texto.
  El texto solo se pide si hay turnos sin etiqueta y nada está apagado.
- No se pide nada anterior a `encendida_en`: la aceptación no cubre lo de antes.
- Un lote que no vuelve en 5 minutos se escribe como `classifier_down`.
- Si se retira `orga_conversation` con un lote fuera, sus etiquetas se tiran.
- El lote sale ordenado por la referencia opaca, no por la conversación.

### F-113 · El relay «cada minuto» no cabe en `bob-feeder` como corre hoy · ABIERTO

SQ-1 lo pone como un segundo ciclo del proceso de `bob-feeder`, SQ-8 pide un ciclo
por minuto y §2 guarda las referencias en memoria. En la caja, `bob-feeder` hace una
pasada y sale, cada 15 minutos por cron (Bob-New, `deploy/caja/compose.yml`). El
núcleo sirve para los dos casos: `ciclo()` para un proceso que se queda, y `correr()`
para uno que empuja, espera sus lotes y sale. Con el cron de hoy, una etiqueta tarda
hasta unos 15 minutos y sale un lote de 100 turnos por canal en cada pasada, y el
`label_lag` de 5 minutos (§6.2) queda corto. El apagado por versión distinta también
vive en memoria: la pasada siguiente vuelve a preguntar la versión. Hay que decidir:
un proceso que se queda, un cron propio, o aceptar los 15 minutos.

### F-114 · `bob_feeder` no puede saber si un canal es de voz · ABIERTO

§4.1 pide rechazar la voz al arrancar, pero `v_feeder_channel_map` no trae
`channel_type` y `bob_feeder` no lee `bob.channels`. El núcleo usa una lista cerrada
de fuentes de chat por `source_key`: solo `ycloud-<tenant>`, que es el alcance de
D55. Lo que no está en la lista no arranca. Queda abierto si la vista debe traer el
tipo de canal.

### F-115 · El umbral del banco tiene dos cifras · ABIERTO (Henry)

La firma de D55 (29 nov) dice «el banco en 2 % y 70 %». SQ-6, aceptada el 12 dic,
dice 80 % de acierto y abstención entre 5 % y 25 %. El relay no juzga las cifras:
exige un banco con `aprobado: true`, de la misma versión y de 90 días o menos.

**Sabotajes.** 28, uno a uno sobre los tres ficheros, todos en rojo. Dos
sobrevivieron en la primera vuelta y corrigieron las pruebas: SP-1 leía la
configuración fuera de la prueba, y nada comprobaba que una versión ilegible no
apaga la fuente.

| Qué se rompe | Qué prueba cae |
|---|---|
| Una fuente apagada cuenta como encendida; se ignora la segunda llave; un lote retirado se escribe | SP-1, SP-2 |
| Pasa la voz, un `source_key` por prefijo o el canal de otra organización | SP-3 |
| Sale el texto crudo, la referencia real, la hora, el turno de un asesor o lo anterior a `encendida_en`; el lote no tiene tope | SP-4 |
| Con Presidio caído sale el crudo o algo que no es texto | SP-5 |
| Lista de etiquetas abierta, gana la última respuesta, modelo sin comprobar | SP-6 |
| La versión no se pregunta, no se recuerda o se acepta un lote con dos | SP-12 |
| El banco no vence; el apagado solo no escribe | SP-13 |
| Sin plazo; una escritura fallida pierde etiquetas; un turno se envía dos veces | el drone o el libro no responden |
| Se enciende sin aceptación; pasa una clave desconocida | relay.conf |

## BOb-50 · T-4 · Los bordes del servicio de BObee (23 dic)

Sin migración. Código: `inferencia/bordes/`, `inferencia/servidor.mjs`,
`inferencia/main.mjs`. Pruebas: `tests/bobee-service-bordes.test.mjs` (BS-4, BS-5,
BS-6, BS-9 y el contrato con `bob-web`) y un caso más en `tests/bobee-service.test.mjs`.

**Apagado.** Sin `inferencia.conf`, o sin ninguna organización encendida, el servicio
arranca solo con la dirección de GoTrue, contesta «no disponible» y no abre conexión
a Presidio, al drone ni a la base. Nada lo despliega: faltan la imagen (F-93), el
compose y la salida al drone (T-12), y el LOGIN de `bob_ai_ro` (§6.3).

**Lo que los bordes fijan y la spec no decía [PROPUESTA].**
- El contrato con el drone: `POST /v1/bobee/elegir` y `/redactar`, `202 {trabajo}`
  mientras trabaja y `GET /v1/trabajos/<id>` para volver a preguntar. Cada respuesta
  trae `modelo`. Diez segundos por viaje: `bob-web` espera 30 en total.
- De Presidio solo se usa el analizador; el servicio tapa lo que encuentra. Las
  posiciones se cuentan en puntos de código, como Python: con un emoji antes del dato,
  contar como JavaScript dejaría cifras afuera.
- La regla del banco es una sola, la de `feeder/relay/configuracion.mjs`.

**Seguimientos del APTO de #118.** El límite de 2 s ya mira el resultado y que la
conexión se tire. `timeoutMs` y `fijarClaim` siguen siendo costuras del núcleo, y
`main.mjs`, el único que lo arma para una caja, no las pasa. La respuesta del drone
se corta a 64 KiB antes de leerla. `bob-web` recibe solo las celdas, con el
`channel_id` real, que es lo que su contrato pide.

### F-116 · En la caja el token no trae la organización · ABIERTO (Henry)

BQ-4 dice que el tenant sale del token validado. El GoTrue de la caja no tiene el
hook que pone `org_id` (Bzzz, `INSUMOS_bob_en_la_caja_minimo_etapa_4.md`: «La
organización no sale del JWT»; en Febor no hay ninguna variable de hook). Con la letra
de la spec, BObee contestaría «no autorizado» a todo el mundo. Lo construido: GoTrue
valida el token y, si no trae `org_id`, la organización es `BOB_ORG_ID`, la única de
la caja y la misma con la que corre `bob-web`. Si trae una distinta, se rechaza. El
cuerpo del request sigue sin contar (BS-7). Consecuencia: el servicio no comprueba que
el usuario esté en `bob.users`, porque `bob_ai_ro` no puede leerla; eso lo hace
`bob-web` antes de reenviar, y el servicio solo debe ser alcanzable desde él (BQ-5).

**Sigue abierto F-98** (la vista tarda más que los 2 s): bloquea encender.

**Sabotajes.** 32, cada uno en su copia del árbol, todos en rojo. Uno sobrevivió en la
primera vuelta: una suma nula del resumen leída como 0. El código estaba bien y
faltaba la prueba.

| Qué se rompe | Qué prueba cae |
|---|---|
| Sale la pregunta cruda; posiciones UTF-16; hallazgos solapados o fuera del texto; Presidio con error | BS-4 |
| Se ignora el interruptor o el banco; apagado pide el drone | BS-5, configuración |
| La respuesta llega sin redactar | BS-6 |
| La versión no se comprueba o no se recuerda | BS-9 |
| Token rechazado, sin forma o de otra organización | GoTrue |
| HTTP, CA ajena, trabajo con ruta, sin plazo, sin tope de bytes, estado ignorado | el drone |
| Conteo como cifra, nulo como cero, alias a `bob-web`, sin tope de cuerpo o de cola | la puerta |
| Sin aceptación, clave desconocida, contraseña en una variable | configuración |

## BOb-50 · La spec del drone (24 dic) **[PROPUESTA · DQ-1 a DQ-9 las decide Henry]**

`docs/drone.md`. Sin código ni migración. Henry contestó el 23 dic: Claude directo, el
programa lo escribimos nosotros y el cliente opera el servidor. La spec recoge el
contrato que `inferencia/bordes/drone.mjs` y los puertos del relay ya usan, y añade las
rutas de sentimiento.

### F-117 · El banco no ve un cambio en las instrucciones del drone · ABIERTO (Henry)

El relay y el servicio de BObee comparan `modelo` con el del banco. Unas
instrucciones nuevas con el mismo modelo cambian las respuestas y nada se apaga.
Propuesta (DQ-2): el drone declara `<id del modelo>.<huella>`, que cabe en la forma que
ya se exige, así que la caja no cambia.

### F-118 · No está medido que 10 segundos alcancen para un viaje de BObee · ABIERTO

`PLAZO_DRONE_MS` sale de repartir los 30 segundos de `bob-web`. La familia intermedia de
hoy siempre razona antes de contestar. Se mide con el banco, antes de encender.

### F-119 · La aceptación del cliente no nombra lo que retiene el proveedor · ABIERTO (Henry)

Por defecto el proveedor borra entradas y salidas dentro de 30 días, y puede guardar
hasta 2 años lo que sus sistemas marquen por uso indebido, también con un acuerdo
de retención cero. Ni la ADR 0002 ni el pedido de aceptación a Febor lo dicen.

### F-98 · RESUELTO por medición (24 dic): la vista de BObee cabe en los 2 s

La entrada original pedía «medir en una caja». Medido en la caja de Febor (Postgres
17.6, tres canales, carga 1,5), en transacciones `READ ONLY`, con
`bob_cell_state` sobre un día UTC entero, el peor caso de la vista: 46 656 celdas.

| Consulta del catálogo, sobre el día entero | Tiempo |
|---|---|
| `canales` | 161 ms (la primera, en frío) |
| `estado_metrica` | 90 ms |
| `celdas_por_estado` | 88 ms |
| `resumen_hoy` | 97 ms |

El plan es lineal: canales por métricas por buckets. Un canal solo tarda 32 ms. Extrapolando,
los 2 s se alcanzarían hacia los 70 canales; es una cuenta, no una medida. Los 0,7 a 12 s
de la entrada original salieron de un portátil cargado: repetida hoy ahí con carga
90, la misma lectura pasó de 30 s. No hace falta migración ni subir el límite, y F-98 deja de
bloquear el encendido. Se midió la función de debajo con la sesión de `postgres`, no la vista como
`bob_ai_ro`, que sigue sin LOGIN.

### F-120 · `estado_metrica` sin canal no cabe en 500 filas la mayor parte del día · RESUELTO (1 ene)

Devuelve una fila por canal y bucket: con tres canales pasa de 500 a las 13:55 UTC, 8:55
en Colombia, y desde ahí contesta «demasiado amplio». Con un canal elegido no pasa nunca de 288.
Además «hoy» es el día UTC, que en Colombia empieza a las 7 de la noche anterior.
Opciones: (a) dejarlo, porque el mensaje ya pide acotar el canal; (b) que la consulta
devuelva una fila por hora; (c) pedir siempre el canal. Se recomienda (b), con el
día en la zona de la organización, antes de encender. Toca el catálogo de §4.2.

**Henry eligió (b) el 31 dic.** No basta con el catálogo:
- **El día** lo fija `bob.bob_ai_cell_state()`, que solo da el día UTC en curso. A las 8 de
  la noche en Colombia ese día empezó hace una hora. Hace falta una migración, y esa
  función lleva el sello por organización (F-80).
- **No existe una zona de la organización.** La única es `threshold_configs.peak_timezone`,
  una por umbral. Hay que decidir dónde vive.
- **Una hora puede mezclar estados**, y no se puede esconder.

**Aplicado el 1 ene** (`20270101100000_org_time_zone_ai_hour.sql`). Henry eligió un campo en la
organización: `organizations.time_zone`, UTC por defecto, comprobado por un trigger. Lo
fija el operador; `bob_app` sigue sin escribir en esa tabla (F-46). La base da el día local y
`estado_metrica` una fila por hora: 25 por canal como mucho, así que sin elegir canal caben
20. El estado de la hora sigue la regla de `bob_cell_rollup`, y `estados` lleva el desglose.
Los umbrales conservan su `peak_timezone`. Pruebas: `tests/org-time-zone.test.mjs`.

**Corrección.** Aquí decía que en una métrica de tiempo cada celda ya es un promedio. Es falso:
es la cantidad de muestras (F-103, F-111). Sumarla es correcto; leerla como tiempo, no (F-124).

### BOb-50 · El programa del drone, construido apagado (24 dic)

`drone/` cumple `docs/drone.md` §2 a §8. `tests/drone.test.mjs` (DP-1 a DP-13) lo
levanta de verdad, con mTLS, y le habla con `inferencia/bordes/drone.mjs` y con
`feeder/relay-bordes/drone.mjs`, el cliente del relay, que faltaba. El proveedor es un
servidor local: **nadie ha llamado aún al modelo real**; ni la calidad de las etiquetas ni los
tiempos (F-118) están medidos.

Veinte sabotajes sobre copias. Diecinueve hicieron fallar su prueba: certificado no
exigido, cualquier CN, forma abierta, sin tope de cuerpo, parada ignorada, modelo pedido en
vez del que contestó, esfuerzo fuera de la huella, mensaje del proveedor en el código, lote
que no vence, sin tope de lotes, sin tope de turnos a la vez, sin tope de BObee, segundo
intento pasado el plazo, reintento con llave mala, etiqueta sin comprobar, respuesta sin
tope, id de lote en la ruta, texto entre las instrucciones y ruta en el registro. El
vigésimo, quitar la comprobación de que el lote sigue vivo, no falla: al vencer, el
texto ya se borró, y son dos defensas para lo mismo.

### F-121 · La escala no tiene neutro, y el drone manda lo neutro a `abstained` · DECIDIDO

De `s0` a `s4` la pantalla dice Enojado, Insatisfecho, Satisfecho, Contento y Feliz. Un
saludo, un dato o una pregunta no caben en ninguno. Las instrucciones los mandan a
`abstained`, que en un chat de servicio puede ser la mayoría de los turnos, y el banco
pide una abstención del 5 al 25 % (SQ-6): podría no pasar por eso. Opciones: (a) lo
neutro es `abstained` y se sube el rango del banco; (b) lo neutro es `s2`, y «Satisfecho» pasa
a incluir a quien no dijo nada; (c) una sexta salida para lo neutro, que toca el
contrato. Se recomienda (a): no inventa satisfacción. Cambiarlo cambia la huella.

**Henry eligió (a) el 31 dic.** Corrección: el motivo de arriba para subir el rango era
equivocado. El banco mide la abstención sobre sus propios turnos, no sobre el tráfico, y
muchos saludos en producción no lo hacen fallar. Lo que sí falta es que el banco pruebe lo
neutro, porque sus 300 turnos no lo traen. **[PROPUESTA]** sumar 50 neutros y pasar el rango a
15 % a 40 %: con 350 turnos lo correcto es abstenerse en 100, el 29 %, y un modelo perfecto no
pasaría el 25 % de hoy. En pantalla, la abstención de un chat real puede ser alta, y es
correcto que se vea. **Henry confirmó las dos cifras el 1 ene:** 50 neutros y 15 % a 40 %.

### F-122 · Revocar un certificado del drone es cambiar de autoridad · RESUELTO en la spec

`docs/drone.md` §7 hablaba de una lista de huellas que el programa no tiene. Cada
autoridad es de un cliente y firma tres certificados: rehacerlos cuesta minutos y no deja
una lista que alguien deba mantener.

### F-123 · La imagen del feeder no lleva lo que el cliente del relay necesita · ABIERTO

`feeder/relay-bordes/drone.mjs` usa `inferencia/bordes/pedir.mjs`, y el `Dockerfile` de la
raíz copia solo `feeder/`. Hoy no pasa nada, porque nada lo importa. El ticket que dé al relay su
punto de entrada tiene que decidir su imagen, junto con la del servicio de BObee (F-93).

### F-124 · BObee recibía la cantidad de muestras como si fuera el tiempo · RESUELTO en parte

En `response_time` e `interaction_duration`, el valor de la celda es `proj_durations.n`. A «¿cuánto
tardamos en responder?» BObee habría contestado con la cantidad de respuestas. Es el mismo
defecto de F-103 y F-111, en la cara de BObee; nadie lo vio porque sigue apagado. Ahora
`v_ai_cell_state` da también `duration_sum_ms`, `estado_metrica` y `resumen_hoy` dan
`segundos_promedio`, y las instrucciones le dicen al modelo qué es cada uno.

**Cambio de contrato con bob-web (Henry, 1 ene):** cada celda de la respuesta trae además
`mean_seconds`, el promedio en segundos de una duración, o null. `value` no cambia. El lector de
bob-web ignora los campos que no conoce, así que nada se rompe; pero hasta que lea
`mean_seconds`, su pantalla pinta la cantidad de muestras.

Queda una parte: `health_latency` sigue siendo una cantidad (F-104, falta la fuente), y el
modelo tiene orden de decir que no tiene ese tiempo.

**Visto de paso, sin arreglar.** La guarda de `slice2-schema` que busca lectores de
`proj_durations` mira `prosrc`, que está vacío en una función `BEGIN ATOMIC`. Encontró esta vista,
pero no ve `bob_cell_state`, `bob_cell_rollup` ni las demás funciones que ya la leen.

### F-125 · CI perdía la carrera por sus propios puertos · RESUELTO

`supabase start` falló en #136, #137, #138 y main con «address already in use»: dos veces en el
54322 (la base) y dos en el 54324 (el correo de prueba). Los puertos 54320 a 54329 caen en el rango
que Linux reparte a las conexiones salientes, y alguna del propio servidor de CI los tomaba
antes. Ahora cada trabajo los reserva antes de arrancar, y no se levanta el correo de prueba, que
ninguna prueba lee. `supabase/config.toml` no cambia: también viaja a las cajas. Una prueba
de `ci-coverage` exige las dos cosas en cada trabajo que arranque la base.
