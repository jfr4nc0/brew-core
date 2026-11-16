/**
 * Brewing water chemistry: salts, alkalinity, acids and a simplified mash pH estimate.
 * All ion concentrations in ppm (mg/L).
 */
import type { MaltType } from './gravity.js';
import { ebcToLovibond } from './color.js';

export interface WaterProfile {
  ca: number;
  mg: number;
  na: number;
  so4: number;
  cl: number;
  hco3: number;
}

export type Ion = keyof WaterProfile;

/** Molar masses g/mol (IUPAC standard atomic weights). */
const M = { Ca: 40.078, Mg: 24.305, Na: 22.99, Cl: 35.453, SO4: 96.06, HCO3: 61.017, H2O: 18.015 } as const;

export type SaltId = 'gypsum' | 'calciumChloride' | 'epsom' | 'sodiumChloride' | 'bakingSoda' | 'chalk' | 'slakedLime';

export interface Salt {
  id: SaltId;
  name: string;
  formula: string;
  molarMass: number;
  /** ppm of each ion per 1 g dissolved in 1 L. */
  ppmPerGramPerLiter: Partial<WaterProfile>;
  caveat?: string;
}

function salt(id: SaltId, name: string, formula: string, molarMass: number, ions: Partial<Record<Ion, number>>, caveat?: string): Salt {
  const ppm: Partial<WaterProfile> = {};
  for (const [ion, gPerMol] of Object.entries(ions) as Array<[Ion, number]>) ppm[ion] = (gPerMol / molarMass) * 1000;
  return { id, name, formula, molarMass, ppmPerGramPerLiter: ppm, caveat };
}

/**
 * Brewing salts with stoichiometric ion yields. Source: stoichiometry from molar masses;
 * see also Palmer & Kaminski, "Water: A Comprehensive Guide for Brewers" (2013).
 */
export const SALTS: Record<SaltId, Salt> = {
  gypsum: salt('gypsum', 'Gypsum', 'CaSO4·2H2O', M.Ca + M.SO4 + 2 * M.H2O, { ca: M.Ca, so4: M.SO4 }),
  calciumChloride: salt('calciumChloride', 'Calcium chloride (dihydrate)', 'CaCl2·2H2O', M.Ca + 2 * M.Cl + 2 * M.H2O, { ca: M.Ca, cl: 2 * M.Cl }),
  epsom: salt('epsom', 'Epsom salt', 'MgSO4·7H2O', M.Mg + M.SO4 + 7 * M.H2O, { mg: M.Mg, so4: M.SO4 }),
  sodiumChloride: salt('sodiumChloride', 'Table salt (non-iodized)', 'NaCl', M.Na + M.Cl, { na: M.Na, cl: M.Cl }),
  bakingSoda: salt('bakingSoda', 'Baking soda', 'NaHCO3', M.Na + M.HCO3, { na: M.Na, hco3: M.HCO3 }),
  chalk: salt('chalk', 'Chalk', 'CaCO3', 100.087, { ca: M.Ca, hco3: 2 * M.HCO3 },
    'Barely soluble in water; in the mash only part of it dissolves (often ~50%). Values assume full dissolution as Ca(HCO3)2.'),
  slakedLime: salt('slakedLime', 'Slaked lime (pickling lime)', 'Ca(OH)2', 74.093, { ca: M.Ca, hco3: 2 * M.HCO3 },
    'Strongly alkaline; alkalinity expressed as HCO3 equivalent (2 eq/mol). Handle with care.'),
};

/** Ions (ppm) added by `grams` of `salt` dissolved in `volumeL`. */
export function saltContribution(saltId: SaltId, grams: number, volumeL: number): WaterProfile {
  const p = SALTS[saltId].ppmPerGramPerLiter;
  const k = grams / volumeL;
  return { ca: (p.ca ?? 0) * k, mg: (p.mg ?? 0) * k, na: (p.na ?? 0) * k, so4: (p.so4 ?? 0) * k, cl: (p.cl ?? 0) * k, hco3: (p.hco3 ?? 0) * k };
}

