import test from 'node:test';
import assert from 'node:assert/strict';
import { FERMENTABLES, simulateBrewDay } from '../src/index.js';
import {
  BREW_SYSTEM_PRESETS,
  DEFAULT_GENERIC_SYSTEM,
  EXAMPLE_SYSTEMS,
  GENERIC_SYSTEMS,
  SYSTEM_ARCHETYPES,
  boilOffFromPower,
  buildSystem,
  equipmentProfileFromSystem,
  grainKgPerLiter,
  isSingleVessel,
  kettleBoilOffLPerHour,
  maxBatchVolumeL,
  SCALE_TIERS,
  archetypesForScale,
  formatVolumeL,
  niceVesselSizeL,
  planProduction,
  planVolumes,
  scaleForBatchL,
  sanitizeSystem,
  suggestedPowerW,
  type BrewSystem,
} from '../src/system/index.js';

const pils = FERMENTABLES.find((f) => f.id === 'pilsner')!;
const SIZES = [10, 20, 50, 100, 500];
const methodOf = (s: BrewSystem) => (s.hlt || !isSingleVessel(s) ? ('sparge' as const) : ('biab-full' as const));
const grainPerL = (id: string) => (id === 'extract' ? 0.02 : grainKgPerLiter(1.05, 0.72));

test('archetype ids are unique and cover the generic system kinds', () => {
  const ids = SYSTEM_ARCHETYPES.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['biab', 'all-in-one', 'two-vessel', 'three-vessel', 'herms-rims', 'extract', 'pilot-plant', 'brewhouse-2v', 'brewhouse-4v', 'mash-filter']) {
    assert.ok(ids.includes(id as never), id);
  }
  for (const t of SCALE_TIERS) for (const id of t.archetypes) assert.ok(ids.includes(id), `${t.id}: ${id}`);
});

/** Every tier × archetype offered there × min / default / max brewlength of the tier. */
const CASES = SCALE_TIERS.flatMap((t) =>
  archetypesForScale(t.id).flatMap((a) => [t.rangeL[0], t.defaultBatchL, t.rangeL[1]].map((batchL) => ({ scale: t.id, archetype: a.id, batchL }))),
);

test('every scale × archetype × size builds a sanitized, unverified system that plans and holds its batch', () => {
  const extra = SYSTEM_ARCHETYPES.flatMap((a) => SIZES.map((batchL) => ({ scale: undefined, archetype: a.id, batchL })));
  for (const c of [...CASES, ...extra]) {
    const s = buildSystem(c);
    const label = `${c.scale ?? 'auto'} ${c.archetype} ${c.batchL} L`;
    const sane = sanitizeSystem(s);
    assert.deepEqual(sane.warnings, [], label);
    assert.equal(sane.system, s, `${label}: sanitize must return the same object`);
    assert.equal(s.verified, false, label);
    assert.ok(s.production, label);
    assert.ok(boilOffFromPower(s.kettle).canBoil, `${label} boils`);
    const grainKg = c.batchL * grainPerL(c.archetype);
    const plan = planVolumes({ system: s, grainKg, batchVolumeL: c.batchL, boilMin: 60, method: methodOf(s), hopsG: c.batchL * 5 });
    for (const v of [plan.totalWaterL, plan.preBoilColdL, plan.postBoilColdL, plan.intoFermenterL]) assert.ok(Number.isFinite(v) && v > 0, label);
    assert.ok(plan.capacity.every((x) => !x.overflow), `${label}: ${JSON.stringify(plan.capacity.filter((x) => x.overflow))}`);
    const max = maxBatchVolumeL({ system: s, grainKgPerL: grainPerL(c.archetype), boilMin: 60, method: methodOf(s), ignoreFermenters: true });
    assert.ok(max >= c.batchL - 0.05, `${label}: max ${max}`);
  }
});

test('derived values grow monotonically with size inside each tier', () => {
  for (const t of SCALE_TIERS) {
    for (const a of archetypesForScale(t.id)) {
      const sizes = [t.rangeL[0], t.defaultBatchL, t.rangeL[1]];
      const built = sizes.map((batchL) => buildSystem({ archetype: a.id, scale: t.id, batchL }));
      for (let i = 1; i < built.length; i++) {
        const [p, s] = [built[i - 1], built[i]];
        const label = `${t.id} ${a.id} ${sizes[i - 1]}→${sizes[i]} L`;
        assert.ok(s.kettle.volumeL > p.kettle.volumeL, `${label} kettle`);
        assert.ok(kettleBoilOffLPerHour(s.kettle) > kettleBoilOffLPerHour(p.kettle), `${label} boil-off`);
        assert.ok(s.kettle.heat.powerW >= p.kettle.heat.powerW, `${label} power`);
        assert.ok(s.kettle.deadspaceL >= p.kettle.deadspaceL, `${label} deadspace`);
        assert.ok(s.kettle.trubLossL >= p.kettle.trubLossL, `${label} trub`);
        assert.ok(s.packaging.lossL >= p.packaging.lossL, `${label} packaging loss`);
        assert.ok(s.mashTun.maxGrainKg > p.mashTun.maxGrainKg, `${label} max grain`);
        assert.ok(s.kettle.lossWPerK > p.kettle.lossWPerK, `${label} wall loss`);
      }
    }
  }
});

