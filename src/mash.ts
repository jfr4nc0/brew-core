/**
 * Mash temperature calculations (infusion, step and decoction).
 *
 * Thermal model: grain heat capacity relative to water ≈ 0.41 (per kg vs per L of water),
 * ignoring vessel heat capacity and losses. Source: J. Palmer, How To Brew, ch. 16 "The Methods of Mashing".
 * Imperial form uses 0.2 with r in qt/lb; metric 0.41 with r in L/kg.
 */

/** Grain/water relative heat-capacity constant for metric units (r in L/kg). */
export const GRAIN_HEAT_CONSTANT_METRIC = 0.41;

/**
 * Strike water temperature for the initial infusion:
 * Tw = (0.41 / r)·(T2 − T1) + T2, r = water/grain ratio in L/kg, T1 grain temp, T2 target rest temp.
 * `vesselAllowanceC` adds a flat correction for an unpreheated mash tun (default 0).
 */
export function strikeTemp(ratioLPerKg: number, grainTempC: number, targetC: number, vesselAllowanceC = 0): number {
  if (ratioLPerKg <= 0) throw new Error('ratioLPerKg must be > 0');
  return (GRAIN_HEAT_CONSTANT_METRIC / ratioLPerKg) * (targetC - grainTempC) + targetC + vesselAllowanceC;
}

/** Inverse of {@link strikeTemp}: rest temperature reached by striking at `strikeC`. */
export function restTempFromStrike(ratioLPerKg: number, grainTempC: number, strikeC: number): number {
  const k = GRAIN_HEAT_CONSTANT_METRIC / ratioLPerKg;
  return (strikeC + k * grainTempC) / (1 + k);
}

/**
 * Liters of water at `waterTempC` to add to raise the mash from T1 to T2:
 * Wa = (T2 − T1)·(0.41·G + Wm) / (Tw − T2).
 */
export function infusionStep(grainKg: number, mashWaterL: number, fromC: number, toC: number, waterTempC = 95): number {
  if (waterTempC <= toC) throw new Error('infusion water must be hotter than the target');
  return ((toC - fromC) * (GRAIN_HEAT_CONSTANT_METRIC * grainKg + mashWaterL)) / (waterTempC - toC);
}

export interface MashStep {
  name?: string;
  tempC: number;
  durationMin: number;
}

export interface MashPlanStep extends MashStep {
  /** 'cool' when the step is colder than the previous one (open lid / stir, or add cold water). */
  action: 'strike' | 'infuse' | 'direct-heat' | 'cool';
  /** Water added at this step, liters. */
  waterAddedL: number;
  /** Temperature of the water added at this step. */
  waterTempC?: number;
  totalWaterL: number;
  ratioLPerKg: number;
}

export interface MashPlanInput {
  grainKg: number;
  initialRatioLPerKg: number;
  grainTempC: number;
  steps: readonly MashStep[];
  /** 'direct-heat' (RIMS/BIAB/kettle) or 'infusion' (add boiling water for each step). */
  method: 'direct-heat' | 'infusion';
  infusionWaterTempC?: number;
}

/** Builds a step mash plan: first step via strike water, then direct heating or hot infusions. */
export function mashSteps(input: MashPlanInput): MashPlanStep[] {
  const { grainKg, initialRatioLPerKg, grainTempC, steps, method } = input;
  if (steps.length === 0) return [];
  let water = grainKg * initialRatioLPerKg;
  const plan: MashPlanStep[] = [
    {
      ...steps[0],
      action: 'strike',
      waterAddedL: water,
      waterTempC: strikeTemp(initialRatioLPerKg, grainTempC, steps[0].tempC),
      totalWaterL: water,
      ratioLPerKg: initialRatioLPerKg,
    },
  ];
  for (let i = 1; i < steps.length; i++) {
    const prev = steps[i - 1];
    const step = steps[i];
    if (method === 'direct-heat' || step.tempC <= prev.tempC) {
      const action = step.tempC < prev.tempC ? 'cool' : 'direct-heat';
      plan.push({ ...step, action, waterAddedL: 0, totalWaterL: water, ratioLPerKg: water / grainKg });
      continue;
    }
    const wt = input.infusionWaterTempC ?? 95;
    const add = infusionStep(grainKg, water, prev.tempC, step.tempC, wt);
    water += add;
    plan.push({ ...step, action: 'infuse', waterAddedL: add, waterTempC: wt, totalWaterL: water, ratioLPerKg: water / grainKg });
  }
  return plan;
}

/**
 * Fraction of the mash to pull for a decoction: F = (T2 − T1) / (Tb − T1 − X),
 * Tb = decoction boiling temp (default 100 °C), X = equipment/loss fudge (default 10 °C ≈ Palmer's 18 °F).
 * Returns { fraction, volumeL } where volumeL is of the total mash volume (water + grain displacement 0.67 L/kg).
 */
export function decoctionVolume(grainKg: number, mashWaterL: number, fromC: number, toC: number, boilC = 100, fudgeC = 10): { fraction: number; volumeL: number } {
  const fraction = (toC - fromC) / (boilC - fromC - fudgeC);
  const mashVolume = mashWaterL + grainKg * 0.67;
  return { fraction, volumeL: fraction * mashVolume };
}
