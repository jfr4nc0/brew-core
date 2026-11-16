import test from 'node:test';
import assert from 'node:assert/strict';
import { FERMENTABLES, HOPS } from '../src/data.js';
import type { Fermentable } from '../src/gravity.js';
import type { Hop } from '../src/bitterness.js';
import { totalIbu } from '../src/bitterness.js';
import { kegPressure, residualCo2, PRIMING_G_PER_L_PER_VOL } from '../src/carbonation.js';
import { starterGrowth, starterSteps } from '../src/yeast.js';
import { blendVolumesForTarget, blendWorts, boilTimeForVolume, dilutionToTarget, gravityAfterBoil, topUpGravity } from '../src/dilution.js';
import { brewhouseEfficiency, calibrateEquipment, coldVolume, mashEfficiency, pointsToTarget } from '../src/efficiency.js';
import { dmeToLme, extractToGrain, grainToExtract, lmeToDme, partialMashOg } from '../src/extract.js';
import { bottleCount, bottleCounts, drawLineLength, fermentableExtractGPerL, forceCarbTable, krausenVolume } from '../src/packaging.js';
import { agedAlpha, hopSubstitutes, substituteAmount } from '../src/hopAging.js';
import { scaleRecipe } from '../src/scaling.js';
import { batchCost, heaterEnergyKwh } from '../src/cost.js';
import { freeSo2ForMolecular, honeyForOg, sugarToRaiseGravity, sulfiteDose, tosnaPlan, SUGAR_SPECS } from '../src/mead.js';
import { parseBeerXml, parseXml, toBeerXml, type BeerXmlRecipe } from '../src/beerxml.js';

