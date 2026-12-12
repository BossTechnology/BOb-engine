# BOb v1 · Slice 8 · Named anomalies and AutoBotz phase 1 — spec

**Status: SPEC, decided by Henry on 2026-12-09: A1 to A12 (§14), each with the
recommended option, after the independent review of PR #104 rated it APTO.
Built test first (§9), after #100 and #101 are merged.** It applies ADR 0004 (accepted 7 Dec, PR #100), which
decided *what*: named anomaly rules live in BOb and alert through the
`bob_evaluate` cycle; Flink's detections enter `proj_detections` when Federico
emits them and block nothing; Slice 8 phase 1 executes from the outbox only
actions with `mutative = false`. This spec decides *how*. The defaults it
proposes (§3.3) are product values, and they go to Federico before the build
relies on them. Built test first (§9), as Slice 5 was.

**What Slice 8 phase 1 is.** Two pieces that share one cycle and one outbox:
- **The anomaly detector.** `bob.anomaly_rules`, each with a name, compares a
  sealed, observed cell with a statistical baseline built from the cells before
  it that were also sealed and observed. A deviation past the rule's limit is
  an anomaly. It alerts the way a threshold does: an `alert_log` row, the
  rule's responses, intentions in the outbox for Action responses. It runs
  inside `bob.bob_evaluate(org)`, which the timer of PR #101 calls every 60 s.
- **AutoBotz phase 1.** From the outbox, only intentions for non-mutative
  bindings (notices, notifications) can be drained to a transmitter. A
  mutative binding's intention is written and waits for a person: the AI
  proposes, the person signs. No approval flow is built here (ADR 0004,
  "Pendiente").

**Done when:**
- the acceptance tests of §9 pass, each seen failing first;
- no baseline is computed from a cell that is not sealed and observed, and no
  absent cell is read as a zero (Slice 3 §2, A-04, O1);
- every anomaly the detector writes says what it was compared with: the
  baseline, its size, the score (§4.3);
- no intention for a mutative binding can reach `drained`, through the drain or
  through a direct UPDATE (§7);
- an empty `proj_detections` changes nothing in the evaluator (§6).

**Inputs.**
- ADR 0004, and the decisions of 9 Dec recorded in PR #101 (the
  `bob_evaluador` role, the 60 s timer, the organization from configuration).
- `docs/slice-5-thresholds.md`: §4 (what is evaluated), §5 (one read function
  for display and evaluator), §7 (the bucket clock, cooldown, escalation,
  recovery, catch-up), §8 (admission and suppressed rows), §9 (who runs it).
- `docs/slice-3-absent-not-zero.md` §2, §3, §7: `bob_cell_state` is the one
  implementation of a cell.
- Contract §3 (grain), §6.7 (`proj_detections`), §6.8 (`proj_deliveries`,
  `correlation_id`), §8.7 (event time is immutable).
- Slice 6: `20261121100200_outbound_queue.sql` (admission, transition, drain),
  `20261121190000_outbox_drain_not_for_service_role.sql`; BR-3 / D-10
  (`autobotz.mutative`, no default); D-31 (limits at write time).

The questions are cited as **A1 to A12** (§14). Henry took the recommended
option on each, and the body is written to it.

---

## 1 · What exists today

- **`bob.anomaly_rules` exists, in Bob-New's shape** (`20260729130000`, moved to
  `bob` in `20261118100000`, scoped in `20261121100100`). Columns: `metric_id`,
  `rule_type` (`known`, `unknown_critical`, `unknown_warning`), `name` (NOT
  NULL, DEFAULT `''`), `condition` (`contains`, `frequency`, `pattern`),
  `keywords`, `freq_threshold`, `scope_kind`, `scope_ref`; `rule_type` is
  NOT NULL with its CHECK. It is a tenant table
  and the tenancy suite already covers it. **Nothing in this repository reads
  it**, and none of its columns describes a baseline. `condition = 'contains'`
  with `keywords` is what `text_rules` does. Finding F-74 (§10).
- **`response_rules.anomaly_rule_id` exists** (FK, ON DELETE CASCADE). A
  response can already hang from an anomaly rule; nothing fires it.
- **`proj_detections` exists** (`20261118100200`), partitioned by
  `detected_at`, empty. The feeder writes nothing to it yet: Federico has not
  emitted detections.
