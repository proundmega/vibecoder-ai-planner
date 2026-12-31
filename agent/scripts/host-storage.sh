#!/usr/bin/env bash
# fg-44 stopped-supervisor storage recovery.
#
# Usage: agent/scripts/host-storage.sh [--dry-run|--apply] [--orphans] [--legacy]
#                                      [--images] [--inventory] [--json]
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
REPO_DIR="${AGENT_REPO_DIR:-/repos}"
TMP_ROOT="${AGENT_TMPDIR:-${TMPDIR:-/tmp}}"
PID_DIR="${SUPERVISOR_PID_DIR:-/tmp/vibecode-runtimes}"
RETENTION_HOURS="${HARNESS_WORKSPACE_RETENTION_HOURS:-24}"
ORPHAN_HOURS="${AGENT_ORPHAN_TTL_HOURS:-24}"
DOCKER_TIMEOUT="${AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS:-5}"
DOCKER_MAX_ENTRIES="${AGENT_DOCKER_INVENTORY_MAX_ENTRIES:-500}"
DOCKER_LOG_DIR="${AGENT_DOCKER_LOG_DIR:-/var/lib/docker/containers}"
APPLY=0
JSON=0
DO_ORPHANS=0
DO_LEGACY=0
DO_IMAGES=0
DO_INVENTORY=0

usage() {
    cat <<'EOF'
Usage: agent/scripts/host-storage.sh [--dry-run|--apply] [--orphans] [--legacy] [--images] [--inventory] [--json]

Default is --dry-run. --apply requires the supervisor to be stopped and no
live .active marker (a marker older than the retention window is stale and
recoverable). --orphans reaps /repos/orphans older than AGENT_ORPHAN_TTL_HOURS.
--inventory prints a bounded, read-only Docker image/container/log inventory
(no prune); Docker timeouts/unavailability degrade to a warning. Exit codes:
0 ok, 2 args, 3 repo/Docker, 4 live state, 5 apply failed or critical free
space remains.
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run) APPLY=0 ;;
        --apply) APPLY=1 ;;
        --orphans) DO_ORPHANS=1 ;;
        --legacy) DO_LEGACY=1 ;;
        --images) DO_IMAGES=1 ;;
        --inventory) DO_INVENTORY=1 ;;
        --json) JSON=1 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "error: unknown option '$1'" >&2; usage >&2; exit 2 ;;
    esac
    shift
done

require_int() {
    [[ "$1" =~ ^[0-9]+$ ]] || { echo "error: $2 must be a non-negative integer" >&2; exit 2; }
}
require_int "$RETENTION_HOURS" HARNESS_WORKSPACE_RETENTION_HOURS
require_int "$ORPHAN_HOURS" AGENT_ORPHAN_TTL_HOURS
require_int "$DOCKER_TIMEOUT" AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS
require_int "$DOCKER_MAX_ENTRIES" AGENT_DOCKER_INVENTORY_MAX_ENTRIES
if (( DOCKER_TIMEOUT < 1 || DOCKER_TIMEOUT > 60 )); then
    echo "error: AGENT_DOCKER_INVENTORY_TIMEOUT_SECONDS must be between 1 and 60" >&2
    exit 2
fi
if (( DOCKER_MAX_ENTRIES < 1 || DOCKER_MAX_ENTRIES > 5000 )); then
    echo "error: AGENT_DOCKER_INVENTORY_MAX_ENTRIES must be between 1 and 5000" >&2
    exit 2
fi

[[ -d "$REPO_DIR" ]] || { echo "error: repo path not found: $REPO_DIR" >&2; exit 3; }

