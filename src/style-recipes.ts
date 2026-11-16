/**
 * Style archetypes and a recipe generator: builds a starting recipe (grist, hops, yeast, mash and
 * fermentation schedule) for any style in {@link STYLE_CATALOG}, scaled to an equipment profile, and
 * produces inputs ready for `simulateBrewDay` / `simulateFermentation`.
 *
 * Archetypes are generic brewing practice (family defaults + per-style tweaks), not clones of commercial
 * recipes. Only ingredients present in FERMENTABLES / HOPS / YEASTS are used; missing ones fall back to the
 * closest available item and say so in `notes`.
 */
import { hopIbu, type Hop } from './bitterness.js';
import { estimateColorEbc, ebcToSrm } from './color.js';
import { EQUIPMENT_PROFILES, FERMENTABLES, HOPS, YEASTS, type FermentableTemplate } from './data.js';
import { abvSimple, estimateOg, requiredGrainForOg, wortFermentability, type Fermentable } from './gravity.js';
import type { BrewDayInput, FermentationInput, SimMashStep } from './simulation/types.js';
import { equipmentProfileFromSystem, isSingleVessel } from './system/convert.js';
import type { BrewSystem } from './system/types.js';
import { STYLE_CATALOG, type CatalogStyle, type StyleFamily } from './style-catalog.js';
import { waterBalance } from './volumes.js';
import { PITCH_RATES, dryPackCells, packsNeeded, pitchRate, type Yeast } from './yeast.js';

export interface ArchetypeGrist {
  fermentableName: string;
  percent: number;
}

export interface ArchetypeHop {
  hopName: string;
  use: Hop['use'];
  /** Boil / stand minutes; days for dry hop. */
  timeMin: number;
  /** Share of the remaining IBU (after fixed additions) taken by this addition. */
  ibuShare?: number;
  /** Fixed dose in grams per liter of batch. */
  gramsPerL?: number;
  /** Whirlpool stand temperature, °C (default 80). */
  whirlpoolTempC?: number;
}

export interface StyleArchetype {
  family: StyleFamily;
  grist: ArchetypeGrist[];
  hops: ArchetypeHop[];
  yeastName: string;
  mashSteps: SimMashStep[];
  fermentation: { tempScheduleC: { day: number; tempC: number }[]; durationDays: number; stopAtAbv?: number };
  boilMin: number;
  notes: string;
}

export interface StyleRecipe {
  style: CatalogStyle;
  targets: { og: number; ibu: number; srm: number; fgEstimate: number; abvEstimate: number };
  fermentables: Fermentable[];
  hops: Hop[];
  yeast: Yeast;
  brewDay: BrewDayInput;
  fermentation: FermentationInput;
  notes: string[];
  warnings: string[];
}

export interface RecipeForStyleOptions {
  equipmentId?: string;
  /** Full brewery system; wins over `equipmentId` and is passed on to `brewDay.system`. */
  system?: BrewSystem;
  batchVolumeL?: number;
  efficiency?: number;
  /** Position inside the style OG range, 0..1 (default 0.5). */
  ogPosition?: number;
  /** Position inside the style IBU range, 0..1 (default 0.5). */
  ibuPosition?: number;
  ambientC?: number;
}

// ---------------------------------------------------------------------------------------------
// Ingredient name lookups (throw at load time if an id disappears from data.ts).

const fname = (id: string): string => {
  const f = FERMENTABLES.find((x) => x.id === id);
  if (!f) throw new Error(`style-recipes: unknown fermentable id "${id}"`);
  return f.name;
};
const hname = (id: string): string => {
  const h = HOPS.find((x) => x.id === id);
  if (!h) throw new Error(`style-recipes: unknown hop id "${id}"`);
  return h.name;
};
const yname = (id: string): string => {
  const y = YEASTS.find((x) => x.id === id);
  if (!y) throw new Error(`style-recipes: unknown yeast id "${id}"`);
  return y.name;
};

const g = (id: string, percent: number): ArchetypeGrist => ({ fermentableName: fname(id), percent });
const bitter = (id: string, timeMin = 60): ArchetypeHop => ({ hopName: hname(id), use: 'boil', timeMin, ibuShare: 1 });
const late = (id: string, timeMin: number, gramsPerL: number): ArchetypeHop => ({ hopName: hname(id), use: 'boil', timeMin, gramsPerL });
const wp = (id: string, gramsPerL: number, whirlpoolTempC = 80): ArchetypeHop => ({ hopName: hname(id), use: 'whirlpool', timeMin: 20, gramsPerL, whirlpoolTempC });
const dry = (id: string, gramsPerL: number, days = 3): ArchetypeHop => ({ hopName: hname(id), use: 'dryhop', timeMin: days, gramsPerL });

const MASH_OUT: SimMashStep = { name: 'Mash-out', tempC: 76, durationMin: 10 };
const single = (tempC: number, durationMin = 60): SimMashStep[] => [{ name: 'Sacarificación', tempC, durationMin }, MASH_OUT];
const lagerStep: SimMashStep[] = [
  { name: 'Beta-amilasa', tempC: 63, durationMin: 40 },
  { name: 'Alfa-amilasa', tempC: 72, durationMin: 20 },
  MASH_OUT,
];
const weizenStep: SimMashStep[] = [
  { name: 'Descanso ferúlico', tempC: 45, durationMin: 15 },
  { name: 'Beta-amilasa', tempC: 63, durationMin: 35 },
  { name: 'Alfa-amilasa', tempC: 72, durationMin: 20 },
  MASH_OUT,
];
const witStep: SimMashStep[] = [{ name: 'Descanso proteico', tempC: 50, durationMin: 15 }, { name: 'Sacarificación', tempC: 66, durationMin: 60 }, MASH_OUT];

type Ferm = StyleArchetype['fermentation'];
const ale = (tempC: number, durationDays = 14, freeRiseC = 2): Ferm => ({ tempScheduleC: [{ day: 0, tempC }, { day: 4, tempC: tempC + freeRiseC }], durationDays });
/** Lager: primary, diacetyl rest at 16 °C, then lagering at 2 °C. */
const lager = (tempC = 12, restDay = 9, lagerDay = 13, durationDays = 35): Ferm => ({
  tempScheduleC: [{ day: 0, tempC }, { day: restDay, tempC: 16 }, { day: lagerDay, tempC: 2 }],
  durationDays,
});
const coldAle = (tempC = 16, coldDay = 10, durationDays = 28): Ferm => ({
  tempScheduleC: [{ day: 0, tempC }, { day: 6, tempC: tempC + 2 }, { day: coldDay, tempC: 2 }],
  durationDays,
});
const belgian = (durationDays = 21): Ferm => ({ tempScheduleC: [{ day: 0, tempC: 18 }, { day: 3, tempC: 21 }, { day: 6, tempC: 24 }], durationDays });
const saisonRamp: Ferm = { tempScheduleC: [{ day: 0, tempC: 20 }, { day: 2, tempC: 25 }, { day: 5, tempC: 28 }], durationDays: 14 };

// ---------------------------------------------------------------------------------------------
// Family defaults.