test('scale tiers drive commercial defaults and production capacity grows across tiers', () => {
  let prevL = 0;
  let prevBrewsPerDay = 0;
  for (const t of SCALE_TIERS) {
    const s = buildSystem({ archetype: t.archetypes[0], scale: t.id });
    const p = s.production!;
    assert.equal(p.scale, t.id);
    assert.ok(p.brewsPerDay >= prevBrewsPerDay, `${t.id} brews/day`);
    prevBrewsPerDay = p.brewsPerDay;
    const boilPct = kettleBoilOffLPerHour(s.kettle) / s.kettle.volumeL;
    if (t.id === 'homebrew') {
      assert.ok(boilPct > 0.07, `${t.id} ${boilPct}`);
    } else {
      // Commercial: 4–8 %/h, glycol jacketed unitanks holding n brews, bright tanks, losses as % of the brewlength.
      assert.ok(boilPct >= 0.035 && boilPct <= 0.08, `${t.id} ${boilPct}`);
      assert.equal(s.fermenters[0].tempControl, 'glycol-jacket');
      assert.equal(s.chiller.kind, 'glycol-plate');
      assert.ok(s.fermenters[0].volumeL * 0.8 >= t.defaultBatchL * p.brewsPerTank - 1e-9, `${t.id} tank holds ${p.brewsPerTank} brews`);
      assert.ok(s.packaging.brightTanks && s.packaging.brightTanks.count > 0);
      assert.ok(s.kettle.trubLossL / t.defaultBatchL < 0.04);
    }
    if (t.id === 'mediana' || t.id === 'grande' || t.id === 'industrial') assert.equal(s.kettle.heat.kind, 'steam');
    const plan = planProduction({
      system: s,
      batchVolumeL: t.defaultBatchL,
      brewDayHours: p.brewHours,
      cipHours: p.cipHours,
      fermentationDays: 10,
      conditioningDays: 4,
      brewDaysPerWeek: p.brewDaysPerWeek,
      batchesPerBrewDay: p.brewsPerDay,
      brewsPerTank: p.brewsPerTank,
      packagingHoursPerDay: p.packagingHoursPerDay,
      packagingDaysPerWeek: p.packagingDaysPerWeek,
      weeks: 12,
    });
    const litersPerMonth = plan.steadyStateBatchesPerMonth * t.defaultBatchL;
    assert.ok(litersPerMonth > prevL * 2, `${t.id}: ${litersPerMonth} L/month vs ${prevL}`);
    assert.ok(Number.isFinite(plan.litersPerMonth) && plan.litersPerMonth > 0, t.id);
    if (t.id !== 'homebrew') assert.equal(plan.skippedBrewDays, 0, `${t.id}: ${plan.warnings.join(' | ')}`);
    prevL = litersPerMonth;
  }
  assert.equal(scaleForBatchL(20), 'homebrew');
  assert.equal(scaleForBatchL(1500), 'mediana');
  assert.equal(scaleForBatchL(200000), 'industrial');
  assert.ok(archetypesForScale('industrial').some((a) => a.id === 'mash-filter'));
  assert.ok(!archetypesForScale('industrial').some((a) => a.id === 'biab'));
  assert.equal(formatVolumeL(50000), '500 hL');
  assert.equal(formatVolumeL(25), '25 L');
});

