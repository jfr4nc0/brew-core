/**
 * Kombucha: a coarse time-step model of a SCOBY fermentation (F1, open vessel) and an optional
 * bottle conditioning (F2, closed), with pH from an acid–base charge balance.
 *
 * This is a documented HEURISTIC, not a validated kinetic model: real kombucha depends on the
 * culture, tea, oxygen transfer and much more. Use it to compare scenarios and to know what to
 * measure (pH, alcohol, pressure); never as a measurement. For sale, validate with a lab.
 *
 * Pools are g/L: sucrose S, glucose+fructose G, ethanol E, acetic A, gluconic Gl, dissolved CO2.
 * Rates are per day at 25 °C, scaled by Q10 = 2 and switched off below ~12 °C:
 * - invertase           S → G       k_inv·S
 * - yeast               G → E + CO2 Vy·G/(Ky + G)   (0.46 g ethanol, 0.44 g CO2 per g sugar)
 * - acetic bacteria     E → A       Va·O·E/(Ka + E) (60/46 g acetic per g ethanol; aerobic, F1 only)
 * - gluconobacter-like  G → Gl      Vg·O·G/(Kg + G)
 * O = min(1, (open area cm² / volume L) / 50): narrow, tall vessels get less oxygen and keep more ethanol.
 */
import { RESIDUAL_CO2_MAX_TEMP_C, residualCo2 } from './carbonation.js';

/** Invertase first-order rate, 1/day at 25 °C. */
export const KOMBUCHA_K_INVERTASE = 0.15;
/**
 * Yeast maximum sugar uptake, g/L/day at 25 °C, and half-saturation, g/L. Tuned (from a first guess of 6)
 * so that the default 10-day F1 ends near 0.5 % ABV with ~40 g/L sugar left, as typical reports show.
 */
export const KOMBUCHA_YEAST_VMAX = 3;
export const KOMBUCHA_YEAST_KS = 10;
/**
 * Acetic bacteria maximum ethanol oxidation, g/L/day at 25 °C, and half-saturation, g/L. Tuned (from a first
 * guess of 3) so that a well-aerated default F1 ends with 5–7 g/L acetic acid and pH ≈ 2.9–3.1.
 */
export const KOMBUCHA_ACETIC_VMAX = 0.8;
export const KOMBUCHA_ACETIC_KS = 1;
/** Gluconic acid production maximum, g/L/day at 25 °C, and half-saturation, g/L. */
export const KOMBUCHA_GLUCONIC_VMAX = 0.5;
export const KOMBUCHA_GLUCONIC_KS = 20;
/** Open area per liter (cm²/L) at which oxygen stops limiting the acetic bacteria. */
export const KOMBUCHA_O2_REF_CM2_PER_L = 50;

export const KOMBUCHA_ETHANOL_YIELD = 0.46;
export const KOMBUCHA_CO2_YIELD = 0.44;
export const ACETIC_PER_ETHANOL = 60.05 / 46.07;
/** Ethanol density, g/mL: ABV % v/v = ethanol g/L ÷ 7.89. */
export const ETHANOL_G_PER_L_PER_ABV = 7.89;
/** One volume of CO2 ≈ 1.96 g/L. */
export const CO2_G_PER_L_PER_VOL = 1.96;

export const ACETIC_PKA = 4.76;
export const ACETIC_MOLAR_MASS = 60.05;
export const GLUCONIC_PKA = 3.86;
export const GLUCONIC_MOLAR_MASS = 196.16;

/** Common food-safety guideline for kombucha: acidify to pH ≤ 4.6 at inoculation, ≤ 4.2 within days. */
export const KOMBUCHA_START_PH_MAX = 4.6;
export const KOMBUCHA_SAFE_PH = 4.2;

export interface KombuchaInput {
  volumeL: number;
  /** Sucrose in the sweet tea, g/L (before adding the starter). Default 70. */
  sucroseGPerL?: number;
  /** Mature kombucha added, % of the final volume. Default 15. */
  starterPct?: number;
  /** Acetic acid in the starter, g/L. Default 5. */
  starterAceticGPerL?: number;
  /** Alkalinity / buffer of water + tea, mEq/L. Default 3. */
  bufferMeqPerL?: number;
  /** F1 temperature, °C. Default 24. */
  tempC?: number;
  /** F1 length, days. Default 10. */
  f1Days?: number;
  /** Open area of the F1 vessel, cm². Default: a 18 cm wide mouth. */
  surfaceCm2?: number;
  /** F2 (closed bottle) length, days. 0 skips F2. Default 3. */
  f2Days?: number;
  /** Sugar (or fruit sugar) added at bottling, g/L. Default 8. */
  f2SugarGPerL?: number;
  /** F2 temperature, °C. Default: same as F1. */
  f2TempC?: number;
}

export type KombuchaPhase = 'f1' | 'f2';

export interface KombuchaPoint {
  tHours: number;
  phase: KombuchaPhase;
  pH: number;
  abv: number;
  /** Sucrose + glucose/fructose, g/L. */
  sugarGPerL: number;
  aceticGPerL: number;
  co2Vols: number;
}

