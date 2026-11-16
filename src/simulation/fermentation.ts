/**
 * Fermentation simulator: lag, logistic yeast growth, Monod-like extract consumption,
 * diacetyl/ester/fusel indices and arrested fermentation (stopAtAbv).
 *
 * This is an educational, deterministic model calibrated against typical homebrew
 * behaviour (an ale at 1.050 and 19 °C finishes in 4–7 days), not a kinetic model fitted
 * to lab data. See ./README.md for the full list of assumptions.
 */
import { REFERENCE_WORT_FERMENTABILITY_PCT, abvSimple } from '../gravity.js';
import { platoToSg, sgToPlato } from '../units.js';
import { TEMP_CONTROLS } from '../system/sanitize.js';
import { PITCH_RATES } from '../yeast.js';
import type { FermentationInput, FermentationPoint, FermentationSimResult, RiskLevel, SimEvent } from './types.js';

/** Internal integration step, hours (output is resampled to `stepHours`). */
export const FERMENT_SUBSTEP_H = 0.05;
/** Peak yeast density reached in a healthy, aerated wort, million cells/mL (≈ billion cells/L). */
export const PEAK_CELL_DENSITY = 90;
/** Lag at the yeast's mid temperature with the recommended pitch rate, hours. */
export const BASE_LAG_H = 8;
/** Max specific growth rate at mid temperature, 1/h (doubling ≈ 4.6 h). */
export const MU_MAX = 0.15;
/**
 * Specific extract uptake at mid temperature, °P per hour per (million cells/mL).
 * Calibrated so a 1.050 ale at 19 °C with proper pitch reaches terminal in ~5 days.
 */
export const Q_MAX = 0.0022;
/** Half-saturation constant of the Monod term, °P of remaining fermentable extract. */
export const KS_PLATO = 0.6;
/** Rate multiplier per 10 °C (Q10 ≈ 2, Arrhenius-like around the yeast midpoint). */
export const Q10 = 2.1;
/** Lager strains are intrinsically slower at their own (cold) midpoint. */
export const LAGER_RATE_FACTOR = 0.75;
/** Apparent fermentability (%) of the reference wort on which lab attenuation is measured. */
export const REFERENCE_FERMENTABILITY_PCT = REFERENCE_WORT_FERMENTABILITY_PCT;
/** Fraction of extract that is simple sugars (glucose/fructose/sucrose) – available to maltose-negative strains. */
export const SIMPLE_SUGAR_FRACTION = 0.15;
/** Below this fraction of fermentable extract left, the beer is considered terminal. */
const TERMINAL_REMAINING = 0.01;
/** Temperature used when crashing an arrested fermentation. */
const CRASH_TEMP_C = 2;
/**
 * Heat released per gram of real extract fermented, J/g (≈ 586 kJ/kg ≈ 140 kcal/kg): the design figure used
 * to size fermenter cooling in brewing engineering (e.g. Kunze, Technology Brewing and Malting). Cross-check:
 * glucose → 2 ethanol + 2 CO₂ releases 69–140 kJ/mol (≈ 0.38–0.78 kJ/g) depending on dissolved vs gas states.
 */
export const FERMENTATION_HEAT_J_PER_G = 586;
/** Real extract consumed per °P of apparent extract drop (Balling: RE = 0.1808·OE + 0.8192·AE). */
export const REAL_PER_APPARENT_EXTRACT = 0.8192;
/** Time constant of the (ideal, capacity-limited) temperature controller, h. */
export const CONTROL_TAU_H = 0.5;
/** Setpoint changes are ramps the controller needs time for: deviations are only flagged after this many hours. */
export const SETPOINT_SETTLE_H = 12;
/** Fridge / chamber: share of the fermenter's room heat-loss coefficient that crosses the insulated cabinet. */
export const ENCLOSURE_LOSS_FACTOR = 0.25;
/** Swamp cooler: water bath ≈ ambient − 3 °C (evaporation), and water couples ≈ 4× better than air. */
export const SWAMP_DEPRESSION_C = 3;
export const SWAMP_COUPLING = 4;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const fmt = (x: number, d = 1): string => x.toFixed(d).replace('.', ',');
const round = (x: number, d: number): number => {
  const p = 10 ** d;
  return Math.round(x * p) / p;
};