- **The outbox drain does not look at `mutative`.** Admission sends a binding
  with `requires_approval` to `awaiting_approval`; any other binding, mutative
  or not, is written `queued`, and `public.bob_outbox_drain()` returns it. With
  the stub drainer that executes nothing. With a real transmitter in its place
  it would execute a mutative action that no person approved. Finding F-73
  (§10). Phase 1 closes it before any transmitter exists. (Admission already
  writes `suppressed`, with its reason, for a disabled, unverified, failed or
  stale binding and for a limit: Slice 5 §8.)
- **`bob_app` and `authenticated` can UPDATE `autobotz.mutative`.** They hold
  UPDATE on every column but `verify_*` (`20261121100100`). Phase 1 cannot
  rest on the binding's current ruling while the application can flip it (§7).
- **`bob_evaluate(org)`** is SECURITY DEFINER, takes the organization
  explicitly, holds `pg_advisory_xact_lock` per organization (F-55), and only
  `bob_evaluador` executes it (PR #101). Its guard discovers every
  `bob_evaluate*` function.

## 2 · The rule (A1)

**`bob.anomaly_rules` is extended in place**, not replaced (A1). The FK from
`response_rules`, the tenancy coverage and the scope columns are already
there. New columns, all with CHECKs:

| Column | Type | Meaning |
|---|---|---|
| `enabled` | `boolean NOT NULL DEFAULT false` | Only enabled rules are evaluated. False by default, so a legacy row never starts evaluating by migration |
| `method` | `text` | `robust_z` in v1 (§3). NULL on legacy rows; an enabled rule needs one |
| `seasonality` | `text` | `none` or `hour_of_day` (§3.2) |
| `baseline_days` | `integer` | How far back the baseline looks, 1 to 28 |
| `min_baseline_n` | `integer` | Fewest sealed, observed cells a baseline needs, at least 12 |
| `deviation` | `numeric` | The score at which a cell is anomalous, `> 0` |
| `critical_deviation` | `numeric` | NULL, or `> deviation`: the score at which it is critical |
| `direction` | `text` | `up`, `down` or `both` |
| `min_abs_delta` | `numeric` | NULL, or `>= 0`: the distance from the baseline a cell must also cover, in the metric's units (§3.4) |
| `cooldown_seconds`, `escalation_after_seconds`, `recovery_dwell_seconds` | `integer` | As in Slice 5 §1: nullable, NULL inherits the same three default functions, floor 300 in the CHECK and in the function |

- **"Named" is a constraint, not a convention.** `CHECK (NOT enabled OR
  (btrim(name) <> '' AND method IS NOT NULL AND seasonality IS NOT NULL AND
  baseline_days IS NOT NULL AND min_baseline_n IS NOT NULL AND deviation IS
  NOT NULL AND direction IS NOT NULL))`. A disabled legacy row stays valid; an
  enabled rule has a name and every parameter. The name is what the alert and
  the screen show; an unnamed pattern is Flink's (§6).
- **`metric_id` must be a metric of `bob.cell_catalog`** (checked by a trigger
  against the catalog, on enabled rules).
  `hallucinations` with no ground truth is still `not_configured` and never
  evaluated (§4.1).
- **The legacy columns** (`rule_type`, `condition`, `keywords`,
  `freq_threshold`) stay and nothing reads them. `rule_type` loses its NOT
  NULL in the same migration (its CHECK stays), so a new rule does not invent
  one. Their comments say
  so. Dropping them is a later migration, after the consumer check in Bob-New
  (F-74).
- **`bob.bob_effective_anomaly_durations(rule)`** returns the three effective
  durations, as `bob_effective_durations` does for a threshold.
- **On `response_rules`**, a response that hangs from an anomaly rule has
  `trigger_level IS NULL` (CHECK): the rule's `deviation` is its level.
  `sustained_for_seconds` keeps its Slice 5 meaning: consecutive anomalous
  sealed buckets.

## 3 · The baseline (A2, A3, A4)

### 3.1 Which cells

The baseline of a subject at bucket *b* is the multiset of `value` from
`bob_cell_state` for the same `(channel_id, metric, actor_type)` with:
- `state = 'observed' AND NOT provisional AND NOT reasons @> '{actor_not_present}'`.
  The last clause matters: `bob_cell_state` returns an actor type absent from
  the channel's mix as `observed` with value 0 (`20261128110100`), a declared
  zero, not an observation. Nothing else enters: not
  `not_observed`, not `pending`, not `not_configured`, not `not_applicable`,
  not `off_shift`. **An absent cell is not a zero and does not enter the
  baseline as one.** It does not count toward `min_baseline_n` either.
- An observed zero **does** enter: the zero is a figure (UI-03), including the
  zero the feeder writes on sealing with liveness (F-28).
- `bucket_start` in `[b − baseline_days, b)`, strictly before *b*. The cell
  being judged is never part of its own baseline.
- Filtered by seasonality (§3.2).

The baseline does not exclude past anomalies. The statistic is robust to them
instead (§3.3). Excluding them would make the baseline depend on alert history,
and a rebuilt bucket would change what later buckets were compared with.

### 3.2 Seasonality (A3)

- `none`: every qualifying cell in the window.
- `hour_of_day`: only cells whose UTC hour-of-day equals *b*'s. Twelve buckets
  per day, so 14 days give at most 168 cells.

Hour-of-week (contact centres differ on weekends) needs four weeks to reach
48 cells at one per week-hour, and a new tenant would see
`baseline_insufficient` for a month. It is left for v1.1 (A3).

Peak windows (`threshold_configs.peak_windows`) do not apply to anomaly rules.
A predictable peak is what seasonality absorbs. A manual peak window is a
threshold's answer to a threshold's problem.

### 3.3 The statistic (A2, A4)

`method = 'robust_z'`:
- `median` and `MAD` (median of absolute deviations from the median) of the
  baseline;
- `score = (value − median) / (1.4826 · MAD)`, signed;
- the cell is **anomalous** when `|score| >= deviation` on the side `direction`
  allows, **and** `|value − median| >= min_abs_delta` when that is set.

Median and MAD over mean and standard deviation (A2): one past outage of 40
minutes moves a mean and inflates a deviation for `baseline_days`; it barely
moves a median. No exclusion rule is needed (§3.1).

**Defaults proposed to Federico** (product values; the migration ships them as
column defaults only after he signs, until then the rule must state them):
`seasonality = 'hour_of_day'`, `baseline_days = 14`, `min_baseline_n = 48`,
`deviation = 3.5`, `critical_deviation = 5`, `direction = 'both'`.

### 3.4 When the baseline cannot judge (A4)

| Condition | Outcome | Reason |
|---|---|---|
| fewer than `min_baseline_n` qualifying cells | not evaluated, no state moves | `baseline_insufficient` |
| `MAD = 0` and `min_abs_delta` NULL | not evaluated | `baseline_flat` |
| `MAD = 0` and `min_abs_delta` set | anomalous when `|value − median| >= min_abs_delta`; `score` NULL | |

A flat baseline is common on low-volume counts (eleven zeros and a one). With
MAD = 0 every non-median value is an infinite score: firing on it would be
noise, and calling it "normal" would hide a real step. So it is refused with
its reason unless the rule says what distance matters (A4).

## 4 · What is evaluated, and how it alerts

### 4.1 The subject and the cell

**The subject is (anomaly rule, channel, actor_type)**, as Slice 5 S5. The
rule's scope filters which channels and actor types it reaches.
`subject_key = 'anomaly:' || rule_id || ':' || channel_id || ':' || coalesce(actor_type, '')`,
with Slice 5's coalesce, so an aggregate row does not get a NULL key.
The prefix keeps it apart from a threshold's key in every output that mixes
the two (§5).

**Only a sealed, observed cell is judged**, and every other cell is refused
with Slice 5 §4's reasons and moves no state: `lag_not_declared`,
`not_sealed`, `not_observed`, `not_configured`, `not_applicable`, `off_shift`.
Then §3.4's two. **An absent cell does not end an anomaly**: a subject in
anomaly whose next bucket is absent stays in anomaly, its escalation clock
runs, its recovery dwell does not advance (Slice 5 §4).

### 4.2 One read function for display and evaluator

**`bob.bob_anomaly_status(org, channels[], from, to)`**: SQL standard body,
invoker, under RLS, beside `bob_threshold_status`. One row per subject and
bucket: `status` (`anomaly`, `ok`, `not_evaluated`), `value`, `baseline_median`,
`baseline_mad`, `baseline_n`, `score`, `severity`, `reasons`. It reads rules and
cells, and never reads evaluation state or responses (Slice 5 S11). The screen
and the evaluator share one implementation of "is it anomalous".

**Severity**: `warning` at `deviation`, `critical` at `critical_deviation`
(never critical when it is NULL). With `MAD = 0` and `min_abs_delta`, severity
is `warning`.

### 4.3 The cycle

`bob.bob_evaluate_anomalies_at(org, at)` does for anomaly subjects what
`bob_evaluate_at` does for thresholds, with Slice 5 §7 unchanged:
- **the bucket's clock**, never `now()`;
- **anomaly starts** when a judged cell is anomalous (`anomalous_since`);
- **fire**: past the response's sustained buckets and outside the cooldown,
  write the alert and, for an Action response, the intention through
  `bob.bob_outbox_admit()` with `alert_log_id` set. A limit refusal is a
  `suppressed` row with its reason (Slice 5 §8);
- **escalate once per subject and anomaly**, only if something fired, one step
  up, linked (S6);
- **recover** after the effective dwell of judged, non-anomalous cells; a
  recovery row only for a response that fired;
- **catch-up** in order, 24 h horizon, `catch_up_window_exceeded` past it,
  idempotent. A rebuilt bucket is not re-judged (D-12).

**State.** `bob.anomaly_evaluation_state`, keyed
`(org_id, subject_key, response_id)`, same columns as `evaluation_state` with
`anomaly_rule_id` in place of `threshold_id` (FK, ON DELETE CASCADE). A sibling
table rather than a nullable `threshold_id` on the existing one: Slice 5's
NOT NULL and FK stay as they are, and the tenancy suite discovers the new
table with no new code.

**What an anomaly alert carries.** `alert_log` gains `anomaly_rule_id` (a plain FK to
`bob.anomaly_rules (id)`, ON DELETE SET NULL, exactly as `threshold_id`; a
composite one with SET NULL would null `org_id`, which is NOT NULL),
`baseline_median`, `baseline_mad`, `baseline_n`, `score`. `alert_type` gains
`'anomaly'`. `recovery` and `escalation` are reused. CHECKs:
`alert_type = 'anomaly'` requires `anomaly_rule_id`; no row names both a
threshold and an anomaly rule. `value` is the cell, `threshold` is the
baseline median. "Why did it fire" is the row: the cell, what it was compared
with, how many cells that was, how far it was.

**Grants.** `bob_evaluate_anomalies_at` has the same REVOKE as
`bob_evaluate_at`: no EXECUTE for PUBLIC, `anon`, `authenticated`,
`service_role`, `bob_app`, `bob_feeder`, `bob_ai_ro`, and not for
`bob_evaluador` either. Its name starts with `bob_evaluate`, so PR #101's guard
discovers it with no change.

## 5 · The same cycle (A5)

`bob.bob_evaluate(org)` keeps its signature and its grant. Its body becomes:

```sql
WITH t AS (SELECT clock_timestamp() AS at)
SELECT e.* FROM t, LATERAL bob.bob_evaluate_at(p_org, t.at) e
UNION ALL
SELECT a.* FROM t, LATERAL bob.bob_evaluate_anomalies_at(p_org, t.at) a;
```

One instant for both halves, read once.

with the anomaly rows in the same columns: `threshold_id` NULL, the rule in
`subject_key` (§4.1). `CREATE OR REPLACE` with an identical return type keeps
the EXECUTE that `bob_evaluador` holds, so the box, the timer unit and
`evaluar-bob.sh` do not change (A5).

- **One transaction, one lock.** Both run in the statement the timer issues
  (`psql -1`). `bob_evaluate_anomalies_at` takes the same transaction lock
  with the same key, `hashtextextended('bob_evaluate ' || org, 0)` (F-55), as
  its first statement. `bob_evaluate_at` is not rewritten and no helper is
  added: a helper outside the `bob_evaluate*` names would escape PR #101's
  guard and could be born executable by PUBLIC, letting anyone hold the lock.
- **A failure in one half fails both.** No half-evaluated cycle is committed;
  the next tick retries from `last_bucket_evaluated`, which is idempotent.
- **Cost.** A pass computes, per subject, the baseline of each bucket it
  judges: up to 288 buckets in a 24 h catch-up, each over up to 14 days of
  cells. The function reads `bob_cell_state` once for the whole window per
  subject and slides over it in memory, not once per bucket. A test bounds the
  number of reads, not the wall clock (§9, test 25). A materialized baseline is v1.1
  if the box shows it is needed.

## 6 · Flink's detections (A6)

Contract §6.7 is the boundary: **named rules are BOb's and alert through the
cycle; unnamed patterns are Flink's and arrive in `proj_detections`**.
- **Nothing here waits for Federico.** The detector reads cells, never
  `proj_detections`. A guard reads `pg_depend` and finds that neither
  `bob_evaluate_anomalies_at` nor `bob_anomaly_status` depends on it.
- **When the feeder writes detections**, they are shown, not evaluated, in
  phase 1: `bob.bob_detections(org, channels[], from, to)`, invoker, under RLS,
  returns them beside the cycle's alerts with `source = 'flink'`. A detection
  with `channel_id` NULL is organization-wide and is returned for any channel
  filter. No
  `alert_log` row, no response, no intention (A6). A detection has no rule to
  hang a response from, and `rule_id` is absent from §6.7 by design.
- **Absent is not "none".** A frame with no evidence that the detection source
  was live returns one row with reason `detections_source_absent`, not an
  empty list a screen would paint as "no anomalies". Today the only evidence
  is a detection row's own `source_watermark` (§4 provenance) at or past the
  frame's end. So a connected but quiet Flink also reads as absent until it
  emits: the honest reading, and a gap. Closing it needs a liveness signal
  from Federico's side (a per-tenant run row, as `member_refs_runs` is for
  refs). That goes to him with the amendment; it does not block phase 1.
