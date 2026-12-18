jest.mock('../providers/github', () => {
  const GitHubProvider = jest.fn();
  GitHubProvider.parseRepoUrl = jest.fn(url => ({ owner: 'owner', repo: 'repo', url }));
  GitHubProvider.validateRepoAccess = jest.fn().mockResolvedValue({
    accessible: true,
    defaultBranch: 'main',
    private: false,
    error: null,
  });
  GitHubProvider.validatePAT = jest.fn().mockResolvedValue({ valid: true });
  return { GitHubProvider };
});

const {
  PROVIDER_IDS,
  getCapabilities,
  normalizeProviderId,
  assertSafeBaseUrl,
  isPrivateHostname,
  createRegistry,
} = require('../providers/git/GitProvider');
const git = require('../providers/git');
const { GitHubProvider } = require('../providers/github');

describe('Git provider contract', () => {
  it('lists providers and their capabilities', () => {
    expect(PROVIDER_IDS).toEqual(['github', 'forgejo', 'gitea', 'gitlab', 'local']);
    expect(getCapabilities('github')).toMatchObject({
      supportsReviewRequests: true,
      supportsInstallations: true,
      supportsCommitChecks: true,
      supportsDeployments: true,
      reviewRequestName: 'pull request',
    });
    expect(getCapabilities('gitlab')).toMatchObject({
      supportsReviewRequests: true,
      supportsInstallations: false,
      supportsDeployments: true,
      reviewRequestName: 'merge request',
      requiresBaseUrl: true,
    });
    expect(getCapabilities('local')).toMatchObject({
      supportsReviewRequests: false,
      supportsInstallations: false,
      reviewRequestName: 'branch',
      requiresBaseUrl: false,
    });
    expect(getCapabilities('local').authModes).toEqual(['ssh', 'none']);
  });

  it('normalises ids and rejects unknown providers', () => {
    expect(normalizeProviderId(' GitHub ')).toBe('github');
    expect(() => getCapabilities('bitbucket')).toThrow('Unsupported Git provider');
    expect(() => normalizeProviderId('')).toThrow('Git provider is required');
  });

  describe('assertSafeBaseUrl', () => {
    const saved = process.env.ALLOW_PRIVATE_HOSTS;
    const publicLookup = jest.fn().mockResolvedValue([{ address: '203.0.113.10', family: 4 }]);
    const safeBaseUrl = (url, options = {}) => assertSafeBaseUrl(url, { lookup: publicLookup, ...options });

    beforeEach(() => {
      delete process.env.ALLOW_PRIVATE_HOSTS;
      publicLookup.mockClear();
    });

    afterEach(() => {
      if (saved === undefined) delete process.env.ALLOW_PRIVATE_HOSTS;
      else process.env.ALLOW_PRIVATE_HOSTS = saved;
    });

    it('normalises absolute URLs', async () => {
      await expect(safeBaseUrl(' https://git.example.com/gitea/ '))
        .resolves.toBe('https://git.example.com/gitea');
      await expect(safeBaseUrl('http://git.example.com')).resolves.toBe('http://git.example.com');
      await expect(safeBaseUrl('https://fcgit.example.com')).resolves.toBe('https://fcgit.example.com');
    });

    it.each([
      ['git.example.com', 'absolute URL'],
      ['ftp://git.example.com', 'http or https'],
      ['https://user:pass@git.example.com', 'must not embed credentials'],
      ['https://git.example.com?x=1', 'must not include a query or fragment'],
    ])('rejects %s', async (url, message) => {
      await expect(safeBaseUrl(url)).rejects.toThrow(message);
    });

    it.each([
      'http://127.0.0.1',
      'http://10.1.2.3',
      'http://172.20.0.5',
      'http://192.168.1.2',
      'http://[::1]',
      'http://localhost.',
      'http://foo.localhost.',
      'http://metadata.google.internal.',
      'http://[::ffff:127.0.0.1]',
      'http://[::ffff:169.254.169.254]',
      'http://[::ffff:a00:1]',
      'http://[::127.0.0.1]',
      'http://[::10.0.0.1]',
    ])('rejects private literal %s', async (url) => {
      await expect(safeBaseUrl(url)).rejects.toThrow('not allowed by the host policy');
    });

    it.each([
      ['http://127.0.0.1.nip.io', '127.0.0.1'],
      ['http://localtest.me', '127.0.0.1'],
      ['http://metadata.example.com', '169.254.169.254'],
      ['http://private.example.com', '10.0.0.1'],
      ['http://mapped.example.com', '0:0:0:0:0:ffff:7f00:1'],
      ['http://mapped-metadata.example.com', '0:0:0:0:0:ffff:a9fe:a9fe'],
      ['http://mapped-v4tail.example.com', '0:0:0:0:0:ffff:127.0.0.1'],
    ])('rejects %s when it resolves to %s', async (url, address) => {
      const lookup = jest.fn().mockResolvedValue([
        { address, family: address.includes(':') ? 6 : 4 },
      ]);
      await expect(assertSafeBaseUrl(url, { lookup }))
        .rejects.toThrow('not allowed by the host policy');
      expect(lookup).toHaveBeenCalled();
    });

    it('allows a public IPv6 address and detects expanded mapped literals', async () => {
      const lookup = jest.fn().mockResolvedValue([{ address: '2001:db8::1', family: 6 }]);

      await expect(assertSafeBaseUrl('https://ipv6.example.com', { lookup }))
        .resolves.toBe('https://ipv6.example.com');
      expect(isPrivateHostname('0:0:0:0:0:ffff:7f00:1')).toBe(true);
      expect(isPrivateHostname('0:0:0:0:0:ffff:a9fe:a9fe')).toBe(true);
      expect(isPrivateHostname('::7f00:1')).toBe(true);
      expect(isPrivateHostname('::a00:1')).toBe(true);
      expect(isPrivateHostname('2001:db8::1')).toBe(false);
    });

    it('fails closed when the host cannot be resolved', async () => {
      const lookup = jest.fn().mockRejectedValue(new Error('ENOTFOUND'));
      await expect(assertSafeBaseUrl('https://git.example.com', { lookup }))
        .rejects.toThrow('could not be resolved');

      lookup.mockResolvedValueOnce([]);
      await expect(assertSafeBaseUrl('https://empty.example.com', { lookup }))
        .rejects.toThrow('could not be resolved');
    });

    it('allows private hosts when the host policy enables them', async () => {
      process.env.ALLOW_PRIVATE_HOSTS = '1';
      const lookup = jest.fn();

      await expect(assertSafeBaseUrl('http://127.0.0.1:3000', { lookup }))
        .resolves.toBe('http://127.0.0.1:3000');
      expect(lookup).not.toHaveBeenCalled();
    });
  });

  describe('registry', () => {
    it('registers and resolves providers by id', () => {
      const registry = createRegistry();
      const provider = { id: 'local' };
      const factory = jest.fn(() => provider);

      registry.register('local', factory);

      expect(registry.has('LOCAL')).toBe(true);
      expect(registry.get(' local ', 'credential')).toBe(provider);
      expect(factory).toHaveBeenCalledWith('credential');
      expect(registry.list().find(entry => entry.id === 'local'))
        .toMatchObject({ registered: true, supportsReviewRequests: false });
    });

    it('rejects unknown or unregistered providers', () => {
      const registry = createRegistry();

      expect(() => registry.register('bitbucket', () => ({}))).toThrow('Unsupported Git provider');
      expect(() => registry.register('local', null)).toThrow('factory must be a function');
      expect(() => registry.get('github')).toThrow('not registered');
      expect(registry.has('github')).toBe(false);
      expect(registry.has(undefined)).toBe(false);
    });
  });
});

