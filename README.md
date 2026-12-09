# fpr-video-platform

A low-volume video platform written in FP-RISC. The design is
[docs/2026-12-01-VIDEO-PLATFORM-PROPOSAL.md](docs/2026-12-01-VIDEO-PLATFORM-PROPOSAL.md);
its status section says what is built.

What exists now is milestone 1, **static playback**:

- **Object store.** Content-addressed and append-only. Every object is named
  by the SHA-256 of its bytes, checked as it is written.
- **Origin.** An HTTP/1.1 origin in FP-RISC with Range, conditional requests
  and keep-alive.
- **Sample video.** A Sol script makes it from a generated test pattern.
- **Watch page.** The player runs the design's state machine, plays through
  a small MSE player (or the browser's own HLS where MSE cannot play the
  stream), and picks renditions with a pure ABR function.
- **Checks.** Tests, plus a browser check of the timing budgets.

## Quick start

You need:

- FP-RISC 0.18.0 or 0.19.0 as `fpr` (from fprmeta). Nothing here needs a
  main-only feature.
- ffmpeg with libx264 and the aac encoder, for the sample.

From a fresh clone:

```bash
mkdir -p build
```

```bash
fpr build src/main.fpr -o build/vp
```

```bash
fpr sol tools/ingest.sol
```

```bash
build/vp serve
```

Then open <http://127.0.0.1:8080/watch/sample> (the index is `/`).

- `tools/ingest.sol` encodes a 30 s sample in about 17 s and stores it under
  `data/`. The same options make the same objects, so running it again
  stores nothing new. Options: `--root=`, `--id=`, `--title=`,
  `--seconds=`, `--keep-work`.
- `vp serve` serves `data/` and the player in `web/`.
- The page uses the MSE player wherever the browser's MSE can play the
  stream, and the browser's own HLS otherwise. Add `?engine=mse` or
  `?engine=native` to choose.

The `vp` command:

```text
vp serve  [--root=data] [--host=127.0.0.1] [--port=8080] [--web=web]
          [--idle-ms=30000] [--header-bytes=65536] [--quiet]
vp put    [--root=data] [--expect=HASH] FILE...   store files, print their hashes
vp verify [--root=data]                          re-hash every object, report damage
vp probe  FILE                                   codecs and size of an MP4 init segment, as JSON
```

`--idle-ms` and `--header-bytes` are policy settings. A connection idle that
long is closed; one that has sent half a head by then gets 408. A head
larger than `--header-bytes` gets 431. Port 0 picks a free port, and the
first line printed says which.

## Layout

| path | what it is |
|---|---|
| `src/store.fpr` | the object store (section 4.3) |
| `src/http1.fpr` | HTTP/1.1 as pure functions: request heads, ranges, conditional requests, response heads |
| `src/origin.fpr` | routes and the cache header table of section 4.2 |
| `src/serve.fpr` | the connection loop: keep-alive, pipelining, streaming bodies |
| `src/pages.fpr` | the watch page and the index; hashed asset names |
| `src/machine.fpr` | the player's state machine (section 7.1), as data the page embeds |
| `src/abr.fpr` | the rendition choice (section 7.2), a pure function |
| `src/mp4.fpr` | reads codecs from an MP4 init segment, for the playlists' CODECS |
| `src/main.fpr` | the `vp` command |
| `web/player.js`, `web/player.css` | the player |
| `tools/ingest.sol` | makes and publishes the sample video |
| `tools/abr-vectors.fpr` | ABR cases for the browser check |
| `tools/check-browser.sol` | runs the browser check against a fresh origin |
| `tests/*.fpr` | the FP-RISC tests |
| `tests/browser/playback.cjs` | the browser check itself (Playwright) |

## Tests

```bash
fpr test
```

That runs the eight test files, 302 checks:

- the store;
- request heads, ranges and every response header, without a socket;
- the origin over a real socket: keep-alive, pipelining, an 8 MB body, a
  peer that leaves mid-body, refusals and timeouts;
- the state machine;
- the ABR rules and a replay of six network traces;
- the MP4 probe.

Under 0.19.0, `fpr test` refuses the project, because `fpr.toml` pins 0.18.0
(see the gaps below). Name the files instead:

```bash
fpr test tests/*.fpr
```

### The browser check

```bash
fpr sol tools/check-browser.sol
```

It needs:

