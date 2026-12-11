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
| `cft add <name> <port\|url> [--force] [--raw]` | Publish a local service. `--force` replaces an existing DNS record. Local SSH (`22`) gets the full SSH setup; `--raw` makes a plain tunnel |
| `cft edit <name> <port\|url>` | Point a route somewhere else |
| `cft rm <name> [--keep-dns]` | Remove a route and its DNS record |
| `cft ls` | List routes and whether each local service is listening |
| `cft ssh-setup [name] [--email a,b] [--port 22]` | Publish this machine's SSH with a browser terminal and email sign-in |
| `cft ssh-client <host> [--all] [--remove]` | On another computer: make plain `ssh user@host` work |
| `cft ssh <user@host> [options]` | Connect once without changing `~/.ssh/config` |
| `cft ssh-trust` | Re-apply the SSH server's trust in Cloudflare certificates (sudo) |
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
**Services**: a port (`3000`; `22` means SSH and `3389` RDP), `host:port` (`192.168.1.5:8080`) or a URL (`https://localhost:8443`,
`ssh://localhost:22`, `tcp://localhost:5432`).

## SSH from anywhere, including phones

On the machine you want to reach:

```bash
cft ssh-setup            # → ssh.<domain>, only your email can sign in
cft add home 22          # same thing, as home.<domain>
```

1. It publishes `ssh://localhost:22` as `ssh.<domain>`.
2. It protects it with Cloudflare Access: a one-time code is sent to the allowed emails (yours by
   default, or `--email a@x.com,b@y.com`).
3. It turns on Cloudflare's **browser-rendered SSH terminal**.

Then:

- **Phone or any browser**: open `https://ssh.<domain>`, enter the email code, then log in to SSH.
  No app needed.
- **Another computer** (once, no Cloudflare sign-in needed): `cft ssh-client ssh.<domain>`, then use
  plain `ssh user@ssh.<domain>`. `scp`, `rsync` and VS Code Remote-SSH work too.
- `--all` covers every name under the domain.
- `cft ssh user@ssh.<domain>` connects once without editing any file.

Requirements on the SSH machine:

- **Remote Login** turned on: System Settings → General → Sharing.
- **Zero Trust** enabled once on the account, free: open https://one.dash.cloudflare.com, pick a
  team name and the Free plan.

### No password or key in the browser

`cft ssh-setup` also turns on Cloudflare's **short-lived SSH certificates**: after the email
sign-in, Cloudflare signs a certificate for that person, valid for a few minutes. Your SSH server
can keep `PasswordAuthentication no`.

To trust these certificates, cft adds `/etc/ssh/sshd_config.d/200-cft.conf`, which points at two
files:

- `/etc/ssh/cft/trusted_ca.pub`: the certificate authority;
- `/etc/ssh/cft/principals/<you>`: maps each allowed email's name (the part before `@`) to your
  local user.

**User names:** the browser terminal always logs in as the email's name (the part before `@`).

- **macOS:** `ssh-setup` makes each email name another login name for your account
  (`dscl . -append /Users/<you> RecordName <name>`) in the same sudo step, so the browser lands in
  your account.
  - It never touches a name that belongs to another user.
  - It removes only the names it added (tracked in `~/.cft/config.json` as `sshAliases`) once no SSH
    route needs them.
- **Linux:** it warns and suggests creating that user, or allowing an email whose name matches yours.
- From a computer, `ssh <you>@host` works either way.

Trusting the certificates needs `sudo` once. The change is checked with `sshd -t` and undone if sshd rejects it. Normal
key logins keep working. `cft ssh-trust` re-applies it, and removing the last SSH route removes it.

Prefer SSH keys and set `PasswordAuthentication no`; `ssh-setup` warns when passwords are still
allowed.

Why the client needs cloudflared:

- Cloudflare only forwards HTTP(S) on a hostname. SSH carries no hostname, so Cloudflare cannot tell
  which tunnel a raw connection is for.
- `cloudflared access ssh` wraps SSH in HTTPS, and the browser terminal does the same.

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
| `access.read`, `access.write` | SSH: Access app (browser terminal) and the email policy |
| `access-acct.read`, `access-acct.write` | SSH: check Zero Trust, enable email one-time codes |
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

- Anyone with a URL can reach that service, exactly like ngrok (`cft ssh-setup` routes are the
  exception: they need the email sign-in). Only publish what you mean to share.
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
