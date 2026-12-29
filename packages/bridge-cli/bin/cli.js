#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8'));

const REPO = 'Nicholas8889/job-hunting';
const VERSION = pkg.version;
const TAG = `bridge-v${VERSION}`;
const MAX_BYTES = 60 * 1024 * 1024;
const ALLOWED_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

// Populated automatically by .github/workflows/bridge-release.yml at publish time
// for dual-root SHA-256 verification alongside checksums.txt.
const PINNED_SHA256 = {
  'win32-x64': 'd0c2e47e1a000751c4a2454adf54bfdd7eeea68ffb35cb868b3ccdf5a3097a9c',
  'darwin-arm64': '2224028105279f7ae2506970141d2cf6a88d2be96baf486a65de313c9edc2de2',
  'darwin-x64': '7731d065cebebaf898302d6910f80156d20d648ac90cfba7ac33078a82d68b10',
  'linux-x64': '1fbb4e50a5f10596a2bce16be24459e87792215afdc516684dbfd2bb2f5be0cd',
  'linux-arm64': 'd9b28e4e7e5ebdfb842582e8c017d4876bf3d2f7685f24189372cb5770700f0a',
};

const PLATFORM_MAP = {
  'win32-x64': 'jh-bridge-windows-amd64.exe',
  'darwin-arm64': 'jh-bridge-darwin-arm64',
  'darwin-x64': 'jh-bridge-darwin-amd64',
  'linux-x64': 'jh-bridge-linux-amd64',
  'linux-arm64': 'jh-bridge-linux-arm64',
};

function getBinDir() {
  if (process.env.JH_BRIDGE_DIR) {
    return path.join(process.env.JH_BRIDGE_DIR, 'bin');
  }
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'JobHuntingBridge', 'bin');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'JobHuntingBridge', 'bin');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'jobhunting-bridge', 'bin');
}

function fetchHttps(urlStr, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      return reject(new Error('Too many redirects while downloading bridge binary'));
    }
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) {
      return reject(new Error(`Blocked download host/protocol: ${urlStr}`));
    }
    const req = https.get(u, { timeout: 30_000, headers: { 'User-Agent': `jh-bridge/${VERSION}` } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(fetchHttps(res.headers.location, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed (${res.statusCode}) for ${urlStr}`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BYTES) {
          req.destroy(new Error('Downloaded binary exceeds 60 MB safety limit'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Download timed out')));
    req.on('error', reject);
  });
}

function parseChecksum(checksumsText, assetName) {
  for (const line of checksumsText.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2 && parts[1].replace(/^\*/, '') === assetName) {
      return parts[0].toLowerCase();
    }
  }
  return null;
}

function installedVersionMatches(binPath) {
  if (!fs.existsSync(binPath)) return false;
  const res = spawnSync(binPath, ['version', '--json'], { encoding: 'utf-8', timeout: 5000 });
  if (res.status !== 0) return false;
  try {
    const parsed = JSON.parse(res.stdout.trim());
    return parsed.version === VERSION;
  } catch {
    return false;
  }
}

async function ensureBinary() {
  const key = `${process.platform}-${process.arch}`;
  const assetName = PLATFORM_MAP[key];
  if (!assetName) {
    throw new Error(`Unsupported platform/arch: ${key}. Supported: ${Object.keys(PLATFORM_MAP).join(', ')}`);
  }

  const binDir = getBinDir();
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const targetName = process.platform === 'win32' ? 'jh-bridge.exe' : 'jh-bridge';
  const binPath = path.join(binDir, targetName);

  if (installedVersionMatches(binPath)) {
    return binPath;
  }

  const baseUrl = `https://github.com/${REPO}/releases/download/${TAG}`;
  console.log(`[jh-bridge] Downloading ${assetName} (${TAG})...`);
  const [checksumsBuf, binBuf] = await Promise.all([
    fetchHttps(`${baseUrl}/checksums.txt`),
    fetchHttps(`${baseUrl}/${assetName}`),
  ]);

  const actualHash = crypto.createHash('sha256').update(binBuf).digest('hex').toLowerCase();
  const releaseHash = parseChecksum(checksumsBuf.toString('utf-8'), assetName);
  if (!releaseHash || actualHash !== releaseHash) {
    throw new Error(`SHA-256 verification failed against checksums.txt (expected ${releaseHash}, got ${actualHash})`);
  }
  const pinnedHash = PINNED_SHA256[key];
  if (pinnedHash && actualHash !== pinnedHash.toLowerCase()) {
    throw new Error(`SHA-256 mismatch against pinned npm manifest hash (expected ${pinnedHash}, got ${actualHash})`);
  }

  const tmpPath = `${binPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, binBuf, { mode: 0o600 });
  if (process.platform !== 'win32') {
    fs.chmodSync(tmpPath, 0o755);
  }
  fs.renameSync(tmpPath, binPath);
  console.log(`[jh-bridge] Verified & installed at ${binPath}`);
  return binPath;
}

ensureBinary()
  .then((binPath) => {
    const child = spawnSync(binPath, process.argv.slice(2), { stdio: 'inherit' });
    process.exit(child.status ?? 0);
  })
  .catch((err) => {
    console.error(`[jh-bridge] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
