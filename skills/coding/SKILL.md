---
name: Implement a Plan
description: Implement an approved plan with test-first changes, small verified slices and requirement traceability. Use when coding from a written plan, continuing a planned ticket, or turning requirements into a reviewed change.
---

# Implement a Plan

Turn the plan into the smallest coherent, tested change. The plan is the
contract; the diff and the evidence must show it was met.

## 1. Check the handoff

Do not start if:

- the plan has no testable requirements or verification matrix;
- a high-risk area is unplanned (API or database contract, auth, migration,
  agent or automation boundary, secrets, concurrency, security, CI or
  infrastructure);
- a blocking decision is unanswered;
- the plan conflicts with the code.

Send it back to planning, or create the missing plan first. Do not silently
invent scope.

## 2. Read before writing

- Read the plan end to end.
- Find the closest existing feature, test and migration; follow its pattern.
- Check what already exists before creating a file, route, service, component
  or helper.
- Identify the commands that prove each requirement.

## 3. Work in verified slices

For each requirement or small group:

1. Pick one slice with a clear acceptance condition.
2. Write the failing test first. For a bug, write the regression test that
   proves the bug.
3. Implement the smallest change that makes it pass.
4. Run the focused test, then the layer, then the broader suite.
5. Update the verification matrix and results with the exact command and
   outcome.
6. Commit or checkpoint the slice.

Keep slices independently reviewable. Do not batch unrelated changes.

## 4. Implementation rules

- Follow local naming, structure, error handling and API conventions.
- Extend an existing path before adding a parallel one.
- Keep the diff focused: no drive-by refactors, formatting churn or unrelated
  dependency updates.
- Add a dependency only when the plan calls for it and the benefit is clear.
- Handle failure paths, not just the happy path. Validate inputs at the
  boundary.
- For API changes, update types, validators and contract tests together.
- For migrations, include rollback, backfill and apply-order notes.
- For security-sensitive work, check authentication, authorization, tenant
  scoping, secrets, logs and error messages.
- Tests must be deterministic and assert behavior. Name them with the
  requirement ID. For docs or config, use the project's lint, build or
  validation command as the verification.
- Update the plan when reality differs: assumptions, per-file list, matrix and
  deferred work.

## 5. Stop and escalate when

- the requirement is ambiguous or contradictory;
- the change grows into a second layer or a high-risk area;
- the plan's design does not fit the code;
- the verification command cannot run;
- the same failure repeats after two honest attempts;
- a secret, credential or destructive operation appears.

Escalation is cheaper than guessing. Record the question and the options.

## 6. Definition of done

- [ ] Every `FR`/`NFR` is implemented.
- [ ] Every requirement maps to code, a test and passing evidence.
- [ ] Bug fixes include a regression test.
- [ ] Error and edge cases are covered, not only the happy path.
- [ ] Lint, typecheck, build and the relevant test suites pass where the project
  provides them.
- [ ] API types, validators, migrations and docs are updated where needed.
- [ ] The verification matrix, review record and results are current.
- [ ] Deferred work is in the register; no hidden gaps.
- [ ] The diff contains no unrelated changes.

A missing or partial requirement needs an explicit, scoped waiver with a
reason, expiry and human approver; otherwise the work is not done.

## 7. Handoff to review

Provide:

- what changed and why, mapped to requirement IDs;
- the exact commands run and their results;
- the reviewed commit SHA;
- deviations from the plan and why;
- known gaps, waivers and deferred items;
- the riskiest files or seams for the reviewer.

Do not claim “done” until the implementation is merged and the results row is
dated. Do not ask the reviewer to infer evidence from the diff.

## Anti-patterns

- Writing production code before the test that proves it.
- Fixing the test to match a bug.
- “While I was here” refactors.
- A new helper or component that duplicates an existing one.
- Tests that cover only the happy path.
- Editing generated files by hand instead of the source.
- Hiding a scope change in the pull-request description instead of the plan.
- Merging with a failing or unrun verification command.
