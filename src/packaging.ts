/**
 * Packaging: bottle counts, forced-carbonation tables, krausening (speise) and draft line balancing.
 */
import { PRIMING_G_PER_L_PER_VOL, kegPressure, residualCo2 } from './carbonation.js';
import { sgToPlato } from './units.js';

/** Common bottle and can sizes, mL. */
export const BOTTLE_SIZES_ML: readonly number[] = [330, 355, 473, 500, 750, 1000];

export interface BottleCount {
  sizeMl: number;
  full: number;
  /** Beer left after filling `full` containers, mL. */
  leftoverMl: number;
}

/** Full containers of `sizeMl` from `volumeL` of beer (minus `lossL` left in the bucket) and the leftover. */
export function bottleCount(volumeL: number, sizeMl: number, lossL = 0): BottleCount {
  if (sizeMl <= 0) throw new Error('sizeMl must be > 0');
  const ml = Math.max(0, (volumeL - lossL) * 1000);
  const full = Math.floor(ml / sizeMl + 1e-9);
  return { sizeMl, full, leftoverMl: Math.max(0, ml - full * sizeMl) };
}

/** {@link bottleCount} for every size in `sizesMl` (default {@link BOTTLE_SIZES_ML}). */
export function bottleCounts(volumeL: number, sizesMl: readonly number[] = BOTTLE_SIZES_ML, lossL = 0): BottleCount[] {
  return sizesMl.map((s) => bottleCount(volumeL, s, lossL));
}

export interface CarbTableCell {
  vols: number;
  psi: number;
  bar: number;
}

/** Forced-carbonation chart: one row per temperature with regulator pressure for each target volume (see `kegPressure`). */
export function forceCarbTable(tempsC: readonly number[], vols: readonly number[]): Array<{ tempC: number; cells: CarbTableCell[] }> {
  return tempsC.map((tempC) => ({
    tempC,
    cells: vols.map((v) => ({ vols: v, ...kegPressure(v, tempC) })),
  }));
}

/**
 * Fermentable extract per liter between two gravities, g/L (real extract consumed):
 * E = 0.8192·(°P₁ − °P₂)·10·SG₁. The 0.8192 factor converts apparent to real extract
 * (Balling: RE = 0.1808·OE + 0.8192·AE ⇒ OE − RE = 0.8192·(OE − AE)).
 */
export function fermentableExtractGPerL(fromSg: number, toSg: number): number {
  return Math.max(0, 0.8192 * (sgToPlato(fromSg) - sgToPlato(toSg)) * 10 * fromSg);
}

export interface KrausenInput {
  /** Gravity of the speise/gyle (unfermented wort, usually the batch OG). */
  gyleSg: number;
  /** Expected final gravity of the beer (and the gyle once fermented). */
  fg: number;
  /** Current gravity of the beer; above `fg` its remaining sugar also produces CO2. Defaults to `fg`. */
  beerSg?: number;
  beerVolumeL: number;
  targetVols: number;
  /** Highest temperature after fermentation, °C (sets residual CO2). */
  beerTempC: number;
}

export interface KrausenResult {
  speiseL: number;
  /** Sucrose-equivalent fermentable extract needed per liter of final beer, g/L. */
  neededGPerL: number;
  /** Fermentable extract available per liter of speise, g/L. */
  gyleExtractGPerL: number;
  /** Fermentable extract still in the beer, g/L. */
  beerExtractGPerL: number;
}

/**
 * Speise (gyle) volume for bottle/keg conditioning. Fermentable extract is treated as
 * sucrose-equivalent (°P is %w/w sucrose) and compared with the sucrose priming rate
 * (`PRIMING_G_PER_L_PER_VOL.sucrose`). Mixing balance: V_b·b + S·g = (V_b + S)·N ⇒ S = V_b·(N − b)/(g − N).
 */
export function krausenVolume(input: KrausenInput): KrausenResult {
  const needVols = Math.max(0, input.targetVols - residualCo2(input.beerTempC));
  const neededGPerL = needVols * PRIMING_G_PER_L_PER_VOL.sucrose;
  const gyleExtractGPerL = fermentableExtractGPerL(input.gyleSg, input.fg);
  const beerExtractGPerL = fermentableExtractGPerL(input.beerSg ?? input.fg, input.fg);
  let speiseL = 0;
  if (beerExtractGPerL < neededGPerL) {
    speiseL = gyleExtractGPerL > neededGPerL ? (input.beerVolumeL * (neededGPerL - beerExtractGPerL)) / (gyleExtractGPerL - neededGPerL) : Infinity;
  }
  return { speiseL, neededGPerL, gyleExtractGPerL, beerExtractGPerL };
}

/**
 * Typical resistance of vinyl beer line, psi per meter. Commonly quoted figures are ≈ 2.2–3 psi/ft
 * for 3/16" ID and ≈ 0.7–0.85 psi/ft for 1/4" ID; we use 2.2 and 0.85 psi/ft (×3.2808 per m).
 * Real resistance varies by brand, temperature and age: trim long and cut back.
 */
export const LINE_RESISTANCE_PSI_PER_M: Record<'3/16' | '1/4', number> = {
  '3/16': 2.2 * 3.28084,
  '1/4': 0.85 * 3.28084,
};
/** Hydrostatic loss of beer per meter of rise, psi (≈0.5 psi/ft rule of thumb). */
export const RISE_PSI_PER_M = 0.5 * 3.28084;
/** Pressure left at the faucet for a calm pour, psi (rule of thumb 1–2). */
export const DEFAULT_FAUCET_PSI = 1;

export interface DrawLineInput {
  kegPsi: number;
  /** Height from keg middle to faucet, m (negative if the faucet is lower). */
  riseM: number;
  lineId: '3/16' | '1/4';
  /** Overrides the resistance table, psi/m. */
  resistancePsiPerM?: number;
  faucetPsi?: number;
}

/** Line length that balances the system: L = (P_keg − rise·0.5 psi/ft − P_faucet) / R. */
export function drawLineLength(input: DrawLineInput): { lengthM: number; resistancePsiPerM: number; risePsi: number } {
  const r = input.resistancePsiPerM ?? LINE_RESISTANCE_PSI_PER_M[input.lineId];
  const risePsi = input.riseM * RISE_PSI_PER_M;
  const lengthM = Math.max(0, (input.kegPsi - risePsi - (input.faucetPsi ?? DEFAULT_FAUCET_PSI)) / r);
  return { lengthM, resistancePsiPerM: r, risePsi };
}
