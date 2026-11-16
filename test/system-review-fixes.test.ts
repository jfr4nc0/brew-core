import test from 'node:test';
import assert from 'node:assert/strict';
import { EQUIPMENT_PROFILES, FERMENTABLES, YEASTS, lauterExtractFraction, simulateBrewDay, simulateFermentation, type BrewDayInput } from '../src/index.js';
import {
  VEVOR_SYSTEM,
  boilOffFromPower,
  findSystemPreset,
  inlineCoolantFlowForTarget,
  planProduction,
  planVolumes,
  sanitizeSystem,
  type BrewSystem,
} from '../src/system/index.js';

const vevor = EQUIPMENT_PROFILES.find((e) => e.id === 'vevor-hjeb-35a')!;
const pils = FERMENTABLES.find((f) => f.id === 'pilsner')!;
const base: BrewDayInput = {
  equipment: vevor,
  fermentables: [{ ...pils, amountKg: 4.5 }],
  hops: [{ name: 'Magnum', alphaPct: 12, amountG: 20, timeMin: 60, use: 'boil', form: 'pellet' }],
  grainTempC: 20,
  mashRatioLPerKg: 3,
  mashSteps: [{ name: 'Sac', tempC: 66, durationMin: 60 }],
  boilMin: 60,
  efficiency: 0.7,
  batchVolumeL: 20,
  ambientC: 20,
  chillMethod: 'immersion',
};
const herms = findSystemPreset('herms-100')!;
const plant = findSystemPreset('solarpunk-plant')!;
const threeVessel = findSystemPreset('three-vessel-50-gas')!;
const finite = (r: ReturnType<typeof simulateBrewDay>) =>
  Object.values(r.summary).every((v) => Number.isFinite(v)) && r.series.every((p) => Object.values(p).every((v) => typeof v !== 'number' || Number.isFinite(v)));
const effWarning = /no es alcanzable/;

// ---------- HIGH ----------

test('H1 production: a 100 L batch with 4 × 20 L + 1 × 150 L only uses the 150 L fermenter', () => {
  const mixed: BrewSystem = {
    ...plant,
    packaging: { ...plant.packaging, brightTanks: undefined },
    fermenters: [
      { ...plant.fermenters[0], name: 'Balde 20 L', volumeL: 20, count: 4 },
      { ...plant.fermenters[0], name: 'FV 150 L', volumeL: 150, count: 1 },
    ],
  };
  const p = planProduction({ system: mixed, batchVolumeL: 100, brewDayHours: 8, fermentationDays: 7, conditioningDays: 3, brewDaysPerWeek: 2, weeks: 4 });
  const used = new Set(p.schedule.filter((g) => g.kind === 'ferment').map((g) => g.resource));
  assert.deepEqual([...used], ['FV 5']);
  assert.equal(p.fermentersPerBatch, 1);
  // Only the 150 L model counts: 1 batch at a time × 30.44 / (7 + 3 + 0.5) days.
  const cap = p.capacities.find((c) => c.resource === 'fermenters')!;
  assert.ok(Math.abs(cap.batchesPerMonth - 30.44 / 10.5) < 0.01, `${cap.batchesPerMonth}`);
  assert.ok(p.warnings.some((w) => /faltan fermentadores/.test(w)));
});

