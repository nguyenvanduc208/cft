# cft

ngrok-style tunnels on **your own Cloudflare domain**, with stable URLs.

```bash
cft add api 3000      # https://api.your-domain.com → http://localhost:3000
```

- **Sign in with your browser** (Cloudflare OAuth): no API keys to copy.
- **Stable URLs** on your domain, HTTPS included, free.
- **Instant changes**: add, edit or remove a route without restarting anything.
- **Survives reboots**: the tunnel runs in the background (launchd on macOS, systemd on Linux).
- **Everything in `~/.cft`**: rebuild all routes and DNS records with `cft sync`.
- One file, no dependencies besides Node.js 20+ and `cloudflared`.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/nguyenvanduc208/cft/main/install.sh | bash
```

The installer puts `cft` in `~/.local/bin`, installs `cloudflared` (and Node.js if missing) with
Homebrew when available, and adds `~/.local/bin` to your `PATH`.

## Quick start

```bash
cft login            # opens Cloudflare in your browser; approve and come back
cft init             # creates this machine's tunnel and picks your default domain
cft add api 3000     # https://api.<domain> → localhost:3000
cft ls               # see your routes
```

Your domain must already be on Cloudflare (its nameservers point to Cloudflare).

## Commands

| Command | What it does |
| --- | --- |
| `cft login [--client-id id]` | Sign in with Cloudflare in the browser (OAuth + PKCE) |
| `cft init [--domain d] [--name n]` | Create (or reuse) this machine's tunnel; set the default domain |
| `cft domains` | List the account's domains; `*` marks the default |
| `cft domain [name]` | Change the default domain (shows a menu without a name) |
| `cft add <name> <port\|url> [--force]` | Publish a local service. `--force` replaces an existing DNS record |
| `cft edit <name> <port\|url>` | Point a route somewhere else |
| `cft rm <name> [--keep-dns]` | Remove a route and its DNS record |
| `cft ls` | List routes and whether each local service is listening |
| `cft open <name>` | Open a route in the browser |
| `cft config` | Edit `~/.cft/config.json` in `$EDITOR`, then sync |
| `cft up` / `down` / `restart` | Start or stop the tunnel in the background (starts at login) |
| `cft run` | Run the tunnel in the foreground instead |
| `cft status` | Tunnel health and connections, as Cloudflare sees it |
| `cft logs [-f]` | cloudflared logs |
| `cft sync [--force]` | Re-create DNS records and routes from `~/.cft` |
| `cft whoami` / `doctor` | Show the account; check the setup |
| `cft destroy [-y]` | Delete the tunnel and all of its DNS records |
| `cft logout` | Revoke the sign-in |
| `cft update` / `version` | Update to the latest version |

**Names**: `api` becomes `api.<default domain>`; a full hostname (`app.other-domain.com`) works for
any active domain in the account.
**Services**: a port (`3000`), `host:port` (`192.168.1.5:8080`) or a URL (`https://localhost:8443`,
`ssh://localhost:22`, `tcp://localhost:5432`).

## How it works

- `cft init` creates one **remotely managed** Cloudflare Tunnel for this machine.
- Each route is an ingress rule of that tunnel plus a proxied `CNAME <name> → <tunnel-id>.cfargotunnel.com`.
- Routes are sent to Cloudflare through the API, so a running `cloudflared` picks them up within seconds.
- `cft rm` and `cft destroy` only delete DNS records that still point at this tunnel.
- `cft add` refuses to replace any other record unless you pass `--force`.

### Files

| Path | Contents |
| --- | --- |
| `~/.cft/config.json` | Account, default domain, tunnel id and routes (edit freely, then `cft sync`) |
| `~/.cft/credentials.json` | OAuth tokens (mode 600) |
| `~/.cft/tunnel.token` | Token `cloudflared` uses to run the tunnel (mode 600) |
| `~/.cft/cloudflared.log` | Tunnel logs on macOS |
| `~/Library/LaunchAgents/dev.cft.tunnel.plist` | Background service on macOS |
| `~/.config/systemd/user/cft.service` | Background service on Linux |

To move to a new machine: copy `~/.cft`, install cft, then run `cft sync && cft up`.

## Sign-in and permissions

`cft login` uses Cloudflare's OAuth (authorization code with PKCE). There is no client secret.

1. cft opens `dash.cloudflare.com` in your browser.
2. You choose the account and approve.
3. Cloudflare redirects to `http://localhost:8976/oauth/callback`, where cft is listening.
4. The tokens are refreshed automatically.

| Scope | Why |
| --- | --- |
| `argotunnel.read`, `argotunnel.write` | Create the tunnel, update its routes, get its run token |
| `dns.read`, `dns.write` | Create and remove the CNAME records |
| `zone.read` | List your domains |
| `account-settings.read`, `user-details.read` | Pick the account, show who is signed in |
| `offline_access` | Stay signed in (refresh token) |

You can revoke access at any time in the dashboard: **My Profile → Access management → Authorized
applications**, or with `cft logout`.

### OAuth client

The OAuth client ID is built into `cft` (`OAUTH.clientId`).

- The built-in client is **private**, so only members of the account that owns it can sign in with it.
- To use **your own** OAuth app, create one in **Manage Account → OAuth clients** with:
  - authorization code grant;
  - token authentication method `none` (PKCE);
  - redirect URI `http://localhost:8976/oauth/callback`;
  - the scopes above.
- Then sign in with `cft login --client-id <id>`, or set `CFT_CLIENT_ID`.
- A **private** client works only for members of the account that owns it. A **public** one works
  for every Cloudflare user, but needs a verified domain.

## Notes

- Anyone with a URL can reach that service, exactly like ngrok. Only publish what you mean to share.
- Cloudflare's free plan limits request bodies to 100 MB.
- The tunnel only works while your computer is on and online.

## Uninstall

```bash
cft destroy   # optional: delete the tunnel and its DNS records
curl -fsSL https://raw.githubusercontent.com/nguyenvanduc208/cft/main/install.sh | bash -s -- --uninstall --purge
```

Leave out `--purge` to keep `~/.cft`.

## Development

```bash
npm test      # end-to-end tests against a fake Cloudflare (OAuth + API)
```

MIT licensed.