describe('Local provider', () => {
  it('registers and parses SSH URLs', () => {
    expect(git.registry.has('local')).toBe(true);
    const provider = git.registry.get('local', {
      credential: 'key',
      authMode: 'ssh',
    });

    expect(provider.id).toBe('local');
    expect(provider.capabilities.supportsReviewRequests).toBe(false);
    expect(provider.parseRepoUrl('ssh://git@git.example.com/group/repo.git'))
      .toMatchObject({ host: 'git.example.com', protocol: 'ssh' });
    expect(provider.parseRepoUrl('git@git.example.com:group/repo.git'))
      .toMatchObject({ host: 'git.example.com', protocol: 'ssh' });
    expect(provider.getCloneUrl('git@git.example.com:group/repo.git'))
      .toBe('git@git.example.com:group/repo.git');
  });

  it('rejects embedded passwords, filesystem paths and empty paths', () => {
    const provider = git.local.createProvider({ authMode: 'ssh' });

    expect(() => provider.parseRepoUrl(
      'ssh://git:secret@git.example.com/group/repo.git'))
      .toThrow('must not contain a password');
    expect(() => provider.parseRepoUrl(
      'user:secret@git.example.com:group/repo.git'))
      .toThrow('must not contain a password');
    expect(() => provider.parseRepoUrl(
      'ssh://user%3Apass@git.example.com/group/repo.git'))
      .toThrow('must not contain a password');
    expect(() => provider.parseRepoUrl(
      'user%3Apass@git.example.com:group/repo.git'))
      .toThrow('must not contain a password');
    expect(() => provider.parseRepoUrl('/srv/git/private-app.git'))
      .toThrow('require LOCAL_GIT_ROOT');
    expect(() => provider.parseRepoUrl('file:///srv/git/private-app.git'))
      .toThrow('require LOCAL_GIT_ROOT');
    expect(() => provider.parseRepoUrl('ssh://git@git.example.com/'))
      .toThrow('must include a repository path');
  });

  it('applies the private-host policy to SSH hosts', async () => {
    const saved = process.env.ALLOW_PRIVATE_HOSTS;
    const savedGit = process.env.GIT_ALLOW_PRIVATE_HOSTS;
    const publicLookup = jest.fn().mockResolvedValue([{ address: '203.0.113.10', family: 4 }]);
    const provider = git.local.createProvider({ authMode: 'ssh', lookup: publicLookup });
    try {
      delete process.env.ALLOW_PRIVATE_HOSTS;
      delete process.env.GIT_ALLOW_PRIVATE_HOSTS;
      for (const host of ['localhost', '127.0.0.1', '10.1.2.3', '[::1]']) {
        await expect(provider.validateRepoAccess(
          `ssh://git@${host}/group/repo.git`, 'key'))
          .resolves.toMatchObject({ accessible: false });
      }
      await expect(provider.validateRepoAccess(
        'ssh://git@git.example.com/group/repo.git', 'key'))
        .resolves.toMatchObject({ accessible: true });

      process.env.ALLOW_PRIVATE_HOSTS = '1';
      await expect(provider.validateRepoAccess(
        'ssh://git@127.0.0.1/group/repo.git', 'key'))
        .resolves.toMatchObject({ accessible: true });

      delete process.env.ALLOW_PRIVATE_HOSTS;
      process.env.GIT_ALLOW_PRIVATE_HOSTS = '1';
      await expect(provider.validateRepoAccess(
        'ssh://git@127.0.0.1/group/repo.git', 'key'))
        .resolves.toMatchObject({ accessible: true });
    } finally {
      if (saved === undefined) delete process.env.ALLOW_PRIVATE_HOSTS;
      else process.env.ALLOW_PRIVATE_HOSTS = saved;
      if (savedGit === undefined) delete process.env.GIT_ALLOW_PRIVATE_HOSTS;
      else process.env.GIT_ALLOW_PRIVATE_HOSTS = savedGit;
    }
  });

  it('rejects a public name that resolves to a private address', async () => {
    const privateLookup = jest.fn().mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    const provider = git.local.createProvider({ authMode: 'ssh', lookup: privateLookup });

    await expect(provider.validateRepoAccess(
      'ssh://git@127.0.0.1.sslip.io/group/repo.git', 'key'))
      .resolves.toMatchObject({
        accessible: false,
        error: 'SSH host is not allowed by the host policy',
      });
    expect(privateLookup).toHaveBeenCalledWith(
      '127.0.0.1.sslip.io', { all: true, verbatim: true });
  });

  it('fails closed when the SSH host cannot be resolved', async () => {
    const failingLookup = jest.fn().mockRejectedValue(new Error('ENOTFOUND'));
    const provider = git.local.createProvider({ authMode: 'ssh', lookup: failingLookup });

    await expect(provider.validateRepoAccess(
      'ssh://git@unresolvable.example.com/group/repo.git', 'key'))
      .resolves.toMatchObject({
        accessible: false,
        error: 'SSH host could not be resolved',
      });
  });

  it('requires an SSH key and has no review API', async () => {
    const publicLookup = jest.fn().mockResolvedValue([{ address: '203.0.113.10', family: 4 }]);
    const provider = git.local.createProvider({ authMode: 'ssh', lookup: publicLookup });

    await expect(provider.validateRepoAccess('ssh://git@git.example.com/group/repo.git'))
      .resolves.toMatchObject({ accessible: false });
    await expect(provider.validateRepoAccess(
      'ssh://git@git.example.com/group/repo.git', 'private-key'))
      .resolves.toMatchObject({ accessible: true });
    expect(() => provider.parseRepoUrl('https://git.example.com/group/repo'))
      .toThrow('must use an SSH URL');
    await expect(provider.createReviewRequest()).resolves.toBeNull();
    expect(await provider.listReviewRequests()).toEqual([]);
  });
});

describe('GitHub provider adapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('registers GitHub with its capabilities', () => {
    expect(git.registry.has('github')).toBe(true);

    const provider = git.registry.get('github', 'token-1');

    expect(GitHubProvider).toHaveBeenCalledWith('token-1');
    expect(provider.id).toBe('github');
    expect(provider.capabilities).toMatchObject({
      supportsReviewRequests: true,
      supportsInstallations: true,
    });
  });

  it('delegates parsing, validation and helper calls to GitHub', async () => {
    const provider = git.registry.get('github', 'token-1');

    expect(provider.parseRepoUrl('owner/repo'))
      .toEqual({ owner: 'owner', repo: 'repo', url: 'owner/repo' });
    await expect(provider.validateRepoAccess('owner/repo'))
      .resolves.toMatchObject({ accessible: true, defaultBranch: 'main' });
    await expect(provider.getDefaultBranch('owner/repo')).resolves.toBe('main');
    expect(provider.getCloneUrl('owner/repo')).toBe('https://github.com/owner/repo.git');
    expect(GitHubProvider.validateRepoAccess).toHaveBeenCalledWith('token-1', 'owner', 'repo');
  });

  it('rejects getDefaultBranch when access validation fails', async () => {
    GitHubProvider.validateRepoAccess.mockResolvedValueOnce({ accessible: false, error: 'nope' });
    const provider = git.registry.get('github', 'token-1');

    await expect(provider.getDefaultBranch('owner/repo')).rejects.toThrow('Repository is not accessible');
  });

  it('forwards branch, review and file operations to GitHub', async () => {
    const inner = {
      getFileContent: jest.fn().mockResolvedValue('contents'),
      createBranch: jest.fn().mockResolvedValue('branch'),
      deleteBranch: jest.fn().mockResolvedValue(undefined),
      listBranches: jest.fn().mockResolvedValue(['branch']),
      createPR: jest.fn().mockResolvedValue({ url: 'pr' }),
      listPRs: jest.fn().mockResolvedValue([{ url: 'pr' }]),
      getPRDiff: jest.fn().mockResolvedValue({ files: [] }),
    };
    GitHubProvider.mockImplementationOnce(() => inner);
    const provider = git.registry.get('github', 'token-1');
    const repo = { repoUrl: 'owner/repo' };

    await expect(provider.getFileContent(repo, 'a.md', 'main')).resolves.toBe('contents');
    expect(inner.getFileContent).toHaveBeenCalledWith(repo, 'a.md', 'main');
    await expect(provider.createBranch(repo, 1, 'Title')).resolves.toBe('branch');
    expect(inner.createBranch).toHaveBeenCalledWith(repo, 1, 'Title');
    await expect(provider.deleteBranch(repo, 'branch')).resolves.toBeUndefined();
    expect(inner.deleteBranch).toHaveBeenCalledWith(repo, 'branch');
    await expect(provider.listBranches(repo)).resolves.toEqual(['branch']);
    expect(inner.listBranches).toHaveBeenCalledWith(repo);
    await expect(provider.createReviewRequest(repo, 1, 'Title', 'branch', 'desc')).resolves.toEqual({ url: 'pr' });
    expect(inner.createPR).toHaveBeenCalledWith(repo, 1, 'Title', 'branch', 'desc');
    await expect(provider.listReviewRequests(repo)).resolves.toEqual([{ url: 'pr' }]);
    expect(inner.listPRs).toHaveBeenCalledWith(repo);
    await expect(provider.getReviewDiff(repo, 7)).resolves.toEqual({ files: [] });
    expect(inner.getPRDiff).toHaveBeenCalledWith(repo, 7);
  });
});

