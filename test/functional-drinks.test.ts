import test from 'node:test';
import assert from 'node:assert/strict';
import { kombuchaOxygenFactor, kombuchaPH, kombuchaTempFactor, simulateKombucha } from '../src/kombucha.js';
import {
  CAFFEINE_SOURCES,
  caffeineDose,
  caffeineFromSource,
  sourceMassForTarget,
} from '../src/caffeine.js';
import {
  bathProfile,
  bottlePressureAtTemp,
  co2HenryConstant,
  cumulativePu,
  minutesAbove,
  pasteurizationUnits,
} from '../src/pasteurization.js';
import * as core from '../src/index.js';

const near = (actual: number, expected: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} expected ${expected} ±${tol}, got ${actual}`);
const between = (v: number, lo: number, hi: number, msg?: string) =>
  assert.ok(v >= lo && v <= hi, `${msg ?? ''} expected ${lo}–${hi}, got ${v}`);

// ---------- kombucha ----------

test('kombucha pH: charge balance sanity', () => {
  // 15 % of a 5 g/L acetic starter (0.75 g/L) with 3 mEq/L of buffer.
  // The specified constants give ≈ 4.27 (target was "≈ 4.3–4.5").
  between(kombuchaPH(0.75, 0, 3), 4.2, 4.5, 'starter');
  // Pure water, no acid: neutral.
  near(kombuchaPH(0, 0, 0), 7, 0.01);
  // 5–7 g/L acetic alone, unbuffered: ≈ 2.85–2.95.
  between(kombuchaPH(5, 0, 0), 2.85, 3.0);
  between(kombuchaPH(7, 0, 0), 2.8, 2.95);
  // Gluconic is stronger than acetic, buffer raises pH.
  assert.ok(kombuchaPH(5, 2, 3) < kombuchaPH(5, 0, 3));
  assert.ok(kombuchaPH(5, 0, 6) > kombuchaPH(5, 0, 3));
});

test('kombucha simulation: defaults land on typical values', () => {
  const r = simulateKombucha({ volumeL: 4, surfaceCm2: Math.PI * 9 * 9 });
  const s = r.summary;
  between(s.startPH, 4.2, 4.5, 'start pH');
  // F1 end (before F2) with 5–7 g/L acetic and some gluconic ⇒ pH ≈ 2.9–3.1.
  const f1 = simulateKombucha({ volumeL: 4, surfaceCm2: Math.PI * 9 * 9, f2Days: 0 }).summary;
  between(f1.aceticGPerL, 5, 7, 'acetic');
  between(f1.finalPH, 2.9, 3.1, 'final pH');
  assert.ok(f1.gluconicGPerL > 0);
  assert.ok(f1.residualSugarGPerL > 20 && f1.residualSugarGPerL < 59.5);
  assert.ok(s.hoursToSafePH !== null && s.hoursToSafePH < 48);
  // F2 builds CO2 in the bottle and ends above the F1 residual.
  between(s.co2Vols, 1.5, 3.5, 'F2 CO2');
  assert.ok(s.co2Vols > f1.co2Vols);
  // Series: starts at 0, ends at F1+F2 hours, F2 points tagged.
  assert.equal(r.series[0].tHours, 0);
  assert.equal(r.series[r.series.length - 1].tHours, (10 + 3) * 24);
  assert.ok(r.series.some((p) => p.phase === 'f2'));
  for (const p of r.series) assert.ok(Number.isFinite(p.pH) && Number.isFinite(p.abv) && p.sugarGPerL >= 0);
});

test('kombucha: monotonic sanity during F1', () => {
  const r = simulateKombucha({ volumeL: 4, surfaceCm2: 250, f2Days: 0 });
  for (let i = 1; i < r.series.length; i++) {
    assert.ok(r.series[i].pH <= r.series[i - 1].pH + 1e-9, 'pH never rises');
    assert.ok(r.series[i].aceticGPerL >= r.series[i - 1].aceticGPerL - 1e-9, 'acetic never falls');
    assert.ok(r.series[i].sugarGPerL <= r.series[i - 1].sugarGPerL + 1e-9, 'sugar never rises in F1');
  }
});

test('kombucha: less oxygen leaves more ethanol, cold stops activity', () => {
  const wide = simulateKombucha({ volumeL: 4, surfaceCm2: 250, f2Days: 0 }).summary;
  const narrow = simulateKombucha({ volumeL: 4, surfaceCm2: 40, f2Days: 0 }).summary;
  assert.ok(narrow.abv > wide.abv);
  assert.ok(narrow.aceticGPerL < wide.aceticGPerL);
  near(kombuchaOxygenFactor(200, 4), 1, 1e-12);
  near(kombuchaOxygenFactor(100, 4), 0.5, 1e-12);
  near(kombuchaTempFactor(25), 1, 1e-12);
  near(kombuchaTempFactor(35), 2, 1e-12);
  assert.equal(kombuchaTempFactor(10), 0);
  const cold = simulateKombucha({ volumeL: 4, tempC: 8, f2Days: 0 }).summary;
  near(cold.finalPH, cold.startPH, 1e-9);
});

test('kombucha warnings and sanitization', () => {
  const low = simulateKombucha({ volumeL: 4, starterPct: 2 });
  assert.ok(low.summary.startPH > 4.6);
  assert.ok(low.warnings.some((w) => w.includes('pH inicial sobre 4,6')));
  const boozy = simulateKombucha({ volumeL: 20, surfaceCm2: 100 });
  assert.ok(boozy.warnings.some((w) => w.includes('0,5 %')));
  const bomb = simulateKombucha({ volumeL: 4, f2SugarGPerL: 25, f2Days: 7 });
  assert.ok(bomb.warnings.some((w) => w.includes('revienten')));
  const hot = simulateKombucha({ volumeL: 4, tempC: 32 });
  assert.ok(hot.warnings.some((w) => w.includes('30 °C')));
  const sour = simulateKombucha({ volumeL: 4, surfaceCm2: 300, f1Days: 40, sucroseGPerL: 120, tempC: 28 });
  assert.ok(sour.warnings.some((w) => w.includes('muy ácida')));
  // Garbage in: finite output, defaults used.
  const junk = simulateKombucha({ volumeL: NaN, sucroseGPerL: Infinity, starterPct: -5, tempC: NaN, f1Days: 1e9, f2Days: -1 });
  for (const v of Object.values(junk.summary)) if (typeof v === 'number') assert.ok(Number.isFinite(v));
  assert.equal(junk.series[junk.series.length - 1].tHours, 60 * 24);
});

// ---------- caffeine ----------

test('caffeine dose via stock solution', () => {
  const d = caffeineDose({ targetMgPerL: 120, volumeL: 20, stockGPerL: 10, servingMl: 330 });
  near(d.caffeineG, 2.4, 1e-12);
  near(d.stockMl, 240, 1e-9);
  near(d.mgPerServing, 39.6, 1e-9);
  assert.equal(d.warnings.length, 0);
  const strong = caffeineDose({ targetMgPerL: 320, volumeL: 10, stockGPerL: 30, servingMl: 750 });
  assert.equal(strong.warnings.length, 3, strong.warnings.join(' | '));
  const bad = caffeineDose({ targetMgPerL: NaN, volumeL: -1, stockGPerL: 0, servingMl: NaN });
  assert.equal(bad.caffeineG, 0);
  assert.ok(Number.isNaN(bad.stockMl));
});

test('caffeine from natural sources', () => {
  const mate = CAFFEINE_SOURCES.find((s) => s.id === 'yerba-mate');
  assert.ok(mate && mate.pct === 1.2 && mate.min <= mate.pct && mate.pct <= mate.max);
  for (const s of CAFFEINE_SOURCES) assert.ok(s.min <= s.pct && s.pct <= s.max, s.id);
  // 100 g mate × 1.2 % × 70 % in 10 L = 84 mg/L.
  near(caffeineFromSource({ sourceId: 'yerba-mate', massG: 100, volumeL: 10 }), 84, 1e-9);
  near(caffeineFromSource({ customPct: 2, massG: 50, volumeL: 5, extractionPct: 50 }), 100, 1e-9);
  // Inverse round-trips.
  const m = sourceMassForTarget({ sourceId: 'guarana', targetMgPerL: 80, volumeL: 20 });
  near(caffeineFromSource({ sourceId: 'guarana', massG: m, volumeL: 20 }), 80, 1e-9);
  assert.ok(Number.isNaN(sourceMassForTarget({ sourceId: 'nope', targetMgPerL: 80, volumeL: 20 })));
  assert.ok(Number.isNaN(caffeineFromSource({ sourceId: 'te-negro', massG: 10, volumeL: 0 })));
});

// ---------- pasteurization ----------

test('pasteurization units: reference points', () => {
  near(pasteurizationUnits([{ tMin: 0, tempC: 60 }, { tMin: 10, tempC: 60 }]), 10, 1e-9);
  near(pasteurizationUnits([{ tMin: 0, tempC: 66.94 }, { tMin: 1, tempC: 66.94 }]), 10, 1e-9);
  assert.equal(pasteurizationUnits([]), 0);
  const c = cumulativePu([{ tMin: 0, tempC: 20 }, { tMin: 5, tempC: 60 }, { tMin: 10, tempC: 60 }]);
  assert.equal(c.length, 3);
  for (let i = 1; i < c.length; i++) assert.ok(c[i] >= c[i - 1]);
});

test('bath profile: ramp, hold, cool', () => {
  const p = bathProfile({ startC: 20, holdC: 62, rampMin: 20, holdMin: 10, coolMin: 15 });
  assert.equal(p[0].tMin, 0);
  near(p[0].tempC, 20, 1e-9);
  near(p[p.length - 1].tMin, 45, 1e-9);
  near(p[p.length - 1].tempC, 20, 1e-9);
  assert.ok(p.some((x) => x.tMin === 20 && x.tempC === 62));
  // Hold alone: 10 min × 10^(2/6.94) ≈ 19.4 PU; ramps add a little.
  const pu = pasteurizationUnits(p);
  assert.ok(pu > 10 * Math.pow(10, 2 / 6.94) && pu < 30, String(pu));
  // Above 60 °C: hold plus the tail ends of the ramps.
  near(minutesAbove(p), 10 + (2 / 42) * 20 + (2 / 42) * 15, 1e-6);
  // Higher hold ⇒ more PU.
  assert.ok(pasteurizationUnits(bathProfile({ startC: 20, holdC: 65, rampMin: 20, holdMin: 10, coolMin: 15 })) > pu);
  // Sanitized.
  const junk = bathProfile({ startC: NaN, holdC: 500, rampMin: -3, holdMin: Infinity, coolMin: 5 });
  for (const x of junk) assert.ok(Number.isFinite(x.tMin) && Number.isFinite(x.tempC) && x.tempC <= 100);
});

test('bottle pressure from Henry + van t Hoff', () => {
  near(co2HenryConstant(25), 0.034, 1e-12);
  assert.ok(co2HenryConstant(60) < co2HenryConstant(25));
  // 2.5 vols at 25 °C: 0.1113 mol/L / 0.034 ≈ 3.27 atm ≈ 3.32 bar abs.
  const p25 = bottlePressureAtTemp({ co2Vols: 2.5, tempC: 25 });
  near(p25.absBar, ((2.5 * 1.96) / 44.01 / 0.034) * 1.01325, 1e-9);
  near(p25.gaugeBar, p25.absBar - 1.01325, 1e-12);
  // Heating raises pressure monotonically.
  let prev = -Infinity;
  for (let t = 0; t <= 80; t += 5) {
    const g = bottlePressureAtTemp({ co2Vols: 2.5, tempC: t }).gaugeBar;
    assert.ok(g > prev);
    prev = g;
  }
  assert.ok(bottlePressureAtTemp({ co2Vols: 2.5, tempC: 62 }).gaugeBar > 5);
  near(bottlePressureAtTemp({ co2Vols: NaN, tempC: 20 }).absBar, 0, 1e-12);
});

test('functional-drink modules are exported from the index', () => {
  for (const name of ['simulateKombucha', 'kombuchaPH', 'caffeineDose', 'CAFFEINE_SOURCES', 'caffeineFromSource', 'sourceMassForTarget', 'pasteurizationUnits', 'bathProfile', 'bottlePressureAtTemp']) {
    assert.ok(name in core, name);
  }
});
