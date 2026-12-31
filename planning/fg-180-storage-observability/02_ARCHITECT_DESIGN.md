# 02 — Design (fg-180)

> **Owns:** current-state audit, design, contracts, failure modes, security,
> rollout. Requirements live in `01`; verification in `03`.

## Current state

- `StorageUsage.sample(Path)` runs `df -Pk`/`df -Pi`, parses only percentages and
  returns `0` on any failure; `readAllBytes()` is unbounded and there is no
  timeout. `Supervisor.storageTick` emits `storage.watermark` only at pressure
  (existing `diskPct`/`inodePct`) and per-event `storage.refresh`/
  `storage.refresh_failed`/`storage.orphan` records with no cumulative counters.
- `HarnessTicketProcessor` emits `storage.cleanup`/`cleanup_failed`/
  `log_bytes`/`budget_exceeded` without counter snapshots.
- Docker interaction is only `docker image prune -f` on the weekly prune path;
  there is no read-only image/container/log inventory. `host-storage.sh` has
  `--images` (dry-run counts dangling, apply prunes) and no inventory command.
- Backend `HarnessEventService.KNOWN_EVENT_TYPES` does not list `storage.*`
  types; ingest redaction already scans payloads centrally.

## Design

- **Host sample (`StorageUsage`)**: extend the record with `freeBytes`,
  `freeInodes`, `diskAvailable`, `inodeAvailable`, `warning` and a
  backward-compatible `(diskPct, inodePct)` constructor. Resolve a missing root
  to an existing ancestor (bounded 32 levels), run `df` with a 5s timeout,
  drain at most 4 KiB and at most 8 lines, parse/validate percentage `0..100`
  and non-negative free counts with overflow checks. Missing/invalid/timed-out
  probes return `unavailable(...)` with constant, token-free warning text; no
  exception escapes. Keep percentages *unchanged* for a failed metric in the
  supervisor so a dead probe cannot clear pressure, and block new spawns until a
  complete sample has succeeded (fail closed; `AGENT_STORAGE_CHECK_SECONDS=0`
  disables sampling and its pre-sample spawn block).
- **Events/counters (`StorageCounters`, `StorageEventPayload`)**: per-emitter
  `AtomicLong` counters snapshot to `{refresh, refreshFailed, cleanup,
  cleanupFailed, orphanRemoved}`. `Supervisor.emitStorage` enriches every
  storage event with `counters`, and with `freeBytes`/`freeInodes`/`warning`
  when the last sample has them; `HarnessTicketProcessor.emitEvent` adds
  `counters` to every `storage.*` event and increments on cleanup success/
  failure. Enrichment runs `HarnessPayloadRedactor` then enforces 256-char
  strings, 64 map entries/items and finite numbers so payloads are bounded and
  token-free. `storage.sample_failed` records `source=host_df`,
  `diskAvailable`/`inodeAvailable` and `warning`.
- **Docker inventory (`DockerStorageInventory`)**: run read-only
  `docker images --no-trunc --format '{{.ID}}|{{.Size}}'` and
  `docker ps -a --no-trunc --format '{{.ID}}|{{.Size}}'` with a per-command
  timeout (default 5s, bounded 1–60), byte cap (64 KiB), and line cap
  (`AGENT_DOCKER_INVENTORY_MAX_ENTRIES`, default 500, bounded 1–5000). Parse
  Docker size units; scan `AGENT_DOCKER_LOG_DIR` (default
  `/var/lib/docker/containers`) bounded at the same entry cap for `*-json.log`
  regular files, depth 2, and cap total directory traversal visits (`10k–100k`, scaled from the entry cap) so non-matching entries cannot cause unbounded walking. Any failure yields `dockerAvailable=false`/`logsAvailable=false`
  and a fixed warning; truncation sets `truncated=true`; no prune/rm command is
  ever issued. Supervisor emits `storage.inventory` asynchronously (single
  flight, default enabled only in Docker sandbox mode, `AGENT_DOCKER_INVENTORY_INTERVAL_SECONDS=300`;
  explicit env wins). `host-storage.sh --inventory [--json]` exposes the same
  bounded read-only view for operators, checks `docker info`/`images`/`ps` exit
  statuses (including timeout 124), fails closed to `dockerAvailable=false` with
  a warning and zero counts when listings fail/time out, and otherwise degrades
  to a warning with exit 0.
