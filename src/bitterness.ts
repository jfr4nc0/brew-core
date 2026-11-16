/**
 * Hop bitterness (IBU) models.
 */

export type HopUse = 'boil' | 'whirlpool' | 'dryhop' | 'firstwort';

export interface Hop {
  name: string;
  /** Alpha acids in percent (6.4 = 6.4%). */
  alphaPct: number;
  amountG: number;
  /** Boil minutes; for whirlpool, minutes of hop stand. Ignored for dry hop. */
  timeMin: number;
  use: HopUse;
  form: 'pellet' | 'leaf';
  /** Average whirlpool/hop-stand temperature in °C (default 90 °C when use = whirlpool). */
  whirlpoolTempC?: number;
}

export interface IbuOptions {
  formula?: 'tinseth' | 'rager';
  /** Multiply pellet utilization by this factor (common practice: 1.10). Default 1 = no bonus. */
  pelletFactor?: number;
  /** Utilization multiplier applied to first-wort hops vs. their boil time (common rule of thumb: 1.10). */
  firstWortFactor?: number;
}

/** Default whirlpool temperature used when a whirlpool hop has no `whirlpoolTempC`. */
export const DEFAULT_WHIRLPOOL_TEMP_C = 90;

/**
 * Tinseth utilization (fraction) for a boil of `timeMin` at wort gravity `boilGravity`.
 * U = 1.65 · 0.000125^(G − 1) · (1 − e^(−0.04·t)) / 4.15.
 * Source: G. Tinseth, "Glenn's Hop Utilization Numbers" (realbeer.com/hops, 1997).
 */
export function tinsethUtilization(boilGravity: number, timeMin: number): number {
  const bigness = 1.65 * Math.pow(0.000125, boilGravity - 1);
  const time = (1 - Math.exp(-0.04 * timeMin)) / 4.15;
  return bigness * time;
}

/**
 * Rager utilization (fraction): U = (18.11 + 13.86·tanh((t − 31.32)/18.27)) / 100.
 * Gravity adjustment GA = max(0, (G − 1.050)/0.2) applied in the denominator of the IBU equation.
 * Source: J. Rager, "Calculating Hop Bitterness in Beer", Zymurgy special issue (1990).
 */
export function ragerUtilization(timeMin: number): number {
  return (18.11 + 13.86 * Math.tanh((timeMin - 31.32) / 18.27)) / 100;
}

/**
 * Relative alpha-acid isomerization rate at `tempC` vs. 100 °C (fraction 0–1).
 * Uses the Arrhenius rate constant from Malowicki & Shellhammer (2005):
 * k(T) = 7.9e11 · exp(−11858 / T[K]) min⁻¹ → factor = exp(−11858·(1/T − 1/373.15)).
 * Approximation: treats a hop stand as a boil of the same length scaled by this factor
 * (≈0.42 at 90 °C, ≈0.17 at 80 °C, ≈0.06 at 70 °C). Ignores cooling during the stand.
 * Source: M. Malowicki, T. Shellhammer, J. Agric. Food Chem. 53 (2005) 4434–4439.
 */
export function hopstandTemperatureFactor(tempC: number): number {
  const t = tempC + 273.15;
  return Math.min(1, Math.exp(-11858 * (1 / t - 1 / 373.15)));
}

/** IBU contributed by a single hop addition. Dry hops contribute 0 by convention. */
export function hopIbu(hop: Hop, boilGravity: number, volumeL: number, options: IbuOptions = {}): number {
  if (volumeL <= 0) throw new Error('volumeL must be > 0');
  if (hop.use === 'dryhop') return 0;
  const formula = options.formula ?? 'tinseth';
  let factor = hop.form === 'pellet' ? (options.pelletFactor ?? 1) : 1;
  if (hop.use === 'firstwort') factor *= options.firstWortFactor ?? 1.1;
  if (hop.use === 'whirlpool') factor *= hopstandTemperatureFactor(hop.whirlpoolTempC ?? DEFAULT_WHIRLPOOL_TEMP_C);
  const alpha = hop.alphaPct / 100;
  if (formula === 'rager') {
    const ga = boilGravity > 1.05 ? (boilGravity - 1.05) / 0.2 : 0;
    return (hop.amountG * ragerUtilization(hop.timeMin) * factor * alpha * 1000) / (volumeL * (1 + ga));
  }
  const mgPerL = (alpha * hop.amountG * 1000) / volumeL;
  return tinsethUtilization(boilGravity, hop.timeMin) * factor * mgPerL;
}

/**
 * Tinseth IBU for a hop schedule: IBU = Σ U_i · (AA_i · g_i · 1000 / V).
 * `boilGravity` is the average boil gravity ((pre-boil SG + post-boil SG) / 2) and `volumeL` the
 * **cold post-boil** kettle volume (into fermenter + kettle deadspace + trub + hop absorption,
 * i.e. `waterBalance(...).postBoilColdL`): iso-α-acids dissolve in all the wort, not only in what
 * reaches the fermenter. This matches `simulateBrewDay` within a few percent.
 */
export function ibuTinseth(hops: readonly Hop[], boilGravity: number, volumeL: number, options: Omit<IbuOptions, 'formula'> = {}): number {
  return hops.reduce((s, h) => s + hopIbu(h, boilGravity, volumeL, { ...options, formula: 'tinseth' }), 0);
}

/** Rager IBU for a hop schedule (see {@link ragerUtilization}). */
export function ibuRager(hops: readonly Hop[], boilGravity: number, volumeL: number, options: Omit<IbuOptions, 'formula'> = {}): number {
  return hops.reduce((s, h) => s + hopIbu(h, boilGravity, volumeL, { ...options, formula: 'rager' }), 0);
}

/** Total IBU with the chosen formula (default Tinseth). */
export function totalIbu(hops: readonly Hop[], boilGravity: number, volumeL: number, options: IbuOptions = {}): number {
  return hops.reduce((s, h) => s + hopIbu(h, boilGravity, volumeL, options), 0);
}

/** BU:GU ratio = IBU / ((OG − 1)·1000). */
export function buGuRatio(ibu: number, og: number): number {
  return ibu / ((og - 1) * 1000);
}
