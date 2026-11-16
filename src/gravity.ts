/**
 * Gravity, extract, attenuation and alcohol calculations.
 */
import { KG_PER_POUND, LITERS_PER_GALLON, sgToPlato } from './units.js';

/** Malt family; used by the mash pH estimator. */
export type MaltType = 'base' | 'crystal' | 'roast' | 'acidulated' | 'wheat' | 'adjunct' | 'sugar';

export interface Fermentable {
  name: string;
  kind: 'grain' | 'extract' | 'sugar' | 'adjunct';
  amountKg: number;
  /** Potential as SG of 1 lb in 1 US gal at 100% efficiency (e.g. 1.037 = 37 ppg). Takes precedence over extractPct. */
  potentialSg?: number;
  /** Fine-grind dry-basis extract percentage (e.g. 80 for 80%). Used when potentialSg is missing. */
  extractPct?: number;
  colorEbc: number;
  /** true when the ingredient goes through the mash (brewhouse efficiency applies). */
  mashed: boolean;
  /** Fraction (0–1) of the extract that a normal ale yeast can ferment. Informative; lactose/maltodextrin ≈ 0. */
  fermentability?: number;
  maltType?: MaltType;
}

/** Points per pound per gallon of pure sucrose (100% extract): 46.214. Source: Palmer, How To Brew, ch. 12. */
export const SUCROSE_PPG = 46.214;
/** Converts ppg (points·gal/lb) to points·L/kg: 1 ppg = 8.3454 pts·L/kg. */
export const PPG_TO_PKL = LITERS_PER_GALLON / KG_PER_POUND;

/** Potential of a fermentable in ppg (points per pound per gallon). */
export function potentialPpg(f: Pick<Fermentable, 'potentialSg' | 'extractPct'>): number {
  if (f.potentialSg !== undefined) return (f.potentialSg - 1) * 1000;
  if (f.extractPct !== undefined) return (f.extractPct / 100) * SUCROSE_PPG;
  throw new Error('Fermentable needs potentialSg or extractPct');
}

/**
 * Total gravity points contributed in `volumeL` of wort.
 * points = Σ ppg_i · 8.3454 · kg_i / L · (mashed ? efficiency : 1).
 * `efficiency` is brewhouse efficiency as a fraction (0.72 = 72%) and only applies to mashed items.
 * Source: Palmer, How To Brew, ch. 12 "Understanding the Mash" (extract potential and efficiency).
 */
export function gravityPoints(fermentables: readonly Fermentable[], volumeL: number, efficiency: number): number {
  if (volumeL <= 0) throw new Error('volumeL must be > 0');
  return fermentables.reduce((sum, f) => {
    const eff = f.mashed ? efficiency : 1;
    return sum + (potentialPpg(f) * PPG_TO_PKL * f.amountKg * eff) / volumeL;
  }, 0);
}

export interface OgOptions {
  /**
   * Cold post-boil kettle volume, L (into fermenter + kettle deadspace + trub + hop absorption, i.e.
   * `waterBalance(...).postBoilColdL`). When given, unmashed sugar/extract dissolves in this volume and shares
   * the kettle losses, as in `simulateBrewDay`. Mashed items are unchanged: brewhouse efficiency already
   * includes the losses. When omitted, unmashed items are assumed to reach the fermenter entirely (legacy).
   */
  postBoilColdL?: number;
}

/** Gravity points of one item in `volumeL`, with unmashed items diluted in `opts.postBoilColdL` when given. */
function itemPoints(f: Fermentable, volumeL: number, efficiency: number, opts?: OgOptions): number {
  const v = !f.mashed && opts?.postBoilColdL !== undefined && opts.postBoilColdL > 0 ? opts.postBoilColdL : volumeL;
  return gravityPoints([f], v, efficiency);
}

/**
 * Estimated original gravity: OG = 1 + points/1000 (see {@link gravityPoints}).
 * With `opts.postBoilColdL`, unmashed points are divided by that volume instead of `volumeL` (see {@link OgOptions}).
 */
