const PoolLeaseService = require('../services/PoolLeaseService');

/**
 * fg-155: authenticate a short-lived pool lease token for the worker's own
 * lease/bootstrap endpoints. The token is bound server-side to one
 * lease/project/ticket/role; the client cannot assert another scope.
 */
async function leaseAuth(req, res, next) {
  const rawToken = req.headers['x-api-key'];
  if (!rawToken) {
    return res.status(401).json({
      success: false,
      error: { code: 'LEASE_TOKEN_MISSING', message: 'Missing pool lease token' },
    });
  }
  try {
    const result = await PoolLeaseService.authenticateToken(rawToken);
    if (result.status === 'invalid') {
      return res.status(401).json({
        success: false,
        error: { code: 'LEASE_TOKEN_INVALID', message: 'Invalid pool lease token' },
      });
    }
    if (result.status === 'expired') {
      return res.status(401).json({
        success: false,
        error: {
          code: result.code || 'LEASE_TOKEN_EXPIRED',
          message: 'Pool lease token or lease has expired',
        },
      });
    }
    if (result.status === 'revoked') {
      return res.status(401).json({
        success: false,
        error: {
          code: result.code || 'LEASE_TOKEN_REVOKED',
          message: 'Pool lease token has been revoked',
        },
      });
    }
    if (result.status === 'killed') {
      return res.status(403).json({
        success: false,
        error: {
          code: result.code || 'LEASE_POLICY_DENIED',
          message: 'Pool lease is blocked by current project policy',
        },
      });
    }
    if (result.status !== 'ok') {
      return res.status(401).json({
        success: false,
        error: { code: 'LEASE_TOKEN_INVALID', message: 'Invalid pool lease token' },
      });
    }
    const runtimeHeader = req.headers['x-agent-runtime'];
    if (runtimeHeader != null && runtimeHeader !== ''
        && String(runtimeHeader) !== String(result.runtime.id)) {
      return res.status(401).json({
        success: false,
        error: { code: 'LEASE_RUNTIME_MISMATCH', message: 'Lease token is bound to another runtime' },
      });
    }
    req.poolLease = result.lease;
    req.poolLeaseRuntime = result.runtime;
    req.poolLeaseNode = result.node;
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = { leaseAuth };