live_state() {
    if [[ -d "$PID_DIR" ]]; then
        while IFS= read -r pidfile; do
            [[ -f "$pidfile" ]] || continue
            pid="$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$pidfile" | head -1)"
            [[ -n "$pid" ]] || continue
            if kill -0 "$pid" 2>/dev/null; then
                echo "live supervisor PID $pid ($pidfile)"
                return 0
            fi
        done < <(find "$PID_DIR" -maxdepth 1 -type f -name '*.pid' -print 2>/dev/null)
    fi
    if [[ -d "$REPO_DIR/runtimes" ]] &&         [[ -n "$(find "$REPO_DIR/runtimes" -name '.active' -type f -newermt "-${RETENTION_HOURS} hours" -print -quit 2>/dev/null)" ]]; then
        echo "live .active marker under $REPO_DIR/runtimes"
        return 0
    fi
    return 1
}

if [[ "$APPLY" -eq 1 ]]; then
    if reason="$(live_state)"; then
        echo "refusing --apply: $reason; stop the supervisor and clear stale markers first" >&2
        exit 4
    fi
fi

cutoff_epoch=$(( $(date +%s) - RETENTION_HOURS * 3600 ))
orphan_cutoff_epoch=$(( $(date +%s) - ORPHAN_HOURS * 3600 ))
removed=0
freed=0
actions=()

older_than() {
    local path="$1" epoch
    epoch="$(stat -c %Y "$path" 2>/dev/null || echo 0)"
    (( epoch > 0 && epoch < cutoff_epoch ))
}

sweep_runtime_roots() {
    [[ -d "$REPO_DIR/runtimes" ]] || return 0
    while IFS= read -r root; do
        [[ -d "$root" ]] || continue
        older_than "$root" || continue
        if [[ -n "$(find "$root" -name '.active' -type f \
                -newermt "-${RETENTION_HOURS} hours" -print -quit 2>/dev/null)" ]]; then
            actions+=("skip active $root")
            continue
        fi
        actions+=("remove runtime $root")
        if [[ "$APPLY" -eq 1 ]]; then
            size="$(du -sb "$root" 2>/dev/null | awk '{print $1}')"
            rm -rf -- "$root"
            removed=$((removed + 1))
            freed=$((freed + ${size:-0}))
        fi
    done < <(find "$REPO_DIR/runtimes" -mindepth 1 -maxdepth 1 -type d -print 2>/dev/null)
}

sweep_legacy() {
    while IFS= read -r dir; do
        [[ -d "$dir" ]] || continue
        older_than "$dir" || continue
        actions+=("remove legacy $dir")
        if [[ "$APPLY" -eq 1 ]]; then
            size="$(du -sb "$dir" 2>/dev/null | awk '{print $1}')"
            rm -rf -- "$dir"
            removed=$((removed + 1))
            freed=$((freed + ${size:-0}))
        fi
    done < <(find "$REPO_DIR" -mindepth 1 -maxdepth 1 -type d \
        -regextype posix-extended -regex '.*/[0-9a-f]{8}-.*' -print 2>/dev/null)

    while IFS= read -r dir; do
        [[ -d "$dir" ]] || continue
        older_than "$dir" || continue
        actions+=("remove temp $dir")
        if [[ "$APPLY" -eq 1 ]]; then
            size="$(du -sb "$dir" 2>/dev/null | awk '{print $1}')"
            rm -rf -- "$dir"
            removed=$((removed + 1))
            freed=$((freed + ${size:-0}))
        fi
    done < <(find "$TMP_ROOT" -mindepth 1 -maxdepth 1 -type d \
        \( -name 'opencode-harness-*' -o -name 'vibecode-askpass-*' \
           -o -name 'vibecode-ssh-*' \) -print 2>/dev/null)
}

sweep_orphans() {
    [[ -d "$REPO_DIR/orphans" ]] || return 0
    while IFS= read -r orphan; do
        [[ -d "$orphan" ]] || continue
        epoch="$(stat -c %Y "$orphan" 2>/dev/null || echo 0)"
        (( epoch > 0 && epoch < orphan_cutoff_epoch )) || continue
        actions+=("remove orphan $orphan")
        if [[ "$APPLY" -eq 1 ]]; then
            size="$(du -sb "$orphan" 2>/dev/null | awk '{print $1}')"
            rm -rf -- "$orphan"
            removed=$((removed + 1))
            freed=$((freed + ${size:-0}))
        fi
    done < <(find "$REPO_DIR/orphans" -mindepth 1 -maxdepth 1 -type d -print 2>/dev/null)
}

