# Accounts, sign-in and uploads (10 December 2026)

Kind: record of work. The owner asked today to "upload a few of the Terra
II videos to the video platform. Make a new user and store his credentials
locally", and chose real accounts (a sign-in page and an upload page) over
an uploader name. This page says what was built, why it is shaped this way,
what it guards against and what it does not, its flags and limits, how to
make a user, and what is not done. Built on branch `accounts` from main
`37f319f`, with FP-RISC 0.20.0.

## What it is

- **Accounts** live on the server, in `ROOT/accounts.jsonl`. There is no
  sign-up: `vp user add` makes one, `vp user passwd` changes a password,
  `vp user list` lists them.
- **`/signin`** (std/ui): username and password, a uniform refusal, a brake
  on guessing. Signing in moves the page to `/upload` in the same document.
  Every page's header shows the signed-in display name, Upload and Sign out,
  or Sign in.
- **Staying signed in.** A device that signs in gets a random token, which
  the page keeps in localStorage (std/browser's `storage`) and mirrors back
  on every connection (`Live.SyncClientState`), so a reload or a new tab is
  still signed in. The server keeps only the token's SHA-256, in
  `ROOT/signins.jsonl` (std/journal).
- **`/upload`**, for signed-in accounts: a title, a file picker (std/view's
  `uploadWith`), Upload. The server checks the size, keeps the file in
  `ROOT/tmp`, and runs the ingest: ffprobe checks that it is a video, then
  the same renditions, playlists, progressive MP4, poster and pointer as
  `tools/ingest.sol`. The page lists the account's uploads: queued (how many
  ahead), processing (the ingest's stage), Done with a link to
  `/watch/ID`, or Failed with the reason. The pointer's `uploader` is the
  account's display name, and a new field `account` is its username. The
  catalogue is read again as soon as an ingest finishes.
- **`vp ingest`** is that ingest as a command, for any video file on the
  server: `vp ingest --root=R --id=ID --title=T --uploader=NAME FILE`.

No HTML, CSS or JavaScript was written: the pages are std/ui, the token's
storage is std/browser's, the picker std/view's.

## Design

### Passwords

- **PBKDF2-HMAC-SHA256** (RFC 8018), 32 bytes, with a 16-byte salt from
  `/dev/urandom`. std has SHA-256 but no HMAC and no password hash, so
  `src/pbkdf2.fpr` implements both over std/digest. The two keyed HMAC
  states are computed once per derivation and reused (std/sha's state is an
  immutable value), so an iteration is two SHA-256 compressions.
- **600,000 iterations by default**: OWASP's 2023 figure for this hash. On
  this M4 an iteration takes about 4.7 us, so a sign-in costs about 2.8 s of
  one core. The count is stored on each account's line, so it can be raised
  later (`vp user passwd --iterations=N`) without breaking older lines.
- **Checked against published vectors** in `tests/accounts.fpr`: RFC 4231
  cases 1, 2 and 6 for HMAC-SHA256; PBKDF2-HMAC-SHA256 at c = 1, 2 and 4096,
  a 40-byte (two-block) output, and RFC 7914 section 11's 64-byte vector.
- **Constant-time comparison** (`Pbkdf2.same`): every byte is compared,
  whatever the first difference, for the stored hash and for device tokens.
- **The check runs off the register's turn** (`Live.Run`): the accounts file
  is read again and the hash computed in an actor of its own, so 2.8 s of
  hashing does not stall other sessions (FP-RISC's scheduler preempts a
  CPU-bound actor, which was checked with a ticker actor beside a long
  derivation).
- A username with no account costs the same hashing, at the server's
  `--hash-iterations`, so the time does not say which names exist.

### Files

```text
ROOT/accounts.jsonl   written by vp user only; mode 600; last line per username wins
  {"op":"user","username":"ada","name":"Ada L.","salt":HEX32,"iterations":600000,"hash":HEX64,"at":SECONDS}
ROOT/signins.jsonl    written by vp serve only (std/journal: one write per line, a torn tail cut)
  {"op":"in","token":SHA256(token),"username":"ada","salt":HEX32,"at":SECONDS}
  {"op":"out","token":SHA256(token),"at":SECONDS}
ROOT/tmp/upload-KEY.b64, .status, .log   an upload while it is processed; removed after
```

- JSON lines rather than std/kvlog because `vp user` and `vp serve` are
  different processes: the CLI appends, and the server reads the file again
  for every sign-in, so a new account or password works at once, without a
  restart.
- A device's line keeps the account's salt at sign-in. A new password is a
  new salt, so it signs out every device signed in under the old one.
- A token lasts `--signin-days` (30) days.

### Who is signed in

- The session's account is in the model, keyed by sid. A sign-in, a resumed
  token, an upload's arrival and an ingest's progress all come back to
  `update` as messages from the driver (sid 0). `update` accepts those from
  sid 0 only: a page that sends `Verified` or `Resumed` itself is ignored
  (`tests/upload.fpr` checks this).
- Every action on `/upload` checks the session's account in `update`; the
  page is only the view.

### The brake on guessing

- A failed sign-in counts against the username tried and against the tab
  (the session) that tried it. With `--lockout-after` (5) failures in
  `--lockout-s` (900) seconds, either is refused until the oldest of them is
  that old: "Too many failed sign-ins: try again in N minutes."
- The refusal for a wrong password is always "Wrong username or password.",
  for names that exist and names that do not.
- Each attempt costs the guesser the hash's 2.8 s too: one at a time per
  tab.

### Uploads

- **The file travels in one WebSocket message.** std/view's picker reads the
  file and sends `"name:base64"` as the message's last field.
- **The size cap** is `--max-upload-mb` (12 by default, in units of
  1,000,000 bytes), and the upload page says it. The ceiling is not a
  choice: std/live reads a WebSocket message of at most 16 MiB
  (`std/live.fpr`, `readingRouted`: `WS.receiveOnly 16777216`). A file
  travels as base64 (4 bytes for 3), so the largest that fits is about
  12,579,840 bytes (`App.uploadCeiling`). `vp serve` refuses a cap above
  12 MB and says why. The largest Terra II video is 10,603,777 bytes, which
  is 14,138,372 bytes of base64.
- **The file is written as it came** (base64) to `ROOT/tmp`, in the turn
  (`Live.WriteFile`), and decoded by the ingest process 3 MiB of text at a
  time. Decoding in the server would have cost it about 0.25 s and, done
  whole, 700 MB of memory (measured with std/encoding on a 10 MB file).
- **The ingest is its own process**, `vp ingest --base64`, started in the
  background through `/bin/sh`. A child run with std/proc blocks the
  calling hart until it exits: measured, a 3 s `sleep` run that way held
  back every other actor of a test program for the full 3 s. An encode
  would freeze the pages for as long. The server reads the job's status
  file every second while one runs.
- **One ingest at a time.** Others wait in order; the page says how many are
  ahead. A job that has not finished after `--ingest-limit-s` (1800) is
  marked failed; each ffmpeg run inside it has the same limit.
- **Video IDs** are the title's slug (lower-case ASCII letters and digits,
  other runs as one `-`, at most 240 bytes so a suffix still fits the
  250-byte limit), made unique with `-2`, `-3`, ... against the catalogue,
  the pointers on disk and the queue. `vp ingest` also refuses an ID that
  has a pointer.
