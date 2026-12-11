// End-to-end tests: run the real cft command against a fake Cloudflare (OAuth + API).
// Run with: npm test   (or: node --test test/)
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { after, before, test } = require('node:test');

const CFT = path.join(__dirname, '..', 'bin', 'cft');
const ACCOUNT = { id: 'acc1', name: 'Test Account' };
const ZONES = [
  { id: 'zone1', name: 'example.com', status: 'active' },
  { id: 'zone2', name: 'other.dev', status: 'active' },
];

/** In-memory Cloudflare with just enough of the OAuth and API surface for cft. */
function fakeCloudflare() {
  const state = {
    challenges: new Map(), // code → PKCE challenge
    accessTokens: new Set(),
    refreshTokens: new Set(),
    tunnels: [],
    configs: {},
    dns: [{ id: 'rec-existing', zone: 'zone1', type: 'A', name: 'taken.example.com', content: '1.2.3.4' }],
    revoked: [],
    org: null, // Zero Trust organization; null until "enabled"
    idps: [],
    policies: {},
    apps: {},
  };
  const issue = () => {
    const access = `at-${crypto.randomUUID()}`;
    const refresh = `rt-${crypto.randomUUID()}`;
    state.accessTokens.add(access);
    state.refreshTokens.add(refresh);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'bearer' };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    const raw = await new Promise((resolve) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk)).on('end', () => resolve(data));
    });
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const ok = (result) => send(200, { success: true, errors: [], result });
    const fail = (status, message) => send(status, { success: false, errors: [{ code: status, message }] });

    // OAuth
    if (url.pathname === '/oauth2/token') {
      const form = new URLSearchParams(raw);
      if (form.get('grant_type') === 'authorization_code') {
        const challenge = state.challenges.get(form.get('code'));
        const computed = crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
        if (!challenge || challenge !== computed) return send(400, { error: 'invalid_grant' });
        state.challenges.delete(form.get('code'));
        return send(200, issue());
      }
      if (form.get('grant_type') === 'refresh_token' && state.refreshTokens.delete(form.get('refresh_token'))) {
        return send(200, issue());
      }
      return send(400, { error: 'invalid_grant' });
    }
    if (url.pathname === '/oauth2/revoke') {
      state.revoked.push(new URLSearchParams(raw).get('token'));
      return send(200, {});
    }

    // API (Bearer token required)
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    if (!state.accessTokens.has(token)) return fail(401, 'Authentication error');
    const route = `${req.method} ${url.pathname.replace(/^\/client\/v4/, '')}`;
    const body = raw ? JSON.parse(raw) : undefined;
    let m;

    if (route === 'GET /user') return ok({ email: 'me@example.com' });
    if (route === 'GET /accounts') return ok(url.searchParams.get('page') === '1' ? [ACCOUNT] : []);
    if (route === 'GET /zones') return ok(url.searchParams.get('page') === '1' ? ZONES : []);
    if ((m = route.match(/^GET \/zones\/(\w+)\/dns_records$/))) {
      return ok(state.dns.filter((r) => r.zone === m[1] && r.name === url.searchParams.get('name')));
    }
    if ((m = route.match(/^POST \/zones\/(\w+)\/dns_records$/))) {
      const record = { id: `rec-${crypto.randomUUID()}`, zone: m[1], ...body };
      state.dns.push(record);
      return ok(record);
    }
    if ((m = route.match(/^DELETE \/zones\/\w+\/dns_records\/([\w-]+)$/))) {
      state.dns = state.dns.filter((r) => r.id !== m[1]);
      return ok({ id: m[1] });
    }
    if (route === `GET /accounts/${ACCOUNT.id}/cfd_tunnel`) {
      return ok(state.tunnels.filter((t) => t.name === url.searchParams.get('name')));
    }
    if (route === `POST /accounts/${ACCOUNT.id}/cfd_tunnel`) {
      assert.equal(body.config_src, 'cloudflare');
      const tunnel = { id: crypto.randomUUID(), name: body.name, status: 'healthy', connections: [] };
      state.tunnels.push(tunnel);
      return ok(tunnel);
    }
    if ((m = route.match(/^(GET|DELETE) \/accounts\/acc1\/cfd_tunnel\/([\w-]+)(\/\w+)?$/))) {
      const tunnel = state.tunnels.find((t) => t.id === m[2]);
      if (!tunnel) return fail(404, 'Tunnel not found');
      if (m[3] === '/token') return ok(`token-for-${tunnel.id}`);
      if (m[3] === '/connections') return ok(null);
      if (m[1] === 'DELETE') {
        state.tunnels = state.tunnels.filter((t) => t !== tunnel);
        return ok(tunnel);
      }
      return ok(tunnel);
    }
    if ((m = route.match(/^PUT \/accounts\/acc1\/cfd_tunnel\/([\w-]+)\/configurations$/))) {
      state.configs[m[1]] = body.config;
      return ok({ config: body.config });
    }
    // Zero Trust / Access
    if (route === `GET /accounts/${ACCOUNT.id}/access/organizations`) {
      return state.org ? ok(state.org) : fail(404, 'access.api.error.not_found');
    }
    if (route === `GET /accounts/${ACCOUNT.id}/access/identity_providers`) {
      return ok(url.searchParams.get('page') === '1' ? state.idps : []);
    }
    if (route === `POST /accounts/${ACCOUNT.id}/access/identity_providers`) {
      const idp = { id: crypto.randomUUID(), ...body };
      state.idps.push(idp);
      return ok(idp);
    }
    if ((m = route.match(/^(GET|POST) \/accounts\/acc1\/access\/apps\/([\w-]+)\/ca$/))) {
      const app = state.apps[m[2]];
      if (!app) return fail(404, 'Not found');
      if (m[1] === 'GET') return app.ca ? ok(app.ca) : fail(404, 'No CA');
      app.ca = { id: crypto.randomUUID(), public_key: `ecdsa-sha2-nistp256 AAAA${m[2]} open-ssh-ca@cloudflareaccess.org` };
      return ok(app.ca);
    }
    if ((m = route.match(/^(POST|PUT|DELETE) \/accounts\/acc1\/access\/(policies|apps)(?:\/([\w-]+))?$/))) {
      const store = state[m[2]];
      if (m[1] === 'POST') {
        const item = { id: crypto.randomUUID(), ...body };
        store[item.id] = item;
        return ok(item);
      }
      if (!store[m[3]]) return fail(404, 'Not found');
      if (m[1] === 'DELETE') {
        delete store[m[3]];
        return ok({ id: m[3] });
      }
      store[m[3]] = { ...store[m[3]], ...body, id: m[3] };
      return ok(store[m[3]]);
    }
    return fail(404, `Not faked: ${route}`);
  });
  return { server, state };
}

