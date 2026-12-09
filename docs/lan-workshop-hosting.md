# Local Network (LAN) & Self-Hosted Shared Pool Guide

Cesta is **local-first by default** — you never need a server, cloud account, or third-party tunnel to record, edit, annotate, study, or archive sound.

When a classroom, research collective, or field workshop wants participants on laptops and phones to contribute to a **Shared Pool** over local Wi-Fi (or a self-hosted server), use Cesta's self-hosted Node + PostgreSQL + Caddy stack.

## 1. Configure `.env`

Copy `.env.example` to `.env` and set strong local values:

```bash
cp .env.example .env
```

Set at minimum:

- `POSTGRES_PASSWORD` — random password for the local PostgreSQL database
- `CESTA_BOOTSTRAP_EMAIL` — facilitator identifier for the initial coordinator account
- `CESTA_BOOTSTRAP_INVITE_TOKEN` — random token (at least 32 characters)
- `CESTA_LAN_ADDRESS` — your host's LAN IP and/or `.local` hostname, e.g. `192.168.1.42, cesta.local, localhost`
- `CESTA_PUBLIC_APP_ORIGIN` — the address participants open for the Cesta web app, e.g. `https://192.168.1.42:8443`. Join links and QR codes point here. Left empty, Cesta shows the join code without a link or QR code.

## 2. Start the LAN Shared Pool with Local HTTPS

Modern mobile browsers require a **Secure Context (`https://`)** to grant microphone (`AudioWorklet`) and GPS permissions. `compose.lan.yaml` configures Caddy's built-in internal Certificate Authority (`tls internal`) with zero external cloud dependencies:

```bash
docker compose -f compose.yaml -f compose.lan.yaml up -d --build
```

The pool is now reachable at `https://<your-lan-ip>:8443` (or `https://cesta.local:8443` via mDNS).

### Trusting the Local CA on Workshop Devices (optional)

Export Caddy's local root certificate from the container so phones trust the LAN HTTPS certificate without browser warnings:

```bash
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./cesta-lan-root.crt
```

Share `cesta-lan-root.crt` over local Wi-Fi or USB during workshop onboarding.

## 3. Sign in as coordinator and issue a Workshop Join Code

1. Open Cesta and go to **Settings → Shared Pool (Local Network / Self-Hosted)**.
2. Choose **Coordinator sign-in**, enter the Pool URL and the invitation token issued for the Project (on a new stack, `CESTA_BOOTSTRAP_INVITE_TOKEN`), and sign in.
3. Click **Generate join code & QR**. Only administrators and coordinators see this button, and the server refuses the request for any other role. A code (e.g. `CESTA-7K4M9P`) lasts 8 hours and admits 40 devices by default (at most 24 hours and 200 devices through the API), and can be revoked at any time with **Revoke code**.
4. Participants scan the QR code, which opens Cesta's Settings with the Pool URL and code filled in, or type the Pool URL, code and display name themselves, then click **Join shared pool**.

Codes are stored in the pool database as SHA-256 hashes, so they survive a server restart. A code stops working when it expires, is revoked, reaches its use limit, or when the coordinator who issued it is no longer an administrator or coordinator of the Project.

### Sessions

- A session lasts 12 hours. When it has expired, Cesta removes the token from the device and shows **Join again**; local recordings are not touched.
- Each browser keeps a random device key. Joining again from the same browser with the same code reuses the same participant (and the Items it already shared) and does not count as another use of the code.
- A coordinator's invitation token works once. Signing in with it also registers this browser's device key, so after the session ends the browser shows **Sign in again on this device**, which opens a new 12-hour session without a new invitation. The key is stored on the server only as a SHA-256 hash and is scoped to the Project. It stops working 30 days after it was last used, after **Disconnect & stay local** on that device while it is still signed in, when the user is disabled, or when the membership ends; then a new invitation is needed, issued by an administrator or coordinator who is signed in (`POST /api/v1/projects/{projectId}/invitations`, see the OpenAPI document). Cesta has no interface for issuing invitations yet. The bootstrap token is only accepted while the Project has no administrator.
- **Disconnect & stay local** revokes the session (and, for a coordinator's device, its renewal key) on the server when it is reachable, and always removes the session from the device.

### Join limits behind the proxy

Failed join attempts are limited per client address: after 10 failures in 10 minutes, further attempts get `429 Too Many Requests` with a `Retry-After` header. Successful joins are not counted. `compose.yaml` sets `CESTA_TRUST_PROXY_HOPS=1` so the API reads the client address from Caddy's `X-Forwarded-For`; set it to `0` if the API is exposed without a proxy.

## 4. What Sync does

**Sync now** exchanges Item metadata: title, summary, visibility, language, tags, rights and locations. Audio, derivatives and attachments stay on each device.

- An Item has the same id on the device and in the pool, so syncing again updates it instead of creating a copy.
- Each device remembers the state it last agreed with the pool, field by field. A field changed only in the pool is pulled; a field changed only on the device is pushed; a field changed on both sides since the last sync is listed under **Changed here and in the pool**, with **Keep this device's version** and **Use the pool's version**. Neither side is overwritten until someone chooses.
- A pool change that would remove exact geometry stored on the device is held as a conflict instead of being applied.
- Items from the pool are saved into the local Project chosen under **Local Project shared with this pool** (shown when the device has more than one Project).
- Only Items the participant may edit in the pool are pushed: a contributor pushes their own drafts, a facilitator anything not yet published, and administrators, coordinators and catalogers any Item. A contributor sees other participants' Items as their public projection, without exact locations.

## 5. Privacy

- Items marked `private` stay on the device and are never sent.
- By default a location is sent only with its public (generalized) geometry and the label shown publicly; locations hidden from the public are not sent. Exact coordinates, accuracy, altitude and location notes stay on the device.
- **Share exact locations, accuracy and location notes** sends exact geometry, accuracy, altitude and notes for this device's own Items. Administrators, coordinators, facilitators, catalogers and the Item's owner can then read them in the pool; contributors still see other participants' Items as the public projection only.
- This setting applies to the participant's own Items. Items owned by other participants are kept as the pool holds them.

## 6. Place search in a workshop

Search online in the map picker sends the typed text to a place-search service, and only when
someone presses it. The default is the public OpenStreetMap Nominatim service, whose
[usage policy](https://operations.osmfoundation.org/policies/nominatim/) allows at most one request
per second and no bulk or repeated lookups; a room of participants searching at once can exceed it.
For workshops, run a Nominatim-compatible service and enter its address in Settings → Capabilities
and integrations → Place search on each device. Cesta accepts an `https` address (plain `http`
only on the same computer) without a user name or password. Typed coordinates (decimal, degrees
minutes seconds, `geo:` links, or labelled `lng … lat …`) never leave the device.

The hosted web deployment's Content Security Policy allows only `'self'` and
`https://nominatim.openstreetmap.org` for this; serve the endpoint from the same origin or add it to
`connect-src` in `deploy/Caddyfile`. The desktop app allows any `https` address.

## 7. Status

The Shared Pool sync, workshop codes and sessions are implemented and unit-tested, including two devices syncing over HTTP against an in-memory server. The join QR code is decoded in tests by a QR reader (versions 1–8, all eight masks) but has not yet been scanned with a phone camera. They have not yet been run in a workshop between real devices, and the PostgreSQL store for workshop codes and pool Items has not been run (its integration test runs when `CESTA_TEST_POSTGRES_URL` points at a test database).