test('planProduction fills one tank with several brews', () => {
  const s = buildSystem({ archetype: 'brewhouse-2v', scale: 'mediana', fermenters: { count: 4 } });
  const base = { system: s, batchVolumeL: 1000, brewDayHours: 5, fermentationDays: 10, conditioningDays: 0, brewDaysPerWeek: 5, batchesPerBrewDay: 2, weeks: 8 };
  const one = planProduction({ ...base, brewsPerTank: 1 });
  const two = planProduction({ ...base, brewsPerTank: 2 });
  // Same 4 tanks of 25 hL: two brews per tank doubles what the fermenters can take.
  assert.equal(two.fermentersPerBatch, 1);
  const cap = (p: typeof one) => p.capacities.find((c) => c.resource === 'fermenters')!.batchesPerMonth;
  assert.ok(cap(two) > 1.8 * cap(one), `${cap(one)} → ${cap(two)}`);
  // Two consecutive brews of the same lot share the tank and its Gantt colour.
  const brews = two.schedule.filter((g) => g.kind === 'brew');
  assert.equal(brews[0].batch, brews[1].batch);
  assert.notEqual(brews[1].batch, brews[2].batch);
  assert.ok(two.batchesBrewed > one.batchesBrewed);
  // CIP lengthens each brew slot: 5 brews of 4 h + 1 h CIP do not fit with 24 h; capped with a warning.
  const cip = planProduction({ ...base, brewDayHours: 4, cipHours: 1, batchesPerBrewDay: 5, brewsPerTank: 1 });
  assert.ok(cip.warnings.some((w) => /no entran en 24 h/.test(w)));
});

test('bigger kettle with the same source evaporates less; more power evaporates more', () => {
  const small = buildSystem({ archetype: 'biab', kettleL: 30, heat: { kind: 'electric', powerW: 2000 } });
  const big = buildSystem({ archetype: 'biab', kettleL: 60, heat: { kind: 'electric', powerW: 2000 } });
  assert.ok(boilOffFromPower(big.kettle).lossesW > boilOffFromPower(small.kettle).lossesW);
  const strong = buildSystem({ archetype: 'biab', kettleL: 60, heat: { kind: 'electric', powerW: 3500 } });
  assert.ok(kettleBoilOffLPerHour(strong.kettle) > kettleBoilOffLPerHour(big.kettle));
});

test('suggested power hits ≈ 9 %/h boil-off; oversized sources are throttled', () => {
  for (const kettleL of [30, 60, 150]) {
    const s = buildSystem({ archetype: 'all-in-one', scale: 'homebrew', kettleL });
    const frac = kettleBoilOffLPerHour(s.kettle) / kettleL;
    assert.ok(frac > 0.075 && frac < 0.11, `${kettleL} L: ${frac}`);
    assert.equal(s.kettle.heat.powerW, suggestedPowerW(kettleL, 'electric'));
  }
  const over = buildSystem({ archetype: 'biab', kettleL: 30, heat: { kind: 'electric', powerW: 5500 } });
  assert.ok((over.kettle.boilPowerPct ?? 100) < 100);
  assert.ok(kettleBoilOffLPerHour(over.kettle) / 30 < 0.12);
});

test('grain absorption by method: squeezed BIAB < malt pipe < lauter tun', () => {
  const biab = buildSystem({ archetype: 'biab' }).mashTun.grainAbsorptionLPerKg;
  const aio = buildSystem({ archetype: 'all-in-one' }).mashTun.grainAbsorptionLPerKg;
  const lauter = buildSystem({ archetype: 'three-vessel' }).mashTun.grainAbsorptionLPerKg;
  assert.ok(biab < aio && aio < lauter);
  assert.equal(buildSystem({ archetype: 'biab' }).mashTun.deadspaceL, 0);
  assert.ok(buildSystem({ archetype: 'three-vessel' }).mashTun.deadspaceL > 0);
});

test('answers are honored: kettle-only size, heat, chiller, fermenters, RIMS, tap water', () => {
  const s = buildSystem({
    archetype: 'herms-rims',
    kettleL: 70,
    heat: { kind: 'gas', powerW: 12000 },
    recirculation: 'rims',
    chiller: 'counterflow',
    fermenters: { count: 3, volumeL: 30, tempControl: 'fridge' },
    tapWaterC: 24,
    id: 'x',
    name: 'Mi RIMS',
  });
  assert.equal(s.type, 'rims');
  assert.equal(s.kettle.volumeL, 70);
  assert.ok(s.kettle.heat.kind === 'gas' && s.kettle.heat.powerW === 12000 && s.kettle.heat.efficiency === 0.4);
  assert.equal(s.mashTun.heat.kind, 'electric');
  assert.equal(s.mashTun.recirculation, 'rims');
  assert.ok(s.hlt);
  assert.equal(s.chiller.kind, 'counterflow');
  assert.equal(s.chiller.coolantTempC, 24);
  assert.deepEqual([s.fermenters[0].count, s.fermenters[0].volumeL, s.fermenters[0].tempControl], [3, 30, 'fridge']);
  assert.ok(s.fermenters[0].coolingW > 0);
  assert.deepEqual([s.id, s.name], ['x', 'Mi RIMS']);
  const plant = buildSystem({ archetype: 'pilot-plant', batchL: 300 });
  assert.equal(plant.chiller.kind, 'glycol-plate');
  assert.equal(plant.chiller.coolantTempC, 2);
  assert.equal(plant.fermenters[0].tempControl, 'glycol-jacket');
  assert.ok(plant.packaging.brightTanks && plant.packaging.brightTanks.volumeL >= 300);
});