let fake;
let home;
let env;

function run(args, { onStdout } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CFT, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      onStdout?.(stdout);
    });
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

const readConfig = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
const tunnelId = () => readConfig().tunnel.id;
const ingress = () => fake.state.configs[tunnelId()].ingress;

before(async () => {
  fake = fakeCloudflare();
  await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${fake.server.address().port}`;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-'));
  env = {
    ...process.env,
    NO_COLOR: '1',
    CFT_HOME: home,
    CFT_NO_BROWSER: '1',
    CFT_NO_SERVICE: '1',
    CFT_CLOUDFLARED: '/usr/local/bin/cloudflared-fake',
    CFT_SSH_CONFIG: path.join(home, 'ssh_config'),
    CFT_SSHD_DIR: path.join(home, 'sshd'),
    CFT_NO_SUDO: '1',
    CFT_FAKE_DARWIN: '1', // exercise the macOS login-name aliases on every platform
    CFT_CLIENT_ID: 'test-client',
    CFT_CALLBACK_PORT: String(20000 + Math.floor(Math.random() * 20000)),
    CFT_API_BASE: `${base}/client/v4`,
    CFT_OAUTH_AUTHORIZE_URL: `${base}/oauth2/auth`,
    CFT_OAUTH_TOKEN_URL: `${base}/oauth2/token`,
    CFT_OAUTH_REVOKE_URL: `${base}/oauth2/revoke`,
  };
});

after(() => {
  fake.server.close();
  fs.rmSync(home, { recursive: true, force: true });
});

test('commands that need a sign-in say so', async () => {
  const result = await run(['init']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Not signed in/);
});

test('login: browser OAuth with PKCE, then picks the only account', async () => {
  let answered = false;
  const result = await run(['login'], {
    // Play the browser: read the printed authorize URL and follow the redirect back to cft.
    onStdout: async (out) => {
      const match = out.match(/(http:\/\/127\.0\.0\.1:\d+\/oauth2\/auth\?\S+)/);
      if (!match || answered) return;
      answered = true;
      const authorize = new URL(match[1]);
      const params = authorize.searchParams;
      assert.equal(params.get('client_id'), 'test-client');
      assert.equal(params.get('code_challenge_method'), 'S256');
      assert.match(params.get('scope'), /argotunnel\.write/);
      assert.match(params.get('scope'), /dns\.write/);
      fake.state.challenges.set('code-123', params.get('code_challenge'));
      const callback = new URL(params.get('redirect_uri'));
      callback.search = new URLSearchParams({ code: 'code-123', state: params.get('state') }).toString();
      const page = await fetch(callback);
      assert.equal(page.status, 200);
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Signed in to Cloudflare account Test Account/);
  const credentials = JSON.parse(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8'));
  assert.match(credentials.accessToken, /^at-/);
  assert.equal(fs.statSync(path.join(home, 'credentials.json')).mode & 0o777, 0o600);
});

test('login rejects a callback with the wrong state', async () => {
  // Uses a separate home so the signed-in state above is untouched.
  const otherHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cft-test-'));
  const port = String(Number(env.CFT_CALLBACK_PORT) + 1);
  let answered = false;
  const child = spawn(process.execPath, [CFT, 'login'], { env: { ...env, CFT_HOME: otherHome, CFT_CALLBACK_PORT: port } });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.on('data', async (chunk) => {
    stdout += chunk;
    if (answered || !/oauth2\/auth/.test(stdout)) return;
    answered = true;
    await fetch(`http://localhost:${port}/oauth/callback?code=x&state=forged`).catch(() => {});
  });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 1);
  assert.match(stderr, /state mismatch/);
  assert.equal(fs.existsSync(path.join(otherHome, 'credentials.json')), false);
  fs.rmSync(otherHome, { recursive: true, force: true });
});

