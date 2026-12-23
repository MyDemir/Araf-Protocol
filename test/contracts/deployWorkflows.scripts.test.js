// [TR] .github/scripts (ortak runtime env + vault/rewards adres çözümü) ve deploy workflow'larının yapısı.
//      Ağ yok: health testi yerel bir http sunucusu kullanır. Yalnız sahte değerler kullanılır.
// [EN] Shared workflow scripts and deploy workflow structure. No network; dummy values only.
const { expect } = require('chai');
const { ethers } = require('ethers');
const { spawnSync, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '../..');
const STAGE = path.join(ROOT, '.github/scripts/stage-runtime-env.sh');
const resolver = require('../../.github/scripts/resolve-rewards-addresses.js');

const A = (n) => ethers.getAddress('0x' + n.toString(16).padStart(40, 'a'));
const VAULT = A(1); const REWARDS = A(2); const ESCROW = A(3); const OTHER = A(4);

function runStage(cmd, env) {
  return spawnSync('bash', [STAGE, cmd], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
}

function runStageAsync(cmd, env) {
  return new Promise((resolve) => {
    const p = spawn('bash', [STAGE, cmd], { env: { PATH: process.env.PATH, ...env } });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const BASE_ENV = {
  MONGODB_URI: 'mongodb+srv://dummy', REDIS_URL: 'rediss://dummy', JWT_SECRET: 'j'.repeat(64),
  MASTER_ENCRYPTION_KEY: 'a'.repeat(64), BASE_SEPOLIA_RPC_URL: 'https://rpc.invalid', BASE_SEPOLIA_WS_RPC_URL: 'wss://rpc.invalid',
  ESCROW, USDT: A(5), USDC: A(6), DEPLOY_BLOCK: '123', FRONTEND_DOMAIN: 'app.example.org',
};

describe('workflow scripts: resolve-rewards-addresses.js', function () {
  it('EIP-55 checksum matches ethers for random addresses', function () {
    for (let i = 0; i < 50; i++) {
      const a = ethers.Wallet.createRandom().address;
      expect(resolver.toChecksumAddress(a.toLowerCase())).to.equal(a);
    }
  });

  it('normalizeAddress rejects zero, malformed and bad checksum; accepts lowercase', function () {
    expect(resolver.normalizeAddress('X', '')).to.equal(null);
    expect(() => resolver.normalizeAddress('X', '0x' + '0'.repeat(40))).to.throw(/zero address/);
    expect(() => resolver.normalizeAddress('X', '0x1234')).to.throw(/0x \+ 40 hex/);
    const good = ethers.Wallet.createRandom().address;
    const bad = good.slice(0, 2) + [...good.slice(2)].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join('');
    if (bad.slice(2) !== bad.slice(2).toLowerCase() && bad.slice(2) !== bad.slice(2).toUpperCase()) {
      expect(() => resolver.normalizeAddress('X', bad)).to.throw(/checksum/);
    }
    expect(resolver.normalizeAddress('X', good.toLowerCase())).to.equal(good);
  });

  const manifest = { chainId: 84532, escrow: ESCROW, vault: VAULT, rewards: REWARDS };
  const read = (m) => () => m;

  it('manifest mode: uses manifest, fails on conflicting variables unless ALLOW_VARS_REPLACE=true', function () {
    const env = { MODE: 'manifest', MANIFEST_PATH: 'x', ESCROW, EXPECTED_CHAIN_ID: '84532' };
    expect(resolver.resolveRewardsAddresses(env, read(manifest))).to.deep.equal({ vault: VAULT, rewards: REWARDS, source: 'manifest' });
    expect(resolver.resolveRewardsAddresses({ ...env, VAR_REVENUE_VAULT: VAULT.toLowerCase(), VAR_REWARDS: REWARDS }, read(manifest)).source).to.equal('manifest');
    const conflict = { ...env, VAR_REVENUE_VAULT: OTHER, VAR_REWARDS: A(7) };
    expect(() => resolver.resolveRewardsAddresses(conflict, read(manifest))).to.throw(/conflicts with repository variables/);
    expect(resolver.resolveRewardsAddresses({ ...conflict, ALLOW_VARS_REPLACE: 'true' }, read(manifest)).vault).to.equal(VAULT);
  });

  it('manifest mode: fails when manifest missing, bound to another escrow or wrong chain', function () {
    const env = { MODE: 'manifest', MANIFEST_PATH: 'x', ESCROW, EXPECTED_CHAIN_ID: '84532' };
    expect(() => resolver.resolveRewardsAddresses(env, read(null))).to.throw(/manifest is missing/);
    expect(() => resolver.resolveRewardsAddresses(env, read({ ...manifest, escrow: OTHER }))).to.throw(/!= deployed escrow/);
    expect(() => resolver.resolveRewardsAddresses(env, read({ ...manifest, chainId: 8453 }))).to.throw(/chainId/);
  });

  it('fallback mode: input overrides variables; pair must be complete; manifest conflict fails', function () {
    const env = { MODE: 'fallback', VAR_REVENUE_VAULT: VAULT, VAR_REWARDS: REWARDS };
    expect(resolver.resolveRewardsAddresses(env, read(null))).to.deep.equal({ vault: VAULT, rewards: REWARDS, source: 'vars' });
    expect(resolver.resolveRewardsAddresses({ ...env, INPUT_REVENUE_VAULT: OTHER, INPUT_REWARDS: A(7) }, read(null)).source).to.equal('input');
    expect(resolver.resolveRewardsAddresses({ MODE: 'fallback' }, read(null)).source).to.equal('none');
    expect(() => resolver.resolveRewardsAddresses({ MODE: 'fallback', VAR_REVENUE_VAULT: VAULT }, read(null))).to.throw(/set together/);
    expect(() => resolver.resolveRewardsAddresses({ ...env, MANIFEST_PATH: 'x' }, read({ ...manifest, vault: OTHER }))).to.throw(/conflicts with rewards manifest/);
  });

  it('CLI writes REVENUE_VAULT/REWARDS/REWARDS_SOURCE to GITHUB_ENV and exits 1 with ::error:: on conflict', function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'araf-wf-'));
    const ghEnv = path.join(dir, 'env');
    const mPath = path.join(dir, 'm.json');
    fs.writeFileSync(mPath, JSON.stringify(manifest));
    const cli = path.join(ROOT, '.github/scripts/resolve-rewards-addresses.js');
    const ok = spawnSync('node', [cli], { env: { PATH: process.env.PATH, GITHUB_ENV: ghEnv, MODE: 'manifest', MANIFEST_PATH: mPath, ESCROW }, encoding: 'utf8' });
    expect(ok.status).to.equal(0);
    expect(fs.readFileSync(ghEnv, 'utf8')).to.equal(`REVENUE_VAULT=${VAULT}\nREWARDS=${REWARDS}\nREWARDS_SOURCE=manifest\n`);
    const bad = spawnSync('node', [cli], { env: { PATH: process.env.PATH, MODE: 'manifest', MANIFEST_PATH: mPath, ESCROW, VAR_REVENUE_VAULT: OTHER, VAR_REWARDS: A(7) }, encoding: 'utf8' });
    expect(bad.status).to.equal(1);
    expect(bad.stderr).to.match(/::error::.*conflicts/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('workflow scripts: stage-runtime-env.sh', function () {
  it('fly-secret-lines: required set always; optional only when set; never ETHERSCAN_API_KEY', function () {
    const minimal = runStage('fly-secret-lines', { ...BASE_ENV, ETHERSCAN_API_KEY: 'should-not-leak' });
    expect(minimal.status, minimal.stderr).to.equal(0);
    const keys = minimal.stdout.trim().split('\n').map((l) => l.split('=')[0]);
    for (const k of ['NODE_ENV', 'MONGODB_URI', 'BASE_RPC_URL', 'BASE_WS_RPC_URL', 'ARAF_ESCROW_ADDRESS', 'ARAF_DEPLOYMENT_BLOCK', 'EXPECTED_CHAIN_ID', 'SIWE_DOMAIN']) expect(keys).to.include(k);
    for (const k of ['ARAF_REVENUE_VAULT_ADDRESS', 'ARAF_REWARDS_ADDRESS', 'LIVE_POLL_INTERVAL_MS', 'BASE_RPC_URL_FALLBACKS', 'ADMIN_WALLETS', 'RELAYER_PRIVATE_KEY']) expect(keys).to.not.include(k);
    expect(minimal.stdout).to.not.match(/ETHERSCAN|should-not-leak/);
    expect(minimal.stdout).to.include('EXPECTED_CHAIN_ID=84532');

    const full = runStage('fly-secret-lines', {
      ...BASE_ENV, REVENUE_VAULT: VAULT, REWARDS, LIVE_POLL_INTERVAL_MS: '15000', WORKER_BLOCK_BATCH_SIZE: '10',
      WORKER_REPLAY_BATCH_DELAY_MS: '250', BASE_SEPOLIA_RPC_URL_FALLBACKS: 'https://a.invalid, https://b.invalid', ADMIN_WALLETS: `${VAULT}, ${REWARDS}`,
    });
    expect(full.status, full.stderr).to.equal(0);
    for (const line of [`ARAF_REVENUE_VAULT_ADDRESS=${VAULT}`, `ARAF_REWARDS_ADDRESS=${REWARDS}`, 'LIVE_POLL_INTERVAL_MS=15000',
      'WORKER_BLOCK_BATCH_SIZE=10', 'WORKER_REPLAY_BATCH_DELAY_MS=250', 'BASE_RPC_URL_FALLBACKS=https://a.invalid,https://b.invalid',
      `ADMIN_WALLETS=${VAULT},${REWARDS}`]) expect(full.stdout.split('\n')).to.include(line);
  });

  it('BASE_SEPOLIA_WS_RPC_URL is optional: empty/unset is never staged, a set value is', function () {
    const { BASE_SEPOLIA_WS_RPC_URL, ...noWs } = BASE_ENV;
    for (const env of [noWs, { ...noWs, BASE_SEPOLIA_WS_RPC_URL: '' }]) {
      const r = runStage('fly-secret-lines', env);
      expect(r.status, r.stderr).to.equal(0);
      expect(r.stdout).to.not.include('BASE_WS_RPC_URL');
      expect(r.stdout).to.include('BASE_RPC_URL=https://rpc.invalid');
    }
    expect(runStage('fly-secret-lines', BASE_ENV).stdout.split('\n')).to.include(`BASE_WS_RPC_URL=${BASE_SEPOLIA_WS_RPC_URL}`);
  });

  it('both deploy workflows: WS URL is not required, but must be wss:// when set', function () {
    for (const f of ['deploy-base-sepolia.yml', 'deploy-runtime-base-sepolia.yml']) {
      const y = fs.readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8');
      const required = y.split('\n').filter((l) => /^\s*for n in .*do need "\$n"; done/.test(l));
      expect(required.join('\n'), f).to.include('BASE_SEPOLIA_RPC_URL').and.not.include('BASE_SEPOLIA_WS_RPC_URL');
      const check = y.split('\n').find((l) => l.includes('"$BASE_SEPOLIA_WS_RPC_URL" == wss://*'));
      expect(check, f).to.be.a('string');
      const run = (v) => spawnSync('bash', ['-c', `set -euo pipefail\n${check.trim()}`], { env: { PATH: process.env.PATH, BASE_SEPOLIA_WS_RPC_URL: v } }).status;
      expect(run(''), f).to.equal(0);
      expect(run('wss://rpc.invalid'), f).to.equal(0);
      expect(run('ws://rpc.invalid'), f).to.equal(1);
      expect(run('https://rpc.invalid'), f).to.equal(1);
    }
  });

  it('vercel-build-env: frontend names for vault and rewards', function () {
    const r = runStage('vercel-build-env', { ...BASE_ENV, REVENUE_VAULT: VAULT, REWARDS });
    expect(r.status, r.stderr).to.equal(0);
    const lines = r.stdout.trim().split('\n');
    expect(lines).to.include(`VITE_REVENUE_VAULT_ADDRESS=${VAULT}`);
    expect(lines).to.include(`VITE_REWARDS_ADDRESS=${REWARDS}`);
    expect(lines).to.include(`VITE_ESCROW_ADDRESS=${ESCROW}`);
    expect(r.stdout).to.not.match(/MONGODB|JWT|MASTER_ENCRYPTION/);
  });

  it('vercel-build-env: VITE_WALLETCONNECT_PROJECT_ID is written only when set', function () {
    const id = 'ab12cd34'.repeat(4);
    const empty = runStage('vercel-build-env', { ...BASE_ENV, VITE_WALLETCONNECT_PROJECT_ID: '' });
    expect(empty.status, empty.stderr).to.equal(0);
    expect(empty.stdout).to.not.match(/VITE_WALLETCONNECT_PROJECT_ID/);
    const unset = runStage('vercel-build-env', BASE_ENV);
    expect(unset.stdout).to.not.match(/VITE_WALLETCONNECT_PROJECT_ID/);
    const set = runStage('vercel-build-env', { ...BASE_ENV, VITE_WALLETCONNECT_PROJECT_ID: id });
    expect(set.stdout.split('\n')).to.include(`VITE_WALLETCONNECT_PROJECT_ID=${id}`);
  });

  it('vercel-build-env: warns on stderr (no value, stdout unchanged) when WalletConnect id is empty', function () {
    const empty = runStage('vercel-build-env', { ...BASE_ENV, VITE_WALLETCONNECT_PROJECT_ID: '' });
    expect(empty.status).to.equal(0);
    expect(empty.stderr).to.match(/::warning::VITE_WALLETCONNECT_PROJECT_ID boş/);
    expect(empty.stdout).to.not.match(/::warning|WALLETCONNECT/);
    const id = 'a'.repeat(32);
    const set = runStage('vercel-build-env', { ...BASE_ENV, VITE_WALLETCONNECT_PROJECT_ID: id });
    expect(set.stderr).to.not.match(/::warning::VITE_WALLETCONNECT/);
    expect(set.stderr).to.not.include(id);
    expect(set.stdout.split('\n')).to.include(`VITE_WALLETCONNECT_PROJECT_ID=${id}`);
    expect(empty.stdout).to.equal(set.stdout.replace(`VITE_WALLETCONNECT_PROJECT_ID=${id}\n`, ''));
  });

  it('both Vercel deploy workflows pass VITE_WALLETCONNECT_PROJECT_ID from repo variables', function () {
    for (const f of ['deploy-base-sepolia.yml', 'deploy-runtime-base-sepolia.yml']) {
      const y = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows', f), 'utf8');
      expect(y).to.include('VITE_WALLETCONNECT_PROJECT_ID: ${{ vars.VITE_WALLETCONNECT_PROJECT_ID }}');
    }
  });

  it('validate: rejects out-of-range/invalid optional vars and half-set vault/rewards', function () {
    expect(runStage('validate', BASE_ENV).status).to.equal(0);
    const cases = [
      { LIVE_POLL_INTERVAL_MS: '1000' }, { WORKER_BLOCK_BATCH_SIZE: '0' }, { WORKER_BLOCK_BATCH_SIZE: '2001' },
      { WORKER_REPLAY_BATCH_DELAY_MS: 'abc' }, { EXPECTED_CHAIN_ID: '8453' }, { ADMIN_WALLETS: '0x123' },
      { BASE_SEPOLIA_RPC_URL_FALLBACKS: 'http://plain.invalid' }, { REVENUE_VAULT: VAULT }, { REWARDS },
      { REVENUE_VAULT: '0x' + '0'.repeat(40), REWARDS }, { DEPLOY_BLOCK: '0' },
    ];
    for (const c of cases) {
      const r = runStage('validate', { ...BASE_ENV, ...c });
      expect(r.status, JSON.stringify(c)).to.equal(1);
      expect(r.stderr).to.match(/::error::/);
    }
    // Hata mesajı RPC URL değerini göstermez.
    const r = runStage('validate', { ...BASE_ENV, BASE_SEPOLIA_RPC_URL_FALLBACKS: 'http://secret-key.invalid' });
    expect(r.stderr).to.not.include('secret-key');
    expect(runStage('validate', { ...BASE_ENV, EXPECTED_CHAIN_ID: '84532', LIVE_POLL_INTERVAL_MS: '5000' }).status).to.equal(0);
  });

  describe('health', function () {
    let server; let base; let mode;
    before(async function () {
      server = http.createServer((req, res) => {
        if (req.url === '/health') { res.writeHead(mode === 'down' ? 500 : 200); return res.end('{"status":"ok"}'); }
        if (req.url === '/ready') {
          if (mode === 'degraded') { res.writeHead(503, { 'content-type': 'application/json' }); return res.end('{"ok":false,"degraded":true}'); }
          res.writeHead(200); return res.end('{"ok":true}');
        }
        res.writeHead(404); res.end();
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${server.address().port}`;
    });
    after(() => new Promise((r) => server.close(r)));
    const env = () => ({ HEALTH_BASE_URL: base, HEALTH_INITIAL_SLEEP: '0', HEALTH_RETRIES: '0', HEALTH_RETRY_DELAY: '0' });

    it('passes silently when /health and /ready are OK', async function () {
      mode = 'ok';
      const r = await runStageAsync('health', env());
      expect(r.status).to.equal(0);
      expect(r.stdout).to.include('/ready OK');
      expect(r.stdout).to.not.include('::warning::');
    });

    it('passes with ::warning:: when /ready is 503 degraded:true', async function () {
      mode = 'degraded';
      const r = await runStageAsync('health', env());
      expect(r.status).to.equal(0);
      expect(r.stdout).to.match(/::warning::.*DEGRADED/);
    });

    it('fails when /health is not 200', async function () {
      mode = 'down';
      const r = await runStageAsync('health', env());
      expect(r.status).to.equal(1);
      expect(r.stderr).to.match(/::error::.*\/health/);
    });
  });
});

describe('workflow scripts: check-rewards-binding.js (eth_call over fetch)', function () {
  const binding = require('../../.github/scripts/check-rewards-binding.js');
  const CLI = path.join(ROOT, '.github/scripts/check-rewards-binding.js');
  let server; let url; let state;
  const word = (addr) => '0x' + addr.slice(2).toLowerCase().padStart(64, '0');

  before(async function () {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const { id, params } = JSON.parse(body);
        const { to, data } = params[0];
        const key = `${to.toLowerCase()}:${data}`;
        res.writeHead(200, { 'content-type': 'application/json' });
        if (state.rpcError) return res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'boom' } }));
        const v = state.answers[key];
        if (!v) return res.end(JSON.stringify({ jsonrpc: '2.0', id, result: '0x' }));
        return res.end(JSON.stringify({ jsonrpc: '2.0', id, result: word(v) }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));

  const bound = () => ({
    [`${VAULT.toLowerCase()}:${binding.SEL.escrow}`]: ESCROW,
    [`${REWARDS.toLowerCase()}:${binding.SEL.escrow}`]: ESCROW,
    [`${REWARDS.toLowerCase()}:${binding.SEL.revenueVault}`]: VAULT,
  });

  function runCli(env) {
    return new Promise((resolve) => {
      const p = spawn('node', [CLI], { env: { PATH: process.env.PATH, BASE_SEPOLIA_RPC_URL: url, ESCROW, REVENUE_VAULT: VAULT, REWARDS, ...env } });
      let stdout = ''; let stderr = '';
      p.stdout.on('data', (d) => { stdout += d; });
      p.stderr.on('data', (d) => { stderr += d; });
      p.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  }

  it('selectors are computed from keccak256 and match ethers', function () {
    expect(binding.SEL.escrow).to.equal(ethers.id('escrow()').slice(0, 10));
    expect(binding.SEL.revenueVault).to.equal(ethers.id('revenueVault()').slice(0, 10));
  });

  it('bound -> ok; mismatch -> problems; read error -> problems', async function () {
    state = { answers: bound() };
    expect((await binding.checkRewardsBinding({ rpcUrl: url, escrow: ESCROW, vault: VAULT, rewards: REWARDS })).ok).to.equal(true);

    state = { answers: { ...bound(), [`${VAULT.toLowerCase()}:${binding.SEL.escrow}`]: OTHER } };
    let r = await binding.checkRewardsBinding({ rpcUrl: url, escrow: ESCROW, vault: VAULT, rewards: REWARDS });
    expect(r.ok).to.equal(false);
    expect(r.problems.join()).to.match(/vault\.escrow\(\)=.* expected/);

    state = { answers: { ...bound(), [`${REWARDS.toLowerCase()}:${binding.SEL.revenueVault}`]: OTHER } };
    r = await binding.checkRewardsBinding({ rpcUrl: url, escrow: ESCROW, vault: VAULT, rewards: REWARDS });
    expect(r.problems.join()).to.match(/rewards\.revenueVault\(\)/);

    state = { answers: {}, rpcError: true };
    r = await binding.checkRewardsBinding({ rpcUrl: url, escrow: ESCROW, vault: VAULT, rewards: REWARDS });
    expect(r.ok).to.equal(false);
    expect(r.readErrors.join()).to.match(/read failed/);
    expect(r.problems).to.deep.equal([]);

    state = { answers: {} }; // kod yok: '0x' sonucu
    r = await binding.checkRewardsBinding({ rpcUrl: url, escrow: ESCROW, vault: VAULT, rewards: REWARDS });
    expect(r.ok).to.equal(false);
  });

  it('CLI: error mode exits 1 on mismatch/read error, 0 when bound; clear mode empties vault/rewards in GITHUB_ENV', async function () {
    state = { answers: bound() };
    expect((await runCli({ ON_MISMATCH: 'error' })).status).to.equal(0);

    state = { answers: {}, rpcError: true };
    const bad = await runCli({ ON_MISMATCH: 'error' });
    expect(bad.status).to.equal(1);
    expect(bad.stderr).to.match(/::error::could not read binding from chain \(RPC unavailable\); NOT clearing anything/);
    expect(bad.stderr).to.not.include(url);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'araf-bind-'));
    const ghEnv = path.join(dir, 'env');
    state = { answers: { ...bound(), [`${REWARDS.toLowerCase()}:${binding.SEL.escrow}`]: OTHER } };
    const cleared = await runCli({ ON_MISMATCH: 'clear', GITHUB_ENV: ghEnv });
    expect(cleared.status).to.equal(0);
    expect(cleared.stdout).to.match(/::warning::.*deploy_rewards=true/);
    expect(fs.readFileSync(ghEnv, 'utf8')).to.equal('REVENUE_VAULT=\nREWARDS=\nREWARDS_UNBOUND=1\n');

    expect((await runCli({ ON_MISMATCH: 'error', REVENUE_VAULT: '', REWARDS: '' })).status).to.equal(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('unbound: Vercel build-env blanks vault/rewards and fly-secrets unsets stale Fly values (fake flyctl)', function () {
    const v = runStage('vercel-build-env', { ...BASE_ENV, REWARDS_UNBOUND: '1' });
    expect(v.status, v.stderr).to.equal(0);
    expect(v.stdout.split('\n')).to.include.members(['VITE_REVENUE_VAULT_ADDRESS=', 'VITE_REWARDS_ADDRESS=']);

    const runFly = (unsetVaultMsg) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'araf-fly-'));
      const log = path.join(dir, 'calls.log');
      fs.writeFileSync(path.join(dir, 'flyctl'), `#!/usr/bin/env bash
echo "$*" >> "${log}"
if [ "$1 $2" = "secrets import" ]; then cat >/dev/null; exit 0; fi
if [ "$1 $2" = "secrets unset" ] && [ "\${6:-}" = "ARAF_REVENUE_VAULT_ADDRESS" ]; then echo "${unsetVaultMsg}" >&2; exit 1; fi
exit 0
`, { mode: 0o755 });
      const r = spawnSync('bash', [STAGE, 'fly-secrets'], { env: { PATH: `${dir}:${process.env.PATH}`, ...BASE_ENV, FLY_APP_NAME: 'app', REWARDS_UNBOUND: '1' }, encoding: 'utf8' });
      const calls = fs.readFileSync(log, 'utf8');
      fs.rmSync(dir, { recursive: true, force: true });
      return { r, calls };
    };

    // "not found" tolere edilir; unset koşulsuz denenir, `secrets list` kullanılmaz.
    const ok = runFly('Error: secret ARAF_REVENUE_VAULT_ADDRESS not found');
    expect(ok.r.status, ok.r.stderr).to.equal(0);
    expect(ok.calls).to.include('secrets unset --stage -a app ARAF_REVENUE_VAULT_ADDRESS');
    expect(ok.calls).to.include('secrets unset --stage -a app ARAF_REWARDS_ADDRESS');
    expect(ok.calls).to.not.include('secrets list');
    expect(ok.r.stdout).to.not.match(/mongodb\+srv|rediss:/);

    // Başka hata: ::error:: ve iş durur.
    const bad = runFly('Error: unauthorized');
    expect(bad.r.status).to.equal(1);
    expect(bad.r.stderr).to.match(/::error::Could not unset stale Fly secret ARAF_REVENUE_VAULT_ADDRESS/);
  });

  it('binding: upper 12 bytes of the eth_call result must be zero; success writes REWARDS_BOUND=1', async function () {
    const binding = require('../../.github/scripts/check-rewards-binding.js');
    const dirty = '0x' + 'ff'.repeat(12) + ESCROW.slice(2).toLowerCase();
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const { id, params } = JSON.parse(body);
        const to = params[0].to.toLowerCase();
        const data = params[0].data;
        let result = '0x' + ESCROW.slice(2).toLowerCase().padStart(64, '0');
        if (to === REWARDS.toLowerCase() && data === binding.SEL.revenueVault) result = '0x' + VAULT.slice(2).toLowerCase().padStart(64, '0');
        if (srv.dirty && to === VAULT.toLowerCase()) result = dirty;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const u = `http://127.0.0.1:${srv.address().port}`;
    try {
      srv.dirty = false;
      expect((await binding.checkRewardsBinding({ rpcUrl: u, escrow: ESCROW, vault: VAULT, rewards: REWARDS })).ok).to.equal(true);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'araf-bound-'));
      const ghEnv = path.join(dir, 'env');
      await binding.cli({ ON_MISMATCH: 'error', BASE_SEPOLIA_RPC_URL: u, ESCROW, REVENUE_VAULT: VAULT, REWARDS, GITHUB_ENV: ghEnv });
      expect(fs.readFileSync(ghEnv, 'utf8')).to.equal('REWARDS_BOUND=1\n');
      fs.rmSync(dir, { recursive: true, force: true });

      srv.dirty = true;
      const r = await binding.checkRewardsBinding({ rpcUrl: u, escrow: ESCROW, vault: VAULT, rewards: REWARDS });
      expect(r.ok).to.equal(false);
      expect(r.readErrors.join()).to.match(/upper 12 bytes non-zero/);
      expect(r.problems).to.deep.equal([]);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });

  describe('RPC read errors vs real mismatch (retry, fallbacks, no clearing)', function () {
    const PRIMARY = 'https://primary.example/v2/SECRETKEY1';
    const FB0 = 'https://fb0.example/v2/SECRETKEY2';
    const FB1 = 'https://fb1.example/v2/SECRETKEY3';
    const URLS = [PRIMARY, FB0, FB1];
    const okAnswers = bound();
    const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    const answer = (to, data, answers) => {
      const v = answers[`${to.toLowerCase()}:${data}`];
      return jsonRes({ jsonrpc: '2.0', id: 1, result: v ? word(v) : '0x' });
    };
    // behaviour: (url, callIndexForUrl) => response | throws
    function makeFetch(behaviour, answers = okAnswers) {
      const calls = [];
      const counts = {};
      const fetchImpl = async (u, init) => {
        counts[u] = (counts[u] || 0) + 1;
        calls.push(u);
        const { to, data } = JSON.parse(init.body).params[0];
        const b = behaviour(u, counts[u]);
        if (b === 'ok') return answer(to, data, answers);
        if (b instanceof Error) throw b;
        return b;
      };
      return { fetchImpl, calls };
    }
    const sleeps = [];
    const sleep = async (ms) => { sleeps.push(ms); };
    const base = () => { sleeps.length = 0; return { escrow: ESCROW, vault: VAULT, rewards: REWARDS, sleep }; };
    const http429 = () => jsonRes({}, 429);

    function runCliInProc(env, opts) {
      const out = []; const err = [];
      const oLog = console.log; const oErr = console.error;
      console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => err.push(a.join(' '));
      return binding.cli({ ESCROW, REVENUE_VAULT: VAULT, REWARDS, BASE_SEPOLIA_RPC_URL: PRIMARY, ...env }, { sleep, ...opts })
        .then((status) => ({ status, out: out.join('\n'), err: err.join('\n') }))
        .finally(() => { console.log = oLog; console.error = oErr; });
    }
    const tmpEnv = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'araf-bind-'));
      return { dir, file: path.join(dir, 'env') };
    };

    it('429 then success on the same endpoint -> ok (retry with exponential backoff)', async function () {
      const { fetchImpl, calls } = makeFetch((u, n) => (n <= 2 ? http429() : 'ok'));
      const r = await binding.checkRewardsBinding({ ...base(), rpcUrl: PRIMARY, fetchImpl });
      expect(r.ok).to.equal(true);
      expect(r.readErrors).to.deep.equal([]);
      expect(sleeps).to.deep.equal([1000, 2000]);
      expect(new Set(calls)).to.deep.equal(new Set([PRIMARY]));
    });

    it('transient kinds: 5xx, network error, -32005, rate-limit message are retried', async function () {
      const kinds = [
        () => jsonRes({}, 503),
        () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }),
        () => jsonRes({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'limit exceeded' } }),
        () => jsonRes({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Rate limit reached' } }),
      ];
      for (const k of kinds) {
        const { fetchImpl } = makeFetch((u, n) => (n === 1 ? k() : 'ok'));
        const r = await binding.checkRewardsBinding({ ...base(), rpcUrl: PRIMARY, fetchImpl });
        expect(r.ok, String(r.readErrors)).to.equal(true);
        expect(sleeps).to.deep.equal([1000]);
      }
    });

    it('primary always 429, fallback succeeds -> ok', async function () {
      const { fetchImpl, calls } = makeFetch((u) => (u === PRIMARY ? http429() : 'ok'));
      const r = await binding.checkRewardsBinding({ ...base(), rpcUrl: PRIMARY, fallbackUrls: [FB0, FB1], fetchImpl });
      expect(r.ok).to.equal(true);
      expect(calls.filter((u) => u === PRIMARY)).to.have.length(5);
      expect(calls).to.include(FB0);
      expect(calls).to.not.include(FB1);
    });

    it('total backoff stays within the budget', async function () {
      const { fetchImpl } = makeFetch(() => http429());
      const r = await binding.checkRewardsBinding({ ...base(), rpcUrl: PRIMARY, fallbackUrls: [FB0, FB1], fetchImpl });
      expect(r.ok).to.equal(false);
      expect(sleeps.reduce((a, b) => a + b, 0)).to.be.at.most(30000);
    });

    it('hanging fetch honoring the abort signal times out, is retried, then falls back', async function () {
      const { fetchImpl, calls } = makeFetch((u) => (u === PRIMARY ? 'hang' : 'ok'));
      const hanging = (u, init) => {
        if (u !== PRIMARY) return fetchImpl(u, init);
        calls.push(u);
        return new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        });
      };
      const r = await binding.checkRewardsBinding({
        ...base(), rpcUrl: PRIMARY, fallbackUrls: [FB0], fetchImpl: hanging, requestTimeoutMs: 20, maxAttempts: 2,
      });
      expect(r.ok, String(r.readErrors)).to.equal(true);
      expect(calls.filter((u) => u === PRIMARY)).to.have.length(2);
      expect(calls).to.include(FB0);
      expect(sleeps).to.deep.equal([1000]);
    });

    it('parseFallbacks keeps only https:// entries', function () {
      expect(binding.parseFallbacks(` ${FB0} , http://insecure.example , ,ftp://x, ${FB1}`)).to.deep.equal([FB0, FB1]);
      expect(binding.parseFallbacks(undefined)).to.deep.equal([]);
    });

    it('all endpoints failing: clear mode exits 1, writes NOTHING to GITHUB_ENV; error mode exits 1; no URL in output', async function () {
      const { dir, file } = tmpEnv();
      const fb = `${FB0},${FB1}`;
      for (const mode of ['clear', 'error']) {
        const { fetchImpl } = makeFetch(() => http429());
        const r = await runCliInProc({ ON_MISMATCH: mode, GITHUB_ENV: file, BASE_SEPOLIA_RPC_URL_FALLBACKS: fb }, { fetchImpl });
        expect(r.status, mode).to.equal(1);
        expect(r.err).to.match(/::error::could not read binding from chain \(RPC unavailable\); NOT clearing anything/);
        expect(r.err + r.out).to.not.match(/NOT bound/);
        for (const u of URLS) expect(r.err + r.out).to.not.include(u);
        expect(r.err + r.out).to.not.match(/SECRETKEY|example/);
        expect(r.err).to.include('[fallback[1]]');
      }
      expect(fs.existsSync(file)).to.equal(false);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('network error message does not leak the URL', async function () {
      const leaky = new TypeError(`request to ${PRIMARY} failed`);
      const { fetchImpl } = makeFetch(() => leaky);
      const r = await runCliInProc({ ON_MISMATCH: 'error' }, { fetchImpl });
      expect(r.status).to.equal(1);
      expect(r.err).to.not.match(/SECRETKEY|primary\.example/);
    });

    it('real mismatch keeps old behaviour: error -> exit 1; clear -> warning + clearing', async function () {
      const answers = { ...okAnswers, [`${REWARDS.toLowerCase()}:${binding.SEL.escrow}`]: OTHER };
      const { dir, file } = tmpEnv();
      let m = makeFetch(() => 'ok', answers);
      let r = await runCliInProc({ ON_MISMATCH: 'error', GITHUB_ENV: file }, { fetchImpl: m.fetchImpl });
      expect(r.status).to.equal(1);
      expect(r.err).to.match(/::error::vault\/rewards are NOT bound/);
      expect(fs.existsSync(file)).to.equal(false);

      m = makeFetch(() => 'ok', answers);
      r = await runCliInProc({ ON_MISMATCH: 'clear', GITHUB_ENV: file }, { fetchImpl: m.fetchImpl });
      expect(r.status).to.equal(0);
      expect(r.out).to.match(/::warning::.*deploy_rewards=true/);
      expect(fs.readFileSync(file, 'utf8')).to.equal('REVENUE_VAULT=\nREWARDS=\nREWARDS_UNBOUND=1\n');
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('revert / invalid result is NOT retried, goes to readErrors, no fallback, nothing cleared', async function () {
      const dirty = '0x' + 'ff'.repeat(12) + ESCROW.slice(2).toLowerCase();
      const cases = [
        () => jsonRes({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted' } }),
        () => jsonRes({ jsonrpc: '2.0', id: 1, result: dirty }),
        () => jsonRes({ jsonrpc: '2.0', id: 1, result: '0x' }),
        () => jsonRes({}, 400),
      ];
      for (const c of cases) {
        const { fetchImpl, calls } = makeFetch(() => c());
        const res = await binding.checkRewardsBinding({ ...base(), rpcUrl: PRIMARY, fallbackUrls: [FB0], fetchImpl });
        expect(res.ok).to.equal(false);
        expect(res.problems).to.deep.equal([]);
        expect(res.readErrors).to.have.length(3);
        expect(sleeps).to.deep.equal([]);
        expect(calls).to.have.length(3); // one call per check, no retries
        expect(calls).to.not.include(FB0);
      }
      const { dir, file } = tmpEnv();
      const { fetchImpl } = makeFetch(() => jsonRes({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted' } }));
      const r = await runCliInProc({ ON_MISMATCH: 'clear', GITHUB_ENV: file }, { fetchImpl });
      expect(r.status).to.equal(1);
      expect(fs.existsSync(file)).to.equal(false);
      fs.rmSync(dir, { recursive: true, force: true });
    });
  });
});

describe('deploy workflows (YAML structure)', function () {
  const load = (f) => yaml.load(fs.readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8'));

  it('all workflows parse as YAML with jobs', function () {
    for (const f of fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((x) => /\.ya?ml$/.test(x))) {
      const wf = load(f);
      expect(wf, f).to.be.an('object');
      expect(wf.jobs, f).to.be.an('object');
    }
  });

  it('deploy-base-sepolia: deploy_rewards defaults to false; confirm input; rewards step guarded; order is escrow -> rewards -> resolve -> verify', function () {
    const wf = load('deploy-base-sepolia.yml');
    const inputs = wf.on.workflow_dispatch.inputs;
    expect(inputs.deploy_rewards).to.include({ type: 'boolean', default: false });
    expect(inputs.confirm_redeploy_rewards).to.include({ type: 'string', default: '' });
    const steps = wf.jobs.deploy.steps;
    const idx = (name) => steps.findIndex((s) => s.name === name);
    const rewards = steps[idx('Deploy revenue vault + rewards (optional)')];
    expect(rewards.if).to.equal('${{ inputs.deploy_rewards }}');
    expect(rewards.env.CONFIRM_REDEPLOY_REWARDS).to.equal('${{ inputs.confirm_redeploy_rewards }}');
    expect(rewards.run).to.include('scripts/deployRewards.js');
    expect(idx('Deploy contracts to Base Sepolia')).to.be.lessThan(idx('Deploy revenue vault + rewards (optional)'));
    expect(idx('Deploy revenue vault + rewards (optional)')).to.be.lessThan(idx('Resolve revenue vault + rewards addresses'));
    expect(idx('Resolve revenue vault + rewards addresses')).to.be.lessThan(idx('Verify contracts on BaseScan (experimental)'));
    const validate = steps[idx('Validate required config')].run;
    expect(validate).to.include('confirm_redeploy_rewards=YES');
    expect(validate).to.include('FINAL_TREASURY_ADDRESS');
    for (const s of steps) if (s.run && s.shell === 'bash' && s.run.includes('\n')) expect(s.run, s.name).to.match(/set -euo pipefail/);
  });

  it('deploy-base-sepolia: registry none + dolu ARAF_ESCROW_ADDRESS variable ilk kurulum sayilmaz (K4-02)', function () {
    const step = load('deploy-base-sepolia.yml').jobs.deploy.steps.find((s) => s.name === 'Read escrow registry state');
    expect(step.env.VAR_ESCROW_ADDRESS).to.equal('${{ vars.ARAF_ESCROW_ADDRESS }}');
    const run = (state, varEscrow) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'k402-'));
      fs.mkdirSync(path.join(dir, '.github/scripts'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.github/scripts/escrow-registry.js'), `console.log('registry_state=${state}');\n`);
      const envFile = path.join(dir, 'gh_env');
      fs.writeFileSync(envFile, '');
      const r = spawnSync('bash', ['-c', step.run], {
        cwd: dir,
        env: { PATH: process.env.PATH, GITHUB_ENV: envFile, VAR_ESCROW_ADDRESS: varEscrow },
        encoding: 'utf8',
      });
      const out = { status: r.status, text: `${r.stdout}${r.stderr}`, env: fs.readFileSync(envFile, 'utf8') };
      fs.rmSync(dir, { recursive: true, force: true });
      return out;
    };
    const blocked = run('none', ESCROW);
    expect(blocked.status).to.equal(1);
    expect(blocked.text).to.include('::error::');
    expect(blocked.text).to.include('escrow-registry-adopt.yml');
    expect(blocked.text).to.include('GH_VARIABLES_TOKEN');
    expect(blocked.env).to.equal('');
    const first = run('none', '');
    expect(first.status).to.equal(0);
    expect(first.env).to.include('REGISTRY_STATE=none');
    const active = run('ACTIVE', ESCROW);
    expect(active.status).to.equal(0);
    expect(active.env).to.include('REGISTRY_STATE=ACTIVE');
  });

  it('guard-mode: only the pre-rotation call sets GUARD_MODE_ONLY; all other calls also require ok=true', function () {
    const calls = [];
    for (const f of fs.readdirSync(path.join(ROOT, '.github/workflows')).filter((x) => /\.ya?ml$/.test(x))) {
      const wf = load(f);
      for (const job of Object.values(wf.jobs)) {
        for (const s of job.steps || []) {
          if (!String(s.run || '').includes('stage-runtime-env.sh guard-mode')) continue;
          const only = { ...wf.env, ...job.env, ...s.env }.GUARD_MODE_ONLY;
          calls.push([f, s.name, only ?? null]);
          if (s.name !== 'Deploy backend to Fly' || f !== 'deploy-base-sepolia.yml') expect(s.run, `${f} ${s.name}`).to.not.include('GUARD_MODE_ONLY');
        }
      }
    }
    expect(calls).to.have.deep.members([
      ['deploy-base-sepolia.yml', 'Deploy backend to Fly', '1'],
      ['deploy-base-sepolia.yml', 'Verify registry guard mode (enforce)', null],
      ['deploy-runtime-base-sepolia.yml', 'Verify registry guard mode (enforce)', null],
      ['rotate-escrow.yml', 'Verify registry guard mode (enforce)', null],
    ]);
  });

  it('both deploy workflows share the same Fly/Vercel/health script and secret list; ETHERSCAN never reaches Fly', function () {
    for (const [f, job] of [['deploy-base-sepolia.yml', 'deploy'], ['deploy-runtime-base-sepolia.yml', 'runtime-deploy']]) {
      const steps = load(f).jobs[job].steps;
      const by = (n) => steps.find((s) => s.name === n);
      const fly = by('Stage backend secrets on Fly');
      expect(fly.run, f).to.include('stage-runtime-env.sh fly-secrets');
      expect(Object.keys(fly.env)).to.include.members(['BASE_SEPOLIA_RPC_URL_FALLBACKS', 'ADMIN_WALLETS', 'LIVE_POLL_INTERVAL_MS', 'WORKER_BLOCK_BATCH_SIZE', 'WORKER_REPLAY_BATCH_DELAY_MS', 'EXPECTED_CHAIN_ID']);
      expect(fly.env.BASE_SEPOLIA_RPC_URL_FALLBACKS).to.match(/secrets\./);
      expect(fly.env.LIVE_POLL_INTERVAL_MS).to.match(/vars\./);
      expect(JSON.stringify(fly)).to.not.match(/ETHERSCAN|BASESCAN/);
      expect(by('Check backend health').run, f).to.include('stage-runtime-env.sh health');
      expect(by('Deploy frontend to Vercel').run, f).to.include('stage-runtime-env.sh vercel-deploy');
    }
    const fly1 = load('deploy-base-sepolia.yml').jobs.deploy.steps.find((s) => s.name === 'Stage backend secrets on Fly').env;
    const fly2 = load('deploy-runtime-base-sepolia.yml').jobs['runtime-deploy'].steps.find((s) => s.name === 'Stage backend secrets on Fly').env;
    expect(fly2).to.deep.equal(fly1);
  });

  it('rewards binding check: main workflow error in manifest mode / clear in fallback; runtime always error', function () {
    const main = load('deploy-base-sepolia.yml').jobs.deploy.steps.find((s) => s.name === 'Resolve revenue vault + rewards addresses');
    expect(main.run).to.include('stage-runtime-env.sh rewards-binding');
    expect(main.env.ON_MISMATCH).to.equal("${{ inputs.deploy_rewards && 'error' || 'clear' }}");
    expect(main.env.BASE_SEPOLIA_RPC_URL).to.match(/secrets\.BASE_SEPOLIA_RPC_URL/);
    const rt = load('deploy-runtime-base-sepolia.yml').jobs['runtime-deploy'].steps.find((s) => s.name === 'Resolve fixed Base Sepolia deployment values');
    expect(rt.run).to.include('stage-runtime-env.sh rewards-binding');
    expect(rt.env.ON_MISMATCH).to.equal('error');
    const summary = load('deploy-base-sepolia.yml').jobs.deploy.steps.find((s) => s.name === 'Print deployment summary').run;
    expect(summary).to.include('REWARDS_UNBOUND');
    expect(summary).to.include('deploy_rewards=true ile yeniden çalıştırın');
    const steps = load('deploy-base-sepolia.yml').jobs.deploy.steps;
    const persist = steps.find((s) => s.name === 'Persist deployment variables').run;
    expect(persist).to.include('"${REWARDS_BOUND:-}" = "1"');
    const up = steps.find((s) => s.name === 'Upload rewards manifest on failure');
    expect(up.uses).to.match(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(up.if).to.equal('${{ failure() && inputs.deploy_rewards }}');
    expect(up.with.path).to.equal('contracts/deployments/base-sepolia-rewards.json');
    const idx = (n) => steps.findIndex((s) => s.name === n);
    expect(idx('Upload rewards manifest on failure')).to.equal(idx('Deploy revenue vault + rewards (optional)') + 1);
  });
});
