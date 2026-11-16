/**
 * Generic brewery archetypes and production scale tiers, plus a builder that derives a complete {@link BrewSystem}
 * from a handful of answers (scale, kind of system, batch or kettle size, heat source, chiller, fermenters). Most
 * brewers run custom equipment: archetypes describe *how* a system works, never a brand, and every number is a
 * starting point to be calibrated on the real equipment (`verified: false`).
 *
 * Sources and assumptions (each derived value below is tagged HEURISTIC when it is a rule of thumb):
 * - Evaporation from the boil heat balance ({@link boilOffFromPower}, latent heat 2257 kJ/kg).
 * - Boil-off ≈ 8–10 %/h for homebrew kettles and ≈ 4–8 %/h commercially, lower in modern low-evaporation
 *   kettles: Palmer, *How To Brew* (4th ed.), ch. 8; Kunze, *Technology Brewing and Malting*, wort boiling.
 * - Grain absorption: lauter tun ≈ 1.0 L/kg (Palmer: 0.5 qt/lb ≈ 1.04 L/kg); squeezed BIAB bag 0.6–0.8 L/kg
 *   (BIABacus / community measurements); malt pipe ≈ 0.85 L/kg; mash filter presses the spent grain drier
 *   (≈ 65 % moisture vs ≈ 80 % from a lauter tun) ≈ 0.65 L/kg.
 * - Grain displacement 0.67 L/kg and mash thickness 2.6–3 L/kg for a lauter tun (Palmer ch. 15–16).
 * - Heat-source efficiencies: immersed element 0.98, induction / steam / thermal-oil jacket 0.85, gas burner 0.4.
 * - Wall heat loss: natural convection + radiation of a 60–100 °C steel wall ≈ 5 W/(m²·K) for a single-wall pot
 *   (h·A of an H = D cylinder with lid), ≈ 2 W/(m²·K) insulated (cooler, double wall, jacket with insulation).
 * - Commercial operation (brews per day, brews per tank, CIP, knockout time, packaging rates, losses as % of the
 *   brewlength): typical figures of craft and industrial brewhouses as described in Kunze and in the Brewers
 *   Association / MBAA technical literature; all are editable defaults.
 */
import { BOIL_SURFACE_W_PER_M2K, DEFAULT_CHILLER_UA, DEFAULT_WORT_FLOW_L_PER_MIN, LATENT_HEAT_J_PER_KG, PLAN_BOIL_POINT_C, vesselDiameterM, vesselSurfaceM2 } from './physics.js';
import type {
  BrewSystem,
  Chiller,
  ChillerKind,
  FermenterTempControl,
  HeatSource,
  HeatSourceKind,
  Kettle,
  MashTun,
  PackagingLine,
  ProductionDefaults,
  ProductionScale,
  SystemFermenter,
  SystemType,
  Vessel,
} from './types.js';

export type ArchetypeId =
  | 'biab'
  | 'all-in-one'
  | 'two-vessel'
  | 'three-vessel'
  | 'herms-rims'
  | 'extract'
  | 'pilot-plant'
  | 'brewhouse-2v'
  | 'brewhouse-4v'
  | 'mash-filter';

// ---------- scale tiers ----------

export interface ScaleTier {
  id: ProductionScale;
  label: string;
  /** Plain-language Spanish hint for the wizard. */
  hint: string;
  /** Typical brewlength (volume into the fermenter per brew), L. HEURISTIC, editable. */
  rangeL: [number, number];
  defaultBatchL: number;
  /** Archetypes offered at this scale, the first one is the default. */
  archetypes: ArchetypeId[];
  /** Kettle heat source; null = the archetype's own default (homebrew). */
  heat: HeatSourceKind | null;
  chiller: ChillerKind | null;
  tempControl: FermenterTempControl | null;
  /** Target boil-off, fraction of the kettle volume per hour. */
  boilOffFraction: number;
  /** Knockout (chilling the whole brew into the fermenter), min. */
  knockoutMin: number;
  production: Omit<ProductionDefaults, 'scale'>;
  /** Fermenter occupancy per lot (fermentation + maturation in a unitank + CIP), days: sizes the tank count. */
  tankCycleDays: number;
  packaging: { kind: PackagingLine['kind']; ratePerHour: number };
  /** Losses as % of the brewlength (null: homebrew liter formulas). */
  lossPct: { kettleDeadspace: number; trub: number; transfer: number; packaging: number } | null;
}

/**
 * Production tiers. All numbers are HEURISTIC defaults (editable in the editor): brewlength ranges as usually quoted
 * for nano/micro (1–5 hL), regional (5–20 hL), large craft (20–100 hL) and industrial (> 100 hL, up to ~1000 hL)
 * brewhouses; brews per day grow with the number of vessels that work in parallel.
 */
