/**
 * Carbonation: residual CO2, priming sugar and keg pressure.
 */
import { cToF } from './units.js';

/** Upper temperature limit of the residual-CO2 fit, °C (≈ its minimum). */
export const RESIDUAL_CO2_MAX_TEMP_C = 34;

/**
 * Dissolved CO2 (volumes) remaining after fermentation at `tempC`
 * (use the highest temperature the beer reached after active fermentation):
 * vols = 3.0378 − 0.050062·T + 0.00026555·T², T in °F.
 * Source: fit to ASBC solubility data, as used by common priming calculators (e.g. Brewer's Friend, Northern Brewer).
 */
export function residualCo2(tempC: number): number {
  // The quadratic has its minimum near 34 °C (94 °F) and rises above it, which is unphysical:
  // clamp so warm (kveik/saison) fermentations do not get *more* residual CO2.
  const f = cToF(Math.min(tempC, RESIDUAL_CO2_MAX_TEMP_C));
  return 3.0378 - 0.050062 * f + 0.00026555 * f * f;
}

export type PrimingSugar = 'dextrose' | 'sucrose' | 'dme' | 'honey';

/**
 * Grams of sugar per liter per volume of CO2. One coherent, empirical set on the basis of
 * **dextrose monohydrate (corn sugar as sold)**:
 * - dextrose 4.0 g/L/vol — the classic 15.195 g/gal/vol corn-sugar formula used by common priming calculators;
 * - sucrose = 0.91 × dextrose (commonly cited ratio: table sugar needs ~9% less mass than corn sugar);
 * - DME ≈ sucrose / 0.68 (≈ 68% fermentable sugars); honey ≈ sucrose / 0.80 (≈ 80% sugars, ~18% water).
 * DME and honey are approximations — their composition varies. (Pure stoichiometry with 1.977 g CO2/L per
 * volume would give 4.45 for the monohydrate and 3.84 for sucrose; yeast diverts part of the sugar to
 * biomass, so the empirical set is used.)
 */
export const SUCROSE_PER_DEXTROSE = 0.91;
export const PRIMING_G_PER_L_PER_VOL: Record<PrimingSugar, number> = {
  dextrose: 4.0,
  sucrose: 4.0 * SUCROSE_PER_DEXTROSE,
  dme: (4.0 * SUCROSE_PER_DEXTROSE) / 0.68,
  honey: (4.0 * SUCROSE_PER_DEXTROSE) / 0.8,
};

/** Priming sugar in grams to reach `targetVols` in `volumeL` of beer whose residual CO2 is set by `beerTempC`. */
export function primingSugar(targetVols: number, beerTempC: number, volumeL: number, sugar: PrimingSugar = 'dextrose'): number {
  const needed = Math.max(0, targetVols - residualCo2(beerTempC));
  return needed * volumeL * PRIMING_G_PER_L_PER_VOL[sugar];
}

const PSI_TO_BAR = 0.0689475729;

/**
 * Regulator (gauge) pressure for forced carbonation at equilibrium:
 * P[psi] = −16.6999 − 0.0101059·T + 0.00116512·T² + 0.173354·T·V + 4.24267·V − 0.0684226·V², T in °F.
 * Source: regression of the classic carbonation chart (ASBC / Zahm & Nagel data). Negative results clamp to 0.
 */
export function kegPressure(targetVols: number, tempC: number): { psi: number; bar: number } {
  const t = cToF(tempC);
  const v = targetVols;
  const psi = Math.max(0, -16.6999 - 0.0101059 * t + 0.00116512 * t * t + 0.173354 * t * v + 4.24267 * v - 0.0684226 * v * v);
  return { psi, bar: psi * PSI_TO_BAR };
}

/** Typical carbonation ranges (volumes CO2) by style family. Source: Palmer, How To Brew, ch. 11 (typical values). */
export const CARBONATION_RANGES: ReadonlyArray<{ family: string; minVols: number; maxVols: number }> = [
  { family: 'British ales (cask-style)', minVols: 1.5, maxVols: 2.0 },
  { family: 'Porter, stout', minVols: 1.7, maxVols: 2.3 },
  { family: 'Belgian ales', minVols: 1.9, maxVols: 2.4 },
  { family: 'American ales and lagers', minVols: 2.2, maxVols: 2.7 },
  { family: 'European lagers', minVols: 2.4, maxVols: 2.6 },
  { family: 'Saison, Belgian tripel', minVols: 2.8, maxVols: 3.5 },
  { family: 'Fruit lambic, gueuze', minVols: 3.0, maxVols: 4.5 },
  { family: 'German wheat beer', minVols: 3.3, maxVols: 4.5 },
];