export interface SaltAddition {
  salt: SaltId;
  grams: number;
}

/** Source profile plus salt additions dissolved in `volumeL`. */
export function applyAdditions(profile: WaterProfile, additions: readonly SaltAddition[], volumeL: number): WaterProfile {
  return additions.reduce<WaterProfile>((acc, a) => {
    const c = saltContribution(a.salt, a.grams, volumeL);
    return { ca: acc.ca + c.ca, mg: acc.mg + c.mg, na: acc.na + c.na, so4: acc.so4 + c.so4, cl: acc.cl + c.cl, hco3: acc.hco3 + c.hco3 };
  }, { ...profile });
}

/** Total alkalinity as ppm CaCO3: HCO3 · 50.04/61.017. */
export function alkalinityAsCaCO3(hco3: number): number {
  return (hco3 * 50.043) / M.HCO3;
}

/**
 * Residual alkalinity (Kolbach), ppm as CaCO3:
 * RA = Alk − (Ca_hardness/3.5 + Mg_hardness/7) = Alk − Ca/1.4 − Mg/1.7 (Ca, Mg as ion ppm).
 * Source: P. Kolbach (1953); Palmer & Kaminski, Water (2013).
 */
export function residualAlkalinity(w: Pick<WaterProfile, 'ca' | 'mg' | 'hco3'>): number {
  return alkalinityAsCaCO3(w.hco3) - w.ca / 1.4 - w.mg / 1.7;
}

/** Sulfate-to-chloride ratio (Infinity when chloride is 0 and sulfate > 0). */
export function so4ClRatio(w: Pick<WaterProfile, 'so4' | 'cl'>): number {
  if (w.cl === 0) return w.so4 === 0 ? 0 : Infinity;
  return w.so4 / w.cl;
}

export type AcidId = 'lactic88' | 'phosphoric10' | 'phosphoric85';

/**
 * Acid strengths in mEq per mL at mash pH (~5.4).
 * lactic 88% (ρ 1.209, M 90.08, fully dissociated at mash pH) ≈ 11.8 mEq/mL;
 * phosphoric acid counted as monoprotic at mash pH: 85% (ρ 1.685) ≈ 14.6 mEq/mL, 10% (ρ 1.053) ≈ 1.07 mEq/mL.
 * Source: densities from supplier data sheets; method per Palmer & Kaminski, Water (2013).
 */
export const ACIDS: Record<AcidId, { name: string; mEqPerMl: number }> = {
  lactic88: { name: 'Lactic acid 88%', mEqPerMl: (1.209 * 0.88 * 1000) / 90.08 },
  phosphoric10: { name: 'Phosphoric acid 10%', mEqPerMl: (1.053 * 0.1 * 1000) / 97.994 },
  phosphoric85: { name: 'Phosphoric acid 85%', mEqPerMl: (1.685 * 0.85 * 1000) / 97.994 },
};

/** mL of acid to neutralise `alkalinityReductionPpmCaCO3` (ppm as CaCO3) in `volumeL`: mEq = ppm/50·V. */
export function acidAddition(alkalinityReductionPpmCaCO3: number, volumeL: number, acid: AcidId): number {
  const mEq = (alkalinityReductionPpmCaCO3 / 50.043) * volumeL;
  return mEq / ACIDS[acid].mEqPerMl;
}

/** Equivalent weights (g/eq → mg/mEq) for the ion balance. */
const EQ_WEIGHT: Record<Ion, number> = { ca: M.Ca / 2, mg: M.Mg / 2, na: M.Na, so4: M.SO4 / 2, cl: M.Cl, hco3: M.HCO3 };