export const SCALE_TIERS: readonly ScaleTier[] = [
  {
    id: 'homebrew',
    label: 'Casera',
    hint: 'En casa o un club: una tanda por vez, 10 a 60 litros.',
    rangeL: [10, 60],
    defaultBatchL: 20,
    archetypes: ['biab', 'all-in-one', 'two-vessel', 'three-vessel', 'herms-rims', 'extract'],
    heat: null,
    chiller: null,
    tempControl: null,
    boilOffFraction: 0.09,
    knockoutMin: 20,
    production: { brewsPerDay: 1, brewsPerTank: 1, brewHours: 6, cipHours: 0.5, brewDaysPerWeek: 1 },
    tankCycleDays: 21,
    packaging: { kind: 'bottles', ratePerHour: 60 },
    lossPct: null,
  },
  {
    id: 'chica',
    label: 'Chica (nano / micro)',
    hint: 'Cervecería artesanal o brewpub: 1 a 5 hL por cocción (100–500 L), barriles y algo de lata.',
    rangeL: [100, 500],
    defaultBatchL: 300,
    archetypes: ['pilot-plant', 'brewhouse-2v', 'herms-rims', 'all-in-one'],
    heat: 'electric',
    chiller: 'glycol-plate',
    tempControl: 'glycol-jacket',
    boilOffFraction: 0.07,
    knockoutMin: 30,
    production: { brewsPerDay: 1, brewsPerTank: 2, brewHours: 8, cipHours: 1, brewDaysPerWeek: 3 },
    tankCycleDays: 16,
    packaging: { kind: 'kegs', ratePerHour: 30 },
    lossPct: { kettleDeadspace: 1, trub: 3, transfer: 1, packaging: 3 },
  },
  {
    id: 'mediana',
    label: 'Mediana',
    hint: 'Cervecería regional: 5 a 20 hL por cocción, 2 a 4 cocciones por día, línea de botellas o latas.',
    rangeL: [500, 2000],
    defaultBatchL: 1000,
    archetypes: ['pilot-plant', 'brewhouse-2v', 'brewhouse-4v'],
    heat: 'steam',
    chiller: 'glycol-plate',
    tempControl: 'glycol-jacket',
    boilOffFraction: 0.06,
    knockoutMin: 45,
    production: { brewsPerDay: 2, brewsPerTank: 2, brewHours: 5, cipHours: 1, brewDaysPerWeek: 5 },
    tankCycleDays: 16,
    packaging: { kind: 'cans', ratePerHour: 3000 },
    lossPct: { kettleDeadspace: 0.8, trub: 2.5, transfer: 0.8, packaging: 2.5 },
  },
  {
    id: 'grande',
    label: 'Grande',
    hint: 'Planta de 20 a 100 hL por cocción, 4 a 8 cocciones por día en turnos, tanques de varias cocciones.',
    rangeL: [2000, 10000],
    defaultBatchL: 5000,
    archetypes: ['brewhouse-4v', 'brewhouse-2v', 'pilot-plant'],
    heat: 'steam',
    chiller: 'glycol-plate',
    tempControl: 'glycol-jacket',
    boilOffFraction: 0.05,
    knockoutMin: 50,
    production: { brewsPerDay: 4, brewsPerTank: 4, brewHours: 3.5, cipHours: 0.5, brewDaysPerWeek: 5, packagingHoursPerDay: 16, packagingDaysPerWeek: 5 },
    tankCycleDays: 18,
    packaging: { kind: 'cans', ratePerHour: 15000 },
    lossPct: { kettleDeadspace: 0.5, trub: 2, transfer: 0.5, packaging: 2 },
  },
  {
    id: 'industrial',
    label: 'Industrial',
    hint: 'Más de 100 hL por cocción (hasta ~1000 hL), 6 a 12 cocciones por día, filtro de macerado.',
    rangeL: [10000, 100000],
    defaultBatchL: 50000,
    archetypes: ['mash-filter', 'brewhouse-4v'],
    heat: 'steam',
    chiller: 'glycol-plate',
    tempControl: 'glycol-jacket',
    boilOffFraction: 0.04,
    knockoutMin: 60,
    production: { brewsPerDay: 10, brewsPerTank: 4, brewHours: 2, cipHours: 0.3, brewDaysPerWeek: 6, packagingHoursPerDay: 20, packagingDaysPerWeek: 6 },
    tankCycleDays: 21,
    packaging: { kind: 'bottles', ratePerHour: 40000 },
    lossPct: { kettleDeadspace: 0.3, trub: 1.5, transfer: 0.3, packaging: 1.5 },
  },
];

export function findScaleTier(id: string | undefined): ScaleTier | undefined {
  return SCALE_TIERS.find((t) => t.id === id);
}

/** Tier whose range contains the brewlength (the nearest one outside every range). */
export function scaleForBatchL(batchL: number): ProductionScale {
  for (const t of SCALE_TIERS) if (batchL <= t.rangeL[1]) return t.id;
  return 'industrial';
}

// ---------- archetypes ----------

export interface SystemArchetype {
  id: ArchetypeId;
  /** Short Spanish label for the UI. */
  label: string;
  /** One-line Spanish description of how the system works. */
  description: string;
  type: SystemType;
  /** Kettle volume / batch into the fermenter (HEURISTIC, see {@link kettleForBatchL}). */
  kettleFactor: number;
  /** Separate hot liquor tank. */
  hlt: boolean;
  /** How the mash is heated: same vessel, none (infusion only), RIMS/HERMS loop or a heated jacket. */
  mashHeat: 'same-vessel' | 'none' | 'loop' | 'jacket';
  recirculation: NonNullable<MashTun['recirculation']>;
  falseBottom: boolean;
  grainAbsorptionLPerKg: number;
  /** Mash-tun volume per kg of grain, L/kg (sets the max grain of a separate mash vessel). */
  mashLPerKg: number;
  /** Insulated walls (cooler, double wall or insulated jacket). */
  insulated: boolean;
  defaultHeat: HeatSourceKind;
  defaultChiller: ChillerKind;
  defaultTempControl: FermenterTempControl;
  defaultBatchL: number;
  /** Typical batch range, L (guidance for the UI; the builder accepts any size). */
  batchRangeL: [number, number];
}

/** HEURISTIC: lauter-tun mash volume per kg of grain (2.6 L/kg thickness + 0.67 L/kg displacement + margin). */
const LAUTER_L_PER_KG = 3.5;

/**
 * The generic archetypes. Kettle factors are HEURISTIC and were checked with {@link maxBatchVolumeL} so that the
 * derived system holds the requested batch at OG 1.050 / 72 % (test/system-archetypes.test.ts).
 */