const FAMILY_DEFAULTS: Record<StyleFamily, Omit<StyleArchetype, 'family'>> = {
  'lager-pale': {
    grist: [g('pilsner', 92), g('munich-light', 4), g('carapils', 4)],
    hops: [bitter('magnum'), late('hallertau-mittelfrueh', 15, 0.8)],
    yeastName: yname('w-34-70'),
    mashSteps: lagerStep,
    fermentation: lager(),
    boilMin: 75,
    notes: 'Lager pálida: fermentá a 12 °C, descanso de diacetilo a 16 °C y lagereá frío varias semanas.',
  },
  'lager-amber': {
    grist: [g('vienna', 60), g('munich-light', 30), g('crystal-40', 6), g('melanoidin', 4)],
    hops: [bitter('magnum'), late('tettnang', 15, 0.8)],
    yeastName: yname('w-34-70'),
    mashSteps: lagerStep,
    fermentation: lager(),
    boilMin: 60,
    notes: 'Lager ámbar: malta Viena/Munich protagonista, fermentación fría y limpia.',
  },
  'lager-dark': {
    grist: [g('munich-dark', 45), g('pilsner', 40), g('crystal-60', 8), g('carafa-special-2', 7)],
    hops: [bitter('magnum'), late('hallertau-mittelfrueh', 15, 0.6)],
    yeastName: yname('w-34-70'),
    mashSteps: lagerStep,
    fermentation: lager(),
    boilMin: 60,
    notes: 'Lager oscura: Carafa descascarada para color sin astringencia.',
  },
  'ale-pale-american': {
    grist: [g('pale-ale', 88), g('crystal-20', 7), g('carapils', 5)],
    hops: [bitter('columbus'), late('cascade', 10, 1.5), wp('cascade', 2)],
    yeastName: yname('us-05'),
    mashSteps: single(66),
    fermentation: ale(18),
    boilMin: 60,
    notes: 'Ale americana limpia: US-05 a 18 °C.',
  },
  'ale-british': {
    grist: [g('maris-otter', 90), g('crystal-60', 7), g('biscuit', 3)],
    hops: [bitter('ekg'), late('ekg', 15, 1.0)],
    yeastName: yname('s-04'),
    mashSteps: single(67),
    fermentation: ale(18),
    boilMin: 60,
    notes: 'Ale británica: Maris Otter, caramelo y lúpulo inglés; S-04 a 18 °C.',
  },
  'ale-british-dark': {
    grist: [g('maris-otter', 82), g('crystal-60', 8), g('chocolate', 6), g('biscuit', 4)],
    hops: [bitter('ekg'), late('fuggle', 15, 0.8)],
    yeastName: yname('s-04'),
    mashSteps: single(68),
    fermentation: ale(18),
    boilMin: 60,
    notes: 'Ale británica oscura: macerado alto para cuerpo; S-04.',
  },
  ipa: {
    grist: [g('pale-ale', 90), g('crystal-20', 5), g('carapils', 5)],
    hops: [bitter('columbus'), late('centennial', 10, 2), wp('citra', 3), dry('citra', 4), dry('simcoe', 2)],
    yeastName: yname('us-05'),
    mashSteps: single(65),
    fermentation: ale(19),
    boilMin: 60,
    notes: 'IPA: macerado bajo para final seco, whirlpool a 80 °C y dry hop al final de la fermentación.',
  },
  'wheat-german': {
    grist: [g('wheat-malt', 55), g('pilsner', 43), g('melanoidin', 2)],
    hops: [bitter('hallertau-mittelfrueh')],
    yeastName: yname('wb-06'),
    mashSteps: weizenStep,
    fermentation: { tempScheduleC: [{ day: 0, tempC: 18 }, { day: 3, tempC: 20 }], durationDays: 12 },
    boilMin: 60,
    notes: 'Trigo alemán: descanso ferúlico a 45 °C (clavo) y WB-06 a 18–20 °C (más banana cuanto más tibio).',
  },
  'wheat-belgian': {
    grist: [g('pilsner', 50), g('wheat-flaked', 42), g('oats-flaked', 8)],
    hops: [bitter('hallertau-mittelfrueh'), late('saaz', 15, 0.5)],
    yeastName: yname('t-58'),
    mashSteps: witStep,
    fermentation: ale(19, 14, 3),
    boilMin: 60,
    notes: 'Witbier: sumá ~1 g/L de coriandro molido y ~1 g/L de cáscara de naranja amarga a 5 min del final (no simulado).',
  },
  'belgian-strong': {
    grist: [g('pilsner', 85), g('sucrose', 15)],
    hops: [bitter('magnum'), late('saaz', 15, 1.0)],
    yeastName: yname('be-256'),
    mashSteps: single(64, 75),
    fermentation: belgian(),
    boilMin: 90,
    notes: 'Belga fuerte: azúcar para secar el final, macerado bajo y fermentación que sube libremente hasta ~24 °C.',
  },
  'belgian-abbey': {
    grist: [g('pilsner', 70), g('munich-light', 15), g('crystal-120', 5), g('candi-dark', 10)],
    hops: [bitter('magnum'), late('tettnang', 15, 0.8)],
    yeastName: yname('be-256'),
    mashSteps: single(66),
    fermentation: belgian(),
    boilMin: 75,
    notes: 'Abadía: Special B no está en la base, se usa Crystal 120 L; jarabe de candi oscuro para fruta seca.',
  },
  saison: {
    grist: [g('pilsner', 80), g('wheat-malt', 10), g('munich-light', 7), g('crystal-20', 3)],
    hops: [bitter('magnum'), late('ekg', 10, 1.5), wp('saaz', 1)],
    yeastName: yname('belle-saison'),
    mashSteps: single(64, 75),
    fermentation: saisonRamp,
    boilMin: 75,
    notes: 'Saison: Belle Saison arranca a 20 °C y sube a 25–28 °C para secar del todo (cepa diastática: cuidado con la contaminación cruzada).',
  },
  sour: {
    grist: [g('pilsner', 50), g('wheat-malt', 50)],
    hops: [bitter('hallertau-mittelfrueh', 30)],
    yeastName: yname('us-05'),
    mashSteps: single(65),
    fermentation: ale(19),
    boilMin: 30,
    notes: 'Ácida: el agriado (Lactobacillus en olla o mixta) NO está simulado; sólo se modela la fermentación con Saccharomyces.',
  },
  'stout-porter': {
    grist: [g('maris-otter', 75), g('crystal-60', 8), g('chocolate', 8), g('roasted-barley', 5), g('biscuit', 4)],
    hops: [bitter('ekg'), late('ekg', 15, 0.6)],
    yeastName: yname('s-04'),
    mashSteps: single(67),
    fermentation: ale(18),
    boilMin: 60,
    notes: 'Negra: maltas tostadas a ~10% como máximo para evitar astringencia.',
  },
  'strong-ale': {
    grist: [g('maris-otter', 88), g('crystal-60', 7), g('crystal-120', 3), g('biscuit', 2)],
    hops: [bitter('magnum'), late('ekg', 15, 1.0)],
    yeastName: yname('nottingham'),
    mashSteps: single(66, 75),
    fermentation: ale(17, 21, 3),
    boilMin: 90,
    notes: 'Ale fuerte: inoculá bastante levadura, oxigená bien y dale guarda.',
  },
  hybrid: {
    grist: [g('pilsner', 90), g('vienna', 6), g('carapils', 4)],
    hops: [bitter('magnum'), late('hallertau-mittelfrueh', 15, 0.6)],
    yeastName: yname('k-97'),
    mashSteps: single(65),
    fermentation: coldAle(16),
    boilMin: 60,
    notes: 'Híbrida: ale fermentada fresca y luego madurada en frío.',
  },
  'smoked-specialty': {
    grist: [g('munich-light', 60), g('pilsner', 30), g('crystal-60', 6), g('chocolate', 4)],
    hops: [bitter('magnum'), late('tettnang', 15, 0.5)],
    yeastName: yname('us-05'),
    mashSteps: single(66),
    fermentation: ale(18),
    boilMin: 60,
    notes: 'Especialidad: la base no tiene malta ahumada (Rauchmalt); se usa Munich como reemplazo de color/cuerpo, sumá malta ahumada real a gusto.',
  },
  'low-no': {
    grist: [g('pilsner', 60), g('munich-light', 20), g('crystal-40', 12), g('carapils', 8)],
    hops: [bitter('magnum'), late('hallertau-mittelfrueh', 15, 0.5)],
    yeastName: yname('lona'),
    mashSteps: single(72, 45),
    fermentation: { tempScheduleC: [{ day: 0, tempC: 20 }], durationDays: 10, stopAtAbv: 1.0 },
    boilMin: 60,
    notes: 'Baja/sin alcohol: macerado alto (poco fermentable) y LoNa (no fermenta maltosa). Pasteurizá antes de envasar.',
  },
};

// ---------------------------------------------------------------------------------------------
// Per-style overrides.

