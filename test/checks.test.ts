import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { parseChecks, probe, startChecks, summary } from '../src/checks.ts';

const listen = (s: Server | ReturnType<typeof httpServer>) =>
  new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as { port: number }).port)));

test('parseChecks reads Name=URL entries split by newlines or commas', () => {
  const checks = parseChecks(' Cards = http://cards.svc/healthz ,\nGame Server=tcp://mc.svc:25565\n\n');
  assert.deepEqual(checks.map((c) => [c.name, c.url.href]), [
    ['Cards', 'http://cards.svc/healthz'],
    ['Game Server', 'tcp://mc.svc:25565'],
  ]);
  assert.deepEqual(parseChecks(undefined), []);
});

test('parseChecks reads an optional public link after the URL', () => {
  const [c] = parseChecks('Cards=http://cards.svc/healthz   https://cards.example.com/');
  assert.equal(c.url.href, 'http://cards.svc/healthz');
  assert.equal(c.link, 'https://cards.example.com/');
  assert.throws(() => parseChecks('A=http://x javascript:alert(1)'), /link/);
  assert.throws(() => parseChecks('A=http://x https://y https://z'), /more than/);
});

test('parseChecks refuses bad entries', () => {
  assert.throws(() => parseChecks('http://no-name'), /no name|Name=URL/);
  assert.throws(() => parseChecks('A=not a url'), /Name=URL/);
  assert.throws(() => parseChecks('A=ftp://x'), /http/);
  assert.throws(() => parseChecks('A=tcp://x'), /port/);
  assert.throws(() => parseChecks('A=http://x,A=http://y'), /twice/);
});

test('probe: http status, redirect, closed port, tcp', async () => {
  const http = httpServer((req, res) => {
    res.writeHead(req.url === '/down' ? 503 : req.url === '/moved' ? 302 : 200, { location: '/' });
    res.end();
  });
  const hp = await listen(http);
  const tcp = createServer((s) => s.end());
  const tp = await listen(tcp);
  const check = (url: string) => probe({ name: 'x', url: new URL(url) }, 1000);

  assert.equal((await check(`http://127.0.0.1:${hp}/`)).up, true);
  assert.equal((await check(`http://127.0.0.1:${hp}/moved`)).up, true);
  const down = await check(`http://127.0.0.1:${hp}/down`);
  assert.deepEqual([down.up, down.detail], [false, 'HTTP 503']);
  assert.equal((await check(`tcp://127.0.0.1:${tp}`)).up, true);

  http.closeAllConnections();
  await new Promise((r) => http.close(r));
  await new Promise((r) => tcp.close(r));
  const closed = await check(`http://127.0.0.1:${hp}/`);
  assert.deepEqual([closed.up, closed.detail], [false, 'ECONNREFUSED']);
  const tcpClosed = await check(`tcp://127.0.0.1:${tp}`);
  assert.deepEqual([tcpClosed.up, tcpClosed.detail], [false, 'ECONNREFUSED']);
});

test('summary exposes names and results, never URLs', async () => {
  const { history, timer, ready } = startChecks(parseChecks('Secret=http://127.0.0.1:1/hidden-path https://public.example/'), 60_000, 500);
  await ready;
  clearInterval(timer);
  const [s] = summary(history);
  assert.equal(s.name, 'Secret');
  assert.equal(s.link, 'https://public.example/');
  assert.equal(s.up, false);
  assert.equal(s.uptime, 0);
  assert.deepEqual(s.recent, [0]);
  assert.doesNotMatch(JSON.stringify(summary(history)), /127\.0\.0\.1|hidden-path/);
});
