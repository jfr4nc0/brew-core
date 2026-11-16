# Contributing to @solarpunk/brew-core

## Running the tests

```sh
npm test
# node --import tsx --test test/*.test.ts
```

---

## Conventions

### Units

All internal functions use exclusively:

| Quantity | Unit |
|---|---|
| Volume | litres (L) |
| Temperature | °C |
| Gravity | specific gravity (SG, e.g. 1.050) |
| Color | EBC (use `ebcToSrm` / `srmToEbc` to convert) |
| Efficiency / attenuation | decimal fraction (0.72, not 72%) |
| Alpha acids | mass-% (6.4, not 0.064) |

Imperial converters live in `src/units.ts` and are for UI layers only.

### Cite the source of every formula

Every implemented formula **must** include a source comment and a reference-value test.

```ts
// Tinseth (1997): https://www.realbeer.com/hops/research.html
export function ibuTinseth(...) { ... }
```

```ts
// Reference value: Tinseth (1997), 60 min, 1.050, 20 L → ≈ 24.6 IBU
assert.ok(Math.abs(ibuTinseth([{ alphaPct: 6.0, amountG: 28, timeMin: 60, ... }], 1.05, 20) - 24.6) < 0.5);
```

Acceptable sources: peer-reviewed articles (DOI or URL), books with edition and page number, recognised brewing reference sites (braukaiser.com, realbeer.com). Forums, anonymous wikis, and generative AI are not acceptable sources.

### Unverified data

Mark `verified: false` on any ingredient or equipment value that is an estimate or hasn't been validated against a real measurement.

```ts
{ id: 'my-hop', name: 'Mystery Hop', alphaPct: 7.0, verified: false }
```

### No copyrighted text

Do not copy or paste excerpts from books, paid PDFs, or any copyrighted work. Mathematical formulas are not copyrightable, but their textual description may be. Always paraphrase; always cite.

---

## Building

```sh
npm run build        # compile src/ → dist/ (ESM + .d.ts)
npm run typecheck    # type-check without emitting
npm pack --dry-run   # inspect the published file list
```

---

## License

MIT. By contributing you agree your code is distributed under the same terms.
