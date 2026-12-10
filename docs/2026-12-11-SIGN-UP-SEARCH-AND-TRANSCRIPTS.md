# Sign-up, content search and transcripts

11 December 2026. This page covers what was built of the draft amendment
[Content search, server-side encoding and transcription](2026-12-10-CONTENT-SEARCH-AND-SERVER-MEDIA.md)
(cited below as "the draft"), plus public sign-up and a new look for the site.
It lists what follows the draft, what does not, and what was measured.

## Sign-up

- `/register` makes an account: username, display name, password, and the
  password again. The rules are `Accounts.signupProblem`:
  - a username of 3 to 32 lower-case letters, digits, `.`, `_` or `-`;
  - a display name of at most 64 bytes;
  - a password of at least `--min-password` bytes (10 by default) that is not
    the username and is typed the same twice.
- A new account is signed in at once and sent to `/upload`. The PBKDF2 hash
  is computed off the turn (`Live.Run`).
- Usernames are folded to lower case. Each name is held for its sign-up from
  the turn it is asked for, so two sign-ups racing for one name cannot both
  win.
- Brakes:
  - `--signups-per-hour=20` caps new accounts across the whole site;
  - `--uploads-per-day=20` caps uploads per account;
  - `--registration=closed` turns sign-up off. The page then says so, and
    `vp user add` still works.
- The upload quota and the hourly count are held in memory, so a restart
  resets them.

## Descriptions, tags, editing, retiring

- An upload carries a description and tags. Tags are the words of the tag
  field (`Ingest.tagsOf`, using the search's own word split), with repeats
  dropped, at most 12, each at most 32 bytes.
- The pointer gains `description`, `tags`, `published` (Unix seconds),
  `audio`, `account`, `transcript` (`""`, `done`, `none`, `failed: why`) and
  `thumb`.
- The uploader can edit the title, description and tags on the watch page
  (`Catalogue.describe`). The pointer is written beside the old one and
  renamed into place.
- The uploader can retire a video (`Catalogue.retire`, after a confirmation).
  Its pointer moves to `ROOT/retired/ID.json` and its objects stay in the
  store. This is not the draft's tombstone in a log: there is no log yet.
- The upload and edit forms use separate client-state fields. A late reply
  from an upload (whose form messages wait 450 ms so the mirrored fields
  arrive first) once emptied an edit form opened in the meantime.

## Search (the draft's 11.4, a server-rendered page)

- Words, matching and ranking follow 11.4:
  - words split at bytes that are not ASCII letters or digits, with UTF-8
    bytes kept and ASCII lower-cased;
  - every query word must match, and the last may be a prefix;
  - ranking is by best field (title, tags, uploader, description,
    transcript), then newest, then ID.
- The index is stage 1 of 11.5: the app rebuilds `Search.Doc`s from the
  pointers on every catalogue rescan and scans them for each query.
- A result shows the description snippet (180 bytes around the first match)
  and up to four transcript cues. Each cue links to `/watch/ID?t=SECONDS`.
  The draft asked for `#t=`; the query keeps the server-rendered page simple,
  and these pages are not cached at the edge anyway.
- Not built:
  - tier 1, the client-side catalogue searched on every keystroke. Search runs
    when Enter is pressed, on `/search?q=`, and the page is a std/live page,
    not `GET /search/...` JSON;
  - the rate limit per IP prefix;
  - comments (there are none yet);
  - the 11.6 budgets were not measured.

## Transcripts (the draft's section C)

- `vp transcribe --whisper=PROG --model=FILE [--vad-model=FILE] ID...` runs
  three steps:
  1. ffmpeg extracts 16 kHz mono WAV of the first audio stream;
  2. whisper.cpp runs with `-l auto -ovtt -oj` and Silero VAD;
  3. `Vtt.tidy` cleans the result (empty and repeated cues dropped, times
     clamped to the video), and the result is stored as an object.
- The pointer gets a caption `{object, lang, label: "English
  (auto-generated)", source: "machine"}`, using the language whisper
  detected.
- A video with no audio stream, or with no speech, gets `transcript: none`.
  On game sound and music whisper wrote filler even with VAD ("Thank you.",
  "Bye.", a lone kana) on three of the Terra II videos, so a transcript of
  fewer than 4 words and 24 bytes, once stock phrases are dropped, counts as
  no speech (`Transcribe.speech`).
- `vp serve --whisper=... --whisper-model=... --vad-model=...` queues a
  transcript after each upload. At start it also queues one for every video
  whose pointer has no transcript state. One job runs at a time, ingests and
  transcripts alike.
- The model is large-v3-turbo q5_0 with Silero v5.1.2 VAD, as the draft's
  section F recommends. On the M-series mini a 14 s clip takes about 3 s.
- Captions from people (C.2): the pointer and `Catalogue.shown` already
  prefer an `uploader` caption over a `machine` one for the same language,
  but there is no page for uploading one yet.
- The engine and model are not recorded in the pointer, although C.1 asks
  for it.
- The watch page shows the captions as a track (std/media `Media.caption`)
  and as a transcript panel. Each cue is a button that plays from its start.
  An idle player cannot seek, so the page plays first and seeks once the
  engine reports a state. `?t=` waits for the viewer to press play, and the
  page says where it will start.

## The new look

- A dark theme (`UI.night`, violet accent) with a sticky header holding the
  search box and the account links.
- The home page is a three-column grid of cards with thumbnails and duration
  chips; it drops to one column on narrow screens.
- The watch page puts the player in a rounded black box, with the title, the
  byline, tag chips, the description card and the transcript beside a
  "More videos" column of eight.
- The sign-in, sign-up and upload pages use form cards. Upload jobs show
  badges (queued, working, done, failed) and the transcript job's state.
  The form's button is "Publish", so it is not confused with the header's
  "Upload".

### Thumbnails and page weight

- The browser check's first-frame budget (1000 ms on a throttled 5 Mbit/s
  link, play pressed at page load) failed at about 1270 ms after the
  redesign. Main measured 737 ms.
- The cause was page weight:
  - std/view's utility classes are hex-encoded CSS, about 50 bytes a class
    and about 15 classes an element;
  - the watch page went from 190 KB to 372 KB of HTML, and vp sends it
    uncompressed. nginx gzips it in production, to 33 KB against main's
    27 KB.
- Changes:
  - ingest now makes a 320-pixel `thumb` (about 8 KB, against about 55 KB
    for a poster), and the cards use it;
  - `vp serve` makes missing thumbnails when it starts, and `vp thumbs`
    does so on demand;
  - "More videos" shows 8, not 12.
- First frame is now 715 ms (median of 3) and the check passes.
- Shorter class names in std/view would shrink every page. That is a change
  for the fprisc repo.

## Checks

- `tests/content.fpr` (48): WebVTT read, tidy and render; whisper filler told from speech; words, matching,
  ranking and snippets; tags; the sign-up rules; describe, captions and
  retire on a scratch pointer; the thumbnail fallback.
- `tests/upload.fpr` (39), over a socket:
  - an upload with a description and tags;
  - searches by description word, tag and prefix, and one with no match;
  - an edit and a retire;
  - sign-up: short password refused, new account, taken name (case folded),
    forged `Registered` ignored.
- The browser check (`tools/check-browser.sol`) passes, with its upload
  half updated for the new job rows.
- By hand, on a copy of production's store:
  - registration;
  - an upload through Chromium, transcribed by whisper in about 3 s;
  - the edit, retire and transcript panels;
  - jumping from a cue and from a search hit;
  - desktop and phone layouts.
