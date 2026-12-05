import { connect } from 'node:net';
import type { Store } from './store.ts';

export interface Check {
  /** Unique key: `Group/Name`, or `Name` without a group. History is stored under it. */
  id: string;
  name: string;
  group?: string;
  url: URL;
  /** Public page for the service, shown as a link. Unlike `url`, it is published. */
  link?: string;
  /** JSON endpoint with a `version` field, read while the check is up. */
  version?: URL;
  /** `url` is a Prometheus `/api/v1/alerts` endpoint: down while an alert whose name matches is firing. */
  alerts?: RegExp;
}

export interface Result {
  at: number;
  up: boolean;
  ms: number;
  /** HTTP status, or the error that stopped the check. Never the URL: the page is public. */
  detail: string;
}

const httpUrl = (s: string) => /^https?:\/\//.test(s) && URL.canParse(s);

/**
 * Parses CHECKS: `[Group/]Name=URL [LINK] [version=URL]` entries separated by newlines or commas.
 * URLs are http(s):// (up = any status below 400, redirects not followed) or tcp://host:port (up = connects).
 * LINK is the public http(s) page the name links to; version= is a JSON endpoint whose `version` is shown.
 * alerts=REGEX makes URL a Prometheus /api/v1/alerts endpoint: down while a matching alertname is firing.
 */
export function parseChecks(raw: string | undefined): Check[] {
  const checks: Check[] = [];
  for (const entry of (raw ?? '').split(/[\n,]/)) {
    const line = entry.trim();
    if (!line) continue;
    const eq = line.indexOf('=');
    const id = line.slice(0, eq).trim();
    const slash = id.indexOf('/');
    const group = slash > 0 ? id.slice(0, slash).trim() : undefined;
    const name = id.slice(slash + 1).trim();
    const [target, ...extra] = line.slice(eq + 1).trim().split(/\s+/);
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      throw new Error(`CHECKS: "${line}" is not Name=URL`);
    }
    if (eq < 1 || !name) throw new Error(`CHECKS: "${line}" has no name`);
    if (!['http:', 'https:', 'tcp:'].includes(url.protocol)) throw new Error(`CHECKS: ${id} must be http://, https:// or tcp://`);
    if (url.protocol === 'tcp:' && !url.port) throw new Error(`CHECKS: ${id} needs a port (tcp://host:port)`);
    const check: Check = { id, name, group, url };
    for (const token of extra) {
      if (token.startsWith('version=')) {
        if (check.version || !httpUrl(token.slice(8))) throw new Error(`CHECKS: ${id} version= must be one http(s) URL`);
        check.version = new URL(token.slice(8));
      } else if (token.startsWith('alerts=')) {
        if (check.alerts || url.protocol === 'tcp:') throw new Error(`CHECKS: ${id} alerts= needs one http(s) URL`);
        try {
          check.alerts = new RegExp(token.slice(7));
        } catch {
          throw new Error(`CHECKS: ${id} alerts= is not a valid regex`);
        }
      } else {
        if (check.link || !httpUrl(token)) throw new Error(`CHECKS: ${id} link must be one http(s) URL`);
        check.link = token;
      }
    }
    if (checks.some((c) => c.id === id)) throw new Error(`CHECKS: ${id} is listed twice`);
    checks.push(check);
  }
  return checks;
}

function tcp(url: URL, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: url.hostname, port: Number(url.port), timeout: timeoutMs });
    socket.once('connect', () => { socket.destroy(); resolve('open'); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('timeout')); });
    socket.once('error', reject);
  });
}

export async function probe(check: Check, timeoutMs: number): Promise<Result> {
  const start = performance.now();
  const at = Date.now();
  const done = (up: boolean, detail: string) => ({ at, up, ms: Math.round(performance.now() - start), detail });
  try {
    if (check.url.protocol === 'tcp:') return done(true, await tcp(check.url, timeoutMs));
    const res = await fetch(check.url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (check.alerts && res.ok) {
      const body = (await res.json()) as { data?: { alerts?: { state?: string; labels?: { alertname?: string } }[] } };
      const list = body?.data?.alerts;
      if (!Array.isArray(list)) return done(false, 'not an alerts API');
      const firing = list.filter((a) => a.state === 'firing' && check.alerts!.test(a.labels?.alertname ?? '')).length;
      return done(firing === 0, firing ? `${firing} firing` : 'none firing');
    }
    await res.body?.cancel();
    return done(res.status < 400 && !check.alerts, `HTTP ${res.status}`);
  } catch (e) {
    // Codes only: messages can name the host.
    const err = e as Error & { code?: string; cause?: { code?: string } };
    return done(false, err.name === 'TimeoutError' || err.message === 'timeout' ? 'timeout' : err.code ?? err.cause?.code ?? 'error');
  }
}

/** The `version` field of a JSON endpoint, or undefined. Shown publicly, so only a short plain string. */
export async function readVersion(url: URL, timeoutMs: number): Promise<string | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const v = res.ok ? (await res.json())?.version : undefined;
    return typeof v === 'string' && /^[\w.+-]{1,32}$/.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export interface Runner {
  store: Store;
  intervalMs: number;
  timeoutMs: number;
  /** Called with every result, after it is stored. */
  onResult?: (check: Check, r: Result) => void;
}

/** Probes every check now and then every `intervalMs`, storing each result. */
export function startChecks(checks: Check[], { store, intervalMs, timeoutMs, onResult }: Runner) {
  const versions = new Map<Check, string>();
  const run = async () => {
    await Promise.all(
      checks.map(async (c) => {
        const r = await probe(c, timeoutMs);
        store.add(c.id, r);
        if (r.up && c.version) {
          const v = await readVersion(c.version, timeoutMs);
          if (v) versions.set(c, v);
        }
        onResult?.(c, r);
      }),
    );
    store.prune();
  };
  const ready = run();
  const timer = setInterval(run, intervalMs);
  return { versions, timer, ready };
}

/** Public view: names, groups, links, versions and results; never the checked URL. */
export function summary(checks: Check[], store: Store, versions: Map<Check, string>, now = Date.now()) {
  return checks.map((c) => {
    const recent = store.recent(c.id, 90);
    const last = recent.at(-1);
    const days = store.daily(c.id, 90, now);
    return {
      name: c.name,
      link: c.link ?? null,
      up: last?.up ?? null,
      group: c.group ?? null,
      version: versions.get(c) ?? null,
      ms: last?.ms ?? null,
      detail: last?.detail ?? 'pending',
      checkedAt: last?.at ?? null,
      uptime: store.uptimeSince(c.id, now - 24 * 3600_000),
      uptime90: days.uptime,
      /** Response time of the latest checks, oldest first; null where the check was down. */
      latency: recent.map((r) => (r.up ? r.ms : null)),
      daily: days.days,
    };
  });
}
