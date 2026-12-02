// Trinity draws these effects from the same recorded equipment state as the web renderer.
const HULL_EFFECTS = new Set(['sb', 'ar', 'hr', 'sh', 'ah', 'hi', 'ck']);
const REPAIR_EFFECTS = new Set(['rs', 'ra', 'rh']);
const REMOTE_EFFECTS = new Set([...REPAIR_EFFECTS, 'rc', 'rb', 'rt']);
const AREA_EFFECTS = /^(smart_|burst$|bubble$|mjd$)/;
export const SMARTBOMB_TRAVEL_SECONDS = 0.5;

export function smartbombImpactTime(record, frameIndex, source, target, module) {
  const frame = record.frames[frameIndex];
  const previous = record.frames[frameIndex - 1];
  const range = record.units[source]?.ew?.find(([index]) => index === module)?.[3] || 5000;
  const a = 3 * source, b = 3 * target;
  const need = Math.max(a, b) + 3;
  const pos = previous?.pos?.length >= need ? previous.pos : frame.pos;
  const distance = pos?.length >= need ? Math.hypot(pos[a] - pos[b], pos[a + 1] - pos[b + 1], pos[a + 2] - pos[b + 2]) : 0;
  return frame.t - record.dt + SMARTBOMB_TRAVEL_SECONDS * Math.min(1, distance / range);
}

function phaseAt(record, frameIndex, unit, module, previous) {
  if (previous?.frame === frameIndex) return previous;
  const { frames, dt } = record;
  const bit = 1 << module;
  if (previous?.frame === frameIndex - 1) {
    return {
      frame: frameIndex,
      start: previous.start,
      fire: frames[frameIndex].fire?.[unit] & bit ? frames[frameIndex].t - dt : previous.fire,
    };
  }
  let first = frameIndex;
  let fired;
  for (let index = frameIndex; frames[index]?.act?.[unit] & bit; index--) {
    first = index;
    if (fired === undefined && frames[index].fire?.[unit] & bit) fired = frames[index].t - dt;
  }
  return { frame: frameIndex, start: frames[first].t - dt, fire: fired };
}

function moduleRow(record, frameIndex, time, phases, kind, source, module, target, cycle, range) {
  const slot = record.units[source].rack?.[module];
  const key = `${source}:${module}`;
  const state = phaseAt(record, frameIndex, source, module, phases.get(key));
  phases.set(key, state);
  let start = state.start;
  if (kind !== 'ck') {
    if (state.fire !== undefined) start = state.fire;
    else if (cycle > 0) start += Math.floor(Math.max(0, time - start) / cycle) * cycle;
  }
  return [kind, String(source), module, target < 0 ? '' : String(target), slot?.type || 0,
    Math.max(0, time - start), cycle || 0, range || 0, slot?.ckv || '', start];
}

export function appendNativeModuleImpact(events, record, frame, source, target, shotKind, module) {
  const unit = record.units[source];
  let effect = unit?.ew?.find(([index]) => index === module);
  if (shotKind === 2 && module < 0) {
    // Older saved records omitted the module index. Keep the impact when the
    // previous cycle identifies the repairer and target unambiguously.
    const previous = record.frames[Math.max(0, Math.round(frame.t / record.dt) - 1)]?.rr || [];
    const matches = new Set();
    for (let i = 0; i < previous.length; i += 3) {
      if (previous[i] === source && previous[i + 1] === target) matches.add(previous[i + 2]);
    }
    const repairs = unit?.ew?.filter(([index, kind]) => matches.has(index) && REPAIR_EFFECTS.has(kind));
    if (repairs?.length === 1) [effect] = repairs;
  }
  const kind = effect?.[1];
  if (shotKind === 2 ? !REPAIR_EFFECTS.has(kind) : shotKind !== 3 || !kind?.startsWith('smart_')) return;
  const [slot, , , range] = effect;
  events.push(['moduleImpact', kind, String(source), String(target), unit.rack?.[slot]?.type || 0, range || 0]);
}