describe('Forgejo/Gitea provider', () => {
  const baseUrl = 'https://git.example.com';
  const response = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
  const provider = () => git.forgejo.createProvider({ baseUrl, credential: 'token' }, 'forgejo');

  it('registers and parses HTTPS, SSH and shorthand URLs', () => {
    expect(git.registry.has('forgejo')).toBe(true);
    expect(git.registry.has('gitea')).toBe(true);
    expect(provider().parseRepoUrl('https://git.example.com/acme/widgets.git'))
      .toMatchObject({ owner: 'acme', repo: 'widgets', protocol: 'https' });
    expect(provider().parseRepoUrl('https://git.example.com:443/acme/widgets'))
      .toMatchObject({ owner: 'acme', repo: 'widgets', protocol: 'https' });
    expect(provider().parseRepoUrl('HTTPS://GIT.EXAMPLE.COM/acme/widgets.git'))
      .toMatchObject({
        protocol: 'https',
        cloneUrl: 'https://git.example.com/acme/widgets.git',
      });
    expect(provider().parseRepoUrl('ssh://git@git.example.com/acme/widgets.git'))
      .toMatchObject({ protocol: 'ssh', cloneUrl: 'ssh://git@git.example.com/acme/widgets.git' });
    expect(provider().parseRepoUrl('git@git.example.com:acme/widgets.git'))
      .toMatchObject({ host: 'git.example.com', protocol: 'ssh', owner: 'acme' });
    expect(provider().parseRepoUrl('acme/widgets'))
      .toMatchObject({
        owner: 'acme',
        repo: 'widgets',
        cloneUrl: 'https://git.example.com/acme/widgets.git',
      });
  });

  it('rejects mismatched origins, credentials and path traversal', () => {
    const reject = (repoUrl, message) => expect(() => provider().parseRepoUrl(repoUrl))
      .toThrow(message);
    reject('https://other.example.com/acme/widgets', 'host must match');
    reject('https://git.example.com:8443/acme/widgets', 'scheme and port');
    reject('http://git.example.com/acme/widgets', 'scheme and port');
    reject('ssh://git@evil.example.com/acme/widgets.git', 'host must match');
    reject('git@evil.example.com:acme/widgets.git', 'host must match');
    reject('https://user:pass@git.example.com/acme/widgets', 'must not contain credentials');
    reject('https://token@git.example.com/acme/widgets', 'must not contain credentials');
    reject('ssh://token@git.example.com/acme/widgets', 'git user');
    reject('git:pass@git.example.com:acme/widgets.git', 'git user');
    reject('git@git.example.com:../admin.git', 'plain path segments');
    reject('../admin', 'plain path segments');
    reject('acme/..', 'plain path segments');
    reject('acme/../admin', 'owner/repo');
    reject('https://git.example.com/acme/widgets?ref=main', 'query or fragment');
    reject('https://git.example.com/acme/widgets#readme', 'query or fragment');
  });

  it('round-trips a shorthand clone URL on a sub-path base', () => {
    const subPath = git.forgejo.createProvider(
      { baseUrl: 'https://git.example.com/forgejo', credential: 'token' }, 'forgejo');
    const parsed = subPath.parseRepoUrl('acme/widgets');
    expect(parsed.cloneUrl).toBe('https://git.example.com/forgejo/acme/widgets.git');
    expect(subPath.parseRepoUrl(parsed.cloneUrl)).toMatchObject({
      owner: 'acme',
      repo: 'widgets',
      cloneUrl: parsed.cloneUrl,
    });
    expect(() => subPath.parseRepoUrl('https://git.example.com/other/acme/widgets'))
      .toThrow('base URL path');
  });

  it('accepts a repository on the configured base port only', () => {
    const portBase = git.forgejo.createProvider(
      { baseUrl: 'https://git.example.com:8443', credential: 'token' }, 'gitea');
    expect(portBase.parseRepoUrl('https://git.example.com:8443/acme/widgets'))
      .toMatchObject({ owner: 'acme' });
    expect(() => portBase.parseRepoUrl('https://git.example.com/acme/widgets'))
      .toThrow('scheme and port');
    // SSH compares only the host; the SSH port is not the HTTP origin port.
    expect(portBase.parseRepoUrl('ssh://git@git.example.com:2222/acme/widgets'))
      .toMatchObject({ host: 'git.example.com', protocol: 'ssh' });
  });

  it('validates access and reuses an existing review request', async () => {
    const review = {
      id: 1,
      number: 7,
      html_url: 'https://git.example.com/acme/widgets/pulls/7',
      head: { ref: 'vibecode/ticket-1-change' },
      state: 'open',
    };
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(200, { default_branch: 'main' }))
      .mockResolvedValueOnce(response(201, review))
      .mockResolvedValueOnce(response(409, { message: 'already exists' }))
      .mockResolvedValueOnce(response(200, [review]));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      await expect(provider().validateRepoAccess('acme/widgets'))
        .resolves.toMatchObject({ accessible: true, defaultBranch: 'main' });
      const repo = { repoUrl: 'acme/widgets', defaultBranch: 'main' };
      const first = await provider().createReviewRequest(
        repo, 1, 'Change', 'vibecode/ticket-1-change', 'body');
      const second = await provider().createReviewRequest(
        repo, 1, 'Change', 'vibecode/ticket-1-change', 'body');

      expect(first).toEqual({
        id: 1,
        number: 7,
        url: 'https://git.example.com/acme/widgets/pulls/7',
        state: 'open',
      });
      expect(second).toEqual(first);
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('token token');
      expect(fetchMock.mock.calls[0][1].redirect).toBe('error');
      expect(fetchMock.mock.calls[3][0]).toContain('pulls?state=open');
    } finally {
      global.fetch = original;
    }
  });

  it('FR1: reads and decodes a Forgejo file at the requested ref', async () => {
    const file = 'name: CI\n';
    const fetchMock = jest.fn().mockResolvedValue(response(200, {
      content: Buffer.from(file).toString('base64'),
      encoding: 'base64',
    }));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      await expect(provider().getFileContent(
        { repoUrl: 'acme/widgets', defaultBranch: 'main' },
        '.github/workflows/ci.yml', 'release')).resolves.toBe(file);
      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://git.example.com/api/v1/repos/acme/widgets/contents/'
          + '.github/workflows/ci.yml?ref=release');
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('token token');
    } finally {
      global.fetch = original;
    }
  });

  it('FR2: returns null for missing files/directories and rejects traversal', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(404, { message: 'not found' }))
      .mockResolvedValueOnce(response(200, []));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const repo = { repoUrl: 'acme/widgets', defaultBranch: 'main' };
      await expect(provider().getFileContent(repo, 'missing.yml'))
        .resolves.toBeNull();
      await expect(provider().getFileContent(repo, 'docs'))
        .resolves.toBeNull();
      await expect(provider().getFileContent(repo, '../secrets.yml'))
        .rejects.toThrow('file path is invalid');
      for (const absolute of [
        '/etc/passwd',
        '//server/share',
        '\\\\server\\share',
        'C:\\secrets\\id_rsa',
        'C:/secrets/id_rsa',
        'docs\\..\\secret',
      ]) {
        await expect(provider().getFileContent(repo, absolute))
          .rejects.toThrow(/relative and use forward slashes|file path is invalid/);
      }
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = original;
    }
  });

  it('NFR1: encodes file path segments and defaults the ref', async () => {
    const fetchMock = jest.fn().mockResolvedValue(response(200, {
      content: Buffer.from('x').toString('base64'),
      encoding: 'base64',
    }));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      await expect(provider().getFileContent(
        { repoUrl: 'acme/widgets', defaultBranch: 'main' },
        'docs/my file.md')).resolves.toBe('x');
      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://git.example.com/api/v1/repos/acme/widgets/contents/'
          + 'docs/my%20file.md?ref=main');
    } finally {
      global.fetch = original;
    }
  });

  it('reads a unified diff and manages branches', async () => {
    const diffText = [
      'diff --git a/src/a.js b/src/a.js',
      '--- a/src/a.js',
      '+++ b/src/a.js',
      '@@ -1 +1,2 @@',
      '-old',
      '+new',
      '+more',
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1 @@',
      '+hello',
    ].join('\n');
    const fetchMock = jest.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => diffText })
      .mockResolvedValueOnce(response(201, {}))
      .mockResolvedValueOnce(response(204, {}))
      .mockResolvedValueOnce(response(200, [{ name: 'vibecode/ticket-1-x' }, { name: 'main' }]));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const repo = { repoUrl: 'acme/widgets', defaultBranch: 'main' };
      const diff = await provider().getReviewDiff(repo, 7);
      expect(fetchMock.mock.calls[0][0]).toMatch(/\/pulls\/7\.diff$/);
      expect(fetchMock.mock.calls[0][1].headers.Accept).toBe('text/plain');
      expect(diff.prNumber).toBe(7);
      expect(diff.files).toHaveLength(2);
      expect(diff.files[0]).toMatchObject({
        filename: 'src/a.js', status: 'modified', additions: 2, deletions: 1, changes: 3,
      });
      expect(diff.files[0].patch).toContain('-old');
      expect(diff.files[1]).toMatchObject({
        filename: 'new.txt', status: 'added', additions: 1, deletions: 0,
      });
      await expect(provider().createBranch(repo, 1, 'Change'))
        .resolves.toBe('vibecode/ticket-1-change');
      await expect(provider().deleteBranch(repo, 'vibecode/ticket-1-change'))
        .resolves.toBeUndefined();
      await expect(provider().listBranches(repo)).resolves.toEqual(['vibecode/ticket-1-x']);
    } finally {
      global.fetch = original;
    }
  });

  it('keeps binary, deleted and renamed diff entries', async () => {
    const diffText = [
      'diff --git a/logo.png b/logo.png',
      'new file mode 100644',
      'index 0000000..1111111',
      'Binary files /dev/null and b/logo.png differ',
      'diff --git a/old.js b/old.js',
      'deleted file mode 100644',
      '--- a/old.js',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      'diff --git a/a.txt b/b.txt',
      'similarity index 100%',
      'rename from a.txt',
      'rename to b.txt',
      'diff --git "a/logo copy.png" "b/logo copy.png"',
      'new file mode 100644',
      'Binary files /dev/null and "b/logo copy.png" differ',
    ].join('\n');
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => diffText,
    });
    try {
      const diff = await provider().getReviewDiff(
        { repoUrl: 'acme/widgets', defaultBranch: 'main' }, 3);
      expect(diff.files).toHaveLength(4);
      expect(diff.files[0]).toMatchObject({
        filename: 'logo.png', status: 'added', additions: 0, deletions: 0, patch: '',
      });
      expect(diff.files[1]).toMatchObject({
        filename: 'old.js',
        status: 'removed',
        deletions: 1,
        patch: expect.stringContaining('-gone'),
      });
      expect(diff.files[2]).toMatchObject({ filename: 'b.txt', status: 'renamed' });
      expect(diff.files[3]).toMatchObject({
        filename: 'logo copy.png', status: 'added', patch: '',
      });
    } finally {
      global.fetch = original;
    }
  });

  it('parses text paths with spaces, tabs, octal, bells and b/ segments', async () => {
    const diffText = [
      'diff --git a/notes 1795641559550.txt b/notes 1795641559550.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/notes 1795641559550.txt\t',
      '@@ -0,0 +1 @@',
      '+note',
      'diff --git "a/tab\\tname.txt" "b/tab\\tname.txt"',
      'new file mode 100644',
      '--- /dev/null',
      '+++ "b/tab\\tname.txt"',
      '@@ -0,0 +1 @@',
      '+tab',
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
      'new file mode 100644',
      '--- /dev/null',
      '+++ "b/caf\\303\\251.txt"',
      '@@ -0,0 +1 @@',
      '+cafe',
      'diff --git "a/bell\\aname.txt" "b/bell\\aname.txt"',
      'new file mode 100644',
      '--- /dev/null',
      '+++ "b/bell\\aname.txt"',
      '@@ -0,0 +1 @@',
      '+bell',
      'diff --git a/notes b/2024.txt b/notes b/2024.txt',
      '--- a/notes b/2024.txt',
      '+++ b/notes b/2024.txt',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => diffText,
    });
    try {
      const diff = await provider().getReviewDiff(
        { repoUrl: 'acme/widgets', defaultBranch: 'main' }, 5);
      expect(diff.files).toHaveLength(5);
      expect(diff.files[0]).toMatchObject({
        filename: 'notes 1795641559550.txt', additions: 1,
      });
      expect(diff.files[1]).toMatchObject({
        filename: 'tab\tname.txt', additions: 1,
      });
      expect(diff.files[2]).toMatchObject({
        filename: 'café.txt', additions: 1,
      });
      expect(diff.files[3]).toMatchObject({
        filename: 'bell\x07name.txt', additions: 1,
      });
      expect(diff.files[4]).toMatchObject({
        filename: 'notes b/2024.txt', additions: 1, deletions: 1,
      });
    } finally {
      global.fetch = original;
    }
  });

  it('lists open review requests only', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify([
        { id: 2, number: 9, html_url: 'open-pr', state: 'open',
          head: { ref: 'vibecode/ticket-2-y' } },
        { id: 3, number: 10, html_url: 'other', state: 'open', head: { ref: 'feature' } },
      ]),
    });
    try {
      await expect(provider().listReviewRequests({ repoUrl: 'acme/widgets' }))
        .resolves.toEqual([{ id: 2, number: 9, url: 'open-pr', state: 'open' }]);
      expect(global.fetch.mock.calls[0][0]).toContain('pulls?state=open');
    } finally {
      global.fetch = original;
    }
  });
});

