/**
 * Full beer-style catalog: every BJCP 2021 beer style with numeric vital statistics, the Argentine-relevant
 * BJCP local styles, a few base-relative specialty examples and the non-BJCP entries of {@link STYLES}.
 *
 * Vital statistics are factual ranges from the public BJCP 2021 Beer Style Guidelines (local styles: BJCP 2021
 * Local Styles appendix) unless `source` says otherwise. Descriptions are original short summaries in
 * rioplatense Spanish. Entries that also exist in {@link STYLES} are taken from it verbatim (same id and numbers).
 */
import { STYLES, type BeerStyle, type Range } from './styles.js';

export type StyleFamily =
  | 'lager-pale'
  | 'lager-amber'
  | 'lager-dark'
  | 'ale-pale-american'
  | 'ale-british'
  | 'ale-british-dark'
  | 'ipa'
  | 'wheat-german'
  | 'wheat-belgian'
  | 'belgian-strong'
  | 'belgian-abbey'
  | 'saison'
  | 'sour'
  | 'stout-porter'
  | 'strong-ale'
  | 'hybrid'
  | 'smoked-specialty'
  | 'low-no';

export interface CatalogStyle extends BeerStyle {
  family: StyleFamily;
}

type R = [number, number];
const r = ([min, max]: R): Range => ({ min, max });

function s(
  id: string,
  name: string,
  bjcp: string | undefined,
  category: string,
  family: StyleFamily,
  og: R,
  fg: R,
  ibu: R,
  srm: R,
  abv: R,
  description: string,
  source?: string,
): CatalogStyle {
  const style: CatalogStyle = { id, name, category, family, og: r(og), fg: r(fg), ibu: r(ibu), srm: r(srm), abv: r(abv), description };
  if (bjcp !== undefined) style.bjcp = bjcp;
  if (source !== undefined) style.source = source;
  return style;
}

/** Reuses an entry of STYLES (same id and numbers) and tags it with a family. */
function base(id: string, family: StyleFamily): CatalogStyle {
  const st = STYLES.find((x) => x.id === id);
  if (!st) throw new Error(`style-catalog: STYLES has no "${id}"`);
  return { ...st, family };
}

const C1 = 'Standard American Beer';
const C2 = 'International Lager';
const C3 = 'Czech Lager';
const C4 = 'Pale Malty European Lager';
const C5 = 'Pale Bitter European Beer';
const C6 = 'Amber Malty European Lager';
const C7 = 'Amber Bitter European Beer';
const C8 = 'Dark European Lager';
const C9 = 'Strong European Beer';
const C10 = 'German Wheat Beer';
const C11 = 'British Bitter';
const C12 = 'Pale Commonwealth Beer';
const C13 = 'Brown British Beer';
const C14 = 'Scottish Ale';
const C15 = 'Irish Beer';
const C16 = 'Dark British Beer';
const C17 = 'Strong British Ale';
const C18 = 'Pale American Ale';
const C19 = 'Amber and Brown American Beer';
const C20 = 'American Porter and Stout';
const C21 = 'IPA';
const C22 = 'Strong American Ale';
const C23 = 'European Sour Ale';
const C24 = 'Belgian Ale';
const C25 = 'Strong Belgian Ale';
const C26 = 'Monastic Ale';
const C27 = 'Historical Beer';
const CX = 'Local Styles';

const APPROX_SPECIALTY = 'Approximate: BJCP gives no fixed numbers for this specialty category; ranges follow a typical base style.';