/** Accepts attenuation as fraction (0.78) or percent (78) and returns a fraction. */
function asFraction(x: number): number {
  return x > 1.5 ? x / 100 : x;
}

/** Heuristic lager detection: lager strains top out at ≤ 16 °C or say "lager" in the name. */
export function isLagerYeast(y: { name: string; tempMaxC: number }): boolean {
  return y.tempMaxC <= 16 || /lager|pils|w-?34\/70|s-?23|saflager/i.test(y.name);
}

/** Step-wise temperature schedule: each entry holds from its `day` on. */
export function scheduleTempAt(schedule: { day: number; tempC: number }[], hour: number): number {
  if (schedule.length === 0) throw new Error('tempScheduleC must have at least one entry');
  const sorted = [...schedule].sort((a, b) => a.day - b.day);
  let t = sorted[0].tempC;
  for (const s of sorted) if (hour >= s.day * 24 - 1e-9) t = s.tempC;
  return t;
}

/**
 * Temperature activity factor relative to the yeast mid temperature:
 * Q10^((T−Tmid)/10), with a sharp extra drop below tempMinC (yeast goes dormant)
 * and a mild stress plateau above tempMaxC + 6 °C.
 */
export function temperatureFactor(tempC: number, tempMinC: number, tempMaxC: number): number {
  const mid = (tempMinC + tempMaxC) / 2;
  const effT = Math.min(tempC, tempMaxC + 6);
  let f = Q10 ** ((effT - mid) / 10);
  if (tempC < tempMinC) f *= Math.exp(-(tempMinC - tempC) / 2.5);
  return f;
}

/** Pitch rate in million cells / mL / °P. */
function computePitchRate(pitchedBillionCells: number, volumeL: number, plato: number): number {
  return pitchedBillionCells / (volumeL * Math.max(plato, 0.1));
}

function riskFromIndex(x: number): RiskLevel {
  return x < 0.4 ? 'bajo' : x < 0.7 ? 'medio' : 'alto';
}

/** CO2 litres (20 °C, 1 atm) released for a given ABV in a volume: ethanol g · 44/46 → mol · 24.05 L. */
function co2LitresFromAbv(abv: number, volumeL: number): number {
  const ethanolG = (abv / 100) * volumeL * 1000 * 0.789;
  return ((ethanolG * 44.01) / 46.07 / 44.01) * 24.05;
}