export interface KombuchaSummary {
  startPH: number;
  finalPH: number;
  /** Final ABV, % v/v. */
  abv: number;
  /** Highest ABV reached at any time, % v/v. */
  maxAbv: number;
  aceticGPerL: number;
  gluconicGPerL: number;
  residualSugarGPerL: number;
  /** Dissolved CO2 at the end (after F2 when there is one), volumes. */
  co2Vols: number;
  /** Hours from inoculation until pH ≤ 4.2; null if it never gets there. */
  hoursToSafePH: number | null;
  /** Oxygen factor used in F1 (0–1). */
  oxygenFactor: number;
}

export interface KombuchaResult {
  series: KombuchaPoint[];
  summary: KombuchaSummary;
  warnings: string[];
}

const fin = (v: number | undefined, fallback: number, lo: number, hi: number): number =>
  v === undefined || !Number.isFinite(v) ? fallback : Math.min(hi, Math.max(lo, v));

/** Biological activity relative to 25 °C: Q10 = 2, ramping from 0 at 12 °C to full at 16 °C. */
export function kombuchaTempFactor(tempC: number): number {
  if (!Number.isFinite(tempC) || tempC <= 12) return 0;
  const ramp = Math.min(1, (tempC - 12) / 4);
  return ramp * Math.pow(2, (Math.min(tempC, 40) - 25) / 10);
}

/** Oxygen factor from open area (cm²) and volume (L). */
export function kombuchaOxygenFactor(surfaceCm2: number, volumeL: number): number {
  if (!(volumeL > 0) || !(surfaceCm2 > 0)) return 0;
  return Math.min(1, surfaceCm2 / volumeL / KOMBUCHA_O2_REF_CM2_PER_L);
}

/**
 * pH from a charge balance solved by bisection on [H+]:
 * [H+] + Cb = Kw/[H+] + Σ Ci·Ka_i/(Ka_i + [H+]), with acetic (pKa 4.76) and gluconic (pKa 3.86) acids
 * and Cb = buffer as strong-base equivalents (mEq/L). Ideal solution, no activity corrections.
 */