sweep_runtime_roots
if [[ "$DO_LEGACY" -eq 1 ]]; then
    sweep_legacy
fi
if [[ "$DO_ORPHANS" -eq 1 ]]; then
    sweep_orphans
fi

if [[ "$DO_IMAGES" -eq 1 ]]; then
    if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
        if [[ "$APPLY" -eq 1 ]]; then
            docker image prune -f >/dev/null
            actions+=("pruned dangling images")
        else
            count="$(docker images -f dangling=true -q 2>/dev/null | wc -l | tr -d ' ')"
            actions+=("would prune $count dangling image(s)")
        fi
    else
        echo "error: Docker is not available for --images" >&2
        exit 3
    fi
fi

# fg-180 (fg-59 D1): bounded, read-only Docker image/container/log inventory.
# It never runs prune/rm and every Docker call is timeout-bounded.
docker_bounded() {
    if command -v timeout >/dev/null 2>&1; then
        timeout "$DOCKER_TIMEOUT" docker "$@"
    else
        docker "$@"
    fi
}

sum_docker_sizes() {
    awk '
        function unit_mult(u) {
            u = toupper(u)
            if (u == "B") return 1
            if (u == "KB" || u == "KIB") return 1024
            if (u == "MB" || u == "MIB") return 1024 * 1024
            if (u == "GB" || u == "GIB") return 1024 * 1024 * 1024
            if (u == "TB" || u == "TIB") return 1024 * 1024 * 1024 * 1024
            if (u == "PB" || u == "PIB") return 1024 * 1024 * 1024 * 1024 * 1024
            return 0
        }
        {
            line = $0
            sub(/\r$/, "", line)
            n = split(line, parts, "|")
            if (n < 2) next
            size = parts[2]
            sub(/^[ \t]+/, "", size)
            sub(/[ \t].*$/, "", size)
            value = size + 0
            if (value <= 0) next
            unit = size
            sub(/^[0-9.]+/, "", unit)
            total += value * unit_mult(unit)
        }
        END { printf "%.0f", total }
    '
}

INV_DOCKER_AVAILABLE=false
INV_IMAGES=0
INV_IMAGE_BYTES=0
INV_CONTAINERS=0
INV_CONTAINER_BYTES=0
INV_LOG_BYTES=0
INV_LOGS_AVAILABLE=false
INV_TRUNCATED=false
INV_WARNING=""
INV_TMP_FILE=""
inventory_append_warning() {
    if [[ -z "$INV_WARNING" ]]; then
        INV_WARNING="$1"
    else
        INV_WARNING="$INV_WARNING; $1"
    fi
}
cleanup_inventory_tmp() {
    if [[ -n "$INV_TMP_FILE" ]]; then
        rm -f -- "$INV_TMP_FILE"
        INV_TMP_FILE=""
    fi
    return 0
}
trap cleanup_inventory_tmp EXIT

# Run a bounded read-only Docker list command and preserve its exit status
# (including timeout 124). A SIGPIPE from head after the entry cap is success.
run_docker_list() {
    local outfile="$1"
    shift
    local -a statuses=()
    local docker_status=1 head_status=1
    set +e
    docker_bounded "$@" 2>/dev/null | head -n $((DOCKER_MAX_ENTRIES + 1)) >"$outfile"
    statuses=("${PIPESTATUS[@]}")
    set -e
    docker_status="${statuses[0]:-1}"
    head_status="${statuses[1]:-1}"
    if [[ "$docker_status" -eq 141 && "$head_status" -eq 0 ]]; then
        return 0
    fi
    if [[ "$docker_status" -eq 0 ]]; then
        return "$head_status"
    fi
    return "$docker_status"
}