- **`acted_upon`** is not written by BOb in phase 1.

## 7 · AutoBotz phase 1: only non-mutative actions leave the outbox (A7, A8, A9)

The rule, from ADR 0004: an intention for a binding with `mutative = false` may
be drained to a transmitter; an intention for a mutative binding is written and
waits for a person.

### 7.1 At admission (A7)

`bob.bob_outbox_admit()` is replaced (a new migration, as Slice 5 did):
- **A mutative binding's intention is written `awaiting_approval`**, whatever
  `requires_approval` says. The limits still apply first, and a refusal is
  still `suppressed` with its reason (D-31).
- **The intention records the ruling it was admitted under**: a new column
  `outbound_queue.mutative boolean NOT NULL`, set by admission from the
  binding, never by the writer. A later change to the binding does not rewrite
  history. It is added `DEFAULT true` and the default is then dropped, so every
  intention that existed before the migration counts as mutative (its comment
  says that on those rows, `drained` and `suppressed` included, true means
  "unknown, treated as mutative"): a backfill
  by UPDATE is refused by the transition trigger, and `false` would launder
  F-73's rows.
- **The ruling is not the application's to change.** `bob_app` and
  `authenticated` lose UPDATE on `autobotz.mutative` (the column grant of
  `20261121100100` is rebuilt without it, as with `verify_*`). The migration
  then checks `has_column_privilege` for both roles and raises if either
  still holds it: on a box the grant was made by the chain's owner and
  `bob_migrador` pushes the resto, and a REVOKE of someone else's grant only
  warns (as F-58 checks its own).
