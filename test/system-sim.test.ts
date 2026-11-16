import test from 'node:test';
import assert from 'node:assert/strict';
import { EQUIPMENT_PROFILES, FERMENTABLES, YEASTS, recipeForStyle, simulateBrewDay, simulateFermentation, type BrewDayInput, type FermentationInput } from '../src/index.js';
import { VEVOR_SYSTEM, findSystemPreset, grainKgPerLiter, type BrewSystem } from '../src/system/index.js';

const vevor = EQUIPMENT_PROFILES.find((e) => e.id === 'vevor-hjeb-35a')!;
const pils = FERMENTABLES.find((f) => f.id === 'pilsner')!;
const base: BrewDayInput = {
  equipment: vevor,
  fermentables: [{ ...pils, amountKg: 2.6 }],
  hops: [
    { name: 'Magnum', alphaPct: 12, amountG: 12, timeMin: 60, use: 'boil', form: 'pellet' },
    { name: 'Cascade', alphaPct: 6, amountG: 20, timeMin: 15, use: 'boil', form: 'pellet' },
  ],
  grainTempC: 20,
  mashRatioLPerKg: 3,
  mashSteps: [
    { name: 'Sacarificación', tempC: 66, durationMin: 60 },
    { name: 'Mash out', tempC: 76, durationMin: 10 },
  ],
  boilMin: 60,
  efficiency: 0.65,
  batchVolumeL: 12,
  ambientC: 20,
  chillMethod: 'immersion',
};
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

test('legacy BrewDayInput (no system) gives the same results as before', () => {
  const r = simulateBrewDay(base);
  // Snapshot updated when the VEVOR profile boil-off went from 2.5 to 2.0 L/h (energy balance): 0.5 L less water.
  assert.deepEqual(r.summary, {
    totalMin: 255.1,
    energyKWh: 3.645,
    og: 1.0435,
    ibu: 35.1,
    preBoilL: 17.42,
    postBoilL: 15.34,
    intoFermenterL: 12,
    heatingMin: 83.2,
    chillMin: 16.9,
    estimatedFermentabilityPct: 79.7,
    strikeTempC: 68.6,
    strikeWaterL: 18.8,
    spargeWaterL: 0,
    preBoilSg: 1.0383,
  });
  assert.deepEqual(simulateBrewDay({ ...base, system: undefined, volumeOverrides: undefined }), r);
});

test('VEVOR via system ≈ VEVOR via profile', () => {
  const legacy = simulateBrewDay(base).summary;
  const sys = simulateBrewDay({ ...base, system: VEVOR_SYSTEM }).summary;
  assert.ok(Math.abs(sys.og - legacy.og) <= 0.0005, `OG ${sys.og} vs ${legacy.og}`);
  assert.ok(rel(sys.ibu, legacy.ibu) <= 0.03, `IBU ${sys.ibu} vs ${legacy.ibu}`);
  assert.ok(rel(sys.totalMin, legacy.totalMin) <= 0.02, `total ${sys.totalMin} vs ${legacy.totalMin}`);
  assert.ok(rel(sys.heatingMin, legacy.heatingMin) <= 0.02);
  assert.ok(rel(sys.energyKWh, legacy.energyKWh) <= 0.03);
  assert.ok(rel(sys.chillMin, legacy.chillMin) <= 0.1, `chill ${sys.chillMin} vs ${legacy.chillMin}`);
  assert.equal(sys.preBoilL, legacy.preBoilL);
  assert.equal(sys.intoFermenterL, 12);
});

test('gas BIAB heats much slower than a 3.5 kW electric BIAB', () => {
  const recipe = { ...base, fermentables: [{ ...pils, amountKg: 4.5 }], batchVolumeL: 20 };
  const gas = simulateBrewDay({ ...recipe, system: findSystemPreset('biab-gas-40')! }).summary;
  const el = simulateBrewDay({ ...recipe, system: findSystemPreset('biab-electric-50')! }).summary;
  assert.ok(gas.heatingMin > el.heatingMin * 1.6, `gas ${gas.heatingMin} vs electric ${el.heatingMin}`);
  assert.ok(gas.energyKWh > el.energyKWh * 1.5, 'gas burns more energy for the same heat');
});

test('from-power boil-off concentrates the wort consistently with the plan', () => {
  const sys: BrewSystem = { ...VEVOR_SYSTEM, kettle: { ...VEVOR_SYSTEM.kettle, boilOffMode: 'from-power' } };
  const r = simulateBrewDay({ ...base, system: sys });
  const evapL = (r.summary.preBoilL - r.summary.postBoilL) * 0.96;
  assert.ok(evapL > 1.5 && evapL < 2.5, `evaporated ${evapL} L in 60 min`);
  assert.equal(r.summary.intoFermenterL, 12);
});

test('unheated cooler mash loses ~1–3 °C per hour and steps by infusion', () => {
  const sys = findSystemPreset('three-vessel-50-gas')!;
  const r = simulateBrewDay({
    ...base,
    system: sys,
    method: 'sparge',
    fermentables: [{ ...pils, amountKg: 5 }],
    batchVolumeL: 22,
    mashSteps: [{ name: 'Sacarificación', tempC: 66, durationMin: 60 }, { name: 'Mash out', tempC: 76, durationMin: 10 }],
  });
  const mash = r.series.filter((p) => p.phase === 'mash');
  const drop = mash[0].tempC - mash[mash.length - 1].tempC;
  const hours = (mash[mash.length - 1].tMin - mash[0].tMin) / 60;
  assert.ok(drop / hours >= 1 && drop / hours <= 3, `drop ${drop} °C in ${hours} h`);
  assert.ok(r.events.some((e) => /Infusión/.test(e.label)), 'mash-out by infusion');
  assert.ok(r.events.some((e) => /HLT/.test(e.label) && /Calentá/.test(e.label)), 'strike heated in the HLT');
  assert.ok(r.events.some((e) => /lavado en HLT/.test(e.label)), 'sparge heated in parallel');
  assert.ok(!r.series.some((p) => p.phase === 'mash' && p.tempC > 66.5), 'no heater in the mash');
});

