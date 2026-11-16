/**
 * Caffeine dosing for functional drinks: pure caffeine through a stock solution, or caffeine
 * extracted from a natural source (yerba mate, guaraná, coffee, tea).
 *
 * Source contents are TYPICAL ranges from the literature; real content varies by lot, origin and
 * process, and extraction varies with time, temperature and grind. Measure (e.g. HPLC) before selling.
 * Reference figures: EFSA (2015) — 200 mg single dose and 400 mg/day are of no safety concern for
 * healthy adults (not children, not pregnancy); EU Regulation 1169/2011 requires a "high caffeine
 * content" statement above 150 mg/L. Check your own jurisdiction's rules.
 */

/** Approximate caffeine solubility in water at 25 °C, g/L. */
export const CAFFEINE_SOLUBILITY_G_PER_L = 20;
/** EFSA single-dose reference for healthy adults, mg. */
export const CAFFEINE_SINGLE_DOSE_MG = 200;
/** EFSA daily reference for healthy adults, mg. */
export const CAFFEINE_DAILY_MG = 400;
/** Concentration above which the EU (and others) require a "high caffeine" warning, mg/L. */
export const CAFFEINE_HIGH_LABEL_MG_PER_L = 150;
/** Default extraction efficiency for a hot infusion, %. */
export const CAFFEINE_DEFAULT_EXTRACTION_PCT = 70;

export interface CaffeineSource {
  id: string;
  name: string;
  /** Typical caffeine, % of dry mass. */
  pct: number;
  /** Typical range, % of dry mass. */
  min: number;
  max: number;
}

export const CAFFEINE_SOURCES: readonly CaffeineSource[] = [
  { id: 'yerba-mate', name: 'Yerba mate', pct: 1.2, min: 0.7, max: 2 },
  { id: 'guarana', name: 'Guaraná en polvo', pct: 3.5, min: 2.5, max: 5 },
  { id: 'cafe-arabica', name: 'Café arábica tostado', pct: 1.2, min: 1, max: 1.5 },
  { id: 'cafe-robusta', name: 'Café robusta tostado', pct: 2.2, min: 1.7, max: 2.6 },
  { id: 'te-negro', name: 'Té negro', pct: 3, min: 2.5, max: 3.5 },
  { id: 'te-verde', name: 'Té verde', pct: 2.5, min: 2, max: 3 },
];

const pos = (v: number | undefined, fallback = 0): number => (v !== undefined && Number.isFinite(v) && v > 0 ? v : fallback);

export interface CaffeineDoseInput {
  targetMgPerL: number;
  volumeL: number;
  /** Stock solution concentration, g/L. */
  stockGPerL: number;
  /** Serving size, mL. */
  servingMl: number;
}

export interface CaffeineDoseResult {
  /** Pure caffeine to weigh, g. */
  caffeineG: number;
  /** Stock solution to add to the batch, mL. */
  stockMl: number;
  /** Caffeine per serving, mg. */
  mgPerServing: number;
  warnings: string[];
}

/** Common warnings for a drink at `mgPerL` served in `servingMl`. */
export function caffeineWarnings(mgPerL: number, servingMl: number): string[] {
  const warnings: string[] = [];
  const perServing = (mgPerL * servingMl) / 1000;
  if (perServing > CAFFEINE_SINGLE_DOSE_MG) {
    warnings.push(
      `Cada porción tiene ${Math.round(perServing)} mg: supera los ${CAFFEINE_SINGLE_DOSE_MG} mg que EFSA toma como dosis única sin riesgo para adultos sanos.`,
    );
  }
  if (mgPerL > CAFFEINE_HIGH_LABEL_MG_PER_L) {
    warnings.push(
      `Más de ${CAFFEINE_HIGH_LABEL_MG_PER_L} mg/L: en muchas jurisdicciones (p. ej. la Unión Europea) obliga a advertir “alto contenido de cafeína” en la etiqueta.`,
    );
  }
  return warnings;
}

/** Pure caffeine for `targetMgPerL` in `volumeL`, dissolved first in a stock solution of `stockGPerL`. */
export function caffeineDose(input: CaffeineDoseInput): CaffeineDoseResult {
  const target = pos(input.targetMgPerL);
  const volumeL = pos(input.volumeL);
  const stock = pos(input.stockGPerL);
  const servingMl = pos(input.servingMl);
  const caffeineG = (target * volumeL) / 1000;
  const stockMl = stock > 0 ? (caffeineG / stock) * 1000 : NaN;
  const warnings = caffeineWarnings(target, servingMl);
  if (stock > CAFFEINE_SOLUBILITY_G_PER_L) {
    warnings.unshift(
      `La solución madre de ${stock} g/L supera la solubilidad de la cafeína (~${CAFFEINE_SOLUBILITY_G_PER_L} g/L a 25 °C): no se va a disolver toda. Usá más agua o agua caliente y verificá que no quede sedimento.`,
    );
  }
  return { caffeineG, stockMl, mgPerServing: (target * servingMl) / 1000, warnings };
}

export interface CaffeineSourceInput {
  /** Id from CAFFEINE_SOURCES; ignored when `customPct` is given. */
  sourceId?: string;
  /** Caffeine % of dry mass, overrides the source. */
  customPct?: number;
  /** Extraction efficiency, %. Default 70 (hot). */
  extractionPct?: number;
  volumeL: number;
}

function sourcePct(input: CaffeineSourceInput): number {
  if (input.customPct !== undefined && Number.isFinite(input.customPct)) return Math.min(100, Math.max(0, input.customPct));
  return CAFFEINE_SOURCES.find((s) => s.id === input.sourceId)?.pct ?? NaN;
}

function extraction(input: CaffeineSourceInput): number {
  const e = input.extractionPct;
  return e === undefined || !Number.isFinite(e) ? CAFFEINE_DEFAULT_EXTRACTION_PCT : Math.min(100, Math.max(0, e));
}

/** Caffeine in the drink, mg/L, from `massG` of a source: mass × % × extraction / volume. */
export function caffeineFromSource(input: CaffeineSourceInput & { massG: number }): number {
  const volumeL = pos(input.volumeL);
  if (volumeL <= 0) return NaN;
  return (pos(input.massG) * 1000 * (sourcePct(input) / 100) * (extraction(input) / 100)) / volumeL;
}

/** Source mass, g, for `targetMgPerL` (inverse of caffeineFromSource). */
export function sourceMassForTarget(input: CaffeineSourceInput & { targetMgPerL: number }): number {
  const yieldMgPerG = 1000 * (sourcePct(input) / 100) * (extraction(input) / 100);
  if (!(yieldMgPerG > 0)) return NaN;
  return (pos(input.targetMgPerL) * pos(input.volumeL)) / yieldMgPerG;
}
