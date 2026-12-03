# Lightweight Planning Templates

The **default** for a small, single-layer ticket where the full `00`–`03` set
would be mostly empty sections.

Copy both files into `planning/<id>-<slug>/`:

- `00_ARCHITECT_CHECKLIST.md`
- `03_ARCHITECT_IMPLEMENTATION.md`

Set `template: light` and `risk: low|medium` in `00`. Use the full templates
when the risk class is `high` or the change touches any of:

- an API contract or response shape;
- a database migration or backfill;
- authentication, permissions or tenant isolation;
- an agent/harness boundary or a new background process;
- more than one layer (frontend + backend + agent), or an uncertain root cause.

Requirements, assumptions and change impact live in the lightweight `00`; the
verification matrix and review record live in the lightweight `03`. `01` and
`02` are intentionally omitted. `04` remains optional when an implementation
agent needs exact file operations; `05` remains optional for operations.

Target size: `00` ≤ 90 lines, `03` ≤ 50 lines. Do not keep placeholder
sections; delete what does not apply. `node planning/check-templates.js` enforces
these caps. See `planning/ENGINEERING_STANDARDS.md#planning-gates` for the
canonical gates.