test('init creates a remotely managed tunnel and saves its token', async () => {
  const result = await run(['init', '--domain', 'example.com', '--name', 'cft-test']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(readConfig().domain, 'example.com');
  assert.equal(readConfig().tunnel.name, 'cft-test');
  assert.equal(fs.readFileSync(path.join(home, 'tunnel.token'), 'utf8').trim(), `token-for-${tunnelId()}`);
  assert.deepEqual(ingress(), [{ service: 'http_status:404' }]);

  // Running init again adopts the same tunnel instead of creating another.
  const again = await run(['init', '--name', 'cft-test']);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(fake.state.tunnels.length, 1);
});

test('domains lists the account domains and domain switches the default', async () => {
  const list = await run(['domains']);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /\* example\.com \(default\)/);
  assert.match(list.stdout, /other\.dev/);
  assert.equal((await run(['domain', 'other.dev'])).code, 0);
  assert.equal(readConfig().domain, 'other.dev');
  assert.match((await run(['domain', 'nope.org'])).stderr, /not in any active zone/);
  assert.equal((await run(['domain', 'example.com'])).code, 0);
});

test('add publishes a port on the default domain', async () => {
  const result = await run(['add', 'api', '3000']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /https:\/\/api\.example\.com → http:\/\/localhost:3000/);
  const record = fake.state.dns.find((r) => r.name === 'api.example.com');
  assert.equal(record.type, 'CNAME');
  assert.equal(record.content, `${tunnelId()}.cfargotunnel.com`);
  assert.equal(record.proxied, true);
  assert.deepEqual(ingress()[0], { hostname: 'api.example.com', service: 'http://localhost:3000' });
});

test('add accepts a full hostname on another domain and a URL', async () => {
  const result = await run(['add', 'app.other.dev', 'https://localhost:8443']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fake.state.dns.find((r) => r.name === 'app.other.dev').zone, 'zone2');
  assert.equal(ingress().length, 3);
  assert.deepEqual(ingress().at(-1), { service: 'http_status:404' });
});

test('add refuses to overwrite an existing DNS record unless --force', async () => {
  const refused = await run(['add', 'taken', '4000']);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /already has a DNS record/);
  assert.ok(fake.state.dns.some((r) => r.id === 'rec-existing'));

  const forced = await run(['add', 'taken', '4000', '--force']);
  assert.equal(forced.code, 0, forced.stderr);
  assert.ok(!fake.state.dns.some((r) => r.id === 'rec-existing'));
});

test('add rejects duplicates, bad names and bad services', async () => {
  assert.match((await run(['add', 'api', '3001'])).stderr, /already exists/);
  assert.match((await run(['add', 'bad_name!', '3000'])).stderr, /not a valid hostname/);
  assert.match((await run(['add', 'web', 'not a port'])).stderr, /not a port or service URL/);
  assert.match((await run(['add', 'x.unknown.org', '3000'])).stderr, /not in any active zone/);
});

