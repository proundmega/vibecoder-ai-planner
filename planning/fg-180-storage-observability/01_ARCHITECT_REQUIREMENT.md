# 01 — Requirement (fg-180)

> **Owns:** problem, goals/non-goals, numbered requirements, assumptions, change
> impact. Acceptance evidence lives in `03`; deferred scope in `00`.

## Problem

`storage.*` events report percentages at watermark pressure and per-event
refresh/orphan records, but do not carry host free bytes/inodes or cumulative
refresh/cleanup/orphan counters (fg-44 D12). Operators also lack a live,
read-only view of Docker images, containers and container logs beyond the
weekly dangling-image prune (fg-59 D1). Failed OS/Docker probes must never crash
the supervisor, clear known pressure, fabricate zero metrics, or leak tokens.

## Goals / non-goals

Goals: extend existing `StorageUsage`/`Supervisor`/`HarnessTicketProcessor`
observation; add a bounded read-only Docker inventory (event + operator script);
register new event types and test ingest redaction; update docs/env/compose.
Non-goals: no new backend route, no cloud/plugin/exporter, no DB migration, no
new destructive prune path, no Docker socket API client, no streaming logs.

## Functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| FR1 | `storage.*` events include host free bytes (`freeBytes`) and free inodes (`freeInodes`) and availability/warning fields when the existing bounded `df` sample runs, with no fabricated values when unavailable. | `StorageUsageTest` parses fixture `df` output to exact free bytes/inodes and rejects bad/partial output; `SupervisorStorageTest` asserts `storage.watermark`/other events carry host fields and omit unknown values. |
| FR2 | Every supervisor and worker `storage.*` event includes cumulative aggregate `counters` (`refresh`, `refreshFailed`, `cleanup`, `cleanupFailed`, `orphanRemoved`) while keeping all existing per-event fields unchanged. | `StorageEventPayloadTest` asserts counter increments/snapshots; `SupervisorStorageTest` asserts cumulative refresh/orphan counters across repeated sweeps/refreshes; `HarnessTicketProcessorStorageTest` asserts cleanup/failed counters. |
| FR3 | Failed, interrupted, timed-out or invalid OS/Docker metrics degrade gracefully: emit a bounded warning/sample-failed event, retain previous pressure (fail closed), never throw, and redact/bound event strings so tokens never appear. | `StorageUsageTest` covers unavailable/timeout/invalid/interrupted samples; `StorageEventPayloadTest`/`HarnessEventStorageTest` assert redaction/bounds; `SupervisorStorageTest` asserts a failed sample does not clear manual-recovery pressure or crash the tick. |
| FR4 | Read-only live Docker image/container/log inventory is exposed via periodic `storage.inventory` events and `host-storage.sh --inventory`, with bounded time/output/entries, no destructive prune/rm commands, and graceful `dockerAvailable=false`/truncated warnings on failure, timeout or missing logs. | `DockerStorageInventoryTest` asserts counts/sizes/log bytes, read-only command list, truncation, unavailable/timeout degradation and bounded command output/time; `SupervisorStorageTest` asserts redacted inventory events; `scripts/agent-storage-observability.test.sh` asserts shell inventory JSON, bounds, timeout and no prune. |
| FR5 | Backend event registration/validation accepts the storage event types including `storage.inventory` and `storage.sample_failed`, and ingest redaction preserves inventory/counter/host schema while redacting warnings. | `backend/src/__tests__/harnessEventService.test.js` asserts `isKnownType` for storage types; `harnessRedaction.test.js` asserts fields preserved and tokens redacted. |

## Non-functional requirements

| ID | Requirement | Acceptance (testable) |
|---|---|---|
| NFR1 | Backward compatibility: existing storage events/per-event fields, thresholds/actions, prune defaults and `host-storage.sh` behavior remain valid; new fields are additive and the legacy two-argument `StorageUsage` constructor still works; existing tests stay green. | Existing `SupervisorStorageTest`, `StorageSweeperTest`, `WorkspaceManagerStorageTest`, `HarnessTicketProcessorStorageTest` and `agent/scripts/host-storage.test.sh` pass; `StorageUsageTest` covers the legacy constructor; `DockerStorageInventoryTest` covers stable payload schema. |
| NFR2 | Docs/env/compose/runbook snippets describe the new events, fields, env vars and `--inventory` behavior; planning, template and verification-matrix checks are clean; no secret or migration is added. | `scripts/agent-storage-observability.test.sh` asserts README/.env.example/compose wiring; `03` Results records planning/matrix/git-diff checks and verifies no migration file exists. |

## Assumptions

| ID | Assumption | Impact if wrong | Validation / evidence |
|---|---|---|---|
| A1 | Host containers have `df -Pk`/`df -Pi`; failure is handled by FR3, not hidden. | Free byte/inode fields would be absent with a warning instead of crashing. | `StorageUsageTest` fixture and unavailable/timeout tests. |
| A2 | Docker CLI/daemon is present when `SANDBOX_MODE=docker`; host mode can use the operator script or explicit opt-in. | Inventory event would report `dockerAvailable=false` with warning; never blocks reconcile. | `DockerStorageInventoryTest`, `SupervisorStorageTest` default helper, shell tests. |
| A3 | Container JSON logs may not be mounted in the supervisor container; `AGENT_DOCKER_LOG_DIR` can point at a readable path. | `logsAvailable=false` warning, other inventory fields still report. | `DockerStorageInventoryTest` missing-log-dir test and shell test. |
| A4 | Counters are per emitter process (supervisor and child JVM are separate); aggregate means cumulative within the emitting process, not cross-process aggregation. | Cross-process totals would require a new backend/metrics path (deferred D3). | Payload schema tests and `00` D3. |
| A5 | Storage events remain log/sink based; no new backend route is required because existing sinks accept dotted event types. | No API change; backend registration set was still updated for validation. | `HarnessEventService` known-type and redaction tests. |

## Change impact

| Surface | Impact | Rollback |
|---|---|---|
| API/OpenAPI | None (additive event payload fields only; no route/schema change). | Revert commit; no generated artifact impact. |
| DB/migrations | None; no migration created or reserved. | No action. |
| Frontend | None. | No action. |
| Agent/supervisor | `StorageUsage`, new `StorageCounters`/`StorageEventPayload`/`DockerStorageInventory`, `Supervisor` tick/events, `HarnessTicketProcessor` cleanup events. | Revert; additive fields/events, existing thresholds/prune unchanged. |
| Backend | `KNOWN_EVENT_TYPES` storage registration and tests. | Revert; unknown types are still accepted by pattern validation. |
| Permissions/secrets | No permission or secret changes; event/log redaction tightened for new fields/warnings. | Revert. |
| Jobs/config | Supervisor storage tick optionally emits bounded `storage.inventory` on an interval; new env vars forwarded by Compose. | Disable via `AGENT_DOCKER_INVENTORY_ENABLED=false`; script `--inventory` is opt-in. |
| Downstream | Closes fg-44 D12 and fg-59 D1; updates their deferred rows; no dependent suite contract break. | Reopen those deferred rows if reverted. |

## Out of scope

Docker Engine API/client, streaming logs, cloud/third-party exporters, UI
dashboard changes, cross-process counter aggregation, and any destructive prune
or volume cleanup change.