const near = (actual: number, expected: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} expected ${expected} ±${tol}, got ${actual}`);

const ferm = (id: string, amountKg: number): Fermentable => {
  const t = FERMENTABLES.find((f) => f.id === id);
  assert.ok(t, id);
  return { ...t, amountKg };
};
const PKL = 3.785411784 / 0.45359237;

test('dilution: target, top-up, blend, boil-off', () => {
  const d = dilutionToTarget(1.06, 10, 1.05);
  near(d.finalVolumeL, 12, 1e-9);
  near(d.waterToAddL, 2, 1e-9);
  assert.equal(d.boilOffL, 0);
  const c = dilutionToTarget(1.04, 27, 1.045);
  near(c.boilOffL, 3, 1e-9);
  near(topUpGravity(1.06, 10, 2), 1.05, 1e-9);
  const b = blendWorts({ sg: 1.04, volumeL: 10 }, { sg: 1.07, volumeL: 5 });
  near(b.sg, 1.05, 1e-9);
  assert.equal(b.volumeL, 15);
  const v = blendVolumesForTarget(1.04, 1.07, 1.05, 15);
  assert.ok(v);
  near(v.volumeAL, 10, 1e-9);
  assert.equal(blendVolumesForTarget(1.04, 1.07, 1.08, 15), null);
  near(boilTimeForVolume(30, 27, 3), 60, 1e-9);
  const g = gravityAfterBoil(1.04, 27, 60, 3);
  near(g.volumeL, 24, 1e-9);
  near(g.sg, 1.045, 1e-9);
});

test('efficiency: mash, brewhouse, correction and calibration', () => {
  const grist = [ferm('pale-ale', 3)];
  near(mashEfficiency(grist, 1.04, 17), 680 / (37 * PKL * 3), 1e-9);
  near(brewhouseEfficiency(grist, 1.05, 13), 650 / (37 * PKL * 3), 1e-9);
  const withSugar = [...grist, ferm('dextrose', 0.5)];
  near(brewhouseEfficiency(withSugar, 1.05, 13), (650 - 42 * PKL * 0.5) / (37 * PKL * 3), 1e-9);
  const up = pointsToTarget(1.045, 13, 1.05);
  near(up.dmeKg, 65 / (44 * PKL), 1e-9);
  assert.equal(up.waterL, 0);
  near(pointsToTarget(1.055, 10, 1.05).waterL, 1, 1e-9);
  const cal = calibrateEquipment({ waterInL: 20, grainKg: 3, preBoilL: 16.6, postBoilL: 14.1, boilMin: 60, intoFermenterL: 12.4, packagedL: 11.9 });
  near(cal.boilOffLPerHour, 2.5, 1e-9);
  near(cal.grainAbsorptionLPerKg, 3.4 / 3, 1e-9);
  near(cal.kettleLossL, 1.7, 1e-9);
  near(cal.fermenterLossL ?? 0, 0.5, 1e-9);
  assert.deepEqual(cal.warnings, []);
  near(coldVolume(20), 19.2, 1e-9);
});

test('extract: LME/DME, grain equivalence and partial mash', () => {
  near(lmeToDme(1), 36 / 44, 1e-9);
  near(dmeToLme(lmeToDme(2.5)), 2.5, 1e-9);
  near(extractToGrain(1, 0.75), 44 / (37 * 0.75), 1e-9);
  near(grainToExtract(extractToGrain(1.3, 0.7), 0.7), 1.3, 1e-9);
  const pm = partialMashOg([ferm('pale-ale', 1), ferm('dme-light', 1)], 10, 0.7);
  near(pm.mashPoints, (37 * PKL * 0.7) / 10, 1e-9);
  near(pm.extractPoints, (44 * PKL) / 10, 1e-9);
  near(pm.og, 1 + (pm.mashPoints + pm.extractPoints) / 1000, 1e-12);
});

test('packaging: bottles, carbonation table, krausen and draft line', () => {
  assert.deepEqual(bottleCount(12, 330), { sizeMl: 330, full: 36, leftoverMl: 120 });
  assert.equal(bottleCount(12, 500, 0.5).full, 23);
  assert.equal(bottleCounts(10).length, 6);
  const table = forceCarbTable([2, 4], [2.2, 2.5]);
  assert.equal(table.length, 2);
  near(table[1].cells[1].psi, kegPressure(2.5, 4).psi, 1e-12);
  // Classic chart: ≈ 11–12 psi for 2.5 vol at 4 °C (39 °F).
  near(table[1].cells[1].psi, 11.5, 1.2);

  const k = krausenVolume({ gyleSg: 1.05, fg: 1.01, beerVolumeL: 20, targetVols: 2.4, beerTempC: 20 });
  const needed = (2.4 - residualCo2(20)) * PRIMING_G_PER_L_PER_VOL.sucrose;
  near(k.neededGPerL, needed, 1e-9);
  // Mass balance: extract brought by the speise equals what the mixed volume needs.
  near(k.speiseL * k.gyleExtractGPerL, (20 + k.speiseL) * needed, 1e-6);
  assert.ok(k.speiseL > 1 && k.speiseL < 2, `speise ${k.speiseL}`);
  // Beer still fermenting needs less speise.
  const k2 = krausenVolume({ gyleSg: 1.05, fg: 1.01, beerSg: 1.012, beerVolumeL: 20, targetVols: 2.4, beerTempC: 20 });
  assert.ok(k2.speiseL < k.speiseL);
  near(fermentableExtractGPerL(1.01, 1.01), 0, 1e-12);

  const line = drawLineLength({ kegPsi: 12, riseM: 0.5, lineId: '3/16' });
  near(line.lengthM, (12 - 0.5 * 0.5 * 3.28084 - 1) / (2.2 * 3.28084), 1e-9);
  assert.ok(drawLineLength({ kegPsi: 12, riseM: 0.5, lineId: '1/4' }).lengthM > line.lengthM);
  assert.equal(drawLineLength({ kegPsi: 0.5, riseM: 1, lineId: '3/16' }).lengthM, 0);
});

test('yeast: multi-step starter chains starterGrowth', () => {
  const steps = starterSteps(100, [
    { volumeL: 1, gravity: 1.036, aeration: 'stir-plate' },
    { volumeL: 0, gravity: 1.036, aeration: 'stir-plate' },
    { volumeL: 2, gravity: 1.036, aeration: 'shaken' },
  ]);
  assert.equal(steps.length, 2);
  const s1 = starterGrowth({ starterVolumeL: 1, starterGravity: 1.036, initialCellsBillion: 100, aeration: 'stir-plate' });
  near(steps[0].finalCellsBillion, s1.finalCellsBillion, 1e-9);
  near(steps[1].startCellsBillion, s1.finalCellsBillion, 1e-9);
  const s2 = starterGrowth({ starterVolumeL: 2, starterGravity: 1.036, initialCellsBillion: s1.finalCellsBillion, aeration: 'shaken' });
  near(steps[1].finalCellsBillion, s2.finalCellsBillion, 1e-9);
});

test('hops: aging, substitution amount and similar varieties', () => {
  near(agedAlpha({ alphaPct: 10, ageDays: 182.5, storageTempC: 20, lossPct6Months: 35, storage: 'open' }).remainingFraction, 0.65, 1e-9);
  near(agedAlpha({ alphaPct: 10, ageDays: 182.5, storageTempC: 5, lossPct6Months: 35, storage: 'vacuum' }).remainingFraction, Math.pow(0.65, 0.25), 1e-9);
  near(agedAlpha({ alphaPct: 10, ageDays: 0, storageTempC: 20, lossPct6Months: 35, storage: 'open' }).alphaPct, 10, 1e-12);
  near(substituteAmount(20, 6, 12), 10, 1e-12);
  const cascade = HOPS.find((h) => h.id === 'cascade');
  assert.ok(cascade);
  const subs = hopSubstitutes(cascade, HOPS, 3);
  assert.equal(subs.length, 3);
  assert.equal(subs[0].hop.id, 'cascade-patagonia');
  assert.ok(subs[0].score >= subs[1].score);
});

test('scaling: volume, efficiency and keep-IBU', () => {
  const fermentables = [ferm('pale-ale', 3), ferm('dextrose', 0.2)];
  const hops: Hop[] = [{ name: 'A', alphaPct: 10, amountG: 20, timeMin: 60, use: 'boil', form: 'pellet' }];
  const lin = scaleRecipe({ fermentables, hops, fromVolumeL: 10, toVolumeL: 20, fromEfficiency: 0.7 });
  near(lin.fermentables[0].amountKg, 6, 1e-9);
  near(lin.fermentables[1].amountKg, 0.4, 1e-9);
  near(lin.hops[0].amountG, 40, 1e-9);
  near(lin.ibuAfter, lin.ibuBefore, 1e-9);
  const eff = scaleRecipe({ fermentables, hops, fromVolumeL: 10, toVolumeL: 20, fromEfficiency: 0.7, toEfficiency: 0.8 });
  near(eff.fermentables[0].amountKg, 3 * 2 * 0.875, 1e-9);
  near(eff.fermentables[1].amountKg, 0.4, 1e-9);
  const keep = scaleRecipe({ fermentables, hops, fromVolumeL: 10, toVolumeL: 20, fromEfficiency: 0.7, hopMode: 'keep-ibu', fromIbuVolumeL: 12.5, toIbuVolumeL: 22.5 });
  near(keep.ibuAfter, keep.ibuBefore, 1e-9);
  near(keep.hopFactor, 22.5 / 12.5, 1e-9);
  near(keep.ibuBefore, totalIbu(hops, 1.045, 12.5), 1e-12);
});

test('cost: breakdown and per container', () => {
  const r = batchCost({
    items: [
      { name: 'Malta', category: 'malt', quantity: 3, unitPrice: 5000 },
      { name: 'Lúpulo', category: 'hops', quantity: 50, unitPrice: 40 },
      { name: 'US-05', category: 'yeast', quantity: 1, unitPrice: 8000 },
    ],
    energyKwh: 6,
    pricePerKwh: 100,
    waterL: 30,
    waterPricePerM3: 1000,
    packagedL: 12,
    containerMl: 500,
  });
  assert.equal(r.byCategory.malt, 15000);
  assert.equal(r.byCategory.hops, 2000);
  near(r.total, 25630, 1e-9);
  assert.equal(r.containers, 24);
  near(r.perLiter, 25630 / 12, 1e-9);
  near(r.perContainer, 25630 / 24, 1e-9);
  near(heaterEnergyKwh(1500, 120, 0.5), 1.5, 1e-12);
});

test('mead: honey, sugar additions, nutrients and sulfites', () => {
  const h = honeyForOg(1.1, 10);
  near(h.honeyKg, 1000 / (35 * PKL), 1e-9);
  near(h.waterL, 10 - h.honeyKg / 1.42, 1e-9);
  const s = sugarToRaiseGravity(1.05, 1.06, 10, SUGAR_SPECS.sucrose);
  // Points balance including the volume added by the sugar.
  near(60 * s.finalVolumeL, 50 * 10 + 46.2 * PKL * s.kg, 1e-6);
  assert.equal(sugarToRaiseGravity(1.06, 1.05, 10).kg, 0);
  const plan = tosnaPlan(1.1, 10, 'medium', 5, '3.0');
  assert.equal(plan.additions.length, 4);
  near(plan.additions.reduce((t, a) => t + a.fermaidOG, 0), plan.totalFermaidOG, 1e-9);
  assert.ok(plan.yanTargetPpm > 180 && plan.yanTargetPpm < 240, `YAN ${plan.yanTargetPpm}`);
  near(plan.goFermG, 6.25, 1e-12);
  assert.equal(tosnaPlan(1.1, 10, 'medium', 5, '2.0').goFermG, 0);
  near(freeSo2ForMolecular(3.5), 0.8 * (1 + Math.pow(10, 1.69)), 1e-9);
  // Classic table: ≈ 40 mg/L free SO₂ for 0.8 molecular at pH 3.5.
  near(freeSo2ForMolecular(3.5), 40, 2);
  const so2 = sulfiteDose(19, 3.5);
  near(so2.kmetaG, (so2.targetFreePpm * 19) / 1000 / 0.576, 1e-9);
});

const SAMPLE = `<?xml version="1.0" encoding="ISO-8859-1"?>
<!-- exportado por otro programa -->
<RECIPES>
 <RECIPE>
  <NAME>Ale de prueba &amp; amigos</NAME><VERSION>1</VERSION><TYPE>All Grain</TYPE>
  <BREWER>Anónimo</BREWER>
  <STYLE><NAME>American Pale Ale</NAME><VERSION>1</VERSION></STYLE>
  <BATCH_SIZE>20.0</BATCH_SIZE><BOIL_SIZE>25</BOIL_SIZE><BOIL_TIME>60</BOIL_TIME><EFFICIENCY>72</EFFICIENCY>
  <HOPS>
   <HOP><NAME>Cascade</NAME><VERSION>1</VERSION><ALPHA>5.5</ALPHA><AMOUNT>0.028</AMOUNT><USE>Boil</USE><TIME>60</TIME><FORM>Pellet</FORM></HOP>
   <HOP><NAME>Citra</NAME><VERSION>1</VERSION><ALPHA>12</ALPHA><AMOUNT>0.05</AMOUNT><USE>Dry Hop</USE><TIME>4320</TIME><FORM>Leaf</FORM></HOP>
  </HOPS>
  <FERMENTABLES>
   <FERMENTABLE><NAME>Pale Malt (2 Row)</NAME><VERSION>1</VERSION><TYPE>Grain</TYPE><AMOUNT>4.5</AMOUNT><YIELD>80</YIELD><COLOR>2</COLOR></FERMENTABLE>
   <FERMENTABLE><NAME>Corn Sugar</NAME><VERSION>1</VERSION><TYPE>Sugar</TYPE><AMOUNT>0.25</AMOUNT><YIELD>91</YIELD><COLOR>0</COLOR></FERMENTABLE>
  </FERMENTABLES>
  <YEASTS><YEAST><NAME>Safale US-05</NAME><VERSION>1</VERSION><TYPE>Ale</TYPE><FORM>Dry</FORM><LABORATORY>Fermentis</LABORATORY><PRODUCT_ID>US-05</PRODUCT_ID><ATTENUATION>78</ATTENUATION></YEAST></YEASTS>
  <MASH><NAME>Simple</NAME><MASH_STEPS><MASH_STEP><NAME>Sacarificación</NAME><VERSION>1</VERSION><TYPE>Infusion</TYPE><INFUSE_AMOUNT>15</INFUSE_AMOUNT><STEP_TEMP>66</STEP_TEMP><STEP_TIME>60</STEP_TIME></MASH_STEP></MASH_STEPS></MASH>
  <NOTES><![CDATA[Notas <con> símbolos]]></NOTES>
  <EMPTY/>
 </RECIPE>