- **Verification attests the ruling (A12).** The application still inserts
  bindings and edits `type`, `reference` and `binding`, so it could declare a
  new binding `mutative = false`, or repoint a verified non-mutative binding
  at a mutative action. Today a new binding already starts `unverified`, and
  RS-32 (`20261121100100`) already sends it back there when `type`,
  `reference` or `binding` change. Phase 1 adds `mutative` to that trigger
  (its new version in `bob`, F-51). That is not enough while the application
  can verify: `public.bob_autobotz_record_verification(uuid, boolean, text)`
  is SECURITY DEFINER and `bob_app` and `authenticated` hold EXECUTE on it, so
  the application could declare, verify and drain on its own. `service_role`
  holds it too, from Supabase's default privileges in `public`, as it held the
  drain until F-47. **So every role but the owner loses EXECUTE on it**, and
  the migration discovers the holders from the function's ACL (not a list)
  and raises if anyone but the owner keeps it. The tests that verify as
  `bob_app` today (`verifyOk` in `tests/slice6-registries-outbox.test.mjs`,
  and `tests/slice5-thresholds.test.mjs`) move to verifying as the owner, test
  first. Verifying becomes the owner's, by provisioning,
  as `scripts/provision-user.mjs` is for users. Only a verified binding drains
  (§7.3): what reaches a transmitter is what a person verified, ruling
  included. Consumer check: the Verify button in Bob-New calls this function
  and stops working until it goes through the operator.
