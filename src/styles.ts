/**
 * Numeric beer-style ranges (BJCP-like) and recipe checking.
 *
 * Ranges are factual vital statistics taken from the public BJCP 2021 Beer Style Guidelines
 * unless `source` says otherwise. Descriptions are original short summaries (Spanish).
 */

export interface Range {
  min: number;
  max: number;
}

export interface BeerStyle {
  id: string;
  name: string;
  /** BJCP 2021 code where applicable. */
  bjcp?: string;
  category: string;
  og: Range;
  fg: Range;
  ibu: Range;
  srm: Range;
  abv: Range;
  description: string;
  /** Present when ranges are not from BJCP 2021 or are approximate. */
  source?: string;
}

const r = (min: number, max: number): Range => ({ min, max });

export const STYLES: readonly BeerStyle[] = [
  { id: 'american-light-lager', name: 'American Light Lager', bjcp: '1A', category: 'Standard American Beer', og: r(1.028, 1.04), fg: r(0.998, 1.008), ibu: r(8, 12), srm: r(2, 3), abv: r(2.8, 4.2), description: 'Lager muy liviana y seca, casi sin sabor a malta ni lúpulo; muy carbonatada y refrescante.' },
  { id: 'american-lager', name: 'American Lager', bjcp: '1B', category: 'Standard American Beer', og: r(1.04, 1.05), fg: r(1.004, 1.01), ibu: r(8, 18), srm: r(2, 3.5), abv: r(4.2, 5.3), description: 'Lager pálida y limpia, con adjuntos que aligeran el cuerpo; amargor bajo.' },
  { id: 'american-wheat', name: 'American Wheat Beer', bjcp: '1D', category: 'Standard American Beer', og: r(1.04, 1.055), fg: r(1.008, 1.013), ibu: r(15, 30), srm: r(3, 6), abv: r(4.0, 5.5), description: 'Cerveza de trigo con levadura limpia, sin los fenoles ni ésteres de banana de las alemanas.' },
  { id: 'munich-helles', name: 'Munich Helles', bjcp: '4A', category: 'Pale Malty European Lager', og: r(1.044, 1.048), fg: r(1.006, 1.012), ibu: r(16, 22), srm: r(3, 5), abv: r(4.7, 5.4), description: 'Lager dorada bávara con malta pan-galleta suave y amargor justo para equilibrar.' },
  { id: 'kolsch', name: 'Kölsch', bjcp: '5B', category: 'Pale Bitter European Beer', og: r(1.044, 1.05), fg: r(1.007, 1.011), ibu: r(18, 30), srm: r(3.5, 5), abv: r(4.4, 5.2), description: 'Ale de Colonia fermentada fría y lagereada: delicada, frutal leve y muy limpia.' },
  { id: 'german-pils', name: 'German Pils', bjcp: '5D', category: 'Pale Bitter European Beer', og: r(1.044, 1.05), fg: r(1.008, 1.013), ibu: r(22, 40), srm: r(2, 4), abv: r(4.4, 5.2), description: 'Lager pálida, seca y amarga con lúpulo noble floral y final crocante.' },
  { id: 'czech-premium-pale-lager', name: 'Czech Premium Pale Lager', bjcp: '3B', category: 'Czech Lager', og: r(1.044, 1.06), fg: r(1.013, 1.017), ibu: r(30, 45), srm: r(3.5, 6), abv: r(4.2, 5.8), description: 'Lager checa dorada con malta rica, Saaz especiado y amargor redondo.' },
  { id: 'vienna-lager', name: 'Vienna Lager', bjcp: '7A', category: 'Amber Malty European Lager', og: r(1.048, 1.055), fg: r(1.01, 1.014), ibu: r(18, 30), srm: r(9, 15), abv: r(4.7, 5.5), description: 'Lager ámbar con malta tostada suave y final seco.' },
  { id: 'weissbier', name: 'Weissbier (Hefeweizen)', bjcp: '10A', category: 'German Wheat Beer', og: r(1.044, 1.053), fg: r(1.008, 1.014), ibu: r(8, 15), srm: r(2, 6), abv: r(4.3, 5.6), description: 'Trigo bávaro turbio con banana y clavo de la levadura; muy carbonatada.' },
  { id: 'best-bitter', name: 'Best Bitter (English Bitter)', bjcp: '11B', category: 'British Bitter', og: r(1.04, 1.048), fg: r(1.008, 1.012), ibu: r(25, 40), srm: r(8, 16), abv: r(3.8, 4.6), description: 'Ale inglesa de sesión, maltosa con caramelo leve y lúpulo terroso.' },
  { id: 'english-ipa', name: 'English IPA', bjcp: '12C', category: 'Pale Commonwealth Beer', og: r(1.05, 1.07), fg: r(1.01, 1.015), ibu: r(40, 60), srm: r(6, 14), abv: r(5.0, 7.5), description: 'IPA inglesa con lúpulo terroso-floral y más malta que la americana.' },
  { id: 'irish-stout', name: 'Irish Stout', bjcp: '15B', category: 'Irish Beer', og: r(1.036, 1.044), fg: r(1.007, 1.011), ibu: r(25, 45), srm: r(25, 40), abv: r(3.8, 5.0), description: 'Negra seca de cebada tostada, café amargo y cuerpo liviano.' },
  { id: 'sweet-stout', name: 'Sweet Stout', bjcp: '16A', category: 'Dark British Beer', og: r(1.044, 1.06), fg: r(1.012, 1.024), ibu: r(20, 40), srm: r(30, 40), abv: r(4.0, 6.0), description: 'Stout dulce, a menudo con lactosa; chocolate con leche y cuerpo cremoso.' },
  { id: 'american-pale-ale', name: 'American Pale Ale', bjcp: '18B', category: 'Pale American Ale', og: r(1.045, 1.06), fg: r(1.01, 1.015), ibu: r(30, 50), srm: r(5, 10), abv: r(4.5, 6.2), description: 'Pale ale con lúpulo americano cítrico-resinoso y base de malta limpia.' },
  { id: 'american-porter', name: 'American Porter (Robust)', bjcp: '20A', category: 'American Porter and Stout', og: r(1.05, 1.07), fg: r(1.012, 1.018), ibu: r(25, 50), srm: r(22, 40), abv: r(4.8, 6.5), description: 'Porter robusta, tostada y chocolatosa, con lúpulo presente.' },
  { id: 'american-ipa', name: 'American IPA', bjcp: '21A', category: 'IPA', og: r(1.056, 1.07), fg: r(1.008, 1.014), ibu: r(40, 70), srm: r(6, 14), abv: r(5.5, 7.5), description: 'IPA seca y amarga, protagonismo total del lúpulo americano.' },
  { id: 'hazy-ipa', name: 'Hazy IPA (NEIPA)', bjcp: '21C', category: 'IPA', og: r(1.06, 1.085), fg: r(1.01, 1.015), ibu: r(25, 60), srm: r(3, 7), abv: r(6.0, 9.0), description: 'IPA turbia y jugosa, aroma tropical intenso y amargor suave.' },
  { id: 'session-ipa', name: 'Session IPA', category: 'IPA', og: r(1.038, 1.052), fg: r(1.006, 1.012), ibu: r(35, 55), srm: r(4, 8), abv: r(3.7, 5.0), description: 'IPA de baja graduación con mucho aroma de lúpulo y cuerpo liviano.', source: 'Approximate; modeled on Brewers Association Session IPA guidelines (not a BJCP 2021 numeric style).' },
  { id: 'double-ipa', name: 'Double IPA', bjcp: '22A', category: 'Strong American Ale', og: r(1.065, 1.085), fg: r(1.008, 1.018), ibu: r(60, 100), srm: r(6, 14), abv: r(7.5, 10.0), description: 'IPA fuerte, intensamente lupulada y aun así seca y bebible.' },
  { id: 'berliner-weisse', name: 'Berliner Weisse', bjcp: '23A', category: 'European Sour Ale', og: r(1.028, 1.032), fg: r(1.003, 1.006), ibu: r(3, 8), srm: r(2, 3), abv: r(2.8, 3.8), description: 'Trigo ácida, liviana y muy efervescente.' },
  { id: 'witbier', name: 'Witbier', bjcp: '24A', category: 'Belgian Ale', og: r(1.044, 1.052), fg: r(1.008, 1.012), ibu: r(8, 20), srm: r(2, 4), abv: r(4.5, 5.5), description: 'Trigo belga turbia con cáscara de naranja y coriandro.' },
  { id: 'belgian-blond', name: 'Belgian Blond Ale', bjcp: '25A', category: 'Strong Belgian Ale', og: r(1.062, 1.075), fg: r(1.008, 1.018), ibu: r(15, 30), srm: r(4, 6), abv: r(6.0, 7.5), description: 'Belga dorada de graduación media, frutal-especiada y algo dulce.' },
  { id: 'saison', name: 'Saison (standard)', bjcp: '25B', category: 'Strong Belgian Ale', og: r(1.048, 1.065), fg: r(1.002, 1.008), ibu: r(20, 35), srm: r(5, 14), abv: r(5.0, 7.0), description: 'Granjera belga muy seca y carbonatada, especiada por la levadura.' },
  { id: 'trappist-single', name: 'Trappist Single', bjcp: '26A', category: 'Monastic Ale', og: r(1.044, 1.054), fg: r(1.004, 1.01), ibu: r(25, 45), srm: r(3, 5), abv: r(4.8, 6.0), description: 'Belga pálida y seca de consumo diario de los monasterios.' },
  { id: 'table-beer', name: 'Table beer (Tafelbier)', category: 'Low strength', og: r(1.024, 1.036), fg: r(1.002, 1.008), ibu: r(10, 25), srm: r(2, 12), abv: r(1.5, 3.5), description: 'Cerveza de mesa de baja graduación, liviana pero con sabor.', source: 'Approximate range from historical/commercial examples; not a BJCP 2021 style.' },
  { id: 'dubbel', name: 'Belgian Dubbel', bjcp: '26B', category: 'Monastic Ale', og: r(1.062, 1.075), fg: r(1.008, 1.018), ibu: r(15, 25), srm: r(10, 17), abv: r(6.0, 7.6), description: 'Abadía marrón rojiza con frutos secos, caramelo oscuro y levadura especiada.' },
  { id: 'tripel', name: 'Belgian Tripel', bjcp: '26C', category: 'Monastic Ale', og: r(1.075, 1.085), fg: r(1.008, 1.014), ibu: r(20, 40), srm: r(4.5, 7), abv: r(7.5, 9.5), description: 'Dorada fuerte y seca, especiada y frutal, alcohol bien escondido.' },
  { id: 'low-alcohol', name: 'Low alcohol / Non-alcoholic', category: 'Low/No alcohol', og: r(1.02, 1.045), fg: r(1.006, 1.03), ibu: r(5, 50), srm: r(2, 40), abv: r(0, 1.2), description: 'Cerveza sin alcohol (≤0,5%) o baja en alcohol (≤1,2%): fermentación limitada o levadura maltosa-negativa.', source: 'Approximate; ABV limits follow common legal definitions (≤0.5% NA, ≤1.2% low alcohol). Other ranges are broad.' },
];

