import { DatabaseSync } from 'node:sqlite';
import type { Result } from './checks.ts';

const DAY = 24 * 3600_000;

/** Calendar day of a timestamp in the server's time zone (set TZ), as YYYY-MM-DD. */
export const dayOf = (t: number) => new Date(t).toLocaleDateString('sv');

/**
 * Results on disk: every result for the last 24 h (latest results, 24 h uptime),
 * and one row per check per day for the daily bars, kept `keepDays`.
 */
export function openStore(file: string, keepDays = 90) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS results (id TEXT NOT NULL, at INTEGER NOT NULL, up INTEGER NOT NULL, ms INTEGER NOT NULL, detail TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS results_id_at ON results (id, at);
    CREATE TABLE IF NOT EXISTS daily (id TEXT NOT NULL, day TEXT NOT NULL, checks INTEGER NOT NULL, ups INTEGER NOT NULL, PRIMARY KEY (id, day));
  `);
  const insert = db.prepare('INSERT INTO results (id, at, up, ms, detail) VALUES (?, ?, ?, ?, ?)');
  const bump = db.prepare(
    'INSERT INTO daily (id, day, checks, ups) VALUES (?, ?, 1, ?) ON CONFLICT (id, day) DO UPDATE SET checks = checks + 1, ups = ups + excluded.ups',
  );
  const latest = db.prepare('SELECT at, up, ms, detail FROM results WHERE id = ? ORDER BY at DESC LIMIT ?');
  const since = db.prepare('SELECT count(*) AS n, sum(up) AS ups FROM results WHERE id = ? AND at >= ?');
  const days = db.prepare('SELECT day, checks, ups FROM daily WHERE id = ? AND day >= ?');
  const daysTotal = db.prepare('SELECT sum(checks) AS n, sum(ups) AS ups FROM daily WHERE id = ? AND day >= ?');
  const pruneResults = db.prepare('DELETE FROM results WHERE at < ?');
  const pruneDaily = db.prepare('DELETE FROM daily WHERE day < ?');

  return {
    add(id: string, r: Result) {
      insert.run(id, r.at, r.up ? 1 : 0, r.ms, r.detail);
      bump.run(id, dayOf(r.at), r.up ? 1 : 0);
    },
    /** Up to `n` latest results, oldest first. */
    recent(id: string, n: number): Result[] {
      return (latest.all(id, n) as { at: number; up: number; ms: number; detail: string }[])
        .reverse()
        .map((r) => ({ ...r, up: r.up === 1 }));
    },
    /** Percentage of checks up since `t`, or null with none. */
    uptimeSince(id: string, t: number): number | null {
      const { n, ups } = since.get(id, t) as { n: number; ups: number | null };
      return n ? Math.round(((ups ?? 0) / n) * 10000) / 100 : null;
    },
    /** Uptime over the last `count` days, and one entry per day, oldest first (uptime null for days with no checks). */
    daily(id: string, count: number, now = Date.now()) {
      // Step by calendar day from noon: 24 h steps would skip or repeat a day across DST changes.
      const list = Array.from({ length: count }, (_, i) => {
        const d = new Date(now);
        d.setHours(12, 0, 0, 0);
        d.setDate(d.getDate() - (count - 1 - i));
        return dayOf(d.getTime());
      });
      const rows = new Map((days.all(id, list[0]) as { day: string; checks: number; ups: number }[]).map((r) => [r.day, r]));
      const total = daysTotal.get(id, list[0]) as { n: number | null; ups: number | null };
      return {
        uptime: total.n ? Math.round(((total.ups ?? 0) / total.n) * 10000) / 100 : null,
        days: list.map((day) => {
          const r = rows.get(day);
          return { day, uptime: r ? Math.round((r.ups / r.checks) * 10000) / 100 : null };
        }),
      };
    },
    prune(now = Date.now()) {
      pruneResults.run(now - DAY);
      pruneDaily.run(dayOf(now - keepDays * DAY));
    },
    close: () => db.close(),
  };
}

export type Store = ReturnType<typeof openStore>;