- `requires_approval` keeps its meaning for a non-mutative binding: it waits
  too.

### 7.2 At the transition, the one place that cannot be bypassed

`public.bob_outbox_transition()` (or its replacement in `bob`, F-51) refuses
`queued → drained` when `OLD.mutative` is true **or the binding's current
`mutative` is true**, and `mutative` joins the tuple of columns that must not
change, so `SET state = 'drained', mutative = false` is refused too. This holds for the drain function and for a
direct `UPDATE` as `bob_app`, which holds UPDATE on the table. An intention
written `queued` for a mutative binding before this migration (F-73) cannot be
drained: the migration lists them in its NOTICE and leaves them, since an
intention is immutable and nothing deletes one.

### 7.3 The drain (A8, A9)

`public.bob_outbox_drain(limit)` returns only `queued` intentions whose
`mutative` is false and whose binding is, at drain time, non-mutative, enabled,
and verified and not stale (`bob_autobotz_state()`, RS-31). An intention whose
binding fails one of those **stays `queued`** and is not returned (A8). New
intentions for that binding are already `suppressed` at admission, so nothing
piles up behind it. The cost: with no expiry, a `queued` intention is
delivered late, perhaps days late, if its binding is re-enabled or
re-verified. `box-check` reports any `queued` intention older than one hour,
with its binding and reason, so a person sees it before that happens.

