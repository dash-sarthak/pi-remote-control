# RUNBOOK.md

Operational procedures for developing and running pi-remote-control. Each procedure lists prerequisites, steps, verification, and failure branches. Procedures marked **(planned)** describe phases not yet implemented — see [PLAN.md](PLAN.md).

## Dev loop: app on a physical phone (primary)

No Android Studio, no SDK install — Expo Go renders the app.

**Prerequisites:** Node 22+, pnpm, laptop and phone on the same Wi-Fi (or paired via Tailscale, below), Expo Go installed on the phone.

1. `pnpm --filter mobile android` (starts the Metro dev server and prints a QR code).
2. Scan the QR with the Expo Go app.

**Verify:** the app opens on the phone, and Metro shows the bundle request. To use it with the bridge, follow "Try the app on your phone".

**Failure branches:**

- _Phone can't reach Metro:_ same network? Corporate Wi-Fi client isolation? Fall back to `pnpm --filter mobile start --tunnel` (relays via Expo) or use Tailscale (below).
- _Expo Go shows an SDK-mismatch banner:_ the installed Expo Go build predates the SDK in `apps/mobile/package.json` — update Expo Go from the store.

## Set up Tailscale (laptop and phone)

Tailscale is how the phone reaches the bridge from anywhere, with no open router port. It is a one-time setup. Verified on this laptop (Fedora 44) and an Android phone on 2026-12-18.

Tailscale has no email-and-password accounts. You sign in through an identity provider (Google, Microsoft, GitHub, Apple, or your own via OIDC). The owner's tailnet uses GitHub. PLAN.md, "Tailnet identity", records the alternatives and why they were not chosen.

**Prerequisites:** `sudo` on the laptop, and an account at one of the identity providers.

1. On the laptop, install Tailscale from Fedora's repository and start its service:

   ```sh
   sudo dnf install -y tailscale
   sudo systemctl enable --now tailscaled
   ```

2. Connect the laptop: run `sudo tailscale up`, open the login URL it prints, sign in, and approve the device. Signing up on the website alone does not connect the laptop. `tailscale status` then still says `Logged out` and prints the link to open. Optional: `sudo tailscale set --operator=$USER` lets your user run `tailscale up` and `down` without `sudo`.
3. On the phone, install the Tailscale app, sign in with the same provider, and turn it on.
4. Recommended hardening:
   - turn on two-factor authentication at the identity provider;
   - in the Tailscale admin console, turn on tailnet lock (or at least device approval), so a stolen provider login cannot add devices;
   - add a passkey admin login as a backup, in case you lose access to the provider account.

**Verify:**

- `tailscale status` on the laptop lists both the laptop and the phone, and `tailscale ip -4` prints a `100.x.y.z` address.
- `tailscale ping <phone name>` answers `pong`.
- Reachability from anywhere:
  1. Start the bridge with `"host": "tailscale"` (see "Run the bridge (serve)"). It logs `"msg":"bridge listening"` with that `100.x.y.z` host.
  2. Turn Wi-Fi **off** on the phone, keeping mobile data and Tailscale on.
  3. Open `http://<laptop 100.x address>:<port>/auth` in the phone's browser. **HTTP ERROR 401** is the expected result: the phone reached the bridge, which refused it because it is not paired.
- `curl http://<laptop LAN address>:<port>/auth` from the laptop fails to connect: the bridge is not on the home network.

**Failure branches:**

- _`tailscale status` says `Logged out`:_ open the `Log in at:` link it prints, or run `sudo tailscale up` again.
- _The phone's browser keeps loading, or says the site can't be reached:_
  1. Check that Tailscale is on in the phone app.
  2. Run `tailscale ping <phone>` from the laptop.
  3. Check the firewall. `firewall-cmd --get-zone-of-interface=tailscale0` printing `no zone` means the interface uses the default `FedoraWorkstation` zone, and `firewall-cmd --zone=FedoraWorkstation --list-ports` must include `1025-65535/tcp`. On another distribution or zone, allow the bridge port on `tailscale0`.
- _The bridge exits with `this machine has no Tailscale address`:_ the laptop is logged out, or `tailscaled` is stopped (`systemctl status tailscaled`).

## Dev loop: Tailscale (any network)

**Prerequisites:** Tailscale on laptop and phone, both logged into the same tailnet (see "Set up Tailscale").

1. `tailscale status` on the laptop — note its MagicDNS name (e.g. `laptop.tailnet-name.ts.net`).
2. On the phone, open `exp://<laptop-tailnet-name>:8081` in Expo Go (Metro must run with LAN access: `pnpm --filter mobile start`).

**Verify:** app loads over the tailnet with Wi-Fi disabled on the phone (cellular on).

**Failure branches:**

- _Unreachable:_ `tailscale ping <phone>` from the laptop; check both devices are up in the admin console.
- _Firewall:_ Tailscale is outbound-only; if a host firewall blocks the tailscale0 interface, allow it rather than opening ports.

## Reach the laptop from anywhere (relay VPS)

At home the phone reaches the bridge through `adb reverse` (USB) or wireless debugging. Away
from home the laptop is unreachable by itself: the home line is carrier-grade NAT and has no
IPv6 (verified 2026-12-20), so nothing on the internet can dial it. The relay VPS is the
laptop's public door: the laptop keeps an SSH tunnel open to the VPS, and anyone dialing the
VPS's port 2222 is answered by the **laptop's own sshd**, end to end — the VPS relays
ciphertext and holds no secret. Provisioned 2026-12-20 (owner): Hetzner, Singapore, CPX02,
Rocky Linux 10, €7.99/mo. The reasoning (provider, CGNAT evidence, alternatives rejected)
lives in PLAN.md's Decisions: Transport, Relay, Certificates.

