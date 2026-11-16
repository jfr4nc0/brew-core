/**
 * Tunnel/bath pasteurization: pasteurization units (PU) and bottle pressure while heating.
 *
 * PU: 1 PU = 1 minute at 60 °C, z = 6.94 °C (the usual brewing convention).
 * Pressure: Henry's law with a van 't Hoff temperature correction; headspace equilibrium is ignored
 * (all CO2 stays dissolved), which overestimates pressure — a conservative guide, not a measurement.
 */

export const PU_REF_C = 60;
export const PU_Z_C = 6.94;
/** Henry constant of CO2 at 25 °C, mol/(L·atm), and its van 't Hoff temperature coefficient, K. */
export const CO2_KH_25 = 0.034;
export const CO2_KH_VANT_HOFF_K = 2400;
export const CO2_MOLAR_MASS = 44.01;
/** One volume of CO2 ≈ 1.96 g/L. */
export const CO2_G_PER_L_PER_VOLUME = 1.96;
export const ATM_TO_BAR = 1.01325;

export interface TempPoint {
  tMin: number;
  tempC: number;
}

/** Lethal rate at `tempC`, PU per minute: 10^((T − 60)/6.94). */
export function puRate(tempC: number): number {
  return Number.isFinite(tempC) ? Math.pow(10, (tempC - PU_REF_C) / PU_Z_C) : 0;
}

/** Cumulative PU at each point of `profile` (trapezoid rule on the lethal rate). */
export function cumulativePu(profile: readonly TempPoint[]): number[] {
  const out: number[] = [];
  let total = 0;
  profile.forEach((p, i) => {
    if (i > 0) {
      const prev = profile[i - 1];
      const dt = p.tMin - prev.tMin;
      if (Number.isFinite(dt) && dt > 0) total += ((puRate(prev.tempC) + puRate(p.tempC)) / 2) * dt;
    }
    out.push(total);
  });
  return out;
}

/** Total pasteurization units of a time–temperature profile. */
export function pasteurizationUnits(profile: readonly TempPoint[]): number {
  const c = cumulativePu(profile);
  return c.length ? c[c.length - 1] : 0;
}

/** Minutes the profile spends at or above `thresholdC` (linear interpolation between points). */
export function minutesAbove(profile: readonly TempPoint[], thresholdC = PU_REF_C): number {
  let total = 0;
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1];
    const b = profile[i];
    const dt = b.tMin - a.tMin;
    if (!(dt > 0)) continue;
    const aIn = a.tempC >= thresholdC;
    const bIn = b.tempC >= thresholdC;
    if (aIn && bIn) total += dt;
    else if (aIn !== bIn) {
      const frac = (thresholdC - a.tempC) / (b.tempC - a.tempC);
      total += aIn ? frac * dt : (1 - frac) * dt;
    }
  }
  return total;
}

export interface BathProfileInput {
  startC: number;
  holdC: number;
  rampMin: number;
  holdMin: number;
  coolMin: number;
  /** Point spacing, min. Default 0.5. */
  stepMin?: number;
}

const nonNeg = (v: number, fallback = 0) => (Number.isFinite(v) ? Math.max(0, v) : fallback);

/** Product temperature: linear ramp startC → holdC, hold, linear cool back to startC. */
export function bathProfile(input: BathProfileInput): TempPoint[] {
  const startC = Number.isFinite(input.startC) ? Math.min(100, Math.max(0, input.startC)) : 20;
  const holdC = Number.isFinite(input.holdC) ? Math.min(100, Math.max(0, input.holdC)) : 60;
  const ramp = Math.min(600, nonNeg(input.rampMin));
  const hold = Math.min(600, nonNeg(input.holdMin));
  const cool = Math.min(600, nonNeg(input.coolMin));
  const step = input.stepMin !== undefined && Number.isFinite(input.stepMin) && input.stepMin > 0 ? input.stepMin : 0.5;
  const total = ramp + hold + cool;
  const at = (t: number): number => {
    if (t <= ramp) return ramp > 0 ? startC + ((holdC - startC) * t) / ramp : holdC;
    if (t <= ramp + hold) return holdC;
    return cool > 0 ? holdC + ((startC - holdC) * (t - ramp - hold)) / cool : startC;
  };
  const times = new Set<number>([0, ramp, ramp + hold, total]);
  for (let t = 0; t < total; t += step) times.add(Number(t.toFixed(6)));
  return [...times].sort((a, b) => a - b).map((t) => ({ tMin: t, tempC: at(t) }));
}

/** Henry constant of CO2, mol/(L·atm): kH(T) = 0.034·exp(2400·(1/T − 1/298.15)), T in K. */
export function co2HenryConstant(tempC: number): number {
  const T = tempC + 273.15;
  return CO2_KH_25 * Math.exp(CO2_KH_VANT_HOFF_K * (1 / T - 1 / 298.15));
}

/**
 * Equilibrium CO2 pressure for `co2Vols` dissolved at `tempC`: C = vols·1.96/44.01 mol/L, p = C/kH atm.
 * Gauge = absolute − 1 atm. Ignores the headspace (conservative: real pressure is somewhat lower).
 */
export function bottlePressureAtTemp({ co2Vols, tempC }: { co2Vols: number; tempC: number }): { absBar: number; gaugeBar: number } {
  const vols = Number.isFinite(co2Vols) ? Math.max(0, co2Vols) : 0;
  const t = Number.isFinite(tempC) ? Math.min(100, Math.max(-5, tempC)) : 20;
  const molPerL = (vols * CO2_G_PER_L_PER_VOLUME) / CO2_MOLAR_MASS;
  const absBar = (molPerL / co2HenryConstant(t)) * ATM_TO_BAR;
  return { absBar, gaugeBar: absBar - ATM_TO_BAR };
}
