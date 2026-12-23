// [TR] VITE_BASE_BUILDER_CODE, Vercel build-env listesine yalnız doluyken yazılır; iki workflow da repo variable'dan geçirir.
// [EN] VITE_BASE_BUILDER_CODE reaches the Vercel build-env list only when set; both workflows pass it from repo variables.
const { expect } = require('chai');
const { ethers } = require('ethers');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const STAGE = path.join(ROOT, '.github/scripts/stage-runtime-env.sh');

const A = (n) => ethers.getAddress('0x' + n.toString(16).padStart(40, 'a'));

function runStage(cmd, env) {
  return spawnSync('bash', [STAGE, cmd], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
}

const BASE_ENV = { ESCROW: A(3), USDT: A(5), USDC: A(6), FRONTEND_DOMAIN: 'app.example.org' };

describe('workflow scripts: VITE_BASE_BUILDER_CODE build-env', function () {
  it('is omitted when empty or unset', function () {
    for (const env of [BASE_ENV, { ...BASE_ENV, VITE_BASE_BUILDER_CODE: '' }]) {
      const r = runStage('vercel-build-env', env);
      expect(r.status, r.stderr).to.equal(0);
      expect(r.stdout).to.not.match(/VITE_BASE_BUILDER_CODE/);
    }
  });

  it('is written as NAME=VALUE when set', function () {
    const r = runStage('vercel-build-env', { ...BASE_ENV, VITE_BASE_BUILDER_CODE: 'bc_dummy123' });
    expect(r.status, r.stderr).to.equal(0);
    expect(r.stdout.split('\n')).to.include('VITE_BASE_BUILDER_CODE=bc_dummy123');
  });

  it('both Vercel deploy workflows pass it from repo variables', function () {
    for (const f of ['deploy-base-sepolia.yml', 'deploy-runtime-base-sepolia.yml']) {
      const y = fs.readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8');
      expect(y).to.include('VITE_BASE_BUILDER_CODE: ${{ vars.VITE_BASE_BUILDER_CODE }}');
    }
  });
});
