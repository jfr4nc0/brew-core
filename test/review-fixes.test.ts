import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EQUIPMENT_PROFILES, FERMENTABLES, PRIMING_G_PER_L_PER_VOL, SUCROSE_PER_DEXTROSE, YEASTS, WATER_PROFILES,
  abvSimple, checkRecipeAgainstStyle, estimateFg, estimateFgFromFermentables, estimateMashPh, estimateOg, findStyle,
  gravityAtVolume, mashSteps, residualCo2, strikeTemp, totalIbu, waterBalance, wortFermentability,
  type Fermentable, type Hop,
} from '../src/index.js';
import { simulateBrewDay, simulateFermentation, type BrewDayInput } from '../src/simulation/index.js';

const near = (actual: number, expected: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} expected ${expected} ±${tol}, got ${actual}`);
const f = (id: string, amountKg: number): Fermentable => ({ ...FERMENTABLES.find((x) => x.id === id)!, amountKg });
const vevor = EQUIPMENT_PROFILES.find((e) => e.id === 'vevor-hjeb-35a')!;
const us05 = YEASTS.find((y) => y.id === 'us-05')!;
const bittering: Hop = { name: 'Magnum', alphaPct: 12, amountG: 10, timeMin: 60, use: 'boil', form: 'pellet' };
const base: BrewDayInput = {
  equipment: vevor,
  fermentables: [f('pilsner', 2.5)],
  hops: [bittering],
  grainTempC: 20,
  mashRatioLPerKg: 3,
  mashSteps: [{ name: 'Sacarificación', tempC: 66, durationMin: 60 }, { name: 'Mash-out', tempC: 76, durationMin: 10 }],
  boilMin: 60,
  efficiency: 0.7,
  batchVolumeL: 12,
  ambientC: 22,
  chillMethod: 'immersion',
  chillTargetC: 19,
};
const ferment = (og: number, wortFermentabilityPct?: number) =>
  simulateFermentation({ og, volumeL: 12, yeast: us05, pitchedBillionCells: 100, tempScheduleC: [{ day: 0, tempC: 19 }], durationDays: 14, wortFermentabilityPct });

test('unfermentable sugars: 2.5 kg pilsner + 0.5 kg lactose, 12 L, 70%, US-05 → FG ≈ 1.024, ABV ≈ 4.7', () => {
  const grist = [f('pilsner', 2.5), f('lactose', 0.5)];
  const og = estimateOg(grist, 12, 0.7);
  near(og, 1.060, 0.0005);
  const fg = estimateFgFromFermentables(grist, 12, 0.7, 0.8);
  near(fg, 1.024, 0.0005);
  near(abvSimple(og, fg), 4.7, 0.1);
  // Points-weighted blend: 45 pts at 80% + 15 pts at 0% → 60%.
  near(wortFermentability(grist, 80, 0.7), 60, 0.5);
  // All-malt at the reference fermentability equals the classic estimate (backward compatible).
  near(estimateFgFromFermentables([f('pilsner', 2.5)], 12, 0.7, 0.8), estimateFg(estimateOg([f('pilsner', 2.5)], 12, 0.7), 0.8), 1e-12);
  near(estimateFg(1.05, 0.8), 1.01, 1e-12);

  // The simulator chain agrees: lactose survives the fermentation.
  const day = simulateBrewDay({ ...base, fermentables: grist });
  assert.ok(day.summary.estimatedFermentabilityPct < 66, `ferm ${day.summary.estimatedFermentabilityPct}`);
  const fx = ferment(day.summary.og, day.summary.estimatedFermentabilityPct);
  assert.ok(fx.summary.fg > 1.019, `FG ${fx.summary.fg}`);
  near(fx.summary.abv, 4.7, 0.3);
});

test('extract-only brew day: fermentability from the extract (65%), FG ≈ 1.012, attenuation ≤ attenuationMax', () => {
  const day = simulateBrewDay({ ...base, fermentables: [f('dme-light', 1.5)] });
  near(day.summary.estimatedFermentabilityPct, 65, 0.1);
  const fx = ferment(day.summary.og, day.summary.estimatedFermentabilityPct);
  assert.ok(fx.summary.fg >= 1.011 && fx.summary.fg <= 1.015, `FG ${fx.summary.fg}`);
  // Even a 100% fermentable wort cannot attenuate beyond the datasheet maximum (82% for US-05).
  const sugar = ferment(1.046, 100);
  assert.ok(sugar.summary.predictedFg >= 1 + 0.046 * (1 - us05.attenuationMax / 100) - 1e-4, `FG ${sugar.summary.predictedFg}`);
});

test('unmashed extract conserves kettle points (shares kettle losses)', () => {
  const day = simulateBrewDay({ ...base, fermentables: [f('dme-light', 1.5)] });
  const wb = waterBalance({ grainKg: 0, batchVolumeL: 12, boilMin: 60, equipment: vevor, method: 'biab-full', hopsG: 10 });
  near(day.summary.og, 1 + (44 * 8.3454 * 1.5) / wb.postBoilColdL / 1000, 0.0005);
});

test('water balance: cooling shrinkage is not lost water (cold-equivalent mass balance)', () => {
  const wb = waterBalance({ grainKg: 2.5, batchVolumeL: 12, boilMin: 60, equipment: vevor, method: 'biab-full' });
  near(wb.postBoilColdL, 12 + 1.5 + 1.0, 1e-9);
  near(wb.preBoilColdL, wb.postBoilColdL + vevor.boilOffLPerHour, 1e-9); // 2.0 L/h × 60 min
  near(wb.totalWaterL, 12 + 1.5 + 1.0 + 2.0 + 2.5 * 0.8, 1e-9); // 18.5 L (19.0 L with the old 2.5 L/h boil-off)
  near(wb.postBoilVolumeL, wb.postBoilColdL / 0.96, 1e-9);
  near(wb.preBoilVolumeL, wb.preBoilColdL / 0.96, 1e-9);
  // Simulator: the strike water is exactly the balance's total water, and the transfer is the batch.
  const day = simulateBrewDay({ ...base, hops: [] });
  near(day.summary.strikeWaterL, wb.totalWaterL, 0.01);
  near(day.summary.preBoilL, wb.preBoilVolumeL, 0.01);
});

test('IBU: static Tinseth on cold post-boil volume and mean boil gravity matches the simulator within 3% (VEVOR 12 L, 10 g 12% 60 min)', () => {
  const day = simulateBrewDay(base);
  const wb = waterBalance({ grainKg: 2.5, batchVolumeL: 12, boilMin: 60, equipment: vevor, method: 'biab-full', hopsG: 10 });
  const og = estimateOg(base.fermentables, 12, 0.7);
  const preBoilSg = gravityAtVolume(og, wb.postBoilColdL, wb.preBoilColdL);
  const ibuStatic = totalIbu([bittering], (preBoilSg + og) / 2, wb.postBoilColdL);
  assert.ok(Math.abs(day.summary.ibu - ibuStatic) / ibuStatic <= 0.03, `sim ${day.summary.ibu} vs static ${ibuStatic}`);
});

test('simulator method: biab-full by default (no sparge, full-volume strike), sparge on request', () => {
  const biab = simulateBrewDay(base);
  const wb = waterBalance({ grainKg: 2.5, batchVolumeL: 12, boilMin: 60, equipment: vevor, method: 'biab-full', hopsG: 10 });
  assert.equal(biab.summary.spargeWaterL, 0);
  near(biab.summary.strikeWaterL, wb.mashWaterL, 0.01);
  near(biab.summary.strikeTempC, strikeTemp(wb.mashWaterL / 2.5, 20, 66), 0.05);
  assert.ok(biab.events.some((e) => /volumen completo/.test(e.label)));
  const sp = simulateBrewDay({ ...base, method: 'sparge' });
  near(sp.summary.strikeWaterL, 7.5, 1e-9);
  near(sp.summary.strikeWaterL + sp.summary.spargeWaterL, wb.totalWaterL, 0.01);
  assert.ok(sp.events.some((e) => /lavá con/.test(e.label)));
});

test('first-wort hops: no extra 1.1 factor on top of the integrated lauter/heat-up time', () => {
  const boil = simulateBrewDay(base).summary.ibu;
  const fwh = simulateBrewDay({ ...base, hops: [{ ...bittering, use: 'firstwort' }] }).summary.ibu;
  assert.ok(fwh > boil && fwh / boil < 1.1, `fwh ${fwh} vs boil ${boil}`);
});

test('boil not reached: temperature is not forced to 100 °C', () => {
  const r = simulateBrewDay({ ...base, equipment: { ...vevor, heaterW: 100 } });
  assert.ok(r.warnings.some((w) => /No se alcanzó el hervor/.test(w)));
  assert.ok(r.series.filter((p) => p.phase === 'boil').every((p) => p.tempC < 99), 'boil phase stays below boiling');
});

test('unreachable whirlpool target: hops go in at the floor temperature with a warning, no 4 h spin', () => {
  const hop = (t: number): Hop => ({ name: 'Citra', alphaPct: 12, amountG: 30, timeMin: 20, use: 'whirlpool', form: 'pellet', whirlpoolTempC: t });
  const reachable = simulateBrewDay({ ...base, hops: [hop(20)] });
  const unreachable = simulateBrewDay({ ...base, hops: [hop(5)] });
  assert.ok(unreachable.warnings.some((w) => /whirlpool pide 5/.test(w)));
  const wpMinutes = (r: typeof reachable) => r.series.filter((p) => p.phase === 'whirlpool').length;
  assert.ok(wpMinutes(unreachable) < 60, `whirlpool ${wpMinutes(unreachable)} min`);
  near(wpMinutes(unreachable), wpMinutes(reachable), 3);
});

test('no-chill default target is ambient + 3 °C', () => {
  const r = simulateBrewDay({ ...base, chillMethod: 'none', chillTargetC: undefined });
  assert.ok(r.events.some((e) => /hasta 25,0 °C/.test(e.label)));
});

test('stopAtAbv ≤ 0 is treated as unset', () => {
  const r = ferment(1.04);
  const zero = simulateFermentation({ og: 1.04, volumeL: 12, yeast: us05, pitchedBillionCells: 100, tempScheduleC: [{ day: 0, tempC: 19 }], durationDays: 14, stopAtAbv: 0 });
  assert.equal(zero.summary.stoppedEarly, false);
  near(zero.summary.abv, r.summary.abv, 1e-9);
});

test('residual CO2 is clamped at 34 °C (no rise for kveik temperatures)', () => {
  near(residualCo2(40), residualCo2(34), 1e-12);
  for (let t = 0; t < 45; t++) assert.ok(residualCo2(t + 1) <= residualCo2(t) + 1e-12, `non-increasing at ${t} °C`);
});

test('priming sugars share one basis: sucrose = 0.91 × dextrose monohydrate', () => {
  near(PRIMING_G_PER_L_PER_VOL.sucrose, PRIMING_G_PER_L_PER_VOL.dextrose * SUCROSE_PER_DEXTROSE, 1e-12);
  near(PRIMING_G_PER_L_PER_VOL.dme, PRIMING_G_PER_L_PER_VOL.sucrose / 0.68, 1e-12);
  near(PRIMING_G_PER_L_PER_VOL.honey, PRIMING_G_PER_L_PER_VOL.sucrose / 0.8, 1e-12);
});

test('style check compares at display precision (FG 1.0096 shows 1.010 → in APA range)', () => {
  const apa = findStyle('american-pale-ale')!;
  const stats = { og: 1.05, fg: 1.0096, ibu: 29.6, srm: 4.96, abv: 4.46 };
  const c = checkRecipeAgainstStyle(stats, apa);
  assert.equal(c.fg.status, 'ok');
  assert.equal(c.ibu.status, 'ok'); // 29.6 → 30
  assert.equal(c.srm.status, 'ok'); // 4.96 → 5.0
  assert.equal(c.abv.status, 'ok'); // 4.46 → 4.5 (APA min)
  assert.equal(checkRecipeAgainstStyle({ ...stats, abv: 4.44 }, apa).abv.status, 'low'); // 4.4
  assert.equal(c.fg.value, 1.0096);
  assert.equal(checkRecipeAgainstStyle({ ...stats, fg: 1.0094 }, apa).fg.status, 'low');
});

test('mash plan: a colder step is a cooling action, not "direct-heat"', () => {
  const plan = mashSteps({ grainKg: 4, initialRatioLPerKg: 3, grainTempC: 20, method: 'direct-heat', steps: [{ tempC: 68, durationMin: 30 }, { tempC: 64, durationMin: 30 }, { tempC: 76, durationMin: 10 }] });
  assert.deepEqual(plan.map((p) => p.action), ['strike', 'cool', 'direct-heat']);
});

test('mash pH: unmalted adjuncts do not buffer (consistent with distilledWaterPh doc)', () => {
  const pale = [{ amountKg: 4, colorEbc: 6, maltType: 'base' as const }];
  const withOats = [...pale, { amountKg: 0.8, colorEbc: 2.5, maltType: 'adjunct' as const }];
  near(estimateMashPh(withOats, WATER_PROFILES[0], 14).ph, estimateMashPh(pale, WATER_PROFILES[0], 14).ph, 1e-12);
});

test('unmashed sugar OG: estimateOg with postBoilColdL matches the simulator (2 kg pilsner + 0.5 kg sucrose, VEVOR 12 L)', () => {
  const grist = [f('pilsner', 2), f('sucrose', 0.5)];
  const day = simulateBrewDay({ ...base, fermentables: grist });
  const wb = waterBalance({ grainKg: 2, batchVolumeL: 12, boilMin: 60, equipment: vevor, method: 'biab-full', hopsG: 10 });
  const kettle = { postBoilColdL: wb.postBoilColdL };
  near(estimateOg(grist, 12, 0.7, kettle), day.summary.og, 0.002, 'Receta OG vs sim');
  // Without the option the legacy result is unchanged (sugar assumed to reach the fermenter entirely).
  near(estimateOg(grist, 12, 0.7), 1 + (37 * 8.3454 * 2 * 0.7 + 46 * 8.3454 * 0.5) / 12 / 1000, 1e-6);
  assert.ok(estimateOg(grist, 12, 0.7) - estimateOg(grist, 12, 0.7, kettle) > 0.002);
  // Mashed-only grists ignore the option.
  near(estimateOg([f('pilsner', 2)], 12, 0.7, kettle), estimateOg([f('pilsner', 2)], 12, 0.7), 1e-12);
  // FG and fermentability accept the same option consistently.
  const lac = [f('pilsner', 2.5), f('lactose', 0.5)];
  const lacOg = estimateOg(lac, 12, 0.7, kettle);
  const lacFg = estimateFgFromFermentables(lac, 12, 0.7, 0.8, undefined, kettle);
  const ferm = wortFermentability(lac, 80, 0.7, { volumeL: 12, ...kettle });
  near(lacFg, estimateFg(lacOg, (0.8 * ferm) / 80), 1e-9);
});