export const SYSTEM_ARCHETYPES: readonly SystemArchetype[] = [
  {
    id: 'biab',
    label: 'BIAB: una olla y bolsa',
    description: 'Macerás con la bolsa en la misma olla donde hervís, con toda el agua de una vez.',
    type: 'biab',
    // Full-volume BIAB holds all the water plus the grain: ≈ 1.8× the batch (BIABacus rule of thumb).
    kettleFactor: 1.8,
    hlt: false,
    mashHeat: 'same-vessel',
    recirculation: 'none',
    falseBottom: false,
    grainAbsorptionLPerKg: 0.7,
    mashLPerKg: 5,
    insulated: false,
    defaultHeat: 'gas',
    defaultChiller: 'immersion',
    defaultTempControl: 'none',
    defaultBatchL: 20,
    batchRangeL: [5, 60],
  },
  {
    id: 'all-in-one',
    label: 'Todo en uno con bomba',
    description: 'Olla eléctrica con tubo de malta, falso fondo y bomba de recirculación.',
    type: 'all-in-one',
    kettleFactor: 1.6,
    hlt: false,
    mashHeat: 'same-vessel',
    recirculation: 'pump',
    falseBottom: true,
    grainAbsorptionLPerKg: 0.85,
    mashLPerKg: 5,
    insulated: false,
    defaultHeat: 'electric',
    defaultChiller: 'immersion',
    defaultTempControl: 'none',
    defaultBatchL: 20,
    batchRangeL: [10, 200],
  },
  {
    id: 'two-vessel',
    label: 'Dos ollas: macerador + hervor',
    description: 'Macerador aislado (conservadora) sin fuego; la olla de hervor calienta el agua de empaste y lavado.',
    type: 'two-vessel',
    kettleFactor: 1.5,
    hlt: false,
    mashHeat: 'none',
    recirculation: 'none',
    falseBottom: true,
    grainAbsorptionLPerKg: 1.0,
    mashLPerKg: LAUTER_L_PER_KG,
    insulated: true,
    defaultHeat: 'gas',
    defaultChiller: 'immersion',
    defaultTempControl: 'none',
    defaultBatchL: 20,
    batchRangeL: [10, 100],
  },
  {
    id: 'three-vessel',
    label: 'Tres ollas: HLT, macerador y hervor',
    description: 'Tanque de agua caliente, macerador con falso fondo y olla de hervor, lavado continuo.',
    type: 'three-vessel',
    kettleFactor: 1.5,
    hlt: true,
    mashHeat: 'none',
    recirculation: 'none',
    falseBottom: true,
    grainAbsorptionLPerKg: 1.0,
    mashLPerKg: LAUTER_L_PER_KG,
    insulated: false,
    defaultHeat: 'gas',
    defaultChiller: 'counterflow',
    defaultTempControl: 'fridge',
    defaultBatchL: 40,
    batchRangeL: [20, 200],
  },
  {
    id: 'herms-rims',
    label: 'HERMS / RIMS',
    description: 'Tres recipientes con recirculación del macerado por un serpentín en el HLT (HERMS) o una resistencia en línea (RIMS).',
    type: 'herms',
    kettleFactor: 1.5,
    hlt: true,
    mashHeat: 'loop',
    recirculation: 'herms',
    falseBottom: true,
    grainAbsorptionLPerKg: 1.0,
    mashLPerKg: LAUTER_L_PER_KG,
    insulated: true,
    defaultHeat: 'electric',
    defaultChiller: 'plate',
    defaultTempControl: 'chamber-heat-cool',
    defaultBatchL: 50,
    batchRangeL: [20, 500],
  },
  {
    id: 'extract',
    label: 'Extracto o macerado parcial',
    description: 'Extracto de malta con granos especiales en bolsa; una olla en la hornalla.',
    type: 'extract-stovetop',
    kettleFactor: 1.5,
    hlt: false,
    mashHeat: 'same-vessel',
    recirculation: 'none',
    falseBottom: false,
    grainAbsorptionLPerKg: 0.7,
    mashLPerKg: 16,
    insulated: false,
    defaultHeat: 'gas',
    defaultChiller: 'immersion',
    defaultTempControl: 'none',
    defaultBatchL: 20,
    batchRangeL: [5, 40],
  },
  {
    id: 'pilot-plant',
    label: 'Planta de 3 recipientes',
    description: 'HLT, macerador-filtro encamisado y olla de hervor con whirlpool; enfriado con placas y glicol.',
    type: 'plant',
    kettleFactor: 1.35,
    hlt: true,
    mashHeat: 'jacket',
    recirculation: 'pump',
    falseBottom: true,
    grainAbsorptionLPerKg: 1.0,
    mashLPerKg: LAUTER_L_PER_KG,
    insulated: true,
    defaultHeat: 'steam',
    defaultChiller: 'glycol-plate',
    defaultTempControl: 'glycol-jacket',
    defaultBatchL: 300,
    batchRangeL: [100, 5000],
  },
  {
    id: 'brewhouse-2v',
    label: 'Sala de 2 recipientes',
    description: 'Macerador-filtro (cuba de filtración) y olla-whirlpool, con tanque de agua caliente aparte.',
    type: 'plant',
    kettleFactor: 1.35,
    hlt: true,
    mashHeat: 'jacket',
    recirculation: 'pump',
    falseBottom: true,
    grainAbsorptionLPerKg: 1.0,
    mashLPerKg: LAUTER_L_PER_KG,
    insulated: true,
    defaultHeat: 'steam',
    defaultChiller: 'glycol-plate',
    defaultTempControl: 'glycol-jacket',
    defaultBatchL: 1000,
    batchRangeL: [200, 5000],
  },
  {
    id: 'brewhouse-4v',
    label: 'Sala de 4 recipientes',
    description: 'Macerador, cuba de filtración, olla y whirlpool separados: cocciones superpuestas, varias por día.',
    type: 'plant',
    kettleFactor: 1.3,
    hlt: true,
    mashHeat: 'jacket',
    recirculation: 'pump',
    falseBottom: true,
    // A well-drained lauter tun leaves ≈ 0.9 L/kg in the spent grain.
    grainAbsorptionLPerKg: 0.9,
    mashLPerKg: LAUTER_L_PER_KG,
    insulated: true,
    defaultHeat: 'steam',
    defaultChiller: 'glycol-plate',
    defaultTempControl: 'glycol-jacket',
    defaultBatchL: 5000,
    batchRangeL: [1000, 50000],
  },
  {
    id: 'mash-filter',
    label: 'Sala con filtro de macerado',
    description: 'Macerador, filtro prensa de macerado en lugar de cuba, olla y whirlpool: más extracto y más cocciones por día.',
    type: 'plant',
    kettleFactor: 1.3,
    hlt: true,
    mashHeat: 'jacket',
    recirculation: 'pump',
    falseBottom: false,
    grainAbsorptionLPerKg: 0.65,
    // Mash filters take thicker mashes (≈ 2.3 L/kg + displacement).
    mashLPerKg: 3,
    insulated: true,
    defaultHeat: 'steam',
    defaultChiller: 'glycol-plate',
    defaultTempControl: 'glycol-jacket',
    defaultBatchL: 50000,
    batchRangeL: [10000, 100000],
  },
];

