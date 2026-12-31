const specs = require('../api/openapi-spec');

describe('fg-173 OpenAPI WorkApproval contract', () => {
  test('documents the bounded WorkApproval schema and approvals response', () => {
    const schema = specs.components.schemas.WorkApproval;
    expect(schema).toBeDefined();
    expect(Object.keys(schema.properties).sort()).toEqual([
      'actor_id', 'attempt', 'checksum', 'created_at', 'decision', 'head_sha',
      'id', 'plan_id', 'plan_version', 'project_id', 'reason', 'scope_type',
      'task_id', 'ticket_id',
    ]);
    expect(schema.required).toEqual([
      'id', 'ticket_id', 'scope_type', 'decision', 'actor_id', 'checksum',
    ]);
    expect(schema.properties.scope_type.enum).toEqual(['plan', 'task', 'integration']);
    expect(schema.properties.decision.enum).toEqual(['approve', 'reject']);

    const route = specs.paths['/tickets/{ticketId}/work/approvals'].get;
    const dataSchema = route.responses['200'].content['application/json']
      .schema.properties.data;
    expect(dataSchema.type).toBe('array');
    expect(dataSchema.items.$ref).toBe('#/components/schemas/WorkApproval');
  });
});
