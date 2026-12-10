-- Migration: 080_ticket_traceability_waiver.sql
-- fg-51 FR8: scoped traceability waivers are a separate capability from the
-- fg-45 readiness override.

INSERT INTO permissions (code, description) VALUES
  ('TICKET_TRACEABILITY_WAIVE', 'Waive named requirement traceability gaps')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r, permissions p
WHERE r.name IN ('project_admin', 'super_admin')
  AND p.code = 'TICKET_TRACEABILITY_WAIVE'
ON CONFLICT DO NOTHING;
