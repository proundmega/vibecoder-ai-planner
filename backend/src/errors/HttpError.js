class AppError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
    
    Error.captureStackTrace(this, this.constructor);
  }
}

class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, 404, 'NOT_FOUND');
  }
}

class ValidationError extends AppError {
  constructor(message = 'Validation failed', details = []) {
    super(message, 400, 'VALIDATION_ERROR');
    this.details = details;
  }
}

class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(message, 403, 'FORBIDDEN');
  }
}

class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

class ConflictError extends AppError {
  constructor(message = 'Resource conflict') {
    super(message, 409, 'CONFLICT');
  }
}

/**
 * fg-36b: the provider refused to update the review branch because the base
 * and head conflict. The route returns a structured `state=conflict` instead
 * of a generic 409.
 */
class ReviewConflictError extends ConflictError {
  constructor(message = 'The review branch has conflicts') {
    super(message);
    this.code = 'REVIEW_CONFLICT';
  }
}

/**
 * fg-36b: the provider update failed for a reason that is not a conflict
 * (rate limit, 5xx, a head that moved, an update the provider refuses). It is
 * a 502 so a rate-limited update is never reported as a conflict.
 */
class ReviewUpdateError extends AppError {
  constructor(message = 'The review branch could not be updated', {
    retryable = false,
    providerStatus = null,
  } = {}) {
    super(message, 502, 'REVIEW_UPDATE_FAILED');
    this.retryable = retryable;
    // `details` is the only field the error handler serializes; a client must
    // be able to see whether the update is worth retrying.
    this.details = { retryable, providerStatus };
  }
}

/**
 * fg-36c: a merge request was refused by policy, checks, mergeability or the
 * provider's mergeability verdict. 409 because the request conflicts with the
 * current review state; `details` carries the evidence (`state`, checks,
 * missing/failing names, queue entry).
 */
class MergeBlockedError extends ConflictError {
  constructor(message = 'The review cannot be merged', details = {}) {
    super(message);
    this.code = 'MERGE_BLOCKED';
    this.details = details;
  }
}

/**
 * fg-36c: the reviewed head moved before the merge. Never merge a commit the
 * caller did not pin (and, for an agent, did not review).
 */
class MergeHeadMovedError extends ConflictError {
  constructor(message = 'The review head moved; refresh and retry', details = {}) {
    super(message);
    this.code = 'MERGE_HEAD_MOVED';
    this.details = details;
  }
}

/**
 * fg-36c: an active entry exists for another head (or another queue action is
 * in progress). The row is returned so the caller can poll instead of racing.
 */
class MergeQueueBusyError extends ConflictError {
  constructor(message = 'A merge is already queued for this review', details = {}) {
    super(message);
    this.code = 'MERGE_QUEUE_BUSY';
    this.details = details;
  }
}

/**
 * fg-36c: the provider merge failed for a reason that is not a policy/check
 * verdict (rate limit, 5xx, timeout). 502 so it is not misreported as a
 * conflict; `retryable` tells the caller whether another attempt is useful.
 */
class MergeError extends AppError {
  constructor(message = 'The review could not be merged', {
    retryable = false,
    providerStatus = null,
    checks = null,
  } = {}) {
    super(message, 502, 'MERGE_FAILED');
    this.retryable = retryable;
    this.details = {
      retryable,
      providerStatus,
      ...(checks ? { checks } : {}),
    };
  }
}

/**
 * fg-51: requirement traceability has non-waived missing/partial rows or a
 * stale snapshot. 409 because the reviewed evidence no longer matches the
 * transition/merge request.
 */
class TraceabilityGateError extends ConflictError {
  constructor(message = 'Requirement traceability has unresolved gaps', details = {}) {
    super(message);
    this.code = 'TRACEABILITY_GATE_BLOCKED';
    this.details = details;
  }
}

class DependencyConflictError extends ConflictError {
  constructor(message = 'Dependencies are not done', details = null) {
    super(message);
    this.code = 'DEPENDENCIES_NOT_DONE';
    this.details = details;
  }
}

/**
 * fg-45: a ticket is not ready for execution. 409 because the ticket state
 * conflicts with the requested transition. `details.issues` is machine-readable
 * and `result` carries the internal context for the post-transaction audit row.
 */
class ReadinessError extends AppError {
  constructor(result = {}, message = 'Ticket is not ready') {
    super(message, 409, 'READINESS_FAILED');
    this.result = result;
    this.details = {
      issues: Array.isArray(result.issues) ? result.issues : [],
      waivedCodes: Array.isArray(result.waivedCodes) ? result.waivedCodes : [],
    };
  }
}

/**
 * FLOW-2: review -> done requires an approved plan, an approved approval
 * request, or an active audited readiness override.
 */
class CompletionApprovalRequiredError extends ConflictError {
  constructor(details = {}, message = 'Ticket completion requires an approved plan, an approved approval request, or an active readiness override') {
    super(message);
    this.code = 'COMPLETION_APPROVAL_REQUIRED';
    this.details = details;
  }
}

/**
 * fg-45: `planning_status=completed` is service-owned. The planning status
 * route rejects direct completion and any move out of the completed state.
 */
class PlanningStatusError extends ConflictError {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class RateLimitError extends AppError {
  constructor(message = 'Too many requests') {
    super(message, 429, 'RATE_LIMITED');
  }
}

class ServiceUnavailableError extends AppError {
  constructor(message = 'Service unavailable') {
    super(message, 503, 'SERVICE_UNAVAILABLE');
  }
}

class UtilityError extends AppError {
  constructor(message = 'Utility error', statusCode = 500) {
    super(message, statusCode, 'UTILITY_ERROR');
  }
}

/**
 * Stored data violates an invariant the request cannot fix, for example a
 * JSONB column that must hold an array. 500 (not 400) because the request was
 * valid; the persisted row is not.
 */
class DataIntegrityError extends AppError {
  constructor(message = 'Stored data is invalid') {
    super(message, 500, 'DATA_INTEGRITY_ERROR');
  }
}

module.exports = {
  AppError,
  NotFoundError,
  ValidationError,
  ForbiddenError,
  UnauthorizedError,
  ConflictError,
  ReviewConflictError,
  ReviewUpdateError,
  MergeBlockedError,
  MergeHeadMovedError,
  MergeQueueBusyError,
  MergeError,
  TraceabilityGateError,
  DependencyConflictError,
  ReadinessError,
  PlanningStatusError,
  CompletionApprovalRequiredError,
  RateLimitError,
  ServiceUnavailableError,
  UtilityError,
  DataIntegrityError,
};