describe('GitLab provider', () => {
  const baseUrl = 'https://gitlab.example.com';
  const response = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
  const paged = (status, body, next) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => (name.toLowerCase() === 'x-next-page' ? next : null),
    },
    text: async () => JSON.stringify(body),
  });
  const provider = (base = baseUrl) => git.gitlab.createProvider({
    baseUrl: base,
    credential: 'token',
  });

  it('registers and parses HTTPS, subgroup and shorthand URLs', () => {
    expect(git.registry.has('gitlab')).toBe(true);
    expect(provider().parseRepoUrl('https://gitlab.example.com/group/sub/repo.git'))
      .toMatchObject({
        owner: 'group/sub',
        repo: 'repo',
        protocol: 'https',
        cloneUrl: 'https://gitlab.example.com/group/sub/repo.git',
      });
    expect(provider().parseRepoUrl('group/sub/repo'))
      .toMatchObject({
        owner: 'group/sub',
        repo: 'repo',
        cloneUrl: 'https://gitlab.example.com/group/sub/repo.git',
      });
  });

  it('round-trips a shorthand clone URL on a sub-path base', () => {
    const subPath = provider('https://gitlab.example.com/gitlab');
    const parsed = subPath.parseRepoUrl('group/sub/repo');
    expect(parsed.cloneUrl).toBe('https://gitlab.example.com/gitlab/group/sub/repo.git');
    expect(subPath.parseRepoUrl(parsed.cloneUrl)).toMatchObject({
      owner: 'group/sub',
      repo: 'repo',
      cloneUrl: parsed.cloneUrl,
    });
    expect(() => subPath.parseRepoUrl('https://gitlab.example.com/other/group/repo'))
      .toThrow('base URL path');
  });

  it('accepts the configured base port only', () => {
    const portBase = provider('https://gitlab.example.com:8443');
    expect(portBase.parseRepoUrl('https://gitlab.example.com:8443/group/repo'))
      .toMatchObject({ owner: 'group', repo: 'repo' });
    expect(() => portBase.parseRepoUrl('https://gitlab.example.com/group/repo'))
      .toThrow('scheme and port');
  });

  it('rejects mismatched origins, credentials and path traversal', () => {
    const reject = (repoUrl, message) => expect(() => provider().parseRepoUrl(repoUrl))
      .toThrow(message);
    reject('https://other.example.com/group/repo', 'host must match');
    reject('https://gitlab.example.com:8443/group/repo', 'scheme and port');
    reject('http://gitlab.example.com/group/repo', 'scheme and port');
    reject('ssh://git@evil.example.com/group/repo.git', 'host must match');
    reject('git@evil.example.com:group/repo.git', 'host must match');
    reject('https://user:pass@gitlab.example.com/group/repo', 'must not contain credentials');
    reject('https://token@gitlab.example.com/group/repo', 'must not contain credentials');
    reject('ssh://token@gitlab.example.com/group/repo', 'git user');
    reject('git:pass@gitlab.example.com:group/repo.git', 'git user');
    reject('git@gitlab.example.com:../admin.git', 'plain path segments');
    reject('../admin', 'plain path segments');
    reject('group/..', 'plain path segments');
    reject('group/../admin', 'plain path segments');
    reject('https://gitlab.example.com/group/repo?ref=main', 'query or fragment');
    reject('https://gitlab.example.com/group/repo#readme', 'query or fragment');
    reject('ssh://git@gitlab.example.com/group/repo.git', 'HTTPS clone URL');
    reject('git@gitlab.example.com:group/repo.git', 'HTTPS clone URL');
    expect(() => provider('http://gitlab.example.com').parseRepoUrl('group/repo'))
      .toThrow('must use https');
  });

  it('validates access and reuses an existing merge request', async () => {
    const merge = {
      id: 1,
      iid: 7,
      web_url: 'https://gitlab.example.com/group/sub/repo/-/merge_requests/7',
      source_branch: 'vibecode/ticket-1-change',
      state: 'opened',
    };
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(200, { default_branch: 'main', visibility: 'private' }))
      .mockResolvedValueOnce(response(201, merge))
      .mockResolvedValueOnce(response(409, { message: 'Another open merge request already exists' }))
      .mockResolvedValueOnce(response(200, [merge]));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      await expect(provider().validateRepoAccess('group/sub/repo'))
        .resolves.toMatchObject({ accessible: true, defaultBranch: 'main', private: true });
      const repo = { repoUrl: 'group/sub/repo', defaultBranch: 'main' };
      const first = await provider().createReviewRequest(
        repo, 1, 'Change', 'vibecode/ticket-1-change', 'body');
      const second = await provider().createReviewRequest(
        repo, 1, 'Change', 'vibecode/ticket-1-change', 'body');

      expect(fetchMock.mock.calls[0][0])
        .toBe('https://gitlab.example.com/api/v4/projects/group%2Fsub%2Frepo');
      expect(fetchMock.mock.calls[0][1].headers['PRIVATE-TOKEN']).toBe('token');
      expect(first).toEqual({
        id: 1,
        number: 7,
        url: merge.web_url,
        state: 'open',
      });
      expect(second).toEqual(first);
      expect(fetchMock.mock.calls[3][0])
        .toContain('source_branch=vibecode%2Fticket-1-change');
    } finally {
      global.fetch = original;
    }
  });

  it('refuses redirects instead of forwarding the token', async () => {
    const original = global.fetch;
    const fetchMock = jest.fn((url, options) => {
      expect(options.redirect).toBe('error');
      return Promise.reject(new TypeError('unexpected redirect'));
    });
    global.fetch = fetchMock;
    try {
      await expect(provider().validateRepoAccess('group/sub/repo'))
        .resolves.toMatchObject({ accessible: false, error: 'unexpected redirect' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = original;
    }
  });

  it('validates through an explicit project id', async () => {
    const original = global.fetch;
    const fetchMock = jest.fn()
      .mockResolvedValue(response(200, { default_branch: 'main' }));
    global.fetch = fetchMock;
    try {
      const explicit = git.gitlab.createProvider({
        baseUrl,
        credential: 'token',
        projectId: 123,
      });
      await expect(explicit.validateRepoAccess('group/sub/repo'))
        .resolves.toMatchObject({ accessible: true, defaultBranch: 'main' });
      expect(fetchMock.mock.calls[0][0])
        .toBe('https://gitlab.example.com/api/v4/projects/123');
    } finally {
      global.fetch = original;
    }
  });

  it('manages branches, reads files and forwards an explicit project id', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(201, {}))
      .mockResolvedValueOnce(response(204, {}))
      .mockResolvedValueOnce(response(200, [
        { name: 'vibecode/ticket-1-x' },
        { name: 'main' },
      ]))
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => 'file body' });
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const repo = { repoUrl: 'group/sub/repo', providerProjectId: 123, defaultBranch: 'main' };
      await expect(provider().createBranch(repo, 1, 'Change'))
        .resolves.toBe('vibecode/ticket-1-change');
      await expect(provider().deleteBranch(repo, 'vibecode/ticket-1-change'))
        .resolves.toBeUndefined();
      await expect(provider().listBranches(repo)).resolves.toEqual(['vibecode/ticket-1-x']);
      await expect(provider().getFileContent(repo, 'src/a.js'))
        .resolves.toBe('file body');

      expect(fetchMock.mock.calls[0][0])
        .toBe('https://gitlab.example.com/api/v4/projects/123/repository/branches');
      expect(JSON.parse(fetchMock.mock.calls[0][1].body))
        .toEqual({ branch: 'vibecode/ticket-1-change', ref: 'main' });
      expect(fetchMock.mock.calls[3][0])
        .toBe('https://gitlab.example.com/api/v4/projects/123/repository/files/'
          + 'src%2Fa.js/raw?ref=main');
    } finally {
      global.fetch = original;
    }
  });

  it('defaults a missing file ref to HEAD', async () => {
    const original = global.fetch;
    const fetchMock = jest.fn()
      .mockResolvedValue({ ok: true, status: 200, text: async () => 'body' });
    global.fetch = fetchMock;
    try {
      await expect(provider().getFileContent({ repoUrl: 'group/sub/repo' }, 'README.md'))
        .resolves.toBe('body');
      expect(fetchMock.mock.calls[0][0])
        .toBe('https://gitlab.example.com/api/v4/projects/group%2Fsub%2Frepo'
          + '/repository/files/README.md/raw?ref=HEAD');
    } finally {
      global.fetch = original;
    }
  });

  it('reads merge-request changes and review-head data', async () => {
    const changes = {
      changes: [
        {
          old_path: 'src/a.js',
          new_path: 'src/a.js',
          diff: '@@ -1 +1,2 @@\n-old\n+new\n+more',
        },
        {
          old_path: 'logo.png',
          new_path: 'logo.png',
          new_file: true,
          diff: '',
        },
        {
          old_path: 'gone.js',
          new_path: 'gone.js',
          deleted_file: true,
          diff: '@@ -1 +0,0 @@\n-gone',
        },
        {
          old_path: 'a.txt',
          new_path: 'b.txt',
          renamed_file: true,
          diff: '',
        },
        {
          old_path: 'dir/a b.js',
          new_path: 'dir/a b.js',
          diff: '@@ -1 +1,2 @@\n-old\n+new\n++header-like\n---footer-like',
        },
      ],
    };
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(200, changes))
      .mockResolvedValueOnce(response(200, {
        iid: 7,
        source_branch: 'vibecode/ticket-1-change',
        sha: 'a'.repeat(40),
        web_url: 'https://gitlab.example.com/group/sub/repo/-/merge_requests/7',
        state: 'opened',
        target_branch: 'main',
        diff_refs: { base_sha: 'b'.repeat(40) },
        has_conflicts: false,
        detailed_merge_status: 'mergeable',
      }));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const repo = { repoUrl: 'group/sub/repo', defaultBranch: 'main' };
      const diff = await provider().getReviewDiff(repo, 7);
      expect(fetchMock.mock.calls[0][0])
        .toBe('https://gitlab.example.com/api/v4/projects/group%2Fsub%2Frepo'
          + '/merge_requests/7/changes');
      expect(diff.prNumber).toBe(7);
      expect(diff.files).toHaveLength(5);
      expect(diff.files[0]).toMatchObject({
        filename: 'src/a.js', status: 'modified', additions: 2, deletions: 1, changes: 3,
      });
      expect(diff.files[0].patch).toContain('-old');
      expect(diff.files[1]).toMatchObject({
        filename: 'logo.png', status: 'added', additions: 0, deletions: 0, patch: '',
      });
      expect(diff.files[2]).toMatchObject({
        filename: 'gone.js', status: 'removed', additions: 0, deletions: 1,
      });
      expect(diff.files[3]).toMatchObject({
        filename: 'b.txt', status: 'renamed', additions: 0, deletions: 0,
      });
      expect(diff.files[4]).toMatchObject({
        filename: 'dir/a b.js', status: 'modified', additions: 2, deletions: 2,
      });
      expect(diff.files[4].patch).toContain(
        'diff --git "a/dir/a b.js" "b/dir/a b.js"');

      await expect(provider().getReviewRequest(repo, 7)).resolves.toEqual({
        number: 7,
        branch: 'vibecode/ticket-1-change',
        headSha: 'a'.repeat(40),
        url: 'https://gitlab.example.com/group/sub/repo/-/merge_requests/7',
        state: 'open',
        merged: false,
        mergeCommitSha: null,
        baseBranch: 'main',
        baseSha: 'b'.repeat(40),
        mergeable: true,
        mergeableState: 'mergeable',
      });
    } finally {
      global.fetch = original;
    }
  });

  it('reports GitLab conflicts and legacy merge statuses', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(response(200, {
      iid: 8,
      source_branch: 'vibecode/ticket-2-x',
      sha: 'c'.repeat(40),
      web_url: 'https://gitlab.example.com/group/sub/repo/-/merge_requests/8',
      state: 'opened',
      target_branch: 'main',
      diff_refs: { base_sha: 'd'.repeat(40) },
      has_conflicts: true,
      merge_status: 'cannot_be_merged',
    }));
    try {
      await expect(provider().getReviewRequest(
        { repoUrl: 'group/sub/repo', defaultBranch: 'main' }, 8))
        .resolves.toMatchObject({
          mergeable: false,
          mergeableState: 'cannot_be_merged',
          baseBranch: 'main',
          baseSha: 'd'.repeat(40),
        });
    } finally {
      global.fetch = original;
    }
  });

  it('reports whether a provider can update a review branch', () => {
    expect(getCapabilities('github').supportsBranchUpdate).toBe(true);
    expect(getCapabilities('gitlab').supportsBranchUpdate).toBe(false);
    expect(getCapabilities('forgejo').supportsBranchUpdate).toBe(false);
  });

  it('fails GitLab updates closed instead of calling an invented endpoint', () => {
    const gitlab = provider();

    expect(typeof gitlab.updateReviewBranch).toBe('undefined');
  });

  it('reports GitLab checks and merge support', () => {
    expect(getCapabilities('gitlab')).toMatchObject({
      supportsChecks: true,
      supportsMerge: true,
      supportsCommitChecks: true,
      mergeMethods: ['merge', 'squash'],
    });
  });

  it('maps the GitLab head pipeline to checks, with manual pending', async () => {
    const original = global.fetch;
    try {
      global.fetch = jest.fn().mockResolvedValue(response(200, {
        iid: 8,
        sha: 'c'.repeat(40),
        head_pipeline: { status: 'manual', web_url: 'https://gitlab/p/1' },
      }));
      const result = await provider().getReviewChecks(
        { repoUrl: 'group/sub/repo' }, 8);
      expect(result).toMatchObject({
        headSha: 'c'.repeat(40),
        state: 'pending',
        total: 1,
      });
      expect(result.checks[0]).toMatchObject({
        name: 'pipeline',
        state: 'pending',
        source: 'pipeline',
      });

      global.fetch = jest.fn().mockResolvedValue(response(200, {
        iid: 8,
        sha: 'c'.repeat(40),
        head_pipeline: { status: 'skipped' },
      }));
      const skipped = await provider().getReviewChecks(
        { repoUrl: 'group/sub/repo' }, 8);
      expect(skipped.state).toBe('success');
      expect(skipped.checks[0].state).toBe('success');
    } finally {
      global.fetch = original;
    }
  });

  it('fails closed on an unrecognized or canceling pipeline', async () => {
    const original = global.fetch;
    try {
      const states = {
        canceling: 'pending',
        waiting_for_callback: 'pending',
        some_future_status: 'failure',
      };
      for (const [status, expected] of Object.entries(states)) {
        global.fetch = jest.fn().mockResolvedValue(response(200, {
          iid: 8,
          sha: 'c'.repeat(40),
          head_pipeline: { status },
        }));
        const result = await provider().getReviewChecks(
          { repoUrl: 'group/sub/repo' }, 8);
        expect(result.checks[0].state).toBe(expected);
        expect(result.state).not.toBe('success');
      }
    } finally {
      global.fetch = original;
    }
  });

  it('opens a revert MR from a fresh branch for a merged MR', async () => {
    const original = global.fetch;
    const mergeSha = 'c'.repeat(40);
    const revertSha = 'd'.repeat(40);
    const review = {
      iid: 8,
      source_branch: 'vibecode/ticket-1-a',
      sha: 'a'.repeat(40),
      state: 'merged',
      merge_commit_sha: mergeSha,
      target_branch: 'main',
      web_url: 'https://gitlab/mr/8',
    };
    global.fetch = jest.fn()
      .mockResolvedValueOnce(response(200, review))
      .mockResolvedValueOnce(response(201, { name: 'branch' }))
      .mockResolvedValueOnce(response(201, { id: revertSha }))
      .mockResolvedValueOnce(response(201, {
        iid: 9,
        id: 1,
        state: 'opened',
        web_url: 'https://gitlab/mr/9',
      }));
    try {
      const result = await provider().revertReview(
        { repoUrl: 'group/sub/repo' }, 8, {
          expectedMergeCommitSha: mergeSha,
        });

      expect(result).toMatchObject({
        reverted: true,
        number: 9,
        url: 'https://gitlab/mr/9',
        mergeCommitSha: mergeSha,
        revertCommitSha: revertSha,
        branch: `vibecode/revert-8-${mergeSha.slice(0, 7)}`,
      });
      const branchCall = global.fetch.mock.calls[1];
      expect(branchCall[0]).toContain('/repository/branches');
      expect(JSON.parse(branchCall[1].body)).toEqual({
        branch: `vibecode/revert-8-${mergeSha.slice(0, 7)}`,
        ref: 'main',
      });
      const revertCall = global.fetch.mock.calls[2];
      expect(revertCall[0]).toContain(
        `/repository/commits/${mergeSha}/revert`);
      const mrCall = global.fetch.mock.calls[3];
      expect(JSON.parse(mrCall[1].body)).toMatchObject({
        source_branch: `vibecode/revert-8-${mergeSha.slice(0, 7)}`,
        target_branch: 'main',
      });
    } finally {
      global.fetch = original;
    }
  });

  it('reverts a squash-merged MR using the squash commit', async () => {
    const original = global.fetch;
    const squashSha = 'e'.repeat(40);
    const review = {
      iid: 8,
      source_branch: 'vibecode/ticket-1-a',
      sha: 'a'.repeat(40),
      state: 'merged',
      merge_commit_sha: null,
      squash_commit_sha: squashSha,
      target_branch: 'main',
      web_url: 'https://gitlab/mr/8',
    };
    global.fetch = jest.fn()
      .mockResolvedValueOnce(response(200, review))
      .mockResolvedValueOnce(response(201, { name: 'branch' }))
      .mockResolvedValueOnce(response(201, { id: squashSha }))
      .mockResolvedValueOnce(response(201, {
        iid: 9,
        id: 1,
        state: 'opened',
        web_url: 'https://gitlab/mr/9',
      }));
    try {
      const result = await provider().revertReview(
        { repoUrl: 'group/sub/repo' }, 8, {
          expectedMergeCommitSha: squashSha,
        });

      expect(result).toMatchObject({
        reverted: true,
        number: 9,
        mergeCommitSha: squashSha,
        branch: `vibecode/revert-8-${squashSha.slice(0, 7)}`,
      });
      expect(global.fetch.mock.calls[2][0]).toContain(
        `/repository/commits/${squashSha}/revert`);
    } finally {
      global.fetch = original;
    }
  });

  it('refuses to revert an unmerged MR', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(response(200, {
      iid: 8,
      source_branch: 'vibecode/ticket-1-a',
      sha: 'a'.repeat(40),
      state: 'opened',
      merge_commit_sha: 'c'.repeat(40),
      target_branch: 'main',
    }));
    try {
      await expect(provider().revertReview(
        { repoUrl: 'group/sub/repo' }, 8))
        .rejects.toMatchObject({ statusCode: 409 });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = original;
    }
  });

  it('cleans up the revert branch when the revert conflicts', async () => {
    const original = global.fetch;
    const mergeSha = 'c'.repeat(40);
    global.fetch = jest.fn()
      .mockResolvedValueOnce(response(200, {
        iid: 8,
        source_branch: 'vibecode/ticket-1-a',
        sha: 'a'.repeat(40),
        state: 'merged',
        merge_commit_sha: mergeSha,
        target_branch: 'main',
      }))
      .mockResolvedValueOnce(response(201, { name: 'branch' }))
      .mockResolvedValueOnce(response(409, { message: 'conflict' }))
      .mockResolvedValueOnce(response(204, {}));
    try {
      await expect(provider().revertReview(
        { repoUrl: 'group/sub/repo' }, 8))
        .rejects.toMatchObject({ statusCode: 409 });
      expect(global.fetch).toHaveBeenCalledTimes(4);
      expect(global.fetch.mock.calls[3][1].method).toBe('DELETE');
    } finally {
      global.fetch = original;
    }
  });

  it('reads and dedupes the statuses attached to a commit', async () => {
    const original = global.fetch;
    try {
      global.fetch = jest.fn().mockResolvedValue(response(200, [
        {
          name: 'build',
          status: 'success',
          target_url: 'https://ci/1',
          created_at: '2026-12-01T12:00:00Z',
        },
        {
          name: 'build',
          status: 'failed',
          created_at: '2026-12-01T11:00:00Z',
        },
        { name: 'lint', status: 'pending' },
      ]));

      const result = await provider().getCommitChecks(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40));

      expect(result).toMatchObject({
        commitSha: 'c'.repeat(40),
        state: 'pending',
        total: 2,
      });
      expect(result.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'build', state: 'success' }),
        expect.objectContaining({ name: 'lint', state: 'pending' }),
      ]));
      expect(global.fetch.mock.calls[0][0]).toContain('/repository/commits/');
      expect(global.fetch.mock.calls[0][0]).toContain('/statuses?per_page=100&page=1');
    } finally {
      global.fetch = original;
    }
  });

  it('fails closed on an unrecognized commit status', async () => {
    const original = global.fetch;
    try {
      global.fetch = jest.fn().mockResolvedValue(response(200, [
        { name: 'future', status: 'some_future_status' },
      ]));

      const result = await provider().getCommitChecks(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40));

      expect(result.state).toBe('failure');
      expect(result.checks[0].state).toBe('failure');
    } finally {
      global.fetch = original;
    }
  });

  it('follows the commit-status next page and stops at the end', async () => {
    const original = global.fetch;
    const page = (body, next) => ({
      ok: true,
      status: 200,
      headers: { get: name => (name.toLowerCase() === 'x-next-page' ? next : null) },
      text: async () => JSON.stringify(body),
    });
    try {
      global.fetch = jest.fn()
        .mockResolvedValueOnce(page([{ name: 'build', status: 'success' }], '2'))
        .mockResolvedValueOnce(page([{ name: 'lint', status: 'success' }], ''));

      const result = await provider().getCommitChecks(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40));

      expect(result.total).toBe(2);
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = original;
    }
  });

  it('returns none for a commit without statuses', async () => {
    const original = global.fetch;
    try {
      global.fetch = jest.fn().mockResolvedValue(response(200, []));

      await expect(provider().getCommitChecks(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40))).resolves.toMatchObject({
        state: 'none',
        total: 0,
        checks: [],
      });
    } finally {
      global.fetch = original;
    }
  });

  it('rejects an invalid commit SHA before calling GitLab', async () => {
    const original = global.fetch;
    global.fetch = jest.fn();
    try {
      await expect(provider().getCommitChecks(
        { repoUrl: 'group/sub/repo' }, 'nope'))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: reads the newest deployment for the merge commit in the environment', async () => {
    const original = global.fetch;
    const sha = 'c'.repeat(40);
    const otherSha = 'd'.repeat(40);
    global.fetch = jest.fn().mockResolvedValue(response(200, [
      {
        id: 1,
        sha,
        status: 'running',
        environment: { name: 'preview', external_url: 'https://old.example.com' },
        created_at: '2026-12-07T10:00:00Z',
      },
      {
        id: 2,
        sha: sha.toUpperCase(),
        status: 'success',
        environment: { name: 'Preview', external_url: 'https://preview.example.com' },
        created_at: '2026-12-07T12:00:00Z',
      },
      {
        id: 3,
        sha: otherSha,
        status: 'failed',
        environment: { name: 'preview' },
        created_at: '2026-12-07T13:00:00Z',
      },
      {
        id: 4,
        sha,
        status: 'failed',
        environment: { name: 'staging' },
        created_at: '2026-12-07T14:00:00Z',
      },
    ]));
    try {
      const result = await provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, sha, 'preview');

      expect(result).toMatchObject({
        commitSha: sha,
        environment: 'Preview',
        state: 'success',
        deploymentId: 2,
        statusId: null,
        url: 'https://preview.example.com/',
      });
      expect(global.fetch.mock.calls[0][0]).toContain('environment=preview');
      expect(global.fetch.mock.calls[0][0]).not.toContain(`sha=${sha}`);
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: ignores a newer deployment of another commit', async () => {
    const original = global.fetch;
    const sha = 'c'.repeat(40);
    global.fetch = jest.fn().mockResolvedValue(response(200, [
      {
        id: 1,
        sha,
        status: 'success',
        environment: { name: 'preview' },
        created_at: '2026-12-07T10:00:00Z',
      },
      {
        id: 2,
        sha: 'd'.repeat(40),
        status: 'failed',
        environment: { name: 'preview' },
        created_at: '2026-12-07T12:00:00Z',
      },
    ]));
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, sha, 'preview'))
        .resolves.toMatchObject({ state: 'success', deploymentId: 1 });
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: maps failed and canceled deployments to failure', async () => {
    const original = global.fetch;
    const sha = 'c'.repeat(40);
    try {
      for (const status of ['failed', 'canceled']) {
        global.fetch = jest.fn().mockResolvedValue(response(200, [{
          id: 1,
          sha,
          status,
          environment: { name: 'preview' },
          created_at: '2026-12-07T12:00:00Z',
        }]));

        await expect(provider().getDeploymentStatus(
          { repoUrl: 'group/sub/repo' }, sha, 'preview'))
          .resolves.toMatchObject({ state: 'failure' });
      }
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: keeps running, created and blocked deployments pending', async () => {
    const original = global.fetch;
    const sha = 'c'.repeat(40);
    try {
      for (const status of ['running', 'created', 'blocked']) {
        global.fetch = jest.fn().mockResolvedValue(response(200, [{
          id: 1,
          sha,
          status,
          environment: { name: 'preview' },
          created_at: '2026-12-07T12:00:00Z',
        }]));

        await expect(provider().getDeploymentStatus(
          { repoUrl: 'group/sub/repo' }, sha, 'preview'))
          .resolves.toMatchObject({ state: 'pending' });
      }
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: sanitizes the URL and ignores the deploy-job URL', async () => {
    const original = global.fetch;
    const sha = 'c'.repeat(40);
    try {
      for (const environment of [
        { name: 'preview', external_url: 'javascript:alert(1)' },
        { name: 'preview' },
      ]) {
        global.fetch = jest.fn().mockResolvedValue(response(200, [{
          id: 1,
          sha,
          status: 'success',
          environment,
          deployable: { web_url: 'https://ci.example.com/job/1' },
          created_at: '2026-12-07T12:00:00Z',
        }]));

        await expect(provider().getDeploymentStatus(
          { repoUrl: 'group/sub/repo' }, sha, 'preview'))
          .resolves.toMatchObject({ state: 'success', url: null });
      }
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: prefers updated_at when choosing the newest deployment', async () => {
    const original = global.fetch;
    const sha = 'c'.repeat(40);
    global.fetch = jest.fn().mockResolvedValue(response(200, [
      {
        id: 1,
        sha,
        status: 'success',
        environment: { name: 'preview' },
        created_at: '2026-12-07T10:00:00Z',
        updated_at: '2026-12-07T14:00:00Z',
      },
      {
        id: 2,
        sha,
        status: 'failed',
        environment: { name: 'preview' },
        created_at: '2026-12-07T12:00:00Z',
        updated_at: '2026-12-07T12:30:00Z',
      },
    ]));
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, sha, 'preview'))
        .resolves.toMatchObject({ state: 'success', deploymentId: 1 });
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: returns missing when only other commits deployed', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(response(200, [
      {
        id: 1,
        sha: 'd'.repeat(40),
        status: 'success',
        environment: { name: 'preview' },
        created_at: '2026-12-07T12:00:00Z',
      },
      {
        id: 2,
        sha: 'e'.repeat(40),
        status: 'failed',
        environment: { name: 'preview' },
        created_at: '2026-12-07T13:00:00Z',
      },
    ]));
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40), 'preview'))
        .resolves.toMatchObject({
          state: 'missing',
          environment: 'preview',
          deploymentId: null,
          url: null,
        });
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR1: returns missing when the environment is absent', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(response(200, []));
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40), 'preview'))
        .resolves.toMatchObject({ state: 'missing' });
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR2: follows deployment pages and stops at the end', async () => {
    const original = global.fetch;
    const sha = 'c'.repeat(40);
    global.fetch = jest.fn()
      .mockResolvedValueOnce(paged(200, [], '2'))
      .mockResolvedValueOnce(paged(200, [{
        id: 7,
        sha,
        status: 'success',
        environment: { name: 'preview' },
        created_at: '2026-12-07T12:00:00Z',
      }], ''));
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, sha, 'preview'))
        .resolves.toMatchObject({ state: 'success', deploymentId: 7 });
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR2: fails closed at the deployment page cap', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(paged(200, [], '2'));
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40), 'preview'))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(global.fetch).toHaveBeenCalledTimes(50);
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR2: keeps a deployment read error retryable', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(
      response(503, { message: 'unavailable' })
    );
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40), 'preview'))
        .rejects.toMatchObject({
          details: { retryable: true, providerStatus: 503 },
        });
    } finally {
      global.fetch = original;
    }
  });

  it('FG-123 FR2: rejects invalid deployment input before calling GitLab', async () => {
    const original = global.fetch;
    global.fetch = jest.fn();
    try {
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, 'nope', 'preview'))
        .rejects.toMatchObject({ statusCode: 400 });
      await expect(provider().getDeploymentStatus(
        { repoUrl: 'group/sub/repo' }, 'c'.repeat(40), '  '))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      global.fetch = original;
    }
  });

  it('reports no checks for an MR without a pipeline', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(response(200, {
      iid: 8,
      sha: 'c'.repeat(40),
    }));
    try {
      await expect(provider().getReviewChecks(
        { repoUrl: 'group/sub/repo' }, 8)).resolves.toMatchObject({
        state: 'none',
        total: 0,
        checks: [],
      });
    } finally {
      global.fetch = original;
    }
  });

  it('FG-111 FR3: keeps a GitLab checks 403 rate limit retryable', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(
      response(403, { message: 'API rate limit exceeded' })
    );
    try {
      await expect(provider().getReviewChecks(
        { repoUrl: 'group/sub/repo' }, 8)).rejects.toMatchObject({
        details: { retryable: true, providerStatus: 403 },
      });
    } finally {
      global.fetch = original;
    }
  });

  it('merges a GitLab MR with the pinned head and squash method', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(response(200, {
      state: 'merged',
      merge_commit_sha: 'b'.repeat(40),
    }));
    try {
      await expect(provider().mergeReview({ repoUrl: 'group/sub/repo' }, 8, {
        method: 'squash',
        expectedHeadSha: 'a'.repeat(40),
      })).resolves.toEqual({
        merged: true,
        sha: 'b'.repeat(40),
        message: null,
        method: 'squash',
      });
      expect(global.fetch.mock.calls[0][1].method).toBe('PUT');
      expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({
        squash: true,
        sha: 'a'.repeat(40),
      });
    } finally {
      global.fetch = original;
    }
  });

  it('FG-111 FR3: keeps a GitLab 408 merge timeout retryable', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(
      response(408, { message: 'Request Timeout' })
    );
    try {
      await expect(provider().mergeReview({ repoUrl: 'group/sub/repo' }, 8, {
        method: 'squash',
      })).rejects.toMatchObject({
        details: { retryable: true, providerStatus: 408 },
      });
    } finally {
      global.fetch = original;
    }
  });

  it('refuses a GitLab rebase merge without calling the API', async () => {
    const original = global.fetch;
    global.fetch = jest.fn();
    try {
      await expect(provider().mergeReview({ repoUrl: 'group/sub/repo' }, 8, {
        method: 'rebase',
      })).rejects.toMatchObject({ code: 'MERGE_BLOCKED' });
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      global.fetch = original;
    }
  });

  it('lists open merge requests for vibecode branches only', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue(response(200, [
      {
        id: 2,
        iid: 9,
        web_url: 'open-mr',
        state: 'opened',
        source_branch: 'vibecode/ticket-2-y',
      },
      {
        id: 3,
        iid: 10,
        web_url: 'other',
        state: 'opened',
        source_branch: 'feature',
      },
    ]));
    try {
      await expect(provider().listReviewRequests({ repoUrl: 'group/sub/repo' }))
        .resolves.toEqual([{ id: 2, number: 9, url: 'open-mr', state: 'open' }]);
      expect(global.fetch.mock.calls[0][0]).toContain('merge_requests?state=opened');
    } finally {
      global.fetch = original;
    }
  });
});

