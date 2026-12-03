/** Recipe-driven instructions, not evidence that an operation or measurement happened.
 * Hop-creep gate: Lallemand, Jessica Young interview (2026), daily gravity after dry hopping:
 * https://www.lallemandbrewing.com/en/africa/resources/whats-new/how-to-fix-hop-creep-with-jessica-young/
 */
export type AssistantRecipe = {
  name?: string; batchL: number; boilMin?: number; processKind?: 'beer' | 'mead' | 'kombucha';
  fermentables: { name?: string; amountKg: number; mashed?: boolean; kind?: string; additionBoilMinuteElapsed?: number }[];
  hops: { name?: string; amountG: number; use?: string; timeMin?: number; whirlpoolTempC?: number; contactDays?: number }[];
  mashProfile?: unknown; mashSteps?: unknown; notes?: string;
  fermentationTempC?: number; pitchTempC?: number;
};
export type TimelineStep = { atMin: number; text: string; warn?: string; ack?: boolean };
export type TimelinePhase = { id: string; gate: string; start: string; durationMin: number; startAck?: boolean; steps: TimelineStep[]; warnEnd?: string };
export type BrewTimeline = {
  schemaVersion: 1; title: string; context: string; warnings: string[];
  phases: TimelinePhase[];
  aftercare: { dryHop: { name: string; amountG: number; contactDays: number | null }[]; instructions: string[] };
};
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const label = (v: string | undefined, fallback: string) => (v?.trim() || fallback).slice(0, 160);
const number = (v: unknown, min: number, max: number, field: string): number => {
  if (!finite(v) || v < min || v > max) throw new Error(`Invalid ${field}`);
  return v;
};

/** Supports grain/extract beer and explicitly selected mead/kombucha processes.
 * Unknown water volumes, pitch temperatures and actual readings are never invented.
 * When a mash schedule is absent, the proposed rest is explicitly gated for review.
 */