- **Who drains** (A9): `bob_app`, as in Slice 6, under one organization's
  claim. No fifth role. The transmitter is outside BOb (BzzzBX, or Bob-New's
  `deploy/caja`) and replaces `outbox/stub-drainer.mjs`; the outcome still
  returns through `proj_deliveries`, joined by `outbound_id` and
  `correlation_id` (contract §6.8). This repository builds the database side
  only.
- **The intention says what to do, never how to authenticate.** BOb still holds
  no credential (Slice 6).

### 7.4 What phase 1 does not do

- No approval surface, and nothing leaves `awaiting_approval` (ADR 0004,
  pending decision).
- Alert and Alarm responses (email, SMS, Slack through
  `notification_channels`) do not enter the outbox (A10). Only Action
  responses write intentions, as today.
- No retry, no expiry. A failed delivery is a `proj_deliveries` row.

## 8 · Guards

Each is discovered, not enumerated (CLAUDE.md), and each is seen failing with a
sabotage (the sabotage table goes into contract-amendments):

1. **No baseline from an absent cell.** `bob_anomaly_status` on a fixture where
   half the window is `not_observed`: `baseline_n` equals the observed count,
   and the median is the observed cells' median. Sabotaged by reading `value`
   regardless of state.
2. **The detector does not read `proj_detections`, evaluation state or
   responses from its read function** (`pg_depend`).
3. **EXECUTE on every `bob_evaluate*`** is held by `bob_evaluador` on
   `bob_evaluate(uuid)` only (PR #101's guard, extended by nothing: the new
   function is found by its name).
4. **No path to `drained` for a mutative intention.** The guard discovers every
   function that writes `outbound_queue` (`pg_depend` on the table, plus
   UPDATE grants) and asserts, by test, that a mutative intention refuses each.
5. **`outbound_queue.mutative` is written by admission only**: an INSERT that
   sets it is overwritten, an UPDATE is refused by the transition.
6. **Every tenant table is found** (`anomaly_evaluation_state`) by the tenancy
   suite with no new code.
7. **Naming.** `tests/naming.test.mjs` covers the new reasons and alert type.

## 9 · Acceptance tests

`tests/slice8-anomalies.test.mjs` and `tests/slice8-outbox.test.mjs`. Each is
written first and seen failing against the chain without its migration, or
against a sabotage.

**The rule**
1. An enabled rule with an empty name, or any missing parameter, is refused; a
   disabled legacy row with only Bob-New's columns stays valid.
2. A rule on a metric not in `cell_catalog` is refused.
3. The three durations inherit and refuse 299, as Slice 5 tests 1 to 3.
4. A response on an anomaly rule with a `trigger_level` is refused.

**The baseline**
5. Absent cells (`not_observed`, `pending`) and declared zeros
   (`actor_not_present`) are neither in the baseline nor in `baseline_n`;
   observed zeros are in both.
6. The judged cell is not in its own baseline.
7. `hour_of_day` takes only the same UTC hour; `none` takes the whole window.
8. Fewer than `min_baseline_n` cells: `baseline_insufficient`, no state row.
9. `MAD = 0` without `min_abs_delta`: `baseline_flat`. With it, a step of that
   size is an anomaly with `score` NULL.
10. One past outage in the window does not move the median enough to hide a
    second one of the same size (robustness, A2).

**What is judged**
11. The undeclared channel (`roster.sql:36`) is `lag_not_declared`, never
    judged.
12. A `not_observed` bucket during an anomaly neither recovers nor extends it.
13. `hallucinations` without ground truth is `not_configured`.
14. `direction = 'up'` ignores a drop of any size.

**Alerting**
15. An anomaly writes one `alert_log` row with `alert_type = 'anomaly'`, the
    rule, `baseline_median`, `baseline_mad`, `baseline_n` and `score`.
16. Severity: `critical` at `critical_deviation`, never with it NULL.
17. Two passes over the same bucket write one alert (idempotency).
18. Cooldown, escalation once per subject and anomaly, and recovery behave as
    Slice 5 tests 13 to 17, on an anomaly subject.
19. An Action response writes its intention with `alert_log_id`; over its limit
    the intention is `suppressed` with its reason.