test('volume overrides drive the simulation; in-line chiller reaches the target', () => {
  const sys = findSystemPreset('herms-100')!;
  const kg = 60 * grainKgPerLiter(1.05, 0.7);
  const r = simulateBrewDay({
    ...base,
    system: sys,
    method: 'sparge',
    fermentables: [{ ...pils, amountKg: kg }],
    hops: [{ name: 'Magnum', alphaPct: 12, amountG: 60, timeMin: 60, use: 'boil', form: 'pellet' }],
    batchVolumeL: 60,
    efficiency: 0.7,
    chillTargetC: 18,
    volumeOverrides: { intoFermenterL: 55 },
  });
  assert.equal(r.summary.intoFermenterL, 55);
  const done = r.series.at(-1)!;
  assert.ok(done.tempC <= 18.6 && done.tempC >= 15, `fermenter at ${done.tempC}`);
  assert.ok(r.events.some((e) => /en línea/.test(e.label)));
  assert.ok(r.series.some((p) => p.phase === 'whirlpool'), 'whirlpool rest');
  for (let i = 1; i < r.series.length; i++) assert.ok(r.series[i].tMin > r.series[i - 1].tMin, `monotonic at ${i}`);
});

test('glycol plate throttles the coolant instead of overchilling', () => {
  const plant = findSystemPreset('solarpunk-plant')!;
  const r = simulateBrewDay({
    ...base,
    system: plant,
    method: 'sparge',
    fermentables: [{ ...pils, amountKg: 19 }],
    batchVolumeL: 85,
    efficiency: 0.7,
    chillTargetC: 19,
  });
  assert.ok(Math.abs(r.series.at(-1)!.tempC - 19) < 0.7, `${r.series.at(-1)!.tempC}`);
  assert.ok(r.events.some((e) => /regulá el refrigerante/.test(e.label)));
});

const us05 = YEASTS.find((y) => /US-05/.test(y.name))!;
const ferm: FermentationInput = {
  og: 1.05,
  volumeL: 16,
  yeast: us05,
  pitchedBillionCells: 150,
  tempScheduleC: [{ day: 0, tempC: 19 }],
  durationDays: 10,
};

test('fermenter without temperature control at 30 °C: warning and wort above the setpoint', () => {
  const r = simulateFermentation({ ...ferm, fermenter: VEVOR_SYSTEM.fermenters[0], ambientC: 30 });
  assert.ok(r.warnings.some((w) => /sobre el setpoint/.test(w)), r.warnings.join(' | '));
  assert.ok(r.summary.maxWortTempC! > 30, `max ${r.summary.maxWortTempC}`);
  assert.ok(r.series.every((p) => p.tempC === 19 && p.wortTempC !== undefined));
  assert.ok(r.summary.peakFermentationHeatW! > 1);
  // Hot wort ferments faster and riskier than the ideal setpoint run.
  const ideal = simulateFermentation(ferm);
  assert.ok(r.summary.daysToTerminal! < ideal.summary.daysToTerminal!);
  assert.equal(r.summary.fuselRisk, 'alto');
  assert.equal(ideal.series[0].wortTempC, undefined, 'no wortTempC without fermenter');
});

test('glycol jacket holds the setpoint; the fermentation heat is removed', () => {
  const plant = findSystemPreset('solarpunk-plant')!;
  const r = simulateFermentation({ ...ferm, volumeL: 100, pitchedBillionCells: 600, fermenter: plant.fermenters[0], ambientC: 30 });
  assert.ok(r.summary.maxOverSetpointC! < 0.5, `over ${r.summary.maxOverSetpointC}`);
  assert.ok(!r.warnings.some((w) => /setpoint/.test(w)));
  assert.ok(r.summary.coolingKWh! > 1);
  // 586 J/g of real extract: 100 L at 1.050 releases ≈ 1.4 kWh; the rest of the removed heat comes from the 30 °C room.
  const ideal = simulateFermentation({ ...ferm, volumeL: 100, pitchedBillionCells: 600 });
  assert.ok(Math.abs(r.summary.fg - ideal.summary.fg) < 0.0015);
});

test('weak fridge cannot keep up with a hot room', () => {
  const weak = { ...findSystemPreset('biab-electric-50')!.fermenters[0], coolingW: 5 };
  const r = simulateFermentation({ ...ferm, fermenter: weak, ambientC: 35 });
  assert.ok(r.warnings.some((w) => /no da abasto/.test(w)), r.warnings.join(' | '));
});

test('recipeForStyle passes the chosen system to the brew day', () => {
  const plant = findSystemPreset('solarpunk-plant')!;
  const r = recipeForStyle('american-pale-ale', { system: plant, batchVolumeL: 80 });
  assert.equal(r.brewDay.system, plant);
  assert.equal(r.brewDay.method, 'sparge');
  const sim = simulateBrewDay(r.brewDay);
  assert.ok(Math.abs(sim.summary.og - r.targets.og) < 0.004, `${sim.summary.og} vs ${r.targets.og}`);
  const legacy = recipeForStyle('american-pale-ale', { batchVolumeL: 12 });
  assert.equal(legacy.brewDay.system, undefined);
});