- **What the ingest makes** from a file (`src/ingest.fpr`):
  - ffprobe must find a video stream that is not a cover picture, a
    duration of at least 0.1 s, and a format that is not a still image;
  - the renditions are the ladder's rungs below the source's height plus
    the source's own height (even, at most 1080p), with the cap scaled by
    area from the rung above; a 960x660 Terra II video gets 524x360 at
    0.6 Mbit/s and 960x660 at 2.1 Mbit/s;
  - x264 at CRF 21 under a VBV cap at the rung's rate, so a screen
    recording that compresses well is not padded out, with keyframes forced
    every 4 s (`-force_key_frames`, any frame rate) so segments line up;
  - one ffmpeg run splits the picture for every rendition and the
    progressive MP4 (the tallest rendition at most 720p, with the sound);
  - the sound as AAC-LC 128 kbit/s stereo, or silence when the file has
    none, so every video has the same shape; the poster from 1 s in;
  - objects into the store, playlists named by hash, BANDWIDTH and
    FRAME-RATE measured, the pointer written beside and renamed into place.

## Threat model, briefly

- **Guarded against:** guessing passwords online (the brake and the hash's
  cost); a stolen `accounts.jsonl` or `signins.jsonl` giving passwords or
  live tokens (PBKDF2 at 600,000 iterations; tokens kept as their SHA-256);
  a page forging the server's own answers (driver messages from sid 0 only);
  timing that says which usernames exist; uploads of anything that is not a
  video reaching the catalogue; a file over the cap being kept.
