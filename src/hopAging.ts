/**
 * Hop alpha-acid aging and simple substitution.
 */
import type { HopVariety } from './data.js';

export type HopStorage = 'open' | 'sealed' | 'vacuum';

/**
 * Storage factors in the spirit of M. Garetz, "Using Hops" (1994): oxygen exposure slows or
 * speeds degradation. Approximate values: open bag 1.0, sealed (air inside) 0.75, vacuum/inert 0.5.
 */
export const HOP_STORAGE_FACTOR: Record<HopStorage, number> = { open: 1, sealed: 0.75, vacuum: 0.5 };

/** Degradation rate doubles every 15 °C (simplified Q₁₀ ≈ 1.6). Reference temperature 20 °C. */
export const HOP_AGING_DOUBLING_C = 15;

export interface HopAgingInput {
  alphaPct: number;
  ageDays: number;
  storageTempC: number;
  /**
   * Stability: percent of alpha acids lost after 6 months at 20 °C in an open bag (variety data, typ. 10–60%).
   * An HSI-like measure; higher = less stable.
   */
  lossPct6Months: number;
  storage: HopStorage;
}

/**
 * First-order decay A = A₀·e^(−k·TF·SF·days), with k = ln(100/(100 − loss₆))/182.5,
 * TF = 2^((T − 20)/15) and SF from {@link HOP_STORAGE_FACTOR}.
 * Simplified from Garetz's model; treat as an estimate and prefer lab values when available.
 */
export function agedAlpha(input: HopAgingInput): { alphaPct: number; remainingFraction: number } {
  const loss = Math.min(99, Math.max(0, input.lossPct6Months));
  const k = Math.log(100 / (100 - loss)) / 182.5;
  const tf = Math.pow(2, (input.storageTempC - 20) / HOP_AGING_DOUBLING_C);
  const remainingFraction = Math.exp(-k * tf * HOP_STORAGE_FACTOR[input.storage] * Math.max(0, input.ageDays));
  return { alphaPct: input.alphaPct * remainingFraction, remainingFraction };
}

/** Grams of a substitute with `newAlphaPct` giving the same alpha-acid mass (same IBU): g·α₁/α₂. */
export function substituteAmount(amountG: number, oldAlphaPct: number, newAlphaPct: number): number {
  if (newAlphaPct <= 0) throw new Error('newAlphaPct must be > 0');
  return (amountG * oldAlphaPct) / newAlphaPct;
}

export interface HopSubstitute {
  hop: HopVariety;
  /** 0–1: aroma tag overlap (Jaccard) weighted 70%, purpose 15%, alpha closeness 15%. */
  score: number;
  sharedAroma: string[];
}

/** Ranks hops by aroma-tag similarity to `target` (excluding itself). */
export function hopSubstitutes(target: HopVariety, catalog: readonly HopVariety[], limit = 5): HopSubstitute[] {
  const mid = (h: HopVariety) => (h.alphaMin + h.alphaMax) / 2;
  const tags = new Set(target.aroma);
  return catalog
    .filter((h) => h.id !== target.id)
    .map((h) => {
      const shared = h.aroma.filter((a) => tags.has(a));
      const union = new Set([...target.aroma, ...h.aroma]).size;
      const jaccard = union ? shared.length / union : 0;
      const purpose = h.purpose === target.purpose ? 1 : h.purpose === 'dual' || target.purpose === 'dual' ? 0.5 : 0;
      const alpha = 1 - Math.min(1, Math.abs(mid(h) - mid(target)) / Math.max(mid(target), 1));
      return { hop: h, score: 0.7 * jaccard + 0.15 * purpose + 0.15 * alpha, sharedAroma: shared };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
