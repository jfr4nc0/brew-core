import test from 'node:test';
import assert from 'node:assert/strict';
import { FERMENTABLES, estimateOg, type Fermentable } from '../src/index.js';
import { brewhouseEfficiency, pointsToTarget } from '../src/efficiency.js';
import { dilutionToTarget } from '../src/dilution.js';
import { batchCost, type CostCategory } from '../src/cost.js';
import { tosnaPlan } from '../src/mead.js';
import { MAX_XML_DEPTH, parseBeerXml, parseXml, toBeerXml, type BeerXmlRecipe } from '../src/beerxml.js';

const near = (actual: number, expected: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} expected ${expected} ±${tol}, got ${actual}`);
const f = (id: string, amountKg: number): Fermentable => ({ ...FERMENTABLES.find((x) => x.id === id)!, amountKg });

test('brewhouseEfficiency with postBoilColdL inverts estimateOg({ postBoilColdL })', () => {
  const ferms = [f('pale-ale', 3), { name: 'Sugar', kind: 'sugar', amountKg: 0.5, potentialSg: 1.046, colorEbc: 0, mashed: false } as Fermentable];
  const og = estimateOg(ferms, 12.4, 0.7, { postBoilColdL: 14.1 });
  near(brewhouseEfficiency(ferms, og, 12.4, 14.1) * 100, 70, 0.5);
  // Without postBoilColdL the old convention (unmashed at 100% in the fermenter) is unchanged.
  near(brewhouseEfficiency(ferms, estimateOg(ferms, 12.4, 0.7), 12.4) * 100, 70, 1e-6);
});

test('pointsToTarget and dilutionToTarget reject gravities ≤ 1.000', () => {
  assert.throws(() => pointsToTarget(1.055, 20, 1.0));
  assert.throws(() => pointsToTarget(1.055, 20, 0.99));
  assert.throws(() => dilutionToTarget(0.998, 20, 1.05));
  assert.throws(() => dilutionToTarget(1.0, 20, 1.05));
  near(pointsToTarget(1.055, 10, 1.05).waterL, 1, 1e-9);
});

test('batchCost: containerMl ≤ 0 gives 0 containers, unknown category counts as other', () => {
  const r = batchCost({ items: [{ name: 'x', category: 'bogus' as CostCategory, quantity: 2, unitPrice: 5 }], packagedL: 20, containerMl: 0, packagingPerContainer: 10 });
  assert.equal(r.containers, 0);
  assert.equal(r.byCategory.other, 10);
  assert.ok(Number.isFinite(r.total));
  assert.equal(r.total, 10);
});

test('tosnaPlan notes a single Fermaid-O addition above ~0.5 g/L', () => {
  assert.equal(tosnaPlan(1.1, 20, 'medium', 10).notes.length, 0);
  assert.equal(tosnaPlan(1.2, 20, 'high', 10).notes.length, 1);
});

test('BeerXML: 50k unmatched tags parse in < 500 ms and depth is capped', () => {
  const N = 50_000;
  const t0 = performance.now();
  parseXml('<A>'.repeat(N) + '</B>'.repeat(N));
  parseXml('<A>'.repeat(N) + '</A>'.repeat(N));
  assert.ok(performance.now() - t0 < 500, `took ${performance.now() - t0} ms`);
  let depth = 0;
  for (let n = parseXml('<A>'.repeat(1000)); n.children.length; n = n.children[0]) depth++;
  assert.equal(depth, MAX_XML_DEPTH);
  // Deep but within the cap: the iterative walk still finds the recipe.
  assert.equal(parseBeerXml('<X>'.repeat(200) + '<RECIPE><NAME>z</NAME></RECIPE>')[0].name, 'z');
});

test('BeerXML: char refs beyond U+10FFFF stay literal, attributes may contain >', () => {
  assert.equal(parseBeerXml('<RECIPES><RECIPE><NAME>a&#x110000;b&#x41;</NAME></RECIPE></RECIPES>')[0].name, 'a&#x110000;bA');
  assert.equal(parseBeerXml('<RECIPES><RECIPE><NAME>&#99999999999;</NAME></RECIPE></RECIPES>')[0].name, '&#99999999999;');
  assert.equal(parseBeerXml('<RECIPES><RECIPE a="x>y" b=\'>\'><NAME>ok</NAME></RECIPE></RECIPES>')[0].name, 'ok');
});

const recipe = (over: Partial<BeerXmlRecipe> = {}): BeerXmlRecipe => ({
  name: 'Test\u0001\u000b',
  batchSizeL: 20,
  fermentables: [{ name: 'Pale', kind: 'grain', amountKg: 4.1234567, potentialSg: 1.037, colorEbc: 7, mashed: true }],
  hops: [
    { name: 'Citra', alphaPct: 12, amountG: 0.5, timeMin: 4320, use: 'dryhop', form: 'pellet' },
    { name: 'WP', alphaPct: 12, amountG: 30, timeMin: 20, use: 'whirlpool', form: 'pellet', whirlpoolTempC: 75 },
  ],
  yeasts: [{ name: 'SafLager W-34/70', form: 'dry', type: 'Lager' }],
  mashSteps: [],
  ...over,
});

test('BeerXML round trip: dry-hop minutes, whirlpool temp, 6-decimal amounts, yeast type, no control chars', () => {
  const xml = toBeerXml([recipe()]);
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(xml));
  const back = parseBeerXml(xml)[0];
  assert.equal(back.name, 'Test');
  assert.equal(back.hops[0].timeMin, 4320);
  near(back.hops[0].amountG, 0.5, 1e-9);
  assert.equal(back.hops[1].whirlpoolTempC, 75);
  near(back.fermentables[0].amountKg, 4.123457, 1e-9);
  assert.equal(back.yeasts[0].type, 'Lager');
});

test('BeerXML: mash hops import as first wort for the boil time, with a note', () => {
  const r = parseBeerXml('<RECIPES><RECIPE><NAME>m</NAME><BOIL_TIME>90</BOIL_TIME><HOPS><HOP><NAME>Saaz</NAME><USE>Mash</USE><TIME>60</TIME><AMOUNT>0.02</AMOUNT><ALPHA>3</ALPHA></HOP></HOPS></RECIPE></RECIPES>')[0];
  assert.equal(r.hops[0].use, 'firstwort');
  assert.equal(r.hops[0].timeMin, 90);
  assert.match(r.notes ?? '', /Saaz/);
});

test('every catalog style recipe lands inside its SRM range (OG min/mid/max)', async () => {
  const { STYLE_CATALOG } = await import('../src/style-catalog.js');
  const { recipeForStyle } = await import('../src/style-recipes.js');
  // Documented exception: at max OG, gose's Pilsner + wheat base alone exceeds 4 SRM (no color malt to remove);
  // the recipe then carries an SRM warning instead.
  const exceptions = new Set(['gose@1']);
  const misses: string[] = [];
  for (const s of STYLE_CATALOG) {
    for (const p of [0, 0.5, 1]) {
      const r = recipeForStyle(s.id, { ogPosition: p, ibuPosition: p });
      const inRange = r.targets.srm >= s.srm.min && r.targets.srm <= s.srm.max;
      if (exceptions.has(`${s.id}@${p}`)) assert.ok(inRange || r.warnings.some((w) => /SRM/.test(w)), `${s.id}@${p}`);
      else if (!inRange) misses.push(`${s.id}@${p}: ${r.targets.srm} not in ${s.srm.min}–${s.srm.max}`);
    }
  }
  assert.deepEqual(misses, []);
  const table = recipeForStyle('saison-table');
  assert.ok(table.targets.srm >= 5, `saison-table SRM ${table.targets.srm}`);
});