export function findArchetype(id: string): SystemArchetype | undefined {
  return SYSTEM_ARCHETYPES.find((a) => a.id === id);
}

/** Archetypes offered at a scale (in the tier's order). */
export function archetypesForScale(scale: ProductionScale): SystemArchetype[] {
  const tier = findScaleTier(scale) ?? SCALE_TIERS[0];
  return tier.archetypes.map((id) => findArchetype(id)!).filter(Boolean);
}

export interface BuildSystemAnswers {
  archetype: ArchetypeId;
  /** Production tier; inferred from the batch (or the archetype) when absent. */
  scale?: ProductionScale;
  /** Volume into the fermenter per brew (brewlength), L. Derived from `kettleL`, the scale or the archetype when absent. */
  batchL?: number;
  /** Kettle (boil) volume, L. Derived from `batchL` when absent. */
  kettleL?: number;
  /** Heat source of the kettle (and HLT). `powerW`: electrical W or burner/jacket duty W (gas kW × 1000). Derived when absent. */
  heat?: { kind: HeatSourceKind; powerW?: number };
  /** Only for 'herms-rims'. Default 'herms'. */
  recirculation?: 'herms' | 'rims';
  chiller?: ChillerKind;
  fermenters?: { count?: number; volumeL?: number; tempControl?: FermenterTempControl };
  packaging?: PackagingLine['kind'];
  /** Operation overrides (brews per day, brews per tank, brew days per week…). */
  production?: Partial<Omit<ProductionDefaults, 'scale'>>;
  /** Room temperature, °C (boil heat balance and tap-water estimate). Default 20. */
  ambientC?: number;
  /** Tap water temperature, °C. Default ambient − 4 °C (same as the simulator). */
  tapWaterC?: number;
  id?: string;
  name?: string;
}

/** Heat-source efficiency by kind (same values the editor uses when the kind changes). */
export const HEAT_SOURCE_EFFICIENCY: Record<HeatSourceKind, number> = {
  electric: 0.98,
  induction: 0.85,
  steam: 0.85,
  'thermal-oil': 0.85,
  gas: 0.4,
  none: 0,
};

/** HEURISTIC: wall heat-transfer coefficient, W/(m²·K) of the closed vessel area (single wall / insulated). */
export const WALL_LOSS_W_PER_M2K = { bare: 5, insulated: 2 } as const;

