/**
 * Reference ingredient and equipment data.
 *
 * All ingredient values are TYPICAL figures compiled from public manufacturer/maltster/grower
 * information and common brewing references. Real lots vary: always prefer the certificate of
 * analysis (malt color/extract, hop alpha acids) or the yeast datasheet for the lot you use.
 */
import type { Fermentable } from './gravity.js';
import type { EquipmentProfile } from './volumes.js';
import type { Yeast } from './yeast.js';
import type { WaterProfile } from './water.js';

export type FermentableTemplate = Omit<Fermentable, 'amountKg'> & { id: string };

const grain = (id: string, name: string, potentialSg: number, colorEbc: number, maltType: Fermentable['maltType'] = 'base', fermentability?: number): FermentableTemplate => ({
  id, name, kind: 'grain', potentialSg, colorEbc, mashed: true, maltType, fermentability,
});

export const FERMENTABLES: readonly FermentableTemplate[] = [
  grain('pilsner', 'Pilsner malt', 1.037, 3.5),
  grain('pale-ale', 'Pale ale malt', 1.037, 6),
  grain('maris-otter', 'Maris Otter', 1.038, 6.5),
  grain('vienna', 'Vienna malt', 1.036, 8),
  grain('munich-light', 'Munich malt (light)', 1.037, 16),
  grain('munich-dark', 'Munich malt (dark)', 1.035, 25),
  grain('wheat-malt', 'Wheat malt', 1.038, 4, 'wheat'),
  grain('rye-malt', 'Rye malt', 1.035, 7, 'wheat'),
  grain('carapils', 'Carapils / dextrin malt', 1.033, 4, 'crystal', 0.5),
  grain('crystal-20', 'Crystal 20 L', 1.035, 52, 'crystal', 0.6),
  grain('crystal-40', 'Crystal 40 L', 1.034, 105, 'crystal', 0.6),
  grain('crystal-60', 'Crystal 60 L', 1.034, 158, 'crystal', 0.55),
  grain('crystal-120', 'Crystal 120 L', 1.033, 320, 'crystal', 0.5),
  grain('biscuit', 'Biscuit / amber malt', 1.035, 50),
  grain('melanoidin', 'Melanoidin malt', 1.037, 60),
  grain('chocolate', 'Chocolate malt', 1.028, 900, 'roast'),
  grain('carafa-special-2', 'Carafa Special II (dehusked)', 1.032, 1100, 'roast'),
  grain('roasted-barley', 'Roasted barley', 1.025, 1300, 'roast'),
  grain('black-malt', 'Black (patent) malt', 1.025, 1400, 'roast'),
  grain('acid-malt', 'Acidulated malt (~2–3% lactic)', 1.027, 5, 'acidulated'),
  { id: 'oats-flaked', name: 'Flaked oats', kind: 'adjunct', potentialSg: 1.033, colorEbc: 2.5, mashed: true, maltType: 'adjunct' },
  { id: 'wheat-flaked', name: 'Flaked wheat', kind: 'adjunct', potentialSg: 1.035, colorEbc: 3, mashed: true, maltType: 'adjunct' },
  { id: 'rice-flaked', name: 'Flaked rice', kind: 'adjunct', potentialSg: 1.04, colorEbc: 1, mashed: true, maltType: 'adjunct' },
  { id: 'corn-flaked', name: 'Flaked corn (maize)', kind: 'adjunct', potentialSg: 1.037, colorEbc: 1.5, mashed: true, maltType: 'adjunct' },
  { id: 'dextrose', name: 'Dextrose (corn sugar, monohydrate)', kind: 'sugar', potentialSg: 1.042, colorEbc: 0, mashed: false, maltType: 'sugar', fermentability: 1 },
  { id: 'sucrose', name: 'Sucrose (table sugar)', kind: 'sugar', potentialSg: 1.046, colorEbc: 0, mashed: false, maltType: 'sugar', fermentability: 1 },
  { id: 'candi-dark', name: 'Dark candi syrup', kind: 'sugar', potentialSg: 1.032, colorEbc: 350, mashed: false, maltType: 'sugar', fermentability: 1 },
  { id: 'honey', name: 'Honey', kind: 'sugar', potentialSg: 1.035, colorEbc: 3, mashed: false, maltType: 'sugar', fermentability: 0.95 },
  { id: 'lactose', name: 'Lactose', kind: 'sugar', potentialSg: 1.043, colorEbc: 0, mashed: false, maltType: 'sugar', fermentability: 0 },
  { id: 'maltodextrin', name: 'Maltodextrin', kind: 'sugar', potentialSg: 1.04, colorEbc: 0, mashed: false, maltType: 'sugar', fermentability: 0 },
  { id: 'dme-light', name: 'Dry malt extract (light)', kind: 'extract', potentialSg: 1.044, colorEbc: 8, mashed: false, maltType: 'sugar', fermentability: 0.65 },
  { id: 'lme-light', name: 'Liquid malt extract (light)', kind: 'extract', potentialSg: 1.036, colorEbc: 8, mashed: false, maltType: 'sugar', fermentability: 0.65 },
];

