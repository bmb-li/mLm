# Embedded VM assets

The in-app Linux sandbox is a proot + Ubuntu rootfs pair that lives entirely
inside mLm's private storage: one app, one uid, no external Termux install.
Neither the rootfs nor the proot binaries are committed to git (the repository
ignores `*.so` and `assets/`), so run the fetch script once per clone.

| File | Origin | Licence | Committed |
| --- | --- | --- | --- |
| `rootfs.tar.gz` | [Ubuntu Base 24.04 arm64](https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/) | Ubuntu component licences (GPL-compatible mix) | no — fetch it |
| `zeroclaw` | [zeroclaw-labs/zeroclaw](https://github.com/zeroclaw-labs/zeroclaw) `aarch64-unknown-linux-musl` build (static) | MIT OR Apache-2.0 | no — fetch it |

> The agent must be the **musl static** build. It runs inside the Ubuntu guest, so
> the `aarch64-linux-android` (bionic) release cannot execute there.

Everything else lives in `android/app/src/main/jniLibs/arm64-v8a/`:

| File | Origin | Licence |
| --- | --- | --- |
| `libproot.so` | Termux `proot` package, renamed so Android extracts it with +x | GPL-2.0 |
| `libprootloader.so`, `libprootloader32.so` | same package | GPL-2.0 |
| `libtalloc.so` | Termux `libtalloc` package | LGPL-3.0-or-later |
| `libandroid-shmem.so` | Termux `libandroid-shmem` package | Apache-2.0 |

Run `scripts/fetch-vm-assets.sh` once per clone to download the rootfs (and drop
a `zeroclaw` binary here if you want the agent pre-installed).

proot and the rootfs programs are separate executables started as child
processes of this app, not linked into it; sources are available from the
upstream projects listed above.
## Build step

```bash
./scripts/fetch-vm-assets.sh          # once per clone: proot + rootfs + agent
./scripts/fetch-vm-assets.sh --force  # refresh everything
./scripts/fetch-vm-assets.sh --no-agent
```

Then build as usual. Nothing is compiled from source: proot comes from Termux
packages and the rootfs/agent are prebuilt archives.

## Runtime layout

```
files/vm/root      Ubuntu rootfs (proot -r target), fully app-private
files/vm/home      bind mounted at /root/home inside the guest
files/vm/tmp       bind mounted at /dev/shm
files/vm/config    resolv.conf, fake /proc and /sys entries
files/vm/logs      agent.log (streamed stdout/stderr of the agent)
```

`VmForegroundService` runs while the sandbox is installing or the agent is
working, holding a partial wake lock so the process is not reclaimed.

## How the app talks to the agent

`zeroclaw acp` serves ACP (JSON-RPC 2.0) on its own stdin/stdout, so the
transport is the process pipes:

```
chat UI → LlmClient(agent) → AcpClient → stdioTransport → VmModule.writeAgentStdin
                                 ^                              |
                                 └── VmAgentStdout events ◄─────┘
```

No port, no pairing code, no bearer token: nothing else on the device can reach
the agent. The HTTP gateway (`zeroclaw gateway start --port N`) still exists and
`buildGatewayStartCommand` / `buildPaircodeCommand` keep it usable for debugging,
but it is not on the default path.

## Device-validated notes (Redmi K70 Pro, Android 15, no root)

| Finding | Why it matters |
| --- | --- |
| `--link2symlink` is **required** | Android denies `link()` for app data; without the flag `dpkg` fails with `error creating new backup file '/var/lib/dpkg/status-old': Permission denied` and `apt-get install` aborts after unpacking |
| The rootfs needs a CA bundle | `ubuntu-base` ships no trust store, so every HTTPS call fails with `curl: (77) error setting certificate file`. The installer builds `etc/ssl/certs/ca-certificates.crt` from `/system/etc/security/cacerts` (149 certs, ~770 KB), which makes `git clone https://` and HTTPS APIs work |
| `apt-get update` pulls ~210 MB of indexes | The rootfs grows from ~297 MB to ~500 MB after the first update; worth a "clean" action later |

Verified end to end on device: install → `uname -a` shows `6.8.0-PRoot-mLm`, `id -u` is 0, `apt-get update` + `apt-get install -y curl git` succeed, `git --version` works and an HTTPS request returns 200 from inside the guest.

## Agent transport notes (device-validated)

- `zeroclaw acp` speaks **newline-delimited JSON-RPC** on stdio (confirmed in
  `crates/zeroclaw-channels/src/orchestrator/acp_server.rs`: `read_line`).
- Only **one** ZeroClaw process may own `/root/.zeroclaw/data`. A leftover
  process from a previous app run blocks the next start with
  "Cannot run `zeroclaw acp` while another ZeroClaw process owns the config
  state", so the native bridge now replaces a non-piped agent instance instead
  of reusing it.
- Release binaries ship **without the web dashboard**: `GET /` answers
  "Web dashboard not available...". The embedded dashboard is only present in a
  source build with `web/dist`, so mLm drives the agent over ACP rather than a
  WebView.

## Agent dashboard (web UI) from disk

`zeroclaw` serves its dashboard from a directory (`gateway.web_dist_dir`), so the
SPA never has to be compiled into the Rust binary:

1. `scripts/fetch-vm-assets.sh` extracts `web/dist` from the release archive and
   packs it as `assets/vm/web.tgz`.
2. On first agent start the app unpacks it to `/root/.zeroclaw/web/dist`.
3. The generated config points at it and the WebView loads
   `http://127.0.0.1:42617/`.

**Restyling without rebuilding anything** — drop the new build on shared storage
and copy it in from the VM console:

```sh
# phone: copy your new dist/ to /sdcard/mlm-web/
cp -r /sdcard/mlm-web/* /root/.zeroclaw/web/dist/
```

Then reload the agent panel in mLm. No `gradle`, no `cargo`.

Config notes:
- `schema_version = 4` matches `CURRENT_SCHEMA_VERSION` in
  `crates/zeroclaw-config/src/migration.rs`; without it the dashboard shows a
  "path differs from on-disk schema_version" banner.
- Files carrying the `# Generated by mLm` marker are rewritten when settings
  change, and the gateway is restarted only when the content actually changed.

## Terminal (PTY)

Android gives apps no PTY API, so the terminal allocates one inside the guest:
`script -qfc 'stty rows R cols C; exec <prog>' /dev/null` (util-linux `script`
opens /dev/ptmx and wires the child to the slave). Without it, `vim`, `htop` and
the agent REPL cannot run at all.

Rendering is xterm.js inside a WebView (`android/app/src/main/assets/terminal/`,
staged by `scripts/fetch-terminal-assets.sh`), because a plain Text view cannot
draw cursor addressing or colours. Data path:

```
xterm.js --postMessage--> RN --writeShellInput--> PTY (script)
        <--injectJavaScript-- RN <--VmShellOutput-- PTY output
```

Two sessions, switchable in the header:
- **Agent** (default): `zeroclaw agent --agent main` — the interactive REPL.
- **Linux**: `bash --noprofile --norc -i`.

`zeroclaw agent` needs exclusive ownership of `/root/.zeroclaw/data`, so the
gateway is stopped while the REPL runs (and restarted when leaving the screen);
the lifecycle lock is cleared right before exec.