collect_docker_inventory() {
    local info_status=127 outfile="" status=0 total_lines=0 limited=""
    if command -v docker >/dev/null 2>&1; then
        info_status=0
        docker_bounded info >/dev/null 2>&1 || info_status=$?
    fi
    if [[ "$info_status" -eq 0 ]]; then
        if INV_TMP_FILE="$(mktemp "${TMP_ROOT%/}/vibecode-storage-inventory.XXXXXX" 2>/dev/null || mktemp "${TMPDIR:-/tmp}/vibecode-storage-inventory.XXXXXX" 2>/dev/null)"; then
            outfile="$INV_TMP_FILE"
            INV_DOCKER_AVAILABLE=true
            if run_docker_list "$outfile" images --no-trunc --format '{{.ID}}|{{.Size}}'; then
                if [[ -s "$outfile" ]]; then
                    total_lines="$(sed '/^$/d' "$outfile" | wc -l | tr -d ' ')"
                    if (( total_lines > DOCKER_MAX_ENTRIES )); then
                        INV_TRUNCATED=true
                    fi
                    limited="$(sed '/^$/d' "$outfile" | head -n "$DOCKER_MAX_ENTRIES")"
                    if [[ -n "$limited" ]]; then
                        INV_IMAGES="$(printf '%s\n' "$limited" | wc -l | tr -d ' ')"
                        INV_IMAGE_BYTES="$(printf '%s\n' "$limited" | sum_docker_sizes)"
                    fi
                fi
            else
                status=$?
                INV_DOCKER_AVAILABLE=false
                if [[ "$status" -eq 124 ]]; then
                    inventory_append_warning "docker image inventory timed out"
                else
                    inventory_append_warning "docker image inventory failed"
                fi
                INV_IMAGES=0
                INV_IMAGE_BYTES=0
            fi
            if [[ "$INV_DOCKER_AVAILABLE" == "true" ]]; then
                if run_docker_list "$outfile" ps -a --no-trunc --format '{{.ID}}|{{.Size}}'; then
                    if [[ -s "$outfile" ]]; then
                        total_lines="$(sed '/^$/d' "$outfile" | wc -l | tr -d ' ')"
                        if (( total_lines > DOCKER_MAX_ENTRIES )); then
                            INV_TRUNCATED=true
                        fi
                        limited="$(sed '/^$/d' "$outfile" | head -n "$DOCKER_MAX_ENTRIES")"
                        if [[ -n "$limited" ]]; then
                            INV_CONTAINERS="$(printf '%s\n' "$limited" | wc -l | tr -d ' ')"
                            INV_CONTAINER_BYTES="$(printf '%s\n' "$limited" | sum_docker_sizes)"
                        fi
                    fi
                else
                    status=$?
                    INV_DOCKER_AVAILABLE=false
                    if [[ "$status" -eq 124 ]]; then
                        inventory_append_warning "docker container inventory timed out"
                    else
                        inventory_append_warning "docker container inventory failed"
                    fi
                    INV_IMAGES=0
                    INV_IMAGE_BYTES=0
                    INV_CONTAINERS=0
                    INV_CONTAINER_BYTES=0
                fi
            fi
            rm -f -- "$outfile"
            INV_TMP_FILE=""
        else
            INV_DOCKER_AVAILABLE=false
            inventory_append_warning "docker inventory unavailable"
        fi
    else
        INV_DOCKER_AVAILABLE=false
        if [[ "$info_status" -eq 124 ]]; then
            inventory_append_warning "docker unavailable (info timed out)"
        else
            inventory_append_warning "docker unavailable"
        fi
    fi
    if [[ -d "$DOCKER_LOG_DIR" && -r "$DOCKER_LOG_DIR" ]]; then
        INV_LOGS_AVAILABLE=true
        raw_logs="$(find "$DOCKER_LOG_DIR" -maxdepth 2 -type f -name '*-json.log' -print 2>/dev/null | head -n $((DOCKER_MAX_ENTRIES + 1)) || true)"
        if [[ -n "$raw_logs" ]]; then
            total_lines="$(printf '%s\n' "$raw_logs" | sed '/^$/d' | wc -l | tr -d ' ')"
            if (( total_lines > DOCKER_MAX_ENTRIES )); then
                INV_TRUNCATED=true
            fi
            INV_LOG_BYTES="$(printf '%s\n' "$raw_logs" | sed '/^$/d' | head -n "$DOCKER_MAX_ENTRIES" | while IFS= read -r logfile; do stat -c %s "$logfile" 2>/dev/null || echo 0; done | awk '{ total += $1 } END { printf "%.0f", total }')"
        fi
    else
        INV_LOGS_AVAILABLE=false
        inventory_append_warning "container log inventory unavailable"
    fi
    if [[ "$INV_TRUNCATED" == "true" && -z "$INV_WARNING" ]]; then
        INV_WARNING="inventory output truncated"
    fi
}