export function kombuchaPH(aceticGPerL: number, gluconicGPerL = 0, bufferMeqPerL = 0): number {
  const ca = Math.max(0, aceticGPerL || 0) / ACETIC_MOLAR_MASS;
  const cg = Math.max(0, gluconicGPerL || 0) / GLUCONIC_MOLAR_MASS;
  const cb = Math.max(0, bufferMeqPerL || 0) / 1000;
  const kaA = Math.pow(10, -ACETIC_PKA);
  const kaG = Math.pow(10, -GLUCONIC_PKA);
  const kw = 1e-14;
  // f(pH) = positive charge − negative charge; decreasing in pH.
  const f = (pH: number) => {
    const h = Math.pow(10, -pH);
    return h + cb - kw / h - (ca * kaA) / (kaA + h) - (cg * kaG) / (kaG + h);
  };
  let lo = 0;
  let hi = 14;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const STEP_H = 1;
const OUTPUT_EVERY_H = 3;

/** Simulates F1 (open) and F2 (closed) hour by hour. Inputs are sanitized (finite, clamped). */
export function simulateKombucha(input: KombuchaInput): KombuchaResult {
  const volumeL = fin(input.volumeL, 4, 0.1, 100000);
  const sucrose = fin(input.sucroseGPerL, 70, 0, 300);
  const starterPct = fin(input.starterPct, 15, 0, 100);
  const starterAcetic = fin(input.starterAceticGPerL, 5, 0, 50);
  const buffer = fin(input.bufferMeqPerL, 3, 0, 50);
  const tempC = fin(input.tempC, 24, 0, 40);
  const f1Days = fin(input.f1Days, 10, 0, 60);
  const defaultArea = Math.PI * 9 * 9;
  const surfaceCm2 = fin(input.surfaceCm2, defaultArea, 0, 1e9);
  const f2Days = fin(input.f2Days, 3, 0, 30);
  const f2Sugar = fin(input.f2SugarGPerL, 8, 0, 100);
  const f2TempC = fin(input.f2TempC, tempC, 0, 40);

  const p = starterPct / 100;
  let S = sucrose * (1 - p);
  let G = 0;
  let E = 0;
  let A = p * starterAcetic;
  let Gl = 0;
  const co2Sat = (t: number) => residualCo2(Math.min(t, RESIDUAL_CO2_MAX_TEMP_C)) * CO2_G_PER_L_PER_VOL;
  let C = co2Sat(tempC);
  const O = kombuchaOxygenFactor(surfaceCm2, volumeL);

  const series: KombuchaPoint[] = [];
  const startPH = kombuchaPH(A, Gl, buffer);
  let hoursToSafePH: number | null = startPH <= KOMBUCHA_SAFE_PH ? 0 : null;
  let maxAbv = 0;
  let minPH = startPH;
  let maxF2Co2 = 0;

  const push = (tHours: number, phase: KombuchaPhase, pH: number) =>
    series.push({ tHours, phase, pH, abv: E / ETHANOL_G_PER_L_PER_ABV, sugarGPerL: S + G, aceticGPerL: A, co2Vols: C / CO2_G_PER_L_PER_VOL });

  push(0, 'f1', startPH);

  const f1Steps = Math.round((f1Days * 24) / STEP_H);
  const f2Steps = Math.round((f2Days * 24) / STEP_H);
  const dt = STEP_H / 24;
  let t = 0;

  const step = (phase: KombuchaPhase, temp: number) => {
    const k = kombuchaTempFactor(temp);
    const o = phase === 'f1' ? O : 0;
    const inv = Math.min(S, KOMBUCHA_K_INVERTASE * k * S * dt);
    const yeast = Math.min(G, ((KOMBUCHA_YEAST_VMAX * k * G) / (KOMBUCHA_YEAST_KS + G)) * dt);
    const glu = Math.min(G - yeast, ((KOMBUCHA_GLUCONIC_VMAX * k * o * G) / (KOMBUCHA_GLUCONIC_KS + G)) * dt);
    const ox = Math.min(E, ((KOMBUCHA_ACETIC_VMAX * k * o * E) / (KOMBUCHA_ACETIC_KS + E)) * dt);
    S -= inv;
    G += inv - yeast - Math.max(0, glu);
    E += yeast * KOMBUCHA_ETHANOL_YIELD - ox;
    A += ox * ACETIC_PER_ETHANOL;
    Gl += Math.max(0, glu);
    C += yeast * KOMBUCHA_CO2_YIELD;
    // F1 is open: CO2 above saturation vents.
    if (phase === 'f1') C = Math.min(C, co2Sat(temp));
    t += STEP_H;
    const pH = kombuchaPH(A, Gl, buffer);
    maxAbv = Math.max(maxAbv, E / ETHANOL_G_PER_L_PER_ABV);
    minPH = Math.min(minPH, pH);
    if (hoursToSafePH === null && pH <= KOMBUCHA_SAFE_PH) hoursToSafePH = t;
    if (phase === 'f2') maxF2Co2 = Math.max(maxF2Co2, C / CO2_G_PER_L_PER_VOL);
    if (t % OUTPUT_EVERY_H === 0) push(t, phase, pH);
    return pH;
  };

  let pH = startPH;
  for (let i = 0; i < f1Steps; i++) pH = step('f1', tempC);
  if (f2Steps > 0) {
    G += f2Sugar;
    // Closed bottle: starts with the CO2 left at F2 temperature.
    C = Math.min(C, co2Sat(f2TempC));
    for (let i = 0; i < f2Steps; i++) pH = step('f2', f2TempC);
  }
  const last = series[series.length - 1];
  if (!last || last.tHours !== t) push(t, f2Steps > 0 ? 'f2' : 'f1', pH);

  const summary: KombuchaSummary = {
    startPH,
    finalPH: pH,
    abv: E / ETHANOL_G_PER_L_PER_ABV,
    maxAbv,
    aceticGPerL: A,
    gluconicGPerL: Gl,
    residualSugarGPerL: S + G,
    co2Vols: C / CO2_G_PER_L_PER_VOL,
    hoursToSafePH,
    oxygenFactor: O,
  };

  const warnings: string[] = [];
  const n = (v: number, d = 1) => v.toFixed(d).replace('.', ',');
  if (startPH > KOMBUCHA_START_PH_MAX) {
    warnings.push('pH inicial sobre 4,6: sumá más kombucha madura o vinagre antes de inocular (pauta habitual de inocuidad).');
  } else if (hoursToSafePH === null || hoursToSafePH > 72) {
    warnings.push('El pH tarda más de 3 días en bajar de 4,2: medilo y, si no baja, sumá más kombucha madura.');
  }
  if (maxAbv > 0.5) {
    warnings.push(
      `El alcohol estimado llega a ${n(maxAbv, 2)} % v/v: supera el 0,5 % y eso cambia cómo se rotula y se vende (deja de ser “sin alcohol”). Medilo.`,
    );
  }
  if (f2Steps > 0 && maxF2Co2 > 3.5) {
    warnings.push(
      `En la segunda fermentación el CO₂ llega a ${n(maxF2Co2, 1)} vol: riesgo de que revienten botellas. Acortá la F2, bajá el azúcar o pasá a heladera.`,
    );
  }
  if (minPH < 2.5) warnings.push(`El pH baja a ${n(minPH, 2)}: muy ácida para tomar. Acortá la F1 o cortá con té.`);
  if (tempC > 30) warnings.push('Por encima de 30 °C la fermentación se acelera y se desbalancea (más ácido, levaduras estresadas).');
  if (tempC < 18) warnings.push('Por debajo de 18 °C es lenta: el pH tarda más en bajar y aumenta el riesgo de mohos.');
  if (O < 0.5) warnings.push('Poca superficie abierta para el volumen: las bacterias acéticas reciben poco oxígeno y queda más alcohol.');

  return { series, summary, warnings };
}