> This section records the relay **as it stands today**: port 2222 answers with the laptop's
> sshd, and the phone does not use it yet. PLAN.md phase 11 replaces that door with `wss://`
> on port 443 ending at the bridge; its relay-switch slice rewrites this section, closes 2222
> and takes the laptop's sshd off the internet.

**Prerequisites:** the Hetzner account; firewall `relay-fw` with exactly two inbound rules —
TCP 22 and TCP 2222 from Any IPv4/Any IPv6.

> **Open finding (2026-12-20):** the VPS answers unfiltered — a port with no listener refuses at
> once instead of timing out — so `relay-fw` is not attached to the server (or allows
> everything). Attach it in the Hetzner console (Firewalls → `relay-fw` → Apply to → the
> server) and add inbound TCP 80 and TCP 443. Until then only sshd (22) and the tunnel's
> listeners answer, so nothing else is exposed, but the firewall is the intended second layer.

Pieces (all verified working on 2026-12-20):

| Piece          | Where                                                                                                                                                              | Contract                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin access   | `root@5.223.36.55:22`, key `~/.ssh/id_ed25519`                                                                                                                     | The owner's personal key; full rights on the VPS                                                                                                                                                                                                                                                                                                                                                                 |
| Relay user     | VPS user `relay`, shell `/sbin/nologin`                                                                                                                            | Its `authorized_keys` is `restrict,port-forwarding,permitlisten="2222",permitlisten="80",permitlisten="443"` + `~/.ssh/pirc_relay_ed25519.pub` — that key can do nothing on the VPS but hold those listeners (80 and 443 added 2026-12-20 for phase 11; the previous file is `authorized_keys.bak-2222`)                                                                                                         |
| Tunnel unit    | laptop `~/.config/systemd/user/pirc-relay.service`, enabled, with linger for `sarthak`                                                                             | `ssh -N -R 0.0.0.0:2222:127.0.0.1:22 relay@5.223.36.55`, keepalives, `Restart=on-failure` every 5 s                                                                                                                                                                                                                                                                                                              |
| VPS sshd       | `GatewayPorts clientspecified` in `/etc/ssh/sshd_config.d/90-relay.conf`                                                                                           | Lets the tunnel bind the public 2222 listener                                                                                                                                                                                                                                                                                                                                                                    |
| VPS low ports  | `net.ipv4.ip_unprivileged_port_start = 80` in `/etc/sysctl.d/90-pirc-relay.conf` (2026-12-20)                                                                      | Lets the non-root tunnel hold the public 80 and 443 listeners; the relay key's `permitlisten` still decides which ports it may take                                                                                                                                                                                                                                                                              |
| VPS updates    | `dnf-automatic.timer` enabled, `apply_updates = yes`                                                                                                               | Security updates land without a maintainer                                                                                                                                                                                                                                                                                                                                                                       |
| Laptop sshd    | enabled; `PasswordAuthentication no`, `KbdInteractiveAuthentication no` in `/etc/ssh/sshd_config.d/90-pirc.conf`                                                   | Key-only as seen from anywhere                                                                                                                                                                                                                                                                                                                                                                                   |
| Fingerprints   | VPS ED25519 `SHA256:jd4/CuJHL/KSDN/40Un6Ba33+VDVwepUFii+7gBbDR4` (port 22); **laptop** ED25519 `SHA256:XZaIb0YXjlTReL3H/GSbsNWSPOkh719h+kIQRtg3E9A` (port 2222)    | The phone pins the **laptop's** — a hostile VPS cannot impersonate it                                                                                                                                                                                                                                                                                                                                            |
| IP certificate | laptop `~/.local/state/pirc/letsencrypt/` (Certbot `--config-dir config --work-dir work --logs-dir logs`); Certbot 5.12.1 installed with `uv tool install certbot` | Let's Encrypt `shortlived` (160 h) certificate for `IP Address:5.223.36.55`, key on the laptop only; chain YE2 → Root YE → ISRG Root X2 → ISRG Root X1. Issued by `certbot certonly --standalone --http-01-address 127.0.0.1 --http-01-port 8080 --required-profile shortlived --ip-address 5.223.36.55` while a tunnel forwards public 80 to laptop 8080. Renewal is not automated yet (phase 11, relay switch) |

**Verify:** from the laptop, `ssh-keyscan -T 6 -p 2222 5.223.36.55 | ssh-keygen -lf -` prints the
laptop's own host keys — the ED25519 line must match `ssh-keygen -lf
/etc/ssh/ssh_host_ed25519_key.pub`; then `ssh -p 2222 -o PubkeyAuthentication=no
probe@5.223.36.55` must be refused with `(publickey,…)` and no `password` among the offered
methods.

**Failure branches:**

- _Port 2222 refused or resets:_ the tunnel is down (`systemctl --user status pirc-relay`) or
  the laptop's sshd is inactive (`systemctl status sshd`) — the listener exists only while both
  live; or the `relay-fw` TCP 2222 rule is missing.
- _The unit is gone after a reboot:_ linger is off — `loginctl show-user sarthak -p Linger`
  must say `yes`; restore with `sudo loginctl enable-linger sarthak`.
- _Admin login to the VPS starts failing:_ the key options in `/home/relay/.ssh/authorized_keys`
  may have drifted, or the server/account was lost (rebuild recipe: this section is the
  recipe; the fingerprints change on rebuild, and the phone must re-scan the new QR).

## Android Emulator without Android Studio (optional)

> **Host status (verified 2026-10-16):** this machine currently **cannot** run the emulator —
> `vmx` is absent from cpuinfo, the kvm module is not loaded, and `/dev/kvm` does not exist.
> Enable VT-x in BIOS/UEFI (then verify with `lscpu | grep Virtualization`) before using this
> section. Until then, the phone-based loop above is the only way to run the app.

**Prerequisites:** KVM working (`lscpu | grep -i Virtualization` shows a line; user can access `/dev/kvm`), JDK 17+.

1. Download only the command-line tools: Android SDK "Command line tools" zip from developer.android.com; unzip to `~/android-sdk/cmdline-tools/latest`.
2. `sdkmanager "platform-tools" "emulator" "platforms;android-35" "system-images;android-35;google_apis;x86_64"` (accept licenses with `--licenses`).
3. `avdmanager create avd -n pirc --package "system-images;android-35;google_apis;x86_64" --device pixel_6`.
4. `emulator -avd pirc` and `pnpm --filter mobile android`.

**Verify:** emulator boots; Expo Go (install the APK inside the emulator) or the Expo dev client loads the app.

**Failure branches:**

- _Emulator won't start: KVM._ `/dev/kvm` must be owned by your user (`sudo chown $USER /dev/kvm` or add to the `kvm` group).
- _Emulator can't reach the laptop:_ use `10.0.2.2` (the emulator's alias for host loopback), never `localhost`. For the bridge, pass `--url ws://10.0.2.2:<port>` to `pair`.