export function estimateOg(fermentables: readonly Fermentable[], volumeL: number, efficiency: number, opts?: OgOptions): number {
  if (volumeL <= 0) throw new Error('volumeL must be > 0');
  return 1 + fermentables.reduce((s, f) => s + itemPoints(f, volumeL, efficiency, opts), 0) / 1000;
}

/** Estimated final gravity: FG = 1 + (OG − 1)·(1 − apparentAttenuation). Attenuation as fraction (0.78). */
export function estimateFg(og: number, apparentAttenuation: number): number {
  return 1 + (og - 1) * (1 - apparentAttenuation);
}

/**
 * Apparent fermentability (%) of the reference all-malt wort on which yeast lab attenuation is measured.
 * A wort with this fermentability attenuates exactly the yeast's nominal attenuation.
 */
export const REFERENCE_WORT_FERMENTABILITY_PCT = 80;

/**
 * Fermentability (%) of one ingredient's extract: mashed items take the mash value
 * (`mashFermentabilityPct`), unmashed items their own `fermentability` × 100
 * (default: extracts 65%, sugars/adjuncts 100%).
 */
function itemFermentabilityPct(f: Fermentable, mashFermentabilityPct: number): number {
  if (f.mashed) return mashFermentabilityPct;
  return (f.fermentability ?? (f.kind === 'extract' ? 0.65 : 1)) * 100;
}

/**
 * Fermentability (%) of the whole wort: gravity-point-weighted blend of the mash fermentability
 * (applied to mashed items) and each unmashed item's own `fermentability`
 * (lactose/maltodextrin 0, malt extract ≈ 0.65, sugars 1).
 * Same scale as `REFERENCE_WORT_FERMENTABILITY_PCT` and `simulateFermentation({ wortFermentabilityPct })`.
 * Pass `opts.volumeL` + `opts.postBoilColdL` to weight unmashed items as diluted in the kettle (see {@link OgOptions}).
 * `efficiency` (fraction) weights mashed points as in {@link gravityPoints}.
 * Returns `mashFermentabilityPct` when there are no gravity points.
 */
export function wortFermentability(
  fermentables: readonly Fermentable[],
  mashFermentabilityPct: number = REFERENCE_WORT_FERMENTABILITY_PCT,
  efficiency = 0.72,
  opts?: OgOptions & { volumeL?: number },
): number {
  // Only relative weights matter; volumeL (default 1) matters only together with postBoilColdL.
  const volumeL = opts?.volumeL ?? 1;
  let pts = 0;
  let weighted = 0;
  for (const f of fermentables) {
    const p = itemPoints(f, volumeL, efficiency, opts);
    pts += p;
    weighted += p * itemFermentabilityPct(f, mashFermentabilityPct);
  }
  return pts > 0 ? weighted / pts : mashFermentabilityPct;
}

/**
 * Final gravity that accounts for unfermentable sugars. Each ingredient attenuates
 * A_i = min(1, A · F_i / 80), F_i = its fermentability % (see {@link wortFermentability}), so
 * FG = 1 + Σ points_i·(1 − A_i) / 1000. With lactose (F = 0) this is
 * FG = 1 + (fermentablePts·(1 − A) + unfermentablePts)/1000. A = yeast apparent attenuation as fraction.
 * For an all-malt wort at the reference fermentability it equals {@link estimateFg}.
 * `opts.postBoilColdL`: same meaning as in {@link estimateOg}; pass the same value to both.
 */
export function estimateFgFromFermentables(
  fermentables: readonly Fermentable[],
  volumeL: number,
  efficiency: number,
  apparentAttenuation: number,
  mashFermentabilityPct: number = REFERENCE_WORT_FERMENTABILITY_PCT,
  opts?: OgOptions,
): number {
  const residual = fermentables.reduce((s, f) => {
    const att = Math.min(1, (apparentAttenuation * itemFermentabilityPct(f, mashFermentabilityPct)) / REFERENCE_WORT_FERMENTABILITY_PCT);
    return s + itemPoints(f, volumeL, efficiency, opts) * (1 - att);
  }, 0);
  return 1 + residual / 1000;
}

