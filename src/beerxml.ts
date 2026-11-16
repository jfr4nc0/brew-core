/**
 * BeerXML 1.0 import/export for recipes (RECIPE records only).
 *
 * Pure string processing with a small tolerant XML reader (no DOMParser), so it runs in Node and
 * the browser. BeerXML units: kg, L, minutes, °C, color in °Lovibond (fermentables) / SRM,
 * alpha and yield in percent, efficiency in percent.
 * Spec: BeerXML 1.0 standard (beerxml.com, 2004).
 */
import type { Hop, HopUse } from './bitterness.js';
import { ebcToLovibond, lovibondToSrm, srmToEbc } from './color.js';
import { SUCROSE_PPG, type Fermentable } from './gravity.js';

// ---------------------------------------------------------------- minimal XML reader

/** Elements nested deeper than this are ignored by {@link parseXml}. */
export const MAX_XML_DEPTH = 256;
/** How many open elements a closing tag searches for its match before being ignored. */
const MAX_CLOSE_SEARCH = 64;

/** Index of the `>` that ends the tag opened at `lt`, skipping `>` inside quoted attribute values; −1 if none. */
function tagEnd(xml: string, lt: number): number {
  let quote = '';
  for (let j = lt + 1; j < xml.length; j++) {
    const c = xml[j];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return j;
  }
  return -1;
}

export interface XmlNode {
  name: string;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

/**
 * Parses XML into a tree. Tolerant: ignores the prolog, comments, processing instructions and DOCTYPE,
 * keeps CDATA as text, drops attributes, and closes unbalanced tags at the end of their parent.
 * Tag names are upper-cased (BeerXML is upper case by convention).
 *
 * Hardened against hostile input: a closing tag only searches the innermost
 * {@link MAX_CLOSE_SEARCH} open elements, and elements nested deeper than {@link MAX_XML_DEPTH}
 * are ignored (their text goes to the deepest kept ancestor), so parsing stays linear.
 */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', children: [], text: '' };
  const stack: XmlNode[] = [root];
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) {
      stack[stack.length - 1].text += decodeEntities(xml.slice(i));
      break;
    }
    if (lt > i) stack[stack.length - 1].text += decodeEntities(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? xml.length : end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      stack[stack.length - 1].text += xml.slice(lt + 9, end < 0 ? xml.length : end);
      i = end < 0 ? xml.length : end + 3;
    } else if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const end = xml.indexOf('>', lt);
      i = end < 0 ? xml.length : end + 1;
    } else {
      const end = xml[lt + 1] === '/' ? xml.indexOf('>', lt) : tagEnd(xml, lt);
      if (end < 0) break;
      const raw = xml.slice(lt + 1, end).trim();
      i = end + 1;
      if (raw.startsWith('/')) {
        const name = raw.slice(1).trim().toUpperCase();
        const floor = Math.max(1, stack.length - MAX_CLOSE_SEARCH);
        for (let k = stack.length - 1; k >= floor; k--) {
          if (stack[k].name === name) {
            stack.length = k;
            break;
          }
        }
        continue;
      }
      const selfClosing = raw.endsWith('/');
      const name = (raw.match(/^[^\s/>]+/)?.[0] ?? '').toUpperCase();
      if (!name || stack.length > MAX_XML_DEPTH) continue;
      const node: XmlNode = { name, children: [], text: '' };
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }
  return root;
}

const child = (node: XmlNode | undefined, name: string): XmlNode | undefined => node?.children.find((c) => c.name === name);
const childrenOf = (node: XmlNode | undefined, name: string): XmlNode[] => node?.children.filter((c) => c.name === name) ?? [];
const text = (node: XmlNode | undefined, name: string): string | undefined => {
  const t = child(node, name)?.text.trim();
  return t ? t : undefined;
};
const num = (node: XmlNode | undefined, name: string): number | undefined => {
  const t = text(node, name);
  if (t === undefined) return undefined;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};

// ---------------------------------------------------------------- recipe model

export interface BeerXmlYeast {
  name: string;
  lab?: string;
  productId?: string;
  form: 'dry' | 'liquid';
  /** BeerXML yeast TYPE (default 'Ale'). */
  type?: 'Ale' | 'Lager' | 'Wheat' | 'Wine' | 'Champagne';
  /** Apparent attenuation, percent. */
  attenuationPct?: number;
}

export interface BeerXmlMashStep {
  name: string;
  type: 'Infusion' | 'Temperature' | 'Decoction';
  stepTempC: number;
  stepTimeMin: number;
  infuseAmountL?: number;
}

