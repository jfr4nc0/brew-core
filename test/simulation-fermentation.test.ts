import test from 'node:test';
import assert from 'node:assert/strict';
import { YEASTS, pitchRate } from '../src/index.js';
import { simulateFermentation, type FermentationInput } from '../src/simulation/index.js';

const yeast = (id: string) => YEASTS.find((y) => y.id === id)!;
const us05 = yeast('us-05');
const w3470 = yeast('w-34-70');
const lona = yeast('lona');

const ale: FermentationInput = {
  og: 1.05,
  volumeL: 20,
  yeast: us05,
  pitchedBillionCells: pitchRate(1.05, 20, 0.75) * 1.1,
  tempScheduleC: [{ day: 0, tempC: 19 }],
  durationDays: 14,
};

test('US-05 OG 1.050 at 19 °C with proper pitch finishes at 1.008–1.014 within 10 days', () => {
  const r = simulateFermentation(ale);
  assert.ok(r.summary.fg >= 1.008 && r.summary.fg <= 1.014, `FG ${r.summary.fg}`);
  assert.ok(r.summary.daysToTerminal !== null && r.summary.daysToTerminal <= 10, `days ${r.summary.daysToTerminal}`);
  assert.equal(r.summary.underpitched, false);
  assert.equal(r.summary.stoppedEarly, false);
  assert.ok(r.summary.abv > 4.5 && r.summary.abv < 5.6);
  for (let i = 1; i < r.series.length; i++) {
    assert.ok(r.series[i].hour > r.series[i - 1].hour);
    assert.ok(r.series[i].sg <= r.series[i - 1].sg + 1e-9, 'gravity never rises');
  }
  for (const p of r.series) for (const v of Object.values(p)) assert.ok(Number.isFinite(v));
  assert.ok(r.series.at(-1)!.co2L > 0);
});

test('underpitched lager: warning and longer lag than a proper pitch', () => {
  const lager: FermentationInput = { ...ale, og: 1.048, yeast: w3470, tempScheduleC: [{ day: 0, tempC: 11 }, { day: 7, tempC: 17 }], durationDays: 21 };
  const proper = simulateFermentation({ ...lager, pitchedBillionCells: pitchRate(1.048, 20, 1.5) * 1.1 });
  const under = simulateFermentation({ ...lager, pitchedBillionCells: pitchRate(1.048, 20, 0.5) });
  assert.equal(proper.summary.underpitched, false);
  assert.equal(under.summary.underpitched, true);
  assert.ok(under.warnings.some((w) => /Subpitcheo/.test(w)));
  assert.ok(under.summary.lagHours > proper.summary.lagHours * 1.3, `${under.summary.lagHours} vs ${proper.summary.lagHours}`);
  assert.ok(proper.summary.diacetylRestDay !== undefined);
});

test('LoNa (maltose-negative) at OG 1.030 makes ≤ 1.0% ABV', () => {
  const r = simulateFermentation({ ...ale, og: 1.03, yeast: lona, pitchedBillionCells: 150, tempScheduleC: [{ day: 0, tempC: 20 }], durationDays: 10 });
  assert.ok(r.summary.abv <= 1.0 && r.summary.abv > 0.1, `ABV ${r.summary.abv}`);
});

test('stopAtAbv 0.5 with US-05 stops early at ≈ 0.5% ABV', () => {
  const r = simulateFermentation({ ...ale, stopAtAbv: 0.5 });
  assert.equal(r.summary.stoppedEarly, true);
  assert.ok(Math.abs(r.summary.abv - 0.5) <= 0.1, `ABV ${r.summary.abv}`);
  assert.ok(r.summary.stopHour !== undefined);
  assert.ok(r.events.some((e) => /Cortar fermentación/.test(e.label)));
});

test('warm fermentation raises ester and fusel risk', () => {
  const warm = simulateFermentation({ ...ale, tempScheduleC: [{ day: 0, tempC: 28 }] });
  const cool = simulateFermentation(ale);
  assert.equal(cool.summary.esterRisk, 'bajo');
  assert.notEqual(warm.summary.esterRisk, 'bajo');
  assert.notEqual(warm.summary.fuselRisk, 'bajo');
  assert.ok(warm.summary.daysToTerminal! < cool.summary.daysToTerminal!);
});

test('lower wort fermentability raises FG', () => {
  const dry = simulateFermentation({ ...ale, wortFermentabilityPct: 84 });
  const sweet = simulateFermentation({ ...ale, wortFermentabilityPct: 68 });
  assert.ok(sweet.summary.fg > dry.summary.fg + 0.004);
});