**The cycle**
20. `bob_evaluate(org)` returns threshold rows and anomaly rows; anomaly rows
    have `threshold_id` NULL and a `subject_key` starting `anomaly:`, never
    NULL, also for an aggregate row.
21. `bob_evaluador` still executes `bob_evaluate(uuid)` after the migration,
    and executes nothing else.
22. Two concurrent `bob_evaluate` of one organization fire once (the lock
    covers the anomaly half).
23. A raise inside the anomaly half rolls back the threshold half.
24. Tenant B's rules and cells are never read or written by tenant A's cycle.
25. A 24 h catch-up over the fixture with 14 days of cells reads
    `bob_cell_state` once per subject, not once per bucket (counted, not
    timed).

**Flink**
26. An empty `proj_detections` changes no output of `bob_evaluate`.
27. `bob_detections` with no detection watermark returns
    `detections_source_absent`, not an empty set.
28. A detection row is returned with `source = 'flink'` and writes no alert;
    one with `channel_id` NULL is returned under a channel filter.

**Outbox (phase 1)**
29. A mutative binding without `requires_approval` writes `awaiting_approval`
    and `mutative = true`.
30. A non-mutative binding writes `queued` and drains.
31. A `queued` intention whose binding turned mutative after admission is not
    drained, and a direct UPDATE as `bob_app` to `drained` raises.
32. Pre-migration rows count as mutative: a guard reads the migration and
    asserts that `outbound_queue.mutative` is added `DEFAULT true` and the
    default dropped after (sabotaged with `false`). An intention the owner
    marks `mutative = true` cannot be drained, even after its binding is set
    non-mutative.
32a. `bob_app` and `authenticated` cannot UPDATE `autobotz.mutative`.
32b. `UPDATE ... SET state = 'drained', mutative = false` as `bob_app` raises.
32c. Changing `mutative` of a verified binding as the owner sends it to
    `unverified` (as RS-32 already does for `type`, `reference` and
    `binding`), and its `queued` intentions stop draining.
32e. No role but the owner executes `bob_autobotz_record_verification`
    (discovered from its ACL; `service_role` included), and the migration
    raises if one still can (sabotaged by a grant from another grantor).
32d. The migration raises if, after its REVOKE, either role still holds UPDATE
    on `autobotz.mutative` (sabotaged by a grant from another grantor).
33. A disabled, stale or unverified binding's `queued` intention is not
    returned by the drain and stays `queued`.
34. Setting `mutative` on INSERT has no effect; changing it on UPDATE raises.
35. `service_role`, `authenticated` and PUBLIC still cannot drain (F-47).

## 10 · Findings

- **F-73 · the drain never looked at `mutative`.** Since Slice 6, a mutative
  binding without `requires_approval` writes its intention `queued`, and
  `bob_outbox_drain` returns it. Harmless while the stub drains; it would be an
  unapproved real-world action once a transmitter replaces the stub. Closed by
  §7 before any transmitter exists. Consumer check: any binding in Bob-New's
  fixtures that is mutative without `requires_approval` now writes
  `awaiting_approval`.
- **F-74 · `bob.anomaly_rules` has Bob-New's shape and no baseline.** Its
  `rule_type`, `condition`, `keywords` and `freq_threshold` describe keyword
  and frequency rules, which `text_rules` and thresholds already cover, and
  `name` defaults to `''`. Nothing in this repository reads it. §2 extends it
  and leaves those columns unread. Consumer check: what Bob-New writes to
  them, before a later migration drops them.

## 11 · Migrations