export function createNativeEquipmentFx() {
  let currentRecord, previousTime, previousState, previousOrigin;
  const phases = new Map();
  let sent = new WeakSet();

  function reset() {
    currentRecord = undefined;
    previousTime = undefined;
    previousState = undefined;
    previousOrigin = undefined;
    phases.clear();
    sent = new WeakSet();
  }

  function append(events, record, frame, time, origin, visible) {
    const discontinuity = currentRecord !== record || time < previousTime || time - previousTime >= 5;
    if (discontinuity) {
      reset();
      currentRecord = record;
      events.push(['equipmentFxReset']);
    }
    if (previousOrigin?.some((coordinate, axis) => coordinate !== origin[axis])) {
      events.push(['equipmentFxRebase', previousOrigin.map((coordinate, axis) => coordinate - origin[axis])]);
    }
    previousOrigin = [...origin];
    const frameIndex = Math.min(record.frames.length - 1, Math.max(0, Math.floor(time / record.dt)));
    const rows = [];
    const add = (kind, source, module, target, cycle, range) => {
      rows.push(moduleRow(record, frameIndex, time, phases, kind, source, module, target, cycle, range));
    };
    record.units.forEach((unit, source) => {
      const active = frame.act?.[source];
      if (!active) return;
      const shown = visible.has(source);
      const rack = unit.rack || [];
      for (let module = 0; module < rack.length && module < 32; module++) {
        const slot = rack[module];
        if (HULL_EFFECTS.has(slot.hfx) && (shown || slot.hfx === 'ck') && (active & (1 << module))) {
          add(slot.hfx, source, module, -1, slot.cycle, 0);
        }
      }
      if (!shown) return;
      const target = frame.tg?.[source];
      for (const [module, kind, cycle, range] of unit.ew || []) {
        if (!(active & (1 << module)) || REMOTE_EFFECTS.has(kind)) continue;
        if (AREA_EFFECTS.test(kind)) add(kind, source, module, -1, cycle, range);
        else if (visible.has(target)) add(kind, source, module, target, cycle, range);
      }
    });
    const remote = frame.rr || [];
    for (let i = 0; i + 2 < remote.length; i += 3) {
      const source = remote[i], target = remote[i + 1], module = remote[i + 2];
      if (!visible.has(source) || !visible.has(target)) continue;
      const effect = record.units[source]?.ew?.find(([index, kind]) => index === module && REMOTE_EFFECTS.has(kind));
      if (effect) add(effect[1], source, module, target, effect[2], effect[3]);
    }
    // The receiver keeps the current phase running. Send a snapshot on changes
    // to membership, target or phase, including the transition to zero effects.
    const state = JSON.stringify(rows.map(([kind, source, module, target, type, , cycle, range, variant, phase]) =>
      [kind, source, module, target, type, cycle, range, variant, phase]));
    if (state !== previousState) {
      events.push(['moduleFx', rows]);
      previousState = state;
    }

    const position = ([x, y, z]) => [x - origin[0], y - origin[1], z - origin[2]];
    if (time !== previousTime) {
      for (const effect of record.events || []) {
        if (sent.has(effect)) continue;
        if (effect.kind === 'mjd' && !discontinuity && effect.t >= previousTime && effect.t <= time) {
          events.push(['mjdFx', String(effect.unit), position(effect.from), position(effect.to)]);
        } else if ((effect.kind === 'field' || effect.kind === 'bubble') && effect.pos) {
          const deployed = effect.kind === 'bubble';
          const start = deployed ? effect.t : effect.at;
          const duration = deployed ? effect.life : Math.max(0, effect.end - effect.at);
          if (time < start || time > start + (deployed ? duration : Math.max(duration, 2))) continue;
          events.push(['fieldFx', deployed ? 'dictor' : effect.k, String(effect.unit), deployed ? '' : String(effect.to),
            position(effect.pos), effect.r, duration, time - start]);
        } else continue;
        sent.add(effect);
      }
      for (const weapon of record.dooms || []) {
        if (sent.has(weapon) || time < weapon.t0 || time > weapon.end) continue;
        const unit = record.units[weapon.f];
        const type = unit?.rack?.[unit.gm?.[weapon.k]]?.type || 0;
        events.push(['doomsdayFx', String(weapon.f), String(weapon.to), type,
          weapon.fire - weapon.t0, Math.max(0, weapon.end - weapon.fire), time - weapon.t0]);
        sent.add(weapon);
      }
    }
    previousTime = time;
  }

  return { append, reset };
}
