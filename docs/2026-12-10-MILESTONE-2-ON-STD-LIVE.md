# Milestone 2: milestone 1 on std/live, with no hand-written web code (10 December 2026)

Kind: record of work. It is step 4 of §8 of fprisc's
`docs/2026-12-10-VIDEO-PLATFORM-ON-STD-LIVE.md`, which the owner approved
today with decisions D1 B (the ABR runs in the page, as a clientcalc
expression this application builds), D2 (one port; objects are std/live
route handlers), D4 (a session per viewer), D5 (std/media) and D6 (a page
without scripts keeps the browser's own controls). It ports
[milestone 1](2026-12-10-MILESTONE-1.md) onto std/live, std/ui and std/media
(fprisc `docs/2026-12-10-STD-MEDIA.md`). It is named milestone 2 because it
is the second milestone of this repository's work; it is not the
proposal's milestone 2 (seek previews, the service worker, prefetch and
resume), which is not started.

Built on branch `std-live` with the fprisc checkout at origin/main
`0c51238f` (0.20.0-dev); `fpr.toml` pins 0.20.0, which is being released.

## What changed

- **One std/live application on one port** (`src/app.fpr`). Route handlers
  in front of the pages (`src/serve.fpr`): `/o/<hash>`, `/v/<id>` and
  `/health`. Each takes the connection with its request unread, answers it
  with `src/origin.fpr`'s pure functions (Range with suffixes and 416,
  If-None-Match/If-Match/If-Range, `Cache-Control: public, max-age=31536000,
  immutable`, a refused query under `/o/`, HEAD, OPTIONS, only valid hashes),
  streams the body from the store in 64 KiB pieces, and gives the connection
  back for keep-alive and pipelining.
- **The pages** (`src/pages.fpr`) are std/ui and std/media, drawn per
  session (`Live.serveRouted` with `route` and `title`): `/` lists the videos
  with their posters; `/watch/<id>` has the video (`Media.screen` and
  `Media.controls`), its title, uploader and plays, the rendition playing, a
  link to the MP4 and one back. Links between the pages keep the document.
  The first paint is real HTML: without scripts the video element has the
  browser's own controls, the progressive MP4 and the poster.
- **The catalogue** (`src/catalogue.fpr`) is read from the pointers at start
  and every 5 s (a `Live.Every` and a `Live.Run`), so a new ingest shows up
  without a restart. Each video also carries how many renditions its
  manifest names. Captions in a pointer (`"captions": [{object, lang,
  label}]`) become WebVTT tracks.
- **The session hears the player.** The engine reports every transition
  (`Media.reportWith`); the first Playing of a session on a video counts a
  play, which the watch page shows. The count is in memory.
- **The state machine** (`src/machine.fpr`) is a `Media.Machine`: the same
  table without `LoadingPointer` (the pointer is read on the server now) and
  with std/media's single Retry state.
- **The ABR** (`src/abr.fpr`) builds section 7.2's rule as a std/clientcalc
  `IntExpr` over std/media's inputs. clientcalc has no fold, so it is
  unrolled: over the last five samples, and over the ladder up to `most`
  rungs. `vp serve` passes the largest ladder in its catalogue; a watch page
  for a video added later with more rungs says so instead of capping it
  silently.
- **`vp serve`** keeps `--root`, `--host`, `--port` and `--quiet`. `--web`
  went with `web/`. `--idle-ms` and `--header-bytes` went because std/live
  reads every request head first, with std/http's limits (10 s, 64 KiB),
  before it knows a handler; the options could no longer do what they said.
  `put`, `verify`, `probe` and the store are unchanged.

## What was deleted

| what | lines |
|---|---|
| `web/player.js` | 748 |
| `web/player.css` | 106 |
| the HTML of `src/pages.fpr` (rewritten as std/ui) | 122 |
| `src/serve.fpr`'s connection loop and page answers (rewritten as a handler) | about 110 |
| `src/origin.fpr`'s page and asset routes, `EntryHtml`, `pageResponse`, `assetResponse` | 35 |
| `src/main.fpr`'s asset loading and the three options | 15 |
| `tools/abr-vectors.fpr` (now `tests/lib/abr-cases.fpr`) | 83 |
| the old `src/abr.fpr` function (now the oracle, `tests/lib/abr-native.fpr`) | 78 |

`src/http1.fpr` stays: the handlers parse each request head with it,
because std/http's request has no HTTP version and checks no Host.

## Lines of code

| | before (`560391b`) | after |
|---|---|---|
| FP-RISC application, `src/*.fpr` | 1517 | 1613 |
| JavaScript and CSS | 854 | 0 |
| HTML strings in `src/` | the pages (122 lines) | none |
| application total | 2371 | 1613 |
| tests, `tests/*.fpr` and `tests/lib/` | 815 | 978 |
| browser check, `tests/browser/playback.cjs` | 261 | 282 |

A `grep` of the tree finds no `.js`, `.css` or `.html` file, and `src/` has
no HTML, CSS or JavaScript string and no std/javascript value, with one
exception: `src/pages.fpr`'s `download` names an `a` element and its `href`
through std/ui's escape hatch (`UI.element`), because std/ui's only link is
to a page of the application (below, "std gaps").

