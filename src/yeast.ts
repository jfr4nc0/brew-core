/**
 * Yeast pitching, viability and starter growth.
 */
import { sgToPlato } from './units.js';

export interface Yeast {
  id?: string;
  name: string;
  lab: string;
  form: 'dry' | 'liquid';
  /** Apparent attenuation range, percent. */
  attenuationMin: number;
  attenuationMax: number;
  tempMinC: number;
  tempMaxC: number;
  flocculation: 'low' | 'medium' | 'medium-high' | 'high' | 'very-high';
  /** true for strains that cannot ferment maltose (used for low/no-alcohol beers). */
  maltoseNegative?: boolean;
  alcoholTolerancePct: number;
  /** true when the strain carries STA1 (diastaticus) activity. */
  diastaticus?: boolean;
  notes?: string;
}

/** Common pitch rates in million cells / mL / °P. Source: Fix & Fix; J. White & J. Zainasheff, "Yeast" (2010). */
export const PITCH_RATES = { ale: 0.75, highGravityAle: 1.0, lager: 1.5, highGravityLager: 2.0 } as const;

/**
 * Cells needed in billions: rate (M/mL/°P) · V(mL) · °P / 1000 = rate · V(L) · °P.
 */
export function pitchRate(og: number, volumeL: number, rateMillionPerMlPerPlato: number = PITCH_RATES.ale): number {
  return rateMillionPerMlPerPlato * volumeL * sgToPlato(og);
}

/** Viability loss for liquid yeast: ~0.7%/day (≈21%/month). Source: Mr Malty pitch-rate calculator (J. Zainasheff). */
export const LIQUID_VIABILITY_LOSS_PER_DAY = 0.007;

/** Viability fraction (0–1) of a liquid pack, given manufacture date and today. Floors at 0. */
export function liquidViability(mfgDate: Date, today: Date): number {
  const days = Math.max(0, (today.getTime() - mfgDate.getTime()) / 86_400_000);
  return Math.max(0, 1 - LIQUID_VIABILITY_LOSS_PER_DAY * days);
}

/**
 * Viable cells (billions) in dry yeast. Default 6e9 cells/g: manufacturers typically guarantee
 * ≥6×10⁹ viable cells/g at packaging (Fermentis, Lallemand datasheets); fresh packs are often higher.
 */
export function dryPackCells(grams: number, cellsPerGram = 6e9): number {
  return (grams * cellsPerGram) / 1e9;
}

export interface StarterInput {
  starterVolumeL: number;
  starterGravity: number;
  initialCellsBillion: number;
  aeration: 'stir-plate' | 'shaken' | 'none';
}

/**
 * Final cell count (billions) of a starter, Braukaiser stir-plate model:
 * growth per gram of extract = 1.4 B/g when inoculation < 1.4 B/g,
 * otherwise max(0, 2.33 − 0.67 · inoculation) B/g.
 * Shaken / no-aeration starters are approximated as 50% / 35% of stir-plate growth (rough, not from a fitted model).
 * Source: K. Troester, "Yeast growth in starters" (braukaiser.com, 2011).
 */
export function starterGrowth(input: StarterInput): { finalCellsBillion: number; growthBillion: number; extractG: number; inoculationRate: number } {
  const plato = sgToPlato(input.starterGravity);
  const extractG = (input.starterVolumeL * 1000 * input.starterGravity * plato) / 100;
  const inoculationRate = input.initialCellsBillion / extractG;
  const perGram = inoculationRate < 1.4 ? 1.4 : Math.max(0, 2.33 - 0.67 * inoculationRate);
  const aerationFactor = input.aeration === 'stir-plate' ? 1 : input.aeration === 'shaken' ? 0.5 : 0.35;
  const growthBillion = perGram * extractG * aerationFactor;
  return { finalCellsBillion: input.initialCellsBillion + growthBillion, growthBillion, extractG, inoculationRate };
}

/** Packs required to reach `requiredBillions`, given cells per fresh pack and viability (0–1). */
export function packsNeeded(requiredBillions: number, cellsPerPackBillion: number, viability = 1): number {
  const perPack = cellsPerPackBillion * viability;
  if (perPack <= 0) return Infinity;
  return Math.ceil(requiredBillions / perPack - 1e-9);
}

export interface StarterStep {
  volumeL: number;
  gravity: number;
  aeration: StarterInput['aeration'];
}

export interface StarterStepResult extends StarterStep {
  startCellsBillion: number;
  finalCellsBillion: number;
  growthBillion: number;
  extractG: number;
  inoculationRate: number;
}

/**
 * Multi-step starter (typically 1–3 steps): each step is fed with the cells harvested from the
 * previous one (decant and step up), using {@link starterGrowth} per step.
 */
export function starterSteps(initialCellsBillion: number, steps: readonly StarterStep[]): StarterStepResult[] {
  const out: StarterStepResult[] = [];
  let cells = initialCellsBillion;
  for (const step of steps) {
    if (step.volumeL <= 0) continue;
    const r = starterGrowth({ starterVolumeL: step.volumeL, starterGravity: step.gravity, initialCellsBillion: cells, aeration: step.aeration });
    out.push({ ...step, startCellsBillion: cells, ...r });
    cells = r.finalCellsBillion;
  }
  return out;
}
