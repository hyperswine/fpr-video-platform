# Comments, likes, sorting, pages and captions

11 December 2026. What changed after key accounts
([2026-12-11-KEY-ACCOUNTS.md](2026-12-11-KEY-ACCOUNTS.md)).

## Where a sign-in lands

A sign-up moves the page to the list of videos (`/`), not the account page.
The sign-up's notice goes with it: a card at the top of the list says to
save the key file, with its button. A key file chosen on `/signin` also
moves to the list once its signature is checked.

A browser that holds its key still signs in by itself on whatever page it
opens, and stays there. So `/signin`, opened again, is the account page (key
file, sign out). The session tells the two cases apart by the order of
std/signkey's reports. The first `KeyFound` of a connection is the key the
browser already held. A later one with another key is a key file just
chosen.

## Comments, likes and plays

`ROOT/social.jsonl` holds one JSON object a line, only ever appended
(`src/social.fpr` has the five ops). `vp serve` reads it at start. After
that it writes a line off the turn and applies it to its model once it is
written (`Logged`). It applies the line with the same `step` that reads the
file, so the model is always what a restart would read.

- **Comments:** a signed-in viewer comments on a video. A comment is up to
  2000 bytes, line breaks allowed, no other control characters, at most 30 an
  hour per account. A watch page shows the newest 20, and "Show more
  comments" shows 50 more. The comment's author and the video's uploader can
  delete it.
- **Likes:** one per account per video. Pressing Like again takes it back.
  A signed-out viewer is told to sign in.
- **Plays:** the first play of a session on a watch page is written as a
  play. Plays used to be counted in memory and lost at every restart; now they
  last, so "Top" means something. The counts before this change are gone.

## The list: sorting and pages

`/?sort=ORDER&page=N`:

| order | sorts by |
|---|---|
| `new` (the default, and anything unknown) | when published |
| `top` | plays |
| `comments` | comments |
| `likes` | likes |

Ties go to the newer video, then to the title. A page holds 12 cards
(`Pages.pageSize`). The session renders only that page, so a page carries
12 cards and their thumbnails and nothing more. Previous and Next are links,
so moving between pages keeps the document (std/live's routes). A page past
the end says so and links back to the first. The sort buttons are links too,
and the order shown carries `aria-current`.

## Captions: the CC button is std/media's

The videos already had WebVTT captions from whisper. std/media put them in
the page as `<track>` elements, but its controls had no way to show them.
They were never visible.

The first try was app-side: render the tracks only while a session's CC is
on, with `default` on the first. Chromium shows a `default` track added to a
playing video and hides one taken away. That does not work here, because
std/media's video is `View.own`ed: std/live leaves an owned element exactly
as it is, children included, so the track never reaches the page.

So CC went into std/media (fprisc, `media-captions`):

- the control bar gets a CC button, shown while the video has caption or
  subtitle tracks (`Player.captioned`), drawn underlined while one shows
  (`Player.captions`);
- the `c` key and the commands `ShowCaptions`, `HideCaptions` and
  `ToggleCaptions` do the same;
- showing picks the track marked `default`, else the first; the others are
  disabled.

The app hands std/media every caption, the uploader's first, none showing
until the viewer presses CC. It needs the fprisc release that carries this
(0.22.0).

## Checks

- `tests/social.fpr` (new): the file's ops and malformed lines, counts,
  each order and its tie-breaks, pages and the list's addresses, comment
  text rules, the hourly cap, "ago", the caption tracks.
- `tests/upload.fpr` covers these over a WebSocket:
  - sign-up lands on `/`;
  - an empty comment is refused;
  - two comments, one deleted by its author;
  - like, unlike, like;
  - the list sorted by likes;
  - a page past the end;
  - an unknown order;
  - a key file chosen on `/signin` moves to the list, and a browser signed
    in by itself on `/signin` stays there.
- `tests/browser/upload.cjs` covers these in Chromium:
  - sign-up lands on the list with the key-file notice, and Save works from
    there;
  - a comment posted shows and the box empties;
  - Like counts one;
  - sorting by likes;
  - the key file moves to the list.
- std/media's own browser check (`tests/check_live_media.cjs`): the CC
  button shows the track, `c` hides it, and the same video keeps playing.