test('edit changes the service without touching DNS', async () => {
  const before = fake.state.dns.length;
  const result = await run(['edit', 'api', '4000']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(ingress()[0].service, 'http://localhost:4000');
  assert.equal(fake.state.dns.length, before);
});

test('ls lists routes', async () => {
  const result = await run(['ls']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /https:\/\/api\.example\.com\s+http:\/\/localhost:4000/);
  assert.match(result.stdout, /https:\/\/app\.other\.dev/);
});

test('an expired access token is refreshed automatically', async () => {
  const file = path.join(home, 'credentials.json');
  const credentials = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...credentials, expiresAt: Date.now() - 1000 }));
  const result = await run(['whoami']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /me@example\.com/);
  assert.notEqual(JSON.parse(fs.readFileSync(file, 'utf8')).accessToken, credentials.accessToken);
});

test('rm removes the route and only DNS records that point at the tunnel', async () => {
  // Someone repointed app.other.dev elsewhere: rm must not delete that record.
  const record = fake.state.dns.find((r) => r.name === 'app.other.dev');
  record.content = 'somewhere-else.example.net';
  const result = await run(['rm', 'app.other.dev']);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(fake.state.dns.some((r) => r.name === 'app.other.dev'));
  assert.ok(!ingress().some((r) => r.hostname === 'app.other.dev'));

  const removed = await run(['rm', 'taken']);
  assert.equal(removed.code, 0, removed.stderr);
  assert.ok(!fake.state.dns.some((r) => r.name === 'taken.example.com'));
});

test('sync rebuilds DNS and routes from ~/.cft', async () => {
  fake.state.dns = fake.state.dns.filter((r) => r.name !== 'api.example.com');
  fake.state.configs = {};
  const result = await run(['sync']);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(fake.state.dns.some((r) => r.name === 'api.example.com'));
  assert.equal(ingress()[0].hostname, 'api.example.com');
});

test('add 22 --raw publishes a plain SSH tunnel', async () => {
  const result = await run(['add', 'box', '22', '--raw']);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(ingress().some((r) => r.hostname === 'box.example.com' && r.service === 'ssh://localhost:22'));
  assert.match(result.stdout, /Plain SSH tunnel/);
  assert.equal(Object.keys(fake.state.apps).length, 0);
  assert.equal((await run(['rm', 'box'])).code, 0);
});

test('add 22 runs the full SSH setup (needs Zero Trust)', async () => {
  const result = await run(['add', 'box', '22']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Zero Trust is not set up/);
});

test('ssh-setup asks for Zero Trust when it is not enabled', async () => {
  const result = await run(['ssh-setup']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Zero Trust is not set up/);
  assert.ok(!readConfig().routes.some((r) => r.hostname === 'ssh.example.com'));
});

test('ssh-setup publishes SSH with a browser terminal limited to your email', async () => {
  fake.state.org = { name: 'test', auth_domain: 'test.cloudflareaccess.com' };
  const result = await run(['ssh-setup']);
  assert.equal(result.code, 0, result.stderr);

  assert.ok(ingress().some((r) => r.hostname === 'ssh.example.com' && r.service === 'ssh://localhost:22'));
  assert.equal(fake.state.idps.filter((idp) => idp.type === 'onetimepin').length, 1);
  const [app] = Object.values(fake.state.apps);
  assert.equal(app.type, 'ssh');
  assert.equal(app.domain, 'ssh.example.com');
  const policy = fake.state.policies[app.policies[0].id];
  assert.equal(policy.decision, 'allow');
  assert.deepEqual(policy.include, [{ email: { email: 'me@example.com' } }]);
  assert.match(result.stdout, /https:\/\/ssh\.example\.com/);
  assert.match(result.stdout, /cft ssh-client ssh\.example\.com/);
  // "me" (from me@example.com) is not a user here, so it becomes another login name for this account.
  assert.match(result.stdout, /me is now another login name for/);
  assert.deepEqual(readConfig().sshAliases, ['me']);

  // The SSH server trusts the app's certificate authority and maps the email to this user.
  const sshd = env.CFT_SSHD_DIR;
  const user = os.userInfo().username;
  assert.equal(fs.readFileSync(path.join(sshd, 'cft', 'trusted_ca.pub'), 'utf8'), `${app.ca.public_key}\n`);
  assert.equal(fs.readFileSync(path.join(sshd, 'cft', 'principals', user), 'utf8'), 'me\n');
  const dropIn = fs.readFileSync(path.join(sshd, 'sshd_config.d', '200-cft.conf'), 'utf8');
  assert.match(dropIn, new RegExp(`TrustedUserCAKeys ${path.join(sshd, 'cft', 'trusted_ca.pub')}`));
  assert.match(dropIn, new RegExp(`AuthorizedPrincipalsFile ${path.join(sshd, 'cft', 'principals', '%u')}`));

  // Running it again with other emails updates the same app and policy.
  const again = await run(['ssh-setup', '--email', 'a@x.com,B@y.com']);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(Object.keys(fake.state.apps).length, 1);
  assert.equal(Object.keys(fake.state.policies).length, 1);
  assert.equal(fake.state.idps.length, 1);
  assert.deepEqual(Object.values(fake.state.policies)[0].include, [
    { email: { email: 'a@x.com' } },
    { email: { email: 'b@y.com' } },
  ]);
  // Same certificate authority (not a new one), principals follow the new emails.
  assert.equal(Object.values(fake.state.apps)[0].ca.public_key, fs.readFileSync(path.join(env.CFT_SSHD_DIR, 'cft', 'trusted_ca.pub'), 'utf8').trim());
  assert.equal(fs.readFileSync(path.join(env.CFT_SSHD_DIR, 'cft', 'principals', os.userInfo().username), 'utf8'), 'a\nb\n');
  // Aliases follow the allowed emails; "me" is no longer managed.
  assert.deepEqual(readConfig().sshAliases, ['a', 'b']);
});

