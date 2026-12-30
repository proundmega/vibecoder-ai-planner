const { ValidationError } = require('../errors/HttpError');

/**
 * fg-40: pure dependency graph helpers for intra-ticket work plans.
 *
 * The graph is bounded, deterministic and side-effect free so the orchestrator
 * and integration service can share one ordering/readiness definition.
 */

const MAX_TASKS = 32;
const MAX_DEPENDENCIES = 16;
const TERMINAL_TASK_STATUSES = Object.freeze([
  'completed',
  'failed',
  'cancelled',
  'dead_letter',
]);
const BLOCKING_TASK_STATUSES = Object.freeze([
  'failed',
  'cancelled',
  'dead_letter',
]);

function compareTasks(a, b) {
  const priority = Number(a.priority || 0) - Number(b.priority || 0);
  if (priority !== 0) return priority;
  const position = Number(a.position || 0) - Number(b.position || 0);
  if (position !== 0) return position;
  return String(a.taskKey ?? a.task_key ?? '').localeCompare(
    String(b.taskKey ?? b.task_key ?? '')
  );
}

function normalizeTask(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError(`task ${index} must be an object`);
  }
  const key = String(raw.taskKey ?? raw.key ?? raw.task_key ?? '').trim();
  const dependsOn = Array.isArray(raw.dependsOn ?? raw.depends_on)
    ? Array.from(new Set((raw.dependsOn ?? raw.depends_on).map((dep) => String(dep).trim())))
    : [];
  return {
    ...raw,
    taskKey: key,
    dependsOn,
    priority: Number.isInteger(Number(raw.priority)) ? Number(raw.priority) : 0,
    position: Number.isInteger(Number(raw.position)) ? Number(raw.position) : index,
  };
}

/**
 * Topological order with deterministic (priority, position, task_key)
 * tie-breaking among all currently ready nodes.
 */
function topologicalOrder(tasks) {
  const list = (Array.isArray(tasks) ? tasks : []).map(normalizeTask);
  if (list.length > MAX_TASKS) {
    throw new ValidationError(`plan exceeds the maximum of ${MAX_TASKS} tasks`);
  }
  const byKey = new Map();
  for (const task of list) {
    if (!task.taskKey) throw new ValidationError('task key is required');
    if (byKey.has(task.taskKey)) {
      throw new ValidationError(`duplicate task key: ${task.taskKey}`);
    }
    byKey.set(task.taskKey, task);
  }
  for (const task of list) {
    if (task.dependsOn.length > MAX_DEPENDENCIES) {
      throw new ValidationError(
        `task ${task.taskKey} exceeds the maximum of ${MAX_DEPENDENCIES} dependencies`
      );
    }
    if (new Set(task.dependsOn).size !== task.dependsOn.length) {
      throw new ValidationError(`task ${task.taskKey} has duplicate dependencies`);
    }
    for (const dep of task.dependsOn) {
      if (dep === task.taskKey) {
        throw new ValidationError(`task ${task.taskKey} cannot depend on itself`);
      }
      if (!byKey.has(dep)) {
        throw new ValidationError(
          `task ${task.taskKey} depends on missing task ${dep}`
        );
      }
    }
  }

  const remaining = new Map();
  const dependents = new Map();
  for (const task of list) {
    remaining.set(task.taskKey, task.dependsOn.length);
    dependents.set(task.taskKey, []);
  }
  for (const task of list) {
    for (const dep of task.dependsOn) {
      dependents.get(dep).push(task.taskKey);
    }
  }

  const ready = list
    .filter((task) => remaining.get(task.taskKey) === 0)
    .sort(compareTasks);
  const order = [];
  while (ready.length > 0) {
    const task = ready.shift();
    order.push(byKey.get(task.taskKey));
    for (const childKey of dependents.get(task.taskKey)) {
      const next = remaining.get(childKey) - 1;
      remaining.set(childKey, next);
      if (next === 0) {
        ready.push(byKey.get(childKey));
        ready.sort(compareTasks);
      }
    }
  }
  if (order.length !== list.length) {
    const cyclic = list
      .filter((task) => remaining.get(task.taskKey) > 0)
      .map((task) => task.taskKey)
      .sort();
    throw new ValidationError(
      `work plan contains a dependency cycle involving: ${cyclic.join(', ')}`
    );
  }
  return order;
}

