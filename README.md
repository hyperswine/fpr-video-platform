# fpr-video-platform

A low-volume video platform written in FP-RISC. The design is
[docs/2026-12-01-VIDEO-PLATFORM-PROPOSAL.md](docs/2026-12-01-VIDEO-PLATFORM-PROPOSAL.md);
its status section says what is built.

What exists now is milestone 1, **static playback**, rewritten as a std/live
application with **no hand-written web code**: no HTML, CSS or JavaScript
anywhere in the repository's application (one exception, below).

- **Object store.** Content-addressed and append-only. Every object is named
  by the SHA-256 of its bytes, checked as it is written.
- **One application on one port.** `vp serve` is a std/live application
  (FP-RISC 0.21.0). Route handlers in front of its pages serve the objects
  (`/o/`) with Range, conditional requests and keep-alive, the video
  pointers (`/v/`) and `/health`.
- **Pages in std/ui and std/media.** The index and `/watch/ID` are std/ui
  pages drawn per session; links between them keep the document. The video
  is std/media's: its engine plays through MSE (or the browser's own HLS
  where MSE cannot), checks every object against its hash, and runs this
  application's state machine and ABR. A page without scripts shows the
  browser's own controls and plays the progressive MP4.
- **The ABR in the page.** `src/abr.fpr` builds the rendition rule as a
  std/clientcalc expression that the page evaluates at every segment; the
  tests evaluate the same expression natively and compare it with the rules
  written as a plain function.
- **Sample video.** A Sol script makes it from a generated test pattern.
- **Checks.** Tests, plus a browser check of the timing budgets.

[docs/2026-12-10-MILESTONE-2-ON-STD-LIVE.md](docs/2026-12-10-MILESTONE-2-ON-STD-LIVE.md)
says what the port changed and deleted, and what it measured.

## Quick start

You need:

- FP-RISC 0.21.0 as `fpr` (from fprmeta): std/ed25519 and std/signkey,
  which the accounts use, are new in it.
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

- `tools/ingest.sol` encodes a 30 s sample and stores it under `data/`. The
  same options make the same objects, so running it again stores nothing
  new. Options: `--root=`, `--id=`, `--title=`, `--seconds=`, `--keep-work`.
- `vp serve` serves `data/`. It reads the pointers in `data/videos/` at
  start and every 5 s after, so a new ingest shows up without a restart.
- std/media uses MSE wherever the browser's MSE can play the stream, and the
  browser's own HLS otherwise. Add `?media-engine=mse`, `native` or
  `progressive` to choose.

The `vp` command:

```text
vp serve  [--root=data] [--host=127.0.0.1] [--port=8080] [--quiet]
          [--ffmpeg=ffmpeg] [--ffprobe=ffprobe] [--max-upload-mb=500] [--ingest-limit-s=1800]
          [--lockout-after=5] [--lockout-s=900]
          [--registration=open|closed] [--signups-per-hour=20] [--uploads-per-day=20]
          [--whisper=PROG --whisper-model=FILE [--vad-model=FILE]]
vp ingest [--root=data] --id=ID --title=TITLE [--uploader=NAME] [--account=USER] [--description=TEXT] [--tags=WORDS]
          [--ffmpeg=ffmpeg] [--ffprobe=ffprobe] [--status=FILE] [--base64] [--keep-work] [--limit-s=1800] FILE
vp transcribe [--root=data] --whisper=PROG --model=FILE [--vad-model=FILE] [--ffmpeg=ffmpeg] [--force] ID...
vp thumbs [--root=data] [--ffmpeg=ffmpeg] [ID...]   320-pixel list thumbnails (serve makes missing ones at start)
vp user list   [--root=data]                  the accounts: handle, public key, when made
vp user remove [--root=data] HANDLE           take an account out
vp put    [--root=data] [--expect=HASH] FILE...   store files, print their hashes
vp verify [--root=data]                          re-hash every object, report damage
vp probe  FILE                                   codecs and size of an MP4 init segment, as JSON
```

Port 0 picks a free port, and the line `vp: serving ROOT at URL` says which.
`--quiet` drops the line per object request. std/live keeps its state (none
that lasts) in `ROOT/live.kvlog`.

Accounts have no passwords. At `/register` you type a name; the browser
makes an Ed25519 key pair (WebCrypto, kept in IndexedDB, the private half
never sent) and signs a random challenge, and the account is `name#tag`, the
tag six base32 characters of the public key's SHA-256. The same name can be
taken by anyone else; the tag tells them apart. A browser that holds the key
is signed in on every visit by signing a fresh challenge; the account page
saves the key as a file, which signs in on another browser. `--registration=closed`
stops sign-ups; `--signups-per-hour` and `--uploads-per-day` are the brakes,
and `--lockout-after` refused signatures in `--lockout-s` seconds hold a tab
or a key (twenty times that, the whole site). The server keeps public keys
only, in `ROOT/keys.jsonl`. A sign-up, or a key file chosen on `/signin`,
lands on the list of videos.

