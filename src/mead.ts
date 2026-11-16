/**
 * Mead, cider and country-wine basics: honey for a target OG, sugar additions (chaptalization,
 * backsweetening), staggered nutrient additions and sulfite dosing.
 *
 * Nutrient and sulfite figures are GUIDELINES compiled from public meadmaking/winemaking practice;
 * follow the manufacturer's datasheet for the product you actually use.
 */
import { PPG_TO_PKL } from './gravity.js';
import { sgToBrix } from './units.js';

/** Honey potential, ppg (≈ 1.035 SG for 1 lb in 1 US gal; honey is ~80–82% sugar, ~17–18% water). */
export const HONEY_PPG = 35;
/** Honey density ≈ 1.42 kg/L. */
export const HONEY_KG_PER_L = 1.42;
/** Sucrose potential, ppg, and volume it occupies once dissolved (≈ 0.63 L/kg, density 1.59). */
export const SUCROSE_PPG_MEAD = 46.2;
export const SUCROSE_L_PER_KG = 0.63;

const pts = (sg: number) => (sg - 1) * 1000;

/**
 * Honey for `targetOg` in a final must of `volumeL`: kg = pts·V/(ppg·8.3454). Water to add = V − kg/1.42
 * (honey adds its own volume).
 */
export function honeyForOg(targetOg: number, volumeL: number, honeyPpg = HONEY_PPG): { honeyKg: number; waterL: number } {
  const honeyKg = (pts(targetOg) * volumeL) / (honeyPpg * PPG_TO_PKL);
  return { honeyKg, waterL: Math.max(0, volumeL - honeyKg / HONEY_KG_PER_L) };
}

export interface SugarSpec {
  ppg: number;
  /** Volume added per kg once dissolved, L/kg. */
  litersPerKg: number;
}
export const SUGAR_SPECS: Record<'sucrose' | 'honey' | 'dextrose', SugarSpec> = {
  sucrose: { ppg: SUCROSE_PPG_MEAD, litersPerKg: SUCROSE_L_PER_KG },
  honey: { ppg: HONEY_PPG, litersPerKg: 1 / HONEY_KG_PER_L },
  dextrose: { ppg: 42, litersPerKg: 0.65 },
};

/**
 * Sugar to raise `volumeL` from `currentSg` to `targetSg` (chaptalization or backsweetening),
 * counting the volume the sugar adds: t·(V + l·kg) = c·V + ppg·8.3454·kg ⇒ kg = V(t − c)/(ppg·8.3454 − t·l).
 */
export function sugarToRaiseGravity(currentSg: number, targetSg: number, volumeL: number, sugar: SugarSpec = SUGAR_SPECS.sucrose): { kg: number; finalVolumeL: number } {
  const t = pts(targetSg);
  const c = pts(currentSg);
  if (t <= c) return { kg: 0, finalVolumeL: volumeL };
  const kg = (volumeL * (t - c)) / (sugar.ppg * PPG_TO_PKL - t * sugar.litersPerKg);
  return { kg, finalVolumeL: volumeL + kg * sugar.litersPerKg };
}

export type NitrogenNeed = 'low' | 'medium' | 'high';
/** Yeast nitrogen requirement multipliers on Brix×10 (low 0.75, medium 0.90, high 1.25). */
export const NITROGEN_FACTOR: Record<NitrogenNeed, number> = { low: 0.75, medium: 0.9, high: 1.25 };
/**
 * Effective YAN credited to Fermaid-O in TOSNA-style plans: 1 g per US gallon ≈ 50 ppm (≈ 189 ppm per g/L),
 * i.e. total g = Brix·10·factor/50 per gallon. Manufacturer datasheets give a lower "YAN equivalent"
 * (≈ 48 mg/L at 0.4 g/L, counting organic nitrogen as ~3× DAP), so this is a community guideline, not a lab value.
 */
export const FERMAID_O_PPM_PER_G_PER_L = 50 * 3.785411784;
/** Go-Ferm (rehydration nutrient) dose per gram of dry yeast. */
export const GOFERM_G_PER_G_YEAST = 1.25;