function validateGraph(tasks) {
  const order = topologicalOrder(tasks);
  return {
    order,
    taskKeys: order.map((task) => task.taskKey),
    edges: order.reduce((sum, task) => sum + task.dependsOn.length, 0),
  };
}

/**
 * A task is ready when every dependency completed and no dependency is in a
 * failed/cancelled/dead-letter state. Failed dependencies block dependents;
 * siblings without a dependency on the failure stay runnable.
 */
function readyTasks(tasks, { statusOf = null } = {}) {
  const list = (Array.isArray(tasks) ? tasks : []).map(normalizeTask);
  const byKey = new Map(list.map((task) => [task.taskKey, task]));
  const statusFor = (task) => (
    typeof statusOf === 'function'
      ? statusOf(task)
      : (task.status || 'pending')
  );
  return list
    .filter((task) => {
      const status = statusFor(task);
      if (status !== 'pending' && status !== 'ready') return false;
      for (const dep of task.dependsOn) {
        const depStatus = statusFor(byKey.get(dep));
        if (depStatus !== 'completed') return false;
      }
      return true;
    })
    .sort(compareTasks);
}

function blockedByFailure(tasks) {
  const list = (Array.isArray(tasks) ? tasks : []).map(normalizeTask);
  const byKey = new Map(list.map((task) => [task.taskKey, task]));
  const failed = new Set();
  for (const task of list) {
    if (BLOCKING_TASK_STATUSES.includes(task.status)) failed.add(task.taskKey);
  }
  // Propagate through transitive dependents until the set is stable.
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of list) {
      if (failed.has(task.taskKey)) continue;
      if (TERMINAL_TASK_STATUSES.includes(task.status)) continue;
      if (task.dependsOn.some((dep) => failed.has(dep) || (
        byKey.get(dep) && BLOCKING_TASK_STATUSES.includes(byKey.get(dep).status)
      ))) {
        failed.add(task.taskKey);
        changed = true;
      }
    }
  }
  const blocked = [];
  for (const task of list) {
    if (BLOCKING_TASK_STATUSES.includes(task.status)) continue;
    if (TERMINAL_TASK_STATUSES.includes(task.status)) continue;
    if (task.status === 'blocked' && !task.dependsOn.some((dep) => failed.has(dep))) continue;
    const blockers = task.dependsOn.filter((dep) => failed.has(dep)
      || (byKey.get(dep) && BLOCKING_TASK_STATUSES.includes(byKey.get(dep).status)));
    if (blockers.length > 0) {
      blocked.push({ taskKey: task.taskKey, blockers: blockers.sort() });
    }
  }
  return blocked;
}

function dependentTasks(tasks, completedKey) {
  const list = (Array.isArray(tasks) ? tasks : []).map(normalizeTask);
  const byKey = new Map(list.map((task) => [task.taskKey, task]));
  const visited = new Set();
  const queue = [completedKey];
  while (queue.length > 0) {
    const key = queue.shift();
    for (const task of list) {
      if (task.dependsOn.includes(key) && !visited.has(task.taskKey)) {
        visited.add(task.taskKey);
        queue.push(task.taskKey);
        if (!byKey.has(task.taskKey)) continue;
      }
    }
  }
  return Array.from(visited).sort();
}

module.exports = {
  MAX_TASKS,
  MAX_DEPENDENCIES,
  TERMINAL_TASK_STATUSES,
  BLOCKING_TASK_STATUSES,
  compareTasks,
  normalizeTask,
  topologicalOrder,
  validateGraph,
  readyTasks,
  blockedByFailure,
  dependentTasks,
};
