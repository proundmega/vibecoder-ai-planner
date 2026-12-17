const { JenkinsClient, normalizeStatus, validateJobPath } = require('../services/JenkinsClient');

function reply(status, body = '', headers = {}) {
  const values = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key.toLowerCase(),
      Array.isArray(value) ? value.map(String) : String(value),
    ])
  );
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name) => {
        const value = values[String(name).toLowerCase()];
        if (value == null) return null;
        return Array.isArray(value) ? value.join(', ') : value;
      },
      getSetCookie: () => {
        const value = values['set-cookie'];
        if (value == null) return [];
        return Array.isArray(value) ? value : [value];
      },
    },
    body: null,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function hangingBodyReply(status = 200, headers = {}) {
  const response = reply(status, '', headers);
  const reader = {
    read: jest.fn(() => new Promise(() => {})),
    cancel: jest.fn().mockResolvedValue(undefined),
    releaseLock: jest.fn(),
  };
  response.body = { getReader: () => reader };
  return { response, reader };
}

function client(fetchImpl, options = {}) {
  return new JenkinsClient({
    fetchImpl,
    assertSafeUrl: async (value) => String(value).replace(/\/+$/, ''),
    timeoutMs: 1000,
    ...options,
  });
}

describe('JenkinsClient (fg-140 FR2/NFR2)', () => {
  const config = {
    baseUrl: 'https://jenkins.example',
    username: 'ci-user',
    apiToken: 'super-secret-token',
  };

  test('FR2 validates job paths and rejects traversal segments', () => {
    expect(validateJobPath('folder/job-name')).toBe('folder/job-name');
    expect(() => validateJobPath('../job')).toThrow(/valid Jenkins job path/);
    expect(() => validateJobPath('folder//job')).toThrow(/valid Jenkins job path/);
    expect(() => validateJobPath('/job')).toThrow(/valid Jenkins job path/);
  });

  test('FR2 testConnection uses basic auth and verifies the default job', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(reply(200, { job: {} }))
      .mockResolvedValueOnce(reply(200, { name: 'job' }));
    const result = await client(fetchImpl).testConnection(config, { jobPath: 'folder/build' });

    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenNthCalledWith(1, 'https://jenkins.example/api/json', expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: `Basic ${Buffer.from('ci-user:super-secret-token').toString('base64')}`,
      }),
      redirect: 'manual',
    }));
    expect(fetchImpl.mock.calls[1][0]).toBe('https://jenkins.example/job/folder/job/build/api/json');
  });

  test('FR2/FNFR2 redirects and oversized responses fail closed', async () => {
    const redirect = client(jest.fn().mockResolvedValue(reply(302, '', { location: 'http://169.254.169.254/' })));
    await expect(redirect.testConnection(config)).rejects.toMatchObject({
      code: 'CI_REDIRECT_BLOCKED',
      statusCode: 502,
    });

    const huge = client(jest.fn().mockResolvedValue(reply(200, 'x'.repeat(2048))), {
      maxResponseBytes: 1024,
    });
    await expect(huge.testConnection(config)).rejects.toMatchObject({
      code: 'CI_RESPONSE_TOO_LARGE',
    });
  });

  test('FR2/NFR2 timeouts and authentication errors are bounded and redacted', async () => {
    const abortingFetch = jest.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const timeoutClient = client(abortingFetch);
    await expect(timeoutClient.request(config, '/api/json', { timeout: 20 })).rejects.toMatchObject({
      code: 'CI_TIMEOUT',
    });

    const auth = client(jest.fn().mockResolvedValue(reply(401, 'denied')));
    await expect(auth.request(config, '/api/json')).rejects.toMatchObject({
      code: 'CI_AUTH_FAILED',
      statusCode: 502,
    });
  });

  test('FR2 triggerBuild fetches a crumb, posts fixed parameters and returns the queue id', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(reply(200, { crumbRequestField: 'Jenkins-Crumb', crumb: 'crumb-1' }))
      .mockResolvedValueOnce(reply(201, '', { location: 'https://jenkins.example/queue/item/91/' }));
    const result = await client(fetchImpl).triggerBuild(config, 'folder/build', {
      TICKET_ID: '42',
      GIT_SHA: 'a'.repeat(40),
    });

    expect(result.queueId).toBe(91);
    const [postUrl, postOptions] = fetchImpl.mock.calls[1];
    expect(postUrl).toBe('https://jenkins.example/job/folder/job/build/buildWithParameters');
    expect(postOptions.method).toBe('POST');
    expect(postOptions.headers['Jenkins-Crumb']).toBe('crumb-1');
    expect(postOptions.body).toBe('TICKET_ID=42&GIT_SHA=' + 'a'.repeat(40));
  });

  test('FR2 triggerBuild preserves the Jenkins crumb session cookie', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(reply(
        200,
        { crumbRequestField: 'Jenkins-Crumb', crumb: 'crumb-session' },
        { 'set-cookie': ['JSESSIONID=session-1; Path=/jenkins; HttpOnly'] }
      ))
      .mockResolvedValueOnce(reply(201, '', { location: '/queue/item/41/' }));
    const result = await client(fetchImpl).triggerBuild(config, 'build', {});
    expect(result.queueId).toBe(41);
    const headers = fetchImpl.mock.calls[1][1].headers;
    expect(headers['Jenkins-Crumb']).toBe('crumb-session');
    expect(headers.Cookie).toBe('JSESSIONID=session-1');
  });

  test('FR2 crumb failure retries once with a fresh crumb', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(reply(
        200,
        { crumbRequestField: 'Jenkins-Crumb', crumb: 'old' },
        { 'set-cookie': ['JSESSIONID=session-old; Path=/'] }
      ))
      .mockResolvedValueOnce(reply(403, 'crumb stale'))
      .mockResolvedValueOnce(reply(
        200,
        { crumbRequestField: 'Jenkins-Crumb', crumb: 'new' },
        { 'set-cookie': ['JSESSIONID=session-new; Path=/'] }
      ))
      .mockResolvedValueOnce(reply(201, '', { location: '/queue/item/12/' }));
    const result = await client(fetchImpl).triggerBuild(config, 'build', {});
    expect(result.queueId).toBe(12);
    expect(fetchImpl.mock.calls[1][1].headers.Cookie).toBe('JSESSIONID=session-old');
    expect(fetchImpl.mock.calls[3][1].headers['Jenkins-Crumb']).toBe('new');
    expect(fetchImpl.mock.calls[3][1].headers.Cookie).toBe('JSESSIONID=session-new');
  });

  test('FR2/NFR2 timeout remains active while reading the response body', async () => {
    const { response, reader } = hangingBodyReply();
    const jenkins = client(jest.fn().mockResolvedValue(response));
    const started = Date.now();
    await expect(jenkins.request(config, '/api/json', { timeout: 50 }))
      .rejects.toMatchObject({ code: 'CI_TIMEOUT', details: { timeoutMs: 50 } });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(reader.cancel).toHaveBeenCalled();

    const hangingCrumb = hangingBodyReply();
    const crumbJenkins = new JenkinsClient({
      fetchImpl: jest.fn().mockResolvedValue(hangingCrumb.response),
      assertSafeUrl: async value => value,
      timeoutMs: 50,
    });
    // Constructor clamps env/options to 1000ms, so shrink for the unit test.
    crumbJenkins.timeoutMs = 50;
    const crumbStarted = Date.now();
    await expect(crumbJenkins.getCrumb(config))
      .rejects.toMatchObject({ code: 'CI_TIMEOUT', details: { timeoutMs: 50 } });
    expect(Date.now() - crumbStarted).toBeLessThan(1000);
    expect(hangingCrumb.reader.cancel).toHaveBeenCalled();
  });

  test('FR2 queue and build status normalize correctly', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(reply(200, { executable: { number: 5, url: 'https://jenkins.example/job/build/5/' } }))
      .mockResolvedValueOnce(reply(200, { building: false, result: 'SUCCESS', url: 'https://jenkins.example/job/build/5/', timestamp: 1, duration: 2 }))
      .mockResolvedValueOnce(reply(200, { building: false, result: 'ABORTED' }))
      .mockResolvedValueOnce(reply(200, { cancelled: true }));
    const jenkins = client(fetchImpl);
    expect(await jenkins.getQueueItem(config, 9)).toMatchObject({ status: 'running', buildNumber: 5 });
    expect(await jenkins.getBuild(config, 'build', 5)).toMatchObject({ status: 'success', buildNumber: 5 });
    expect(await jenkins.getBuild(config, 'build', 6)).toMatchObject({ status: 'aborted' });
    expect(await jenkins.getQueueItem(config, 10)).toMatchObject({ status: 'aborted' });
    expect(normalizeStatus('SUCCESS', false)).toBe('success');
    expect(normalizeStatus('FAILURE', false)).toBe('failure');
    expect(normalizeStatus(null, true)).toBe('running');
  });

  test('FR5 console text honors the configured size cap', async () => {
    const jenkins = client(jest.fn().mockResolvedValue(reply(200, 'line1\nline2')), { maxLogBytes: 1024 });
    expect(await jenkins.getConsoleText(config, 'build', 3, { maxBytes: 1024 })).toBe('line1\nline2');

    const huge = client(jest.fn().mockResolvedValue(reply(200, 'x'.repeat(1500))), { maxLogBytes: 1024 });
    await expect(huge.getConsoleText(config, 'build', 3)).rejects.toMatchObject({
      code: 'CI_RESPONSE_TOO_LARGE',
    });
  });

  test('NFR2 validates base URLs through the safe URL helper', async () => {
    const assertSafeUrl = jest.fn().mockResolvedValue('https://safe.example');
    const jenkins = new JenkinsClient({ assertSafeUrl, fetchImpl: jest.fn(), allowPrivateHosts: false });
    await expect(jenkins.validateBaseUrl('http://169.254.169.254')).resolves.toBe('https://safe.example');
    expect(assertSafeUrl).toHaveBeenCalledWith('http://169.254.169.254', expect.objectContaining({
      allowPrivateHosts: false,
    }));
  });
});
