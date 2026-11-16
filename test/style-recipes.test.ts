import test from 'node:test';
import assert from 'node:assert/strict';
import { FERMENTABLES, HOPS, YEASTS, ibuTinseth, waterBalance } from '../src/index.js';
import { simulateBrewDay, simulateFermentation } from '../src/simulation/index.js';
import { STYLE_CATALOG } from '../src/style-catalog.js';
import { archetypeFor, recipeForStyle } from '../src/style-recipes.js';

const finite = (o: object) => Object.values(o).every((v) => typeof v !== 'number' || Number.isFinite(v));

test('catalog: >100 styles, unique ids, min < max on every range', () => {
  assert.ok(STYLE_CATALOG.length > 100, `only ${STYLE_CATALOG.length} styles`);
  const ids = new Set(STYLE_CATALOG.map((s) => s.id));
  assert.equal(ids.size, STYLE_CATALOG.length, 'duplicate ids');
  for (const s of STYLE_CATALOG) {
    for (const k of ['og', 'fg', 'ibu', 'srm', 'abv'] as const) {
      assert.ok(s[k].min < s[k].max, `${s.id}.${k} min ${s[k].min} !< max ${s[k].max}`);
    }
    assert.ok(s.og.min > s.fg.min, `${s.id}: og.min <= fg.min`);
    assert.ok(s.description.length > 10, `${s.id}: description`);
  }
});

test('archetypes only reference existing ingredients', () => {
  const fn = new Set(FERMENTABLES.map((f) => f.name));
  const hn = new Set(HOPS.map((h) => h.name));
  const yn = new Set(YEASTS.map((y) => y.name));
  for (const s of STYLE_CATALOG) {
    const a = archetypeFor(s.id);
    assert.equal(a.family, s.family);
    for (const g of a.grist) assert.ok(fn.has(g.fermentableName), `${s.id}: ${g.fermentableName}`);
    for (const h of a.hops) assert.ok(hn.has(h.hopName), `${s.id}: ${h.hopName}`);
    assert.ok(yn.has(a.yeastName), `${s.id}: ${a.yeastName}`);
  }
});

test('every catalog style: recipe lands OG and IBU in range and simulates without NaN', () => {
  const failures: string[] = [];
  const misses: string[] = [];
  for (const style of STYLE_CATALOG) {
    let rec;
    try {
      rec = recipeForStyle(style.id);
    } catch (e) {
      failures.push(`${style.id}: throws ${(e as Error).message}`);
      continue;
    }
    const og = rec.targets.og;
    if (og < style.og.min - 0.002 || og > style.og.max + 0.002) failures.push(`${style.id}: OG ${og.toFixed(4)} not in ${style.og.min}–${style.og.max}`);

    // Static Tinseth IBU recomputed independently from the recipe's own volumes.
    const kettleG = rec.hops.filter((h) => h.use !== 'dryhop').reduce((s, h) => s + h.amountG, 0);
    const grainKg = rec.fermentables.filter((f) => f.mashed).reduce((s, f) => s + f.amountKg, 0);
    const wb = waterBalance({ grainKg, batchVolumeL: rec.brewDay.batchVolumeL, boilMin: rec.brewDay.boilMin, equipment: rec.brewDay.equipment, method: 'biab-full', hopsG: kettleG });
    const preSg = 1 + ((og - 1) * wb.postBoilColdL) / wb.preBoilColdL;
    const ibu = ibuTinseth(rec.hops, (preSg + og) / 2, wb.postBoilColdL);
    const ibuTarget = (style.ibu.min + style.ibu.max) / 2;
    const ibuOk = (ibu >= style.ibu.min - 0.5 && ibu <= style.ibu.max + 0.5) || Math.abs(ibu - ibuTarget) <= ibuTarget * 0.1;
    if (!ibuOk) failures.push(`${style.id}: IBU ${ibu.toFixed(1)} not in ${style.ibu.min}–${style.ibu.max}`);

    for (const v of Object.values(rec.targets)) if (!Number.isFinite(v)) failures.push(`${style.id}: non-finite target`);

    const bd = simulateBrewDay(rec.brewDay);
    if (Math.abs(bd.summary.og - og) > 0.003) failures.push(`${style.id}: simulated OG ${bd.summary.og.toFixed(4)} vs recipe ${og.toFixed(4)}`);
    if (bd.summary.og < style.og.min - 0.003 || bd.summary.og > style.og.max + 0.003) failures.push(`${style.id}: simulated OG ${bd.summary.og.toFixed(4)} not in ${style.og.min}–${style.og.max}`);
    if (!bd.series.every(finite) || !finite(bd.summary)) failures.push(`${style.id}: NaN in brew-day sim`);
    const fr = simulateFermentation({ ...rec.fermentation, og: bd.summary.og, wortFermentabilityPct: bd.summary.estimatedFermentabilityPct });
    if (!fr.series.every(finite)) failures.push(`${style.id}: NaN in fermentation sim`);
    if (!Number.isFinite(fr.summary.fg) || !Number.isFinite(fr.summary.abv)) failures.push(`${style.id}: non-finite FG/ABV`);

    const fgShown = Math.round(fr.summary.fg * 1000) / 1000;
    const abvShown = Math.round(fr.summary.abv * 10) / 10;
    const fgMiss = fgShown < style.fg.min - 1e-9 || fgShown > style.fg.max + 1e-9;
    const abvMiss = abvShown < style.abv.min - 1e-9 || abvShown > style.abv.max + 1e-9;
    if (fgMiss || abvMiss) {
      misses.push(`| ${style.id} | ${bd.summary.og.toFixed(3)} | ${fr.summary.fg.toFixed(3)} (${style.fg.min.toFixed(3)}–${style.fg.max.toFixed(3)}) | ${fr.summary.abv.toFixed(1)} (${style.abv.min}–${style.abv.max}) |`);
    }
  }
  if (misses.length && process.env.STYLE_REPORT) {
    console.log(`\nSimulated FG/ABV outside style range (${misses.length}):\n| style | sim OG | sim FG (range) | sim ABV (range) |\n|---|---|---|---|\n${misses.join('\n')}`);
  }
  assert.deepEqual(failures, [], `\n${failures.join('\n')}`);
});