## Prompt pi from the command line (rpc-spike)

Phase 1 proof that the bridge drives `pi --mode rpc`: one prompt in, the streamed reply out. Design and guarantees: [apps/bridge/README.md](apps/bridge/README.md).

**Prerequisites:** `pnpm install` done; `pi --version` works; pi has a default model with credentials (a plain `pi` session can answer a prompt).

1. From the repository root:

   ```sh
   pnpm --silent --filter @pirc/bridge rpc-spike --cwd "$PWD" "Reply with exactly: hello from pi"
   ```

   Options: `--cwd DIR` (the project pi works in; default `apps/bridge`), `--provider NAME`, `--model ID` (default: pi's configured default). Set `PIRC_PI_COMMAND` to use a pi executable other than `pi` on PATH, and `PIRC_LOG_LEVEL=debug` to log every command and response.

**Verify:**

- The reply prints to stdout as it streams, followed by a newline (here: `hello from pi`).
- Exit code is 0 (`echo $?`).
- stderr holds only JSON lines, including `"msg":"pi process started"`, `"msg":"prompt settled"` with `"aborted":false`, and `"msg":"pi process exited"` with `"code":0`.

**Failure branches:**

- _Exit 2, `usage: rpc-spike …` logged:_ no prompt was given, or an option is unknown.
- _Exit 1, `"msg":"rpc-spike failed"` with `failed to start pi (pi)`:_ pi is not on PATH (or `PIRC_PI_COMMAND` is wrong). Install pi or fix the path.
- _Exit 1, error contains `No API key found`:_ pi has no credentials for its default model. Run `pi` and `/login`, or pass `--provider`/`--model` for a configured one.
- _Exit 1, `"msg":"prompt settled"` with an `errorMessage`:_ the model provider failed (outage, quota). The message is the provider's; retry later.

## Run the bridge (serve)

The bridge serves pi sessions to phones over a WebSocket. Every session offers the model exactly `read`, `bash`, `edit`, and `write`, and runs them without asking (auto mode). Your pi extensions, MCP servers, and the project's `.pi/` settings are not loaded. Only paired clients can connect: pair a phone with `pair` (next procedure). The bridge listens on loopback (the default) or on your Tailscale address, never on a LAN. Design and guarantees are in [apps/bridge/README.md](apps/bridge/README.md), and the message format is in [packages/protocol/README.md](packages/protocol/README.md).

**Prerequisites:**

- `pnpm install` has been run.
- `pi --version` works.
- To prompt a session, pi needs a default model with credentials (as for `rpc-spike`). Listing, creating, and resuming sessions work without credentials.

1. Write a config file, for example `~/.config/pirc/bridge.json`. `projects` lists the folders sessions may run in (absolute paths):

   ```json
   { "projects": ["/home/you/code/my-app"] }
   ```

   Optional fields:
   - `"port"`: defaults to `7778`.
   - `"host"`:
     - `127.0.0.1` (the default), `::1`, or `localhost`, for this machine only. An emulator reaches it at `10.0.2.2`, and a USB phone through `adb reverse tcp:7778 tcp:7778`.
     - `"tailscale"`: this machine's Tailscale IPv4 address, looked up at start. Use this for a real phone.
     - A literal Tailscale address (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`).
   - `"tls": { "cert": "/abs/fullchain.pem", "key": "/abs/privkey.pem" }` (optional): serve only `wss://` and `https://` with this certificate. The bridge reads the files again when they change (renewals need no restart) and warns from 48 h before the certificate expires. Used for the relay route (PLAN.md phase 11).
   - `"publicUrl": "wss://…"` (optional, needs `"tls"`): the address phones pair with when it differs from host and port, such as the relay's `wss://5.223.36.55`. `pair` puts it in the link.
   - `"stateDir"`: where pairings are kept. It defaults to `PIRC_STATE_DIR`, then `$XDG_STATE_HOME/pirc`, then `~/.local/state/pirc`.
   - `"pi": { "command": "/path/to/pi", "args": ["--provider", "anthropic"] }`: `command` defaults to `PIRC_PI_COMMAND`, then `pi`. `args` must not contain `--mode`, session flags, or toolset flags (`--tools`, `--extension`, `--no-extensions`, `--no-mcp`, `--approve`, …), because the bridge sets them.

2. Start it from the repository root and leave it running:

   ```sh
   pnpm --silent --filter @pirc/bridge serve --config ~/.config/pirc/bridge.json
   ```

   Instead of `--config` you can set `PIRC_BRIDGE_CONFIG=<path>`. Set `PIRC_LOG_LEVEL=debug` to log every request.

3. Stop it with Ctrl+C (or SIGTERM).

**Verify:**

- stderr shows `"msg":"bridge listening"` with the `host` and `port`, then `"msg":"bridge ready"` with your projects, the `stateDir`, and `pairedClients`. With nothing paired yet, a warning says so.
- Drive it with `ws-request` (next procedure).
- On Ctrl+C the log shows these, in order: `"msg":"bridge shutting down"`, `"msg":"bridge stopped listening"`, then `"msg":"session stopped"` and `"msg":"pi process exited"` for every live session. No `pi` process is left (`pgrep -af 'pi --mode rpc'` is empty).

**Failure branches:**

- _Exit 2, `"msg":"invalid bridge config"`:_ `err.message` names the file and the field. Fix that field. The most common causes are a relative or missing project path, a `host` that is neither loopback nor Tailscale, and a session flag in `pi.args`.
- _Exit 2, `"host" is "tailscale" but this machine has no Tailscale address`:_ Tailscale is not running here. Run `tailscale up`, check it with `tailscale ip -4`, and start the bridge again.
- _Exit 2, `usage: serve …` logged:_ no config was given, or an option is unknown.
- _Exit 1, `"msg":"bridge failed to start"` with `EADDRINUSE`:_ the port is taken, often by another bridge. Stop that one, or set another `port` in the config.

### Keep the bridge running (systemd user service)

A bridge started from a terminal or an agent session dies with it, and the phone then shows "Reconnecting to your laptop…" for good. On the owner's laptop the bridge runs as a user service instead (installed 2026-12-20), so it starts at boot (linger is on for `sarthak`), restarts 5 s after any exit, and logs to the journal.

1. The unit, `~/.config/systemd/user/pirc-bridge.service`:

   ```ini
   [Unit]
   Description=Pi RC bridge: serves pi sessions to the paired phone (loopback, port 7778)
   After=network-online.target

   [Service]
   WorkingDirectory=%h/Projects/personal/pi-remote-control
   Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin
   ExecStart=%h/.local/bin/pnpm --silent --filter @pirc/bridge serve --config %h/.config/pirc/bridge-usb.json
   Restart=always
   RestartSec=5

   [Install]
   WantedBy=default.target
   ```

   It runs through `pnpm`, like step 2, so the pinned pi CLI from `apps/bridge`'s `node_modules/.bin` comes first on `PATH`. It serves `bridge-usb.json` (loopback, port 7778), the config the phone is paired with.

2. Install it: `systemctl --user daemon-reload && systemctl --user enable --now pirc-bridge.service`.
3. Restart it after pulling bridge changes: `systemctl --user restart pirc-bridge.service`. Stop it before starting a bridge by hand on the same port.

**Verify:** `systemctl --user is-active pirc-bridge.service` prints `active`; `journalctl --user -u pirc-bridge.service -o cat` shows `"msg":"bridge listening"` and `"msg":"bridge ready"`, then `"msg":"phone connected"` once the phone's route is up (over USB, `adb reverse tcp:7778 tcp:7778`).

**Failure branches:**

- _`EADDRINUSE` in the journal, the unit restarting every 5 s:_ a hand-started bridge holds 7778. Stop it (`pgrep -af 'src/cli/serve.ts'`).
- _Bridge active but the phone keeps "Reconnecting…":_ the route is missing, not the bridge. `adb devices` is empty when the phone's wireless debugging switched itself off: turn it on again on the phone, then re-run `adb reverse tcp:7778 tcp:7778`.
- _Gone after a reboot:_ linger is off (`loginctl show-user sarthak -p Linger`); see the relay section's failure branches.

## Send the bridge a request (ws-request)

`ws-request` is a stand-in for the phone until the app speaks the protocol. It sends one request and prints every frame from the bridge as one JSON line on stdout. Request types are listed in [packages/protocol/README.md](packages/protocol/README.md).

On first use it pairs itself, through the same `POST /pair` a phone uses. It issues a code in the bridge's state directory and keeps its secret in `<state dir>/ws-request.secret` (owner-only). It then appears in `pair --list` as `ws-request (<hostname>)`.

**Prerequisites:**

- The bridge is running (see "Run the bridge (serve)").
- If your config sets `stateDir`, pass the same directory as `--state-dir DIR`.

1. Run, from the repository root:

   ```sh
   R='pnpm --silent --filter @pirc/bridge ws-request'
   $R '{"type":"list_projects"}'
   $R '{"type":"create_session","cwd":"/home/you/code/my-app"}'
   ```

2. Copy the `id` from the `create_session` result. Prompt the session and watch it stream:

   ```sh
   $R --until-settled '{"type":"pi_command","sessionId":"<id>","command":{"type":"prompt","message":"Reply with exactly: hello from pi"}}'
   ```

3. Close the session, list it, and resume it:

   ```sh
   $R '{"type":"close_session","sessionId":"<id>"}'
   $R '{"type":"list_sessions","cwd":"/home/you/code/my-app"}'
   $R '{"type":"resume_session","sessionId":"<id>"}'
   ```

   Options:
   - `--url ws://HOST:PORT`: defaults to `ws://127.0.0.1:7778`.
   - `--state-dir DIR`: the bridge's state directory, which `ws-request` pairs through.
   - `--until-settled`: works with `pi_command` only, and keeps printing until `agent_settled`.

   The request `id` defaults to `ws-request`.

**Verify:**

- The first run logs `"msg":"ws-request paired with the bridge"`. Later runs do not.
- The first line is always `{"type":"hello","protocolVersion":3}`.
- Each request prints one `"type":"response"` line, and the exit code is 0 (`echo $?`).
- With `--until-settled`, `"type":"event"` lines follow: `message_update` with the reply's text deltas, ending with `{"type":"event",…,"event":{"type":"agent_settled","aborted":false}}`.
- After `close_session`, the session is listed with `"live":false` and with the prompt as its `title`. `resume_session` makes it `"live":true` again, and a `pi_command` of `{"type":"get_messages"}` returns the earlier prompt.
- A session started in a terminal (`cd` to the project, run `pi`, and send one message) also appears in `list_sessions`, and it can be resumed.

**Failure branches:**

- _Exit 1, `ws-request failed: cannot reach the bridge`:_ the bridge is not running, or `--url` names the wrong port.
- _Exit 1, `ws-request is not paired with this bridge`:_ its pairing was revoked, or the bridge uses another state directory. Delete the `ws-request.secret` file the message names and run it again.
- _Exit 1, `ws-request failed: pairing was refused`:_ `--state-dir` is not the bridge's state directory, or pairing is locked after wrong codes (restart the bridge).
- _Exit 1, response `"code":"project_not_allowed"`:_ `cwd` must be one of the `cwd` values from `list_projects`, spelled exactly the same.
- _Exit 1, `"code":"session_not_live"`:_ the session was closed or its pi exited. `resume_session` it.
- _Exit 1, `"code":"pi_unavailable"`:_ pi failed to start or exited. The bridge log has the pi stderr lines (`"msg":"pi stderr"`) and the exit.
- _Exit 1, `"code":"pi_rejected"`:_ pi refused the command, and the message is pi's. For a prompt during a run, add `"streamingBehavior":"steer"` or `"followUp"` to the command.
- _Exit 2, `usage: ws-request …`:_ the request is not valid JSON or not a valid request (the log `reason` says which), or `--until-settled` was used without `pi_command`.

## Pair a phone (pair)

A phone may connect only after pairing:

1. The laptop issues a one-time code and shows it as a QR code.
2. The phone sends the code with a secret it generated itself.
3. From then on, the phone presents that secret on every connection.

The bridge stores only hashes. Design: [packages/protocol/README.md](packages/protocol/README.md#pairing-and-authentication).

**Prerequisites:**

- A bridge config (see "Run the bridge (serve)") with a fixed `port`.
- For a real phone: Tailscale on the laptop and the phone, signed in to the same tailnet, and `"host": "tailscale"` in the config. Check with `tailscale ip -4` on the laptop.
- The bridge does not need to be running to issue a code, but it must be running when the phone redeems it.

1. Issue a code, from the repository root:

   ```sh
   pnpm --silent --filter @pirc/bridge pair --config ~/.config/pirc/bridge.json
   ```

   It prints a QR code and, below it, the same link as text: `pirc://pair?bridge=ws%3A%2F%2F<host>%3A<port>&code=<code>`. The code works once, within five minutes. The link points at `--url`, else the config's `"publicUrl"`, else its host and port (`wss://` when the config has `"tls"`). Pass `--url ws://HOST:PORT` or `--url wss://HOST[:PORT]` to point it somewhere else, for example a MagicDNS name.

2. On the phone, scan the QR code with the app's pairing screen (see "Try the app on your phone"). Any other client pairs by sending `POST http://<host>:<port>/pair` with `{"code":…,"secret":<64 hex>,"name":…}`, as `ws-request` does.

3. List and revoke pairings:

   ```sh
   pnpm --silent --filter @pirc/bridge pair --config ~/.config/pirc/bridge.json --list
   pnpm --silent --filter @pirc/bridge pair --config ~/.config/pirc/bridge.json --revoke <id>
   ```

**Verify:**

- The bridge log shows `"msg":"phone paired"` with the phone's `name`.
- `--list` prints one JSON line per client: `{"id":…,"name":…,"pairedAt":…}`.
- After `--revoke`, a connected client is disconnected with close code `4401` within two seconds (`"msg":"disconnected a revoked phone"`), and it cannot reconnect.
- No code or secret appears in any log, or in `clients.json` or `pairing-codes.json` in the state directory. Both files hold hashes only, and both are mode `0600`.

**Failure branches:**

- _Exit 2, `the config has no fixed "port"`:_ set `"port"` in the config, or pass `--url`.
- _A `warn` log saying the bridge listens on loopback:_ a real phone cannot reach `127.0.0.1`. Set `"host": "tailscale"`, or use `adb reverse tcp:<port> tcp:<port>` with a USB phone, or `--url ws://10.0.2.2:<port>` with the emulator.
- _The phone gets `invalid_code` (HTTP 403):_ the code expired (after five minutes), was already used, or came from another state directory. Run `pair` again.
- _The phone gets `pairing_locked` (HTTP 429):_ five wrong codes arrived in a row. Restart the bridge, then pair again.
- _Exit 1, `no paired client has that id`:_ check the id with `--list`.

## Try the app on your phone

The app runs in Expo Go and loads from the laptop's dev server over Tailscale. It covers pairing, projects, and sessions (Phase 5 slice 2). The chat screen is still plain rows; the real chat arrives in slice 3.

**Prerequisites:**

- "Set up Tailscale" is done, and `tailscale status` lists the laptop and the phone.
- Expo Go is installed on the phone (Play Store), in a version that supports SDK 58.
- A bridge config with `"host": "tailscale"` and a fixed `"port"` (see "Run the bridge (serve)").

1. Start the bridge and leave it running:

   ```sh
   pnpm --silent --filter @pirc/bridge serve --config ~/.config/pirc/bridge.json
   ```

2. In a second terminal, start the app's dev server on the laptop's Tailscale address:

   ```sh
   REACT_NATIVE_PACKAGER_HOSTNAME=$(tailscale ip -4) pnpm --filter mobile start
   ```

   It prints a QR code and an `exp://100.x.y.z:8081` address.

3. On the phone, open Expo Go and scan that QR code, or enter the `exp://…` address. The app opens on **Pair with your laptop**, and asks for the camera the first time.
4. In a third terminal, run `pair` (see "Pair a phone"). Point the app's camera at the QR code that `pair` prints, or paste the `pirc://pair?…` link into the field and press **Pair**.
5. Tap a project, then **New session**, or tap an existing session.

**Verify:**

- After pairing, the app shows your projects. The bridge log shows `"msg":"phone paired"` with your phone's name, and then `"msg":"phone connected"`.
- A project lists its sessions newest first, sessions started from a terminal included, with running ones badged **Running**.
- **New session** opens a session showing "No messages yet". Opening a stored session shows its earlier conversation.
- Stop the bridge (Ctrl+C). The app shows "Can't reach your laptop. Retrying…". Start it again, and the banner goes away by itself.
- `pair --revoke <id>` (the id is in `pair --list`) shows "This phone is no longer paired with your laptop." within two seconds. **Pair again** returns to the pairing screen.
- Fully close and reopen the app (or Expo Go). It goes straight to your projects, because the pairing is kept in the phone's secure storage.

**Failure branches:**

- _Expo Go can't load the app:_ check that the dev server printed a `100.x` address, not a `192.168.x` one. Without `REACT_NATIVE_PACKAGER_HOSTNAME` the server offers the LAN address, which does not work from mobile data. Check the laptop's firewall the same way as for the bridge (port 8081).
- _Expo Go shows an SDK-mismatch banner:_ update Expo Go from the store.
- _Pairing says "Can't reach your laptop":_ the bridge is not running, or is not on `"host": "tailscale"`, or Tailscale is off on one device.
- _Pairing says the code "was already used or has expired":_ run `pair` again. Each code works once, for five minutes.
- _The banner stays on "Can't reach your laptop":_ open `http://<laptop 100.x>:<port>/auth` in the phone's browser. **HTTP ERROR 401** means the bridge is reachable, so check the bridge log. No answer means a network problem (see "Set up Tailscale").

## Build the shell APK (no Gradle)

The native shell (apps/android, decision 2026-12-19) builds without Gradle or Android Studio: `javac → D8 → aapt2 → zipalign → apksigner`, every tool pinned by sha256 (apps/android/README.md). Its UI is PiChat's own (`assets/UPSTREAM.json`), talking to the bridge through `@pirc/client`.

**Prerequisites:**

- `adb` reaches the phone — over USB, or over wireless debugging paired once: on the phone, Developer options → **Wireless debugging** → **Pair device with pairing code**, then `adb pair <ip:port> <code>` and `adb connect <ip:port>` (the connect port is on the same phone screen). Works over the home Wi-Fi or the tailnet; the script targets whichever transport is in device state.
- _First install only:_ accept Android's "install unknown apps" prompt for adb if it appears.

1. Fetch the pinned tools (once, ~270 MB, network needed):

   ```sh
   pnpm --filter android fetch-tools
   ```

2. Build and sign the APK:

   ```sh
   pnpm --filter android apk
   ```

   It prints `build/apk/shell.apk`, and `apksigner verify` passes it. The signing key `.keystore` is created on the first build; keep a backup — a new key means uninstalling the app first.

3. With the phone attached (or wireless adb connected), install, launch, and assert the boot:

   ```sh
   pnpm --filter android verify-on-device
   ```

4. Prove pairing end to end, all local — the script boots a real bridge on this laptop's loopback, routes the phone to it with `adb reverse`, mints a pairing link, and pushes it into the app as the `pirc://` deep link (exactly what the QR encodes). The app pairs, connects, and draws its lists from the bridge's answers:

   ```sh
   pnpm --filter android verify-pairing
   ```

5. Prove the chat end to end, all local — same as `verify-pairing`, then routes into this repository's newest pi session (`am start --es open`) and asserts the transcript drew from the bridge (stored messages, no model call):

   ```sh
   pnpm --filter android verify-chat
   ```

   For the human paths: run `pair` (see "Pair a phone (pair)"), tap **Scan the QR code** in the app, and point the camera at the laptop's QR code. Open a session (or **New session**), type in the composer, and **Send** — while pi runs the composer offers **Steer**, **Queue** and **Stop**. The model chip opens PiChat's model sheet; a new session starts on **GLM-5.3 Flash · Max** (owner decision 2026-12-19), and picking another choice applies it with pi's `set_model` and `set_thinking_level`.

**Verify:**

- `verify-on-device` ends with `PASS: the shell booted on the phone`, asserting the page booted to pairing (`pair screen shown`) or to its stored pairing (`paired ok`) — plus a screenshot to `apps/android/build/shots/spike.png`.
- `verify-pairing` ends with `PASS: paired over the wire, and the projects came from the bridge`, asserting `pair redeemed` (the one-time code redeemed through `POST /pair`), `paired ok` (the WebSocket opened with the URL-carried secret), and `recents N` (the bridge's sessions, drawn in PiChat's drawer).
- `verify-chat` ends with `PASS: the chat opened a real session, drew its transcript, came back after a background stop, and a fresh launch landed on New Chat`. On the way it asserts:
  - the pairing chain;
  - `nav open <id>`: the shell clicked this repository's newest chat in the drawer;
  - `snapshot N`: the chat's N stored messages reached PiChat's chat view;
  - `launch resumed` and `restore open <id>`: after going home and `am kill`, which stops a background app the way Android does, a relaunch brought the chat back;
  - `launch fresh` with no `restore open`: after `am force-stop`, which is closing the app, a relaunch landed on New Chat.
- Both re-pair the phone with a throwaway bridge: afterwards pair it again with your own (`pair`, then scan).
- The pairing state persists: the secret lives in the shell's Keystore-backed store, the bridge address in the page's localStorage; a later boot connects without pairing.

**Failure branches:**

- _"no phone attached":_ `adb devices` shows nothing — check the USB cable, and accept the "Allow USB debugging" prompt on the phone.
- _"sha256 mismatch":_ a download was corrupted or the artifact changed upstream; delete the named file under `apps/android/tools/dl/` (or `tools/java/`) and run fetch-tools again.
- _"INSTALL_FAILED_UPDATE_INCOMPATIBLE":_ a differently-signed build is installed; uninstall it (`adb uninstall dev.pirc.shell`) and install again.
- _The screenshot shows the lock screen:_ the phone woke locked; unlock it and run the command again.
- _The app says "This app and the laptop's bridge are different versions":_ the protocol changed (CHANGELOG.md). Restart the bridge from the same checkout (Ctrl+C, then `serve` again; live sessions stop and resume from disk on the next open) and install the APK built from it.
- _The app says "Reconnecting to your laptop…" and never connects:_ the phone cannot reach the address it paired with. Paired over USB (`127.0.0.1`), the route is `adb reverse`, which is lost whenever adb reconnects (wireless debugging gets a new port): `adb reverse tcp:7778 tcp:7778` (the bridge's port) restores it, and the app finishes connecting by itself. Paired over the tailnet, open Tailscale on the phone.

## PiChat reference (UI upstream)

The shell's UI is ported **as is** from the phone's running PiChat — look, feel and components come from that checkout, not from GitHub's main branch. The laptop keeps a copy at `~/Projects/personal/pichat-reference/pichat/`, with the exact source commit in `UPSTREAM.txt`.

- Source: Termux, `~/projects/pichat`, branch `preview/flat-surface` (HEAD `6c6eb4b`, captured 2026-12-19).
- Access: `adb forward tcp:18022 tcp:8022`, then `ssh -i ~/.ssh/pichat_termux_ed25519 -p 18022 localhost` (the key is authorized in Termux's `~/.ssh/authorized_keys`; the tunnel rides the USB wire, nothing listens on the network).
- Refresh the copy after the phone's checkout moves:

  ```sh
  cd ~/Projects/personal/pichat-reference
  head=$(ssh -i ~/.ssh/pichat_termux_ed25519 -p 18022 localhost 'cd ~/projects/pichat && git rev-parse HEAD')
  ssh -i ~/.ssh/pichat_termux_ed25519 -p 18022 localhost \
    'cd ~/projects/pichat && tar czf - public src test java package.json tools/visual' > pichat.tgz
  rm -rf pichat/public pichat/src pichat/test pichat/java pichat/package.json pichat/tools
  tar xzf pichat.tgz -C pichat && rm pichat.tgz
  echo "$head" > pichat/UPSTREAM.txt
  ```

- The copy holds `src/` too: pi-serve's wire mapping, which the visual check runs.
- The port rewrites only the transport seam: `api.js` and `sse-reader.js` (HTTP+SSE to pi-serve) become `@pirc/client`'s `ChatBackend` (WebSocket to the bridge), and the pairing screen takes the bridge's link. Every other file under `public/` is copied byte for byte into `apps/android/assets/`, with its specs into `apps/android/test/`.

### Follow a new PiChat commit

1. Refresh the reference copy (above).
2. Copy PiChat's changed files over the shell's: `rsync -a --exclude vendor/artifact --exclude sse-reader.js --exclude api.js --exclude pairing.js --exclude pairing-view.js --exclude fixture-agent.js --exclude index.html ~/Projects/personal/pichat-reference/pichat/public/ apps/android/assets/`. Then re-apply the recorded change to `model-plan.js` and merge `index.html` by hand (the manifest's `changed` entries say what each holds).
3. Rewrite the manifest: `pnpm --filter android upstream ~/Projects/personal/pichat-reference/pichat`. It lists every file it cannot account for (a new PiChat file, a drifted copy) and writes nothing until each is ported, or listed with why.
4. Port the matching PiChat specs from `test/` (paths `../public/` → `../assets/`), then `pnpm verify`.
5. Check the look: `pnpm --filter android visual` must end with `0 of … pixels differ`.

### Check the look (visual)

```sh
pnpm --filter android visual
```

**Prerequisites:** `firefox` on the PATH (headless; first run: 162.0), the reference copy with `public/` and `src/` (or `PICHAT_REFERENCE=<checkout>`), and the pinned pi (`pnpm install`). No phone, no network.

It plays `apps/android/tools/visual/conversation.json` through a real bridge (pinned pi, scripted model), opens the chat in Pi RC as shipped (a stand-in answers only for the Java shell's `shellBridge`) and in PiChat's own modules, and compares the two 412×915 shots.

**Verify:** the last line reads `4 transcript rows; 0 of 376980 pixels differ`; `apps/android/build/visual/` holds `pirc.png`, `pichat.png` and `diff.png`.

**Failure branches:**

- _Pixels differ:_ open `diff.png` (differences in red over a faded PiChat shot) and the two shots. A changed or replaced file has drawn new markup or styles; make it draw what PiChat draws.
- _"no PiChat checkout":_ refresh the reference copy including `src/`.
- _"the chat did not open with N rows":_ the app failed to boot or attach; the page's console lines are printed above the error.

## Agent tooling: Expo MCP server

`.pi/mcp.json` registers the official Expo MCP server (`https://mcp.expo.dev/mcp`) for AI agents working in this repo — live Expo docs (`read_documentation`, `learn`), version-correct installs (`add_library`), and later EAS build tools.

1. Trust the project when pi prompts on first start in it (required before `.pi/mcp.json` is read).
2. `/mcp` in a pi session shows the server state; first use needs `/mcp login expo` (OAuth in browser).
3. Claude Code reads the same file through the `.mcp.json` symlink; approve the `expo` server when Claude Code asks, then authenticate with `/mcp`.

**Verify:** `/mcp` lists `expo` as connected with tools.

**Failure branches:**

- _"ignored because the project is not trusted":_ accept the trust prompt when starting pi in this directory.
- _Auth errors:_ re-run `/mcp login expo`.

## Audits

An independent judge audits the repository whenever you start one: code, HLD, LLD, comments, documentation, tooling, CI, hygiene, security, and the product's output, the last by running the documented procedures in this file. Nothing schedules audits. Each audit runs in a fresh session with no project instructions, memory, or saved sessions, on the judge you choose: Claude (Claude Code, model `opus`) or GLM (pi, model `zai-coding-cn/glm-5.3`). Results:

- branch `audit/N` on GitHub, containing `audit/N/report.md` and `audit/N/findings.json`
- GitHub issue titled `audit/N` with label `audit`, whose body is the report
- local copy in `./audit/N/` (git-ignored on `main`), plus `session.log`, the judge's full output

Numbers start at 0 and increase by one per audit, whichever judge ran it.

### Run an audit

**Prerequisites:** `gh auth status` shows you logged in; the judge's harness (`claude` or `pi`) on PATH and logged in; push access to `origin`; the code to audit is on `origin/main` (the judge audits `origin/main`, not your working tree).

1. In Claude Code or pi, started in this repository, invoke the `audit` skill and name the judge:

   | Judge  | In Claude Code  | In pi                 |
   | ------ | --------------- | --------------------- |
   | Claude | `/audit claude` | `/skill:audit claude` |
   | GLM    | `/audit glm`    | `/skill:audit glm`    |

   With no judge named, the judge runs on the harness you invoked it from. Add a model id to override the default, for example `/audit glm zai-coding-cn/glm-5.3-flash`.

2. The agent shows the planned audit number, harness, model, and worktree, runs the audit (this can take hours), and reports the issue link.

Without an agent, the same launcher runs directly: `pnpm -s audit:start --harness claude-code` or `pnpm -s audit:start --harness pi`, optionally with `--model ID`; add `--dry-run` to print the plan as JSON and change nothing.

**Verify:** the last stderr line is JSON with `"msg":"audit published"` and an `issueUrl`; `./audit/N/report.md` exists; `gh issue list --label audit` lists `audit/N`.

**Failure branches:**

- _`"msg":"invalid arguments"`:_ `--harness` is missing or not `claude-code` or `pi`; the `reason` field says which.
- _`"msg":"judge session failed; worktree kept for inspection"`:_ the harness exited non-zero. Read `./audit/N/session.log`. Remove the worktree and the unpublished branch before retrying: `git worktree remove --force <worktree>` and `git branch -D audit/N`.
- _`"msg":"judge output is invalid"`:_ the judge wrote a `findings.json` that breaks the report format; the log lists each problem. Clean up as above and rerun.
- _`"msg":"audit failed"` mentioning `git push` or `gh`:_ check `gh auth status` and push access, then clean up as above.

## Harness parity (Claude Code and pi)

Both harnesses read the same instructions, skills, and MCP servers through symlinks (`CLAUDE.md -> AGENTS.md`, `.claude/skills -> ../.agents/skills`, `.mcp.json -> .pi/mcp.json`).

**Verify:** `pnpm --filter @pirc/tooling test` passes; its harness-parity test names any file that breaks parity and what it must be instead.

## Troubleshooting quick table

| Symptom                                                              | Likely cause                                      | Fix                                                                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `pnpm: command not found`                                            | Not installed / PATH                              | `npm install -g pnpm` (installs to `~/.local/bin`)                                                  |
| `pi: command not found` in bridge logs                               | pi CLI missing on PATH                            | Install pi; verify `pi --version`                                                                   |
| `pi_unavailable` on `create_session`                                 | pi missing, or `pi.command` wrong                 | `pi --version`; fix `pi.command` in the bridge config or `PIRC_PI_COMMAND`                          |
| Project skills, MCP servers or extensions missing in a phone session | By design: fixed toolset (PLAN.md, Tool policy)   | Sessions offer only `read`, `bash`, `edit`, `write`; new tools come as shared extensions (Phase 10) |
| `refused an unpaired connection` in bridge logs                      | A client without a paired secret tried to connect | Pair it with `pair`; if unexpected, check `pair --list` and revoke what you do not recognise        |
| `cancelled an extension dialog` in bridge logs                       | An extension asked the user something             | Expected in auto mode; nothing waits. The `title` field names the dialog                            |
| Terminal sessions missing from a list                                | pi `settings.json` sets `sessionDir`              | Not supported yet; set `PI_CODING_AGENT_SESSION_DIR` for both pi and the bridge instead             |
| Wrong node version                                                   | nvm not loaded                                    | `nvm use` (repo pins Node 22 via `.nvmrc`)                                                          |
| Commit blocked by commitlint                                         | Message not Conventional Commits                  | Prefix with `feat:`/`fix:`/`chore:` …                                                               |
| CI red, local green                                                  | Frozen lockfile drift or env diff                 | `pnpm install --frozen-lockfile` locally; compare Node version (CI uses `.nvmrc`)                   |
