-- Rollback: 080_ticket_traceability_waiver.sql
DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code = 'TICKET_TRACEABILITY_WAIVE'
);

DELETE FROM permissions WHERE code = 'TICKET_TRACEABILITY_WAIVE';
