/**
 * Dilution, concentration, blending and boil-off.
 *
 * All functions conserve gravity points: points·L = (SG − 1)·1000·V stays constant when only
 * water enters or leaves. Volumes in liters, gravities as SG, rates in L/h.
 */

const points = (sg: number): number => (sg - 1) * 1000;

export interface DilutionResult {
  /** Volume at which the wort reaches the target gravity, L. */
  finalVolumeL: number;
  /** Water to add (≥ 0), L. 0 when the target is above the current gravity. */
  waterToAddL: number;
  /** Water to evaporate (≥ 0), L. 0 when the target is below the current gravity. */
  boilOffL: number;
}

/**
 * Volume change needed to bring `volumeL` of wort at `sg` to `targetSg`:
 * V₂ = V₁·(SG₁ − 1)/(SG₂ − 1). Positive difference = water to add, negative = water to boil off.
 */
export function dilutionToTarget(sg: number, volumeL: number, targetSg: number): DilutionResult {
  if (targetSg <= 1) throw new Error('targetSg must be > 1');
  if (sg <= 1) throw new Error('sg must be > 1');
  if (volumeL <= 0) throw new Error('volumeL must be > 0');
  const finalVolumeL = (points(sg) * volumeL) / points(targetSg);
  const delta = finalVolumeL - volumeL;
  return { finalVolumeL, waterToAddL: Math.max(0, delta), boilOffL: Math.max(0, -delta) };
}

/** Gravity after adding `addedL` of liquid at `addedSg` (default water, 1.000) to `volumeL` at `sg`. */
export function topUpGravity(sg: number, volumeL: number, addedL: number, addedSg = 1): number {
  const total = volumeL + addedL;
  if (total <= 0) throw new Error('total volume must be > 0');
  return 1 + (points(sg) * volumeL + points(addedSg) * addedL) / total / 1000;
}

export interface WortPortion {
  sg: number;
  volumeL: number;
}

/** Blend of two (or more) worts: volume-weighted average of points. */
export function blendWorts(...portions: WortPortion[]): WortPortion {
  const volumeL = portions.reduce((s, p) => s + p.volumeL, 0);
  if (volumeL <= 0) throw new Error('blend volume must be > 0');
  const pts = portions.reduce((s, p) => s + points(p.sg) * p.volumeL, 0);
  return { sg: 1 + pts / volumeL / 1000, volumeL };
}

/**
 * Volumes of two worts (`sgA` < target < `sgB`, any order) that blend to `targetSg` in `totalL`
 * (lever rule / Pearson square): V_A = total·(B − T)/(B − A). Returns null when the target is
 * not between both gravities.
 */
export function blendVolumesForTarget(sgA: number, sgB: number, targetSg: number, totalL: number): { volumeAL: number; volumeBL: number } | null {
  const lo = Math.min(sgA, sgB);
  const hi = Math.max(sgA, sgB);
  if (targetSg < lo || targetSg > hi || hi === lo) return null;
  const volumeAL = (totalL * (sgB - targetSg)) / (sgB - sgA);
  return { volumeAL, volumeBL: totalL - volumeAL };
}

/** Minutes of boiling needed to go from `fromL` to `toL` at `boilOffLPerHour`. 0 if no reduction is needed. */
export function boilTimeForVolume(fromL: number, toL: number, boilOffLPerHour: number): number {
  if (boilOffLPerHour <= 0) throw new Error('boilOffLPerHour must be > 0');
  return Math.max(0, ((fromL - toL) / boilOffLPerHour) * 60);
}

/** Gravity after boiling `minutes` at `boilOffLPerHour` (points conserved). */
export function gravityAfterBoil(sg: number, volumeL: number, minutes: number, boilOffLPerHour: number): { sg: number; volumeL: number } {
  const finalL = volumeL - (boilOffLPerHour * minutes) / 60;
  if (finalL <= 0) throw new Error('boil would evaporate the whole volume');
  return { sg: 1 + (points(sg) * volumeL) / finalL / 1000, volumeL: finalL };
}