test('H1 production/plan: models with count 0 or volume 0 are ignored, and "no fermenters" is reported', () => {
  const none: BrewSystem = { ...VEVOR_SYSTEM, fermenters: [{ ...VEVOR_SYSTEM.fermenters[0], count: 0 }] };
  const p = planProduction({ system: none, batchVolumeL: 12, brewDayHours: 6, fermentationDays: 14, conditioningDays: 0, brewDaysPerWeek: 1, weeks: 4 });
  assert.equal(p.batchesBrewed, 0);
  assert.equal(p.fermentersPerBatch, 0);
  assert.ok(p.warnings.some((w) => /No hay fermentadores/.test(w)));
  const pl = planVolumes({ system: none, grainKg: 4.5, batchVolumeL: 20, boilMin: 60, method: 'biab-full' });
  assert.ok(!pl.capacity.some((c) => c.vesselId === 'fermenter'));
  assert.ok(pl.warnings.some((w) => /No hay fermentadores disponibles/.test(w)));
  // A zero-count model does not hide the real one.
  const mixed: BrewSystem = { ...VEVOR_SYSTEM, fermenters: [{ ...VEVOR_SYSTEM.fermenters[0], volumeL: 60, count: 0 }, VEVOR_SYSTEM.fermenters[0]] };
  const pm = planVolumes({ system: mixed, grainKg: 3, batchVolumeL: 15, boilMin: 60, method: 'biab-full' });
  assert.equal(pm.capacity.find((c) => c.vesselId === 'fermenter')!.capacityL, 16);
});

test('H2 inline chiller with wortFlowLPerMin 0 uses the kind default: no NaN, sane OG', () => {
  const ref = simulateBrewDay({ ...base, system: herms });
  const r = simulateBrewDay({ ...base, system: { ...herms, chiller: { ...herms.chiller, wortFlowLPerMin: 0 } } });
  assert.ok(finite(r));
  assert.ok(Math.abs(r.summary.og - ref.summary.og) < 0.002, `${r.summary.og} vs ${ref.summary.og}`);
  assert.ok(r.summary.chillMin < 60, `${r.summary.chillMin}`);
});

test('H3 library guard: unknown lid / chiller kind / bad numbers fall back with a warning, never NaN', () => {
  const gas = findSystemPreset('biab-gas-40')!;
  const bad = { ...gas, kettle: { ...gas.kettle, lid: 'bogus', lossWPerK: -50 }, chiller: { ...gas.chiller, kind: 'bogus' } } as unknown as BrewSystem;
  assert.ok(Number.isFinite(boilOffFromPower(bad.kettle).lPerHour));
  const r = simulateBrewDay({ ...base, system: bad });
  assert.ok(finite(r));
  assert.ok(r.summary.og > 1.03 && r.summary.og < 1.07, `${r.summary.og}`);
  assert.ok(r.summary.chillMin < 120, `${r.summary.chillMin}`);
  assert.ok(r.warnings.filter((w) => /Dato inválido en el equipo/.test(w)).length >= 3);
  // A valid system passes untouched.
  const ok = sanitizeSystem(VEVOR_SYSTEM);
  assert.equal(ok.system, VEVOR_SYSTEM);
  assert.deepEqual(ok.warnings, []);
  const ferm = simulateFermentation({
    og: 1.05, volumeL: 15, yeast: YEASTS[0], pitchedBillionCells: 200, tempScheduleC: [{ day: 0, tempC: 19 }], durationDays: 7,
    fermenter: { ...VEVOR_SYSTEM.fermenters[0], tempControl: 'bogus' } as never,
  });
  assert.ok(ferm.warnings.some((w) => /Control de temperatura desconocido/.test(w)));
  assert.ok(Number.isFinite(ferm.summary.fg));
});

// ---------- MEDIUM ----------

test('M1 VEVOR boil-off is 2.0 L/h (energy balance) and a fixed rate above the power warns', () => {
  assert.equal(VEVOR_SYSTEM.kettle.boilOffLPerHour, 2.0);
  assert.equal(vevor.boilOffLPerHour, 2.0);
  const fit = /evaporación fija .* mayor a lo que permite la potencia/;
  assert.ok(!simulateBrewDay({ ...base, system: VEVOR_SYSTEM }).warnings.some((w) => fit.test(w)));
  assert.ok(!simulateBrewDay(base).warnings.some((w) => fit.test(w)));
  const r = simulateBrewDay({ ...base, system: { ...VEVOR_SYSTEM, kettle: { ...VEVOR_SYSTEM.kettle, boilOffLPerHour: 2.5 } } });
  assert.ok(r.warnings.some((w) => fit.test(w)), r.warnings.join('\n'));
});