describe('Git provider pagination', () => {
  const response = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  });
  const forgejo = () => git.forgejo.createProvider({
    baseUrl: 'https://git.example.com', credential: 'token',
  }, 'forgejo');
  const giteaProvider = () => git.forgejo.createProvider({
    baseUrl: 'https://git.example.com', credential: 'token',
  }, 'gitea');
  const gitlab = () => git.gitlab.createProvider({
    baseUrl: 'https://gitlab.example.com', credential: 'token',
  });

  it('FR1: reads page 2 of Forgejo/Gitea branches and reviews', async () => {
    const firstBranches = Array.from({ length: 50 }, (_, i) => ({ name: `feature-${i}` }));
    firstBranches[49] = { name: 'vibecode/ticket-1-a' };
    const firstPulls = Array.from({ length: 50 }, (_, i) => ({
      id: i, number: i, head: { ref: `feature-${i}` }, state: 'open',
    }));
    firstPulls[49] = {
      id: 1, number: 7, html_url: 'page-1', head: { ref: 'vibecode/ticket-1-a' }, state: 'open',
    };
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(200, firstBranches))
      .mockResolvedValueOnce(response(200, [{ name: 'vibecode/ticket-2-b' }]))
      .mockResolvedValueOnce(response(200, firstPulls))
      .mockResolvedValueOnce(response(200, [{
        id: 2, number: 8, html_url: 'page-2', head: { ref: 'vibecode/ticket-2-b' }, state: 'open',
      }]));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const provider = forgejo();
      const repo = { repoUrl: 'acme/widgets', defaultBranch: 'main' };
      await expect(provider.listBranches(repo)).resolves.toEqual([
        'vibecode/ticket-1-a', 'vibecode/ticket-2-b',
      ]);
      await expect(provider.listReviewRequests(repo)).resolves.toEqual([
        { id: 1, number: 7, url: 'page-1', state: 'open' },
        { id: 2, number: 8, url: 'page-2', state: 'open' },
      ]);
      expect(fetchMock.mock.calls[0][0]).toContain('branches?limit=50&page=1');
      expect(fetchMock.mock.calls[1][0]).toContain('branches?limit=50&page=2');
      expect(fetchMock.mock.calls[2][0]).toContain('pulls?state=open&limit=50&page=1');
      expect(fetchMock.mock.calls[3][0]).toContain('pulls?state=open&limit=50&page=2');
    } finally {
      global.fetch = original;
    }
  });

  it('FR1: reuses an existing Forgejo/Gitea review found on page 2', async () => {
    const firstPulls = Array.from({ length: 50 }, (_, i) => ({
      id: i, number: i, head: { ref: `feature-${i}` }, state: 'open',
    }));
    const existing = {
      id: 9, number: 9, html_url: 'https://git.example.com/acme/widgets/pulls/9',
      head: { ref: 'vibecode/ticket-1-a' }, state: 'open',
    };
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(409, { message: 'already exists' }))
      .mockResolvedValueOnce(response(200, firstPulls))
      .mockResolvedValueOnce(response(200, [existing]));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const review = await forgejo().createReviewRequest(
        { repoUrl: 'acme/widgets', defaultBranch: 'main' },
        1, 'Change', 'vibecode/ticket-1-a', 'body');
      expect(review.number).toBe(9);
      expect(fetchMock.mock.calls[1][0]).toContain('page=1');
      expect(fetchMock.mock.calls[2][0]).toContain('page=2');
    } finally {
      global.fetch = original;
    }
  });

  it('reads a Forgejo/Gitea review request for checks and mergeability', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(response(200, {
      number: 2,
      state: 'open',
      merged: false,
      mergeable: true,
      html_url: 'https://git.example.com/acme/widgets/pulls/2',
      head: { ref: 'vibecode/ticket-1-a', sha: 'a'.repeat(40) },
      base: { ref: 'main', sha: 'b'.repeat(40) },
      merge_commit_sha: null,
    }));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const review = await forgejo().getReviewRequest({ repoUrl: 'acme/widgets' }, 2);
      expect(fetchMock.mock.calls[0][0])
        .toBe('https://git.example.com/api/v1/repos/acme/widgets/pulls/2');
      expect(review).toMatchObject({
        number: 2,
        branch: 'vibecode/ticket-1-a',
        headSha: 'a'.repeat(40),
        url: 'https://git.example.com/acme/widgets/pulls/2',
        state: 'open',
        merged: false,
        mergeable: true,
        mergeableState: null,
        baseBranch: 'main',
        baseSha: 'b'.repeat(40),
      });
    } finally {
      global.fetch = original;
    }
  });

  it('maps merged/missing Gitea reviews and supports the gitea id', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(200, {
        number: 3,
        state: 'closed',
        merged: true,
        merge_commit_sha: 'c'.repeat(40),
        html_url: 'https://git.example.com/acme/widgets/pulls/3',
        head: { ref: 'vibecode/ticket-2-b', sha: 'd'.repeat(40) },
        base: { ref: 'main', sha: 'b'.repeat(40) },
      }))
      .mockResolvedValueOnce(response(404, { message: 'not found' }));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const provider = git.forgejo.createProvider({
        baseUrl: 'https://git.example.com', credential: 'token',
      }, 'gitea');
      expect(provider.id).toBe('gitea');
      await expect(provider.getReviewRequest({ repoUrl: 'acme/widgets' }, 3))
        .resolves.toMatchObject({
          number: 3,
          state: 'closed',
          merged: true,
          mergeCommitSha: 'c'.repeat(40),
          branch: 'vibecode/ticket-2-b',
          headSha: 'd'.repeat(40),
        });
      await expect(provider.getReviewRequest({ repoUrl: 'acme/widgets' }, 404))
        .resolves.toBeNull();
    } finally {
      global.fetch = original;
    }
  });

  it('FR1: merges a Forgejo/Gitea review with the pinned head and returns the merge SHA', async () => {
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(200, {}))
      .mockResolvedValueOnce(response(200, {
        number: 8,
        state: 'closed',
        merged: true,
        merge_commit_sha: 'c'.repeat(40),
        html_url: 'https://git.example.com/acme/widgets/pulls/8',
        head: { ref: 'vibecode/ticket-1-a', sha: 'a'.repeat(40) },
        base: { ref: 'main', sha: 'b'.repeat(40) },
      }));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const provider = forgejo();
      expect(provider.capabilities).toMatchObject({
        supportsMerge: true,
        mergeMethods: ['merge', 'squash', 'rebase'],
      });
      await expect(provider.mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'squash',
        expectedHeadSha: 'a'.repeat(40),
        commitTitle: 'Merge title',
        commitMessage: 'Merge body',
      })).resolves.toEqual({
        merged: true,
        sha: 'c'.repeat(40),
        message: null,
        method: 'squash',
      });
      expect(fetchMock.mock.calls[0][0])
        .toBe('https://git.example.com/api/v1/repos/acme/widgets/pulls/8/merge');
      expect(fetchMock.mock.calls[0][1].method).toBe('POST');
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        Do: 'squash',
        head_commit_id: 'a'.repeat(40),
        MergeTitleField: 'Merge title',
        MergeMessageField: 'Merge body',
      });
      expect(fetchMock.mock.calls[1][0])
        .toBe('https://git.example.com/api/v1/repos/acme/widgets/pulls/8');
    } finally {
      global.fetch = original;
    }
  });

  it('FR1: maps Gitea merge methods, head mismatches, blocked and retryable errors', async () => {
    const original = global.fetch;
    try {
      global.fetch = jest.fn().mockResolvedValue(response(409, {
        message: 'head commit ID does not match',
      }));
      await expect(forgejo().mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'rebase',
        expectedHeadSha: 'a'.repeat(40),
      })).rejects.toMatchObject({ code: 'MERGE_HEAD_MOVED' });
      expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toMatchObject({ Do: 'rebase' });

      global.fetch = jest.fn().mockResolvedValue(response(405, {
        message: 'Pull request cannot be merged (https://user:pass@git.example.com secret-token-123)',
      }));
      const blockedProvider = git.forgejo.createProvider({
        baseUrl: 'https://git.example.com', credential: 'secret-token-123',
      }, 'gitea');
      await expect(blockedProvider.mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'merge',
      })).rejects.toMatchObject({
        code: 'MERGE_BLOCKED',
        details: { providerStatus: 405, state: 'blocked' },
      });
      try {
        await blockedProvider.mergeReview({ repoUrl: 'acme/widgets' }, 8, { method: 'merge' });
      } catch (error) {
        expect(error.message).toContain('Gitea refused the merge');
        expect(error.message).not.toContain('secret-token-123');
        expect(error.message).not.toContain('user:pass');
      }

      global.fetch = jest.fn().mockResolvedValue(response(500, { message: 'server error' }));
      await expect(giteaProvider().mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'merge',
      })).rejects.toMatchObject({
        code: 'MERGE_FAILED',
        details: { retryable: true, providerStatus: 500 },
      });

      global.fetch = jest.fn();
      await expect(forgejo().mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'octopus',
      })).rejects.toMatchObject({ code: 'MERGE_BLOCKED' });
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      global.fetch = original;
    }
  });

  it('FR1: fails closed when Gitea accepts the merge but the PR is not merged', async () => {
    const original = global.fetch;
    global.fetch = jest.fn()
      .mockResolvedValueOnce(response(200, {}))
      .mockResolvedValueOnce(response(200, {
        number: 8,
        state: 'open',
        merged: false,
        html_url: 'https://git.example.com/acme/widgets/pulls/8',
        head: { ref: 'vibecode/ticket-1-a', sha: 'a'.repeat(40) },
        base: { ref: 'main', sha: 'b'.repeat(40) },
      }));
    try {
      await expect(forgejo().mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'squash',
      })).rejects.toMatchObject({
        code: 'MERGE_BLOCKED',
        details: { state: 'blocked' },
      });
    } finally {
      global.fetch = original;
    }
  });

  it('FR1: fails closed when the post-merge read is missing or fails and stays retryable', async () => {
    const original = global.fetch;
    try {
      global.fetch = jest.fn()
        .mockResolvedValueOnce(response(200, {}))
        .mockResolvedValueOnce(response(404, { message: 'not found' }));
      await expect(forgejo().mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'squash',
      })).rejects.toMatchObject({
        code: 'MERGE_BLOCKED',
        details: { state: 'blocked' },
      });

      global.fetch = jest.fn()
        .mockResolvedValueOnce(response(200, {}))
        .mockResolvedValueOnce(response(500, { message: 'boom' }));
      await expect(forgejo().mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'squash',
      })).rejects.toMatchObject({
        code: 'MERGE_FAILED',
        details: { retryable: true },
      });

      global.fetch = jest.fn()
        .mockResolvedValueOnce(response(200, {}))
        .mockResolvedValueOnce(response(200, { number: 8, state: 'open' }));
      await expect(forgejo().mergeReview({ repoUrl: 'acme/widgets' }, 8, {
        method: 'squash',
      })).rejects.toMatchObject({
        code: 'MERGE_BLOCKED',
        details: { state: 'blocked' },
      });

      const provider = git.forgejo.createProvider({
        baseUrl: 'https://git.example.com', credential: 'secret-token-123',
      }, 'forgejo');
      jest.spyOn(provider, 'getReviewRequest')
        .mockRejectedValue(new Error('read failed secret-token-123'));
      global.fetch = jest.fn().mockResolvedValueOnce(response(200, {}));
      let readError;
      try {
        await provider.mergeReview({ repoUrl: 'acme/widgets' }, 8, { method: 'squash' });
      } catch (error) {
        readError = error;
      }
      expect(readError).toMatchObject({
        code: 'MERGE_FAILED',
        details: { retryable: true },
      });
      expect(readError.message).not.toContain('secret-token-123');
      expect(readError.message.length).toBeLessThanOrEqual(600);
    } finally {
      global.fetch = original;
    }
  });

  it('FR2: reads page 2 of GitLab branches and reviews', async () => {
    const firstBranches = Array.from({ length: 100 }, (_, i) => ({ name: `feature-${i}` }));
    firstBranches[99] = { name: 'vibecode/ticket-1-a' };
    const firstReviews = Array.from({ length: 100 }, (_, i) => ({
      id: i, iid: i, source_branch: `feature-${i}`, state: 'opened',
    }));
    firstReviews[99] = {
      id: 1, iid: 7, web_url: 'page-1', source_branch: 'vibecode/ticket-1-a', state: 'opened',
    };
    const fetchMock = jest.fn()
      .mockResolvedValueOnce(response(200, firstBranches))
      .mockResolvedValueOnce(response(200, [{ name: 'vibecode/ticket-2-b' }]))
      .mockResolvedValueOnce(response(200, firstReviews))
      .mockResolvedValueOnce(response(200, [{
        id: 2, iid: 8, web_url: 'page-2', source_branch: 'vibecode/ticket-2-b', state: 'opened',
      }]));
    const original = global.fetch;
    global.fetch = fetchMock;
    try {
      const provider = gitlab();
      const repo = { repoUrl: 'group/sub/repo', defaultBranch: 'main' };
      await expect(provider.listBranches(repo)).resolves.toEqual([
        'vibecode/ticket-1-a', 'vibecode/ticket-2-b',
      ]);
      await expect(provider.listReviewRequests(repo)).resolves.toEqual([
        { id: 1, number: 7, url: 'page-1', state: 'open' },
        { id: 2, number: 8, url: 'page-2', state: 'open' },
      ]);
      expect(fetchMock.mock.calls[0][0]).toContain('branches?per_page=100&page=1');
      expect(fetchMock.mock.calls[1][0]).toContain('branches?per_page=100&page=2');
      expect(fetchMock.mock.calls[2][0]).toContain('merge_requests?state=opened&per_page=100&page=1');
      expect(fetchMock.mock.calls[3][0]).toContain('merge_requests?state=opened&per_page=100&page=2');
    } finally {
      global.fetch = original;
    }
  });

  it('NFR1: stops the Forgejo branch loop at the page cap', async () => {
    const fullPage = Array.from({ length: 50 }, (_, i) => ({ name: `feature-${i}` }));
    const original = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue(response(200, fullPage));
    global.fetch = fetchMock;
    try {
      await expect(forgejo().listBranches({ repoUrl: 'acme/widgets' })).resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(50);
    } finally {
      global.fetch = original;
    }
  });

  it('NFR1: stops the Forgejo review loop at the page cap', async () => {
    const fullPage = Array.from({ length: 50 }, (_, i) => ({
      id: i, number: i, head: { ref: `feature-${i}` }, state: 'open',
    }));
    const original = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue(response(200, fullPage));
    global.fetch = fetchMock;
    try {
      await expect(forgejo().listReviewRequests({ repoUrl: 'acme/widgets' }))
        .resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(50);
    } finally {
      global.fetch = original;
    }
  });

  it('NFR1: stops the GitLab branch loop at the page cap', async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) => ({ name: `feature-${i}` }));
    const original = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue(response(200, fullPage));
    global.fetch = fetchMock;
    try {
      await expect(gitlab().listBranches({ repoUrl: 'group/sub/repo' }))
        .resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(50);
    } finally {
      global.fetch = original;
    }
  });

  it('NFR1: stops the GitLab review loop at the page cap', async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) => ({
      id: i, iid: i, source_branch: `feature-${i}`, state: 'opened',
    }));
    const original = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue(response(200, fullPage));
    global.fetch = fetchMock;
    try {
      await expect(gitlab().listReviewRequests({ repoUrl: 'group/sub/repo' }))
        .resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(50);
    } finally {
      global.fetch = original;
    }
  });
});
