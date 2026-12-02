import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { parseChecks, startChecks, summary } from './checks.ts';

const port = Number(process.env.PORT ?? 3000);
const version = process.env.APP_VERSION ?? 'dev';
const title = process.env.TITLE || 'Status';
const intervalMs = Math.max(10, Number(process.env.INTERVAL_SECONDS) || 60) * 1000;
const timeoutMs = Math.max(1, Number(process.env.TIMEOUT_SECONDS) || 5) * 1000;
const publicDir = resolve(import.meta.dirname, '../public');

const checks = parseChecks(process.env.CHECKS);
if (!checks.length) console.warn('No checks: set CHECKS to "Name=URL" entries.');
const { history, timer } = startChecks(checks, intervalMs, timeoutMs);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  const send = (code: number, type: string, body: string | Buffer) => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  const json = (body: unknown) => send(200, 'application/json', JSON.stringify(body));
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed');
  if (pathname === '/healthz') return send(200, 'text/plain', 'ok');
  if (pathname === '/version.json') return json({ version });
  if (pathname === '/api/status') return json({ title, intervalSeconds: intervalMs / 1000, checks: summary(history) });

  const file = resolve(publicDir, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(publicDir + sep) || !TYPES[extname(file)]) return send(404, 'text/plain', 'Not found');
  try {
    send(200, TYPES[extname(file)], readFileSync(file));
  } catch {
    send(404, 'text/plain', 'Not found');
  }
});

server.listen(port, () => console.log(`statustracker ${version} on :${port}, ${checks.length} checks every ${intervalMs / 1000}s`));

const stop = () => {
  clearInterval(timer);
  server.close(() => process.exit(0));
  server.closeAllConnections();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
