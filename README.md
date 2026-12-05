# statustracker

A small status page. It probes the endpoints you give it on a timer and shows which are up, in groups, with each service's version, a response-time sparkline, 90 days of daily uptime bars and the uptime over the last 24 hours. It can post to a Discord webhook when something goes down and when it comes back.

It knows nothing about where it runs: every endpoint comes from the `CHECKS` environment variable. The page and `/api/status` never show the checked URLs, so internal addresses stay private.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `CHECKS` | (none) | `[Group/]Name=URL [LINK] [version=URL] [alerts=REGEX]` entries, separated by newlines or commas |
| `TITLE` | `Status` | Page heading |
| `INTERVAL_SECONDS` | `60` | Time between rounds of checks (at least 10) |
| `TIMEOUT_SECONDS` | `5` | Time before a check counts as down |
| `ALERT_WEBHOOK` | (none) | Discord webhook URL; unset = no alerts. Treat it as a secret |
| `ALERT_AFTER` | `2` | Failures in a row before a "down" alert, so one blip stays quiet |
| `DATA_DIR` | `./data` | Where `status.db` (SQLite) keeps history across restarts |
| `TZ` | system | Time zone for the daily bars' day boundaries |
| `PORT` | `3000` | Listen port |

In `CHECKS`:

- **URL** is `http://` or `https://`, which counts as up on any status below 400 without following redirects, or `tcp://host:port`, which counts as up when it connects.
- **Group/**, optional, puts the check under a heading. Groups appear in the order they're first listed.
- **LINK**, optional, is a public `http(s)://` page that the name links to. Unlike URL, it is shown on the page.
- **version=URL**, optional, is a JSON endpoint with a `version` field (such as `/version.json`), shown next to the name while the check is up.
- **alerts=REGEX**, optional, makes URL a Prometheus (or compatible) `/api/v1/alerts` endpoint. The check is down while a firing alert's `alertname` matches REGEX, so you can show alert rules you already have (backups that didn't run, say) as a status. REGEX can't contain spaces or commas.

```
CHECKS="Apps/Website=https://example.com https://example.com
Apps/API=http://api.default.svc/healthz https://api.example.com/docs version=http://api.default.svc/version.json
Infra/Game server=tcp://game.default.svc:25565
Infra/Backups=http://prometheus.monitoring.svc:9090/api/v1/alerts alerts=^Backup"
```

Set `CHECKS` wherever your deployment keeps config: a Kubernetes ConfigMap, or a Secret if the endpoint list itself is private. A bad entry stops the app at startup with the reason.

`status.db` keeps every result for 24 hours and one row per check per day for 90 days, so it stays small (well under 1 MB for a few dozen checks). History is stored by `Group/Name`: renaming a check starts its history over.

## Run

```sh
npm run dev           # reads .env if present
npm test
docker run -p 3000:3000 -v status-data:/data -e CHECKS='Example=https://example.com' ghcr.io/kajgm/statustracker
```

Node 26, no dependencies. `/healthz` and `/version.json` are there for probes.

## Release

Actions → **Release** on `main` tags `vX.Y.Z`, then builds and pushes `ghcr.io/kajgm/statustracker:X.Y.Z`.