export interface BeerXmlRecipe {
  name: string;
  type?: string;
  brewer?: string;
  styleName?: string;
  batchSizeL: number;
  boilSizeL?: number;
  boilTimeMin?: number;
  /** Brewhouse efficiency, fraction (BeerXML stores percent). */
  efficiency?: number;
  fermentables: Fermentable[];
  hops: Hop[];
  yeasts: BeerXmlYeast[];
  mashSteps: BeerXmlMashStep[];
  og?: number;
  fg?: number;
  notes?: string;
}

/** Yield % (fine grind, dry basis) ↔ potential SG, the same relation used by the recipe tool: SG = 1 + yield·0.046214. */
const yieldToSg = (yieldPct: number) => 1 + (yieldPct / 100) * (SUCROSE_PPG / 1000);
const sgToYield = (sg: number) => ((sg - 1) * 1000 * 100) / SUCROSE_PPG;

function parseFermentable(n: XmlNode): Fermentable {
  const type = (text(n, 'TYPE') ?? 'Grain').toLowerCase();
  const kind: Fermentable['kind'] = type === 'sugar' ? 'sugar' : type.includes('extract') ? 'extract' : type === 'adjunct' ? 'adjunct' : 'grain';
  const yieldPct = num(n, 'YIELD') ?? 75;
  const lovibond = num(n, 'COLOR') ?? 2;
  return {
    name: text(n, 'NAME') ?? 'Fermentable',
    kind,
    amountKg: num(n, 'AMOUNT') ?? 0,
    potentialSg: yieldToSg(yieldPct),
    colorEbc: Math.max(0, srmToEbc(lovibondToSrm(lovibond))),
    mashed: kind === 'grain' || kind === 'adjunct',
  };
}

/**
 * BeerXML USE → HopUse. There is no mash-hop use in this model: mash hops are imported as
 * first-wort hops (in the kettle for the whole boil), the closest behavior, and noted in the recipe NOTES.
 */
const USE_FROM_XML: Record<string, HopUse> = { boil: 'boil', 'dry hop': 'dryhop', 'first wort': 'firstwort', aroma: 'whirlpool', mash: 'firstwort' };
const WHIRLPOOL_NOTE = /whirlpool:\s*(\d+(?:[.,]\d+)?)\s*C/i;

function parseHop(n: XmlNode, boilTimeMin: number): Hop {
  const rawUse = (text(n, 'USE') ?? 'Boil').toLowerCase();
  const use = USE_FROM_XML[rawUse] ?? 'boil';
  const form = (text(n, 'FORM') ?? 'Pellet').toLowerCase();
  const hop: Hop = {
    name: text(n, 'NAME') ?? 'Lúpulo',
    alphaPct: num(n, 'ALPHA') ?? 0,
    amountG: (num(n, 'AMOUNT') ?? 0) * 1000,
    // Dry hop TIME is minutes in contact (days × 1440); mash hops boil the whole boil as first wort.
    timeMin: rawUse === 'mash' ? boilTimeMin : (num(n, 'TIME') ?? 0),
    use,
    form: form === 'leaf' || form === 'plug' ? 'leaf' : 'pellet',
  };
  const wp = text(n, 'NOTES')?.match(WHIRLPOOL_NOTE);
  if (use === 'whirlpool' && wp) hop.whirlpoolTempC = Number(wp[1].replace(',', '.'));
  return hop;
}

const YEAST_TYPES = ['Ale', 'Lager', 'Wheat', 'Wine', 'Champagne'] as const;

function parseYeast(n: XmlNode): BeerXmlYeast {
  const type = (text(n, 'TYPE') ?? '').toLowerCase();
  return {
    name: text(n, 'NAME') ?? 'Levadura',
    type: YEAST_TYPES.find((t) => t.toLowerCase() === type),
    lab: text(n, 'LABORATORY'),
    productId: text(n, 'PRODUCT_ID'),
    form: (text(n, 'FORM') ?? 'Dry').toLowerCase() === 'liquid' ? 'liquid' : 'dry',
    attenuationPct: num(n, 'ATTENUATION'),
  };
}

function parseMashStep(n: XmlNode): BeerXmlMashStep {
  const t = (text(n, 'TYPE') ?? 'Infusion').toLowerCase();
  return {
    name: text(n, 'NAME') ?? 'Escalón',
    type: t === 'temperature' ? 'Temperature' : t === 'decoction' ? 'Decoction' : 'Infusion',
    stepTempC: num(n, 'STEP_TEMP') ?? 66,
    stepTimeMin: num(n, 'STEP_TIME') ?? 60,
    infuseAmountL: num(n, 'INFUSE_AMOUNT'),
  };
}