const STYLE_OVERRIDES: Record<string, Partial<Omit<StyleArchetype, 'family'>>> = {
  // Lagers (pale)
  'american-light-lager': { grist: [g('pilsner', 65), g('rice-flaked', 35)], hops: [bitter('magnum')], mashSteps: single(63), notes: 'Lager liviana: 35% arroz y macerado bajo para un final muy seco.' },
  'american-lager': { grist: [g('pilsner', 70), g('corn-flaked', 30)], hops: [bitter('magnum'), late('hallertau-mittelfrueh', 10, 0.5)], mashSteps: single(64) },
  'international-pale-lager': { grist: [g('pilsner', 80), g('rice-flaked', 20)], hops: [bitter('magnum'), late('hallertau-mittelfrueh', 10, 0.6)] },
  'czech-pale-lager': { grist: [g('pilsner', 95), g('carapils', 5)], hops: [bitter('saaz'), late('saaz', 20, 1.5)], mashSteps: [{ name: 'Beta-amilasa', tempC: 63, durationMin: 30 }, { name: 'Alfa-amilasa', tempC: 70, durationMin: 30 }, MASH_OUT], notes: 'Lager checa: idealmente decocción (no simulada); Saaz en todas las adiciones.' },
  'czech-premium-pale-lager': { grist: [g('pilsner', 94), g('carapils', 6)], hops: [bitter('saaz'), late('saaz', 20, 2), late('saaz', 5, 1)], mashSteps: [{ name: 'Beta-amilasa', tempC: 63, durationMin: 30 }, { name: 'Alfa-amilasa', tempC: 70, durationMin: 30 }, MASH_OUT], notes: 'Pilsner checa: decocción (no simulada) y Saaz en abundancia; agua muy blanda.' },
  'munich-helles': { grist: [g('pilsner', 90), g('munich-light', 8), g('carapils', 2)], hops: [bitter('hallertau-mittelfrueh'), late('hallertau-mittelfrueh', 15, 0.6)] },
  festbier: { grist: [g('pilsner', 75), g('vienna', 20), g('munich-light', 5)] },
  'helles-bock': { grist: [g('pilsner', 70), g('vienna', 15), g('munich-light', 15)], fermentation: lager(12, 12, 18, 42) },
  'german-leichtbier': { grist: [g('pilsner', 93), g('carapils', 7)], mashSteps: single(64) },
  'german-helles-exportbier': { grist: [g('pilsner', 88), g('munich-light', 10), g('carapils', 2)] },
  'german-pils': { grist: [g('pilsner', 97), g('carapils', 3)], hops: [bitter('magnum'), late('hallertau-mittelfrueh', 15, 1.0), late('tettnang', 5, 0.8)], notes: 'German Pils: seca y crocante; W-34/70 a 12 °C y lagerado largo.' },
  'pre-prohibition-lager': { grist: [g('pilsner', 75), g('corn-flaked', 25)], hops: [bitter('northern-brewer'), late('willamette', 15, 1.0)], notes: 'Cluster no está en la base: se usa Northern Brewer para amargar y Willamette de aroma.' },
  'new-zealand-pilsner': { grist: [g('pilsner', 95), g('carapils', 5)], hops: [bitter('magnum'), late('motueka', 10, 1.5), wp('nelson-sauvin', 2), dry('motueka', 2)], notes: 'NZ Pilsner: Motueka y Nelson Sauvin tardíos; lager limpia.' },
  // Lagers (amber/dark)
  'international-amber-lager': { grist: [g('pilsner', 65), g('vienna', 25), g('crystal-60', 10)] },
  'czech-amber-lager': { grist: [g('pilsner', 50), g('munich-light', 35), g('crystal-60', 10), g('melanoidin', 5)], hops: [bitter('saaz'), late('saaz', 15, 1.0)] },
  marzen: { grist: [g('vienna', 45), g('munich-light', 45), g('crystal-40', 5), g('melanoidin', 5)] },
  'vienna-lager': { grist: [g('vienna', 80), g('munich-light', 12), g('crystal-40', 8)] },
  doppelbock: { grist: [g('munich-light', 55), g('munich-dark', 25), g('vienna', 12), g('crystal-60', 5), g('carafa-special-2', 3)], hops: [bitter('magnum'), late('hallertau-mittelfrueh', 15, 0.5)], fermentation: lager(12, 14, 20, 45), boilMin: 90 },
  'international-dark-lager': { grist: [g('pilsner', 65), g('corn-flaked', 15), g('crystal-60', 12), g('carafa-special-2', 8)] },
  'czech-dark-lager': { grist: [g('pilsner', 50), g('munich-dark', 30), g('crystal-60', 10), g('carafa-special-2', 10)], hops: [bitter('saaz'), late('saaz', 15, 0.8)] },
  'dunkles-bock': { grist: [g('munich-dark', 70), g('munich-light', 22), g('crystal-60', 5), g('carafa-special-2', 3)], fermentation: lager(12, 12, 18, 42) },
  'munich-dunkel': { grist: [g('munich-dark', 85), g('pilsner', 10), g('crystal-60', 3), g('carafa-special-2', 2)] },
  schwarzbier: { grist: [g('pilsner', 55), g('munich-light', 35), g('crystal-60', 4), g('carafa-special-2', 6)] },
  eisbock: { grist: [g('munich-dark', 70), g('munich-light', 25), g('crystal-60', 3), g('carafa-special-2', 2)], fermentation: lager(12, 14, 20, 45), boilMin: 90, notes: 'Eisbock: la concentración por congelado (sacar hielo) no está simulada; la receta apunta directo a la OG final.' },
  'baltic-porter': { grist: [g('munich-light', 50), g('pilsner', 30), g('crystal-60', 8), g('chocolate', 6), g('carafa-special-2', 6)], fermentation: lager(12, 12, 18, 42), boilMin: 90 },
  // Hybrids
  'cream-ale': { grist: [g('pilsner', 70), g('corn-flaked', 25), g('carapils', 5)], hops: [bitter('magnum'), late('willamette', 15, 0.5)], yeastName: yname('us-05'), fermentation: ale(17) },
  kolsch: { grist: [g('pilsner', 95), g('wheat-malt', 5)], hops: [bitter('magnum'), late('hallertau-mittelfrueh', 15, 0.8)], notes: 'Kölsch: K-97 a 15–16 °C y maduración fría de 2 semanas.' },
  altbier: { grist: [g('pilsner', 50), g('munich-light', 40), g('crystal-60', 5), g('melanoidin', 2), g('carafa-special-2', 3)], hops: [bitter('magnum'), late('spalt', 15, 1.0)], fermentation: coldAle(15) },
  'california-common': { grist: [g('pale-ale', 85), g('crystal-40', 10), g('biscuit', 5)], hops: [bitter('northern-brewer'), late('northern-brewer', 15, 1.5)], yeastName: yname('w-34-70'), fermentation: { tempScheduleC: [{ day: 0, tempC: 17 }, { day: 10, tempC: 2 }], durationDays: 21 }, notes: 'California Common: lager fermentada a 17 °C (W-34/70 tolera esa temperatura).' },
  'kentucky-common': { grist: [g('pale-ale', 60), g('corn-flaked', 25), g('crystal-60', 10), g('black-malt', 5)], hops: [bitter('magnum'), late('willamette', 15, 0.5)], yeastName: yname('us-05'), fermentation: ale(18, 10) },
  'dorada-pampeana': { grist: [g('pilsner', 75), g('corn-flaked', 20), g('carapils', 5)], hops: [bitter('cascade-patagonia'), late('mapuche', 15, 0.6)], yeastName: yname('us-05'), fermentation: ale(18), notes: 'Dorada Pampeana: rubia simple con adjunto de maíz y lúpulo patagónico suave; también sale bien con levadura lager.' },
  // American ales
  'american-wheat': { grist: [g('wheat-malt', 50), g('pale-ale', 50)], hops: [bitter('magnum'), late('cascade', 10, 1.0)] },
  'blonde-ale': { grist: [g('pale-ale', 87), g('vienna', 8), g('crystal-20', 5)], hops: [bitter('magnum'), late('cascade', 10, 0.8)] },
  'american-amber-ale': { grist: [g('pale-ale', 80), g('munich-light', 7), g('crystal-60', 10), g('crystal-120', 3)], hops: [bitter('centennial'), late('cascade', 10, 1.5), wp('cascade', 1.5)] },
  'american-brown-ale': { grist: [g('pale-ale', 75), g('munich-light', 8), g('crystal-60', 10), g('chocolate', 7)], hops: [bitter('columbus'), late('cascade', 10, 1.0)], mashSteps: single(67) },
  // British
  'strong-bitter': { grist: [g('maris-otter', 89), g('crystal-60', 8), g('biscuit', 3)] },
  'british-golden-ale': { grist: [g('maris-otter', 92), g('wheat-malt', 5), g('crystal-20', 3)], hops: [bitter('ekg'), late('ekg', 10, 1.5)], mashSteps: single(65) },
  'australian-sparkling-ale': { grist: [g('pale-ale', 80), g('sucrose', 15), g('crystal-20', 5)], hops: [bitter('magnum'), late('ekg', 15, 0.6)], yeastName: yname('nottingham'), mashSteps: single(64), notes: 'Pride of Ringwood no está en la base: se amarga con Magnum. Azúcar para el final seco.' },
  'irish-red-ale': { grist: [g('maris-otter', 88), g('crystal-60', 6), g('crystal-120', 3), g('roasted-barley', 3)], hops: [bitter('ekg')], mashSteps: single(66) },
  'dark-mild': { mashSteps: single(69) },
  'british-brown-ale': { grist: [g('maris-otter', 82), g('crystal-60', 10), g('chocolate', 5), g('biscuit', 3)] },
  'london-brown-ale': { grist: [g('maris-otter', 70), g('crystal-120', 10), g('chocolate', 7), g('black-malt', 3), g('lactose', 10)], mashSteps: single(70), notes: 'London Brown: muy dulce; la lactosa (no fermentable) reemplaza el endulzado histórico con azúcar al envasar.' },
  'scottish-light': { grist: [g('maris-otter', 90), g('crystal-60', 4), g('crystal-120', 3), g('roasted-barley', 3)], hops: [bitter('ekg')], fermentation: ale(16, 14, 2) },
  'scottish-heavy': { grist: [g('maris-otter', 90), g('crystal-60', 4), g('crystal-120', 3), g('roasted-barley', 3)], hops: [bitter('ekg')], fermentation: ale(16, 14, 2) },
  'scottish-export': { grist: [g('maris-otter', 90), g('crystal-60', 4), g('crystal-120', 3), g('roasted-barley', 3)], hops: [bitter('ekg')], fermentation: ale(16, 14, 2) },
  // Stouts & porters
  'english-porter': { grist: [g('maris-otter', 80), g('crystal-60', 8), g('chocolate', 7), g('biscuit', 5)], notes: 'Brown malt no está en la base: se usa Biscuit/Amber.' },
  'irish-stout': { grist: [g('maris-otter', 65), g('wheat-flaked', 25), g('roasted-barley', 10)], hops: [bitter('ekg')], mashSteps: single(65), notes: 'Irish Stout: 10% cebada tostada; la cebada en copos no está en la base, se usa trigo en copos.' },
  'irish-extra-stout': { grist: [g('maris-otter', 70), g('wheat-flaked', 18), g('roasted-barley', 10), g('chocolate', 2)], hops: [bitter('ekg')], mashSteps: single(66), notes: 'Cebada en copos reemplazada por trigo en copos.' },
  'sweet-stout': { grist: [g('maris-otter', 70), g('crystal-60', 8), g('chocolate', 8), g('roasted-barley', 4), g('lactose', 10)], mashSteps: single(68), notes: 'Sweet Stout: lactosa (no fermentable) al hervor para dulzor y cuerpo cremoso.' },
  'oatmeal-stout': { grist: [g('maris-otter', 70), g('oats-flaked', 12), g('crystal-60', 6), g('chocolate', 7), g('roasted-barley', 5)], mashSteps: single(67) },
  'tropical-stout': { grist: [g('pale-ale', 70), g('crystal-60', 5), g('chocolate', 5), g('roasted-barley', 8), g('sucrose', 12)], hops: [bitter('magnum')], yeastName: yname('nottingham'), fermentation: ale(20) },
  'foreign-extra-stout': { grist: [g('maris-otter', 72), g('wheat-flaked', 10), g('roasted-barley', 10), g('chocolate', 3), g('sucrose', 5)], hops: [bitter('ekg'), late('ekg', 15, 0.6)] },
  'american-porter': { grist: [g('pale-ale', 75), g('munich-light', 8), g('crystal-60', 8), g('chocolate', 7), g('black-malt', 2)], hops: [bitter('columbus'), late('cascade', 15, 1.0)], yeastName: yname('us-05') },
  'american-stout': { grist: [g('pale-ale', 75), g('crystal-60', 7), g('roasted-barley', 8), g('chocolate', 7), g('oats-flaked', 3)], hops: [bitter('columbus'), late('cascade', 10, 1.5)], yeastName: yname('us-05') },
  'imperial-stout': { grist: [g('pale-ale', 75), g('crystal-60', 6), g('roasted-barley', 7), g('chocolate', 7), g('oats-flaked', 5)], hops: [bitter('magnum'), late('ekg', 15, 1.0)], yeastName: yname('nottingham'), mashSteps: single(66, 75), fermentation: ale(17, 21, 3), boilMin: 90 },
  'pre-prohibition-porter': { grist: [g('pale-ale', 70), g('corn-flaked', 15), g('crystal-60', 6), g('chocolate', 6), g('black-malt', 3)], hops: [bitter('northern-brewer'), late('willamette', 15, 0.6)], yeastName: yname('us-05') },
  // Strong ales
  'old-ale': { grist: [g('maris-otter', 82), g('crystal-60', 8), g('crystal-120', 4), g('chocolate', 2), g('candi-dark', 4)], notes: 'Melaza/treacle no está en la base: se usa jarabe de candi oscuro.' },
  'wee-heavy': { grist: [g('maris-otter', 92), g('crystal-60', 3), g('crystal-120', 4), g('roasted-barley', 1)], hops: [bitter('ekg')], mashSteps: single(69, 75), fermentation: { tempScheduleC: [{ day: 0, tempC: 15 }, { day: 7, tempC: 18 }], durationDays: 28 } },
  'english-barley-wine': { grist: [g('maris-otter', 92), g('crystal-60', 6), g('crystal-120', 2)], hops: [bitter('ekg'), late('ekg', 15, 1.5)], fermentation: ale(17, 28, 3) },
  'american-strong-ale': { grist: [g('pale-ale', 85), g('munich-light', 2), g('crystal-60', 10), g('crystal-120', 3)], hops: [bitter('columbus'), late('centennial', 10, 2), wp('simcoe', 2), dry('centennial', 3)] },
  'american-barleywine': { grist: [g('pale-ale', 90), g('crystal-40', 8), g('carapils', 2)], hops: [bitter('columbus'), late('centennial', 10, 2), wp('cascade', 3), dry('cascade', 3)], fermentation: ale(17, 28, 3) },
  wheatwine: { grist: [g('wheat-malt', 55), g('pale-ale', 40), g('crystal-40', 5)], hops: [bitter('magnum'), late('cascade', 10, 1.0)], fermentation: ale(17, 28, 3) },
  // IPAs
  'english-ipa': { grist: [g('maris-otter', 90), g('crystal-40', 7), g('biscuit', 3)], hops: [bitter('ekg'), late('ekg', 10, 2), wp('fuggle', 2), dry('ekg', 3)], yeastName: yname('s-04'), fermentation: ale(18) },
  'session-ipa': { grist: [g('pale-ale', 85), g('carapils', 8), g('crystal-20', 4), g('oats-flaked', 3)], mashSteps: single(68), hops: [bitter('columbus'), late('centennial', 10, 1.5), wp('citra', 3), dry('citra', 4), dry('mosaic', 2)] },
  'belgian-ipa': { grist: [g('pilsner', 76), g('pale-ale', 10), g('crystal-20', 4), g('sucrose', 10)], hops: [bitter('columbus'), late('citra', 10, 2), dry('citra', 4)], yeastName: yname('be-256'), fermentation: belgian(), mashSteps: single(64, 75) },
  'black-ipa': { grist: [g('pale-ale', 85), g('carafa-special-2', 8), g('crystal-40', 5), g('carapils', 2)], notes: 'Black IPA: Carafa Special II descascarada para color sin tostado agresivo.' },
  'brown-ipa': { grist: [g('pale-ale', 82), g('munich-light', 6), g('crystal-60', 8), g('chocolate', 4)] },
  'red-ipa': { grist: [g('pale-ale', 82), g('munich-light', 6), g('crystal-60', 8), g('crystal-120', 4)] },
  'rye-ipa': { grist: [g('pale-ale', 75), g('rye-malt', 18), g('crystal-20', 5), g('carapils', 2)] },
  'white-ipa': { grist: [g('pilsner', 47), g('wheat-malt', 40), g('oats-flaked', 10), g('crystal-20', 3)], hops: [bitter('columbus'), late('citra', 10, 1.5), dry('citra', 4)], yeastName: yname('t-58'), notes: 'White IPA: sumá coriandro y cáscara de naranja como en una witbier (no simulado).' },
  'brut-ipa': { grist: [g('pilsner', 80), g('rice-flaked', 8), g('dextrose', 12)], hops: [bitter('magnum'), wp('citra', 3), dry('citra', 5)], yeastName: yname('be-134'), mashSteps: single(62, 90), notes: 'Brut IPA: en la práctica se usa amiloglucosidasa (no simulada); acá se aproxima con macerado bajo, dextrosa y BE-134 (diastática).' },
  'hazy-ipa': { grist: [g('pale-ale', 70), g('oats-flaked', 15), g('wheat-malt', 15)], hops: [bitter('magnum'), wp('citra', 5), wp('mosaic', 2), dry('citra', 6), dry('mosaic', 4)], yeastName: yname('verdant'), mashSteps: single(67), notes: 'Hazy IPA: avena y trigo para turbidez, whirlpool grande a 80 °C y dry hop durante la fermentación activa (biotransformación).' },
  'double-ipa': { grist: [g('pale-ale', 88), g('crystal-20', 4), g('dextrose', 8)], hops: [bitter('columbus'), late('simcoe', 10, 2), wp('citra', 4), dry('citra', 5), dry('simcoe', 3)], mashSteps: single(64, 75), boilMin: 75 },
  'ipa-argenta': { grist: [g('pale-ale', 78), g('wheat-malt', 15), g('crystal-40', 7)], hops: [bitter('nugget-ar'), late('cascade-patagonia', 10, 2), wp('mapuche', 2), dry('cascade-patagonia', 4)], notes: 'IPA Argenta: trigo y lúpulos patagónicos (Cascade Patagonia, Mapuche, Nugget AR).' },
  // Wheat
  'dunkles-weissbier': { grist: [g('wheat-malt', 55), g('munich-dark', 35), g('crystal-60', 6), g('carafa-special-2', 4)], yeastName: yname('wy3068'), notes: 'Dunkelweizen: Weihenstephan 3068 deja más cuerpo; WB-06 sirve como alternativa seca (termina más seca).' },
  weizenbock: { grist: [g('wheat-malt', 60), g('munich-light', 30), g('crystal-60', 6), g('carafa-special-2', 4)], yeastName: yname('wy3068'), fermentation: { tempScheduleC: [{ day: 0, tempC: 18 }, { day: 4, tempC: 20 }], durationDays: 18 }, notes: 'Weizenbock: Weihenstephan 3068 (WB-06 termina demasiado seca para el estilo).' },
  roggenbier: { grist: [g('rye-malt', 55), g('pilsner', 20), g('munich-light', 18), g('crystal-60', 4), g('carafa-special-2', 3)], yeastName: yname('wy3068'), notes: 'Roggenbier: mucho centeno, macerado espeso y pegajoso; levadura de weizen (3068).' },
  // Belgian
  'belgian-blond': { grist: [g('pilsner', 85), g('sucrose', 8), g('carapils', 4), g('crystal-20', 3)], mashSteps: single(67) },
  'belgian-golden-strong': { grist: [g('pilsner', 82), g('sucrose', 18)] },
  tripel: { grist: [g('pilsner', 82), g('munich-light', 3), g('sucrose', 15)], notes: 'Tripel: 15% de azúcar para un final seco; dejá subir la temperatura al final.' },
  'belgian-dark-strong': { grist: [g('pilsner', 60), g('munich-light', 18), g('crystal-120', 7), g('candi-dark', 15)], notes: 'Special B no está en la base: se usa Crystal 120 L; jarabe de candi oscuro.' },
  'trappist-single': { grist: [g('pilsner', 92), g('sucrose', 5), g('carapils', 3)], hops: [bitter('magnum'), late('saaz', 15, 1.5), late('saaz', 5, 1.0)], mashSteps: single(64) },
  'belgian-pale-ale': { grist: [g('pilsner', 70), g('vienna', 15), g('crystal-40', 7), g('biscuit', 5), g('munich-light', 3)], hops: [bitter('magnum'), late('ekg', 15, 0.8)], yeastName: yname('t-58'), fermentation: ale(19, 14, 2) },
  dubbel: { notes: 'Dubbel: Special B no está en la base, se usa Crystal 120 L; jarabe de candi oscuro para pasas y caramelo.' },
  'saison-super': { grist: [g('pilsner', 74), g('wheat-malt', 8), g('munich-light', 5), g('crystal-20', 3), g('sucrose', 10)], fermentation: { ...saisonRamp, durationDays: 21 } },
  'biere-de-garde': { grist: [g('pilsner', 50), g('munich-light', 35), g('vienna', 10), g('crystal-60', 5)], hops: [bitter('magnum'), late('tettnang', 15, 0.5)], yeastName: yname('k-97'), mashSteps: single(66), fermentation: coldAle(16, 14, 35), notes: 'Bière de Garde: fermentación fresca y guarda en frío larga.' },
  // Sour / wild
  'flanders-red-ale': { grist: [g('vienna', 45), g('pilsner', 30), g('munich-light', 10), g('crystal-60', 8), g('crystal-120', 4), g('wheat-malt', 3)], yeastName: yname('be-134'), fermentation: ale(19, 28, 2), boilMin: 60, hops: [bitter('hallertau-mittelfrueh')], notes: 'Flanders Red: la fermentación mixta y la guarda en madera no se simulan; BE-134 aproxima la sequedad final.' },
  'oud-bruin': { grist: [g('pilsner', 60), g('munich-light', 25), g('crystal-120', 8), g('chocolate', 2), g('candi-dark', 5)], yeastName: yname('be-256'), boilMin: 60, hops: [bitter('hallertau-mittelfrueh')] },
  lambic: { grist: [g('pilsner', 65), g('wheat-flaked', 35)], hops: [bitter('saaz', 90)], yeastName: yname('be-134'), boilMin: 90, fermentation: ale(19, 30, 2), notes: 'Lambic: fermentación espontánea con lúpulo añejo (no simulada); BE-134 aproxima la atenuación muy alta. Trigo sin maltear en copos.' },
  gueuze: { grist: [g('pilsner', 58), g('munich-light', 5), g('crystal-20', 2), g('wheat-flaked', 35)], hops: [bitter('saaz', 90)], yeastName: yname('be-134'), boilMin: 90, fermentation: ale(19, 30, 2), notes: 'Gueuze: mezcla de lambics de 1–3 años (no simulada); BE-134 aproxima la sequedad.' },
  'fruit-lambic': { grist: [g('pilsner', 65), g('wheat-flaked', 35)], hops: [bitter('saaz', 90)], yeastName: yname('be-134'), boilMin: 90, fermentation: ale(19, 30, 2), notes: 'Fruit Lambic: la fruta y la fermentación espontánea no se simulan.' },
  gose: { notes: 'Gose: agriado en olla (no simulado), ~1 g/L de sal y ~1 g/L de coriandro al final del hervor.' },
  'catharina-sour': { notes: 'Catharina Sour: agriado en olla (no simulado) y fruta fresca en fermentador (~150–300 g/L, no simulada).' },
  lichtenhainer: { notes: 'Lichtenhainer: la base no tiene malta ahumada; reemplazá parte de la Pilsner por Rauchmalt. Agriado no simulado.' },
  'brett-beer': { grist: [g('pale-ale', 85), g('wheat-malt', 10), g('crystal-20', 5)], hops: [bitter('magnum'), late('cascade', 10, 1.0)], yeastName: yname('be-134'), boilMin: 60, notes: 'Brett Beer: Brettanomyces no está en la base de levaduras; BE-134 aproxima la sequedad.' },
  // Smoked / specialty / historical
  rauchbier: { grist: [g('munich-light', 50), g('vienna', 40), g('crystal-60', 6), g('carafa-special-2', 4)], yeastName: yname('w-34-70'), mashSteps: lagerStep, fermentation: lager(), notes: 'Rauchbier: Rauchmalt (haya) no está en la base; reemplazá la Munich por malta ahumada (hasta 100%).' },
  'piwo-grodziskie': { grist: [g('wheat-malt', 95), g('munich-light', 5)], hops: [bitter('saaz', 90), late('saaz', 15, 1.0)], yeastName: yname('k-97'), mashSteps: witStep, fermentation: coldAle(16, 10, 21), boilMin: 90, notes: 'Grodziskie: trigo ahumado con roble (no está en la base); se usa malta de trigo.' },
  sahti: { grist: [g('pilsner', 70), g('rye-malt', 15), g('munich-light', 15)], hops: [bitter('saaz', 15)], yeastName: yname('hornindal'), mashSteps: single(66, 90), fermentation: { tempScheduleC: [{ day: 0, tempC: 30 }], durationDays: 10 }, boilMin: 15, notes: 'Sahti: tradicionalmente sin hervor, filtrado por ramas de enebro y con levadura de panadería; acá kveik (Hornindal) a 30 °C. Alternativa: Voss Kveik.' },
  'smoked-porter': { grist: [g('pale-ale', 50), g('munich-light', 25), g('crystal-60', 10), g('chocolate', 10), g('black-malt', 5)], hops: [bitter('columbus'), late('willamette', 15, 0.8)], notes: 'Porter ahumada: reemplazá la Munich por malta ahumada (no está en la base).' },
  'winter-seasonal': { grist: [g('maris-otter', 75), g('munich-light', 10), g('crystal-60', 8), g('crystal-120', 4), g('chocolate', 3)], hops: [bitter('magnum'), late('ekg', 15, 0.8)], yeastName: yname('nottingham'), notes: 'Invierno: especias (canela, clavo, jengibre, cáscara) a 5 min del final, con mesura (no simuladas).' },
  'wood-aged-imperial-stout': { grist: [g('pale-ale', 75), g('crystal-60', 6), g('roasted-barley', 7), g('chocolate', 7), g('oats-flaked', 5)], hops: [bitter('magnum'), late('ekg', 15, 1.0)], yeastName: yname('nottingham'), mashSteps: single(66, 75), fermentation: ale(17, 21, 3), boilMin: 90, notes: 'Madera: chips/cubos de roble (~2–4 g/L, 2–4 semanas) después de la fermentación (no simulado).' },
  // Low / no
  'table-beer': { grist: [g('pilsner', 80), g('wheat-malt', 10), g('munich-light', 5), g('crystal-20', 5)], hops: [bitter('magnum'), late('saaz', 15, 1.0)], yeastName: yname('t-58'), mashSteps: single(68), fermentation: ale(19, 10, 2), notes: 'Tafelbier: baja graduación con levadura belga normal y macerado alto para cuerpo.' },
  'non-alcoholic-lager': { grist: [g('pilsner', 75), g('carapils', 15), g('munich-light', 10)], hops: [bitter('magnum'), late('hallertau-mittelfrueh', 10, 0.6)], mashSteps: single(75, 45), fermentation: { tempScheduleC: [{ day: 0, tempC: 20 }], durationDays: 10, stopAtAbv: 0.4 }, notes: 'Sin alcohol: LoNa y corte de fermentación a 0,4% (frío + pasteurización).' },
};