- **Not guarded against:** someone who can read the server's memory or
  ROOT; a network attacker where the site is not behind TLS (the Linode's
  nginx terminates TLS for the deployed sites); a guesser locking an
  account out for `--lockout-s` by failing on purpose (the price of a
  per-username brake); a token stolen from a device's localStorage (by
  someone at the device, or a script injected into the page: the pages
  are std/ui's, which escape what they draw) being used until it expires
  or that device signs out; an account holder filling the disk with
  uploads (one at a time, each under the cap, but no quota).

## Flags

```text
vp serve  ... [--ffmpeg=ffmpeg] [--ffprobe=ffprobe]   the tools, by path or looked up on PATH
              [--max-upload-mb=12]                     the upload cap, 1..12 (std/live's 16 MiB message)
              [--ingest-limit-s=1800]                  how long an ingest, and each ffmpeg run in it, may take
              [--hash-iterations=600000]               the hashing a sign-in with an unknown name costs
              [--lockout-after=5] [--lockout-s=900]    the brake: failures, and the window in seconds
              [--signin-days=30]                       how long a device stays signed in
vp ingest [--root=data] --id=ID --title=TITLE [--uploader=NAME] [--account=USER]
          [--ffmpeg=ffmpeg] [--ffprobe=ffprobe] [--status=FILE] [--base64] [--keep-work] [--limit-s=1800] FILE
vp user add    [--root=data] [--iterations=600000] --name=NAME USERNAME    the password is stdin's first line
vp user passwd [--root=data] [--iterations=600000] USERNAME
vp user list   [--root=data]
```

On the mini a LaunchAgent's PATH has no `/opt/homebrew/bin`, so `vp serve`
there needs `--ffmpeg=/opt/homebrew/bin/ffmpeg --ffprobe=/opt/homebrew/bin/ffprobe`.

## Making a user

The password is read from stdin's first line and never printed or logged.
`vp` cannot turn the terminal's echo off (std has no terminal-mode call
for a line read), so read it without echo first:

```bash
read -rs PW && printf '%s\n' "$PW" | build/vp user add --root=data --name="Display Name" username; unset PW
```

To keep the credentials locally (as the owner asked), put the password in
the macOS keychain or a file only you can read, and pipe it in from there.
A username is lower-case letters, digits, `.`, `_` and `-`, starting with a
letter or digit.

## Checks

On the Apple M4 this was written on, with fpr 0.20.0:

- **`tests/accounts.fpr`, 78 checks**: the vectors above; add, verify, a
  wrong password, a name with no account, a taken name, invalid names,
  passwd (the old password stops working, a new salt), junk lines skipped,
  devices (signed out, an unknown token, a token from before a password
  change, an expired one), the brake (held after the limit, free after the
  window, per name and per tab), slugs and unique IDs, the ladder for
  660, 720, 721, 2160 and 240 lines, reading ffprobe's answer (with and
  without sound, sound only, a cover picture, a still image, no duration),
  the upload's size from its base64, the ceiling.
- **`tests/upload.fpr`, end to end** over a WebSocket client that speaks the
  page's wire: 23 checks, all passing. A wrong password, then
  sign-in (the username trimmed and lower-cased), the move to `/upload`,
  a 3 s 480x270 clip with sound sent as the picker sends it, Upload, Done
  (1.0 s from sending the file to Done), the pointer's title, `uploader`
  and `account`, `/v/ID`, the index and the watch page; a second
  connection signed in by the token alone; a page sending `Verified` and
  `Resumed` itself is not signed in; an unknown token is cleared; sign-out;
  the journal (one in, one out, the token's hash and never the token or
  the password); no upload files left in `ROOT/tmp`. The whole file takes
  3.6 s once built.