/** ABV % with the common homebrew formula ABV = (OG − FG) · 131.25. */
export function abvSimple(og: number, fg: number): number {
  return (og - fg) * 131.25;
}

/**
 * ABV % with the "alternate" formula, more accurate at high gravity:
 * ABV = 76.08 · (OG − FG) / (1.775 − OG) · (FG / 0.794).
 * Source: M. Hall, "Brew by the Numbers", Zymurgy (1995); popularised by Brewer's Friend.
 */
export function abvAlternate(og: number, fg: number): number {
  return ((76.08 * (og - fg)) / (1.775 - og)) * (fg / 0.794);
}

/** Apparent attenuation as fraction: (OG − FG)/(OG − 1). */
export function apparentAttenuation(og: number, fg: number): number {
  return (og - fg) / (og - 1);
}

/**
 * Real extract (°P) via Balling: RE = 0.1808·OE + 0.8192·AE.
 * Source: Balling; see also Hall (1995).
 */
export function realExtractPlato(og: number, fg: number): number {
  return 0.1808 * sgToPlato(og) + 0.8192 * sgToPlato(fg);
}

/** Real attenuation as fraction: (OE − RE)/OE, using {@link realExtractPlato}. */
export function realAttenuation(og: number, fg: number): number {
  const oe = sgToPlato(og);
  return (oe - realExtractPlato(og, fg)) / oe;
}

/**
 * Kilocalories per 330 mL serving.
 * kcal/12 US fl oz = (6.9·ABW + 4.0·(RE − 0.1)) · FG · 3.55, ABW = (OE − RE)/(2.0665 − 0.010665·OE);
 * scaled by 330/354.88.
 * Source: ASBC calorie method as summarised by Hall (1995).
 */
export function caloriesPer330ml(og: number, fg: number): number {
  const oe = sgToPlato(og);
  const re = realExtractPlato(og, fg);
  const abw = (oe - re) / (2.0665 - 0.010665 * oe);
  const per12oz = (6.9 * abw + 4.0 * (re - 0.1)) * fg * 3.55;
  return (per12oz * 330) / 354.882;
}

export interface GristShare {
  fermentable: Omit<Fermentable, 'amountKg'>;
  /** Share of the grist by mass, in percent. Shares are normalised to sum 100. */
  percent: number;
}

/**
 * Inverse of {@link estimateOg}: kg of each grist item required to reach `targetOg` in `volumeL`.
 * totalKg = (OG − 1)·1000·V / Σ(share_i · ppg_i · 8.3454 · eff_i).
 */
export function requiredGrainForOg(
  targetOg: number,
  volumeL: number,
  efficiency: number,
  grist: readonly GristShare[],
): Array<{ name: string; amountKg: number; percent: number }> {
  const totalPct = grist.reduce((s, g) => s + g.percent, 0);
  if (totalPct <= 0) throw new Error('grist percentages must sum to > 0');
  const pointsPerKgOfGrist = grist.reduce((s, g) => {
    const eff = g.fermentable.mashed ? efficiency : 1;
    return s + (g.percent / totalPct) * potentialPpg(g.fermentable) * PPG_TO_PKL * eff;
  }, 0);
  const totalKg = ((targetOg - 1) * 1000 * volumeL) / pointsPerKgOfGrist;
  return grist.map((g) => ({
    name: g.fermentable.name,
    percent: (g.percent / totalPct) * 100,
    amountKg: (totalKg * g.percent) / totalPct,
  }));
}

/** Gravity after diluting/concentrating: SG2 = 1 + (SG1 − 1)·V1/V2 (points conserved). */
export function gravityAtVolume(sg: number, fromVolumeL: number, toVolumeL: number): number {
  return 1 + ((sg - 1) * fromVolumeL) / toVolumeL;
}
