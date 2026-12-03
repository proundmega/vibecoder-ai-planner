---
name: Review an Implementation
description: Review code against the written plan and its evidence, producing evidence-backed blocking and non-blocking findings. Use when reviewing a PR, branch or implementation for plan conformance, correctness, tests, security, and readiness to merge.
---

# Review an Implementation

Review the change against the plan, not against a vague idea of quality. You are
independent and read-only: you do not edit, approve or merge.

## 1. Inputs

- The plan: requirements, assumptions, design, change impact and verification
  matrix.
- The diff at a fixed SHA.
- Test and build output for that SHA.
- The author's summary, deviations and waivers.

The reviewer must not be the author. For high-risk changes, use a second
independent reviewer with a different context or model when available.

If the plan or evidence is missing, that is a finding, not a reason to guess.

## 2. Review order

1. **Plan conformance** — every `FR`/`NFR` maps to code and a test; no unplanned
   scope; no requirement silently dropped.
2. **Correctness** — logic, edge cases, error paths, concurrency, idempotency
   and data integrity.
3. **Tests** — regression test for the bug (it should fail without the fix),
   negative and error cases, meaningful assertions, deterministic behavior,
   requirement IDs.
4. **Security** — authentication, authorization, tenant or project scoping,
   input validation, secrets, injection and data exposure in logs or errors.
5. **Data and contracts** — migration rollback and backfill, API compatibility,
   types, validators and generated clients.
6. **Operations** — failure detection and recovery, logging and metrics,
   performance, rollout and rollback.
7. **Maintainability** — local conventions, duplication, naming, dead code and
   docs drift.

Do not spend the review on style nits unless they hide a real risk.

## 3. Build the traceability table

Do this before writing findings:

| Req | Code | Test | Evidence | Status |
|---|---|---|---|---|
| FR1 | file:line | test file or case | command and result | verified / partial / missing |

- `verified` — code, test and passing evidence at the reviewed SHA.
- `partial` — some evidence, but a path, case or command is missing.
- `missing` — no code or no test.
- A green suite without a mapped test is `partial`, not `verified`.
- A waiver must name the requirement, reason, expiry and human approver. The
  reviewer can flag a waiver, not grant one.

## 4. Classify findings

**Blocking**

- a requirement is unmet or silently dropped;
- a regression or correctness bug;
- a security or data-loss risk;
- a changed behavior has no regression test;
- the code and plan disagree, or the plan was not updated;
- verification is failing, unrun or claimed without evidence;
- a migration has no rollback.

**Non-blocking**

- style, naming or a small refactor;
- docs polish;
- optional hardening or follow-up.

Only blocking findings gate the change. Non-blocking items go to the deferred
register or a follow-up. Every finding needs evidence: `file:line`, a failing
command or test, or a plan requirement ID. A finding without evidence is
non-blocking or a question, never a blocker.

Write findings as:

```text
[B1] Short title — file:line / command — why it matters — required fix
[N1] Short title — file:line — suggested improvement
```

Do not rewrite the author's code. Point at the smallest fix.

## 5. Plan problems

If the code is correct but the plan is wrong — a missing requirement, a bad
assumption, an unsafe design — report it as a plan finding. Do not approve a
code change that only satisfies a flawed plan. Ask for the plan to be updated
and re-reviewed.

## 6. Verdict

Return:

- **Summary** — what the change does and the overall risk.
- **Blocking findings** — numbered, with evidence and required fix.
- **Non-blocking findings** — numbered and explicitly optional.
- **Traceability** — the table, with counts.
- **Questions or assumptions** — anything the author must confirm.
- **Recommendation** — `request changes`, `ready for human approval with
  non-blocking follow-ups`, or `needs plan revision`.
- **Reviewed SHA** and the commands or results you relied on.

Record the round, findings and resolution in the plan's review record. The
reviewer and fixer do not merge or approve. The human gate makes the final call.

## 7. Re-review

- Review the new SHA, not the old diff.
- Check each blocking finding is fixed and has a regression test.
- Re-run the affected verification; do not accept “fixed” without evidence.
- Check the fix did not add scope or break another requirement.
- Do not re-litigate non-blocking nits or reopen resolved decisions without new
  evidence.

## 8. Bounded loop

Allow at most two fix rounds after the initial review. Escalate when:

- the same finding repeats;
- there is no progress;
- the remote head moves unexpectedly;
- the author and reviewer disagree on intent;
- a high-risk trigger appears.

Stop and ask the human instead of looping.

## Anti-patterns

- Reviewing only the diff and not the requirements.
- Accepting “tests pass” without the command and SHA.
- Blocking on personal style preferences.
- Approving a green suite with no requirement traceability.
- Letting the author review or approve their own change.
- Re-reviewing the whole change after a one-line fix.
- Ignoring a plan gap because the code looks fine.
- Rubber-stamping because the change is small.