export function buildBrewTimeline(recipe: AssistantRecipe): BrewTimeline {
  number(recipe.batchL, 0.01, 100_000, 'batchL');
  if (!Array.isArray(recipe.fermentables) || recipe.fermentables.length > 100 || !Array.isArray(recipe.hops) || recipe.hops.length > 100) throw new Error('Invalid ingredients');
  for (const f of recipe.fermentables) number(f.amountKg, 0, 100_000, 'amountKg');
  for (const h of recipe.hops) {
    number(h.amountG, 0, 10_000_000, 'amountG');
    if (!['boil', 'firstwort', 'whirlpool', 'dryhop'].includes(h.use ?? 'boil')) throw new Error('Unsupported hop use');
    if (h.timeMin !== undefined) number(h.timeMin, 0, h.use === 'dryhop' ? 43_200 : 600, 'hop timeMin');
    if (h.whirlpoolTempC !== undefined) number(h.whirlpoolTempC, 0, 100, 'whirlpoolTempC');
    if (h.contactDays !== undefined) number(h.contactDays, 0.1, 30, 'contactDays');
  }
  if (recipe.processKind && !['beer', 'mead', 'kombucha'].includes(recipe.processKind)) throw new Error('Unsupported processKind');
  for (const t of [recipe.pitchTempC, recipe.fermentationTempC]) if (t !== undefined) number(t, 0, 45, 'temperature');
  const warnings = ['Plan de trabajo: las cantidades son planificadas; confirmá equipo, capacidad, agua y temperaturas antes de comenzar.'];
  const phases: TimelinePhase[] = [];
  const add = (id: string, gate: string, start: string, durationMin = 0, steps: TimelineStep[] = []) => {
    phases.push({ id, gate, start, durationMin, startAck: true, steps: steps.sort((a, b) => a.atMin - b.atMin) });
  };
  const dryHop = recipe.hops.filter(h => h.use === 'dryhop' && h.amountG > 0).map(h => ({ name: label(h.name, 'Lúpulo sin nombre'), amountG: h.amountG, contactDays: h.contactDays ?? null }));
  if (dryHop.some(h => !h.contactDays)) warnings.push('Confirmá los días de contacto del dry hop: timeMin no se interpreta como días.');
  const names = recipe.fermentables.map(f => `${f.amountKg} kg ${label(f.name, 'fermentable sin nombre')}`).join('; ');
  add('preparacion', 'Revisá este plan, pesá los ingredientes y verificá limpieza, sanitización y capacidad. Decí listo para confirmar.', `Objetivo de receta: ${recipe.batchL} L. Fermentables: ${names || 'sin especificar'}. Confirmá el agua necesaria según tu equipo; no confundas volumen final con agua total.`);
  const kind = recipe.processKind ?? 'beer';
  if (kind === 'beer') {
    const boilMin = number(recipe.boilMin ?? 60, 0, 600, 'boilMin');
    if (recipe.boilMin === undefined) warnings.push('Hervor propuesto de 60 min: confirmar antes de iniciar.');
    const grains = recipe.fermentables.filter(f => f.mashed === true || (f.mashed === undefined && f.kind !== 'sugar' && f.kind !== 'extract'));
    if (grains.length) {
      const raw = recipe.mashSteps ?? recipe.mashProfile;
      const rests: { temp: number; minutes: number; name: string }[] = [];
      if (raw !== undefined && !Array.isArray(raw)) throw new Error('Invalid mash profile');
      for (const item of (Array.isArray(raw) ? raw : [])) {
        if (!item || typeof item !== 'object') throw new Error('Invalid mash rest');
        const r = item as Record<string, unknown>;
        // A sparge entry is a transfer target, not a timed mash rest.
        const minutes = r.durationMin ?? r.duration_min ?? r.duration_minutes;
        if (minutes === undefined) { warnings.push('Una etapa sin duración queda para revisión manual: no se convirtió en descanso.'); continue; }
        rests.push({ temp: number(r.tempC ?? r.temperature_c, 20, 100, 'mash temperature'), minutes: number(minutes, 0, 600, 'mash duration'), name: label(typeof (r.name ?? r.step) === 'string' ? String(r.name ?? r.step) : undefined, 'Descanso') });
      }
      if (rests.length > 20) throw new Error('Too many mash rests');
      if (!rests.length) {
        rests.push({ temp: 66, minutes: 60, name: 'Descanso propuesto' });
        warnings.push('No hay perfil de macerado: se propone 66 °C / 60 min; revisar y aceptar explícitamente.');
      }
      rests.forEach((r, i) => add(`macerado-${i + 1}`, `Plan: ${r.name}, ${r.temp} °C durante ${r.minutes} min. Alcanzá y medí la temperatura del macerado; decí listo si aceptás este descanso.`, `Mantener ${r.temp} °C por ${r.minutes} min. Registrar temperatura real. Medir pH en muestra enfriada.`, r.minutes));
      const first = recipe.hops.filter(h => h.use === 'firstwort');
      add('filtrado', 'Terminá el macerado, recirculá y separá el grano según tu equipo. Confirmá volumen y densidad prehervor.', `Registrar volumen y densidad reales.${first.map(h => ` First wort: ${h.amountG} g de ${label(h.name, 'lúpulo')}.`).join('')}`);
    }
    if (!grains.length) {
      const first = recipe.hops.filter(h => h.use === 'firstwort');
      if (first.length) add('first-wort', 'Prepará la base de mosto antes del hervor y confirmá el volumen.', first.map(h => `First wort: agregar ${h.amountG} g de ${label(h.name, 'lúpulo')} antes de iniciar el reloj de hervor.`).join(' '));
    }
    const steps: TimelineStep[] = [];
    for (const f of recipe.fermentables.filter(f => f.kind === 'sugar' || f.kind === 'extract')) {
      const at = number(f.additionBoilMinuteElapsed ?? 0, 0, boilMin, 'fermentable addition');
      steps.push({ atMin: at, text: `Agregar ${f.amountKg} kg de ${label(f.name, 'fermentable')}; disolver y evitar que se pegue.`, ack: true });
    }
    for (const h of recipe.hops.filter(h => !h.use || h.use === 'boil')) {
      const remaining = number(h.timeMin ?? 0, 0, boilMin, 'boil hop time');
      steps.push({ atMin: boilMin - remaining, text: `Agregar ${h.amountG} g de ${label(h.name, 'lúpulo')}; quedan ${remaining} min de hervor.`, warn: `Prepará ${h.amountG} g de ${label(h.name, 'lúpulo')}.`, ack: true });
    }
    if (boilMin > 0) add('hervor', `Hervor planificado: ${boilMin} min. Confirmá volumen seguro y que comenzó el hervor; decí listo.`, 'Arranca el reloj de hervor. Vigilar espuma y registrar adiciones.', boilMin, steps);
    else if (steps.length) add('adiciones-sin-hervor', 'Receta sin hervor: revisá sanitización y adiciones antes de confirmar.', steps.map(s => s.text).join(' '));
    const stands = new Map<string, typeof recipe.hops>();
    for (const h of recipe.hops.filter(h => h.use === 'whirlpool')) {
      const key = `${h.whirlpoolTempC}:${h.timeMin}`;
      stands.set(key, [...(stands.get(key) ?? []), h]);
    }
    [...stands.values()].forEach((hops, i) => {
      const h = hops[0];
      const temp = h.whirlpoolTempC;
      if (temp === undefined) warnings.push(`Falta temperatura del whirlpool ${i + 1}: confirmar antes de agregar lúpulo.`);
      if (h.timeMin === undefined) warnings.push(`Falta tiempo del whirlpool ${i + 1}: no se programó contacto automático.`);
      add(`whirlpool-${i + 1}`, `Enfriar hasta ${temp === undefined ? 'la temperatura definida por el cervecero' : `${temp} °C`}. Confirmá temperatura real antes de agregar.`, `Agregar ${hops.map(x => `${x.amountG} g de ${label(x.name, 'lúpulo')}`).join(' + ')}. Contacto ${h.timeMin === undefined ? 'a confirmar' : `${h.timeMin} min`}.`, h.timeMin ?? 0);
    });
    add('inoculacion', 'Enfriá a la temperatura de inoculación apropiada para tu levadura. Medí volumen, densidad original y temperatura; sanitizá antes de transferir.', `Transferí y registrá los litros reales. Inoculá la levadura de la receta a ${recipe.pitchTempC === undefined ? 'la temperatura confirmada para la cepa' : `${recipe.pitchTempC} °C`}. No asumir que se realizó hasta confirmarlo.`);
  } else {
    add('preparar-base', 'Confirmá el proceso y las cantidades de agua e ingredientes de tu receta; no se infieren de un estilo de cerveza.', kind === 'mead' ? 'Disolver miel y nutrientes definidos en la receta. Medir densidad y temperatura antes de inocular.' : 'Preparar la infusión y el azúcar definidos en la receta. Enfriar antes de añadir el cultivo; medir pH inicial.');
    add('inoculacion', 'Confirmá temperatura y dosis de cultivo o levadura de la receta.', 'Inocular solo cuando las condiciones de la receta estén verificadas. Registrar pH, densidad, volumen y temperatura que efectivamente se midieron.');
    warnings.push('Los nutrientes de hidromiel y la acidez/estabilidad de kombucha requieren un plan específico; no se generan dosis ni un permiso de envasado.');
  }
  const instructions = [
    'Confirmar temperaturas y evolución con mediciones; el calendario y el airlock no confirman fin de fermentación.',
    ...dryHop.map(h => `Dry hop pendiente: ${h.amountG} g ${h.name}; contacto ${h.contactDays === null ? 'a confirmar' : `${h.contactDays} días`}. Cantidad total del lote: repartir por volumen real de cada fermentador.`),
    'Después del dry hop medir densidad diariamente. Puede reactivar fermentación (hop creep). No envasar si sigue bajando; validar estabilidad de cada fermentador.',
    'Recalcular priming con volumen real y temperatura: no reutilizar una dosis fija de otra tanda.',
  ];
  return { schemaVersion: 1, title: label(recipe.name, 'Receta'), context: JSON.stringify({ recipe, warnings, instructions }), warnings, phases, aftercare: { dryHop, instructions } };
}