</RECIPES>`;

test('beerxml: tolerant XML reader', () => {
  const root = parseXml('<A><B>1</B><C/><D>x &lt; y &#65;</D></A>');
  assert.equal(root.children[0].name, 'A');
  assert.equal(root.children[0].children.length, 3);
  assert.equal(root.children[0].children[2].text, 'x < y A');
  // Unbalanced inner tag closes with its parent.
  const loose = parseXml('<A><B>1<C>2</A>');
  assert.equal(loose.children[0].children[0].name, 'B');
});

test('beerxml: parse a RECIPE with unit conversions', () => {
  const [r] = parseBeerXml(SAMPLE);
  assert.equal(r.name, 'Ale de prueba & amigos');
  assert.equal(r.styleName, 'American Pale Ale');
  assert.equal(r.batchSizeL, 20);
  near(r.efficiency ?? 0, 0.72, 1e-12);
  assert.equal(r.fermentables.length, 2);
  near(r.fermentables[0].potentialSg ?? 0, 1 + 0.8 * 0.046214, 1e-9);
  near(r.fermentables[0].colorEbc, (1.3546 * 2 - 0.76) * 1.97, 1e-9);
  assert.equal(r.fermentables[0].mashed, true);
  assert.equal(r.fermentables[1].kind, 'sugar');
  assert.equal(r.fermentables[1].mashed, false);
  assert.equal(r.fermentables[1].colorEbc, 0);
  near(r.hops[0].amountG, 28, 1e-9);
  assert.equal(r.hops[1].use, 'dryhop');
  assert.equal(r.hops[1].timeMin, 4320, 'dry-hop TIME (minutes in contact) is preserved');
  assert.equal(r.hops[1].form, 'leaf');
  assert.deepEqual(r.yeasts[0], { name: 'Safale US-05', type: 'Ale', lab: 'Fermentis', productId: 'US-05', form: 'dry', attenuationPct: 78 });
  assert.equal(r.mashSteps[0].stepTempC, 66);
  assert.equal(r.mashSteps[0].infuseAmountL, 15);
  assert.equal(r.notes, 'Notas <con> símbolos');
  assert.throws(() => parseBeerXml('<RECIPES></RECIPES>'));
});

test('beerxml: round trip', () => {
  const recipe: BeerXmlRecipe = {
    name: 'Caballero Solar <APA>',
    batchSizeL: 13,
    boilTimeMin: 60,
    efficiency: 0.7,
    styleName: 'American Pale Ale',
    fermentables: [
      { ...ferm('pale-ale', 2.6) },
      { ...ferm('crystal-20', 0.22) },
      { ...ferm('dme-light', 0.3) },
    ],
    hops: [
      { name: 'Nugget', alphaPct: 12, amountG: 8, timeMin: 60, use: 'boil', form: 'pellet' },
      { name: 'Cascade', alphaPct: 6.5, amountG: 30, timeMin: 20, use: 'whirlpool', form: 'pellet' },
      { name: 'Cascade', alphaPct: 6.5, amountG: 40, timeMin: 0, use: 'dryhop', form: 'leaf' },
      { name: 'Mapuche', alphaPct: 4, amountG: 10, timeMin: 60, use: 'firstwort', form: 'pellet' },
    ],
    yeasts: [{ name: 'US-05', lab: 'Fermentis', productId: 'US-05', form: 'dry', attenuationPct: 77 }],
    mashSteps: [{ name: 'Sacarificación', type: 'Infusion', stepTempC: 66, stepTimeMin: 60, infuseAmountL: 18 }],
    og: 1.05,
    fg: 1.012,
    notes: 'Probar con Victoria & Mapuche',
  };
  const xml = toBeerXml([recipe]);
  const [back] = parseBeerXml(xml);
  assert.equal(back.name, recipe.name);
  assert.equal(back.batchSizeL, 13);
  near(back.efficiency ?? 0, 0.7, 1e-9);
  assert.equal(back.notes, recipe.notes);
  assert.equal(back.fermentables.length, 3);
  recipe.fermentables.forEach((f, i) => {
    near(back.fermentables[i].amountKg, f.amountKg, 1e-4);
    near(back.fermentables[i].potentialSg ?? 0, f.potentialSg ?? 0, 1e-5);
    near(back.fermentables[i].colorEbc, f.colorEbc, 0.01);
    assert.equal(back.fermentables[i].kind, f.kind);
    assert.equal(back.fermentables[i].mashed, f.mashed);
  });
  recipe.hops.forEach((h, i) => {
    assert.equal(back.hops[i].use, h.use);
    near(back.hops[i].amountG, h.amountG, 1e-6);
    assert.equal(back.hops[i].timeMin, h.timeMin);
    assert.equal(back.hops[i].form, h.form);
  });
  assert.deepEqual(back.yeasts, recipe.yeasts.map((y) => ({ ...y, type: 'Ale' })));
  assert.deepEqual(back.mashSteps, recipe.mashSteps);
  near(back.og ?? 0, 1.05, 1e-9);
});