test('M2 production: monthly rate counts packaged batches; steady state = lowest capacity; real cause named', () => {
  const p = planProduction({ system: plant, batchVolumeL: 100, brewDayHours: 8, fermentationDays: 7, conditioningDays: 7, brewDaysPerWeek: 3, weeks: 8 });
  assert.ok(p.batchesFinished <= p.batchesBrewed);
  assert.ok(Math.abs(p.batchesPerMonth - p.batchesFinished / (p.horizonDays / 30.44)) < 0.01);
  assert.equal(p.steadyStateBatchesPerMonth, Math.min(...p.capacities.map((c) => c.batchesPerMonth)));
  assert.equal(p.bottleneck, 'bright-tanks');
  assert.ok(p.warnings.some((w) => /esperando el BBT o el envasado/.test(w)), p.warnings.join('\n'));
  assert.ok(!p.warnings.some((w) => /faltan fermentadores/.test(w)));
});

test('M3 HERMS: mash heating and sparge heating share the HLT element (never both at once)', () => {
  const r = simulateBrewDay({ ...base, method: 'sparge', system: herms, mashSteps: [{ name: 'Proteica', tempC: 52, durationMin: 15 }, { name: 'Sac', tempC: 66, durationMin: 45 }, { name: 'Mash out', tempC: 76, durationMin: 10 }] });
  const mashPower = r.series.filter((pt) => pt.phase === 'mash' || pt.phase === 'step-ramp' || pt.phase === 'mashout').map((pt) => pt.powerW);
  assert.ok(Math.max(...mashPower) <= herms.hlt!.heat.powerW + 1, `${Math.max(...mashPower)} W`);
  // Without HERMS the same rig draws both elements in parallel.
  const pump = simulateBrewDay({ ...base, method: 'sparge', system: { ...herms, mashTun: { ...herms.mashTun, recirculation: 'pump' } }, mashSteps: [{ name: 'Proteica', tempC: 52, durationMin: 15 }, { name: 'Sac', tempC: 66, durationMin: 45 }] });
  assert.ok(Math.max(...pump.series.filter((pt) => pt.phase === 'step-ramp').map((pt) => pt.powerW)) > herms.hlt!.heat.powerW + 1);
});

test('M4 lauter model: three-vessel sparge at 70% is achievable; VEVOR BIAB full volume keeps the no-sparge cap', () => {
  const tv = simulateBrewDay({ ...base, method: 'sparge', system: threeVessel });
  assert.ok(!tv.warnings.some((w) => effWarning.test(w)), tv.warnings.join('\n'));
  // No sparge: first runnings only, exactly the old cap (pre-boil / total water).
  assert.ok(Math.abs(lauterExtractFraction({ mashL: 28, spargeL: 0, retainedL: 4, fly: false }) - 24 / 28) < 1e-12);
  const pl = planVolumes({ system: VEVOR_SYSTEM, grainKg: 4.5, batchVolumeL: 20, boilMin: 60, method: 'biab-full' });
  const strong = simulateBrewDay({ ...base, system: VEVOR_SYSTEM, efficiency: 0.86 });
  const needed = 0.86 * (pl.postBoilColdL / 20) * (pl.totalWaterL / pl.preBoilColdL);
  assert.ok(needed > 1);
  assert.ok(strong.warnings.some((w) => effWarning.test(w)));
  // Sparging always collects more than the first runnings; fly sparge at least as much as a batch sparge.
  const batch = lauterExtractFraction({ mashL: 17, spargeL: 18.8, retainedL: 7, fly: false });
  const fly = lauterExtractFraction({ mashL: 17, spargeL: 18.8, retainedL: 7, fly: true });
  assert.ok(batch > 10 / 17 && fly >= batch && fly < 1);
});

