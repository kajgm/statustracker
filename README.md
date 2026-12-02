# statustracker

A small public status page. It probes the endpoints you give it on a timer and shows which are up, with the last 90 results and the uptime over the last 24 hours.

It knows nothing about where it runs: every endpoint comes from the `CHECKS` environment variable. The page and `/api/status` show only names and results, never URLs, so internal addresses stay private.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `CHECKS` | (none) | `Name=URL [LINK]` entries, separated by newlines or commas |
| `TITLE` | `Status` | Page heading |
| `INTERVAL_SECONDS` | `60` | Time between rounds of checks (at least 10) |
| `TIMEOUT_SECONDS` | `5` | Time before a check counts as down |
| `PORT` | `3000` | Listen port |

URLs are `http://` or `https://`, which count as up on any status below 400, without following redirects, or `tcp://host:port`, which counts as up when it connects.

LINK, optional, is a public `http(s)://` page that the name links to. Unlike URL, it is shown on the page.

```
CHECKS="Website=https://example.com https://example.com
API=http://api.default.svc/healthz https://api.example.com/docs
Game server=tcp://game.default.svc:25565"
```

Set `CHECKS` wherever your deployment keeps config: a Kubernetes ConfigMap, or a Secret if the endpoint list itself is private. A bad entry stops the app at startup with the reason.

History is kept in memory, so a restart resets it.

## Run

```sh
npm run dev           # reads .env if present
npm test
docker run -p 3000:3000 -e CHECKS='Example=https://example.com' ghcr.io/kajgm/statustracker
```

Node 26, no dependencies. `/healthz` and `/version.json` are there for probes.

## Release

Actions → **Release** on `main` tags `vX.Y.Z`, then builds and pushes `ghcr.io/kajgm/statustracker:X.Y.Z`.