/** Archetype (family default + per-style override) for a catalog style id. Throws for unknown ids. */
export function archetypeFor(styleId: string): StyleArchetype {
  const style = STYLE_CATALOG.find((x) => x.id === styleId);
  if (!style) throw new Error(`Unknown style id "${styleId}"`);
  const fam = FAMILY_DEFAULTS[style.family];
  const ov = STYLE_OVERRIDES[styleId] ?? {};
  return {
    family: style.family,
    grist: (ov.grist ?? fam.grist).map((x) => ({ ...x })),
    hops: (ov.hops ?? fam.hops).map((x) => ({ ...x })),
    yeastName: ov.yeastName ?? fam.yeastName,
    mashSteps: (ov.mashSteps ?? fam.mashSteps).map((x) => ({ ...x })),
    fermentation: structuredCloneFerm(ov.fermentation ?? fam.fermentation),
    boilMin: ov.boilMin ?? fam.boilMin,
    notes: ov.notes ?? fam.notes,
  };
}

function structuredCloneFerm(f: Ferm): Ferm {
  const out: Ferm = { tempScheduleC: f.tempScheduleC.map((x) => ({ ...x })), durationDays: f.durationDays };
  if (f.stopAtAbv !== undefined) out.stopAtAbv = f.stopAtAbv;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Recipe generator.

const round = (x: number, d: number): number => {
  const p = 10 ** d;
  return Math.round(x * p) / p;
};
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const fmt = (x: number, d = 1): string => x.toFixed(d).replace('.', ',');
const lerp = (min: number, max: number, t: number): number => min + (max - min) * t;

/** Cells per pack, billions: dry 11.5 g sachet at 6e9/g; liquid pack ≈ 100 B fresh. */
const DRY_PACK_G = 11.5;
const LIQUID_PACK_BILLION = 100;

/**
 * Apparent fermentability (%) of an all-malt wort by the lowest saccharification rest (60–75 °C),
 * interpolated from `simulateBrewDay` runs (60 min rest + mash-out). Approximation of the simulator.
 */
const MASH_FERM_TABLE: ReadonlyArray<[number, number]> = [
  [62, 86.4], [64, 84.2], [65, 82.2], [66, 79.7], [67, 76.5], [68, 73.1], [69, 69.8], [70, 66.9], [72, 63], [75, 60],
];
export function estimateMashFermentabilityPct(steps: readonly SimMashStep[]): number {
  const sacch = steps.filter((st) => st.tempC >= 60 && st.tempC < 75.5 && !/mash\s*-?out/i.test(st.name));
  if (sacch.length === 0) return 80;
  const t = Math.min(...sacch.map((st) => st.tempC));
  const tbl = MASH_FERM_TABLE;
  if (t <= tbl[0][0]) return tbl[0][1];
  for (let i = 1; i < tbl.length; i++) {
    if (t <= tbl[i][0]) {
      const [t0, f0] = tbl[i - 1];
      const [t1, f1] = tbl[i];
      return f0 + ((f1 - f0) * (t - t0)) / (t1 - t0);
    }
  }
  return tbl[tbl.length - 1][1];
}

function templateByName(name: string): FermentableTemplate {
  const f = FERMENTABLES.find((x) => x.name === name);
  if (!f) throw new Error(`Unknown fermentable "${name}"`);
  return f;
}

/** Template without its catalog id (Fermentable has no id field). */
function withoutId(t: FermentableTemplate): Omit<Fermentable, 'amountKg'> {
  const rest: Partial<FermentableTemplate> = { ...t };
  delete rest.id;
  return rest as Omit<Fermentable, 'amountKg'>;
}

function toFermentable(t: FermentableTemplate, amountKg: number): Fermentable {
  const f: Fermentable = { ...withoutId(t), amountKg };
  if (f.fermentability === undefined) delete f.fermentability;
  return f;
}

/**
 * Grist amounts for `og` in `volumeL`. Unmashed sugar/extract is scaled by postBoilColdL / volumeL because it
 * dissolves in the whole cold post-boil kettle volume (as in simulateBrewDay / estimateOg's `postBoilColdL`),
 * so it keeps the gravity-point share given by the archetype.
 */
function buildGrist(grist: readonly ArchetypeGrist[], og: number, volumeL: number, eff: number, postBoilColdL: number): Fermentable[] {
  const shares = grist.filter((x) => x.percent > 0).map((x) => {
    const t = templateByName(x.fermentableName);
    return { fermentable: withoutId(t), percent: x.percent, t };
  });
  const amounts = requiredGrainForOg(og, volumeL, eff, shares);
  const dilution = postBoilColdL / volumeL;
  return amounts.map((a, i) => toFermentable(shares[i].t, round(a.amountKg * (shares[i].t.mashed ? 1 : dilution), 3)));
}

const srmOf = (fs: readonly Fermentable[], volumeL: number): number => ebcToSrm(estimateColorEbc(fs, volumeL));

/** Apparent attenuation (fraction) the fermentation simulator converges to (mirrors its terminal model). */
function predictedAttenuation(yeast: Yeast, og: number, wortFermPct: number): number {
  const frac = (x: number) => (x > 1.5 ? x / 100 : x);
  const mid = frac((yeast.attenuationMin + yeast.attenuationMax) / 2);
  let att: number;
  if (yeast.maltoseNegative) att = Math.min(mid, Math.min(0.15, wortFermPct / 100) * 1.2, 0.3);
  else att = Math.min((mid * wortFermPct) / 80, frac(yeast.attenuationMax));
  att = Math.min(0.98, Math.max(0, att));
  if (yeast.alcoholTolerancePct > 0) att = Math.min(att, yeast.alcoholTolerancePct / 131.25 / (og - 1));
  return att;
}

/** Builds a starting recipe for a catalog style, scaled to the equipment and solved for OG and IBU. */
export function recipeForStyle(styleId: string, opts: RecipeForStyleOptions = {}): StyleRecipe {
  const style = STYLE_CATALOG.find((x) => x.id === styleId);
  if (!style) throw new Error(`Unknown style id "${styleId}"`);
  const equipmentId = opts.equipmentId ?? 'vevor-hjeb-35a';
  const equipment = opts.system
    ? equipmentProfileFromSystem(opts.system, { ambientC: opts.ambientC ?? 22 })
    : EQUIPMENT_PROFILES.find((e) => e.id === equipmentId);
  if (!equipment) throw new Error(`Unknown equipment id "${equipmentId}"`);
  const batchVolumeL = opts.batchVolumeL ?? 12;
  if (!(batchVolumeL > 0)) throw new Error('batchVolumeL must be > 0');
  const efficiency = opts.efficiency ?? 0.65;
  if (!(efficiency > 0 && efficiency <= 1)) throw new Error('efficiency must be in (0, 1]');
  const ambientC = opts.ambientC ?? 22;
  const arch = archetypeFor(styleId);
  const notes: string[] = [arch.notes];
  const warnings: string[] = [];

  const targetOg = lerp(style.og.min, style.og.max, clamp01(opts.ogPosition ?? 0.5));
  const targetIbu = lerp(style.ibu.min, style.ibu.max, clamp01(opts.ibuPosition ?? 0.5));

  // Cold post-boil volume estimate (fixed kettle hops only; bittering grams are small) for sugar dilution.
  const fixedKettleGEst = arch.hops.filter((h) => h.gramsPerL !== undefined && h.use !== 'dryhop').reduce((s, h) => s + (h.gramsPerL ?? 0) * batchVolumeL, 0);
  const postColdEst = batchVolumeL + equipment.kettleDeadspaceL + equipment.trubLossL + (fixedKettleGEst / 100) * (equipment.hopAbsorptionLPer100g ?? 0);

  // 1) Grist solved for OG, then color correction if SRM falls outside the range: every color item
  //    (> 10 EBC, except the main base malt) is scaled by one common factor k, solved by bisection.
  //    If that cannot reach the range, (a) a too-light grist gets a small crystal/roast malt matched to
  //    the target color, (b) a too-dark grist has its non-color malts swapped for Pilsner malt.
  let grist = arch.grist.map((x) => ({ ...x }));
  let fermentables = buildGrist(grist, targetOg, batchVolumeL, efficiency, postColdEst);
  let srm = srmOf(fermentables, batchVolumeL);
  const outOfRange = (x: number) => x < style.srm.min || x > style.srm.max;
  if (outOfRange(srm)) {
    const tooLight = srm < style.srm.min;
    const span = style.srm.max - style.srm.min;
    // Aim a quarter of the range inside the violated bound (keeps the archetype as close as possible);
    // later attempts aim just inside the bound, which needs the smallest change.
    const quarter = tooLight ? style.srm.min + span / 4 : style.srm.max - span / 4;
    const edge = tooLight ? style.srm.min + Math.min(0.3, span / 4) : style.srm.max - Math.min(0.3, span / 4);
    const srmFor = (gr: ArchetypeGrist[]) => srmOf(buildGrist(gr, targetOg, batchVolumeL, efficiency, postColdEst), batchVolumeL);
    /** Scales the color items of `gr` by a common k ≤ 4 (or up to 60% of the grist when `uncapped`) so SRM hits `target`; null when unreachable. */
    const solve = (gr: ArchetypeGrist[], target: number, uncapped = false): ArchetypeGrist[] | null => {
      const baseIdx = gr.reduce((best, x, i) => (x.percent > gr[best].percent ? i : best), 0);
      const isColor = gr.map((x, i) => i !== baseIdx && templateByName(x.fermentableName).colorEbc > 10);
      const colorPct = gr.reduce((s, x, i) => s + (isColor[i] ? x.percent : 0), 0);
      if (colorPct <= 0) return null;
      const scaled = (k: number) => gr.map((x, i) => (isColor[i] ? { ...x, percent: round(x.percent * k, 1) } : x));
      const srmAt = (k: number) => srmFor(scaled(k));
      let lo = 0;
      let hi = uncapped ? 60 / colorPct : Math.min(4, 60 / colorPct);
      if (!(srmAt(lo) <= target && srmAt(hi) >= target)) return null;
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (srmAt(mid) < target) lo = mid;
        else hi = mid;
      }
      // Rounding to 0.1% can land a hair outside: take the end of the bracket that is in range.
      return [scaled((lo + hi) / 2), scaled(hi), scaled(lo)].find((c) => !outOfRange(srmFor(c))) ?? null;
    };
    const describe = (before: ArchetypeGrist[], after: ArchetypeGrist[]) =>
      after
        .map((x) => {
          const prev = before.find((b) => b.fermentableName === x.fermentableName);
          return prev?.percent === x.percent ? '' : `${x.fermentableName} ${prev ? fmt(prev.percent) : '0'}→${fmt(x.percent)}%`;
        })
        .filter(Boolean)
        .concat(before.filter((b) => !after.some((x) => x.fermentableName === b.fermentableName)).map((b) => `sin ${b.fermentableName}`));
    let solved = solve(grist, quarter) ?? solve(grist, edge);
    let fallback = grist;
    if (!solved && tooLight) {
      // Small specialty malt from the color family the style needs (the next darker one if already used), then re-solved.
      const family = quarter <= 8 ? ['crystal-20', 'crystal-40'] : quarter <= 16 ? ['crystal-40', 'crystal-60'] : quarter <= 25 ? ['crystal-120', 'chocolate'] : ['chocolate', 'carafa-special-2'];
      for (const helperName of family.map(fname)) {
        if (solved || grist.some((x) => x.fermentableName === helperName)) continue;
        fallback = [...grist, { fermentableName: helperName, percent: 2 }];
        solved = solve(fallback, edge);
      }
    }
    if (!solved && !tooLight) {
      // Non-color base malts (Pale ale, Maris Otter, Vienna) are replaced by the lightest base malt; wheat/rye stay.
      const pils = fname('pilsner');
      const lighter: ArchetypeGrist[] = [];
      for (const x of grist) {
        const t = templateByName(x.fermentableName);
        const swap = t.mashed && t.kind === 'grain' && t.maltType === 'base' && t.colorEbc > 3.5 && t.colorEbc <= 10;
        const name = swap ? pils : x.fermentableName;
        const same = lighter.find((y) => y.fermentableName === name);
        if (same) same.percent = round(same.percent + x.percent, 1);
        else lighter.push({ fermentableName: name, percent: x.percent });
      }
      fallback = lighter;
      solved = outOfRange(srmFor(lighter)) ? solve(lighter, edge) : lighter;
    }
    solved ??= solve(fallback, edge, true);
    if (solved) {
      const changed = describe(grist, solved);
      grist = solved;
      fermentables = buildGrist(grist, targetOg, batchVolumeL, efficiency, postColdEst);
      srm = srmOf(fermentables, batchVolumeL);
      notes.push(`Color ajustado para entrar en el rango de SRM: ${changed.join(', ')}.`);
    }
  }
  if (srm < style.srm.min || srm > style.srm.max) {
    warnings.push(`Color estimado ${fmt(srm)} SRM fuera del rango del estilo (${style.srm.min}–${style.srm.max}).`);
  }
  let og = estimateOg(fermentables, batchVolumeL, efficiency, { postBoilColdL: postColdEst });

  // 2) Hops: fixed doses by g/L; bittering additions absorb the remaining IBU.
  const hopVariety = (name: string) => {
    const h = HOPS.find((x) => x.name === name);
    if (!h) throw new Error(`Unknown hop "${name}"`);
    return h;
  };
  const kettleTime = (h: ArchetypeHop) => (h.use === 'boil' || h.use === 'firstwort' ? Math.min(h.timeMin, arch.boilMin) : h.timeMin);
  const mkHop = (h: ArchetypeHop, amountG: number): Hop => {
    const v = hopVariety(h.hopName);
    const hop: Hop = { name: h.hopName, alphaPct: round((v.alphaMin + v.alphaMax) / 2, 1), amountG, timeMin: kettleTime(h), use: h.use, form: 'pellet' };
    if (h.use === 'whirlpool') hop.whirlpoolTempC = h.whirlpoolTempC ?? 80;
    return hop;
  };
  const fixedHops = arch.hops.filter((h) => h.gramsPerL !== undefined).map((h) => ({ h, hop: mkHop(h, round((h.gramsPerL ?? 0) * batchVolumeL, 1)) }));
  const shareHops = arch.hops.filter((h) => h.gramsPerL === undefined);
  const shareSum = shareHops.reduce((s, h) => s + (h.ibuShare ?? 1), 0);
  const grainKg = fermentables.filter((f) => f.mashed).reduce((s, f) => s + f.amountKg, 0);

  const boilState = (kettleHopsG: number) => {
    // Multi-vessel systems sparge: same volume chain, but the mash-tun check must use the mash water only.
    const method = opts.system && !isSingleVessel(opts.system) ? 'sparge' : 'biab-full';
    const wb = waterBalance({ grainKg, batchVolumeL, boilMin: arch.boilMin, equipment, method, mashRatioLPerKg: 3, hopsG: kettleHopsG });
    const preBoilSg = 1 + ((og - 1) * wb.postBoilColdL) / wb.preBoilColdL;
    return { wb, boilGravity: (preBoilSg + og) / 2, volumeL: wb.postBoilColdL };
  };
  const fixedKettleG = fixedHops.filter((x) => x.hop.use !== 'dryhop').reduce((s, x) => s + x.hop.amountG, 0);
  let shareGrams = shareHops.map(() => 0);
  let state = boilState(fixedKettleG);
  let fixedIbu = 0;
  for (let iter = 0; iter < 4; iter++) {
    fixedIbu = fixedHops.reduce((s, x) => s + hopIbu(x.hop, state.boilGravity, state.volumeL), 0);
    const remaining = Math.max(0, targetIbu - fixedIbu);
    shareGrams = shareHops.map((h) => {
      const perGram = hopIbu(mkHop(h, 1), state.boilGravity, state.volumeL);
      return perGram > 0 && shareSum > 0 ? (remaining * (h.ibuShare ?? 1)) / shareSum / perGram : 0;
    });
    state = boilState(fixedKettleG + shareGrams.reduce((s, x, i) => s + (shareHops[i].use === 'dryhop' ? 0 : x), 0));
  }
  if (fixedIbu > targetIbu) warnings.push(`Las adiciones de aroma ya aportan ${fmt(fixedIbu, 0)} IBU, más que el objetivo de ${fmt(targetIbu, 0)}: reducí las dosis tardías.`);
  const hops: Hop[] = [
    ...shareHops.map((h, i) => mkHop(h, round(shareGrams[i], 1))).filter((h) => h.amountG > 0),
    ...fixedHops.map((x) => x.hop).filter((h) => h.amountG > 0),
  ];
  // Final OG with the actual cold post-boil volume (hop absorption included), as simulateBrewDay computes it.
  og = estimateOg(fermentables, batchVolumeL, efficiency, { postBoilColdL: state.volumeL });
  const ibu = hops.reduce((s, h) => s + hopIbu(h, state.boilGravity, state.volumeL), 0);

  // 3) Yeast and pitch.
  const yeast = YEASTS.find((y) => y.name === arch.yeastName);
  if (!yeast) throw new Error(`Unknown yeast "${arch.yeastName}"`);
  const isLager = yeast.tempMaxC <= 16 || /lager|w-?34\/70|s-?23/i.test(yeast.name);
  const rate = isLager ? PITCH_RATES.lager : PITCH_RATES.ale;
  const requiredB = pitchRate(og, batchVolumeL, rate);
  const perPack = yeast.form === 'dry' ? dryPackCells(DRY_PACK_G) : LIQUID_PACK_BILLION;
  const packs = Math.max(1, packsNeeded(requiredB, perPack));
  const pitchedBillionCells = round(packs * perPack, 1);
  notes.push(
    yeast.form === 'dry'
      ? `Inoculá ${packs} sobre(s) de ${DRY_PACK_G} g de ${yeast.name} (${fmt(requiredB, 0)} mil millones de células necesarias).`
      : `Inoculá ${packs} paquete(s) de ${yeast.name} o un starter equivalente (${fmt(requiredB, 0)} mil millones de células).`,
  );

  // 4) FG / ABV estimate (mirrors the fermentation simulator's terminal model). When the archetype mash
  //    misses the style FG range, move the lowest saccharification rest (62–70 °C) towards the FG midpoint.
  const fgFor = (steps: readonly SimMashStep[]) => {
    const ferm = wortFermentability(fermentables, estimateMashFermentabilityPct(steps), efficiency, { volumeL: batchVolumeL, postBoilColdL: state.volumeL });
    return { ferm, fg: 1 + (og - 1) * (1 - predictedAttenuation(yeast, og, ferm)) };
  };
  let mashSteps = arch.mashSteps;
  const sacchIdx = mashSteps.reduce((best, st, i) => (st.tempC >= 60 && st.tempC < 75 && (best < 0 || st.tempC < mashSteps[best].tempC) ? i : best), -1);
  const fg0 = fgFor(mashSteps).fg;
  if (sacchIdx >= 0 && !yeast.maltoseNegative && (fg0 < style.fg.min || fg0 > style.fg.max)) {
    const withTemp = (t: number) => mashSteps.map((st, i) => (i === sacchIdx ? { ...st, tempC: t } : st));
    const fgMid = (style.fg.min + style.fg.max) / 2;
    let lo = 62;
    let hi = 70;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (fgFor(withTemp(mid)).fg < fgMid) lo = mid; // hotter mash → less fermentable → higher FG
      else hi = mid;
    }
    const t = Math.round(((lo + hi) / 2) * 2) / 2;
    const candidate = withTemp(t);
    const fg1 = fgFor(candidate).fg;
    if (t !== mashSteps[sacchIdx].tempC && Math.abs(fg1 - fgMid) < Math.abs(fg0 - fgMid)) {
      notes.push(`Macerado ajustado: ${mashSteps[sacchIdx].name} a ${fmt(t)} °C (en vez de ${fmt(mashSteps[sacchIdx].tempC)} °C) para acercar la FG al estilo.`);
      mashSteps = candidate;
    }
  }
  const { ferm: wortFerm, fg: fgMash } = fgFor(mashSteps);
  const wortFermentabilityPct = round(wortFerm, 1);
  let fgEstimate = fgMash;
  if (arch.fermentation.stopAtAbv !== undefined && arch.fermentation.stopAtAbv > 0 && abvSimple(og, fgEstimate) > arch.fermentation.stopAtAbv) {
    fgEstimate = og - arch.fermentation.stopAtAbv / 131.25;
  }
  const abvEstimate = abvSimple(og, fgEstimate);
  if (fgEstimate < style.fg.min - 0.0005 || fgEstimate > style.fg.max + 0.0005) {
    warnings.push(`FG estimada ${fgEstimate.toFixed(3)} fuera del rango del estilo (${style.fg.min.toFixed(3)}–${style.fg.max.toFixed(3)}).`);
  }
  if (yeast.alcoholTolerancePct > 0 && abvEstimate >= yeast.alcoholTolerancePct - 0.05) {
    warnings.push(`La OG está al límite de la tolerancia alcohólica de ${yeast.name} (${yeast.alcoholTolerancePct}%).`);
  }

  // 5) Equipment checks.
  if (grainKg > equipment.maxGrainKg) {
    const maxBatch = Math.floor(((batchVolumeL * equipment.maxGrainKg) / grainKg) * 2) / 2;
    warnings.push(`El grano (${fmt(grainKg, 2)} kg) supera el máximo de ${equipment.name} (${fmt(equipment.maxGrainKg)} kg): bajá el lote a ~${fmt(maxBatch)} L o sumá extracto/azúcar.`);
  }
  for (const w of state.wb.warnings) if (!/carga de grano/i.test(w) && !warnings.includes(w)) warnings.push(w);

  const brewDay: BrewDayInput = {
    equipment,
    fermentables,
    hops,
    grainTempC: ambientC,
    mashRatioLPerKg: 3,
    mashSteps,
    boilMin: arch.boilMin,
    efficiency,
    batchVolumeL,
    ambientC,
    chillMethod: 'immersion',
  };
  if (opts.system) {
    brewDay.system = opts.system;
    // Multi-vessel systems lauter and sparge; single-vessel ones keep full-volume BIAB.
    if (!isSingleVessel(opts.system)) brewDay.method = 'sparge';
  }
  const fermentation: FermentationInput = {
    og: round(og, 4),
    volumeL: batchVolumeL,
    yeast,
    pitchedBillionCells,
    tempScheduleC: arch.fermentation.tempScheduleC,
    durationDays: arch.fermentation.durationDays,
    wortFermentabilityPct,
  };
  if (arch.fermentation.stopAtAbv !== undefined) fermentation.stopAtAbv = arch.fermentation.stopAtAbv;

  return {
    style,
    targets: { og: round(og, 4), ibu: round(ibu, 1), srm: round(srm, 1), fgEstimate: round(fgEstimate, 4), abvEstimate: round(abvEstimate, 2) },
    fermentables,
    hops,
    yeast,
    brewDay,
    fermentation,
    notes,
    warnings,
  };
}
