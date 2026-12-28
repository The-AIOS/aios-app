# Privacy contract: the AIOS install count

This file is the contract for the count service (#8). It names everything the App and Glass send, what the service accepts, what the host sees, what is stored and for how long, and what the totals view shows. The App's disclosure (The-AIOS/aios-app#366), the site's telemetry statement (The-AIOS/site#24) and the Security brief's "what leaves your machine" table are written from it.

**Change rule:** a change to what is sent, accepted, seen, stored, kept or shown changes this file first, in its own pull request, read by security before any code that depends on it merges. Where the code and this file disagree, the code has a bug.

## In one paragraph

Counting is off until the operator turns it on. At first-run setup, and once after the update that brings counting, the App and Glass each ask, with two equal choices, "Count this install" and "Don't count"; someone who closes the question is asked once more, at least 7 days later. Settings has the same switch at any time. No secret is made and nothing is sent before the operator chooses to count. The App and Glass each have their own switch, and each surface the operator turns on gets a random install secret, made on the operator's machine and never sent anywhere. Once a week, that surface sends one ping: a week id made from the secret and the week, which surface it is (App or Glass) and its version, the framework release and the week. The week id changes every week, and nobody without the secret can link one week's id to another's, so nothing in the ping links weeks. There is no account, no sign-in and no token. Nothing from the vault is sent: no note, path, name, email or model usage. As a second line of defence, the server turns the week id into a code with a key that exists only for the current week and only in memory, and stores the code with the surface and versions. When the week closes, the key is destroyed and the week's rows are folded into totals and deleted, so nothing stored links one week to the next, or any row to a person. A backup of the server can hold those rows for about a week more (section 5). The server sees the IP address of each request, because that is how networks work, and never writes it down. The maintainer can see weekly totals over an SSH connection to the server, never from the public internet.

## 1. What the App and Glass send

### Off until the operator turns it on

- Counting is off until the operator turns it on, in the App and, separately, in Glass. No secret is made and no ping is sent before that. Until then a surface keeps at most a plain marker of the answer, with no secret and no id in it: "off" or "asked" (below). The marker is not sent, and an answer replaces "asked".
- **The question.** Each surface's first-run setup asks once, in these words (Glass says "Glass" where the App says "the App"):

  > **Count this install?**
  > Help us know how many of us use the AIOS. If you say yes, the App keeps a random code on this computer and sends one ping a week. Change it anytime in Settings. [What's sent]
  >
  > [Count this install]  [Don't count]

  "What's sent" links to the-aios.com/privacy, which lists the fields in this section. The two buttons are the same size and weight, and neither is selected in advance. The surface works the same either way. An install that updates into counting is asked the same way, once.
- **"Count this install"** turns counting on: the surface makes the install secret (below). Only this choice, or turning the switch on in Settings, turns counting on.
- **"Don't count"** leaves counting off. The surface keeps a plain "off" marker, with no secret and no id in it, and does not ask again. Only the operator turns it on, in Settings.
- **Closing the question** without choosing (Escape, the window's close button, clicking away) leaves counting off, with no secret. The surface keeps a plain "asked" marker with its version and the day, and asks once more, at least 7 days later, with the same words and the same two buttons. If that one is closed too, counting stays off and Settings has the switch. A marker from an earlier version has no day: the week starts when the new version first runs. A question that was never seen, in a hidden window, or collapsed or silenced by the system or the editor, leaves counting off with no marker, and is asked again.
- **Settings** says what the surface keeps and sends, that nothing from the vault is sent and what turning it off does, with the "What's sent" link and the switch at any time. Turning it off deletes the install secret, as below, and writes the "off" marker.
- **Limits that keep counting off, even after "Count this install":**
  - `DO_NOT_TRACK=1` in the environment, in the App and in Glass. While it is set, the surface does not ask and sends no ping.
  - In Glass, VS Code's telemetry being off (`vscode.env.isTelemetryEnabled` is false). Glass follows that setting as it changes (`onDidChangeTelemetryEnabled`): while it is off, Glass does not ask and sends no ping.
  - An operator who chose to count keeps that choice while a limit holds; the pings resume when the limit is lifted.

### The install secret, which never leaves the machine

- Made on the operator's machine when the operator turns counting on ("Count this install", or the switch in Settings), and only then: 32 random bytes from the operating system's secure random source.
- Never sent, logged or shown. The surface keeps it in its own settings, never in the vault.
- The App and Glass each have their own switch and their own secret. An operator who runs both is counted as two installs, one per surface.
- The secret exists only while counting is on. Turning counting off deletes it on the machine. Turning it on again makes a new random secret, which nothing can link to the old one.
- **The cost:** an install that switches counting off and on again within one ISO week can be counted twice that week, once under each secret. The page that "What's sent" links to, the-aios.com/privacy, says so.

### The week id, which is what is sent

Each week, the surface computes:

```
week_id = hex( HMAC-SHA256( install_secret, "aios-count/v1/week:" + week ) )
```

- The same install sends the same `week_id` all week, so the server can count it once.
- Each week's `week_id` looks unrelated to every other week's. Without the install secret, which stays on the machine, nobody can tell that two week ids came from the same install: not the network, not the server, not anyone who reads the server's memory or disk.

### `POST https://count.the-aios.com/v1/ping`, at most once a week per install

The body is a JSON object with exactly these fields:

| Field | Format | Example |
|---|---|---|
| `week_id` | 64 lowercase hex characters, as above | `3f9a…c07e` |
| `surface` | `app` or `glass` | `app` |
| `surface_version` | `X.Y.Z` with an optional leading `v` and an optional `-suffix` of up to 32 characters from `[0-9A-Za-z.-]`; stored without the `v` | `0.20.0` |
| `framework_release` | same format | `0.8.25` |
| `week` | ISO 8601 week in UTC, `YYYY-Www` | `2026-W51` |

The request carries no cookie and no `Authorization` header. Its `User-Agent` is fixed: `aios-count/1`, with no platform, version or machine detail. The surfaces' tests assert the exact bytes of the body and headers sent, that the install secret never appears in them, and that one install's week ids differ from week to week.

**When:** once in each UTC week the surface is used, with counting on. Every refusal drops the ping for the week, not retried: any `4xx` other than `429` (`400`, `404` and `413` included), and any `3xx`, which is never followed. Only a ping that failed on the network, or got `429` or a `5xx`, is retried after a random delay of 1 to 6 hours, so installs refused together do not retry together. It keeps retrying within the same week, then is dropped when the week ends.

**Turning counting off** sends nothing. There is nothing to delete: once the secret is gone from the machine, no one can compute this install's week ids, and nothing on the server leads back to it. The pings simply stop.

## 2. What the service accepts

The service accepts the body in section 1 and nothing else. It **rejects** the following, and records nothing about a rejected request except one more in that week's count of rejected pings (section 5):

- a missing field, an extra field, a repeated field, a field of the wrong type or format;
- a query string, or any path or method other than `POST /v1/ping`;
- a body over 1 KiB (`413`);
- a `week` that is not the current UTC week by the server's clock. This is the cut-off: a late ping is refused, never counted in the week it names (`400`).

Accepted pings get `204` with no body. A second ping from the same install, surface and week replaces the first: it never adds a second row (section 4).

**Bounds on what anonymous pings can write.** Anyone can send a ping, so what pings can write is capped. The count shares a disk with the Forum's chat server, and a flood of pings must never fill it:

- **Rows per week:** at most **100,000** `weekly` rows in a week. A ping that would add a row past the cap gets `204` and writes nothing except one more in that week's overflow count. A flood shows up as a number, never as rows.
- **Space:** the service writes nothing once its database file reaches **64 MiB**, or once the filesystem it shares has less than **5 %** free. Pings then get `204` and add to the overflow count, which is kept in memory until space returns.
- **Versions and releases:** at week close, a `surface_version` or `framework_release` seen by fewer than **5** installs that week is counted under `other`. Each dimension then keeps at most its **50** largest values that week, and the rest are also counted under `other`. So `totals` grows by a bounded number of rows a week, whatever is sent.

**Rate limit:** one global limit for the endpoint, not per address, so no table of addresses exists, even in memory. Over the limit the service answers `429` and records nothing except one more in that week's over-limit count. The limit is 20 pings a second, with bursts of up to 200.

## 3. What the host sees

The server terminates the connection, so it sees each request's **IP address** and the time it arrived. It never writes either down:

- **The address:** `count.the-aios.com`, a host of its own with its own Caddy block, apart from the Forum's. That block serves only `POST /v1/ping` and answers everything else with `404`. Its DNS record is added at deploy time.
- **Caddy** (the web server) writes no access log for the count's block: the block names its own logger, whose access output is discarded. Caddy files a request's error lines under that same logger name (`http.log.error.<name>`), so the count's error lines go through a filter of their own that deletes the request's remote address, client IP, port, URI and headers before anything is written. The filter covers the count's block only: Synapse's and the Forum's error lines keep their addresses, as today.
- **Caddy's log level** on the box stays at `INFO`, never `DEBUG`. Caddy's connection-level lines, such as TLS handshake errors, carry the client's IP outside the count's logger, and Caddy writes them only at `DEBUG`.
- **The service never receives the IP.** Caddy reaches it over a local Unix socket and removes `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Real-IP` and `Forwarded` before passing the request on. The address is not available to the service code at all.
- **Headers:** the service reads only `Content-Type` and `Content-Length`. It stores and logs no header. It sets no cookie.
- **The database stores no IP and no time finer than the week.** Rows carry the ISO week, not a timestamp.
- **The firewall** has no logging rules.
- **The service's own log** (the systemd journal) holds start, stop, week-close and error lines. A rejected request logs only the reason class (`bad_field`, `bad_week`, `too_large`, `rate_limited`, `internal`). No body, field value, week id, code, header or address is ever logged.

What this contract cannot promise: networks between the operator and the server, the hosting provider's included, carry the packets like any network does. The service writes no record of them and receives none from the provider.

## 4. The weekly code and key, a second line of defence

The week id already links nothing across weeks (section 1). The server still never stores it. For each accepted ping, the service computes:

```
code = HMAC-SHA256( week_key, "aios-count/v1/code:" + week_id )
```

- **`week_key`** is 32 random bytes, made when the service first needs it in a week. It lives only in the service's memory and in one file in the service's runtime directory in `/run`, which is memory-backed and never written to disk, readable only by the service's user. The unit sets `RuntimeDirectoryPreserve=restart`, so a restart of the service, and a deploy that restarts it, keeps the key; a reboot does not. The server has no swap, so the key is never paged to disk.
- **When the week closes** (Monday 00:00 UTC), the service deletes the key file and clears the key from memory, then folds the closed week's rows into `totals` and deletes them (section 5). No ping for the closed week is accepted after that (section 2), so the key is never needed again.
- **The week id is never stored or logged.** It exists only in memory while one request is handled.
- **What the code gives:** within one week, the same install always gets the same code, so two pings in a week count once. Across weeks, the same install gets unrelated codes, both because its week ids are unrelated and because each week has its own key.
- **What the key adds:** a copy of the database taken during the week holds codes, not week ids, so it cannot be matched to anything an operator's machine sends. While a week is open, only someone holding that week's key and a week id seen on the wire could find that row, and the key never leaves the service. Root on the server can read the open week's key and rows. Root's SSH keys are held by the maintainer's two machines, and nobody else's. Even root cannot link one week to the next, because the install secret never leaves the operator's machine.
- **If the server reboots mid-week**, the memory-backed key is lost and a new one is made. An install that pinged before the reboot and pings again after it would count twice that week. The service records how many keys a week used, and the totals view marks a week that used more than one.

## 5. What is stored, and for how long

One SQLite database on the server, in the service's own directory. Two tables, and nothing else is written:

| Table | Columns | Kept until |
|---|---|---|
| `weekly` | `week`, `code`, `surface`, `surface_version`, `framework_release` | the week closes; then folded into `totals` and deleted (a server backup can hold them for about a week more, see Backups) |
| `totals` | `week`, `dimension`, `value`, `count`, plus per week: the number of keys it used and the counts of rejected, over-limit and overflow pings | kept; this is the history the totals view shows |

- At most one week of `weekly` rows exists in the live database at any time: the open week's.
- `totals` holds counts only, for each closed week: installs active; by surface; by surface and version; by framework release; and the rejected, over-limit and overflow counts. Nothing in `totals` can be traced to a code or an install.
- **What the count is worth:** it is anonymous and unauthenticated. Anyone can raise it with made-up pings, and anyone can suppress it by flooding the endpoint past its global limit. It reads as an indicator, never as a verified figure, and is quoted that way.
- **A weekly count can be high or low.** High: an install counts twice in a week when it switched counting off and on (section 1), or when the server rebooted (section 4) or was restored from a backup; made-up pings add to it. Low: real pings refused under the rate limit (`429`) by a flood, or that fail on the network, and are still unsent when the week ends; a ping sent just before Monday 00:00 UTC that arrives after it, which is refused as late and not retried; pings past the row cap or the space floor, which are counted as overflow, not as installs; pings counted after a backup, if the server is restored from it.
- **What cannot be counted, by design:** new installs, returning installs, churn or retention. Nothing links weeks, so none of these exist.
- **Deleted means overwritten:** SQLite runs with `secure_delete` on and a rollback journal (no write-ahead log), so a deleted row's bytes are overwritten in the file, not left in free pages. This is about the live file: a backup made before the deletion still holds the row until that backup is deleted.
- **Backups:** the server's hosting provider backs up the whole server every day and keeps seven backups, about a week. A backup holds `totals` and the `weekly` rows of the week that was open when it was made, so deleted rows can remain in one for about a week more. It does not hold the week key, which is never on disk (section 4). The database can be restored from a backup. Pings counted after that backup are lost, and the week key does not come back: a restore inside an open week uses a new key, as a reboot does. If the backups change, this file changes first.

## 6. The totals view

- **Where:** a second listener in the same service, on a Unix socket that only `root` can open. Caddy has no route to it and it has no network port, so it cannot be reached from the internet at all. The maintainer reaches it by forwarding that socket over SSH as root, which is key-only on this server, with root's keys held by the maintainer's two machines (`ssh -L <local port>:/run/aios-count-sockets/totals.sock root@<server>`), then opening it in a browser on their own machine. It refuses any request whose `Host` is not `localhost` or `127.0.0.1` (with any port), so a web page in that browser cannot reach it through DNS rebinding.
- **What it shows:** read from `totals`, plus the live counts of the open week: active installs per week, by surface, by surface and version, by framework release. Beside each week's active count it shows that week's rejected, over-limit and overflow counts and marks a week that used more than one key, so a week that was bent is visible.
- **What it cannot show:** any code, any row of `weekly`, anything about one install. It has no route that returns a code or a row, no logins, no cookies and no write actions.

## 7. Isolation on the box

The count shares the Forum's server with Synapse, Postgres and the Forum's services. It shares nothing else with them:

- **Its own systemd unit, `aios-count.service`, and its own system user, `aios-count`,** used by nothing else.
- **Its own store:** the SQLite file in `/var/lib/aios-count`, mode `0700`, owned by that user. It does not connect to the box's PostgreSQL, so it holds no database role and no superuser credential, and no other service's credentials are in its environment.
- **Its own sockets, made by systemd socket units** and handed to the service, because the service itself runs with no capabilities and cannot make a socket another user owns:
  - `aios-count-ping.socket`: `ListenStream=/run/aios-count-sockets/ping.sock`, `SocketUser=aios-count`, `SocketGroup=caddy`, `SocketMode=0660`. Only Caddy can connect.
  - `aios-count-totals.socket`: `ListenStream=/run/aios-count-sockets/totals.sock`, `SocketUser=root`, `SocketGroup=root`, `SocketMode=0600`. Only root can connect.
- **No network at all:** it needs no outbound connection, so the unit allows only Unix sockets (`RestrictAddressFamilies=AF_UNIX`, `IPAddressDeny=any`). It cannot send data anywhere, even if its code were compromised.
- **Hardened unit:** `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `PrivateDevices=yes`, `NoNewPrivileges=yes`, `ProtectKernelTunables=yes`, `ProtectKernelModules=yes`, `ProtectControlGroups=yes`, `RestrictNamespaces=yes`, `LockPersonality=yes`, `MemoryDenyWriteExecute=yes`, `SystemCallFilter=@system-service`, `CapabilityBoundingSet=` (none), `UMask=0077`. Writable paths: its state directory and its runtime directory, nothing else.
- **No secrets:** the service has no API key, password or long-lived key. Its only key is the weekly one it makes itself (section 4).

## 8. Proposed stack

Small on purpose: one binary, one database file, one third-party module.

- **Go**, standard library only for HTTP, JSON, HMAC and the HTML templates of the totals view (`net/http`, `encoding/json`, `crypto/hmac`, `crypto/rand`, `html/template`, `embed`).
- **SQLite** through `github.com/mattn/go-sqlite3`, the only dependency.
- **Nix:** the package built with `buildGoModule`, and a NixOS module in `server/nixos` (the unit, its user, the two socket units, the `count.the-aios.com` Caddy block with its logger and filter) imported by the server's configuration. The tests run as flake checks, so development, CI and the server build from one definition. No Docker.

## 9. How each promise is checked

These tests come with the code and run in CI:

- A ping with an extra field, a missing field, a repeated field, a query string, a wrong format, a body over 1 KiB or a week other than the current one is rejected, and no row is written.
- Two pings from one install in one week leave one row; the same install in the next week gets a different code.
- After the week closes: the key file is gone, the closed week's `weekly` rows are gone, and `totals` holds the counts.
- Restarting the unit keeps the same key file. Clearing `/run`, as a reboot does, makes a new key, and the week is marked as having used two.
- Past 100,000 rows in a week, a ping gets `204`, adds no row and adds one to the overflow count. With the database at 64 MiB, or the filesystem under 5 % free, a ping writes nothing and adds to the overflow count.
- At week close, a version seen by 4 installs is counted under `other`, one seen by 5 is not, and no dimension keeps more than 50 values for the week.
- Rejected, over-limit and overflow pings each add one to the week's matching count and write nothing else.
- A request carrying a recognisable address in `X-Forwarded-For`, `Forwarded` and the body leaves no trace of it in the database, the service's log, or Caddy's log output under the shipped configuration, including the error line Caddy writes when the service is down. Under the same configuration, an error on the Forum's block still carries its address, which shows the filter is scoped to the count.
- No week id appears in the database file or the log, searched byte for byte.
- The totals view's socket refuses a non-root user, the view refuses a `Host` other than `localhost` or `127.0.0.1`, and none of its routes returns a code or a row.
- The surfaces' retry delay after a `429`, a `5xx` or a network failure is between 1 and 6 hours and differs between attempts.
- The surfaces drop the week's ping, without retrying, on any `3xx` (never following it) and on any `4xx` other than `429`.
- The surfaces store no secret and send no ping before the operator chooses "Count this install" or turns the switch on; before then they write only the "off" or "asked" marker, with no secret and no id in it. Closing the question, or a question never shown, leaves no secret.
- "Don't count" writes only the "off" marker. An install with the "off" marker stays off across an update and is not asked again: no default or migration changes the marker, and an update into counting never creates a secret on that install.
- Closing the question writes only the "asked" marker, with the surface's version and the day. The question is not shown again before 7 days have passed, an update included, and then once more. After a second close it is not shown again, in later versions too.
- An "asked" marker from an earlier version gets the day the new version first runs, and the 7 days count from there. One that was already closed twice is not asked again.
- With `DO_NOT_TRACK=1`, the App and Glass do not ask and send no ping, even after "Count this install". In Glass, the same while VS Code's telemetry is off, following the setting when it changes.
- A flake check fails if the box's Caddy configuration sets any log level below `INFO`, globally or on any logger.
- The unit's hardening is checked with `systemd-analyze security`, and a connect attempt from the service to any IP address fails.
