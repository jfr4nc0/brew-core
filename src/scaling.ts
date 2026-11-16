/**
 * Recipe scaling by batch volume and/or brewhouse efficiency.
 */
import { totalIbu, type Hop, type IbuOptions } from './bitterness.js';
import type { Fermentable } from './gravity.js';

export interface ScaleInput {
  fermentables: readonly Fermentable[];
  hops: readonly Hop[];
  fromVolumeL: number;
  toVolumeL: number;
  /** Brewhouse efficiency of the original recipe, fraction. */
  fromEfficiency: number;
  /** Efficiency of the new system, fraction. Defaults to `fromEfficiency`. */
  toEfficiency?: number;
  /**
   * 'linear': hops scale with volume (same g/L).
   * 'keep-ibu': hops are re-solved so the IBU at the new conditions equals the original IBU.
   */
  hopMode?: 'linear' | 'keep-ibu';
  /** Average boil gravity of the original and new recipe (only used by 'keep-ibu'). Default 1.045. */
  fromBoilGravity?: number;
  toBoilGravity?: number;
  /** Volume over which IBU are computed (cold post-boil), original and new. Default: the batch volumes. */
  fromIbuVolumeL?: number;
  toIbuVolumeL?: number;
  ibuOptions?: IbuOptions;
}

export interface ScaleResult {
  fermentables: Fermentable[];
  hops: Hop[];
  volumeFactor: number;
  /** Multiplier applied to mashed items: volume factor × η_from/η_to. */
  mashedFactor: number;
  hopFactor: number;
  ibuBefore: number;
  ibuAfter: number;
}

/**
 * Mashed items: kg × (V₂/V₁)·(η₁/η₂) keep the OG; unmashed items: kg × V₂/V₁.
 * Hops: × V₂/V₁ (linear) or × IBU₁/IBU₂(unscaled) (keep-ibu; IBU is linear in hop mass).
 */
export function scaleRecipe(input: ScaleInput): ScaleResult {
  if (input.fromVolumeL <= 0 || input.toVolumeL <= 0) throw new Error('volumes must be > 0');
  const toEff = input.toEfficiency ?? input.fromEfficiency;
  if (toEff <= 0) throw new Error('efficiency must be > 0');
  const volumeFactor = input.toVolumeL / input.fromVolumeL;
  const mashedFactor = volumeFactor * (input.fromEfficiency / toEff);
  const fermentables = input.fermentables.map((f) => ({ ...f, amountKg: f.amountKg * (f.mashed ? mashedFactor : volumeFactor) }));

  const fromG = input.fromBoilGravity ?? 1.045;
  const toG = input.toBoilGravity ?? fromG;
  const fromV = input.fromIbuVolumeL ?? input.fromVolumeL;
  const toV = input.toIbuVolumeL ?? input.toVolumeL;
  const ibuBefore = totalIbu(input.hops, fromG, fromV, input.ibuOptions);
  let hopFactor = volumeFactor;
  if (input.hopMode === 'keep-ibu') {
    const unscaled = totalIbu(input.hops, toG, toV, input.ibuOptions);
    hopFactor = unscaled > 0 ? ibuBefore / unscaled : volumeFactor;
  }
  const hops = input.hops.map((h) => ({ ...h, amountG: h.amountG * hopFactor }));
  const ibuAfter = totalIbu(hops, toG, toV, input.ibuOptions);
  return { fermentables, hops, volumeFactor, mashedFactor, hopFactor, ibuBefore, ibuAfter };
}