const round = (n: number, step: number) => Math.round(n / step) * step;
const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const pos = (n: number | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Pot and tank sizes: steps of 5 L up to 100 L, 10 L to 300 L, 50 L to 1000 L, 1 hL to 100 hL, then 10 hL. Rounds up. */
export function niceVesselSizeL(liters: number): number {
  const step = liters <= 100 ? 5 : liters <= 300 ? 10 : liters <= 1000 ? 50 : liters <= 10000 ? 100 : 1000;
  return Math.max(step, Math.ceil(liters / step - 1e-9) * step);
}

/**
 * Kettle volume that fits a batch with this archetype, L: HEURISTIC factor + 3 L for the fixed losses (deadspace,
 * trub floor) that dominate tiny batches, rounded up to a nice size.
 */
export function kettleForBatchL(archetype: SystemArchetype, batchL: number, scale: ProductionScale = 'homebrew'): number {
  // At home a commercial layout still needs the homebrew margin (proportionally bigger losses): at least 1.5×.
  const factor = scale === 'homebrew' ? Math.max(archetype.kettleFactor, 1.5) : archetype.kettleFactor;
  return niceVesselSizeL(batchL * factor + 3);
}

/** Closed area (walls + bottom + lid) of an H = D cylinder, m². */
function closedAreaM2(volumeL: number): number {
  const d = vesselDiameterM({ volumeL });
  return 1.5 * Math.PI * d * d;
}

/** Lid-on heat-loss coefficient h·A, W/K (HEURISTIC wall coefficient). */
export function vesselLossWPerK(volumeL: number, insulated: boolean): number {
  return round1(closedAreaM2(volumeL) * (insulated ? WALL_LOSS_W_PER_M2K.insulated : WALL_LOSS_W_PER_M2K.bare));
}

/** Heat lost at a rolling boil through the walls and the open surface, W (same terms as {@link boilOffFromPower}). */
function boilLossesW(volumeL: number, lossWPerK: number, ambientC: number): number {
  const dT = PLAN_BOIL_POINT_C - ambientC;
  return lossWPerK * dT + BOIL_SURFACE_W_PER_M2K * vesselSurfaceM2({ volumeL }) * dT;
}

/** Target boil-off for a kettle at a scale, L/h (HEURISTIC %/h of the kettle volume, lid off). */
export function targetBoilOffLPerHour(kettleL: number, scale: ProductionScale = 'homebrew'): number {
  return kettleL * (findScaleTier(scale) ?? SCALE_TIERS[0]).boilOffFraction;
}

/**
 * Nominal power that boils `kettleL` at the scale's target boil-off with the lid off, W, rounded up to 500 W
 * (1 kW above 10 kW, 10 kW above 100 kW): P = (losses + evaporation · 2257 kJ/kg / 3600) / η.
 */
export function suggestedPowerW(kettleL: number, kind: HeatSourceKind, opts: { insulated?: boolean; scale?: ProductionScale; ambientC?: number } = {}): number {
  if (kind === 'none') return 0;
  const losses = boilLossesW(kettleL, vesselLossWPerK(kettleL, opts.insulated ?? false), opts.ambientC ?? 20);
  const evapW = (targetBoilOffLPerHour(kettleL, opts.scale) * LATENT_HEAT_J_PER_KG) / 3600;
  const gross = (losses + evapW) / HEAT_SOURCE_EFFICIENCY[kind];
  const step = gross > 100000 ? 10000 : gross > 10000 ? 1000 : 500;
  return Math.ceil(gross / step) * step;
}

/**
 * Power % during the rolling boil that gives the target boil-off: brewers throttle an oversized element or burner
 * after the hot break. 100 when the source is just enough (or too weak), never below 40 % (HEURISTIC), steps of 5 %.
 */
function boilPowerPctFor(kettleL: number, heat: HeatSource, lossWPerK: number, ambientC: number, scale: ProductionScale): number {
  const net = heat.powerW * heat.efficiency;
  if (net <= 0) return 100;
  const needed = boilLossesW(kettleL, lossWPerK, ambientC) + (targetBoilOffLPerHour(kettleL, scale) * LATENT_HEAT_J_PER_KG) / 3600;
  return clamp(Math.ceil(((needed / net) * 100) / 5) * 5, 40, 100);
}

/** HEURISTIC: fermenter sizes sold for homebrew/craft, L. Larger volumes use {@link niceVesselSizeL}. */
const FERMENTER_SIZES_L = [10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100, 120, 150, 200, 250, 300, 400, 500, 650, 800, 1000, 1200, 1500, 2000];

function fermenterVolumeFor(lotL: number, headspacePct: number): number {
  const needed = lotL / (1 - headspacePct / 100);
  return FERMENTER_SIZES_L.find((s) => s >= needed - 1e-9) ?? niceVesselSizeL(needed);
}

/**
 * Fermenter thermal numbers by control kind (HEURISTIC): fridge ≈ 2 W per liter (min 40 W), chamber with heater
 * 2.5 W/L cooling + 1 W/L heating, glycol jacket ≈ 10 W/L up to 20 hL and ≈ 6 W/L above (bigger tanks crash
 * slower per liter). Heat loss scales with the surface: 2.5 W/K for a 20 L bucket, 4 W/K for an insulated 150 L
 * jacketed FV (∝ V^(2/3)).
 */
function fermenterFor(volumeL: number, count: number, tempControl: FermenterTempControl, commercial: boolean): SystemFermenter {
  const cooling =
    tempControl === 'fridge'
      ? Math.max(40, 2 * volumeL)
      : tempControl === 'chamber-heat-cool'
        ? Math.max(60, 2.5 * volumeL)
        : tempControl === 'glycol-jacket'
          ? (volumeL <= 2000 ? 10 : 6) * volumeL
          : 0;
  const heating = tempControl === 'chamber-heat-cool' ? Math.max(25, volumeL) : 0;
  const jacketed = tempControl === 'glycol-jacket';
  const lossWPerK = jacketed ? 4 * Math.pow(volumeL / 150, 2 / 3) : 2.5 * Math.pow(volumeL / 20, 2 / 3);
  const label: Record<FermenterTempControl, string> = {
    none: '',
    swamp: ' en batea',
    fridge: ' en heladera',
    'chamber-heat-cool': ' en cámara',
    'glycol-jacket': ' con camisa de glicol',
  };
  const size = volumeL >= 1000 ? `${round1(volumeL / 100)} hL` : `${volumeL} L`;
  return {
    name: `${commercial ? 'Unitanque (CCT)' : 'Fermentador'} ${size}${label[tempControl]}`,
    volumeL,
    // HEURISTIC: 20 % free space for an ale krausen (lagers need ≈ 15 %).
    headspacePct: 20,
    count,
    tempControl,
    coolingW: Math.round(cooling),
    heatingW: Math.round(heating),
    lossWPerK: round1(Math.max(0.5, lossWPerK)),
  };
}

function chillerFor(kind: ChillerKind, batchL: number, tapC: number, tier: ScaleTier): Chiller {
  if (kind === 'none') return { kind, coolantTempC: tapC, flowLPerMin: 1 };
  const glycol = kind === 'glycol-plate';
  const commercial = tier.id !== 'homebrew';
  if (commercial && kind !== 'immersion') {
    // Commercial knockout: the whole brew through a plate HX in `knockoutMin` (two-stage: cold liquor / city water
    // then glycol, modeled as one stage at the glycol temperature). HEURISTIC UA ≈ 600 W/K per L/min of wort.
    const wortFlow = round1(batchL / tier.knockoutMin);
    return {
      kind,
      coolantTempC: glycol ? 2 : tapC,
      flowLPerMin: round1(1.5 * wortFlow),
      uaWPerK: Math.max(DEFAULT_CHILLER_UA[kind], Math.round((600 * wortFlow) / 25) * 25),
      wortFlowLPerMin: Math.max(DEFAULT_WORT_FLOW_L_PER_MIN[kind], wortFlow),
    };
  }
  const ch: Chiller = {
    kind,
    // Glycol loop ≈ 2 °C; tap water as given (default ambient − 4 °C).
    coolantTempC: glycol ? 2 : tapC,
    // HEURISTIC: coolant flow grows with the batch (a garden hose gives 8–12 L/min).
    flowLPerMin: round1(clamp(6 + 0.1 * batchL, 6, glycol ? 60 : 40)),
  };
  // HEURISTIC: exchanger size scales with the batch above the homebrew defaults (immersion coil length, plate count).
  const uaPerL = kind === 'immersion' ? 8 : kind === 'counterflow' ? 12 : kind === 'plate' ? 15 : 40;
  const ua = Math.max(DEFAULT_CHILLER_UA[kind], uaPerL * batchL);
  if (ua > DEFAULT_CHILLER_UA[kind]) ch.uaWPerK = Math.round(ua / 25) * 25;
  if (kind !== 'immersion') {
    // Chill the whole batch in ≈ 10 min at most, never below the kind default.
    const wf = Math.max(DEFAULT_WORT_FLOW_L_PER_MIN[kind], batchL / 10);
    if (wf > DEFAULT_WORT_FLOW_L_PER_MIN[kind]) ch.wortFlowLPerMin = round1(wf);
  }
  return ch;
}

const HEAT_NAMES: Record<HeatSourceKind, string> = {
  electric: 'eléctrica',
  induction: 'a inducción',
  gas: 'a gas',
  steam: 'a vapor',
  'thermal-oil': 'con aceite térmico',
  none: 'sin fuego',
};

/** Volume label: liters below 10 hL, hectoliters above. */
export function formatVolumeL(liters: number): string {
  if (Math.abs(liters) >= 1000) return `${round1(liters / 100).toString().replace('.', ',')} hL`;
  return `${round1(liters).toString().replace('.', ',')} L`;
}

/**
 * Builds a complete, unverified {@link BrewSystem} from a few answers. Pure and deterministic. Every derived value
 * is a documented heuristic or comes from the physics helpers; the result always passes {@link sanitizeSystem}
 * unchanged. Calibrate it with a measured batch afterwards.
 */
export function buildSystem(answers: BuildSystemAnswers): BrewSystem {
  const a = findArchetype(answers.archetype) ?? SYSTEM_ARCHETYPES[0];
  const ambientC = Number.isFinite(answers.ambientC) ? (answers.ambientC as number) : 20;
  const tapC = clamp(Number.isFinite(answers.tapWaterC) ? (answers.tapWaterC as number) : ambientC - 4, -5, 40);

  // Scale: given, else from the batch/kettle, else the first tier that offers the archetype.
  const homebrewOnly = SCALE_TIERS[0].archetypes.includes(a.id) && !SCALE_TIERS.slice(1).some((t) => t.archetypes.includes(a.id));
  const sizeHint = pos(answers.batchL) ? answers.batchL : pos(answers.kettleL) ? answers.kettleL / a.kettleFactor : undefined;
  const scale: ProductionScale =
    findScaleTier(answers.scale)?.id ??
    (homebrewOnly ? 'homebrew' : sizeHint !== undefined ? scaleForBatchL(sizeHint) : (SCALE_TIERS.find((t) => t.archetypes.includes(a.id))?.id ?? 'homebrew'));
  const tier = findScaleTier(scale)!;
  const commercial = scale !== 'homebrew';

  let batchL: number;
  let kettleL: number;
  if (pos(answers.kettleL)) {
    kettleL = round1(answers.kettleL);
    batchL = pos(answers.batchL) ? answers.batchL : Math.max(1, Math.floor((kettleL - 3) / a.kettleFactor));
  } else {
    batchL = pos(answers.batchL) ? answers.batchL : answers.scale ? tier.defaultBatchL : a.defaultBatchL;
    kettleL = kettleForBatchL(a, batchL, scale);
  }

  const insulatedKettle = a.insulated && a.id !== 'two-vessel';
  // Commercial tiers: the tier's source (steam from mediana up); an all-in-one stays electric.
  const heatKind = answers.heat?.kind ?? (commercial && tier.heat ? (a.mashHeat === 'same-vessel' ? 'electric' : tier.heat) : a.defaultHeat);
  const kettleLoss = vesselLossWPerK(kettleL, insulatedKettle);
  const powerW = heatKind === 'none' ? 0 : pos(answers.heat?.powerW) ? answers.heat.powerW : suggestedPowerW(kettleL, heatKind, { scale, ambientC, insulated: insulatedKettle });
  const heat: HeatSource = { kind: heatKind, powerW, efficiency: HEAT_SOURCE_EFFICIENCY[heatKind] };
  const assumptions: string[] = [];
  if (!pos(answers.heat?.powerW) && heatKind !== 'none') {
    assumptions.push(`potencia sugerida ${powerW >= 10000 ? `${round1(powerW / 1000)} kW` : `${powerW} W`} para ~${Math.round(tier.boilOffFraction * 100)} %/h de evaporación`);
  }

  const pct = tier.lossPct;
  // HEURISTIC homebrew: liquid below the outlet ≈ 0.5 L + 2.5 % of the kettle; break + hop trub ≈ 0.3 L + 3.5 % of the
  // batch. Commercial: % of the brewlength (whirlpool cone, hold-up in pipes) from the tier.
  const kettleDeadspace = round1(pct ? (pct.kettleDeadspace / 100) * batchL : 0.5 + 0.025 * kettleL);
  const trubLossL = round1(pct ? (pct.trub / 100) * batchL : 0.3 + 0.035 * batchL);
  const whirlpool = batchL >= 50 || commercial;

  const kettle: Kettle = {
    id: 'kettle',
    name: a.mashHeat === 'same-vessel' ? `Olla ${formatVolumeL(kettleL)}` : `Olla de hervor${whirlpool && commercial ? ' / whirlpool' : ''} ${formatVolumeL(kettleL)}`,
    volumeL: kettleL,
    deadspaceL: kettleDeadspace,
    heat: { ...heat },
    lossWPerK: kettleLoss,
    lid: 'off',
    boilOffMode: 'from-power',
    boilPowerPct: boilPowerPctFor(kettleL, heat, kettleLoss, ambientC, scale),
    trubLossL,
    // Pellet hops retain ≈ 0.7 L per 100 g (Palmer / BeerSmith default 0.6–0.8).
    hopAbsorptionLPer100g: 0.7,
    whirlpool,
  };
  if (kettle.boilPowerPct === 100) delete kettle.boilPowerPct;

  const singleVessel = a.mashHeat === 'same-vessel';
  // Separate mash vessel: same size as the kettle at home; ≈ kettle / 1.2 commercially (the kettle also holds sparge).
  const mashL = singleVessel ? kettleL : niceVesselSizeL(commercial ? kettleL / 1.2 : kettleL);
  const recirc = a.id === 'herms-rims' ? (answers.recirculation ?? 'herms') : a.recirculation;
  let mashHeat: HeatSource;
  if (singleVessel) mashHeat = { ...heat };
  else if (a.mashHeat === 'loop' && recirc === 'herms') {
    // HERMS: heat goes through the HLT coil, limited by the exchanger (≈ 60 % of the HLT element reaches the mash).
    mashHeat = { kind: heat.kind, powerW: heat.powerW, efficiency: round1(HEAT_SOURCE_EFFICIENCY[heat.kind] * 0.6 * 100) / 100 };
  } else if (a.mashHeat === 'loop') {
    // RIMS: in-line element, HEURISTIC ≈ 30 W per liter of mash tun, 1.5–5.5 kW (more above that).
    mashHeat = { kind: 'electric', powerW: round(Math.max(1500, 30 * mashL), 500), efficiency: 0.95 };
  } else if (a.mashHeat === 'jacket') {
    // Jacketed mash vessel: HEURISTIC ≈ half the kettle duty (mash steps at ~1 °C/min).
    mashHeat = { kind: heat.kind, powerW: round(heat.powerW / 2, 500), efficiency: heat.efficiency };
  } else mashHeat = { kind: 'none', powerW: 0, efficiency: 0 };

  // Max grain: full-volume single vessel ≈ 0.2 kg per liter of pot (basket/bag limit); extract steeps ≈ 0.06 kg/L;
  // separate mash vessel = volume / archetype L/kg (HEURISTIC).
  const maxGrainKg = round1(a.id === 'extract' ? 0.06 * kettleL : singleVessel ? 0.2 * kettleL : mashL / a.mashLPerKg);
  const mashName =
    a.id === 'mash-filter' ? `Macerador ${formatVolumeL(mashL)} + filtro de macerado` : a.id === 'brewhouse-4v' ? `Macerador ${formatVolumeL(mashL)} + cuba filtro` : `Macerador ${formatVolumeL(mashL)}`;
  const mashTun: MashTun = {
    id: 'mash',
    name: singleVessel ? (a.id === 'biab' || a.id === 'extract' ? `Olla ${formatVolumeL(kettleL)} (bolsa)` : `Tubo de malta en olla ${formatVolumeL(kettleL)}`) : mashName,
    volumeL: mashL,
    // Bag or malt pipe drains into the same pot: no deadspace. Lauter tun: HEURISTIC 0.5 L + 3 % (≈ 1.5 % commercially,
    // under the false bottom and in the grant); a mash filter drains almost completely (0.5 %).
    deadspaceL: singleVessel ? 0 : round1(a.id === 'mash-filter' ? 0.005 * mashL : commercial ? 0.015 * mashL : 0.5 + 0.03 * mashL),
    heat: mashHeat,
    lossWPerK: singleVessel ? kettleLoss : vesselLossWPerK(mashL, a.insulated || a.mashHeat === 'none'),
    lid: 'on',
    recirculation: recirc,
    falseBottom: a.falseBottom,
    grainAbsorptionLPerKg: a.grainAbsorptionLPerKg,
    maxGrainKg,
  };

  const chillerKind = answers.chiller ?? (commercial && tier.chiller && !singleVessel ? tier.chiller : a.defaultChiller);
  const chiller = chillerFor(chillerKind, batchL, tapC, tier);
  const inline = chillerKind === 'counterflow' || chillerKind === 'plate' || chillerKind === 'glycol-plate';

  const prod: ProductionDefaults = { scale, batchL: round1(batchL), ...tier.production };
  for (const k of ['brewsPerDay', 'brewsPerTank', 'brewHours', 'cipHours', 'brewDaysPerWeek', 'packagingHoursPerDay', 'packagingDaysPerWeek'] as const) {
    const v = answers.production?.[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) prod[k] = k === 'brewHours' || k === 'cipHours' || k === 'packagingHoursPerDay' ? v : Math.max(1, Math.round(v));
  }
  prod.brewDaysPerWeek = Math.min(7, prod.brewDaysPerWeek);
  if (prod.packagingDaysPerWeek !== undefined) prod.packagingDaysPerWeek = Math.min(7, prod.packagingDaysPerWeek);
  if (prod.packagingHoursPerDay !== undefined) prod.packagingHoursPerDay = clamp(prod.packagingHoursPerDay, 0.1, 24);

  const fv = answers.fermenters ?? {};
  // Tanks hold `brewsPerTank` brews (multiples of the brewlength, CCT/unitanks commercially).
  const lotL = batchL * prod.brewsPerTank;
  const fvVolume = pos(fv.volumeL) ? fv.volumeL : fermenterVolumeFor(commercial ? lotL : batchL / Math.max(1, pos(fv.count) ? Math.round(fv.count) : 1), 20);
  // HEURISTIC count: enough tanks for one tank cycle at the planned brew rate, + 1 spare (commercial).
  const lotsPerWeek = (prod.brewDaysPerWeek * prod.brewsPerDay) / prod.brewsPerTank;
  const count = pos(fv.count) ? Math.round(fv.count) : commercial ? Math.ceil((lotsPerWeek * tier.tankCycleDays) / 7) + 1 : 1;
  const fermenter = fermenterFor(fvVolume, count, fv.tempControl ?? (commercial && tier.tempControl ? tier.tempControl : a.defaultTempControl), commercial);

  const pkKind = answers.packaging ?? (commercial ? tier.packaging.kind : batchL > 40 ? 'kegs' : 'bottles');
  const unit = pkKind === 'kegs' ? (commercial ? 30 : 19) : pkKind === 'cans' ? 0.473 : pkKind === 'bottles' && scale === 'industrial' ? 1 : 0.5;
  // HEURISTIC rates: hand bottling 60/h, kegs 6/h at home; tier line rate commercially (kegs: units/h).
  const homeRate = pkKind === 'kegs' ? 6 : pkKind === 'cans' ? 300 : pkKind === 'mixed' ? 40 : 60;
  const tierRate = pkKind === tier.packaging.kind ? tier.packaging.ratePerHour : pkKind === 'kegs' ? Math.max(30, tier.packaging.ratePerHour / 100) : tier.packaging.ratePerHour;
  const packaging: PackagingLine = {
    kind: pkKind,
    // HEURISTIC: yeast cake + lines ≈ 0.2 L + 3 % of the batch at home; tier % of the tank lot commercially.
    lossL: round1(pct ? (pct.packaging / 100) * lotL : 0.2 + 0.03 * batchL),
    ratePerHour: commercial ? tierRate : homeRate,
    unitVolumeL: unit,
  };
  // HEURISTIC: one bright tank (one lot each) per ~3 fermenters.
  if (commercial) packaging.brightTanks = { volumeL: fermenterVolumeFor(lotL, 5), count: Math.max(1, Math.ceil(count / 3)) };

  const transferLossL = round1(pct ? (pct.transfer / 100) * batchL : (a.recirculation === 'pump' || a.hlt ? 0.3 : 0) + (inline ? 0.2 + 0.01 * batchL : 0));

  const system: BrewSystem = {
    id: answers.id ?? `${a.id}-${kettleL}`,
    name: answers.name ?? `${a.label.split(':')[0]} ${formatVolumeL(batchL)} (${HEAT_NAMES[heatKind]})`,
    type: a.id === 'herms-rims' && recirc === 'rims' ? 'rims' : a.type,
    mashTun,
    kettle,
    chiller,
    fermenters: [fermenter],
    packaging,
    // HEURISTIC homebrew: pump hold-up 0.3 L, in-line chiller 0.2 L + 1 % of the batch.
    transferLossL,
    coolingShrinkagePct: 4,
    production: prod,
    verified: false,
    notes: `Armado con el asistente (${tier.label}, ${a.label}, ${formatVolumeL(batchL)} por cocción). Valores estimados: ${[
      ...assumptions,
      `espacio muerto ${kettleDeadspace} L`,
      `trub ${trubLossL} L`,
      `absorción ${a.grainAbsorptionLPerKg} L/kg`,
      ...(commercial ? [`${prod.brewsPerDay} cocción(es)/día, ${prod.brewsPerTank} por tanque, CIP ${prod.cipHours} h`] : []),
    ].join(', ')}. Medilos y calibrá.`,
  };
  if (a.hlt) {
    // HLT: the kettle volume at home; ≈ 1.5× commercially (strike + sparge of the next brew).
    const hltL = niceVesselSizeL(commercial ? kettleL * 1.5 : kettleL);
    const hlt: Vessel = {
      id: 'hlt',
      name: a.mashHeat === 'loop' && recirc === 'herms' ? `HLT ${formatVolumeL(hltL)} con serpentín HERMS` : `HLT ${formatVolumeL(hltL)}`,
      volumeL: hltL,
      deadspaceL: round1(commercial ? 0.01 * hltL : 0.5 + 0.02 * hltL),
      heat: { ...heat },
      lossWPerK: vesselLossWPerK(hltL, a.insulated),
      lid: 'on',
    };
    system.hlt = hlt;
  }
  return system;
}

/** Default system of each archetype at its default batch size (id `generico-<archetype>`), for selectors. */
export const GENERIC_SYSTEMS: readonly BrewSystem[] = SYSTEM_ARCHETYPES.map((a) =>
  buildSystem({ archetype: a.id, id: `generico-${a.id}`, name: `Genérico: ${a.label} (${formatVolumeL(a.defaultBatchL)})` }),
);

/** Fallback system when nothing is selected: generic BIAB 20 L. */
export const DEFAULT_GENERIC_SYSTEM: BrewSystem = GENERIC_SYSTEMS[0];
