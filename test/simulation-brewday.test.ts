import test from 'node:test';
import assert from 'node:assert/strict';
import { EQUIPMENT_PROFILES, FERMENTABLES, estimateOg, ibuTinseth, type Hop } from '../src/index.js';
import { simulateBrewDay, type BrewDayInput } from '../src/simulation/index.js';

const vevor = EQUIPMENT_PROFILES.find((e) => e.id === 'vevor-hjeb-35a')!;
const pils = FERMENTABLES.find((f) => f.id === 'pilsner')!;
const hops: Hop[] = [
  { name: 'Magnum', alphaPct: 12, amountG: 12, timeMin: 60, use: 'boil', form: 'pellet' },
  { name: 'Cascade', alphaPct: 6, amountG: 20, timeMin: 15, use: 'boil', form: 'pellet' },
];
const base: BrewDayInput = {
  equipment: vevor,
  fermentables: [{ ...pils, amountKg: 2.6 }],
  hops,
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

test('VEVOR 12 L batch: reaches boil, OG/IBU match static models, plausible energy', () => {
  const r = simulateBrewDay(base);
  const s = r.summary;
  assert.ok(r.series.some((p) => p.phase === 'boil' && p.tempC >= 99.9), 'reaches boil');
  assert.ok(!r.warnings.some((w) => /hervor/.test(w)), 'no boil warning');

  const og = estimateOg(base.fermentables, base.batchVolumeL, base.efficiency);
  assert.ok(Math.abs(s.og - og) <= 0.004, `OG ${s.og} vs ${og}`);

  // Static Tinseth on the cold post-boil volume (concentration that goes into the fermenter) at mean boil gravity.
  const coldPostBoil = s.postBoilL * (1 - (vevor.coolingShrinkagePct ?? 4) / 100);
  const ibuStatic = ibuTinseth(hops, (s.preBoilSg + s.og) / 2, coldPostBoil);
  assert.ok(Math.abs(s.ibu - ibuStatic) / ibuStatic <= 0.15, `IBU ${s.ibu} vs ${ibuStatic}`);

  assert.ok(s.energyKWh >= 2 && s.energyKWh <= 6, `energy ${s.energyKWh}`);
  assert.ok(s.chillMin > 5 && s.chillMin < 40, `chill ${s.chillMin}`);
  assert.equal(s.intoFermenterL, 12);
  assert.ok(s.estimatedFermentabilityPct > 72 && s.estimatedFermentabilityPct < 86);

  for (let i = 1; i < r.series.length; i++) assert.ok(r.series[i].tMin > r.series[i - 1].tMin, `monotonic at ${i}`);
  for (const p of r.series) {
    for (const [k, v] of Object.entries(p)) if (typeof v === 'number') assert.ok(Number.isFinite(v), `${k} finite at ${p.tMin}`);
  }
  assert.equal(r.series.at(-1)!.phase, 'done');
  assert.ok(Math.abs(r.series.at(-1)!.tMin - s.totalMin) < 1e-6);
});

test('20 L of water on the 1500 W VEVOR reaches boil in 60–80 min', () => {
  const r = simulateBrewDay({
    ...base,
    equipment: { ...vevor, kettleDeadspaceL: 0, trubLossL: 0, boilOffLPerHour: 0, coolingShrinkagePct: 0 },
    fermentables: [{ name: 'DME', kind: 'extract', amountKg: 0.01, potentialSg: 1.044, colorEbc: 8, mashed: false }],
    hops: [],
    mashSteps: [],
    boilMin: 0,
    batchVolumeL: 20,
  });
  assert.ok(r.summary.heatingMin >= 60 && r.summary.heatingMin <= 80, `heating ${r.summary.heatingMin}`);
  assert.ok(r.summary.chillMin >= 15 && r.summary.chillMin <= 35, `immersion chill ${r.summary.chillMin}`);
});

test('mash temperature drives fermentability; chill methods order by speed', () => {
  const low = simulateBrewDay({ ...base, mashSteps: [{ name: 'Beta', tempC: 63, durationMin: 60 }] });
  const high = simulateBrewDay({ ...base, mashSteps: [{ name: 'Alfa', tempC: 70, durationMin: 60 }] });
  assert.ok(low.summary.estimatedFermentabilityPct > high.summary.estimatedFermentabilityPct + 8);

  const cf = simulateBrewDay({ ...base, chillMethod: 'counterflow' });
  const none = simulateBrewDay({ ...base, chillMethod: 'none' });
  const imm = simulateBrewDay(base);
  assert.ok(cf.summary.chillMin < imm.summary.chillMin);
  assert.ok(none.summary.chillMin > 8 * 60, `no-chill ${none.summary.chillMin}`);
});

test('whirlpool hops add IBU and produce events', () => {
  const r = simulateBrewDay({
    ...base,
    hops: [...hops, { name: 'Citra', alphaPct: 12, amountG: 40, timeMin: 20, use: 'whirlpool', form: 'pellet', whirlpoolTempC: 80 }],
  });
  assert.ok(r.series.some((p) => p.phase === 'whirlpool'));
  assert.ok(r.summary.ibu > simulateBrewDay(base).summary.ibu);
  assert.ok(r.events.some((e) => /whirlpool/i.test(e.label) && e.kind === 'action'));
});

test('warnings for capacity, grain limit and unreachable efficiency', () => {
  const r = simulateBrewDay({ ...base, fermentables: [{ ...pils, amountKg: 7 }], batchVolumeL: 26, efficiency: 0.9 });
  assert.ok(r.warnings.some((w) => /supera el máximo/.test(w)));
  assert.ok(r.warnings.some((w) => /capacidad|admite/.test(w)));
  assert.ok(r.warnings.some((w) => /eficiencia/.test(w)));
});

test('deterministic', () => {
  assert.deepEqual(simulateBrewDay(base), simulateBrewDay(base));
});