export type AssistantBatch = {
  status: string; brewedAt?: string | null; actual?: Record<string, unknown>;
  events: { kind: string; at: string; data: Record<string, unknown> }[];
};

/** Read-only assessment. An emitted reminder is never recorded as an actual addition. */
export function fermentationGuidance(batch: AssistantBatch, timeline: BrewTimeline, now = new Date()) {
  const parsedStart = batch.actual?.fermentationStartedDate ?? batch.brewedAt;
  const started = typeof parsedStart === 'string' ? Date.parse(parsedStart) : NaN;
  const additions = batch.events.filter(e => e.kind === 'addition' && e.data.use === 'dryhop' && Number.isFinite(Date.parse(e.at)) && Date.parse(e.at) <= now.getTime());
  const hopKey = (name: string) => name.trim().toLocaleLowerCase().split(/\s[—–-]\s/)[0];
  const plannedHops = new Map<string, { name: string; amountG: number }>();
  for (const h of timeline.aftercare.dryHop) {
    const key = hopKey(h.name);
    plannedHops.set(key, { name: h.name, amountG: h.amountG + (plannedHops.get(key)?.amountG ?? 0) });
  }
  const remaining = [...plannedHops.values()].map(h => {
    const recordedG = additions.filter(e => typeof e.data.name === 'string' && hopKey(e.data.name) === hopKey(h.name)).reduce((sum, e) => sum + (finite(e.data.amountG) && e.data.amountG > 0 ? e.data.amountG : 0), 0);
    return { name: h.name, plannedG: h.amountG, recordedG, remainingG: Math.max(0, h.amountG - recordedG) };
  });
  const lastDryHopAt = additions.length ? Math.max(...additions.map(e => Date.parse(e.at))) : null;
  const groups = new Map<string, { at: number; sg: number }[]>();
  for (const e of batch.events) {
    const at = Date.parse(e.at);
    if (e.kind !== 'measurement' || !finite(e.data.sg) || !Number.isFinite(at) || at > now.getTime() || (lastDryHopAt !== null && at < lastDryHopAt)) continue;
    const id = typeof e.data.fermenterId === 'string' ? e.data.fermenterId : 'sin-identificar';
    groups.set(id, [...(groups.get(id) ?? []), { at, sg: e.data.sg }]);
  }
  const gravity = [...groups].map(([fermenterId, values]) => {
    const recent = values.sort((a, b) => a.at - b.at).slice(-3);
    const spanHours = recent.length > 1 ? (recent.at(-1)!.at - recent[0].at) / 3_600_000 : 0;
    const lastReadingAgeHours = recent.length ? (now.getTime() - recent.at(-1)!.at) / 3_600_000 : null;
    const stable = recent.length === 3 && spanHours >= 48 && lastReadingAgeHours !== null && lastReadingAgeHours <= 36 && recent[1].at - recent[0].at >= 20 * 3_600_000 && recent[2].at - recent[1].at >= 20 * 3_600_000 && Math.max(...recent.map(x => x.sg)) - Math.min(...recent.map(x => x.sg)) < 0.0005;
    return { fermenterId, readings: recent.length, spanHours, lastReadingAgeHours, lastSg: recent.at(-1)?.sg, stable };
  });
  return {
    status: batch.status, daysSinceStart: Number.isFinite(started) ? Math.max(0, Math.floor((now.getTime() - started) / 86_400_000)) : null,
    dryHop: { planned: timeline.aftercare.dryHop, recordedAdditions: additions.length, remaining, pending: remaining.some(h => h.remainingG > 0) },
    gravity, packagingApproved: false,
    reminders: [...timeline.aftercare.instructions.filter(s => !s.startsWith('Dry hop pendiente:')), ...remaining.filter(h => h.remainingG > 0).map(h => `Dry hop pendiente de confirmar: ${h.remainingG} g ${h.name} en total. Verificar el reparto y lo ya realizado antes de agregar.`), 'La estabilidad es un criterio parcial: esta herramienta no libera producto ni certifica seguridad. Registrar cada fermentador por separado.'],
  };
}