test('spot checks: weissbier yeast, german pils lager schedule, low-alcohol ABV, warnings', () => {
  const weiss = recipeForStyle('weissbier');
  assert.equal(weiss.yeast.id, 'wb-06');
  const wheatPct = weiss.fermentables.filter((f) => /wheat/i.test(f.name)).reduce((s, f) => s + f.amountKg, 0) / weiss.fermentables.reduce((s, f) => s + f.amountKg, 0);
  assert.ok(wheatPct >= 0.5 && wheatPct <= 0.6, `wheat ${wheatPct}`);

  const pils = recipeForStyle('german-pils');
  assert.ok(pils.fermentation.tempScheduleC[0].tempC <= 12, 'lager primary ≤ 12 °C');
  assert.ok(pils.fermentation.tempScheduleC.some((s) => s.tempC >= 15), 'diacetyl rest');
  assert.ok(pils.fermentation.tempScheduleC.some((s) => s.tempC <= 4), 'lagering');
  assert.ok(pils.fermentation.pitchedBillionCells >= 1.5 * 12 * 11, 'lager pitch rate');

  const low = recipeForStyle('low-alcohol');
  const bd = simulateBrewDay(low.brewDay);
  const fr = simulateFermentation({ ...low.fermentation, og: bd.summary.og, wortFermentabilityPct: bd.summary.estimatedFermentabilityPct });
  assert.ok(fr.summary.abv <= 1.2, `low-alcohol ABV ${fr.summary.abv}`);

  const na = recipeForStyle('non-alcoholic-lager');
  const nbd = simulateBrewDay(na.brewDay);
  const nfr = simulateFermentation({ ...na.fermentation, og: nbd.summary.og, wortFermentabilityPct: nbd.summary.estimatedFermentabilityPct });
  assert.ok(nfr.summary.abv <= 0.55, `NA ABV ${nfr.summary.abv}`);

  const stout = recipeForStyle('irish-stout');
  const rb = stout.fermentables.find((f) => f.name === 'Roasted barley')!;
  assert.ok(rb.amountKg / stout.fermentables.reduce((s, f) => s + f.amountKg, 0) > 0.05);
  assert.ok(recipeForStyle('sweet-stout').fermentables.some((f) => f.name === 'Lactose'));

  // Big beers on the VEVOR warn about the grain limit and suggest a smaller batch.
  const dipa = recipeForStyle('imperial-stout');
  assert.ok(dipa.warnings.some((w) => /bajá el lote/.test(w)), dipa.warnings.join(' / '));
  // Bigger equipment removes the warning.
  const big = recipeForStyle('imperial-stout', { equipmentId: 'solarpunk-plant-100-120', batchVolumeL: 12 });
  assert.ok(!big.warnings.some((w) => /bajá el lote/.test(w)));

  // Options move OG/IBU within the range.
  const hi = recipeForStyle('american-ipa', { ogPosition: 1, ibuPosition: 1 });
  const lo = recipeForStyle('american-ipa', { ogPosition: 0, ibuPosition: 0 });
  assert.ok(hi.targets.og > lo.targets.og && hi.targets.ibu > lo.targets.ibu);
  assert.throws(() => recipeForStyle('no-such-style'));
});