test('M5 mash water override above the total water becomes the total and propagates (mass balance kept)', () => {
  const pl = planVolumes({ system: VEVOR_SYSTEM, grainKg: 4.5, batchVolumeL: 20, boilMin: 60, method: 'biab-full', overrides: { mashWaterL: 40 } });
  assert.equal(pl.mashWaterL, 40);
  assert.equal(pl.spargeWaterL, 0);
  assert.equal(pl.totalWaterL, 40);
  const absorb = pl.grainAbsorptionL + VEVOR_SYSTEM.mashTun.deadspaceL;
  assert.ok(Math.abs(pl.preBoilColdL - (40 - absorb)) < 1e-9);
  assert.ok(Math.abs(pl.preBoilColdL - pl.postBoilColdL - pl.boilOffL) < 1e-9);
  assert.ok(Math.abs(pl.postBoilColdL - pl.kettleLossL - pl.intoFermenterL) < 1e-9);
  assert.ok(pl.warnings.some((w) => /se toma como agua total/.test(w)));
});

test('M6 overrides that leave no wort clamp to 0.1 L with a warning naming the stage; the sims never throw', () => {
  const into0 = planVolumes({ system: VEVOR_SYSTEM, grainKg: 4.5, batchVolumeL: 20, boilMin: 60, method: 'biab-full', overrides: { intoFermenterL: 0 } });
  assert.equal(into0.intoFermenterL, 0.1);
  assert.ok(into0.warnings.some((w) => /etapa al fermentador por el volumen al fermentador fijado/.test(w)), into0.warnings.join('\n'));
  const post1 = planVolumes({ system: VEVOR_SYSTEM, grainKg: 4.5, batchVolumeL: 20, boilMin: 60, method: 'biab-full', overrides: { postBoilL: 1 } });
  assert.equal(post1.intoFermenterL, 0.1);
  assert.ok(post1.warnings.some((w) => /por el volumen post-hervor fijado \(1,0 L\)/.test(w)));
  for (const volumeOverrides of [{ intoFermenterL: 0 }, { postBoilL: 1 }, { preBoilL: 0 }, { packagedL: 0 }]) {
    const r = simulateBrewDay({ ...base, system: VEVOR_SYSTEM, volumeOverrides });
    assert.ok(r.summary.intoFermenterL >= 0.1);
    assert.ok(finite(r));
  }
});

// ---------- LOW ----------

test('LOW production: brew day capped at 24 h, whole weeks, weekday packaging, 0 h packaging', () => {
  const long = planProduction({ system: plant, batchVolumeL: 100, brewDayHours: 30, fermentationDays: 7, conditioningDays: 0, brewDaysPerWeek: 7, weeks: 2 });
  assert.ok(long.warnings.some((w) => /no entra en un día/.test(w)));
  for (const g of long.schedule.filter((x) => x.kind === 'brew')) assert.ok(g.endDay - g.startDay <= 1 + 1e-9);
  const triple = planProduction({ system: plant, batchVolumeL: 100, brewDayHours: 10, batchesPerBrewDay: 3, fermentationDays: 7, conditioningDays: 0, brewDaysPerWeek: 1, weeks: 1 });
  assert.equal(triple.schedule.filter((g) => g.kind === 'brew').length, 2);
  assert.ok(triple.warnings.some((w) => /no entran en 24 h/.test(w)));
  const frac = planProduction({ system: plant, batchVolumeL: 100, brewDayHours: 8, fermentationDays: 7, conditioningDays: 7, brewDaysPerWeek: 2, weeks: 2.6 });
  assert.equal(frac.horizonDays, 21);
  assert.ok(frac.schedule.filter((g) => g.kind === 'brew').every((g) => g.startDay < 21));
  // Packaging runs Monday–Friday (days 0–4 of each week) inside the 8 h window.
  const p = planProduction({ system: VEVOR_SYSTEM, batchVolumeL: 12, brewDayHours: 6, fermentationDays: 12, conditioningDays: 0, brewDaysPerWeek: 2, weeks: 8, packagingHoursPerBatch: 3 });
  for (const g of p.schedule.filter((x) => x.kind === 'package')) {
    assert.ok(Math.floor(g.startDay) % 7 < 5, `start ${g.startDay}`);
    assert.ok(g.startDay - Math.floor(g.startDay) <= 8 / 24 + 1e-3, `start ${g.startDay}`);
  }
  const zero = planProduction({ system: VEVOR_SYSTEM, batchVolumeL: 12, brewDayHours: 6, fermentationDays: 14, conditioningDays: 0, brewDaysPerWeek: 1, weeks: 8, packagingHoursPerBatch: 0 });
  assert.ok(zero.schedule.every((g) => Number.isFinite(g.startDay) && Number.isFinite(g.endDay)));
  assert.equal(zero.capacities.find((c) => c.resource === 'packaging')!.utilizationPct, 0);
  assert.notEqual(zero.bottleneck, 'packaging');
});