export interface NutrientAddition {
  label: string;
  /** Hours after pitch; null for the 1/3 sugar break. */
  hours: number | null;
  fermaidOG: number;
}

export interface NutrientPlan {
  yanTargetPpm: number;
  totalFermaidOG: number;
  goFermG: number;
  additions: NutrientAddition[];
  /** Gravity at the 1/3 sugar break. */
  oneThirdBreakSg: number;
  /** Informational notes (e.g. high single-addition dose). */
  notes: string[];
}

/** Fermaid-O per single addition above which the manufacturer's usual maximum is exceeded, g/L. */
export const FERMAID_O_MAX_ADDITION_G_PER_L = 0.5;

/**
 * Staggered organic nutrient plan (TOSNA-style): YAN target = Brix·10·factor; Fermaid-O total =
 * YAN·V/189; four equal additions at 24 h, 48 h, 72 h and the 1/3 sugar break.
 * Version '3.0' adds Go-Ferm for rehydration (1.25 g/g of yeast); '2.0' leaves it at 0.
 * Guideline only: the published TOSNA protocols include caveats (yeast, temperature, max doses).
 */
export function tosnaPlan(og: number, volumeL: number, need: NitrogenNeed, yeastG: number, version: '2.0' | '3.0' = '2.0', fg = 1.0): NutrientPlan {
  const brix = sgToBrix(og, 1);
  const yanTargetPpm = brix * 10 * NITROGEN_FACTOR[need];
  const totalFermaidOG = (yanTargetPpm * volumeL) / FERMAID_O_PPM_PER_G_PER_L;
  const each = totalFermaidOG / 4;
  const notes: string[] = [];
  if (volumeL > 0 && each / volumeL > FERMAID_O_MAX_ADDITION_G_PER_L) {
    notes.push(
      `Cada adición de Fermaid-O es de ${(each / volumeL).toFixed(2)} g/L, por encima de ~${FERMAID_O_MAX_ADDITION_G_PER_L} g/L: conviene repartirla en más adiciones o complementar con otra fuente de nitrógeno.`,
    );
  }
  return {
    notes,
    yanTargetPpm,
    totalFermaidOG,
    goFermG: version === '3.0' ? yeastG * GOFERM_G_PER_G_YEAST : 0,
    oneThirdBreakSg: og - (og - fg) / 3,
    additions: [
      { label: '24 h', hours: 24, fermaidOG: each },
      { label: '48 h', hours: 48, fermaidOG: each },
      { label: '72 h', hours: 72, fermaidOG: each },
      { label: '1/3 de azúcar consumida', hours: null, fermaidOG: each },
    ],
  };
}

/** SO₂ released by potassium metabisulfite, mass fraction (≈ 57.6%). */
export const KMETA_SO2_FRACTION = 0.576;
/** Potassium metabisulfite per Campden tablet, g (common 0.44 g; check the package). */
export const CAMPDEN_KMETA_G = 0.44;
/** First pKa of SO₂ in wine-like solutions used for the molecular/free relation. */
export const SO2_PKA = 1.81;

/** Free SO₂ (mg/L) that gives `molecularPpm` (default 0.8) at `pH`: free = molecular·(1 + 10^(pH − 1.81)). */
export function freeSo2ForMolecular(pH: number, molecularPpm = 0.8): number {
  return molecularPpm * (1 + Math.pow(10, pH - SO2_PKA));
}

/** K-meta and Campden tablets to raise free SO₂ from `currentFreePpm` to the target for `pH`. */
export function sulfiteDose(volumeL: number, pH: number, currentFreePpm = 0, molecularPpm = 0.8): { targetFreePpm: number; kmetaG: number; campdenTablets: number } {
  const targetFreePpm = freeSo2ForMolecular(pH, molecularPpm);
  const so2Mg = Math.max(0, targetFreePpm - currentFreePpm) * volumeL;
  const kmetaG = so2Mg / 1000 / KMETA_SO2_FRACTION;
  return { targetFreePpm, kmetaG, campdenTablets: kmetaG / CAMPDEN_KMETA_G };
}