- the sample ingested first;
- Node with Playwright on `NODE_PATH`;
- a Chromium that plays H.264 and AAC: Playwright's own, or the one
  `CHROME_BIN` names.

On the Mac this was written on:

```bash
export NODE_PATH=$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules
```

```bash
export CHROME_BIN=$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell
```

It builds `vp`, serves the store on a free port and plays the video in
headless Chromium over an emulated 5 Mbit/s link with 20 ms added to each
request. It checks section 7.3's budgets on the engine the page picks in
Chromium, which is the MSE player:

- navigation to the poster with a warm cache;
- play to first frame;
- seek to playing frames;
- every input's acknowledgement;
- no stalls.

Chromium's own HLS is measured the same way. Its misses are printed for
information, since no Chromium viewer gets it. On both engines the check
also covers the end and replay, a keyboard pause and every transition
against `src/machine.fpr`. Once, it checks that `web/player.js`'s
`choose()` answers what `src/abr.fpr` does on 516 cases. Options:
`--root=`, `--video=`, `--runs=` (default 3). Results go to
`build/browser-check.json`.

A missed budget fails the check unless the `KNOWN` list in
`tests/browser/playback.cjs` names it with a reason; known misses are printed
on every run. None is listed.

## Milestone 1: what it covers and what is left

**Covered:**

- the store, with `vp put` and `vp verify`;
- the origin, with the cache headers of 4.2;
- the sample's renditions, playlists, progressive MP4, poster and pointer
  (4.1);
- the player: state machine (7.1); the MSE player, or native HLS where MSE
  cannot play the stream; ABR (7.2); and hash checks of every object it
  fetches (4.3);
- the budgets of 7.3, except the two below.

[docs/2026-12-10-MILESTONE-1.md](docs/2026-12-10-MILESTONE-1.md) has the
details, the decisions taken while building, and the measurements.

Measured in headless Chromium 149 at 5 Mbit/s:

| | MSE player | Chromium's own HLS (for information) | budget |
|---|---|---|---|
| play to first frame | 0.67 s | 0.90 s | 1 s |
| seek to playing frames | 0.67 s | 2.5 s | 1.5 s |
| slowest input acknowledgement (the first press) | up to 46 ms | up to 44 ms | 50 ms |
| poster after navigation, warm cache | 12 ms | 12 ms | 200 ms |

**Left:**

- **Seek preview thumbnails.** These need the sprite sheet of 4.1. Section
  15 places them in milestone 2, with the service worker, prefetch and
  resume.
- **Trace replay in the browser.** The browser check uses one fixed link.
  7.3's harness replays traces; for now the rebuffer budget is checked by
  replaying traces through `src/abr.fpr` in `tests/abr.fpr`.
- **Playback reports** (section 13). Metrics stay in the page, in
  `window.vpMetrics`.
- **Upload validation** (6.3). The store checks hashes, not media.
- **Safari is untested.** Playwright's WebKit is not installed here.
- **Milestones 2 to 8.**

## Decisions

