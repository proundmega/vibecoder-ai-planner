# 02 — Design ({{id}})

> **Owns:** current-state audit, chosen design, data model, contracts, failure
> modes, security, risks and rollout.
> **Not here:** requirements (`01`), verification matrix (`03`), file
> operations (`04`), status/deferrals (`00`). Delete sections that do not apply;
> do not leave placeholders.

## Current state (the only infrastructure audit)

| Area | Exists? | Where | Gap |
|---|---|---|---|
| Backend route/controller/service | {{yes/no}} | `backend/src/...` | |
| Database table/column | {{yes/no}} | `backend/src/migrations/...` | |
| Frontend API client | {{yes/no}} | `frontend/src/api/...` | |
| Frontend view/component/route | {{yes/no}} | `frontend/src/...` | |
| Agent code | {{yes/no}} | `agent/src/...` | |

**Key insight:** {{frontend-only / backend-first / extend both / new build}}

Audit rows must cite real paths. Do not write `none` or `no test` without
searching code, tests and migrations; say where you checked. A cross-ticket
constraint belongs in `01` as a requirement, not only here.

## Design summary

{{2–4 paragraphs or a small diagram. Explain why this shape, not a full
restatement of the requirement.}}

## Alternatives considered

| Option | Pros | Cons | Decision |
|---|---|---|---|
| A · {{...}} | | | chosen |
| B · {{...}} | | | rejected because … |

## Data model & migrations

*Delete this section if the change has no database work.*

```sql
{{CREATE TABLE / ALTER TABLE / CREATE INDEX}}
```

- Migration: `backend/src/migrations/NNN_{{name}}.sql`
- Rollback: `backend/src/migrations/NNN_{{name}}_rollback.sql`
- Backfill: {{yes/no — what and how}}
- Apply order: add to the array in `backend/src/migrations/apply.js`

## API contract

*Delete this section if the API contract does not change.*

| Method | Path | Auth | Request | Response | Errors |
|---|---|---|---|---|---|
| {{GET}} | `/api/v1/...` | {{JWT / agent key}} | {{...}} | `{ success, data }` | {{400/403/404/409}} |

## Failure modes and recovery

*Required for medium/high risk. Every mitigation names a test, command or
monitoring signal; “handle errors” is not a mitigation.*

| Failure mode | Trigger | Detection | Mitigation / test | Operator action |
|---|---|---|---|---|
| {{database unavailable}} | | | | |
| {{duplicate/concurrent request}} | | | | |
| {{timeout / partial write}} | | | | |

## Security considerations

*Required for medium/high risk and any security-sensitive scope.*

- Authentication: {{JWT user / X-API-Key agent / public}}
- Authorization: {{permission names and project/tenant scoping}}
- Input validation: {{Joi schema / parser limits}}
- Secrets: {{what is read, where it is stored, how it is redacted}}
- Audit: {{events written, actor identity}}
- Rate limiting / abuse: {{limits and failure behaviour}}
- Data exposure: {{PII, logs, error messages, provider prompts}}

## Performance

- Expected load: {{...}}
- Query/index risks: {{...}}
- Pagination: {{...}}

## Risks & edge cases

| Risk / edge case | Impact | Mitigation |
|---|---|---|
| {{...}} | | |

## Review focus

Point the independent reviewer at the risky seams; do not ask it to rediscover
the whole design.

| Area | Why it is risky | Reviewer check |
|---|---|---|
| {{integration/security/contract}} | {{...}} | {{command, file:line or test}} |

## Rollout

1. {{migration → backend → frontend → enable flag}}
2. Rollback: {{...}}
