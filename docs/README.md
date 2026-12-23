# docs/: a chronological record

Kind: index. Every page here is named `YYYY-MM-DD-NAME.md`, dated by the day
it was first written, so a listing of the directory is the timeline of the
project's thinking. A page says what was true or intended when it was
written. A later page may supersede an earlier one without the earlier one
being rewritten, and when two pages disagree the later date wins. The one
exception is the status section of the design document, which is kept
current.

To add a page: name it with today's date, say near the top what kind of page
it is, and add one line to the end of the list below. Do not rename a page
when it changes.

- [Video platform proposal](2026-12-01-VIDEO-PLATFORM-PROPOSAL.md) — the design (a copy of fprisc's draft 1); its status section says what is built and what is open.
- [Content search, server-side encoding and transcription](2026-12-10-CONTENT-SEARCH-AND-SERVER-MEDIA.md) — draft amendment to the proposal, not accepted yet: content search, server-side encoding of uploads, transcription.
- [Milestone 1: static playback](2026-12-10-MILESTONE-1.md) — what milestone 1 built and decided, and what it measured.
- [Milestone 2: milestone 1 on std/live](2026-12-10-MILESTONE-2-ON-STD-LIVE.md) — the port to std/live, std/ui and std/media with no hand-written web code: what changed and was deleted, checks and numbers.
- [Accounts and uploads](2026-12-10-ACCOUNTS-AND-UPLOADS.md) — accounts made with `vp user`, `/signin`, `/upload` and `vp ingest`: design, threat model, flags, limits (std/live's 16 MiB message caps uploads at 12 MB), checks, what is not done.
- [Sign-up, content search and transcripts](2026-12-11-SIGN-UP-SEARCH-AND-TRANSCRIPTS.md) — `/register` with its brakes, descriptions, tags, editing and retiring, search, whisper.cpp transcripts and the transcript panel, the new look, thumbnails and page weight; what of the draft is built and what is not.
- [Key accounts](2026-12-11-KEY-ACCOUNTS.md) — accounts as `name#tag` from an Ed25519 key the browser makes and keeps; sign-in by signing a challenge; the key file; the brake; what was removed.
- [Comments, likes, sorting, pages and captions](2026-12-11-COMMENTS-LIKES-SORTING-CAPTIONS.md) — sign-in lands on the list; comments, likes and lasting plays in `ROOT/social.jsonl`; the list sorted (new, top, comments, likes) and paged; the CC button, moved into std/media.
- [Anonymous video sharing](2026-12-12-ANONYMOUS-SHARING.md) covers the intent, implementation considerations and open decisions for temporary guest clips.