test('add <name> 22 is the same as ssh-setup once Zero Trust is on', async () => {
  const result = await run(['add', 'box', '22']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /SSH published at box\.example\.com/);
  const app = Object.values(fake.state.apps).find((a) => a.domain === 'box.example.com');
  assert.equal(app.type, 'ssh');
  assert.ok(app.ca, 'certificate authority created');
  assert.equal((await run(['rm', 'box'])).code, 0);
  assert.ok(!Object.values(fake.state.apps).some((a) => a.domain === 'box.example.com'));
});

test('rm also deletes the Access app and policy', async () => {
  const result = await run(['rm', 'ssh']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(Object.keys(fake.state.apps).length, 0);
  assert.equal(Object.keys(fake.state.policies).length, 0);
  assert.ok(!fake.state.dns.some((r) => r.name === 'ssh.example.com'));
  assert.deepEqual(readConfig().sshAliases, []);
  // No SSH routes left: the SSH server config added by cft is gone.
  assert.equal(fs.existsSync(path.join(env.CFT_SSHD_DIR, 'cft')), false);
  assert.equal(fs.existsSync(path.join(env.CFT_SSHD_DIR, 'sshd_config.d', '200-cft.conf')), false);
});

test('ssh-client adds, updates and removes its block in ~/.ssh/config', async () => {
  const file = env.CFT_SSH_CONFIG;
  fs.writeFileSync(file, 'Host work\n  HostName 10.0.0.1\n');

  assert.equal((await run(['ssh-client', 'ssh.example.com'])).code, 0);
  assert.equal((await run(['ssh-client', 'ssh.example.com'])).code, 0); // no duplicate
  let text = fs.readFileSync(file, 'utf8');
  assert.equal(text.match(/# BEGIN cft ssh\.example\.com/g).length, 1);
  assert.match(text, /Host ssh\.example\.com\n  ProxyCommand \/usr\/local\/bin\/cloudflared-fake access ssh --hostname %h/);
  assert.ok(text.indexOf('# BEGIN cft') < text.indexOf('Host work'), 'cft block comes first');
  assert.match(text, /Host work\n  HostName 10\.0\.0\.1/);

  assert.equal((await run(['ssh-client', 'ssh.example.com', '--all'])).code, 0);
  assert.match(fs.readFileSync(file, 'utf8'), /Host \*\.example\.com\n/);

  assert.equal((await run(['ssh-client', 'ssh.example.com', '--remove'])).code, 0);
  assert.equal((await run(['ssh-client', 'example.com', '--all', '--remove'])).code, 0);
  text = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /cft/);
  assert.equal(text, 'Host work\n  HostName 10.0.0.1\n');
});

test('destroy deletes DNS records and the tunnel', async () => {
  const result = await run(['destroy', '--yes']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fake.state.tunnels.length, 0);
  assert.ok(!fake.state.dns.some((r) => r.name === 'api.example.com'));
  assert.equal(readConfig().routes.length, 0);
});

test('logout revokes the tokens and forgets them', async () => {
  const result = await run(['logout']);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(fake.state.revoked.length >= 1);
  assert.equal(fs.existsSync(path.join(home, 'credentials.json')), false);
});
