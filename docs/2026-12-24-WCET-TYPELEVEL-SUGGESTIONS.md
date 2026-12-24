# WCET and type-level suggestions for the video platform

Kind: suggestions, no code changed. Written against fpr-video-platform
`main` at `06447d7` (24 December 2026, 7:51 AM AEDT), which was still
`origin/main` when this page was written. `fpr.toml` asks for fpr `0.24.0`.
Nothing here is a decision. The item below is a place where a type-level
invariant (a refined type) could be applied, for Jack to accept, change or
drop. No WCET site was found: WCET bounds RV32 builtin-profile images, and
this is a hosted service.

The shared limits (where refined types may appear, record fields, public API
changes, what WCET bounds) are in fprisc's page
`docs/2026-12-24-WCET-TYPELEVEL-SUGGESTIONS.md`, in the matching fprisc pull
request.

## 1. Method

Read the site on `06447d7`. The platform was not built or run, and no probe
was run for this page.

## 2. Suggested site: `src/http1.fpr:182`, `Spec`

```
Spec = Type (FromTo Int Int | From Int | Suffix Int).
```

- **Today:** the offsets come from `digits` (lines 43-46), which accepts only
  a non-empty string of digits, so every offset is non-negative.
  `parseSpec` (lines 195-210) also refuses `FromTo` when `last < first`.
- **Suggestion:** refined constructor fields with offsets >= 0, which would
  state in the type what `digits` already ensures.
- **Would guarantee:** that a `Spec` built anywhere, not only by
  `parseSpec`, has non-negative offsets.
- **Caveats:** a refined field's predicate sees only its own field, so it
  cannot state `last >= first`; that check stays in `parseSpec`. In `src/`,
  `parseSpec` is the builder found, but the tests build `Spec` values
  directly: `tests/range.fpr:25-28` uses `Http1.FromTo`, `Http1.From` and
  `Http1.Suffix`. A refined field change would reach those tests and any
  other code that builds a `Spec`.

## 3. Sites that already use these features

None found: a search of `src/` for `Refine` and `require` found no use.