test('garbage answers still produce a sane system', () => {
  const s = buildSystem({ archetype: 'nope' as never, batchL: NaN, kettleL: -3, heat: { kind: 'electric', powerW: Infinity }, ambientC: NaN });
  assert.deepEqual(sanitizeSystem(s).warnings, []);
  assert.ok(s.kettle.volumeL > 0 && Number.isFinite(s.kettle.heat.powerW));
});

test('nice vessel sizes round up', () => {
  assert.deepEqual([niceVesselSizeL(31), niceVesselSizeL(35), niceVesselSizeL(101), niceVesselSizeL(301), niceVesselSizeL(1001), niceVesselSizeL(10001)], [35, 35, 110, 350, 1100, 11000]);
});

test('generic systems and examples are separate lists; examples keep the legacy alias', () => {
  assert.equal(GENERIC_SYSTEMS.length, SYSTEM_ARCHETYPES.length);
  assert.equal(DEFAULT_GENERIC_SYSTEM.type, 'biab');
  assert.equal(BREW_SYSTEM_PRESETS, EXAMPLE_SYSTEMS);
  const exampleIds = new Set(EXAMPLE_SYSTEMS.map((s) => s.id));
  for (const g of GENERIC_SYSTEMS) {
    assert.ok(!exampleIds.has(g.id), g.id);
    assert.ok(!/vevor|solarpunk/i.test(g.name), g.name);
  }
});

test('the brew-day simulator handles every tier up to hL scale', () => {
  for (const t of SCALE_TIERS) {
    const s = buildSystem({ archetype: t.archetypes[0], scale: t.id });
    const batchVolumeL = t.defaultBatchL;
    const grainKg = batchVolumeL * grainKgPerLiter(1.05, 0.72);
    const r = simulateBrewDay({
      equipment: equipmentProfileFromSystem(s),
      system: s,
      fermentables: [{ ...pils, amountKg: grainKg }],
      hops: [{ name: 'Magnum', alphaPct: 12, amountG: batchVolumeL, timeMin: 60, use: 'boil', form: 'pellet' }],
      grainTempC: 20,
      mashRatioLPerKg: 3,
      mashSteps: [{ name: 'Sac', tempC: 66, durationMin: 60 }],
      boilMin: 60,
      efficiency: 0.72,
      batchVolumeL,
      ambientC: 20,
      chillMethod: s.chiller.kind === 'immersion' ? 'immersion' : 'counterflow',
    });
    assert.ok(Object.values(r.summary).every((v) => typeof v !== 'number' || Number.isFinite(v)), t.id);
    assert.ok(r.summary.intoFermenterL > batchVolumeL * 0.9, `${t.id}: ${r.summary.intoFermenterL}`);
    assert.ok(r.summary.totalMin > 0 && r.summary.totalMin < 24 * 60, `${t.id}: ${r.summary.totalMin} min`);
  }
});

test('volumeUnit hL writes event and warning volumes in hL; numeric outputs stay in liters', () => {
  const s = buildSystem({ archetype: 'mash-filter', scale: 'industrial' });
  const pils = FERMENTABLES.find((f) => /pils/i.test(f.name)) ?? FERMENTABLES[0];
  const batchVolumeL = s.production?.batchL ?? 50000;
  const input = {
    equipment: equipmentProfileFromSystem(s),
    system: s,
    fermentables: [{ ...pils, amountKg: batchVolumeL * 0.2 }],
    hops: [],
    grainTempC: 20,
    mashRatioLPerKg: 3,
    mashSteps: [{ name: 'Sac', tempC: 66, durationMin: 60 }],
    boilMin: 60,
    efficiency: 0.72,
    batchVolumeL,
    ambientC: 20,
    chillMethod: 'counterflow' as const,
  };
  const liters = simulateBrewDay(input);
  const hl = simulateBrewDay({ ...input, volumeUnit: 'hL' });
  const text = (r: typeof hl) => [...r.events.map((e) => e.label), ...r.warnings].join('\n');
  assert.match(text(liters), /\d L\b/);
  assert.match(text(hl), /\d hL\b/);
  assert.doesNotMatch(text(hl).replace(/L\/(kg|min)/g, ''), /\d L\b/);
  assert.equal(hl.summary.intoFermenterL, liters.summary.intoFermenterL);
});
