/**
 * Measured efficiency, gravity correction and equipment calibration from brew-day readings.
 *
 * Efficiencies are fractions (0.72 = 72%). Volumes are liters measured cold (≈20 °C) unless a
 * function says otherwise; hot readings can be converted with {@link coldVolume}.
 */
import { PPG_TO_PKL, potentialPpg, type Fermentable } from './gravity.js';
import { DEFAULT_COOLING_SHRINKAGE_PCT } from './volumes.js';

/** Maximum laboratory extract of the grist, in points·L (Σ ppg·8.3454·kg). */
export function potentialPointsL(fermentables: readonly Fermentable[], which: 'mashed' | 'unmashed' | 'all' = 'all'): number {
  return fermentables
    .filter((f) => (which === 'all' ? true : which === 'mashed' ? f.mashed : !f.mashed))
    .reduce((s, f) => s + potentialPpg(f) * PPG_TO_PKL * f.amountKg, 0);
}

/** Measured points·L of a wort: (SG − 1)·1000·V. */
export const measuredPointsL = (sg: number, volumeL: number): number => (sg - 1) * 1000 * volumeL;

/** Converts a hot volume reading to its cold (20 °C) equivalent: V·(1 − shrink%). */
export function coldVolume(hotL: number, shrinkagePct = DEFAULT_COOLING_SHRINKAGE_PCT): number {
  return hotL * (1 - shrinkagePct / 100);
}

/**
 * Mash (pre-boil) efficiency: share of the mashed grist's potential that reached the kettle.
 * η_mash = (SG_pre − 1)·1000·V_pre / Σ_mashed ppg·8.3454·kg. Assumes unmashed sugars/extract are
 * added later in the boil (they are excluded from both sides).
 */
export function mashEfficiency(fermentables: readonly Fermentable[], preBoilSg: number, preBoilVolumeL: number): number {
  const potential = potentialPointsL(fermentables, 'mashed');
  if (potential <= 0) return 0;
  return measuredPointsL(preBoilSg, preBoilVolumeL) / potential;
}

/**
 * Brewhouse efficiency (into fermenter): η = (measured points·L − unmashed points·L) / mashed potential.
 * Without `postBoilColdL`, unmashed items are counted at 100% in the fermenter volume (the
 * convention of `estimateOg` without `postBoilColdL`). With `postBoilColdL`, unmashed items are
 * dissolved in the post-boil kettle volume and only the share that reaches the fermenter counts:
 * unmashed points·L · intoFermenterL / postBoilColdL — consistent with
 * `estimateOg(…, { postBoilColdL })`, so the result can be typed back into the recipe tool.
 */
export function brewhouseEfficiency(
  fermentables: readonly Fermentable[],
  og: number,
  intoFermenterL: number,
  postBoilColdL?: number,
): number {
  const potential = potentialPointsL(fermentables, 'mashed');
  if (potential <= 0) return 0;
  const share = postBoilColdL !== undefined && postBoilColdL > 0 ? intoFermenterL / postBoilColdL : 1;
  const unmashed = potentialPointsL(fermentables, 'unmashed') * share;
  return Math.max(0, measuredPointsL(og, intoFermenterL) - unmashed) / potential;
}

export interface GravityCorrection {
  /** Points·L missing (> 0) or in excess (< 0) vs. the target. */
  deltaPointsL: number;
  /** Dry malt extract to add to reach the target (0 when over target), kg. */
  dmeKg: number;
  /** Table sugar alternative, kg. */
  sucroseKg: number;
  /** Water to add when over target, L. */
  waterL: number;
}

/** Light DME and sucrose potentials used for corrections, ppg (see FERMENTABLES and SUCROSE_PPG). */
export const DME_PPG = 44;
export const SUCROSE_CORRECTION_PPG = 46;

/**
 * What to do when the measured gravity misses the target at a given volume: add DME/sugar
 * (kg = Δpoints·L / (ppg·8.3454)) or dilute with water (V₂ = V₁·pts₁/pts₂).
 */
export function pointsToTarget(currentSg: number, volumeL: number, targetSg: number): GravityCorrection {
  if (!(targetSg > 1)) throw new Error('targetSg must be > 1');
  const deltaPointsL = ((targetSg - currentSg) * 1000) * volumeL;
  if (deltaPointsL >= 0) {
    return {
      deltaPointsL,
      dmeKg: deltaPointsL / (DME_PPG * PPG_TO_PKL),
      sucroseKg: deltaPointsL / (SUCROSE_CORRECTION_PPG * PPG_TO_PKL),
      waterL: 0,
    };
  }
  const finalL = ((currentSg - 1) * volumeL) / (targetSg - 1);
  return { deltaPointsL, dmeKg: 0, sucroseKg: 0, waterL: finalL - volumeL };
}

export interface CalibrationInput {
  /** Total cold water put into the system, L. */
  waterInL: number;
  /** Grain mass mashed, kg. */
  grainKg: number;
  /** Cold-equivalent pre-boil volume, L. */
  preBoilL: number;
  /** Cold-equivalent post-boil volume (in the kettle, before transfer), L. */
  postBoilL: number;
  boilMin: number;
  /** Volume actually collected in the fermenter, L. */
  intoFermenterL: number;
  /** Liquid left in the mash tun that does not reach the kettle (0 for BIAB), L. */
  mashTunDeadspaceL?: number;
  /** Volume bottled/kegged; when given, fermenter loss is computed. */
  packagedL?: number;
}

export interface CalibrationResult {
  boilOffLPerHour: number;
  grainAbsorptionLPerKg: number;
  /** Everything left in the kettle after transfer (deadspace + trub + hop absorption), L. */
  kettleLossL: number;
  fermenterLossL?: number;
  warnings: string[];
}

/**
 * Suggests equipment-profile values from one measured brew day:
 * boil-off = (pre − post)/t; absorption = (water in − pre − mash-tun deadspace)/kg;
 * kettle loss = post − fermenter; fermenter loss = fermenter − packaged.
 */
export function calibrateEquipment(input: CalibrationInput): CalibrationResult {
  const warnings: string[] = [];
  const boilOffLPerHour = input.boilMin > 0 ? ((input.preBoilL - input.postBoilL) / input.boilMin) * 60 : 0;
  const absorbed = input.waterInL - input.preBoilL - (input.mashTunDeadspaceL ?? 0);
  const grainAbsorptionLPerKg = input.grainKg > 0 ? absorbed / input.grainKg : 0;
  const kettleLossL = input.postBoilL - input.intoFermenterL;
  const fermenterLossL = input.packagedL !== undefined ? input.intoFermenterL - input.packagedL : undefined;
  if (boilOffLPerHour < 0) warnings.push('El volumen post-hervor es mayor que el pre-hervor: revisá las mediciones.');
  if (grainAbsorptionLPerKg < 0.3 || grainAbsorptionLPerKg > 1.6) {
    warnings.push('Absorción del grano fuera de lo habitual (0,5–1,2 L/kg): revisá agua inicial y volumen pre-hervor.');
  }
  if (kettleLossL < 0) warnings.push('Pasó más mosto al fermentador que el medido post-hervor: revisá las mediciones.');
  return { boilOffLPerHour, grainAbsorptionLPerKg, kettleLossL, fermenterLossL, warnings };
}