export interface HopVariety {
  id: string;
  name: string;
  origin: string;
  alphaMin: number;
  alphaMax: number;
  purpose: 'bittering' | 'aroma' | 'dual';
  aroma: readonly string[];
  /** false when the alpha range comes from a limited number of public sources. */
  verified?: boolean;
}

const hop = (id: string, name: string, origin: string, alphaMin: number, alphaMax: number, purpose: HopVariety['purpose'], aroma: string[], verified = true): HopVariety => ({
  id, name, origin, alphaMin, alphaMax, purpose, aroma, verified,
});

export const HOPS: readonly HopVariety[] = [
  hop('cascade-patagonia', 'Cascade (Patagonia)', 'AR', 5, 8, 'aroma', ['citrus', 'grapefruit', 'floral'], false),
  hop('mapuche', 'Mapuche', 'AR', 3, 5, 'aroma', ['floral', 'citrus', 'herbal'], false),
  hop('victoria-ar', 'Victoria', 'AR', 6, 9, 'dual', ['fruity', 'herbal'], false),
  hop('nugget-ar', 'Nugget (Patagonia)', 'AR', 10, 14, 'bittering', ['herbal', 'resin'], false),
  hop('spalt-ar', 'Spalt (Patagonia)', 'AR', 3, 6, 'aroma', ['spicy', 'herbal', 'noble'], false),
  hop('cascade', 'Cascade', 'US', 4.5, 7, 'aroma', ['citrus', 'grapefruit', 'floral']),
  hop('centennial', 'Centennial', 'US', 9.5, 11.5, 'dual', ['citrus', 'floral']),
  hop('chinook', 'Chinook', 'US', 12, 14, 'dual', ['pine', 'grapefruit', 'spicy']),
  hop('columbus', 'Columbus (CTZ)', 'US', 14, 18, 'bittering', ['resin', 'dank', 'pepper']),
  hop('amarillo', 'Amarillo', 'US', 8, 11, 'aroma', ['orange', 'citrus', 'floral']),
  hop('citra', 'Citra', 'US', 11, 14, 'dual', ['tropical', 'citrus', 'passion fruit']),
  hop('mosaic', 'Mosaic', 'US', 11.5, 13.5, 'dual', ['blueberry', 'tropical', 'pine']),
  hop('simcoe', 'Simcoe', 'US', 12, 14, 'dual', ['pine', 'passion fruit', 'earthy']),
  hop('el-dorado', 'El Dorado', 'US', 14, 16, 'dual', ['pear', 'watermelon', 'stone fruit']),
  hop('sabro', 'Sabro', 'US', 12, 16, 'dual', ['coconut', 'tangerine', 'cedar']),
  hop('willamette', 'Willamette', 'US', 4, 6, 'aroma', ['earthy', 'floral', 'fruity']),
  hop('magnum', 'Magnum (Hallertau)', 'DE', 12, 14, 'bittering', ['clean', 'mild']),
  hop('hallertau-mittelfrueh', 'Hallertau Mittelfrüh', 'DE', 3, 5.5, 'aroma', ['noble', 'floral', 'spicy']),
  hop('tettnang', 'Tettnang', 'DE', 3.5, 5.5, 'aroma', ['noble', 'herbal', 'spicy']),
  hop('spalt', 'Spalt', 'DE', 2.5, 5.5, 'aroma', ['noble', 'spicy', 'woody']),
  hop('perle', 'Perle', 'DE', 6, 9, 'dual', ['minty', 'spicy']),
  hop('hallertau-blanc', 'Hallertau Blanc', 'DE', 9, 12, 'aroma', ['white grape', 'passion fruit']),
  hop('mandarina-bavaria', 'Mandarina Bavaria', 'DE', 7, 10, 'aroma', ['tangerine', 'citrus']),
  hop('saaz', 'Saaz (Žatec)', 'CZ', 3, 4.5, 'aroma', ['noble', 'spicy', 'earthy']),
  hop('ekg', 'East Kent Goldings', 'UK', 4, 6.5, 'aroma', ['earthy', 'honey', 'floral']),
  hop('fuggle', 'Fuggle', 'UK', 3.5, 5.5, 'aroma', ['earthy', 'woody', 'mint']),
  hop('northern-brewer', 'Northern Brewer', 'DE/UK', 7, 10, 'dual', ['woody', 'mint', 'pine']),
  hop('galaxy', 'Galaxy', 'AU', 13.5, 15, 'dual', ['passion fruit', 'peach', 'citrus']),
  hop('nelson-sauvin', 'Nelson Sauvin', 'NZ', 12, 13, 'dual', ['white wine', 'gooseberry']),
  hop('motueka', 'Motueka', 'NZ', 6.5, 7.5, 'aroma', ['lime', 'tropical']),
];

