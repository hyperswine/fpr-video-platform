# Content search, server-side encoding and transcription

Kind: amendment to the video platform proposal, [2026-12-01-VIDEO-PLATFORM-PROPOSAL.md](2026-12-01-VIDEO-PLATFORM-PROPOSAL.md) (draft 1, 1 Dec 2026; the original is in the fprisc repo's `docs/`).
Status: draft 1, 10 Dec 2026. Not accepted yet; nothing here is built.

The aim is to find a video by what it is about and what is said in it, not only by its title, the way logbook and inventory search their entries. That puts descriptions, tags, transcripts and comments into search. Automatic transcripts need the server to decode audio, so this amendment also lets the server encode and transcribe, which the proposal ruled out.

The cost: encoding and transcription become the server's first heavy CPU work, and FFmpeg's decoders become attack surface for whatever a stranger uploads. B.2 and B.3 bound both.

Once accepted, this page supersedes the parts of the proposal listed below. The proposal itself is not edited: docs are chronological, and the later page wins.

- §2: the Transcoding and Search rows. Transcription and Captions rows are added.
- §4.1 and §4.2: WebVTT subtitles listed in the video pointer, and a `/search/` row in the cache table.
- §6.1 and §6.2: an upload may be one original file that the server encodes, and the metadata gains tags.
- §7.3: two search budgets.
- §11: replaced whole (section D, ready to drop into a draft 2).
- §14 to §16: specifications, milestones and open questions (section E).

## A. Changed decisions

| Question | Proposal (1 Dec) | Amended |
|---|---|---|
| Transcoding | Done by the uploader; the server validates and never encodes | Either the uploader sends a finished ladder (unchanged), or one original file that the server encodes. Both pass the same validation |
| Transcription | None | Published videos get a machine transcript (WebVTT) made on the server, by a local engine by default. Probation uploads are an open question |
| Captions | Open question (§16) | WebVTT objects, listed in the video pointer and shown as text tracks. Captions from the uploader take precedence over the machine transcript |
| Search | Titles and handles in a client-side catalogue; a server index past ~2 MB compressed | Two tiers: the client catalogue (titles, handles, tags) for instant results, and a server content index (descriptions, transcripts, comments) from the start |
| Metadata | Title, description, language | Adds tags. The uploader can change title, description and tags later with a signed `Describe` record |

## B. Server-side processing

### B.1 Two upload paths

- **Ladder path (unchanged).** The uploader encodes, in the browser with WebCodecs or with the CLI, and uploads segments, playlists, the progressive file, the poster and the sprite sheet.
- **Original path (new).** The uploader sends one original file in 4 MiB chunks over the same protocol (§6.2: `UPLOAD_BEGIN`, `HAVE?`, `PUT /upload/<id>/<hash>`, `UPLOAD_COMMIT`). The server probes it and makes everything the ladder path would have uploaded.

The web uploader takes the original path when the browser cannot encode. That replaces the progressive-only fallback of §6.1. It also answers §16's question of whether the web uploader may upload the original file: yes.

Why: weak devices and browsers without WebCodecs encoding can still publish a full ladder; one encoder configuration gives consistent output; and transcription needs the audio on the server anyway.

### B.2 Pipeline

The upload states of §6.2 gain two steps on the original path:

```
Created -> Uploading -> Probing -> Encoding -> Validating -> Published | Rejected(reason)
           (plus Abandoned after 24 h without progress, as before)
Published -> Transcribing -> Transcribed | TranscriptFailed(reason)
```

- **Probing:** read the container, codecs, resolution, frame rate, duration and streams without decoding the whole file. Reject before encoding when anything is outside the §6.3 limits; each limit is an operator policy setting.
- **Encoding:** produce the §4.1 ladder (CMAF fMP4, H.264 and AAC-LC, 4 s segments that each start with a keyframe, boundaries aligned across renditions), plus the faststart MP4, the poster and the sprite sheet, all into the object store. Hardware encoders (VideoToolbox, NVENC, VAAPI) are allowed; x264 is the reference.
- **Validating:** the same strict validator as for uploaded ladders (§6.3). Server output gets no exemption, so an encoder bug cannot publish a broken ladder.
- **Transcribing:** runs after publishing, so a slow transcription never delays playback (section C).

Jobs run from a queue with a fixed number of workers. The worker count and the per-key quotas, in minutes of source, are operator policy settings. Probation keys get a small quota, as in §6.4.

### B.3 Untrusted media

FFmpeg's decoders become the largest attack surface in the system, since they parse whatever strangers upload. The FP-RISC origin supervises jobs and never decodes media itself, and its own parsers keep §6.3's rule of treating all input as hostile. Each job runs as its own process:

- under a separate unprivileged user, with no network access, in its own scratch directory;
- with wall-clock, CPU-time, memory and output-size limits, each a policy setting;
- on a current FFmpeg, kept updated.

Today `std/proc` gives a child only a wall-clock limit (section G). On Linux the host can apply the other limits, with `prlimit` or a systemd scope (`MemoryMax=`, `CPUQuota=`). On macOS they need `setrlimit` in the child before exec, which std does not offer yet.

### B.4 Provenance

- Ladder path: the uploader's signed `UPLOAD_COMMIT` names the manifest, as now.
- Original path: the uploader's signed `UPLOAD_COMMIT` names the original and the metadata. The ladder is the server's work, so the server appends a `Processed` record naming the original and every object derived from it (manifest, progressive file, poster, sprite sheet). A client can always tell who made a ladder.
- `Processed` and `Transcript` records are signed by a server key, which the operator authorises with a signed record. This is new: until now only people (authors and the operator) signed records.

Originals are kept as objects so the server can re-encode later, for example to add AV1 renditions (§4.1). Keeping them is a policy setting, since an original can be larger than its whole ladder.

## C. Transcription

### C.1 What is made

- A WebVTT file per video, stored as an object under `/o/<hash>`, immutable like everything else.
- A `Transcript` record, signed by the server key: `{ video_id, vtt, language, source = machine, engine }`. `engine` names the program, its version and the model's hash, so a transcript can be reproduced and compared with another.
- An entry in the video pointer (`/v/<video-id>`): `subtitles: [ { language, source, hash } ]`. The pointer is already a derived view, so a transcript that arrives after publishing appears when the pointer next refreshes. The manifest the uploader signed is never rewritten.
- In the player: a `<track kind="subtitles">` per entry, for both the native HLS and the MSE engine, and a transcript panel where clicking a line seeks to it. Machine transcripts are labelled "auto-generated". (Confirm that out-of-band tracks work with Safari's native HLS before committing. The fallback is an `EXT-X-MEDIA:TYPE=SUBTITLES` rendition in a server-made multivariant playlist.)

### C.2 Captions from people

- The uploader can supply WebVTT captions at upload, or later with a signed `Captions` record. They replace the machine transcript in the player and in search.
- Nothing is deleted when captions are replaced. For each language, the newest record from the highest-precedence source wins: uploader over machine.

### C.3 Engines

- Every engine has the same contract. Input: 16 kHz mono audio decoded from the video's AAC track, and an optional language. Output: WebVTT and the detected language. Engines are programs the job runner starts with an argument list, like FFmpeg, so they can be swapped.
- **Default: whisper.cpp with the large-v3-turbo model, voice-activity detection (Silero) on, WebVTT output.** It is MIT-licensed C/C++ with no Python at run time, uses Metal on Apple silicon, detects the language and covers Whisper's ~99 languages.
- **Re-transcription.** Open models improved several times during 2026 (section F). The audio is already stored, so the operator can re-run a better engine; the new transcript supersedes the older machine one.
- **Hallucination.** Whisper-family models invent text over silence and music (repeated phrases, sign-offs). Mitigations: voice-activity detection so only speech is transcribed, dropping a cue that repeats the one before it, and the "auto-generated" label.

### C.4 Privacy and cost

- Local by default: the audio never leaves the machine, and transcription costs only machine time.
- A cloud engine is an operator choice. It sends every transcribed video's audio to a third party, so uploaders are told before they upload. Unlisted (probation) videos go to a cloud engine only if the operator explicitly opts in.
- Transcription minutes count against the same per-key quota as encoding.

## D. Section 11, amended

The headings below match the proposal's, so this section can replace §11 as it stands.

## 11. Search and catalogue

### 11.1 What is searchable

| Field | Comes from | Tier |
|---|---|---|
| Title | `Publish`, then the latest `Describe` | catalogue |
| Uploader's handle | `Register` | catalogue |
| Tags | `Publish`, then the latest `Describe` | catalogue |
| Description | `Publish`, then the latest `Describe` | content |
| Transcript or captions | the WebVTT that wins under C.2 | content |
| Comments | `Comment` records not tombstoned | content |

Search covers exactly the videos the catalogue lists (published, not tombstoned, uploader not on probation), and only those videos' comments and transcripts. An unlisted video's comments and transcript stay out as well. A hit would reveal its ID, and an unguessable ID is all that keeps it unlisted (§4.4).

### 11.2 Tier 1: the catalogue (client, instant)

- The catalogue is a compact file of (video ID, title, handle, tags, duration, published time, poster hash) for all listed videos, published as immutable epochs plus a `latest` pointer.
- The client downloads it once, keeps it in the service worker cache, and searches locally with a prefix and token index built in a worker. Results appear per keystroke with no network.
- When the catalogue exceeds about 2 MB compressed, its fields move to the server index as well, keeping the same result shape.

### 11.3 Tier 2: content search (server)

- `GET /search/<normalised-query>/<page>` answers JSON with `Cache-Control: public, max-age=30, stale-while-revalidate=300`. The rules for `/o/` apply: no cookies, no `Vary`, no query strings, `Access-Control-Allow-Origin: *`.
- The client normalises the query (11.4), so equal queries share one URL and one cache entry. The server redirects a query that is not in normal form to the one that is, so spelling variants cannot multiply cache entries.
- The client asks after a 200 ms pause in typing. Catalogue results show at once, and content results merge in below them.
- A result is a video plus the places it matched:

  ```
  { video_id, title, handle, poster, duration, published,
    hits: [ { field, snippet, at_ms?, page?, seq? } ] }
  ```

  `field` is description, transcript or comment. A transcript hit's snippet is its cue, and `at_ms` is the cue's start. Following the hit opens the watch page at that moment through a `#t=<seconds>` fragment, so the page stays cacheable. A comment hit carries the comment's page and sequence number, and opens that page of `/c/<video-id>/<page>`.
- Results are the same for everyone (no personalisation), so any cache can hold them.
- Deletion works as in §2 and §10. The index changes in the same step as the log append, so a tombstoned video or comment leaves the origin's results immediately. Result pages already cached expire on their own, within 330 s with these headers.

### 11.4 Normalisation and matching

- Text is split into words at bytes that are not ASCII letters or digits. Bytes from 0x80 up stay inside words, so UTF-8 text matches byte for byte. ASCII letters are lower-cased. Non-ASCII text gets no case folding or Unicode normalisation yet (section G).
- A video matches when every query word appears as a word in it; all words are required, as in inventory. The last query word may also match the start of a word, for search as you type.
- Unlike inventory's substring match, a word must match from its start; that is what lets stage 2 (11.5) use an index. Phrase search in quotes can come later.
- Ranking: first by the highest-ranked field holding a query word (title, tags, description, transcript, comments, in that order), then newest first. There are no popularity signals: votes, likes and recommendations are non-goals (§1).

### 11.5 The index

- The index is a derived view like the catalogue (§3). It is rebuilt from the log (`Register`, `Publish`, `Describe`, `Comment`, `Tombstone`, `Grant`, `Ban`, `Transcript`, `Captions`) and the WebVTT objects those records name. Whatever changes the catalogue changes the index in the same step.
- Stage 1: scan the derived text for each query, as logbook (`Store.search` over every shard) and inventory (a filter over every item) do. That is simple, and fast enough at the platform's volume.
- Stage 2, once scanning time threatens the 11.6 budget: a token index (word to video, field and position), with the same result shape.

### 11.6 Budgets (added to the §7.3 table)

| Event | Budget |
|---|---|
| Keystroke to catalogue results | 50 ms |
| Pause in typing to content results | 500 ms on a 5 Mbit/s link, of which 200 ms is the client's wait |

### 11.7 Abuse

- `/search/` is rate-limited per IP prefix, and the query length is capped; both are policy settings.
- Comment spam now surfaces in search as well as under the video, which raises the stakes of the report queue and tombstones (§6.4). Anonymous comments stay searchable and show their per-video tag (§9).

## E. Other sections

- **§4.1 Format** adds subtitles: WebVTT objects, one per language and source.
- **§4.2:** the video pointer's JSON gains `subtitles` (C.1). The cache table gains `/search/<normalised-query>/<page>` with `public, max-age=30, stale-while-revalidate=300` and the same rules as `/o/`.
- **§6.2 step 4:** the metadata adds tags. A tag is one word as 11.4 splits text. How many tags a video may have, and how long one may be, are policy settings.
- **§6.3 Validation** adds checks on WebVTT: it parses strictly, cue times are in order and inside the video's duration, and the text size is within policy.
- **§14 Specifications:**
  - Item 2 (record types) adds `Describe`, `Captions`, `Transcript` and `Processed`, plus the server key that signs the last two.
  - Item 5 (media profile) adds WebVTT.
  - New items:
    11. Processing jobs: states, probe limits, isolation.
    12. Transcripts and captions: precedence, the WebVTT profile, engine identification.
    13. The search API: normalisation, matching, ranking, visibility.
    14. Tags and the `Describe` record.
- **§15 Milestones:**
  - 3 (log and identity): tags and `Describe` in the catalogue.
  - 4 (upload via CLI): the original path and the processing pipeline.
  - New 4a, **Transcription**: the engine runner, WebVTT objects, subtitle tracks, the transcript panel.
  - 5 (upload via browser): the original path replaces the progressive-only fallback.
  - 6 (comments): the content search tier.
- **§16 Open questions.** Two are answered here: uploading originals (yes, B.1) and captions (WebVTT, from milestone 4a). New questions:
  - Do probation uploads get transcribed? Cost and cloud engines argue no. Moderation (reading what a reported video says) argues yes.
  - Should originals be kept by default?
  - Speaker labels and translated captions: newer engines produce them (Nemotron 3.5 Transcribe attributes speakers). Later.
  - Should a macOS origin use Apple's on-device engine (faster, Apple-only), or one engine everywhere?

## F. Transcription tools (surveyed 10 December 2026)

These come from web sources, and the figures move often, so check them before relying on them. Nothing here was installed or measured on our machines.

### Local engines

| Engine | Licence | How it runs | Languages | Notes |
|---|---|---|---|---|
| whisper.cpp, Whisper large-v3-turbo | MIT (code and weights) | C/C++ CLI or server; Metal, CUDA, Vulkan | ~99 | Mature. Silero VAD built in (`--vad`, `--vad-model`); VTT, SRT and JSON output; releases 1.8.x to 1.9.x during 2026. **Recommended default** |
| FFmpeg's `whisper` filter | FFmpeg's, plus whisper.cpp | Inside FFmpeg 8.0 and later, when built with `--enable-whisper` | as Whisper | Encode and transcribe in one run; SRT or JSON output. Homebrew's FFmpeg on this Mac is built without it |
| NVIDIA Parakeet TDT 0.6B v3 | CC-BY-4.0 | sherpa-onnx (`sherpa-onnx-offline`, int8 ONNX), or Core ML through FluidAudio | 25 European | Far faster than Whisper. One report of sentences dropped from a 2-minute clip, so feed it VAD-sized chunks |
| Apple SpeechAnalyzer / SpeechTranscriber | part of macOS 26 and later | a small Swift program | Apple's supported locales | Very fast on-device (a 34-minute video in 45 s in one test). Accuracy evidence is thin: better than Whisper Small on LibriSpeech, in a competitor's benchmark. Apple-only |
| Newest open models: Nemotron 3.5 Transcribe, Qwen3-ASR, Granite Speech 4.1, Cohere Transcribe | OpenMDW-1.1 (Nemotron); Apache 2.0 (Qwen3-ASR, Cohere) | Mostly Python stacks; Nemotron reportedly also as GGUF | 40 (Nemotron), 30 (Qwen3-ASR) | Best open English accuracy: about 5.3 to 6.2% average WER on the Open ASR Leaderboard, against 7.4 to 8.2% for Whisper large-v3. Too new to rely on yet. Nemotron 3.5 Transcribe is a 30B mixture of experts: about 15 to 20 GB of weights even at 4 bits, more than this 16 GB Mac can hold |

### Cloud services

| Service and model | Reported price | Notes |
|---|---|---|
| Groq, whisper-large-v3-turbo | $0.04 per audio hour ($0.02 in batch) | Groq's docs; 100 MB file limit |
| Groq, whisper-large-v3 | $0.111 per hour | Groq's docs |
| Fireworks, Whisper v3 large | about $0.0015 per minute | one source |
| AssemblyAI, Universal-2 | about $0.15 per hour | sources disagree |
| OpenAI, gpt-4o-mini-transcribe / gpt-4o-transcribe | about $0.003 / $0.006 per minute | third-party reports |
| Deepgram, Nova-3 pre-recorded | about $0.0077 per minute | third-party report |

At 100 hours of uploads a month, that comes to about $4 on Groq's turbo model, $15 on AssemblyAI, $36 on gpt-4o-transcribe and $46 on Deepgram.

### Recommendation

1. Start local with whisper.cpp, large-v3-turbo and VAD on. Before settling on it, measure its speed and memory with real uploads on the machine that will host the origin.
2. Try Parakeet v3 through sherpa-onnx as the fast option for English and European languages, and Apple's SpeechTranscriber if the origin runs on macOS.
3. Revisit the newest open models once they run without Python on a machine this size. Re-transcription (C.3) makes switching cheap.
4. Use a cloud engine only if local throughput falls short. Groq was the cheapest found, and C.4's privacy rules apply.

## G. FP-RISC gaps (for the owner)

File references are to the fprisc checkout.

- `std/proc.fpr:28` (`describe`): a child gets only a wall-clock limit, `limitMs`, which `machine/unix/os_proc.c:133` enforces with `SIGKILL`. Running untrusted decoders also needs CPU, memory and output-size limits, set between `fork` and `execvp` (`os_proc.c:102-109`).
- Encoding progress needs a child's output streamed while it runs. `std/proc.fpr:17` lists that as not yet done; today the whole output is collected in memory.
- `std/string.fpr:235-239`: `toUpper` and `toLower` change ASCII letters only, and std has no Unicode normalisation (`std/path`'s `normalize` is for paths). So search cannot fold case in non-ASCII text.
- Nothing in std reads or writes WebVTT. That is a small module for this repository.

## Sources

- [whisper.cpp releases](https://github.com/ggml-org/whisper.cpp/releases); [VAD in whisper-cli](https://huggingface.co/spaces/Xenobd/whisper.cpp/commit/a28f35edf723da32f73be27cb7cf92283444494e)
- [FFmpeg `whisper` filter (8.1 docs)](https://ayosec.github.io/ffmpeg-filters-docs/8.1/Filters/Audio/whisper.html)
- [Parakeet with sherpa-onnx](https://csukuangfj.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html); [Parakeet v3 in Core ML](https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml); [report of dropped sentences](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/discussions/42)
- [Apple's speech APIs, hands-on](https://www.macstories.net/stories/hands-on-how-apples-new-speech-apis-outpace-whisper-for-lightning-fast-transcription/); [SpeechAnalyzer benchmark](https://www.gigazine.net/gsc_news/en/20260714-apple-speech-analyzer-benchmark/)
- [Open speech recognition models in 2026](https://www.marktechpost.com/2026/07/23/best-open-speech-recognition-asr-models-in-2026-wer-languages-latency-and-license-compared/); [Nemotron 3.5 Transcribe](https://www.marktechpost.com/2026/10/28/nvidia-nemotron-3-5-transcribe-open-speech-llm/); [open audio models (Qwen3-ASR)](https://www.datacamp.com/blog/top-open-source-ai-audio-models)
- [Groq: whisper-large-v3-turbo](https://console.groq.com/docs/model/whisper-large-v3-turbo); [Groq batch pricing](https://console.groq.com/docs/batch)
- Cloud price comparisons: [diyai](https://diyai.io/ai-tools/speech-to-text/speech-to-text-api-pricing/), [convertaudiototext](https://convertaudiototext.com/blog/speech-to-text-api-pricing-2026), [perkstack](https://perkstack.co/blog/cheapest-speech-to-text-api)