- **Backend**: add all `storage.*` types (including `storage.inventory` and
  `storage.sample_failed`) to `KNOWN_EVENT_TYPES`; redaction remains the
  ingest guard and tests assert new fields survive while tokens do not.
- **Docs/env**: forward the five inventory env keys in both Compose files,
  document them in `.env.example`/`agent/README.md`, and document event fields/
  `--inventory`.

## Contracts

| Event | Additive fields (existing fields unchanged) |
|---|---|
| `storage.*` (supervisor) | `counters`, optional `freeBytes`/`freeInodes`, optional `warning`; watermark adds `diskAvailable`/`inodeAvailable`/`freeBytes`/`freeInodes`/`warning` |
| `storage.*` (worker) | `counters` |
| `storage.sample_failed` | `source`, `diskAvailable`, `inodeAvailable`, optional `warning`, `counters` |
| `storage.inventory` | `dockerAvailable`, `imageCount`, `imageBytes`, `containerCount`, `containerBytes`, `logBytes`, `logsAvailable`, `truncated`, optional `warning`, `counters` |
| Env | `AGENT_DOCKER_INVENTORY_ENABLED`, `_INTERVAL_SECONDS`, `_TIMEOUT_SECONDS`, `_MAX_ENTRIES`, `AGENT_DOCKER_LOG_DIR` |

## Failure modes and recovery

| Failure | Detection | Recovery |
|---|---|---|
| `df` missing/timeout/invalid/out-of-range | `StorageUsage` returns unavailable with reason; supervisor emits `storage.sample_failed` and logs warning | Retain prior percentages for unavailable metrics; next tick retries; no crash |
| Interrupted `df` probe | `InterruptedException` restores interrupt flag | returns unavailable; tick ends cleanly |
| Docker missing/exits non-zero/times out | runner IOException/exit/timeout -> `dockerAvailable=false` warning | `storage.inventory` still emitted with zero counts and `dockerAvailable=false`; script exits 0 with warning |
| Huge Docker output / many images or logs | byte/line/entry/traversal caps set `truncated=true` | counts are capped, warning notes truncation; no unbounded memory/output or directory walk |
| Log directory missing/unreadable | `Files.isDirectory`/walk failure | `logsAvailable=false`, `logBytes=0`, warning; Docker fields still reported |
| Sink/log failure or bad metric | `emitStorage` catches sink errors; sampler catches runtime errors | supervisor continues; no crash/duplicate side effects |
| Secret in warning/error string | payload redactor + 256-char bound; backend ingest re-redacts | token never persisted/logged; tests assert absence |

## Security considerations

- No shell execution from Java (`ProcessBuilder` argument list, fixed commands);
  shell script uses fixed commands/args and never `eval`s input. No cloud/plugin
  or new external service; Docker socket/CLI access is unchanged except
  read-only `info`/`images`/`ps` commands.
- Inventory never prunes/deletes; only existing weekly `--images --apply` path
  can prune, preserving fg-59's host-mode default. Timeout and output caps bound
  resource use; event strings are redacted and size-capped before sink/log/base.
- No new credentials, permissions, API surface or DB fields; `freeBytes`/
  `freeInodes`/counters are numeric, and warning text uses fixed constants from
  metric probes (never raw command stderr or paths).

## Rollout

No migration or breaking change. Supervisor inventory defaults to Docker mode
like pruning; host mode can opt in or run `host-storage.sh --inventory`. Revert
is a single commit; disabling via `AGENT_DOCKER_INVENTORY_ENABLED=false` turns
off the periodic event while existing storage lifecycle behavior continues.
