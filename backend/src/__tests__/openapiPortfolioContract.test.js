const specs = require('../api/openapi-spec');
const generated = require('../api/openapi-generated.json');

describe('OpenAPI portfolio attention contract (fg-181)', () => {
  test('documents stream, attention state and saved view routes', () => {
    for (const route of [
      '/portfolio/attention/stream',
      '/portfolio/attention/state',
      '/portfolio/attention',
      '/portfolio/views',
      '/portfolio/views/{id}',
    ]) {
      expect(specs.paths[route]).toBeDefined();
      expect(generated.paths[route]).toBeDefined();
    }
    expect(specs.paths['/portfolio/attention/stream'].get.responses['200']).toBeDefined();
    expect(specs.paths['/portfolio/attention/stream'].get.responses['429']).toBeDefined();
    expect(specs.paths['/portfolio/attention/state'].put.requestBody).toBeDefined();
    expect(specs.paths['/portfolio/views'].put.requestBody).toBeDefined();
    expect(specs.paths['/portfolio/views/{id}'].delete).toBeDefined();
    expect(generated).toEqual(specs);
  });
});