**The MSE player comes first** (the owner's decision, 10 Dec 2026).

- Section 2 says "native HLS where available". Chrome now has native HLS,
  so that rule handed every Chrome viewer Chromium's player.
- On a seek, that player moves up to 720p when its estimate allows, then
  fetches the playlist, the 1.2 MB segment and the audio one after another.
  That is 2.5 s against the 1.5 s budget, and the page cannot steer it. The
  MSE player seeks in 0.7 s.
- So `pickEngine` in `web/player.js` picks the MSE player wherever the
  browser's MSE, or ManagedMediaSource, can play section 4.1's format. The
  browser's own HLS is used only where neither can, as on iPhones before
  iOS 17.1.
- Desktop Safari has MSE, so it gets the MSE player too. Safari is untested
  either way.
- This supersedes section 2's rule.
  [docs/2026-12-10-MILESTONE-1.md](docs/2026-12-10-MILESTONE-1.md) records
  it.

## FP-RISC and std gaps hit

References are to the fprisc repository at v0.19.0.

**Missing pieces that shaped the code:**

- **`std/http` serves one request per connection.**
  - `std/http.fpr:144` writes `connection: close` on every response, and
    the client does the same (`:253`). Bodies are held whole.
  - Section 12 needs keep-alive, so the origin has its own HTTP/1.1
    (`src/http1.fpr`, `src/serve.fpr`) on `std/tcp` and `std/stream`.
- **No fsync and no exclusive create.**
  - Neither `std/file.fpr` nor `std/os.fpr` has fsync or O_EXCL.
  - The store renames a fully written, hash-checked file into place, but a
    machine crash soon after a write can leave a short object on some file
    systems. A second write of the same bytes notices; `vp verify` finds it.
  - Temporary names are made unique with the hash and a microsecond clock.
- **Waiting for bytes is polling.**
  - `std/stream.fpr:41-54` (`readGo`, `backoff`): a read that finds nothing
    sleeps from 0.1 ms, doubling up to 10 ms.
  - `std/tcp.fpr:33-42`: accept backs off up to 4 ms.
  - The `Within` reads, which the origin's idle and header timeouts need,
    poll this way. `readerOn` (`std/stream.fpr:298`) waits on a poller but
    takes no deadline.
  - So a request on an idle keep-alive connection can wait up to 10 ms
    before the origin sees it.
- **No path from FP-RISC to the page for the ABR function.**
  - `std/clientcalc.fpr` lowers small expressions to JavaScript, but its
    list expressions (`:15-26`) have no map or fold, which a harmonic mean
    needs.
  - `std/javascript.fpr` is a syntax backend, not a compiler from FP-RISC
    functions.
  - So `web/player.js` carries a hand-written twin of `src/abr.fpr`. The
    browser check compares the two on every case of
    `tools/abr-vectors.fpr`.
- **The digest's state type cannot be named.**
  - `std/digest.fpr:25-33` types its streaming functions with `Sha.State`.
  - `std/sha` is a builtin-layer module (`std/layers.tsv:31`), so a base
    program cannot write a signature that mentions it.
  - The store's hashing helpers go without signatures.
- **Sol has no immediate binary read** (fprisc
  `docs/2026-12-04-SOL-EFFECTS-SHARP-EDGES.md`, section 1). The ingest
  leaves hashing to `vp put`, which is the store's own code anyway.

**Project tooling:**

- **A toolchain pin names one series.**
  - `sol-vm/Project.hs:299` (`compatible`) accepts later releases of the
    same 0.x series only. So 0.19.0's `fpr test` refuses this project with
    "the project asks for fpr 0.18.0 (a compatible release); this is fpr
    0.19.0".
  - Code that builds on both cannot say so. `fpr test tests/*.fpr` works.
- **No output name in `fpr.toml`.** `sol-vm/Project.hs:169-170` lists the
  manifest's keys. `fpr build` names the binary after the project
  (`build/fpr-video-platform`), hence `fpr build src/main.fpr -o build/vp`.
- **`fpr build -o DIR/NAME` does not make `DIR`.**
  - `sol-vm/Build.hs:249-251` hands `-o` to the linker. It creates its cache
    directories, but not the output's.
  - In a fresh clone the build fails with `ld: open() failed ... for
    'build/vp'` and `fpr build: cc failed`, which does not point at the
    missing directory.
  - Hence `mkdir -p build`, which the scripts do too.

**Sharp edges:**

- **A top-level name replaces a builtin program-wide.**
  - A function named `send` in `src/serve.fpr` replaced the builtin of
    `compiler/Infer/Builtins.hs:103` everywhere, prelude and `std/actor`
    included. The type errors appeared there, not at the definition, and no
    warning names the clash.
  - `keep` (`:404`) does the same. These are now `transmit` and `alive`.
- **0.19.0's prelude claims `Bytes`.**
  - `core/builtin.fpr:363` and `:439` define a `Bytes` type and a `Bytes`
    struct in every program.
  - A user constructor named `Bytes` then fails where it is applied, with a
    unification error against the struct's fields; on 0.18.0 it works.
  - Here it is `Held`.
- **Sol reserves `run` and `exists`.** `sol-vm/Sol/Preamble.hs:276` and
  `:115` define them for every script. The ingest uses `capture` and
  `present`.
- **`(e).field` does not parse.** A field of a call's result needs a binding
  first.

## Toolchains

Everything builds and passes on FP-RISC 0.18.0 (the pin) and on 0.19.0,
including the browser check. No main-only feature is used.

## Where it runs

The repository is public at <https://github.com/hyperswine/fpr-video-platform>.
A build of it, with the sample video, is served at
<https://video.cswine.cloud/watch/sample>.