/** Parses every RECIPE in a BeerXML document. Throws when none is found. */
export function parseBeerXml(xml: string): BeerXmlRecipe[] {
  const root = parseXml(xml);
  const found: XmlNode[] = [];
  // Iterative depth-first walk in document order (no recursion on deep documents).
  const pending: XmlNode[] = [...root.children].reverse();
  while (pending.length) {
    const n = pending.pop() as XmlNode;
    if (n.name === 'RECIPE') found.push(n);
    else for (let k = n.children.length - 1; k >= 0; k--) pending.push(n.children[k]);
  }
  if (!found.length) throw new Error('No se encontró ninguna RECIPE en el BeerXML');
  return found.map((r) => {
    const eff = num(r, 'EFFICIENCY');
    const boilTimeMin = num(r, 'BOIL_TIME');
    const hopNodes = childrenOf(child(r, 'HOPS'), 'HOP');
    const mashHops = hopNodes.filter((h) => (text(h, 'USE') ?? '').toLowerCase() === 'mash').map((h) => text(h, 'NAME') ?? 'Lúpulo');
    const notes = [
      text(r, 'NOTES'),
      mashHops.length ? `Lúpulo de macerado importado como primer mosto: ${mashHops.join(', ')}.` : undefined,
    ].filter(Boolean).join('\n');
    return {
      name: text(r, 'NAME') ?? 'Receta importada',
      type: text(r, 'TYPE'),
      brewer: text(r, 'BREWER'),
      styleName: text(child(r, 'STYLE'), 'NAME'),
      batchSizeL: num(r, 'BATCH_SIZE') ?? 20,
      boilSizeL: num(r, 'BOIL_SIZE'),
      boilTimeMin,
      efficiency: eff !== undefined ? eff / 100 : undefined,
      fermentables: childrenOf(child(r, 'FERMENTABLES'), 'FERMENTABLE').map(parseFermentable),
      hops: hopNodes.map((h) => parseHop(h, boilTimeMin ?? 60)),
      yeasts: childrenOf(child(r, 'YEASTS'), 'YEAST').map(parseYeast),
      mashSteps: childrenOf(child(child(r, 'MASH'), 'MASH_STEPS'), 'MASH_STEP').map(parseMashStep),
      og: num(r, 'OG'),
      fg: num(r, 'FG'),
      notes: notes || undefined,
    };
  });
}

// ---------------------------------------------------------------- writer

