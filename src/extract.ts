/**
 * Malt extract conversions and partial mash.
 *
 * Potentials come from the reference data (FERMENTABLES): light DME 1.044 (44 ppg) and light LME
 * 1.036 (36 ppg). LME carries ≈ 18–20% water, which is why it yields ~80% of DME per kilogram.
 */
import { PPG_TO_PKL, estimateOg, potentialPpg, type Fermentable } from './gravity.js';

export const LME_POTENTIAL_SG = 1.036;
export const DME_POTENTIAL_SG = 1.044;
/** Typical base malt potential (pale ale / pilsner), SG of 1 lb in 1 gal. */
export const BASE_MALT_POTENTIAL_SG = 1.037;

const ppg = (sg: number) => (sg - 1) * 1000;

/** kg of DME with the same extract as `lmeKg` of LME: kg·ppg_LME/ppg_DME. */
export function lmeToDme(lmeKg: number, lmeSg = LME_POTENTIAL_SG, dmeSg = DME_POTENTIAL_SG): number {
  return (lmeKg * ppg(lmeSg)) / ppg(dmeSg);
}

/** kg of LME with the same extract as `dmeKg` of DME. */
export function dmeToLme(dmeKg: number, dmeSg = DME_POTENTIAL_SG, lmeSg = LME_POTENTIAL_SG): number {
  return (dmeKg * ppg(dmeSg)) / ppg(lmeSg);
}

/**
 * kg of base malt that yields the same points as `extractKg` of extract at mash `efficiency`:
 * grain = extract·ppg_e / (ppg_g·η). Extract needs no mash, so its yield counts at 100%.
 */
export function extractToGrain(extractKg: number, efficiency: number, extractSg = DME_POTENTIAL_SG, grainSg = BASE_MALT_POTENTIAL_SG): number {
  if (efficiency <= 0) throw new Error('efficiency must be > 0');
  return (extractKg * ppg(extractSg)) / (ppg(grainSg) * efficiency);
}

/** kg of extract that replaces `grainKg` of base malt mashed at `efficiency` (inverse of {@link extractToGrain}). */
export function grainToExtract(grainKg: number, efficiency: number, extractSg = DME_POTENTIAL_SG, grainSg = BASE_MALT_POTENTIAL_SG): number {
  return (grainKg * ppg(grainSg) * efficiency) / ppg(extractSg);
}

export interface PartialMashResult {
  og: number;
  /** Points contributed by the mashed portion (SG points in the batch). */
  mashPoints: number;
  extractPoints: number;
  /** Share of the gravity coming from extract, percent. */
  extractSharePct: number;
}

/**
 * OG of a partial mash: mashed grains at `mashEfficiency` plus unmashed extracts/sugars at 100%,
 * all diluted in `volumeL`. Items keep their own `mashed` flag.
 */
export function partialMashOg(fermentables: readonly Fermentable[], volumeL: number, mashEfficiency: number): PartialMashResult {
  const og = estimateOg(fermentables, volumeL, mashEfficiency);
  const mashPoints = fermentables.filter((f) => f.mashed).reduce((s, f) => s + (potentialPpg(f) * PPG_TO_PKL * f.amountKg * mashEfficiency) / volumeL, 0);
  const total = (og - 1) * 1000;
  const extractPoints = total - mashPoints;
  return { og, mashPoints, extractPoints, extractSharePct: total > 0 ? (extractPoints / total) * 100 : 0 };
}
