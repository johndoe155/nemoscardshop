# Self-hosted fonts

Loaded by the `@font-face` rules at the top of `src/app/globals.css`; the two above-the-fold faces are preloaded in `src/app/layout.tsx`.
Syne (display) is the only font still fetched remotely (Google Fonts, `layout.tsx`).

| Slot | Family | Files | Notes |
| --- | --- | --- | --- |
| `--font-body` | **Manrope** (variable, `wght 200–800`) | `manrope/manrope-{latin,latin-ext,vietnamese}-wght-normal.woff2` | Fontsource builds. Split by `unicode-range`, so a page downloads only the subsets its text uses (latin is ~25 KB). |
| `--font-mono` (label / data / input slot) | **Mona Sans** (static) | `mona-sans/MonaSans-Regular.woff2` (400), `mona-sans/MonaSans-Medium.woff2` (declared 500–700) | Unmodified upstream files from the Mona Sans v2.0.27 webfonts release. |

## Licensing

- **Mona Sans**: SIL Open Font License 1.1, Reserved Font Name "Mona" (full text in `mona-sans/OFL.txt`). Because of the reserved name, keep the binaries unmodified: no subsetting, renaming or re-exporting.
- **Manrope**: SIL Open Font License 1.1, © The Manrope Project Authors (https://github.com/sharanda/manrope).

## Adding a weight

Mona Sans ships Light / SemiBold / Condensed / Display / Mono cuts in the same release. To use one, copy the woff2 here and add a matching `@font-face` (same `font-family: 'Mona Sans'`, correct `font-weight`) in `globals.css`. Faces are only downloaded when text actually uses them.