- **The other eight test files are unchanged and pass**: abr 39, headers
  61, machine 16, mp4 18, range 44, request 36, serve 56 (with the new
  `App.run` fields), store 22. With the two new files, 393 checks.
- **The browser check** now runs `tests/browser/upload.cjs` after the
  playback check, against a second origin with a fresh root, one account
  made by `vp user add`, `--max-upload-mb=1` and `--lockout-after=3`:
  all passing (the playback part as before:
  MSE first frame 735 ms median, seek to playing 774 ms, slowest input
  47 ms). Three wrong passwords, then the form refuses; `/upload` signed
  out says to sign in; the uniform message; sign-in in 128 ms at 20,000
  iterations, moved to `/upload` in the same document, the name in the
  header and a 64-digit token in localStorage; a reload stays signed in; a
  1,001,000-byte file is refused ("... the limit is 1,000,000 bytes (1
  MB)."); a file that is not a video fails with ffprobe's reason (no server
  path in it); a 4 s 640x360 clip reaches Done 1.4 s after Upload, linked
  to its watch page, which shows "Check Person · 0 plays"; the index lists
  it and its pointer has `uploader` and `account`; sign-out, and a reload
  stays signed out with no token in localStorage. The whole check took
  85 s, including building `build/vp`.
- **Ingest time.** `vp ingest --base64` of the largest Terra II video
  (hiveform-vs-republic-vi.mp4: 10,603,777 bytes, 960x660, 139 s, with
  sound) took 6.3 and 6.6 s of wall time in two runs (34-35 s of CPU,
  so about 6 cores busy): 524x360 and 960x660 renditions, the progressive
  MP4 and the poster, 19 MB of objects. A sign-in at the default 600,000
  iterations costs about 2.8 s more than that page's 20,000.

## Not done

- **No progress while the file travels.** std/view's picker gives the page
  nothing to show between choosing a file and the server receiving it (a
  10 MB file over a slow uplink is a silent wait); the page says
  "Receiving..." once the message has arrived and is being written.
- **A file over std/live's 16 MiB message ends the connection.** The browser
  sends the whole file before the server can refuse it; past 16 MiB of
  base64 std/live closes the WebSocket (1009) and the page reconnects with
  no word of why. The picker has no size limit of its own to stop it first.
- **Uploads are not resumable or chunked**, and the cap cannot go past the
  ceiling above without a std/live change (a larger or configurable message
  limit, or chunked uploads in std/view).
- **Jobs are in memory.** A restart forgets the queue and the states (an
  ingest already running finishes and its video appears; queued ones are
  lost with their files left in `ROOT/tmp`).
- **No account removal or rename** (`vp user` has add, passwd, list), no
  "sign out other devices", no roles: every account may upload.
- **No deleting or editing a video** from the page.
- **No password-strength rule**; the owner sets passwords on the server.
- **Captions** are not taken from uploads.
- Deployment, the real Terra II account and the uploads: left to the parent
  session, as asked.

## std gaps found

- **No HMAC or password hash in std** (std/digest has SHA-256 only).
  `src/pbkdf2.fpr` could move to std.
- **std/crypto's `random` needs an optional native engine**; the accounts
  read `/dev/urandom` as fprisc's `examples/inventory.fpr` does.
- **std/proc blocks the hart** for the child's whole run: no asynchronous
  child (spawn, then wait as a message). Hence the background shell.
- **std/live's WebSocket message limit is fixed at 16 MiB** and the file
  picker sends a file whole, in base64: the ceiling on uploads.
- **std/view's picker** has no progress, no size limit and no way to say
  which file types to offer (the page adds `accept="video/*"` as a plain
  attribute).
- **std/ws is server-only:** it refuses unmasked frames, so a client (the
  end-to-end test) frames and reads its own.
- **No terminal echo control** for reading a password from a terminal.
