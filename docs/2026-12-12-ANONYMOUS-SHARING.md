# Anonymous video sharing

Kind: statement of intent, 12 December 2026. The delivery format, limits
and rollout are open.

Someone recording a short demonstration should be able to drop the clip
into the browser, see whether it fits, follow processing progress and copy
a working watch link without creating an account. Explain the expiry time
up front. If processing fails, say whether to retry, trim the clip or
choose another format.

## What anonymous means

The sender needs no public identity. Anyone with the link can watch, save
and forward the clip. The service still sees network requests. Keep guest
clips off public lists, profiles, rankings and search. Skip automatic
transcription and social features for the first trial.

## What would need to change

- **Ownership.** Reuse browser signing to let the sender cancel or remove
  a clip without registering a handle. Keep that authority separate from
  the unguessable watch link. Explain what happens if browser storage is
  cleared.
- **Admission.** Reserve input and output space before starting work.
  Bound duration, dimensions, frame rate, processing time, concurrent jobs
  and outbound traffic. Apply limits across browser keys. Reject excess
  work early enough to protect ordinary playback and registered uploads.
- **Processing.** Separate preparing a playable clip from publishing it
  in the catalogue. Validate media in an isolated worker. Clean up partial
  files on failure or cancellation. A job finishing late must never bring
  back a removed share.
- **Playback and removal.** Check the share on every media request,
  including seeks, posters and any playlists and segments. The immutable
  `/o/<hash>` URLs in `src/origin.fpr` cannot enforce guest expiry on their
  own. Stop new reads on expiry or takedown, then reclaim unreferenced
  media. Give viewers a reporting path and operators a way to remove
  clips or pause guest uploads.

## Open decisions

- Which common phone and screen recordings should work on day one?
  Would a validated progressive MP4 suffice, or is a bounded server
  encode needed for compatibility? Is adaptive streaming worth its cost?
- Can the first trial fit the existing upload message limit? At what
  clip size do we need resumable transfers and a separate upload route?
- What lifetime, duration and bandwidth limits fit the host? What should
  a viewer see if a share expires halfway through playback?
- Is same-browser removal sufficient? Should a sender be able to claim
  a clip later without changing its link or making it discoverable?

## First private trial

Share a short screen recording between two browsers. Play and seek from
the second one, remove it from the first and retry saved media URLs.
Repeat with expiry, cancellation during encoding and a full processing
queue. Check that an unrelated video keeps playing throughout.
