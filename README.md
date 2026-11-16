# @solarpunk/brew-core

Pure TypeScript brewing calculators and brew-day/fermentation simulation. MIT-licensed. No dependencies — works in Node.js ≥ 20 and in any browser bundler (Vite, Next.js, Webpack).

Covers: gravity/extract, IBU (Tinseth & Rager), color (SRM/EBC), volumes & water balance, mash temperatures, water chemistry & pH, yeast pitching rates, carbonation, dilution, packaging/cost, BeerXML import/export, hop aging, style checking (BJCP-based), brew-day simulation, fermentation simulation, mead nutrient planning (TOSNA), kombucha, caffeine, and pasteurization.

**Live tools** using this library (Spanish UI, English API): <https://www.solarpunkbrewing.com/brew/tools>

---

## Install

```sh
npm install @solarpunk/brew-core
```

Requires Node.js ≥ 20 or a modern bundler. The package ships ESM + `.d.ts` declarations.

---

## Quick usage

```ts
import {
  estimateOg,
  ibuTinseth,
  strikeTemp,
  waterBalance,
  FERMENTABLES,
  EQUIPMENT_PROFILES,
} from '@solarpunk/brew-core';

// Original gravity — 4.5 kg pale ale malt, 20 L batch, 72% efficiency
const pale = { ...FERMENTABLES.find((f) => f.id === 'pale-ale')!, amountKg: 4.5 };
const og = estimateOg([pale], 20, 0.72);
// → ~1.050

// Bitterness (IBU) — Tinseth
const ibu = ibuTinseth(
  [{ name: 'Cascade', alphaPct: 6.4, amountG: 28, timeMin: 60, use: 'boil', form: 'pellet' }],
  1.05,  // average boil gravity
  19,    // post-boil volume (L)
);
// → ~21.8 IBU

// Strike water temperature — 3 L/kg, grain at 20 °C, rest at 66 °C
const strike = strikeTemp(3.0, 20, 66);
// → ~72.5 °C

// Water volume balance — back-calculated from fermenter to kettle
const volumes = waterBalance({
  grainKg: 3,
  batchVolumeL: 12,
  boilMin: 60,
  equipment: EQUIPMENT_PROFILES[0],
  method: 'biab-full',
});
```

---

## Internal units

All functions use SI/metric internally:

| Quantity | Unit |
|---|---|
| Volume | litres (L) |
| Temperature | °C |
| Gravity | specific gravity (SG, e.g. 1.050) |
| Color | EBC (use `ebcToSrm` / `srmToEbc` to convert) |
| Efficiency / attenuation | decimal fraction (0.72, not 72%) |
| Alpha acids | mass-% (6.4, not 0.064) |

Imperial converters live in the `units` module and are for UI use only.

---

## Modules

| Module | What it does | Key sources |
|---|---|---|
| `units` | SG↔°Plato (ASBC polynomial), Brix↔SG (WCF 1.04), hydrometer temperature correction, refractometer FG | ASBC; S. Terrill (2011) |
| `gravity` | OG (ppg·8.3454·kg/L·efficiency), FG, ABV (simple + Balling), apparent/real attenuation, calories, inverse grist | J. Palmer, *How To Brew*; M. Hall, *Zymurgy* (1995) |
| `bitterness` | IBU Tinseth & Rager, whirlpool/hop-stand temperature factor (Arrhenius), BU:GU | G. Tinseth (1997); J. Rager (1990); Malowicki & Shellhammer (2005) |
| `color` | MCU, SRM Morey, EBC, Lovibond, approximate hex color | D. Morey; R. Daniels, *Designing Great Beers* |
| `volumes` | Full water-volume balance back-calculated from fermenter in cold-equivalent litres (20 °C): total water = fermenter + dead-space + trub + hop absorption + evaporation + mash dead-space + grain absorption | J. Palmer, *How To Brew* |
| `mash` | Strike temperature, step infusions, decoction fraction, multi-step mash plan | Palmer, *How To Brew*, ch. 16 |
| `water` | Ion ppm from salt additions, residual alkalinity (Kolbach), SO₄:Cl ratio, lactic/phosphoric acid, estimated mash pH (±0.15) | Kolbach (1953); Palmer & Kaminski, *Water* (2013); K. Troester (braukaiser.com) |
| `yeast` | Pitch rate (M/mL/°P), liquid viability (−0.7%/day), dry cell count, starter growth, packs needed | White & Zainasheff, *Yeast* (2010); Mr Malty; Troester (braukaiser.com) |
| `carbonation` | Residual CO₂ (T limited to 34 °C), priming sugar (dextrose monohydrate / sucrose), keg pressure (psi/bar), style ranges | ASBC/Zahm & Nagel tables; Palmer |
| `styles` | ~27 styles with numeric ranges and `checkRecipeAgainstStyle` | BJCP 2021 |
| `style-catalog` | Extended catalog of styles for the recipe generator | BJCP 2021 |
| `style-recipes` | Auto-generate a recipe skeleton for any catalog style | — |
| `data` | Reference fermentables (~32), hops (~30, incl. Argentine varieties), yeasts (21), water profiles, equipment profiles | Manufacturer/maltster/grower typical values |
| `mead` | TOSNA nutrient planning (Fermaid-O + Fermaid-K), YAN requirements | TOSNA 2.0 (Tailored Organic Staggered Nutrient Additions) |
| `kombucha` | SCOBY health, sugar balance, pH guidance | — |
| `caffeine` | Stock-solution dosing for caffeinated beers | — |
| `pasteurization` | PU (pasteurization unit) calculation for tunnel pasteurization | — |
| `beerxml` | Import/export BeerXML 1.0 (hops, fermentables, yeasts, mash steps, whirlpool, dry-hop) | BeerXML 1.0 spec |
| `dilution` | Dilute-to-target gravity | — |
| `efficiency` | Brewhouse efficiency from measured OG | — |
| `extract` | Extract accounting | — |
| `packaging` | Speise/gyle calculations for bottle carbonation | — |
| `hopAging` | Hop alpha-acid degradation estimate | Garetz (1994) |
| `scaling` | Scale recipe volumes | — |
| `cost` | Batch cost breakdown by category | — |
| `simulation` | Minute-by-minute brew-day simulator (heat curves, boil, whirlpool) + fermentation simulator (gravity, temperature, pH) | Physical models; see `src/simulation/README.md` |
| `system` | Multi-vessel / multi-fermenter production system: archetypes, volume plans, throughput simulation | — |

---

## Caveats

- Ingredient data are **typical** values. Always prefer the certificate of analysis (malt color/extract, hop alpha acids, yeast datasheet) for your actual lot.
- Mash pH is an **estimate** (±0.1–0.2 pH). Always measure a cooled sample.
- Equipment loss values marked `verified: false` are design estimates — calibrate against real measurements.

---

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## License

MIT © SolarPunk Brewing contributors
