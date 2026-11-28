# Castell 🏰

An [umbrelOS community app store](https://github.com/getumbrel/umbrel-community-app-store) with one app:

- **Castell** (`castell-sites`): hosts websites for your **Handshake (HNS)** names on your Umbrel, over HTTPS secured with **DANE** (a `TLSA` record) instead of a certificate authority.

One install serves as many names as you like, each either a **static site** (upload a folder) or **another app** (Castell forwards the name to it, for dynamic sites).

## What Castell does for you, and what stays manual

For each name, Castell:

- creates its private key and a 10-year self-signed certificate (or imports a key you already have, so an existing TLSA record stays valid);
- computes the `3 1 1` TLSA value;
- configures Caddy to serve the site, and reloads it;
- shows the exact `A` and `TLSA` records with copy buttons, and the router rule or VPS route;
- generates `dns-records.txt` and a `README.md` for the site;
- optionally embeds **Stateless DANE proofs** in the certificate ([below](#stateless-dane-proofs-beta));
- optionally makes the name a **Nostr identity** ([below](#nostr-identities));
- **verifies** the result: the served certificate matches the TLSA value, both records are published and DNSSEC-signed at your DNS host, and the site answers on your public IP.

Three steps happen outside the Umbrel, so they stay manual:

| Step | Where | How often |
|---|---|---|
| Publish the `A` and `TLSA` records | your DNS host (e.g. Yeil) | per name |
| Delegate the name (`NS` + `DS` to your DNS host) | Bob Wallet | once per name |
| Forward TCP 443 → Umbrel:8443, or set up a [VPS tunnel](#using-a-vps-instead-of-a-port-forward) | your router, or a VPS | once, for all names |

## How it works

```
Visitor (DANE-capable Handshake resolver: Fingertip, letsdane)
   │  name -> your public IP            (A record at your DNS host)
   │  checks _443._tcp.name             (TLSA record, DNSSEC-signed)
   ▼
Router :443 ──forward──> Umbrel :8443 ──> Caddy (:443 in the container)
                                            ├─ name1/  static files
                                            └─ name2/  reverse_proxy → another app
```

The app has two containers:

| Container | Role |
|---|---|
| `web` | Castell's UI and API (Node, no dependencies). Owns the data folder: keys, certificates, site files, `state.json`, and the `Caddyfile` it generates. |
| `caddy` | The official Caddy image, published on host port **8443**. Runs with `--watch`, so it reloads whenever Castell rewrites the Caddyfile. Picks each site's certificate by name (SNI). |

TLS ends in Caddy with each site's own key, so nothing in between can re-sign the connection: that's what keeps DANE valid.

**Why port 8443?** umbrelOS uses host port 443 itself. The router maps the public port 443 to 8443, so visitors still connect on 443 and the TLSA name stays `_443._tcp.<name>`. (Mattermost also publishes 8443, so the two can't run together.)

**DNS checks.** Castell asks your DNS host's nameserver directly (default `a.ns.yeil.org`), which answers authoritatively for your zone and shows exactly what you published, signatures included. Public Handshake DNS-over-HTTPS resolvers come and go (as of October 2026, `hnsdoh.com` refuses Handshake names), but you can set one in Castell's settings.

## Nostr identities

A site can carry Nostr identities: the name itself (`ismael`, NIP-05's `_@ismael`)
and names under it (`ana@ismael`). For each one, paste the npub in the site's
**Nostr identities** card. Castell then:

- serves `https://<name>/.well-known/nostr.json` (NIP-05), with
  `Access-Control-Allow-Origin: *`, for static sites and forwarded apps alike
  (only on the name itself, not its subdomains);
- shows the `_nostr` `TXT` record to publish at your DNS host, e.g.
  `_nostr` → `v=nostr1;pk=<hex>;relays=wss://…`;
- checks that the record names the same key, and that Caddy serves the file.

The `TXT` record lets Handshake-aware clients check the identity through DNSSEC
alone, without a web server. The format is in [NOSTR-RECORD.md](NOSTR-RECORD.md).
Then set your profile's NIP-05 field to the identity in your Nostr app.

## Security

- Castell is behind your Umbrel login (`app_proxy`), and its server only accepts connections routed by Umbrel, so other apps on the same Umbrel can't reach it directly (same approach as [Bob DNS](https://github.com/galetaire/bob-umbrel)). Requests that change something also need an `X-Castell` header, so other websites open in your browser can't act on Castell.
- Keys never leave the Umbrel unless you download them. Removing a site moves its folder to `trash/` instead of deleting it.

## Repository layout

```
umbrel-app-store.yml               store id + name
castell-sites/                        the Umbrel app (manifest, compose, icon)
docker/Dockerfile                  the web container image
docker/web/server.js               HTTP server and API
docker/web/lib/                    keys and certificates, Caddyfile, DNS client, checks, docs
docker/web/public/                 the UI (plain HTML, CSS and JavaScript)
docker/web/public/fonts/           IBM Plex Sans and Mono, bundled (SIL Open Font License, OFL.txt)
.github/workflows/build-image.yml  builds and pushes ghcr.io/<owner>/castell (amd64 + arm64)
```

## Installing

In umbrelOS go to **App Store** → **Community App Stores** → **Manage**, paste `https://github.com/galetaire/castell` and install **Castell**.

## Using it

1. **Connection** (once): choose how visitors reach this Umbrel. With a router, press **Detect** for your public IP and check the Umbrel LAN IP. With a VPS, enter the VPS's IP. Save.
2. **Router** (once, if you chose the router): add the port forward Castell shows.
3. **Add a site**: type the name. For a site that already has a TLSA record, choose its `key.pem` to keep it.
4. Publish the two records it shows at your DNS host; delegate the name in Bob Wallet if you haven't.
5. Upload the site's folder (or point the name at another app).
6. **Run checks.**
7. **Download the key** and keep it somewhere safe.

### Moving a site from a manual Caddy setup

Castell needs host port 8443, so stop the old container first (for example `cd ~/site-DANE && sudo docker compose down`), then add the name in Castell with its existing `key.pem`. The TLSA value comes out the same, so nothing changes at your DNS host. Upload the site files and run the checks.

## Using a VPS instead of a port forward

A small VPS can stand in front of your Umbrel, so your home IP stays private and your router forwards nothing:

```
Visitor ──443──> VPS (TCP proxy, can't decrypt)
                  │  tunnel, outgoing from home (Tailscale, WireGuard)
                  ▼
           Umbrel :8443 ──> Caddy (your keys, DANE intact)
```

1. Connect the VPS and the Umbrel with a tunnel, for example the Tailscale app on Umbrel and Tailscale on the VPS. Only allow the VPS to reach port 8443 of the Umbrel.
2. Run a **TCP proxy** on the VPS, such as HAProxy in `mode tcp`, that listens on 443 and connects to the Umbrel's tunnel address on port 8443. Don't use a service that decrypts traffic (Cloudflare Tunnel, Tailscale Funnel): TLS has to end on the Umbrel with each site's key, or DANE fails. Don't use packet forwarding (iptables DNAT) either: a proxy opens a new connection, so packets from the internet stop at the VPS.
3. In Castell's **Connection** page choose **VPS tunnel** and enter the VPS's IP.
4. Point each site's `A` record at the VPS. The `TLSA` records stay the same.
5. Once **Run checks** passes, remove the port forward from your router.

Caddy sees the VPS as every visitor's address.

## Stateless DANE proofs (beta)

A site can also carry, inside its certificate, the proofs that [HIP-17](https://hsd-dev.org/HIPs/proposals/0017/) Stateless DANE clients need to check it straight from the Handshake blockchain, without any DNS lookups. Turn it on per site in the **Stateless DANE proofs** card. Browsers and DANE proxies ignore the proofs, so nothing changes for other visitors.

| Extension | Holds | Comes from |
|---|---|---|
| `1.3.6.1.4.1.54392.5.1620` | Urkel proof: the TLD's on-chain state, with its DS record | A public proof service (`sdaneproofs.htools.work`, then `sdaneproofs.woodburn.au`) |
| `1.3.6.1.4.1.54392.5.1621` | DNSSEC chain: the `_443._tcp` TLSA set, the zone's DNSKEY set and DS, with their signatures | Built by Castell from the DNS server in Settings |

Castell checks every signature in the chain, and that the zone's key matches the DS in the on-chain proof, before it uses them. It builds the chain itself because the public services can't for some DNS hosts (Yeil, as of November 2026). The proofs refresh once a day, since clients only accept a recent state of the chain. A failed refresh keeps the current certificate and shows the error; the next try is an hour later. The key never changes, so the TLSA record doesn't either.

Subdomains in the TLD's own zone work; a subdomain delegated to a zone of its own isn't supported yet.

## Data and backups

Everything is in `~/umbrel/app-data/castell-sites/data` on the Umbrel (`/castell` in the containers):

```
state.json          settings and sites
Caddyfile           generated; don't edit
sites/<name>/       key.pem, cert-<time>.pem, site/
trash/              removed sites
```

**Uninstalling the app deletes this folder, keys included.** Download each site's key from Castell first; a new key means publishing a new TLSA record.

## Local development

```bash
cd docker/web && CASTELL_DATA=../../.dev-data PORT=4747 node server.js
```

Open http://localhost:4747. Tests: `npm test` in `docker/web` (Node's built-in runner, no dependencies). Without a Caddy container the "Caddy serves the site" check fails; to run both, build the image (`docker build -t castell:dev docker`) and use a compose file like `castell-sites/docker-compose.yml` without the `app_proxy` service.

Environment variables: `CASTELL_DATA`, `PORT`, `CASTELL_HOST_PORT`, `CASTELL_CADDY_HOST`, `CASTELL_CADDY_PORT`, `CASTELL_CADDY_DATA`, `CASTELL_IP_SERVICE`, `CASTELL_PROXY_HOST`, `CASTELL_TRUSTED_IPS`, `CASTELL_ALLOW_ANY_SOURCE`.