export const STYLE_CATALOG: readonly CatalogStyle[] = [
  // 1. Standard American Beer
  base('american-light-lager', 'lager-pale'),
  base('american-lager', 'lager-pale'),
  s('cream-ale', 'Cream Ale', '1C', C1, 'hybrid', [1.042, 1.055], [1.006, 1.012], [8, 20], [2, 5], [4.2, 5.6], 'Ale americana liviana y limpia, con adjunto de maíz; se toma como una lager.'),
  base('american-wheat', 'ale-pale-american'),
  // 2. International Lager
  s('international-pale-lager', 'International Pale Lager', '2A', C2, 'lager-pale', [1.042, 1.05], [1.008, 1.012], [18, 25], [2, 6], [4.6, 6.0], 'Lager rubia industrial de todo el mundo: limpia, seca y de amargor moderado.'),
  s('international-amber-lager', 'International Amber Lager', '2B', C2, 'lager-amber', [1.042, 1.055], [1.008, 1.014], [8, 25], [6, 14], [4.6, 6.0], 'Lager ámbar suave, con algo de caramelo y final limpio.'),
  s('international-dark-lager', 'International Dark Lager', '2C', C2, 'lager-dark', [1.044, 1.056], [1.008, 1.012], [8, 20], [14, 30], [4.2, 6.0], 'Lager oscura y liviana, con tostado suave y algo de dulzor.'),
  // 3. Czech Lager
  s('czech-pale-lager', 'Czech Pale Lager', '3A', C3, 'lager-pale', [1.028, 1.044], [1.008, 1.014], [20, 35], [3, 6], [3.0, 4.1], 'Lager checa de sesión, liviana, con pan fresco y Saaz bien presente.'),
  base('czech-premium-pale-lager', 'lager-pale'),
  s('czech-amber-lager', 'Czech Amber Lager', '3C', C3, 'lager-amber', [1.044, 1.06], [1.013, 1.017], [20, 35], [10, 16], [4.4, 5.8], 'Lager checa ámbar, maltosa y acaramelada, con lúpulo especiado.'),
  s('czech-dark-lager', 'Czech Dark Lager', '3D', C3, 'lager-dark', [1.044, 1.06], [1.013, 1.017], [18, 34], [17, 35], [4.4, 5.8], 'Lager checa oscura, rica en malta con chocolate y café suaves.'),
  // 4. Pale Malty European Lager
  base('munich-helles', 'lager-pale'),
  s('festbier', 'Festbier', '4B', C4, 'lager-pale', [1.054, 1.057], [1.01, 1.012], [18, 25], [4, 6], [5.8, 6.3], 'Lager dorada de Oktoberfest: maltosa, redonda y peligrosamente tomable.'),
  s('helles-bock', 'Helles Bock', '4C', C4, 'lager-pale', [1.064, 1.072], [1.011, 1.018], [23, 35], [6, 9], [6.3, 7.4], 'Bock clara y fuerte, con malta intensa y final seco.'),
  // 5. Pale Bitter European Beer
  s('german-leichtbier', 'German Leichtbier', '5A', C5, 'lager-pale', [1.026, 1.034], [1.006, 1.01], [15, 28], [1.5, 4], [2.4, 3.6], 'Lager alemana liviana y baja en alcohol, seca y con lúpulo noble.'),
  base('kolsch', 'hybrid'),
  s('german-helles-exportbier', 'German Helles Exportbier', '5C', C5, 'lager-pale', [1.048, 1.056], [1.01, 1.015], [20, 30], [4, 7], [4.8, 6.0], 'Lager dorada de Dortmund, equilibrada entre malta y lúpulo, algo mineral.'),
  base('german-pils', 'lager-pale'),
  // 6. Amber Malty European Lager
  s('marzen', 'Märzen', '6A', C6, 'lager-amber', [1.054, 1.06], [1.01, 1.014], [18, 24], [8, 17], [5.6, 6.3], 'Lager ámbar de malta Munich/Viena, tostada y limpia; la clásica de fiesta.'),
  s('rauchbier', 'Rauchbier', '6B', C6, 'smoked-specialty', [1.05, 1.057], [1.012, 1.016], [20, 30], [12, 22], [4.8, 6.0], 'Märzen ahumada de Bamberg: humo de haya sobre malta tostada.'),
  s('dunkles-bock', 'Dunkles Bock', '6C', C6, 'lager-dark', [1.064, 1.072], [1.013, 1.019], [20, 27], [14, 22], [6.3, 7.2], 'Bock oscura, maltosa y tostada, sin sabores quemados.'),
  // 7. Amber Bitter European Beer
  base('vienna-lager', 'lager-amber'),
  s('altbier', 'Altbier', '7B', C7, 'hybrid', [1.044, 1.052], [1.008, 1.014], [25, 50], [9, 17], [4.3, 5.5], 'Ale ámbar de Düsseldorf, fermentada fría: maltosa, amarga y limpia.'),
  // 8. Dark European Lager
  s('munich-dunkel', 'Munich Dunkel', '8A', C8, 'lager-dark', [1.048, 1.056], [1.01, 1.016], [18, 28], [17, 28], [4.5, 5.6], 'Lager marrón bávara, con pan tostado y corteza, amargor bajo.'),
  s('schwarzbier', 'Schwarzbier', '8B', C8, 'lager-dark', [1.046, 1.052], [1.01, 1.016], [20, 35], [19, 30], [4.4, 5.4], 'Lager negra y liviana, tostado suave sin astringencia.'),
  // 9. Strong European Beer
  s('doppelbock', 'Doppelbock', '9A', C9, 'lager-amber', [1.072, 1.112], [1.016, 1.024], [16, 26], [6, 25], [7.0, 10.0], 'Bock doble, muy maltosa y rica, con alcohol cálido y bien integrado.'),
  s('eisbock', 'Eisbock', '9B', C9, 'lager-dark', [1.078, 1.12], [1.02, 1.035], [18, 30], [18, 30], [9.0, 14.0], 'Bock concentrada por congelado: densa, dulce y alcohólica.'),
  s('baltic-porter', 'Baltic Porter', '9C', C9, 'lager-dark', [1.06, 1.09], [1.016, 1.024], [20, 40], [17, 30], [6.5, 9.5], 'Porter fuerte fermentada como lager, con fruta oscura y chocolate.'),
  // 10. German Wheat Beer
  base('weissbier', 'wheat-german'),
  s('dunkles-weissbier', 'Dunkles Weissbier', '10B', C10, 'wheat-german', [1.044, 1.057], [1.008, 1.014], [10, 18], [14, 23], [4.3, 5.6], 'Weissbier oscura: banana y clavo con pan tostado y caramelo.'),
  s('weizenbock', 'Weizenbock', '10C', C10, 'wheat-german', [1.064, 1.09], [1.015, 1.022], [15, 30], [6, 25], [6.5, 9.0], 'Trigo fuerte tipo bock, con fruta oscura y especias de levadura.'),
  // 11. British Bitter
  s('ordinary-bitter', 'Ordinary Bitter', '11A', C11, 'ale-british', [1.03, 1.039], [1.007, 1.011], [25, 35], [8, 14], [3.2, 3.8], 'Bitter inglesa de pinta, liviana y amarga, ideal para servir de barril.'),
  base('best-bitter', 'ale-british'),
  s('strong-bitter', 'Strong Bitter', '11C', C11, 'ale-british', [1.048, 1.06], [1.01, 1.016], [30, 50], [8, 18], [4.6, 6.2], 'Bitter más fuerte, con caramelo, fruta y lúpulo inglés marcado.'),
  // 12. Pale Commonwealth Beer
  s('british-golden-ale', 'British Golden Ale', '12A', C12, 'ale-british', [1.038, 1.053], [1.006, 1.012], [20, 45], [2, 6], [3.8, 5.0], 'Ale inglesa dorada y refrescante, con lúpulo floral-cítrico.'),
  s('australian-sparkling-ale', 'Australian Sparkling Ale', '12B', C12, 'ale-british', [1.038, 1.05], [1.004, 1.006], [20, 35], [4, 7], [4.5, 6.0], 'Ale australiana seca y muy carbonatada, con levadura frutal y lúpulo herbal.'),
  base('english-ipa', 'ipa'),
  // 13. Brown British Beer
  s('dark-mild', 'Dark Mild', '13A', C13, 'ale-british-dark', [1.03, 1.038], [1.008, 1.013], [10, 25], [14, 25], [3.0, 3.8], 'Ale inglesa oscura y liviana, maltosa, con caramelo y tostado suave.'),
  s('british-brown-ale', 'British Brown Ale', '13B', C13, 'ale-british-dark', [1.04, 1.052], [1.008, 1.013], [20, 30], [12, 22], [4.2, 5.9], 'Marrón inglesa con nuez, caramelo y chocolate leve.'),
  s('english-porter', 'English Porter', '13C', C13, 'stout-porter', [1.04, 1.052], [1.008, 1.014], [18, 35], [20, 30], [4.0, 5.4], 'Porter inglesa moderada, con chocolate y caramelo más que tostado.'),
  // 14. Scottish Ale
  s('scottish-light', 'Scottish Light', '14A', C14, 'ale-british-dark', [1.03, 1.035], [1.01, 1.013], [10, 20], [17, 25], [2.5, 3.2], 'Escocesa liviana y maltosa, con caramelo suave y lúpulo mínimo.'),
  s('scottish-heavy', 'Scottish Heavy', '14B', C14, 'ale-british-dark', [1.035, 1.04], [1.01, 1.015], [10, 20], [12, 20], [3.2, 3.9], 'Escocesa de sesión, más maltosa que amarga, final algo seco.'),
  s('scottish-export', 'Scottish Export', '14C', C14, 'ale-british-dark', [1.04, 1.06], [1.01, 1.016], [15, 30], [12, 20], [3.9, 6.0], 'La escocesa de mayor cuerpo: malta, caramelo y un toque tostado.'),
  // 15. Irish Beer
  s('irish-red-ale', 'Irish Red Ale', '15A', C15, 'ale-british', [1.036, 1.046], [1.01, 1.014], [18, 28], [9, 14], [3.8, 5.0], 'Roja irlandesa con caramelo suave y final seco algo tostado.'),
  base('irish-stout', 'stout-porter'),
  s('irish-extra-stout', 'Irish Extra Stout', '15C', C15, 'stout-porter', [1.052, 1.062], [1.01, 1.014], [35, 50], [30, 40], [5.5, 6.5], 'Stout irlandesa más fuerte, con café, chocolate amargo y cuerpo medio.'),
  // 16. Dark British Beer
  base('sweet-stout', 'stout-porter'),
  s('oatmeal-stout', 'Oatmeal Stout', '16B', C16, 'stout-porter', [1.045, 1.065], [1.01, 1.018], [25, 40], [22, 40], [4.2, 5.9], 'Stout sedosa por la avena, con café con leche y chocolate.'),
  s('tropical-stout', 'Tropical Stout', '16C', C16, 'stout-porter', [1.056, 1.075], [1.01, 1.018], [30, 50], [30, 40], [5.5, 8.0], 'Stout del Caribe, dulce y frutal, con tostado y alcohol notables.'),
  s('foreign-extra-stout', 'Foreign Extra Stout', '16D', C16, 'stout-porter', [1.056, 1.075], [1.01, 1.018], [50, 70], [30, 40], [6.3, 8.0], 'Stout de exportación, seca y tostada, con amargor firme.'),
  // 17. Strong British Ale
  s('british-strong-ale', 'British Strong Ale', '17A', C17, 'strong-ale', [1.055, 1.08], [1.015, 1.022], [30, 60], [8, 22], [5.5, 8.0], 'Ale inglesa fuerte, maltosa y frutal, con alcohol presente.'),
  s('old-ale', 'Old Ale', '17B', C17, 'strong-ale', [1.055, 1.088], [1.015, 1.022], [30, 60], [10, 22], [5.5, 9.0], 'Ale añeja inglesa, con fruta seca, melaza y notas de guarda.'),
  s('wee-heavy', 'Wee Heavy', '17C', C17, 'strong-ale', [1.07, 1.13], [1.018, 1.04], [17, 35], [14, 25], [6.5, 10.0], 'Escocesa fuerte, muy maltosa y acaramelada, con cuerpo denso.'),
  s('english-barley-wine', 'English Barley Wine', '17D', C17, 'strong-ale', [1.08, 1.12], [1.018, 1.03], [35, 70], [8, 22], [8.0, 12.0], 'Barley wine inglés, rico en malta y fruta, ideal para guardar.'),
  // 18. Pale American Ale
  s('blonde-ale', 'Blonde Ale', '18A', C18, 'ale-pale-american', [1.038, 1.054], [1.008, 1.013], [15, 28], [3, 6], [3.8, 5.5], 'Rubia americana fácil, con malta suave y lúpulo discreto.'),
  base('american-pale-ale', 'ale-pale-american'),
  // 19. Amber and Brown American Beer
  s('american-amber-ale', 'American Amber Ale', '19A', C19, 'ale-pale-american', [1.045, 1.06], [1.01, 1.015], [25, 40], [10, 17], [4.5, 6.2], 'Ámbar americana: caramelo y lúpulo cítrico en equilibrio.'),
  s('california-common', 'California Common', '19B', C19, 'hybrid', [1.048, 1.054], [1.011, 1.014], [30, 45], [9, 14], [4.5, 5.5], 'Lager fermentada tibia, ámbar, con lúpulo mentolado-amaderado.'),
  s('american-brown-ale', 'American Brown Ale', '19C', C19, 'ale-pale-american', [1.045, 1.06], [1.01, 1.016], [20, 30], [18, 35], [4.3, 6.2], 'Marrón americana con chocolate y caramelo, y lúpulo americano.'),
  // 20. American Porter and Stout
  base('american-porter', 'stout-porter'),
  s('american-stout', 'American Stout', '20B', C20, 'stout-porter', [1.05, 1.075], [1.01, 1.022], [35, 75], [30, 40], [5.0, 7.0], 'Stout tostada y con lúpulo americano bien marcado.'),
  s('imperial-stout', 'Imperial Stout', '20C', C20, 'stout-porter', [1.075, 1.115], [1.018, 1.03], [50, 90], [30, 40], [8.0, 12.0], 'Stout enorme: tostado, chocolate, fruta oscura y alcohol.'),
  // 21. IPA
  base('american-ipa', 'ipa'),
  s('belgian-ipa', 'Belgian IPA', '21B', C21, 'ipa', [1.058, 1.08], [1.008, 1.016], [50, 100], [5, 15], [6.2, 9.5], 'IPA con levadura belga: lúpulo americano sobre fenoles y ésteres.'),
  s('black-ipa', 'Black IPA', '21B', C21, 'ipa', [1.05, 1.085], [1.01, 1.018], [50, 90], [25, 40], [5.5, 9.0], 'IPA negra: lúpulo resinoso con tostado suave, sin quemado.'),
  s('brown-ipa', 'Brown IPA', '21B', C21, 'ipa', [1.056, 1.07], [1.008, 1.016], [40, 70], [11, 19], [5.5, 7.5], 'IPA marrón con caramelo y chocolate debajo del lúpulo.'),
  s('red-ipa', 'Red IPA', '21B', C21, 'ipa', [1.056, 1.07], [1.008, 1.016], [40, 70], [11, 19], [5.5, 7.5], 'IPA roja con caramelo y fruta, lúpulo americano intenso.'),
  s('rye-ipa', 'Rye IPA', '21B', C21, 'ipa', [1.056, 1.075], [1.008, 1.014], [50, 75], [6, 14], [5.5, 8.0], 'IPA seca con centeno especiado y lúpulo protagonista.'),
  s('white-ipa', 'White IPA', '21B', C21, 'ipa', [1.056, 1.065], [1.01, 1.016], [40, 70], [5, 8], [5.5, 7.0], 'Cruza de witbier e IPA: trigo, especias y lúpulo frutal.'),
  s('brut-ipa', 'Brut IPA', '21B', C21, 'ipa', [1.046, 1.057], [0.99, 1.004], [20, 30], [2, 4], [6.0, 7.5], 'IPA extra seca y efervescente, casi sin amargor, puro aroma.'),
  base('hazy-ipa', 'ipa'),
  base('session-ipa', 'ipa'),
  // 22. Strong American Ale
  base('double-ipa', 'ipa'),
  s('american-strong-ale', 'American Strong Ale', '22B', C22, 'strong-ale', [1.062, 1.09], [1.014, 1.024], [50, 100], [7, 18], [6.3, 10.0], 'Ale americana fuerte, con caramelo y mucho lúpulo.'),
  s('american-barleywine', 'American Barleywine', '22C', C22, 'strong-ale', [1.08, 1.12], [1.016, 1.03], [50, 100], [9, 18], [8.0, 12.0], 'Barleywine con lúpulo americano intenso sobre una malta enorme.'),
  s('wheatwine', 'Wheatwine', '22D', C22, 'strong-ale', [1.08, 1.12], [1.016, 1.03], [30, 60], [6, 14], [8.0, 12.0], 'Barleywine de trigo: pan, miel y alcohol, con lúpulo medio.'),
  // 23. European Sour Ale
  base('berliner-weisse', 'sour'),
  s('flanders-red-ale', 'Flanders Red Ale', '23B', C23, 'sour', [1.048, 1.057], [1.002, 1.012], [10, 25], [10, 17], [4.6, 6.5], 'Roja flamenca añejada en madera: ácida, frutal y vinosa.'),
  s('oud-bruin', 'Oud Bruin', '23C', C23, 'sour', [1.04, 1.074], [1.008, 1.012], [20, 25], [17, 22], [4.0, 8.0], 'Marrón flamenca agridulce, con fruta oscura y caramelo.'),
  s('lambic', 'Lambic', '23D', C23, 'sour', [1.04, 1.054], [1.001, 1.01], [0, 10], [3, 6], [5.0, 6.5], 'Trigo de fermentación espontánea, ácida y sin gas, de Bruselas.'),
  s('gueuze', 'Gueuze', '23E', C23, 'sour', [1.04, 1.06], [1.0, 1.006], [0, 10], [5, 6], [5.0, 8.0], 'Mezcla de lambics jóvenes y viejos, ácida y muy carbonatada.'),
  s('fruit-lambic', 'Fruit Lambic', '23F', C23, 'sour', [1.04, 1.06], [1.0, 1.01], [0, 10], [3, 7], [5.0, 7.0], 'Lambic con fruta (cereza, frambuesa): ácida y muy frutal.', 'BJCP 2021; SRM depends on the fruit (pale base shown).'),
  s('gose', 'Gose', '23G', C23, 'sour', [1.036, 1.056], [1.006, 1.01], [5, 12], [3, 4], [4.2, 4.8], 'Trigo ácida con sal y coriandro, refrescante.'),
  // 24. Belgian Ale
  base('witbier', 'wheat-belgian'),
  s('belgian-pale-ale', 'Belgian Pale Ale', '24B', C24, 'belgian-abbey', [1.048, 1.054], [1.01, 1.014], [20, 30], [8, 14], [4.8, 5.5], 'Pale ale belga cobriza, con galleta, fruta y especia leve.'),
  s('biere-de-garde', 'Bière de Garde', '24C', C24, 'saison', [1.06, 1.08], [1.008, 1.016], [18, 28], [6, 19], [6.0, 8.5], 'Ale francesa de guarda, maltosa y tostadita, fermentada fresca.'),
  // 25. Strong Belgian Ale
  base('belgian-blond', 'belgian-strong'),
  base('saison', 'saison'),
  s('saison-table', 'Saison (table)', '25B', C25, 'saison', [1.033, 1.047], [1.002, 1.008], [20, 35], [5, 14], [3.5, 5.0], 'Saison de mesa, liviana y muy seca, especiada por la levadura.', 'BJCP 2021 gives ABV for table strength; OG range approximate.'),
  s('saison-super', 'Saison (super)', '25B', C25, 'saison', [1.065, 1.08], [1.002, 1.012], [20, 35], [5, 14], [7.0, 9.5], 'Saison fuerte, seca y especiada, con alcohol bien escondido.', 'BJCP 2021 gives ABV for super strength; OG/FG ranges approximate.'),
  s('belgian-golden-strong', 'Belgian Golden Strong Ale', '25C', C25, 'belgian-strong', [1.07, 1.095], [1.005, 1.016], [22, 35], [3, 6], [7.5, 10.5], 'Dorada fuerte belga: seca, efervescente, frutal y engañosa.'),
  // 26. Monastic Ale
  base('trappist-single', 'belgian-abbey'),
  base('dubbel', 'belgian-abbey'),
  base('tripel', 'belgian-strong'),
  s('belgian-dark-strong', 'Belgian Dark Strong Ale', '26D', C26, 'belgian-strong', [1.075, 1.11], [1.01, 1.024], [20, 35], [12, 22], [8.0, 12.0], 'Belga oscura y fuerte, con pasas, ciruela, caramelo y especia.'),
  // 27. Historical Beer
  s('kentucky-common', 'Kentucky Common', '27', C27, 'hybrid', [1.044, 1.055], [1.01, 1.018], [15, 30], [11, 20], [4.0, 5.5], 'Ale oscura de Louisville con maíz, para tomar fresca y rápido.'),
  s('lichtenhainer', 'Lichtenhainer', '27', C27, 'sour', [1.032, 1.04], [1.004, 1.008], [5, 12], [3, 6], [3.5, 4.7], 'Trigo ácida y ahumada de Turingia, liviana y refrescante.'),
  s('london-brown-ale', 'London Brown Ale', '27', C27, 'ale-british-dark', [1.033, 1.038], [1.012, 1.015], [15, 20], [22, 35], [2.8, 3.6], 'Marrón londinense muy dulce y liviana, con caramelo y tostado.'),
  s('piwo-grodziskie', 'Piwo Grodziskie', '27', C27, 'smoked-specialty', [1.028, 1.032], [1.006, 1.012], [20, 35], [3, 6], [2.5, 3.3], 'Trigo ahumado con roble polaco, liviana, amarga y muy gasificada.'),
  s('pre-prohibition-lager', 'Pre-Prohibition Lager', '27', C27, 'lager-pale', [1.044, 1.06], [1.01, 1.015], [25, 40], [3, 6], [4.5, 6.0], 'Pilsner americana antigua con maíz y lúpulo con carácter.'),
  s('pre-prohibition-porter', 'Pre-Prohibition Porter', '27', C27, 'stout-porter', [1.046, 1.06], [1.01, 1.016], [20, 30], [18, 30], [4.5, 6.0], 'Porter americana antigua, con adjuntos y tostado moderado.'),
  s('roggenbier', 'Roggenbier', '27', C27, 'wheat-german', [1.046, 1.056], [1.01, 1.014], [10, 20], [14, 19], [4.5, 6.0], 'Centeno bávaro con levadura de weizen: especiado y terroso.'),
  s('sahti', 'Sahti', '27', C27, 'smoked-specialty', [1.076, 1.12], [1.016, 1.038], [7, 15], [4, 22], [7.0, 11.0], 'Granjera finlandesa con enebro y centeno, sin hervir, dulce y fuerte.'),
  // Local styles (BJCP 2021 appendix)
  s('dorada-pampeana', 'Dorada Pampeana', 'X1', CX, 'hybrid', [1.042, 1.054], [1.009, 1.013], [15, 22], [3, 5], [4.3, 5.5], 'La rubia argentina de los inicios caseros: liviana, limpia y con un toque de adjunto.'),
  s('ipa-argenta', 'IPA Argenta', 'X2', CX, 'ipa', [1.055, 1.065], [1.008, 1.015], [35, 60], [6, 15], [5.0, 6.5], 'IPA con lúpulo patagónico cítrico y algo de trigo; seca y aromática.'),
  s('catharina-sour', 'Catharina Sour', 'X4', CX, 'sour', [1.039, 1.048], [1.004, 1.012], [2, 8], [2, 7], [4.0, 5.5], 'Sour de trigo brasileña con fruta fresca, ligera y refrescante.', 'BJCP 2021 local style; SRM varies with the fruit.'),
  s('new-zealand-pilsner', 'New Zealand Pilsner', 'X5', CX, 'lager-pale', [1.044, 1.056], [1.009, 1.014], [25, 45], [2, 7], [4.5, 5.8], 'Pilsner con lúpulos neozelandeses: lima, fruta tropical y vino blanco.'),
  // Specialty examples (base-relative)
  s('brett-beer', 'Brett Beer (pale base)', '28A', 'American Wild Ale', 'sour', [1.044, 1.06], [1.002, 1.01], [20, 40], [3, 10], [4.5, 6.5], 'Pale ale fermentada con Brettanomyces: seca, funky y frutal.', APPROX_SPECIALTY),
  s('winter-seasonal', 'Winter Seasonal Beer', '30C', 'Spiced Beer', 'smoked-specialty', [1.06, 1.08], [1.012, 1.02], [20, 40], [12, 30], [6.0, 8.0], 'Cerveza de invierno maltosa y especiada (canela, clavo, cáscara).', APPROX_SPECIALTY),
  s('smoked-porter', 'Classic Style Smoked Beer (porter)', '32A', 'Smoked Beer', 'smoked-specialty', [1.05, 1.065], [1.012, 1.018], [25, 45], [22, 40], [4.8, 6.5], 'Porter con malta ahumada: tostado y humo en equilibrio.', APPROX_SPECIALTY),
  s('wood-aged-imperial-stout', 'Wood-Aged Imperial Stout', '33A', 'Wood Beer', 'smoked-specialty', [1.075, 1.115], [1.018, 1.03], [50, 90], [30, 40], [8.0, 12.0], 'Imperial stout pasada por madera: vainilla, coco y taninos suaves.', APPROX_SPECIALTY),
  // Non-BJCP
  base('table-beer', 'low-no'),
  base('low-alcohol', 'low-no'),
  s('non-alcoholic-lager', 'Non-alcoholic lager', undefined, 'Low/No alcohol', 'low-no', [1.02, 1.034], [1.012, 1.03], [8, 25], [2, 6], [0, 0.5], 'Rubia sin alcohol (≤0,5%): cuerpo de malta y lúpulo, fermentación limitada.', 'Approximate; ≤0.5% ABV follows common legal definitions of non-alcoholic beer. Other ranges are broad.'),
];

export function findCatalogStyle(id: string): CatalogStyle | undefined {
  return STYLE_CATALOG.find((x) => x.id === id);
}