/** Simulates a fermentation hour by hour. Pure and deterministic. */
export function simulateFermentation(input: FermentationInput): FermentationSimResult {
  const { og, volumeL, yeast, pitchedBillionCells, durationDays } = input;
  if (!(og > 1)) throw new Error('og must be > 1');
  if (!(volumeL > 0)) throw new Error('volumeL must be > 0');
  if (!(durationDays > 0)) throw new Error('durationDays must be > 0');
  const stepHours = input.stepHours && input.stepHours > 0 ? input.stepHours : 1;
  // stopAtAbv ≤ 0 means "not set" (a 0% target would stop at the first substep).
  const stopAtAbv = input.stopAtAbv !== undefined && input.stopAtAbv > 0 ? input.stopAtAbv : undefined;
  const warnings: string[] = [];
  const events: SimEvent[] = [];
  const ev = (hour: number, label: string, kind: SimEvent['kind'] = 'info') =>
    events.push({ tMin: Math.round(hour * 60), phase: 'fermentation', label, kind });

  const p0 = sgToPlato(og);
  const lager = isLagerYeast(yeast);
  const midT = (yeast.tempMinC + yeast.tempMaxC) / 2;

  // Terminal apparent attenuation.
  const yeastAtt = asFraction((yeast.attenuationMin + yeast.attenuationMax) / 2);
  let attenuation: number;
  if (yeast.maltoseNegative) {
    const simple = input.wortFermentabilityPct !== undefined
      ? Math.min(SIMPLE_SUGAR_FRACTION, input.wortFermentabilityPct / 100)
      : SIMPLE_SUGAR_FRACTION;
    attenuation = Math.min(yeastAtt, simple * 1.2, 0.3);
  } else {
    const ferm = input.wortFermentabilityPct ?? REFERENCE_FERMENTABILITY_PCT;
    // A more fermentable wort attenuates more, but never beyond the strain's datasheet maximum.
    attenuation = Math.min(yeastAtt * (ferm / REFERENCE_FERMENTABILITY_PCT), asFraction(yeast.attenuationMax));
  }
  attenuation = clamp(attenuation, 0, 0.98);
  // Alcohol tolerance cap: attenuation cannot push ABV beyond the strain's tolerance.
  if (yeast.alcoholTolerancePct !== undefined && yeast.alcoholTolerancePct > 0) {
    const maxAtt = yeast.alcoholTolerancePct / 131.25 / (og - 1);
    if (maxAtt < attenuation) {
      attenuation = maxAtt;
      warnings.push(`La OG supera la tolerancia alcohólica de ${yeast.name} (${yeast.alcoholTolerancePct}% ABV): fermentación incompleta.`);
    }
  }
  const predictedFg = 1 + (og - 1) * (1 - attenuation);
  const pFinal = sgToPlato(predictedFg);
  const s0 = Math.max(p0 - pFinal, 0);

  // Pitch rate & lag.
  const rate = computePitchRate(pitchedBillionCells, volumeL, p0);
  const target = lager ? PITCH_RATES.lager : PITCH_RATES.ale;
  const underpitched = rate < target;
  if (underpitched) {
    warnings.push(
      `Subpitcheo: ${round(rate, 2)} M células/mL/°P (recomendado ≥ ${target} para ${lager ? 'lager' : 'ale'}). Hacé un starter o sumá otro sobre.`,
    );
  }
  const t0 = scheduleTempAt(input.tempScheduleC, 0);
  const lagHours = clamp(
    ((lager ? 1 / LAGER_RATE_FACTOR : 1) * BASE_LAG_H * (target / Math.max(rate, 0.05)) ** 0.6) / temperatureFactor(t0, yeast.tempMinC, yeast.tempMaxC) ** 0.5,
    2,
    96,
  );

  const kCap = Math.max(PEAK_CELL_DENSITY * volumeL, pitchedBillionCells * 1.05);
  const underpitchEsterFactor = underpitched ? (target / Math.max(rate, 0.05)) ** 0.35 : 1;
  const totalHours = durationDays * 24;

  // State.
  let cells = pitchedBillionCells;
  let s = s0; // remaining fermentable extract, °P (apparent)
  let diacetyl = 0;
  let ester = 0;
  let maxActiveTempExcess = -Infinity;
  let stopped = false;
  let stopHour: number | undefined;
  let terminalHour: number | null = null;
  let diacetylRestHour: number | undefined;
  let highKrausenAnnounced = false;
  let lagEndAnnounced = false;

  const series: FermentationPoint[] = [];
  const tempAt = (h: number) => (stopped ? CRASH_TEMP_C : scheduleTempAt(input.tempScheduleC, h));

  // Fermenter heat balance (only with `fermenter`): the wort temperature is a state, the schedule is the setpoint.
  const fv = input.fermenter;
  const ambientC = input.ambientC ?? 20;
  let wortT = fv && input.pitchTempC !== undefined && Number.isFinite(input.pitchTempC) ? input.pitchTempC : scheduleTempAt(input.tempScheduleC, 0);
  // A batch larger than one fermenter is split evenly over as many vessels of that model as needed (up to its
  // count): the heat balance is per vessel (its volume, its losses, its controller).
  const fvUsable = fv ? fv.volumeL * (1 - fv.headspacePct / 100) : 0;
  const vessels = fv && fvUsable > 0 ? clamp(Math.ceil(volumeL / fvUsable - 1e-9), 1, Math.max(1, Math.round(fv.count))) : 1;
  const vesselL = volumeL / vessels;
  const massCp = vesselL * og * 4186; // J/K, one vessel
  let control = fv?.tempControl ?? 'none';
  if (!TEMP_CONTROLS.includes(control)) {
    warnings.push(`Control de temperatura desconocido (${String(control)}): se simula sin control.`);
    control = 'none';
  }
  const lossWPerK = fv ? fv.lossWPerK * (control === 'swamp' ? SWAMP_COUPLING : control === 'fridge' || control === 'chamber-heat-cool' ? ENCLOSURE_LOSS_FACTOR : 1) : 0;
  const envC = control === 'swamp' ? ambientC - SWAMP_DEPRESSION_C : ambientC;
  const coolW = fv && control !== 'none' && control !== 'swamp' ? Math.max(0, fv.coolingW) : 0;
  const heatW = fv && control !== 'none' && control !== 'swamp' ? Math.max(0, fv.heatingW) : 0;
  const wortT0 = wortT;
  let maxWort = wortT;
  let lastSetC = scheduleTempAt(input.tempScheduleC, 0);
  /** Pitching warmer than the setpoint: the initial pull-down is not a controller shortfall. */
  const pitchOverC = wortT - lastSetC;
  let pulledDown = pitchOverC <= 0.5;
  let pullDownHour: number | undefined;
  let setChangedAt = 0;
  let maxOver = 0;
  let maxUnder = 0;
  let peakHeatW = 0;
  let coolingJ = 0;
  let heatingJ = 0;
  if (fv) {
    if (vesselL > fvUsable + 1e-9) {
      warnings.push(`El volumen (${fmt(volumeL)} L${vessels > 1 ? ` en ${vessels} fermentadores` : ''}) supera lo útil de ${fv.name}: ${fmt(fvUsable)} L con ${fv.headspacePct}% libre para el krausen.`);
    } else if (vessels > 1) {
      warnings.push(`El lote (${fmt(volumeL)} L) se reparte en ${vessels} × ${fv.name} (${fmt(vesselL)} L cada uno): se simula la temperatura de uno.`);
    }
  }
  const point = (h: number): FermentationPoint => {
    const plato = pFinal + s;
    const sg = platoToSg(plato);
    const abv = Math.max(abvSimple(og, sg), 0);
    return {
      hour: round(h, 3),
      sg: round(sg, 4),
      plato: round(plato, 2),
      abv: round(abv, 2),
      tempC: round(tempAt(h), 2),
      ...(fv ? { wortTempC: round(wortT, 2) } : {}),
      cellsBillion: round(cells, 1),
      co2L: round(co2LitresFromAbv(abv, volumeL), 2),
      attenuationPct: round(((og - sg) / (og - 1)) * 100, 1),
      diacetylIndex: round(diacetyl, 3),
      esterIndex: round(ester, 3),
    };
  };

  ev(0, `Inoculación: ${round(pitchedBillionCells, 0)} mil millones de células de ${yeast.name} (${round(rate, 2)} M/mL/°P).`, 'action');
  series.push(point(0));
  let nextOut = stepHours;
  const nSub = Math.ceil(totalHours / FERMENT_SUBSTEP_H);
  for (let i = 1; i <= nSub; i++) {
    const h = Math.min(i * FERMENT_SUBSTEP_H, totalHours);
    const dt = h - (i - 1) * FERMENT_SUBSTEP_H;
    let heatJ = 0;
    if (!stopped) {
      const T = fv ? wortT : tempAt(h);
      const fT = temperatureFactor(T, yeast.tempMinC, yeast.tempMaxC) * (lager ? LAGER_RATE_FACTOR : 1);
      const density = cells / volumeL; // M cells / mL
      const sugarLeft = s0 > 0 ? s / s0 : 0;
      // Lag: smooth activation over ~25% of lag duration.
      const act = clamp((h - lagHours) / (0.25 * lagHours) + 1, 0, 1);
      // Growth needs sugar and (implicitly) oxygen; stops once ~60% of extract is gone.
      const growthLimiter = clamp((sugarLeft - 0.4) / 0.6, 0, 1);
      const dCells = act * MU_MAX * fT * cells * (1 - cells / kCap) * growthLimiter * dt;
      const dS = Math.min(s, act * Q_MAX * fT * density * (s / (KS_PLATO + s)) * dt);
      cells += dCells;
      s -= dS;
      if (fv) heatJ = REAL_PER_APPARENT_EXTRACT * dS * 10 * platoToSg(pFinal + s) * vesselL * FERMENTATION_HEAT_J_PER_G;
      // Indices.
      const growthFrac = dCells / kCap;
      ester += growthFrac * 0.35 * Math.exp(0.18 * (T - midT)) * underpitchEsterFactor;
      diacetyl += growthFrac * 1.2 - 0.02 * fT * (density / PEAK_CELL_DENSITY) * diacetyl * dt;
      if (s0 > 0 && 1 - s / s0 < 0.8) maxActiveTempExcess = Math.max(maxActiveTempExcess, T - yeast.tempMaxC);

      if (!lagEndAnnounced && act >= 1) {
        lagEndAnnounced = true;
        ev(h, `Fin de fase lag (~${round(lagHours, 1)} h): arranca la actividad visible.`);
      }
      if (!highKrausenAnnounced && s0 > 0 && 1 - s / s0 >= 0.5) {
        highKrausenAnnounced = true;
        ev(h, 'Alto krausen: mitad del extracto fermentable consumido.');
      }
      if (lager && diacetylRestHour === undefined && s0 > 0 && 1 - s / s0 >= 0.75) {
        diacetylRestHour = h;
        ev(h, 'Subí a 16–18 °C para el descanso de diacetilo (2–3 días).', 'action');
      }
      if (terminalHour === null && s0 > 0 && s / s0 <= TERMINAL_REMAINING) {
        terminalHour = h;
        ev(h, 'Densidad terminal alcanzada: confirmá con dos lecturas iguales en 48 h.', 'info');
      }
      if (stopAtAbv !== undefined) {
        const abvNow = abvSimple(og, platoToSg(pFinal + s));
        if (abvNow >= stopAtAbv) {
          stopped = true;
          stopHour = h;
          ev(h, `Cortar fermentación: pasteurizar/crash a ${CRASH_TEMP_C} °C (ABV ${round(abvNow, 2)}%).`, 'action');
        }
      }
    }
    if (fv) {
      // Heat balance of the wort: fermentation heat − losses to the room/bath + controller (capacity-limited).
      const dtS = dt * 3600;
      const setC = tempAt(h);
      if (setC !== lastSetC) {
        lastSetC = setC;
        setChangedAt = h;
      }
      const settled = h - setChangedAt >= SETPOINT_SETTLE_H;
      const qW = heatJ / dtS;
      const lossW = lossWPerK * (wortT - envC);
      const wanted = (massCp * (setC - wortT)) / (CONTROL_TAU_H * 3600) + lossW - qW;
      const ctrlW = clamp(wanted, -coolW, heatW);
      wortT += ((qW - lossW + ctrlW) * dtS) / massCp;
      if (ctrlW < 0) coolingJ -= ctrlW * dtS;
      else heatingJ += ctrlW * dtS;
      peakHeatW = Math.max(peakHeatW, qW);
      maxWort = Math.max(maxWort, wortT);
      if (!pulledDown && wortT <= setC + 0.5) {
        pulledDown = true;
        pullDownHour = h;
      }
      if (pulledDown && !stopped && s0 > 0 && 1 - s / s0 < 0.95 && (settled || h < SETPOINT_SETTLE_H)) maxOver = Math.max(maxOver, wortT - setC);
      if (settled) maxUnder = Math.max(maxUnder, setC - wortT);
    }
    if (h >= nextOut - 1e-9 || i === nSub) {
      series.push(point(h));
      nextOut += stepHours;
    }
  }

  const last = series[series.length - 1];
  const esterRisk = riskFromIndex(ester);
  let fuselRisk: RiskLevel = 'bajo';
  if (maxActiveTempExcess > 2) fuselRisk = 'alto';
  else if (maxActiveTempExcess > 0 || (underpitched && maxActiveTempExcess > -1)) fuselRisk = 'medio';
  if (fuselRisk !== 'bajo') warnings.push(`Temperatura por encima del rango de ${yeast.name} (${yeast.tempMaxC} °C) durante la fase activa: riesgo de alcoholes superiores.`);
  if (esterRisk === 'alto') warnings.push('Perfil de ésteres alto: bajá la temperatura en las primeras 72 h o aumentá el pitch.');
  if (terminalHour === null && !stopped) warnings.push('La fermentación no llegó a densidad terminal en el período simulado.');
  if (scheduleTempAt(input.tempScheduleC, 0) < yeast.tempMinC) warnings.push(`Temperatura inicial por debajo del mínimo de ${yeast.name} (${yeast.tempMinC} °C): levadura casi dormida.`);
  if (stopped && stopAtAbv !== undefined) ev(stopHour ?? 0, 'Quedan azúcares sin fermentar: estabilizá (pasteurización) antes de envasar.', 'warning');
  if (fv && pitchOverC > 1) {
    warnings.push(pullDownHour !== undefined
      ? `Inoculaste a ${fmt(wortT0)} °C, ${fmt(pitchOverC)} °C sobre el setpoint: el equipo tarda ~${fmt(pullDownHour)} h en bajarlo.`
      : `Inoculaste a ${fmt(wortT0)} °C, ${fmt(pitchOverC)} °C sobre el setpoint, y el equipo no logra bajarlo: enfriá más antes de inocular.`);
  }
  if (fv && maxOver > 1) {
    warnings.push(control === 'none'
      ? `Sin control de temperatura: el mosto sube +${fmt(maxOver)} °C sobre el setpoint en pico (ambiente ${fmt(ambientC)} °C + calor de fermentación).`
      : `El control no da abasto: +${fmt(maxOver)} °C sobre el setpoint en pico (${fv.name}, ${fmt(coolW, 0)} W de frío).`);
  }
  if (fv && maxUnder > 1) {
    warnings.push(`El mosto queda hasta ${fmt(maxUnder)} °C por debajo del setpoint: ${heatW > 0 ? 'la calefacción no alcanza' : 'falta calefacción'} con ${fmt(ambientC)} °C de ambiente.`);
  }

  return {
    series,
    events,
    summary: {
      fg: last.sg,
      abv: last.abv,
      apparentAttenuationPct: last.attenuationPct,
      daysToTerminal: terminalHour === null ? null : round(terminalHour / 24, 2),
      stoppedEarly: stopped,
      ...(stopHour !== undefined ? { stopHour: round(stopHour, 2) } : {}),
      ...(diacetylRestHour !== undefined ? { diacetylRestDay: round(diacetylRestHour / 24, 1) } : {}),
      esterRisk,
      fuselRisk,
      underpitched,
      pitchRateMPerMlPerP: round(rate, 3),
      targetPitchRate: target,
      lagHours: round(lagHours, 1),
      predictedFg: round(predictedFg, 4),
      ...(fv
        ? {
          maxWortTempC: round(maxWort, 2),
          maxOverSetpointC: round(maxOver, 2),
          maxUnderSetpointC: round(maxUnder, 2),
          // Whole batch (all the vessels it is split into).
          peakFermentationHeatW: round(peakHeatW * vessels, 1),
          coolingKWh: round((coolingJ * vessels) / 3.6e6, 3),
          heatingKWh: round((heatingJ * vessels) / 3.6e6, 3),
        }
        : {}),
    },
    warnings,
  };
}
