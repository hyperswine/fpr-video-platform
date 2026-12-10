# Key accounts

11 December 2026. Replaces the password accounts of
[Accounts and uploads](2026-12-10-ACCOUNTS-AND-UPLOADS.md) and the sign-up of
[Sign-up, content search and transcripts](2026-12-11-SIGN-UP-SEARCH-AND-TRANSCRIPTS.md).
This is the proposal's account model (a name and a key held by the client)
without its proof-of-work parts.

## What a person sees

- **Sign up** (`/register`): type a name, press *Make the account*. The page
  moves to the account page, which shows `name#tag`. Nothing else is asked.
- **Sign in**: nothing to do. A browser that holds the key is signed in on
  every page it opens.
- **Another browser**: the account page's *Save the key file* downloads
  `name-tag.vpkey.json`; on another browser, `/signin` takes that file and
  signs in.
- **Sign out and forget the key**: the browser deletes its key. Without a
  saved key file the account cannot be used again; that is said beside the
  button.

## The pieces

- **Names.** 3 to 24 characters: lower-case letters, digits and `-`, starting
  with a letter or digit. Upper case and spaces in what is typed are folded
  and trimmed.
- **Handles.** `name#tag`. The tag is six base32 characters
  (`a-z2-7`) of the first 30 bits of SHA-256 of the 32-byte public key. Two
  people may take the same name; their tags differ. One key has at most one
  account, ever (a removed account's key cannot make another).
- **Keys.** Ed25519, made by WebCrypto in the browser
  (`crypto.subtle.generateKey`) and kept in IndexedDB. The private key is
  extractable only so that the key file can be saved. The server never sees it.
- **Challenges.** `video-platform/signin\n` followed by 32 random bytes
  (from `/dev/urandom`) in hex, one per session, new for each attempt. The
  browser signs std/signkey's prefix `fpr-signkey/v1\n` plus the challenge,
  so a signature made here is no use as a signature of anything else.
- **Verification.** std/ed25519, pure FP-RISC (RFC 8032, about 80 ms a
  check, no OpenSSL). It refuses non-canonical S.
- **The file.** `ROOT/keys.jsonl`: one `key` line per account (handle, name,
  public key, time) and `remove` lines. A line whose handle is not its key's
  is skipped. `vp user list` and `vp user remove HANDLE` read and edit it.
- **The page side.** std/signkey (new in fprisc): an engine of three open
  wires (found, signed, failed) and its script, which answers `create`,
  `sign`, `save` and `forget` orders sent as `Live.Emit`. The app has no
  hand-written JavaScript.

## Who decides what

Every step that changes who a session is happens in the driver: the
challenge is made by the session's update, the check runs as a `Live.Run`
job, and its answer comes back as `Proved`, accepted from sid 0 only. A page
that sends `Proved` itself, or a signature with no challenge out, changes
nothing (tests/upload.fpr checks both).

## The brake

A check costs the server about 80 ms. A refused signature counts against the
tab, the key it was for (a reload is a new tab), and the site.
`--lockout-after` refusals in `--lockout-s` seconds hold that tab or key
(no challenge until the oldest is a window old); twenty times as many
site-wide hold every sign-in. A hostile client with fresh keys can make
everyone wait, but cannot make the server do more than about
20 × `lockout-after` checks per window.

`--signups-per-hour` still bounds sign-ups.

## What went

- `src/pbkdf2.fpr`, the password hashes, `ROOT/accounts.jsonl` and
  `ROOT/signins.jsonl`, the device tokens in localStorage.
- The flags `--hash-iterations`, `--signin-days`, `--min-password`; `vp user
  add` and `vp user passwd`.
- Existing password accounts are not carried over. Their videos keep their
  uploader and account names, which no key can claim (handles carry a `#`).

## Checks

- tests/accounts.fpr (66): the tests' own signer (`tests/lib/signer.fpr`)
  against RFC 8032 tests 1 to 3, names, tags, handles, adding, proving
  (right, wrong key, other challenge, garbage, no account, sign-up, a second
  sign-up from the same key), removing, junk and forged lines, the brake.
- tests/upload.fpr (40): sign up and upload over a WebSocket, answering as
  std/signkey's script would; a second connection signs in by key; refused
  signatures and the brake; a forged `Proved`; a key with no account; the
  same name with another key; sign out.
- tests/browser/upload.cjs (13, in headless Chromium): sign up by name,
  reload, save the key file, upload, sign out, sign in on a fresh browser
  with the key file, and forged signatures (`crypto.subtle.sign` replaced)
  meeting the brake across reloads.
- In fprisc: tests/std/ed25519.fpr, tests/std/signkey.fpr and
  tests/check_live_signkey.cjs.

## Not done

- No key rotation: losing the key file loses the account.
- No proof of work or other cost on sign-up beyond `--signups-per-hour`.
- The toolchain pin still names 0.20.0; the build needs fprisc with
  std/signkey (README, You need).
