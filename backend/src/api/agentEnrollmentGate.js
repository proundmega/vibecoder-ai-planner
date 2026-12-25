/**
 * Shared transport gate for node enrollment/refresh. Enrollment is always
 * mounted; HTTPS is required outside loopback/tests unless the explicit
 * local/LAN opt-in is set.
 */
function isLoopback(ip) {
  if (!ip) return false;
  const normalized = ip.replace(/^::ffff:/, '');
  return normalized === '::1' || normalized === '127.0.0.1' || normalized.startsWith('127.');
}

function requireSecureTransport(req, res, next) {
  if (process.env.ALLOW_INSECURE_AGENT_ENROLLMENT === '1') return next();
  if (process.env.NODE_ENV === 'test' || process.env.INTEGRATION_TESTS === '1') return next();
  if (req.secure) return next();
  if (isLoopback(req.ip || req.socket?.remoteAddress)) return next();

  return res.status(403).json({
    success: false,
    error: {
      code: 'TLS_REQUIRED',
      message: 'Agent enrollment requires HTTPS (set ALLOW_INSECURE_AGENT_ENROLLMENT=1 for local testing)',
    },
  });
}

module.exports = { requireSecureTransport };