test('LOW chiller: coolant flow never above the available one; coolant warmer than the target runs at max flow', () => {
  assert.ok(inlineCoolantFlowForTarget({ ...plant.chiller, flowLPerMin: 0.01 }, 100, 20, 15) <= 0.01);
  const warm = simulateBrewDay({ ...base, system: { ...herms, chiller: { ...herms.chiller, coolantTempC: 25 } } });
  assert.ok(warm.summary.chillMin < 10, `${warm.summary.chillMin} min`);
  assert.ok(warm.warnings.some((w) => /no está más frío que el objetivo/.test(w)));
});

test('LOW fermentation: pitch temperature starts the heat balance; a split batch is simulated per vessel', () => {
  const y = YEASTS.find((x) => /US-05/i.test(x.name))!;
  const fv = threeVessel.fermenters[0]; // 2 × 30 L in a fridge, 60 W each
  const run = (volumeL: number, extra: object = {}) =>
    simulateFermentation({ og: 1.06, volumeL, yeast: y, pitchedBillionCells: volumeL * 12, tempScheduleC: [{ day: 0, tempC: 18 }], durationDays: 10, fermenter: fv, ambientC: 28, ...extra });
  const warm = run(20, { pitchTempC: 24 });
  assert.equal(warm.series[0].wortTempC, 24);
  assert.ok(warm.warnings.some((w) => /Inoculaste a 24,0 °C/.test(w)));
  assert.ok(!warm.warnings.some((w) => /no da abasto/.test(w)), warm.warnings.join('\n'));
  // 40 L over 2 × 30 L: each vessel holds 20 L with its own 60 W, same temperature as a single 20 L batch.
  const split = run(40);
  const single = run(20);
  assert.ok(split.warnings.some((w) => /se reparte en 2/.test(w)));
  assert.ok(Math.abs(split.summary.maxWortTempC! - single.summary.maxWortTempC!) < 0.05);
  assert.ok(Math.abs(split.summary.peakFermentationHeatW! - 2 * single.summary.peakFermentationHeatW!) < 0.5);
});

test('LOW infusion: the HLT must reach 95 °C before a step infusion (unheated mash tun)', () => {
  const r = simulateBrewDay({ ...base, method: 'sparge', system: threeVessel, mashSteps: [{ name: 'Proteica', tempC: 52, durationMin: 15 }, { name: 'Sac', tempC: 66, durationMin: 60 }] });
  const wait = r.events.find((e) => /llegue a 95 °C para la infusión/.test(e.label));
  const infusion = r.events.find((e) => /^Infusión/.test(e.label));
  assert.ok(wait && infusion && infusion.tMin > wait.tMin);
  assert.ok(finite(r));
});
