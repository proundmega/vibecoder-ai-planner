const {
  topologicalOrder,
  validateGraph,
  readyTasks,
  blockedByFailure,
  dependentTasks,
  MAX_TASKS,
} = require('../services/WorkGraphService');

function task(taskKey, overrides = {}) {
  return {
    taskKey,
    title: taskKey,
    role: 'builder',
    dependsOn: [],
    priority: 0,
    position: 0,
    status: 'pending',
    ...overrides,
  };
}

describe('fg-40 WorkGraphService', () => {
  test('FR2 topological order is deterministic by priority/position/taskKey', () => {
    const order = topologicalOrder([
      task('c', { priority: 1, position: 2 }),
      task('b', { priority: 0, position: 2 }),
      task('a', { priority: 0, position: 1 }),
      task('d', { dependsOn: ['a', 'c'], priority: 0, position: 0 }),
    ]);
    expect(order.map((item) => item.taskKey)).toEqual(['a', 'b', 'c', 'd']);
  });

  test('FR2 rejects cycles, self-dependency, duplicate keys and missing deps', () => {
    expect(() => topologicalOrder([
      task('a', { dependsOn: ['b'] }),
      task('b', { dependsOn: ['a'] }),
    ])).toThrow(/cycle/);
    expect(() => topologicalOrder([task('a', { dependsOn: ['a'] })])).toThrow(/itself/);
    expect(() => topologicalOrder([task('a'), task('a')])).toThrow(/duplicate/);
    expect(() => topologicalOrder([task('a', { dependsOn: ['missing'] })])).toThrow(/missing/);
    expect(() => validateGraph([task('a', { dependsOn: ['b'] }), task('b')])).not.toThrow();
  });

  test('FR2 bounds graph size and dependency fan-in', () => {
    const tooMany = Array.from({ length: MAX_TASKS + 1 }, (_, i) => task(`t${i}`));
    expect(() => topologicalOrder(tooMany)).toThrow(/maximum/);
    const deps = Array.from({ length: 17 }, (_, i) => `d${i}`);
    const tasks = deps.map((key) => task(key)).concat([task('x', { dependsOn: deps })]);
    expect(() => topologicalOrder(tasks)).toThrow(/dependencies/);
  });

  test('FR5 readyTasks returns pending tasks whose dependencies completed only', () => {
    const tasks = [
      task('a', { status: 'completed' }),
      task('b', { dependsOn: ['a'], status: 'pending' }),
      task('c', { status: 'running' }),
      task('d', { dependsOn: ['b'], status: 'pending' }),
    ];
    expect(readyTasks(tasks).map((item) => item.taskKey)).toEqual(['b']);
  });

  test('FR10 blockedByFailure blocks only dependents of failed/dead-letter tasks', () => {
    const blocked = blockedByFailure([
      task('a', { status: 'failed' }),
      task('b', { dependsOn: ['a'] }),
      task('c', { dependsOn: ['b'] }),
      task('d'),
    ]);
    expect(blocked.map((item) => item.taskKey)).toEqual(['b', 'c']);
    expect(blocked[0].blockers).toEqual(['a']);
  });

  test('FR10 dependentTasks returns transitive dependents', () => {
    const tasks = [
      task('a'),
      task('b', { dependsOn: ['a'] }),
      task('c', { dependsOn: ['b'] }),
      task('d'),
    ];
    expect(dependentTasks(tasks, 'a')).toEqual(['b', 'c']);
  });
});
