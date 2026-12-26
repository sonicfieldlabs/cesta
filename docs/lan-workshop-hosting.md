# Local Network (LAN) & Self-Hosted Shared Pool Guide

Cesta is **local-first by default** — you never need a server, cloud account, or third-party tunnel to record, edit, annotate, study, or archive sound.

When a classroom, research collective, or field workshop wants participants on laptops and phones to contribute to a **Shared Pool** over local Wi-Fi (or a self-hosted server), use Cesta's self-hosted Node + PostgreSQL + Caddy stack.

> **Use synthetic data only for workshops on this build.** Pause sensitive Pool transfers and
> new public releases until the actual deployment and participants’ devices have been checked.
> Review [privacy](#5-privacy) and the [capability table](architecture/capabilities.md) first.

## 1. Configure `.env`

For a new installation, copy `.env.example` to `.env` once. Keep an existing configuration intact.

```bash
cp .env.example .env
```

Set at minimum:

- `POSTGRES_PASSWORD` — random password for the local PostgreSQL database
- `CESTA_BOOTSTRAP_EMAIL` — identifier for the first administrator
- `CESTA_BOOTSTRAP_INVITE_TOKEN` — private, single-use invitation (at least 32 characters)
- `CESTA_LAN_ADDRESS` — your host's LAN IP and/or `.local` hostname, e.g. `cesta.local, localhost`
- `CESTA_PUBLIC_APP_ORIGIN` — the address participants open for the Cesta web app, e.g. `https://cesta.local:8443`. Join links and QR codes point here. Left empty, Cesta shows the join code without a link or QR code.

## 2. Start the LAN Shared Pool with Local HTTPS

Modern mobile browsers require a **Secure Context (`https://`)** to grant microphone (`AudioWorklet`) and GPS permissions. `compose.lan.yaml` configures Caddy's built-in internal Certificate Authority (`tls internal`) with zero external cloud dependencies:

```bash
docker compose -f compose.yaml -f compose.lan.yaml up -d --build
```

Check `https://<your-lan-ip>:8443/api/v1/ready` after startup and certificate setup.
Use the actual configured address and port. A name such as `cesta.local` works only where
local name resolution is configured. Use the same origin throughout the workshop. A different
hostname or port opens a separate browser archive.

### Establish certificate trust before recording

Export Caddy's local root certificate from the container so phones trust the LAN HTTPS certificate without browser warnings:

```bash
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./cesta-lan-root.crt
```

Follow the workshop operator’s device trust procedure. Confirm the public certificate and
server address with the operator. Keep the CA private key on the server. Verify HTTPS without
warnings and test microphone and location access with a sample recording on each device.

## 3. Sign in as coordinator and issue a Workshop Join Code

1. Open Cesta and go to **Settings → Shared Pool (Local Network / Self-Hosted)**.
2. Choose **Coordinator sign-in**. Enter the site address, for example
   `https://cesta.local:8443`, **without** `/api/v1`. Confirm the destination, enter your
   display name and the Project invitation token, then sign in. On a new stack use
   `CESTA_BOOTSTRAP_INVITE_TOKEN` once. This gives the first administrator access. Do not also
   redeem the token through the API.
3. Click **Generate join code & QR**. Only administrators and coordinators see this button, and the server refuses the request for any other role. A code (e.g. `CESTA-7K4M9P`) lasts 8 hours and admits 40 devices by default (at most 24 hours and 200 devices through the API), and can be revoked at any time with **Revoke code**.
4. Participants scan the QR code, which opens Cesta's Settings with the Pool URL and code filled in, or type the Pool URL, code and display name themselves, then click **Join shared pool**.

Codes are stored in the pool database as SHA-256 hashes, so they survive a server restart. A code stops working when it expires, is revoked, reaches its use limit, or when the coordinator who issued it is no longer an administrator or coordinator of the Project.

### Sessions

- A session lasts 12 hours. When it has expired, Cesta removes the token from the device and shows **Join again**; local recordings are not touched.
- The client keeps a random device key scoped to the Library, contributor and destination. Joining again with the same key and active code reuses the same participant (and the Items it already shared) and does not count as another use of the code.
- A coordinator's invitation token works once. Signing in with it also registers this browser's device key, so after the session ends the browser shows **Sign in again on this device**, which opens a new 12-hour session without a new invitation. The key is stored on the server only as a SHA-256 hash and is scoped to the Project. It stops working 30 days after it was last used, after **Disconnect & stay local** on that device while it is still signed in, when the user is disabled, or when the membership ends; then a new invitation is needed, issued by an administrator or coordinator who is signed in (`POST /api/v1/projects/{projectId}/invitations`, see the OpenAPI document). Cesta has no interface for issuing invitations yet. The bootstrap token is only accepted while the Project has no administrator.
- **Disconnect & stay local** revokes the session (and, for a coordinator's device, its renewal key) on the server when it is reachable, and always removes the session from the device.

### Join limits behind the proxy

Failed join attempts are limited per client address: after 10 failures in 10 minutes, further attempts get `429 Too Many Requests` with a `Retry-After` header. Successful joins are not counted. `compose.yaml` sets `CESTA_TRUST_PROXY_HOPS=1` so the API reads the client address from Caddy's `X-Forwarded-For`; set it to `0` if the API is exposed without a proxy.

## 4. What Sync does

Choose **Local Project shared with this pool** if prompted. A sole local Project can be
selected automatically. **Sync now** compares both sides and saves incoming changes. If there
are outgoing changes, it pauses before the first upload. Expand each Item to check its ID,
target Project, expected server revision for updates, and the exact request body. Review the
title, summary, visibility, language, tags, rights holder, permissions and locations.
`locationMode` set to `preserve` leaves the server’s places alone. Choose **Send reviewed Items**
or **Skip uploads**. Skipping keeps the incoming changes. If a local revision changes during
review, sync again to review it. Audio, derivatives, attachments, Listening Records, Notes and
scores are outside this exchange. The server has a separate upload API.

- An Item has the same id on the device and in the pool, so syncing again updates it instead of creating a copy.
- Each device remembers the last agreed fields. Under **Changed here and in the pool**, compare
  the device and Pool values. Choose title, summary, language and tags separately. Differing
  visibility, rights and places share one choice if any of them conflict or the changes come
  from opposite sides. Apply the selection or choose one side for all listed fields. A newer
  revision requires another sync. The next sync offers permitted local edits for upload.
- Places match by stable ID. With exact sharing off, a matching place retains local notes and
  precision when other places change. The comparison hides place notes and exact coordinates.
  Review missing shared IDs and changed precision before accepting the Pool version. Accepting
  a moved place can replace its coordinates. Removed places stay hidden locally with exact
  sharing off. With it on, accepting a removal can delete the place and its shared notes.
- Items from the Pool go into that local Project. Switching the mapped Project turns exact sharing off. Receipts are tracked per Library, mapping, participant and Item.
- Viewers receive changes only. Private and archived Items are excluded, including on first
  sync. Contributors can update their own draft Pool Items, facilitators can update unpublished
  Items, and administrators, coordinators and catalogers can update any eligible Item. A
  contributor sees others’ Items through a projection that can include points marked exact.

## 5. Privacy

- New local Projects start Private with hidden locations. Existing Project and Activity defaults
  can start a new Item at Project visibility. Check the form. An explicit Private choice stays
  Private and a Private Activity restricts the Item. Listening prose stays separate from the summary.
- Review older summaries, titles, tags, place names and rights-holder fields for personal details.
  **Review earlier sharing** can help with older records. Local changes do not recall earlier copies.
- Shared Pool skips Private Items even after previous sync. **Share exact locations, accuracy
  and location notes** starts off. With it off, only permitted generalized areas and place names
  may be sent. With it on, precise points, routes, polygons, labels, accuracy, altitude and notes
  may reach the server. Turning it off does not erase stored locations. Explicitly public geometry
  can still be precise on the server.
- Use **Withdraw Pool copy** to make the latest server copy a private draft. A revision conflict
  triggers a fresh read and one retry. The device records the requested and acted-on revisions,
  the confirmed revision and time, keyed by Item ID. No titles, notes or coordinates go into
  the receipt. Pending and confirmed withdrawals block uploads for that mapping. If the
  connection breaks, sync to verify the private draft or retry withdrawal. If device storage
  fills up, keep the app open, make space and sync again to save the receipt. Check direct public
  links, media, attachments and exports. Authorized users retain access to the draft, media
  and history. Earlier downloads and backups can persist.
- Use matching clients and server with migrations through 0014. Existing publications without
  current review, including after a template change, need withdrawal, review and explicit
  republication. Keep sensitive transfers on hold during upgrades.
- Preserve the [local archive](architecture/local-backup-restore.md) on each device and the
  [paired server backup](operations/backup-restore.md) separately.

## 6. Place search in a workshop

Search online in the map picker sends the typed text to a place-search service, and only when
someone presses it. The default is the public OpenStreetMap Nominatim service, whose
[usage policy](https://operations.osmfoundation.org/policies/nominatim/) allows at most one request
per second and no bulk or repeated lookups; a room of participants searching at once can exceed it.
For workshops, run a Nominatim-compatible service and enter its address in Settings → Capabilities
and integrations → Place search on each device. Cesta accepts an `https` address (plain `http`
only on the same computer) without a user name or password. Recognized coordinates (decimal, degrees
minutes seconds, `geo:` links, or labelled `lng … lat …`) are parsed locally. They are never sent to
the search provider. Online map tiles can still disclose the area in view.

Both Caddy profiles allow the archive to connect to its own origin, `tiles.openfreemap.org`,
`nominatim.openstreetmap.org` and `raw.githubusercontent.com` over HTTPS. Public pages allow
only their own origin and the tile service. For additional private services set
`CESTA_CONNECT_ORIGINS` on the web service to space-separated exact HTTPS origins, such as
`https://places.example.org https://pool.example.org:8443`. Omit paths, wildcards and trailing
slashes. Recreate the web service and reload clients. Cesta reports a blocked destination by
origin. The desktop app has its own HTTPS policy.

## 7. Shared Pool recovery

Prefer the bundled same-origin Pool. Cesta appends `/api/v1` to the site address. For a separate Pool, allow its origin as
above and set `CESTA_CORS_ORIGINS` on the destination API to the comma-separated list of
allowed client origins. The default needs no cross-origin access. Confirm the displayed server
before joining. Cancel a stalled sync, check connectivity and sync again. Check any conflicts
before continuing. Renew or rejoin explicitly if access expires.

On a shared computer, disconnect while online so the server can revoke the session. An offline
disconnect clears local access only. Forget this device removes the saved connection and
device identities, sync history and withdrawal receipts across servers for this Library in this
browser profile. Local Items remain. Keep any receipts you need before forgetting the device.
Use separate browser profiles when participants must not share local data.

See [hosted qualification](operations/hosted-qualification.md) for the release checks. Loopback
HTTP and TLS checks with PostgreSQL cover the service boundary. A workshop with real phones
still needs a QR scan, certificate trust, microphone, GPS and offline map checks.