## Checks

All on an Apple M4 under macOS, with the dev compiler; the machine was
shared with other sessions' compiles throughout.

- **`tests/*.fpr`: 292 checks, all passing.** `abr` 39, `headers` 61,
  `range` 44, `request` 36, `store` 22, `mp4` 18, `machine` 16, `serve` 56.
  - `tests/abr.fpr`: on 2018 cases (the boundaries, then 2000 drawn from a
    fixed sequence) `Media.choose (Abr.rule most)` equals the old native
    rule, with `most` the largest ladder and with three rungs to spare; on
    the empty ladder the expression's own value is 0, as the rule's is
    (std/media's clamp has no ladder to clamp to). Changing the 5 s
    threshold to 4 s makes both checks fail. Each rule on its own and the
    replay of six traces now go through the expression.
  - `tests/serve.fpr` starts the whole application on a free port and
    checks the handlers over one keep-alive connection (whole, range,
    suffix, 416, HEAD, 304, two pipelined requests, 404, a query refused,
    preflight, 405), then a page on the same connection, the first paint of
    the index and watch pages, HTTP/1.0 with and without keep-alive, 400
    without Host, 505, a request with a body closed, a peer that leaves
    mid-body, and an 8 MB object.
  - `tests/machine.fpr`: `Media.problems` finds nothing wrong with the table,
    every state is reachable, and the moves the section names.
- **Browser check** (`fpr sol tools/check-browser.sol`, headless Chromium
  1228 shell, Playwright 1.62), passing. Over an emulated 5 Mbit/s link with
  20 ms added to each request, three runs on a cold cache:

| what | run 1 | run 2 | run 3 | median | budget |
|---|---|---|---|---|---|
| play to the first frame, MSE | 901 | 768 | 760 | 768 ms | 1000 ms |
| ArrowRight (5 s) to playing again | 98 | 85 | 96 | 96 ms | |
| seek bar to 24 s, not yet fetched, to playing | 785 | 769 | 777 | 777 ms | 1500 ms |
| slowest input acknowledged (the first Play) | 38 | 33 | 37 | 38 ms max | 50 ms |
| other inputs (seek, seek, toggle) | 6-16 | 1-15 | 8-14 | | 50 ms |
| stalls | 0 | 0 | 0 | | |

  It also passed: a Range request (206, the bytes asked for), a suffix
  range, 416 past the end; the page without scripts (native controls, the
  progressive `src`, the poster, no std controls, the MP4 link); the
  index's link to the watch page and back, keeping the document; the play
  count rising by one each run (the session heard Playing); k pausing; and
  every object but the playlists rewritten in the browser (route
  interception) stopping playback with an `integrity` error, then Retry
  playing. An earlier run, with more of the machine's cores busy, measured
  the first Play at 49 ms: the closest input to its budget, as fprisc's
  std/media page found.
- Compared with milestone 1's own player (0.67 s first frame, 0.67 s seek,
  up to 46 ms first press): the first frame is about 0.1 s slower. Both are
  inside their budgets. The ABR ended each run on 360p; in one earlier run it
  went up to 720p and back down.

## std gaps and friction

- **std/ui has no link to an address that is not a page.** `UI.link` is
  `View.nav`; std/livejs moves the session to the address instead of
  loading it, so a link to an object would be routed as a page. The MP4 link
  uses std/ui's element escape hatch.
- **clientcalc has no fold, count or let.** Unrolling over the ladder fixes
  a bound when the server starts, and the estimate's subexpression is
  repeated wherever it is used (in `covers` and in `fits` for each rung).
- **std/http's `nextRequest` drops the HTTP version and checks no Host**, so
  the handlers read the head with std/stream and parse it with
  `src/http1.fpr` instead.
- **std/live reads a head before the handler sees it**, with std/http's
  fixed limits: a head over 64 KiB or idle for 10 s ends the connection
  without the 431 or 408 the old server sent; `OPTIONS *` reaches the pages.
- **A routed page cannot set its status:** `/watch/nope` is 200 with "There is
  no video called", where it was 404.
- **Records across modules.** No signature or codec outside a record's
  module can name it: `Media.Machine`, `Catalogue.Entry` and the model go
  without signatures, and the catalogue reaches the model as plain tuples in
  its message (`@Msg` refused a field typed with another module's record).
- **`H.limits.readMs` parses as one qualified name**; bind `H.limits` first.
- **`receive` on a `myself` mailbox gives the value sent**, not a
  `(from, value)` pair, so a test that waits for `ready`'s port reads it
  directly.

## Not done

- Opt-in playback reports (`Media.reportsTo`): optional, not added.
- Deployment: not done (as asked). It needs FP-RISC 0.20.0 on the mini and
  WebSocket upgrade headers for `/ws` in the Linode's nginx site.
- The play count is not durable.
- `fpr test` in the project: the 0.20.0-dev compiler refuses the 0.20.0 pin
  (`fpr doctor`: "asks for 0.20.0; this is 0.20.0-dev"), so every test file
  was run by name with `fpr run` until the release.
- Safari, Managed Media Source and the browser's own HLS: headless Chromium
  has neither of the last two, so only MSE was measured.