// Characters not allowed in XML 1.0 (C0 controls except tab/LF/CR, and U+FFFE/U+FFFF) are dropped.
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const esc = (s: string) => s.replace(XML_INVALID, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const round = (n: number, digits = 4) => String(Number(n.toFixed(digits)));
const tag = (name: string, value: string | number | undefined, indent: string, digits = 4): string =>
  value === undefined ? '' : `${indent}<${name}>${typeof value === 'number' ? round(value, digits) : esc(value)}</${name}>\n`;

const USE_TO_XML: Record<HopUse, string> = { boil: 'Boil', dryhop: 'Dry Hop', firstwort: 'First Wort', whirlpool: 'Aroma' };
const KIND_TO_XML: Record<Fermentable['kind'], string> = { grain: 'Grain', extract: 'Extract', sugar: 'Sugar', adjunct: 'Adjunct' };

function fermentablePotentialSg(f: Fermentable): number {
  return f.potentialSg ?? yieldToSg(f.extractPct ?? 75);
}

/** Serializes recipes to a BeerXML 1.0 document (RECIPES root). */
export function toBeerXml(recipes: readonly BeerXmlRecipe[]): string {
  const i2 = '  ';
  const i3 = '    ';
  const i4 = '      ';
  const i5 = '        ';
  let out = '<?xml version="1.0" encoding="UTF-8"?>\n<RECIPES>\n';
  for (const r of recipes) {
    out += `${i2}<RECIPE>\n`;
    out += tag('NAME', r.name, i3) + tag('VERSION', 1, i3) + tag('TYPE', r.type ?? 'All Grain', i3) + tag('BREWER', r.brewer ?? 'SolarPunk', i3);
    out += `${i3}<STYLE>\n${tag('NAME', r.styleName ?? 'Sin estilo', i4)}${tag('VERSION', 1, i4)}${tag('CATEGORY', '', i4)}${tag('CATEGORY_NUMBER', '', i4)}${tag('STYLE_LETTER', '', i4)}${tag('STYLE_GUIDE', '', i4)}${tag('TYPE', 'Ale', i4)}${tag('OG_MIN', 1, i4)}${tag('OG_MAX', 1.2, i4)}${tag('FG_MIN', 0.99, i4)}${tag('FG_MAX', 1.05, i4)}${tag('IBU_MIN', 0, i4)}${tag('IBU_MAX', 150, i4)}${tag('COLOR_MIN', 0, i4)}${tag('COLOR_MAX', 80, i4)}${i3}</STYLE>\n`;
    out += tag('BATCH_SIZE', r.batchSizeL, i3) + tag('BOIL_SIZE', r.boilSizeL ?? r.batchSizeL * 1.25, i3) + tag('BOIL_TIME', r.boilTimeMin ?? 60, i3);
    out += tag('EFFICIENCY', r.efficiency !== undefined ? r.efficiency * 100 : undefined, i3);
    out += `${i3}<HOPS>\n`;
    for (const h of r.hops) {
      out += `${i4}<HOP>\n${tag('NAME', h.name, i5)}${tag('VERSION', 1, i5)}${tag('ALPHA', h.alphaPct, i5)}${tag('AMOUNT', h.amountG / 1000, i5, 6)}${tag('USE', USE_TO_XML[h.use], i5)}${tag('TIME', h.timeMin, i5)}${tag('FORM', h.form === 'leaf' ? 'Leaf' : 'Pellet', i5)}${h.use === 'whirlpool' && h.whirlpoolTempC !== undefined ? tag('NOTES', `whirlpool:${round(h.whirlpoolTempC, 1)}C`, i5) : ''}${i4}</HOP>\n`;
    }
    out += `${i3}</HOPS>\n${i3}<FERMENTABLES>\n`;
    for (const f of r.fermentables) {
      const kind = f.kind === 'extract' ? (f.name.toLowerCase().includes('dry') || f.name.toLowerCase().includes('seco') ? 'Dry Extract' : 'Extract') : KIND_TO_XML[f.kind];
      out += `${i4}<FERMENTABLE>\n${tag('NAME', f.name, i5)}${tag('VERSION', 1, i5)}${tag('TYPE', kind, i5)}${tag('AMOUNT', f.amountKg, i5, 6)}${tag('YIELD', sgToYield(fermentablePotentialSg(f)), i5)}${tag('COLOR', ebcToLovibond(f.colorEbc), i5)}${i4}</FERMENTABLE>\n`;
    }
    out += `${i3}</FERMENTABLES>\n${i3}<MISCS></MISCS>\n${i3}<YEASTS>\n`;
    for (const y of r.yeasts) {
      out += `${i4}<YEAST>\n${tag('NAME', y.name, i5)}${tag('VERSION', 1, i5)}${tag('TYPE', y.type ?? 'Ale', i5)}${tag('FORM', y.form === 'liquid' ? 'Liquid' : 'Dry', i5)}${tag('AMOUNT', y.form === 'liquid' ? 0.125 : 0.0115, i5)}${tag('AMOUNT_IS_WEIGHT', y.form === 'liquid' ? 'FALSE' : 'TRUE', i5)}${tag('LABORATORY', y.lab, i5)}${tag('PRODUCT_ID', y.productId, i5)}${tag('ATTENUATION', y.attenuationPct, i5)}${i4}</YEAST>\n`;
    }
    out += `${i3}</YEASTS>\n${i3}<WATERS></WATERS>\n`;
    out += `${i3}<MASH>\n${tag('NAME', 'Macerado', i4)}${tag('VERSION', 1, i4)}${tag('GRAIN_TEMP', 20, i4)}${i4}<MASH_STEPS>\n`;
    for (const s of r.mashSteps) {
      out += `${i5}<MASH_STEP>\n${tag('NAME', s.name, `${i5}  `)}${tag('VERSION', 1, `${i5}  `)}${tag('TYPE', s.type, `${i5}  `)}${tag('INFUSE_AMOUNT', s.infuseAmountL, `${i5}  `)}${tag('STEP_TEMP', s.stepTempC, `${i5}  `)}${tag('STEP_TIME', s.stepTimeMin, `${i5}  `)}${i5}</MASH_STEP>\n`;
    }
    out += `${i4}</MASH_STEPS>\n${i3}</MASH>\n`;
    out += tag('OG', r.og, i3) + tag('FG', r.fg, i3) + tag('NOTES', r.notes, i3);
    out += `${i2}</RECIPE>\n`;
  }
  return `${out}</RECIPES>\n`;
}