/** Cation/anion balance in mEq/L; reports profiles that are not physically consistent (|error| > 10%). */
export function ionBalance(w: WaterProfile): { cationsMeqL: number; anionsMeqL: number; errorPct: number; balanced: boolean } {
  const cations = w.ca / EQ_WEIGHT.ca + w.mg / EQ_WEIGHT.mg + w.na / EQ_WEIGHT.na;
  const anions = w.so4 / EQ_WEIGHT.so4 + w.cl / EQ_WEIGHT.cl + w.hco3 / EQ_WEIGHT.hco3;
  const total = cations + anions;
  const errorPct = total === 0 ? 0 : ((cations - anions) / total) * 100;
  return { cationsMeqL: cations, anionsMeqL: anions, errorPct, balanced: Math.abs(errorPct) <= 10 };
}

export interface MashGristItem {
  amountKg: number;
  colorEbc: number;
  maltType?: MaltType;
}

/** Assumed malt buffering capacity, mEq/(kg·pH). Typical base malts measure ≈ 30–50. Source: Troester (braukaiser.com). */
export const MALT_BUFFER_MEQ_PER_KG_PH = 40;
/** Acidity of acidulated malt, mEq/kg (≈2.5–3% lactic acid by weight). */
export const ACID_MALT_MEQ_PER_KG = 300;

/**
 * Distilled-water mash pH by malt type (simplified):
 * base/wheat ≈ 5.72 (slightly lower with color), crystal ≈ 5.22 − 0.00504·°L, roast ≈ 4.71,
 * unmalted adjuncts/sugars ≈ 5.8 with ~no buffering contribution.
 * Source: K. Troester, "The effect of brewing water and grist composition on the pH of the mash" (braukaiser.com, 2009).
 */
export function distilledWaterPh(item: MashGristItem): number {
  const lovibond = ebcToLovibond(item.colorEbc);
  switch (item.maltType ?? 'base') {
    case 'crystal':
      return 5.22 - 0.00504 * lovibond;
    case 'roast':
      return 4.71;
    case 'adjunct':
    case 'sugar':
      return 5.8;
    case 'acidulated':
      return 5.72;
    default:
      return Math.max(5.4, 5.72 - 0.004 * Math.max(0, lovibond - 2));
  }
}

export interface MashPhEstimate {
  ph: number;
  distilledWaterPh: number;
  /** pH shift caused by the water's residual alkalinity. */
  raShift: number;
  /** pH shift from acid malt and explicit acid additions. */
  acidShift: number;
  /** ± uncertainty of this model in pH units. */
  uncertainty: number;
}

/**
 * Simplified mash pH estimate (±0.1–0.2): mass-weighted distilled-water pH of the grist, shifted by the
 * water's residual alkalinity and acid additions through a linear buffer model:
 * ΔpH = (RA/50 · V_mash − acid_mEq) / (Σkg · 40 mEq/(kg·pH)).
 * It is a planning estimate only — always measure a cooled sample with a calibrated pH meter.
 */
export function estimateMashPh(grist: readonly MashGristItem[], water: WaterProfile, mashVolumeL: number, extraAcidMeq = 0): MashPhEstimate {
  // Sugars and unmalted adjuncts have ~no buffering (see distilledWaterPh), so they do not move the mash pH.
  const buffered = grist.filter((g) => g.maltType !== 'sugar' && g.maltType !== 'adjunct');
  const kg = buffered.reduce((s, g) => s + g.amountKg, 0);
  if (kg <= 0) throw new Error('grist must contain malt');
  const diPh = buffered.reduce((s, g) => s + distilledWaterPh(g) * g.amountKg, 0) / kg;
  const buffer = kg * MALT_BUFFER_MEQ_PER_KG_PH;
  const raMeq = (residualAlkalinity(water) / 50.043) * mashVolumeL;
  const acidMeq = buffered.filter((g) => g.maltType === 'acidulated').reduce((s, g) => s + g.amountKg * ACID_MALT_MEQ_PER_KG, 0) + extraAcidMeq;
  const raShift = raMeq / buffer;
  const acidShift = -acidMeq / buffer;
  return { ph: diPh + raShift + acidShift, distilledWaterPh: diPh, raShift, acidShift, uncertainty: 0.15 };
}
