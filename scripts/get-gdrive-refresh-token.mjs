#!/usr/bin/env node
/**
 * One-time local helper to obtain a Google Drive OAuth2 refresh_token
 * with minimal `drive.file` scope (access ONLY to files created by this app).
 *
 * Usage (on your own laptop with a browser):
 *   GOOGLE_DRIVE_CLIENT_ID="xxx.apps.googleusercontent.com" \
 *   GOOGLE_DRIVE_CLIENT_SECRET="GOCSPX-xxx" \
 *   node scripts/get-gdrive-refresh-token.mjs
 *
 * Optional:
 *   GOOGLE_DRIVE_FOLDER_NAME="job-hunting-storage"
 *   PORT=53682
 */
import crypto from 'node:crypto';
import http from 'node:http';

const CLIENT_ID = process.env.GOOGLE_DRIVE_CLIENT_ID?.trim() ?? '';
const CLIENT_SECRET = process.env.GOOGLE_DRIVE_CLIENT_SECRET?.trim() ?? '';
const FOLDER_NAME = process.env.GOOGLE_DRIVE_FOLDER_NAME?.trim() || 'job-hunting-storage';
const PORT = Number(process.env.PORT || 53682);
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error(
    'Missing GOOGLE_DRIVE_CLIENT_ID or GOOGLE_DRIVE_CLIENT_SECRET.\n' +
      'Example:\n' +
      '  GOOGLE_DRIVE_CLIENT_ID="..." GOOGLE_DRIVE_CLIENT_SECRET="..." node scripts/get-gdrive-refresh-token.mjs'
  );
  process.exit(1);
}

const state = crypto.randomBytes(16).toString('hex');
const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
authUrl.searchParams.set('client_id', CLIENT_ID);
authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('scope', SCOPE);
authUrl.searchParams.set('access_type', 'offline');
authUrl.searchParams.set('prompt', 'consent');
authUrl.searchParams.set('state', state);

console.log('\n1. Buka URL ini di browser kamu lalu izinkan akses drive.file:\n');
console.log(authUrl.toString());
console.log(`\n2. Menunggu callback di ${REDIRECT_URI} ...\n`);

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    if (reqUrl.pathname !== '/callback') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const errParam = reqUrl.searchParams.get('error');
    if (errParam) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`OAuth error: ${errParam}`);
      server.close();
      process.exit(1);
    }
    if (reqUrl.searchParams.get('state') !== state) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('State mismatch');
      return;
    }
    const code = reqUrl.searchParams.get('code');
    if (!code) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Missing authorization code');
      return;
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.refresh_token) {
      throw new Error(
        `Token exchange failed (${tokenRes.status}): ${JSON.stringify(tokenData).slice(0, 300)}`
      );
    }

    // Create dedicated storage folder once so GOOGLE_DRIVE_FOLDER_ID is ready
    const folderRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        name: FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    const folderData = await folderRes.json();
    const folderId = folderRes.ok && folderData.id ? folderData.id : '';

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Berhasil! Kembali ke terminal kamu untuk melihat command gcloud.');

    console.log('\nBerhasil mendapatkan refresh_token!\n');
    console.log('Jalankan command ini untuk mengaktifkan Google Drive storage di Cloud Run:\n');
    console.log(
      `gcloud run services update job-hunting --project=eastern-agency-t6t0w --region=asia-east1 ` +
        `--update-env-vars="BLOB_DRIVER=gdrive,GOOGLE_DRIVE_CLIENT_ID=${CLIENT_ID},GOOGLE_DRIVE_CLIENT_SECRET=${CLIENT_SECRET},GOOGLE_DRIVE_REFRESH_TOKEN=${tokenData.refresh_token}` +
        (folderId ? `,GOOGLE_DRIVE_FOLDER_ID=${folderId}` : '') +
        `" --quiet\n`
    );
    console.log('Simpan credential ini baik-baik (jangan di-commit ke git).\n');
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('Error:', err instanceof Error ? err.message : err);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal error — cek terminal.');
    server.close();
    process.exit(1);
  }
});

server.listen(PORT, '127.0.0.1');