export interface RecipeStats {
  og: number;
  fg: number;
  ibu: number;
  srm: number;
  abv: number;
}

export type StyleParamStatus = 'low' | 'ok' | 'high';

export interface StyleParamCheck {
  value: number;
  min: number;
  max: number;
  status: StyleParamStatus;
}

export function findStyle(id: string): BeerStyle | undefined {
  return STYLES.find((s) => s.id === id);
}

/** Decimals each statistic is displayed (and therefore compared) with. */
export const STYLE_CHECK_DECIMALS: Record<keyof RecipeStats, number> = { og: 3, fg: 3, abv: 1, srm: 1, ibu: 0 };

/**
 * Compares each vital statistic against the style range (inclusive). Values are rounded to their display
 * precision ({@link STYLE_CHECK_DECIMALS}) first, so a FG shown as "1.010" is never flagged below a 1.010 minimum.
 * `value` in the result is the unrounded input.
 */
export function checkRecipeAgainstStyle(stats: RecipeStats, style: BeerStyle): Record<keyof RecipeStats, StyleParamCheck> & { allOk: boolean } {
  const check = (key: keyof RecipeStats): StyleParamCheck => {
    const value = stats[key];
    const range = style[key];
    const p = 10 ** STYLE_CHECK_DECIMALS[key];
    const shown = Math.round(value * p) / p;
    const eps = 1e-9;
    const status: StyleParamStatus = shown < range.min - eps ? 'low' : shown > range.max + eps ? 'high' : 'ok';
    return { value, min: range.min, max: range.max, status };
  };
  const result = {
    og: check('og'),
    fg: check('fg'),
    ibu: check('ibu'),
    srm: check('srm'),
    abv: check('abv'),
  };
  return { ...result, allOk: Object.values(result).every((c) => c.status === 'ok') };
}
