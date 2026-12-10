# 04 — Execution Spec ({{id}})

Optional, execution-time only. Use when an implementation agent needs exact
file operations. This file makes operations exact; it does **not** restate
`01`, `02` or `03`. After execution, the code and tests are authoritative — do
not keep editing this spec to match the code.

**Generated from:** `01_ARCHITECT_REQUIREMENT.md`,
`02_ARCHITECT_DESIGN.md`, `03_ARCHITECT_IMPLEMENTATION.md`
**Target agent:** {{implementation agent / model}}
**Requirement IDs covered:** {{FR1, FR2, NFR1}}

## Test-first requirement

Create the empty test stubs listed under *Test expectations* **before** any
production code. Then implement. Then fill in the assertions.

## File operations

The agent must not create, modify or delete a file that is not listed here.

### CREATE `{{path}}`

**Imports (exact):**

```js
{{...}}
```

**State (exact names and types):**

```
{{varName: type → purpose}}
```

**Functions (exact signatures):**

```
{{async function name(params): ReturnType}}
  1. {{step}}
  2. {{step}}
```

**Template structure (UI only):**

```html
{{...}}
```

### MODIFY `{{path}}`

- Position: {{after method X / at line N}}
- Add: {{exact change}}
- Imports to add: {{...}}

### DELETE `{{path}}`

- Remove: {{...}}

## Test expectations

Each case is tagged with the requirement it proves. Minimum: one happy and one
error path per new public function; loading, empty and error states per new UI
component.

```
✓ [FR1][happy] {{input}} → {{expected}}
✓ [FR1][error] {{input}} → {{expected}}
✓ [NFR1][edge] {{condition}} → {{behaviour}}
```

## Edge cases

| Case | Expected behaviour |
|---|---|
| {{...}} | {{...}} |

## Review notes

Every requirement must appear in the test expectations; the agent must not create,
modify or delete a file outside this list; record evidence and findings in `03`.

## Patterns to follow

- {{`backend/src/services/FooService.js` — controller/service split}}
- {{`frontend/src/api/tickets.js` — client style}}
- Repo-wide rules: `planning/ENGINEERING_STANDARDS.md`

## Files NOT to change

- `{{path}}` — {{why}}
