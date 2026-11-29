const {
  FixNoProgressService,
} = require('../services/FixNoProgressService');

const TICKET_ID = 42;
const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111';
const PREVIOUS_ATTEMPT_ID = '22222222-2222-4222-8222-222222222222';
const REQUEST_ID = '33333333-3333-4333-8333-333333333333';
const SHA = 'a'.repeat(40);
const NEXT_SHA = 'b'.repeat(40);

function fakeClient({ previous = null, findings = [] } = {}) {
  return {
    query: jest.fn(async (sql) => {
      if (sql.includes('FROM ticket_fix_requests')) {
        return { rows: previous ? [previous] : [] };
      }
      if (sql.includes('FROM ticket_review_findings')) {
        return { rows: findings };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    }),
  };
}

function previousRequest(overrides = {}) {
  return {
    id: REQUEST_ID,
    attempt_id: PREVIOUS_ATTEMPT_ID,
    reviewed_sha: SHA,
    ...overrides,
  };
}

function finding(attemptId, key) {
  return { attempt_id: attemptId, finding_key: key };
}

describe('FixNoProgressService (fg-32d1b)', () => {
  describe('failureNoProgress', () => {
    const service = new FixNoProgressService();

    it('escalates a moved remote immediately', () => {
      expect(service.failureNoProgress({
        error: 'fix run failed: remote_head_moved: feat/x is at abc',
      })).toBe('remote_head_moved');
    });

    it('escalates an empty diff as no new commit', () => {
      expect(service.failureNoProgress({
        error: 'fix run failed: Nothing to publish: the workspace has no changes',
      })).toBe('no_new_commit');
    });

    it('escalates the same verification failure twice', () => {
      const reason = 'fix run failed: verification failed: command npm test '
        + 'exited 1 digest=0123456789abcdef';
      expect(service.failureNoProgress({
        error: reason,
        previousError: reason,
      })).toBe('verification_unchanged');
    });

    it('requeues a different verification failure', () => {
      expect(service.failureNoProgress({
        error: 'fix run failed: verification failed: command npm test '
          + 'exited 1 digest=ffffffffffffffff',
        previousError: 'fix run failed: verification failed: command npm test '
          + 'exited 1 digest=0123456789abcdef',
      })).toBeNull();
    });

    it('does not misclassify a verification failure as a publish outcome', () => {
      const reason = 'fix run failed: verification failed: command cmd=abc '
        + 'exited 1 digest=1111111111111111';
      expect(service.failureNoProgress({
        error: `${reason}; output mentioned remote_head_moved and nothing to publish`,
      })).toBeNull();
      expect(service.failureNoProgress({
        error: reason,
        previousError: reason,
      })).toBe('verification_unchanged');
    });

    it('does not treat an identical non-verification failure as no progress', () => {
      expect(service.failureNoProgress({
        error: 'fix run failed: backend down',
        previousError: 'fix run failed: backend down',
      })).toBeNull();
    });

    it('ignores missing reasons', () => {
      expect(service.failureNoProgress({})).toBeNull();
      expect(service.failureNoProgress({ error: '   ' })).toBeNull();
    });
  });

  describe('reviewerNoProgress', () => {
    it('returns null without a previous completed request', async () => {
      const db = fakeClient();
      expect(await new FixNoProgressService().reviewerNoProgress(
        db, TICKET_ID, { id: ATTEMPT_ID, reviewedSha: NEXT_SHA }
      )).toBeNull();
    });

    it('detects a re-review at the fixer base SHA', async () => {
      const db = fakeClient({ previous: previousRequest() });
      expect(await new FixNoProgressService().reviewerNoProgress(
        db, TICKET_ID, { id: ATTEMPT_ID, reviewedSha: SHA }
      )).toEqual({ detail: 'no_new_commit', previousRequestId: REQUEST_ID });
    });

    it('detects the same non-empty critical finding set', async () => {
      const db = fakeClient({
        previous: previousRequest(),
        findings: [
          finding(PREVIOUS_ATTEMPT_ID, 'scope-guard'),
          finding(PREVIOUS_ATTEMPT_ID, 'missing-test'),
          finding(ATTEMPT_ID, 'missing-test'),
          finding(ATTEMPT_ID, 'scope-guard'),
        ],
      });
      expect(await new FixNoProgressService().reviewerNoProgress(
        db, TICKET_ID, { id: ATTEMPT_ID, reviewedSha: NEXT_SHA }
      )).toEqual({
        detail: 'repeated_critical_findings',
        previousRequestId: REQUEST_ID,
      });
    });

    it('allows progress when the critical set changed', async () => {
      const db = fakeClient({
        previous: previousRequest(),
        findings: [
          finding(PREVIOUS_ATTEMPT_ID, 'scope-guard'),
          finding(ATTEMPT_ID, 'scope-guard'),
          finding(ATTEMPT_ID, 'new-critical'),
        ],
      });
      expect(await new FixNoProgressService().reviewerNoProgress(
        db, TICKET_ID, { id: ATTEMPT_ID, reviewedSha: NEXT_SHA }
      )).toBeNull();
    });

    it('does not escalate when the new review has no critical findings', async () => {
      const db = fakeClient({
        previous: previousRequest(),
        findings: [finding(PREVIOUS_ATTEMPT_ID, 'scope-guard')],
      });
      expect(await new FixNoProgressService().reviewerNoProgress(
        db, TICKET_ID, { id: ATTEMPT_ID, reviewedSha: NEXT_SHA }
      )).toBeNull();
    });

    it('cannot compare findings for a manual previous request', async () => {
      const db = fakeClient({
        previous: previousRequest({ attempt_id: null }),
      });
      expect(await new FixNoProgressService().reviewerNoProgress(
        db, TICKET_ID, { id: ATTEMPT_ID, reviewedSha: NEXT_SHA }
      )).toBeNull();
    });
  });
});
