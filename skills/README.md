# Methodology Skills

Three portable skills that encode the **plan → code → review** loop:

| Skill | Use when |
|---|---|
| `planning` | Starting a non-trivial change, deciding how much plan is needed, or writing requirements, assumptions, design notes and a verification plan. |
| `coding` | Implementing an approved plan, continuing a planned ticket, or turning requirements into a tested change. |
| `reviewing` | Reviewing a PR, branch or implementation against the written plan and its evidence. |

Each skill is a self-contained `SKILL.md`. There are no scripts, runtimes or
external dependencies. The skills are plain Markdown and can be copied into any
agent that understands the `SKILL.md` convention.

## Install

Copy the three skill folders into a skills directory your agent reads:

- OpenCode: `.opencode/skills/` or `~/.config/opencode/skills/`
- Claude-compatible: `.claude/skills/`
- Generic: `.agents/skills/`

Or point your agent's `skills` configuration at this `skills/` directory. No
package install or build step is required.

## The loop

1. **Plan** — right-size the ceremony to risk; make every requirement testable;
   record assumptions, impact, failure modes and verification before code.
2. **Code** — work test-first in small slices; keep the diff and evidence
   traceable to requirement IDs; stop when the plan no longer fits.
3. **Review** — a separate, read-only reviewer checks plan conformance,
   correctness, tests, security and evidence; only blocking findings gate.

The shared rules are simple: one fact has one home, requirements are numbered,
claims need evidence, and ceremony should match risk. Local project rules and
commands win over these defaults.