The list (`/`) sorts by `?sort=new|top|comments|likes` and shows 12 videos a
page (`?page=`). A signed-in viewer comments on a video and likes it;
comments, likes and plays are kept in `ROOT/social.jsonl`. The player's CC
button (std/media's) shows a video's captions. See
[docs/2026-12-11-COMMENTS-LIKES-SORTING-CAPTIONS.md](docs/2026-12-11-COMMENTS-LIKES-SORTING-CAPTIONS.md).

An account uploads at `/upload` (up to `--max-upload-mb`, 500 by default).
The page checks the size before sending anything, then sends the file in
3 MiB pieces, each when the server asks for it (`src/upload.fpr`),
so no WebSocket message comes near std/live's 16 MiB; the server decodes each
piece and appends it to `ROOT/tmp` off its turn, and the page shows the
progress. Orders name a file selection, so a late request or rejection
from an earlier selection cannot read or clear its replacement. `vp
serve` runs each upload through `vp ingest`, one at a time, with the ffmpeg
and ffprobe it is given (on the mini: `/opt/homebrew/bin/...`). The design,
the threat model and the limits are in
[docs/2026-12-10-ACCOUNTS-AND-UPLOADS.md](docs/2026-12-10-ACCOUNTS-AND-UPLOADS.md).

With `--whisper` (whisper.cpp's `whisper-cli`) and a model, every upload
gets a transcript, and videos without one are queued when the server starts.
`/search?q=` searches titles, tags, uploaders, descriptions,
transcripts and comments (their text and their authors); a transcript hit
opens the video at that moment, and a comment hit shows who wrote it. See
[docs/2026-12-11-SIGN-UP-SEARCH-AND-TRANSCRIPTS.md](docs/2026-12-11-SIGN-UP-SEARCH-AND-TRANSCRIPTS.md).

The header's **Diagnostics** button opens a panel under the page, for that
browser tab only. It shows what each thing done on the page made happen: what
the page sent (a route, a button, the mirrored form fields), what the
server's turn did with it and how long the turn took, the work the page's
projection did (sorting, matching a search) and how long that took, and the
frame std/live sends the page: a slot patch, a structural patch or the
whole page, with its size on the wire and how long it took to render.
While navigating or waiting for media, Diagnostics also shows elapsed
time, the current player phase and the reported buffer in milliseconds.
The overlay leaves the controls usable. Run
`node tests/browser/loading.cjs http://127.0.0.1:8080` against a disposable
sample store with Playwright Chromium to exercise these states.

`src/diag.fpr` has the details, including what it does not show.

`vp serve` lost two options with the port. `--web` named the player's
directory, which is gone. `--idle-ms` and `--header-bytes` set how long a
connection may sit idle and how large a request head may be; std/live now
reads every request head before it knows which handler it is for, with
std/http's limits (10 s, 64 KiB), so the options could no longer mean what
they said.

A watch page needs the player to have been built for its ladder: std/media
runs the ABR rule unrolled over the renditions, and `vp serve` builds it for
the largest ladder among the videos it finds at start. A video ingested
later with more renditions gets a page that says so (and its MP4 link)
until the server is restarted.

## Layout

| path | what it is |
|---|---|
| `src/store.fpr` | the object store (section 4.3) |
| `src/app.fpr` | the std/live application: model, update, the engine's configuration, the route handlers |
| `src/pages.fpr` | the index, watch, search, sign-in, sign-up and upload pages, in std/ui and std/media; the messages |
| `src/social.fpr` | comments, likes and plays in `ROOT/social.jsonl`; the list's orders and pages |
| `src/accounts.fpr` | key accounts in `ROOT/keys.jsonl`: names, tags, challenges, proofs, the brake on refused signatures |
| `src/ingest.fpr` | `vp ingest`: ffprobe's check, the ladder, the encode, the playlists and the pointer |
| `src/catalogue.fpr` | the videos, read from their pointers; describe, captions, retire |
| `src/search.fpr` | words, matching, ranking and snippets (the draft's 11.4), over videos and comments |
| `src/diag.fpr` | the diagnostics panel: steps, the turn's and the projection's times, the frame std/live sends |
| `src/vtt.fpr` | WebVTT: read, tidy, write |
| `src/transcribe.fpr` | `vp transcribe`: ffmpeg's WAV, whisper.cpp, the caption in the pointer |
| `src/serve.fpr` | the route handlers: `/o/`, `/v/`, `/health`, bodies streamed from the store |
| `src/origin.fpr` | the handlers' routes and the cache header table of section 4.2 |
| `src/http1.fpr` | HTTP/1.1 as pure functions: request heads, ranges, conditional requests, response heads |
| `src/machine.fpr` | the player's state machine (section 7.1), a `Media.Machine` |
| `src/abr.fpr` | the rendition choice (section 7.2), a clientcalc expression |
| `src/mp4.fpr` | reads codecs from an MP4 init segment, for the playlists' CODECS |
| `src/main.fpr` | the `vp` command |
| `tools/ingest.sol` | makes and publishes the sample video |
| `tools/check-browser.sol` | runs the browser check against a fresh origin |
| `tests/*.fpr` | the FP-RISC tests |
| `tests/lib/` | the ABR rules as a plain function (the oracle) and the cases they are compared on; an Ed25519 signer for the tests |
| `tests/browser/playback.cjs` | the browser check itself (Playwright) |
| `tests/browser/upload.cjs` | the browser check of signing up, signing in with a key file, uploading, commenting, liking and sorting |

## Tests

```bash
fpr test tests/*.fpr
```

The suite covers:

- the store;
- request heads, ranges and every response header, without a socket;
- the whole application over a real socket: the route handlers'
  keep-alive, pipelining, an 8 MB body, a peer that leaves mid-body and the
  refusals; the pages' first paint, as a browser without scripts reads it;
- the state machine, as std/media judges it;
- the ABR: the page's expression against the rules on 2018 cases, each rule,
  and a replay of six network traces through the expression;
- the MP4 probe;
- content: WebVTT, search words, matching (comments too), ranking and snippets, tags, and
  describe, captions and retire on a scratch pointer;
- accounts: the tests' signer against RFC 8032, names, tags and handles,
  adding, proving and removing accounts, the brake, video IDs, the ladder,
  reading ffprobe's answer;
- comments, likes, plays and the list's orders and pages, and the caption
  tracks;
- file selection rollover, write reservations and late acknowledgements;
- an upload end to end: sign up over a WebSocket, answering challenges
  as the page's script would, send a generated clip, wait for Done, find it
  in the catalogue; search it, edit it, comment on it, like it, sort the
  list, retire it; sign in again by key and by key file,
  forged and refused signatures, the brake, sign out (needs ffmpeg and ffprobe, and builds `build/vp` if it is
  missing or stale).

### The browser check

```bash
fpr sol tools/check-browser.sol
```

It needs:

- the sample ingested first;
- ffmpeg and ffprobe on PATH (for the upload check);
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

It builds `vp` with `$FPR` (default `fpr`), serves the store on a free port
and checks, in headless Chromium, reading std/media's metric marks:

- an object Range request (206), a suffix range, and 416 past the end;
- the page without scripts: the browser's own controls, the progressive MP4
  and the poster;
- the index's link to the watch page, and back, keeping the document;
- three times, over an emulated 5 Mbit/s link with 20 ms added to each
  request: MSE's first frame (budget 1 s, median), a keyboard seek that
  plays on, a seek into media not yet fetched (budget 1.5 s, median), the
  session hearing Playing (the page's play count rises by one), a keyboard
  pause, and every input acknowledged within 50 ms;
- an object that does not hash to its name stopping playback with an
  integrity error, and Retry playing.

Options: `--root=`, `--video=`, `--runs=` (default 3). Results go to
`build/browser-check.json`.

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

Measured in headless Chromium 149 at 5 Mbit/s, with milestone 1's own player
(`web/player.js`, deleted since; the std/media figures are in
[docs/2026-12-10-MILESTONE-2-ON-STD-LIVE.md](docs/2026-12-10-MILESTONE-2-ON-STD-LIVE.md)):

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
- **Playback reports** (section 13). std/media can send them (opt-in,
  anonymous); this application does not ask for them yet. Metrics stay in
  the page as std/media's `media:*` marks.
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
- So the player picked the MSE player wherever the
  browser's MSE, or ManagedMediaSource, can play section 4.1's format. The
  browser's own HLS is used only where neither can, as on iPhones before
  iOS 17.1.
- Desktop Safari has MSE, so it gets the MSE player too. Safari is untested
  either way. std/media's engine makes the same choice.
- This supersedes section 2's rule.
  [docs/2026-12-10-MILESTONE-1.md](docs/2026-12-10-MILESTONE-1.md) records
  it.

## FP-RISC and std gaps hit

Milestone 1 had its own HTTP/1.1 server because std/http closed every
connection, and a hand-written JavaScript twin of the ABR because nothing
carried an FP-RISC function to the page. std/live's route handlers and
std/media (fprisc 0.20.0) removed both. What is left, and what the port hit:

- **A link the browser follows itself** (the MP4) needed `UI.linkOut`, added
  to std/ui for 0.20.0: `UI.link` is std/view's `nav`, a move between pages.
- **clientcalc has no fold and no let.** The ABR is unrolled over the last
  five samples and over the ladder, so the page's expression has a bound
  fixed when `vp serve` starts (the largest ladder it finds), and the
  estimate's subexpression is repeated wherever it is used.
- **std/http's request has no HTTP version and checks no Host.** The route
  handlers read the head with std/stream and parse it with `src/http1.fpr`
  so HTTP/1.0 still closes unless asked, and 505 and 400 are still sent.
- **std/live reads a request's head before the handler sees it,** with
  std/http's fixed limits. Since 0.22.0 a head over 64 KiB is a 431 and one
  that stalls 10 s a 408, as the old server sent; `OPTIONS *` is still
  answered as a page.
- **Pages are not cached** (decision D4). A missing video is a 404 again
  since 0.22.0 (`Live.serveRoutedStatus`); on 0.20 and 0.21 every routed page
  was 200.
- **Records across modules** could not be named outside their module on
  0.19. Main fixed it before 0.21 (`Catalogue.Entry` works in a signature
  and a codec); `Media.Machine`, `Catalogue.Entry` and the model still go
  without signatures here, and the catalogue still travels as tuples.
- **fsync and exclusive create came late.**
  - 0.22.0 adds `File.sync`, mode `"x"`, `createText` and `writeDurable`;
    the store does not use them yet.
  - The store renames a fully written, hash-checked file into place, but a
    machine crash soon after a write can leave a short object on some file
    systems. A second write of the same bytes notices; `vp verify` finds it.
  - Temporary names are made unique with the hash and a microsecond clock.
- **The digest's state type cannot be named.**
  - `std/digest.fpr:25-33` types its streaming functions with `Sha.State`.
  - `std/sha` is a builtin-layer module, so a base program cannot write a
    signature that mentions it. The store's hashing helpers go without
    signatures.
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
- **`fpr build -o DIR/NAME` did not make `DIR`** before 0.22.0.
  - `sol-vm/Build.hs:249-251` hands `-o` to the linker. It creates its cache
    directories, but not the output's.
  - In a fresh clone the build fails with `ld: open() failed ... for
    'build/vp'` and `fpr build: cc failed`, which does not point at the
    missing directory.
  - Hence `mkdir -p build`, which the scripts still do (for 0.21 and older).

**Sharp edges:**

- **A top-level name replaces a builtin program-wide.**
  - A function named `send` in `src/serve.fpr` replaced the builtin of
    `compiler/Infer/Builtins.hs:103` everywhere, prelude and `std/actor`
    included. The type errors appeared there, not at the definition, and no
    warning names the clash.
  - `keep` (`:404`) does the same. These are now `transmit` and `alive`.
  - Since 0.22.0 such a definition is refused with one error naming it.
- **0.19.0's prelude claims `Bytes`.**
  - `core/builtin.fpr:363` and `:439` define a `Bytes` type and a `Bytes`
    struct in every program.
  - A user constructor named `Bytes` then fails where it is applied, with a
    unification error against the struct's fields; on 0.18.0 it works.
  - Here it is `Held`. Since 0.22.0 the constructor is refused by name.
- **Sol reserves `run` and `exists`.** `sol-vm/Sol/Preamble.hs:276` and
  `:115` define them for every script. The ingest uses `capture` and
  `present`.
- **`(e).field` did not parse** before 0.22.0; the code still binds first.

## Toolchains

`fpr.toml` pins FP-RISC 0.24.0, whose `String.*` functions, typed actors and
`Live.driver` the source is written for. The app uses 0.23.0's live frame readout and
std/view's piece-size and upload message helpers. std/media's CC button and std/live's page statuses (the 404 pages, now `Live.withStatus`) were in 0.22.0,
and std/ed25519 and std/signkey (the key accounts) were in 0.21.0 and std/live's
routes and std/media in 0.20.0.

## Where it runs

The repository is public at <https://github.com/hyperswine/fpr-video-platform>.
It is served at <https://video.cswine.cloud>: `vp serve` on the mini behind
the Linode's nginx, which caches `/o/` and `/app/` and passes `/ws` through
with the WebSocket upgrade. `vp` is built here; it links only libSystem, so
the mini needs no FP-RISC.

## Scripting

Scripts around this project (build, test, release and other tooling) are written in [Sol](https://github.com/hyperswine/fprisc), the scripting language of the FP-RISC toolchain, and run with `sol script.sol`. Write new scripts in Sol only: no new Bash or Python scripts.