if [[ "$DO_INVENTORY" -eq 1 ]]; then
    collect_docker_inventory
fi

if [[ "$APPLY" -eq 1 ]]; then
    if [[ "$removed" -eq 0 ]]; then
        actions+=("nothing to remove")
    fi
fi

free_bytes="$(df -Pk "$REPO_DIR" 2>/dev/null | awk 'NR == 2 && $4 ~ /^[0-9]+$/ { printf "%.0f", $4 * 1024 }')"
[[ -n "$free_bytes" ]] || free_bytes=-1
free_inodes="$(df -Pi "$REPO_DIR" 2>/dev/null | awk 'NR == 2 && $4 ~ /^[0-9]+$/ { print $4 }')"
[[ -n "$free_inodes" ]] || free_inodes=-1

bool_json() {
    if [[ "$1" == "true" ]]; then printf 'true'; else printf 'false'; fi
}

if [[ "$JSON" -eq 1 ]]; then
    printf '{"apply":%s,"removed":%s,"freedBytes":%s,"freeBytes":%s,"freeInodes":%s,"actions":[' "$APPLY" "$removed" "$freed" "$free_bytes" "$free_inodes"
    first=1
    for action in "${actions[@]+"${actions[@]}"}"; do
        [[ "$first" -eq 1 ]] || printf ','
        first=0
        printf '"%s"' "$(printf '%s' "$action" | sed 's/"/\\"/g')"
    done
    printf ']'
    if [[ "$DO_INVENTORY" -eq 1 ]]; then
        printf ',"inventory":{"dockerAvailable":%s,"imageCount":%s,"imageBytes":%s,"containerCount":%s,"containerBytes":%s,"logBytes":%s,"logsAvailable":%s,"truncated":%s' \
            "$(bool_json "$INV_DOCKER_AVAILABLE")" "$INV_IMAGES" "$INV_IMAGE_BYTES" \
            "$INV_CONTAINERS" "$INV_CONTAINER_BYTES" "$INV_LOG_BYTES" \
            "$(bool_json "$INV_LOGS_AVAILABLE")" "$(bool_json "$INV_TRUNCATED")"
        if [[ -n "$INV_WARNING" ]]; then
            printf ',"warning":"%s"' "$(printf '%s' "$INV_WARNING" | sed 's/"/\\"/g')"
        fi
        printf '}'
    fi
    printf '}\n'
else
    echo "repo=$REPO_DIR apply=$APPLY retentionHours=$RETENTION_HOURS removed=$removed freedBytes=$freed"
    for action in "${actions[@]+"${actions[@]}"}"; do
        echo "  $action"
    done
    if [[ "$APPLY" -eq 1 || "$DO_INVENTORY" -eq 1 ]]; then
        echo "freeBytes=$free_bytes freeInodes=$free_inodes"
    fi
    if [[ "$DO_INVENTORY" -eq 1 ]]; then
        echo "inventory dockerAvailable=$INV_DOCKER_AVAILABLE images=$INV_IMAGES imageBytes=$INV_IMAGE_BYTES containers=$INV_CONTAINERS containerBytes=$INV_CONTAINER_BYTES logBytes=$INV_LOG_BYTES logsAvailable=$INV_LOGS_AVAILABLE truncated=$INV_TRUNCATED warning=$INV_WARNING"
    fi
fi
