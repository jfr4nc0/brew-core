import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBrewTimeline, fermentationGuidance, type AssistantRecipe } from '../src/assistant.js';

const recipe: AssistantRecipe = { name: 'Example', batchL: 16, boilMin: 60, fermentables: [
  { name: 'Pale', amountKg: 2.3, kind: 'grain' },
  { name: 'Sugar', amountKg: 0.4, kind: 'sugar', additionBoilMinuteElapsed: 50 },
], mashProfile: [{ temperature_c: 67, duration_min: 60 }], hops: [
  { name: 'Citra', amountG: 10, timeMin: 60, use: 'boil' },
  { name: 'Cascade', amountG: 20, timeMin: 10, use: 'boil' },
  { name: 'Citra', amountG: 37, timeMin: 20, whirlpoolTempC: 80, use: 'whirlpool' },
  { name: 'Cascade', amountG: 30, timeMin: 20, whirlpoolTempC: 80, use: 'whirlpool' },
  { name: 'Citra', amountG: 30, timeMin: 4320, contactDays: 3, use: 'dryhop' },
] };

test('timeline preserves actual recipe quantities, groups simultaneous whirlpool, schedules sugar and hops', () => {
  // BeerXML dry-hop time can be 4320 minutes; it is not a boil duration or a day count.
  const input = structuredClone(recipe);
  const plan = buildBrewTimeline(input);
  const boil = plan.phases.find(p => p.id === 'hervor')!;
  assert.deepEqual(boil.steps.map(s => s.atMin), [0, 50, 50]);
  assert.match(boil.steps[1].text, /0.4 kg/);
  assert.equal(plan.phases.filter(p => p.id.startsWith('whirlpool')).length, 1);
  assert.match(plan.phases.find(p => p.id === 'whirlpool-1')!.start, /37 g.*30 g/);
  assert.equal(plan.aftercare.dryHop[0].amountG, 30);
  assert.equal(plan.aftercare.dryHop[0].contactDays, 3);
  assert.ok(plan.phases.every(p => p.gate));
  assert.ok(!plan.phases.some(p => /dryhop/.test(p.id)));
});

test('missing process values are visible proposals, extract skips mash, malformed data rejected', () => {
  const proposed = buildBrewTimeline({ ...recipe, mashProfile: undefined });
  assert.ok(proposed.warnings.some(w => w.includes('66 °C')));
  const extract = buildBrewTimeline({ batchL: 10, fermentables: [{ name: 'DME', amountKg: 1.5, kind: 'extract' }], hops: [] });
  assert.ok(!extract.phases.some(p => p.id.startsWith('macerado')));
  const firstWort = buildBrewTimeline({ batchL: 10, fermentables: [{ name: 'DME', amountKg: 1.5, kind: 'extract' }], hops: [{ name: 'Saaz', amountG: 11, use: 'firstwort', timeMin: 60 }] });
  assert.match(firstWort.phases.find(p => p.id === 'first-wort')!.start, /11 g.*Saaz/);
  assert.throws(() => buildBrewTimeline({ ...recipe, batchL: NaN }));
  assert.throws(() => buildBrewTimeline({ ...recipe, hops: [{ amountG: 2, timeMin: 90 }] }));
  assert.throws(() => buildBrewTimeline({ ...recipe, mashProfile: [{ tempC: 67, durationMin: -3 }] }));
});

test('explicit mead and kombucha do not inherit a beer mash or boil', () => {
  for (const processKind of ['mead', 'kombucha'] as const) {
    const plan = buildBrewTimeline({ batchL: 10, processKind, fermentables: [], hops: [] });
    assert.ok(!plan.phases.some(p => p.id === 'hervor' || p.id.startsWith('macerado')));
    assert.ok(plan.warnings.some(w => w.includes('plan específico')));
  }
});

test('fermentation gate ignores calendar, reminders, old readings and mixed fermenters', () => {
  const plan = buildBrewTimeline({ ...recipe, hops: recipe.hops.slice(0, -1) });
  const events = [0, 24, 48].map(hours => ({ kind: 'measurement', at: new Date(Date.UTC(2026, 11, 1) + hours * 3_600_000).toISOString(), data: { sg: 1.01, fermenterId: 'A' } }));
  const batch = { status: 'fermenting', actual: { fermentationStartedDate: '2026-11-20' }, events };
  assert.equal(fermentationGuidance(batch, plan, new Date('2026-12-03T12:00:00Z')).gravity[0].stable, true);
  const afterHop = fermentationGuidance({ ...batch, events: [...events, { kind: 'addition', at: '2026-12-02T12:00:00Z', data: { use: 'dryhop' } } as never] }, plan, new Date('2026-12-03T12:00:00Z'));
  assert.equal(afterHop.gravity[0].stable, false);
  assert.equal(afterHop.packagingApproved, false);
  const mixed = fermentationGuidance({ ...batch, events: events.map((e, i) => ({ ...e, data: { ...e.data, fermenterId: i === 1 ? 'B' : 'A' } })) }, plan, new Date('2026-12-03T12:00:00Z'));
  assert.ok(mixed.gravity.every(g => !g.stable));
  assert.equal(fermentationGuidance(batch, plan, new Date('2026-12-20T12:00:00Z')).gravity[0].stable, false, 'old readings require fresh confirmation');
});

test('partial dry hops in one fermenter and duplicate varieties do not complete the whole batch plan', () => {
  const plan = buildBrewTimeline({ ...recipe, hops: [
    { name: 'Citra — supplier', amountG: 30, use: 'dryhop', contactDays: 3 },
    { name: 'Citra — supplier', amountG: 20, use: 'dryhop', contactDays: 3 },
  ] });
  const state = fermentationGuidance({ status: 'fermenting', events: [{ kind: 'addition', at: '2026-12-01T12:00:00Z', data: { name: 'Citra', amountG: 15, use: 'dryhop', fermenterId: 'A' } }] }, plan, new Date('2026-12-03T12:00:00Z'));
  assert.equal(state.dryHop.pending, true);
  assert.equal(state.dryHop.remaining[0].remainingG, 35);
  assert.ok(state.reminders.some(r => r.includes('35 g')));
});