const y = (id: string, name: string, lab: string, form: Yeast['form'], att: [number, number], temp: [number, number], flocculation: Yeast['flocculation'], alcoholTolerancePct: number, extra: Partial<Yeast> = {}): Yeast => ({
  id, name, lab, form, attenuationMin: att[0], attenuationMax: att[1], tempMinC: temp[0], tempMaxC: temp[1], flocculation, alcoholTolerancePct, ...extra,
});

/** Typical published manufacturer values (datasheets); temperature = recommended fermentation range. */
export const YEASTS: readonly Yeast[] = [
  y('us-05', 'SafAle US-05', 'Fermentis', 'dry', [78, 82], [18, 26], 'medium', 11),
  y('s-04', 'SafAle S-04', 'Fermentis', 'dry', [74, 82], [15, 20], 'high', 11),
  y('k-97', 'SafAle K-97', 'Fermentis', 'dry', [80, 84], [15, 20], 'medium', 11),
  y('wb-06', 'SafAle WB-06', 'Fermentis', 'dry', [86, 90], [18, 24], 'low', 11),
  y('be-134', 'SafAle BE-134', 'Fermentis', 'dry', [89, 93], [18, 28], 'low', 12, { diastaticus: true }),
  y('be-256', 'SafAle BE-256', 'Fermentis', 'dry', [82, 86], [15, 25], 'high', 11),
  y('t-58', 'SafAle T-58', 'Fermentis', 'dry', [72, 78], [15, 24], 'medium', 11),
  y('w-34-70', 'SafLager W-34/70', 'Fermentis', 'dry', [80, 84], [12, 18], 'high', 11),
  y('s-23', 'SafLager S-23', 'Fermentis', 'dry', [80, 84], [12, 18], 'high', 11),
  y('la-01', 'SafBrew LA-01', 'Fermentis', 'dry', [10, 25], [15, 25], 'medium', 2, { maltoseNegative: true, notes: 'Maltose-negative; attenuation depends on the glucose/sucrose content of the wort.' }),
  y('nottingham', 'LalBrew Nottingham', 'Lallemand', 'dry', [78, 84], [10, 22], 'high', 14),
  y('bry-97', 'LalBrew BRY-97 (West Coast)', 'Lallemand', 'dry', [78, 84], [15, 22], 'high', 13),
  y('verdant', 'LalBrew Verdant IPA', 'Lallemand', 'dry', [75, 82], [18, 22], 'medium-high', 10),
  y('belle-saison', 'LalBrew Belle Saison', 'Lallemand', 'dry', [86, 94], [15, 35], 'low', 15, { diastaticus: true }),
  y('diamond', 'LalBrew Diamond Lager', 'Lallemand', 'dry', [77, 83], [10, 15], 'high', 13),
  y('voss', 'LalBrew Voss Kveik', 'Lallemand', 'dry', [76, 82], [25, 40], 'very-high', 12),
  y('lona', 'LalBrew LoNa', 'Lallemand', 'dry', [10, 25], [17, 22], 'medium', 1, { maltoseNegative: true, notes: 'Maltose- and maltotriose-negative; for NA/low-alcohol beers.' }),
  y('hornindal', 'Hornindal Kveik (OYL-091)', 'Omega Yeast', 'liquid', [75, 82], [22, 37], 'medium-high', 12),
  y('wy1056', 'American Ale 1056', 'Wyeast', 'liquid', [73, 77], [16, 22], 'medium', 11),
  y('wy3068', 'Weihenstephan Weizen 3068', 'Wyeast', 'liquid', [73, 77], [18, 24], 'low', 10),
  y('wlp001', 'WLP001 California Ale', 'White Labs', 'liquid', [73, 80], [18, 23], 'medium', 11),
];