After `20261209100000_evaluador_role.sql` (PR #101). **Merge order: #100
(ADR 0004), then #101, then the build of this spec.** Both are open today:

| Number | Contents |
|---|---|
| `20261210100000_slice8_anomaly_rules.sql` | §2: the columns, CHECKs, the catalog trigger, the durations function, the `response_rules` CHECK |
| `20261210100100_slice8_anomaly_status.sql` | §3, §4.2: `bob_anomaly_status` |
| `20261210100200_slice8_anomaly_state_and_alerts.sql` | §4.3: `anomaly_evaluation_state`, the `alert_log` columns and CHECKs |
| `20261210100300_slice8_anomaly_evaluate.sql` | §4.3, §5: `bob_evaluate_anomalies_at`, the same advisory lock key, `bob_evaluate` replaced with the same signature |
| `20261210100400_slice8_detections_read.sql` | §6: `bob_detections` |
| `20261210100500_slice8_outbox_non_mutative.sql` | §7: `outbound_queue.mutative` (DEFAULT true, then dropped), the `autobotz.mutative` grant, admission, transition, drain |

**On a box, `20261210100500` needs the owner first.** The grants it revokes
(EXECUTE on `bob_autobotz_record_verification`, UPDATE on `autobotz.mutative`)
come from `20261121100100`, in the signed install chain, and were made by the
chain's owner. `bob_migrador` cannot revoke another grantor's grant: the
REVOKE only warns, and the migration's own checks then abort it, closed (as
M-6 and F-70 found in #103). So the owner makes those REVOKEs, at the next
signature of the chain or in Bzzz's provisioning, before the resto is pushed.

All go in `bob` (F-51) and through `resto`, pushed by `bob_migrador`. The
install chain's fingerprint changes, and a box installs them only after Henry
signs the new one, as with Slice 5.

## 12 · Interim, named

| Interim in phase 1 | Superseded by | When |
|---|---|---|
| Mutative intentions wait in `awaiting_approval` forever | An approval flow | Its own decision (ADR 0004) |
| Flink's detections are shown, not alerted | A detection vocabulary and its responses | After Federico emits detections |
| The baseline is recomputed each pass | A materialized baseline | v1.1, if the box needs it |
| Hour-of-week seasonality | `seasonality = 'hour_of_week'` | v1.1 |
| The transmitter is the stub | BzzzBX or Bob-New `deploy/caja` | Outside this repository |
| `public.bob_outbox_drain` fails closed: its single UPDATE raises 23514 as soon as one queued intention is refused by the transition, so it drains nothing (F-85) | The owner's REVOKE of EXECUTE from `bob_app` | The next signature of the chain, or the provisioning (`alta`) |

## 13 · Outside this spec

- The approval flow for mutative actions.
- Correlation of one problem across subjects (not v1, D-05).
- Retention and the named prunes on the timer (ADR 0004 places them there;
  their own spec).
- The screens in bob-web.

## 14 · Decided (Henry, 9 Dec)

Each question with the option Henry took, and the one he set aside.

| | Question | Decided | Set aside |
|---|---|---|---|
| A1 | Extend `bob.anomaly_rules` or create a new table? | Extend in place, legacy columns unread, `enabled` false by default | New `bob.anomaly_rules_v2`; cleaner, but a second FK on `response_rules` and two tables named alike |
| A2 | Which statistic? | Median and MAD (`robust_z`): a past outage does not poison the baseline | Mean and standard deviation; familiar, but needs a rule to exclude past anomalies |
| A3 | Default seasonality and window? | `hour_of_day` over 14 days, at least 48 cells | `none` over 7 days (simpler, blind to the daily curve), or `hour_of_week` over 4 weeks (a month blind for a new tenant) |
| A4 | A flat baseline (MAD = 0)? | Refused with `baseline_flat` unless the rule sets `min_abs_delta` | Treat any departure from the median as anomalous (noise on low volumes) |
| A5 | How does `bob_evaluate` return anomaly rows? | Same signature, `threshold_id` NULL, rule in `subject_key`: the grant, the timer and the box do not move | DROP and recreate with an `anomaly_rule_id` column, re-granting `bob_evaluador` in the same migration |
| A6 | Do Flink's detections alert in phase 1? | No: shown beside the alerts, with `detections_source_absent` when there is no source | An `alert_log` row per detection (`alert_type = 'detection'`), with no responses |
| A7 | How is a mutative intention kept from executing? | Admission writes it `awaiting_approval`, it records `mutative`, and the transition refuses `drained` | Only filter in the drain; a direct UPDATE as `bob_app` would still pass |
| A8 | A `queued` intention whose binding became disabled, stale or unverified? | Not drained, stays `queued`, `box-check` reports it after an hour (risk: late delivery if the binding comes back) | Drained anyway (the transmitter decides), or a new state (`expired`) that needs a wider transition |
| A9 | Who drains in phase 1? | `bob_app`, as today; the transmitter lives outside BOb | A fifth role for the transmitter, like `bob_evaluador` |
| A10 | Do Alert and Alarm responses (email, SMS) go through the outbox? | No, not in phase 1 | Yes, as non-mutative intentions, which moves notification sending into the drain |
| A12 | Who verifies a binding, now that verifying is what lets an action leave? | The owner, by provisioning: the application loses EXECUTE on `bob_autobotz_record_verification` | Verify stays the application's, and then `mutative` is the owner's alone, on INSERT too, so the application cannot register a binding at all |
| A11 | The defaults of §3.3 (3.5 / 5, 14 days, 48 cells) | To Federico as a proposal; rules state their values until he signs | Ship them as column defaults now |