export const EQUIPMENT_PROFILES: readonly EquipmentProfile[] = [
  {
    id: 'vevor-hjeb-35a',
    name: 'VEVOR HJEB-35A all-in-one (30 L, BIAB basket, no pump)',
    maxVolumeL: 30,
    mashTunDeadspaceL: 0,
    kettleDeadspaceL: 1.5,
    // Estimate (verified: false): 1500 W lid off evaporates ≈ 2.0 L/h by heat balance; 2.5 L/h exceeded the element.
    boilOffLPerHour: 2.0,
    grainAbsorptionLPerKg: 0.8,
    trubLossL: 1.0,
    fermenterLossL: 0.5,
    heaterW: 1500,
    maxGrainKg: 5,
    coolingShrinkagePct: 4,
    hopAbsorptionLPer100g: 0.7,
    verified: false,
    notes: 'Capacity, heater and max grain from vendor info; deadspace, boil-off and losses are estimates pending measurement.',
  },
  {
    id: 'generic-biab-40',
    name: 'Generic BIAB kettle 40 L',
    maxVolumeL: 40,
    mashTunDeadspaceL: 0,
    kettleDeadspaceL: 1.0,
    boilOffLPerHour: 3.5,
    grainAbsorptionLPerKg: 0.7,
    trubLossL: 1.0,
    fermenterLossL: 0.5,
    heaterW: 3000,
    maxGrainKg: 8,
    coolingShrinkagePct: 4,
    hopAbsorptionLPer100g: 0.7,
    verified: false,
  },
  {
    id: 'three-vessel-50',
    name: 'Generic 3-vessel 50 L (HLT / mash tun / kettle)',
    maxVolumeL: 50,
    mashTunDeadspaceL: 2.0,
    kettleDeadspaceL: 2.0,
    boilOffLPerHour: 4.5,
    grainAbsorptionLPerKg: 1.0,
    trubLossL: 1.5,
    fermenterLossL: 1.0,
    heaterW: 5500,
    maxGrainKg: 15,
    coolingShrinkagePct: 4,
    hopAbsorptionLPer100g: 0.7,
    verified: false,
  },
  {
    id: 'solarpunk-plant-100-120',
    name: 'SolarPunk plant (100 L mash tun / 120 L kettle)',
    maxVolumeL: 120,
    mashTunVolumeL: 100,
    mashTunDeadspaceL: 3.0,
    kettleDeadspaceL: 3.0,
    boilOffLPerHour: 8,
    grainAbsorptionLPerKg: 0.9,
    trubLossL: 4.0,
    fermenterLossL: 3.0,
    heaterW: 9000,
    maxGrainKg: 30,
    coolingShrinkagePct: 4,
    hopAbsorptionLPer100g: 0.7,
    verified: false,
    notes: 'Design values; recalibrate with commissioning measurements.',
  },
];

export interface NamedWaterProfile extends WaterProfile {
  id: string;
  name: string;
  /** Historic city profiles are approximations; many published versions are not ion-balanced. */
  approximate: boolean;
  notes?: string;
}

/** Commonly cited brewing water profiles (ppm). Source: typical values from brewing literature (e.g. Palmer & Kaminski, Water). */
export const WATER_PROFILES: readonly NamedWaterProfile[] = [
  { id: 'distilled', name: 'Distilled', ca: 0, mg: 0, na: 0, so4: 0, cl: 0, hco3: 0, approximate: false },
  { id: 'ro', name: 'Reverse osmosis (typical)', ca: 1, mg: 0, na: 8, so4: 1, cl: 4, hco3: 16, approximate: true },
  { id: 'pilsen', name: 'Pilsen', ca: 7, mg: 2, na: 2, so4: 5, cl: 5, hco3: 15, approximate: true },
  { id: 'burton', name: 'Burton-on-Trent', ca: 295, mg: 45, na: 55, so4: 725, cl: 25, hco3: 300, approximate: true },
  { id: 'dublin', name: 'Dublin', ca: 118, mg: 4, na: 12, so4: 55, cl: 19, hco3: 319, approximate: true },
  { id: 'london', name: 'London', ca: 52, mg: 32, na: 86, so4: 32, cl: 34, hco3: 104, approximate: true },
  { id: 'munich', name: 'Munich', ca: 77, mg: 17, na: 4, so4: 18, cl: 8, hco3: 295, approximate: true },
  { id: 'vienna', name: 'Vienna', ca: 200, mg: 60, na: 8, so4: 125, cl: 12, hco3: 120, approximate: true },
  { id: 'dortmund', name: 'Dortmund', ca: 225, mg: 40, na: 60, so4: 120, cl: 60, hco3: 220, approximate: true },
  { id: 'edinburgh', name: 'Edinburgh', ca: 120, mg: 25, na: 55, so4: 140, cl: 65, hco3: 225, approximate: true },
  { id: 'buenos-aires', name: 'Buenos Aires (AySA, approx.)', ca: 25, mg: 8, na: 40, so4: 30, cl: 35, hco3: 110, approximate: true, notes: 'Unverified typical estimate for tap water; request a current lab analysis before using it for recipe design.' },
];
