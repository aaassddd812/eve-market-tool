import { ewList } from './sim-engine.js?v=v52';

const WRECK_SIZE = { frigate: 's', rookie: 's', shuttle: 's', capsule: 's', miningfrigate: 's',
  destroyer: 'm', cruiser: 'm', industrial: 'm', miningbarge: 'm' };

export function flightAssetPlan(battle, own, sky, site = null) {
  const units = battle.units.map((u) => ({ ship: u.r.row.ship, unit: u.t, me: u === own }));
  units.push(...(site?.units || []));
  const charges = new Set(), effects = new Set();
  for (const { unit } of units) {
    for (const module of unit.rack || []) {
      if (module.charge) charges.add(module.charge);
      if (module.hfx) effects.add(module.hfx);
    }
    for (const gun of unit.guns || []) {
      if (gun.charge) charges.add(gun.charge);
      if (gun.vorton) effects.add('vorton');
      if (gun.doomsday) effects.add('doomsday');
    }
    for (const [, kind] of ewList(unit)) if (kind) effects.add(kind);
  }
  const gates = site?.gates || [];
  if (gates.some((gate) => gate.kind === 'gate')) effects.add('warp');
  return {
    units, gates, skies: [...new Set([sky, ...(site?.skies || [])].filter(Boolean))],
    celestials: (battle.cel || []).slice(), environment: site?.environment || [],
    charges: [...charges].sort((a, b) => a - b), effects: [...effects].sort(),
  };
}

const scenePath = (sky) => /^ad\d{2}_[a-z]$/.test(sky)
  ? `res:/dx9/scene/abyssal/${sky}_cube.black`
  : /^[a-z0-9_]+$/.test(sky) ? `res:/dx9/scene/universe/${sky}_cube.red` : null;
const dna = (value) => value.replace(/\./g, ':');

export async function nativeFlightManifest(plan) {
  const { loadShipIndex, loadNativeShipIndex } = await import('./sim-ships.js?v=v21');
  const [web, native] = await Promise.all([loadShipIndex(), loadNativeShipIndex()]);
  const lookup = (section, key) => web?.[section]?.[key] ?? native?.[section]?.[key];
  const ships = [], added = new Set(), missing = new Set();
  const add = (spec) => {
    const key = JSON.stringify(spec);
    if (added.has(key)) return;
    added.add(key);
    ships.push({ id: `preflight-${ships.length}`, ...spec });
  };
  for (const { ship, unit, me } of plan.units) {
    const model = lookup('types', ship);
    if (!model?.m) { missing.add(ship); continue; }
    const tur = [];
    (unit.rack || []).forEach((module, index) => {
      if (module.slot !== 'high') return;
      const model = lookup('turrets', module.type);
      const slot = Number(String(module.key).split(':')[1]) + 1;
      if (model && Number.isInteger(slot) && slot > 0) tur.push([slot, model, index, module.type, module.charge || 0]);
    });
    add({ dna: dna(model.m), type: ship, r: unit.radius || 0, vmax: unit.vel || 0, ...(me ? { me: 1 } : {}), ...(tur.length ? { tur } : {}) });
    const wreck = lookup('wrecks', WRECK_SIZE[model.b] || 'l');
    if (wreck) add({ dna: dna(wreck), kind: 'wreck' });
    for (const drone of [...(unit.drones || []), ...(unit.fighters || [])]) {
      const target = lookup('types', drone.type);
      if (target?.m) add({ dna: dna(target.m), type: drone.type, kind: 'drone' });
    }
  }
  for (const gate of plan.gates) {
    const fallback = { 47685: 'tgg2.triglavianbase.triglavian', 47686: 'tgg1.triglavianbase.triglavian',
      12273: 'wgs01.genericmetal.generic', 17831: 'wgs01.genericmetal.generic' };
    const model = lookup('cel', gate.type) || fallback[gate.type];
    if (model) add({ dna: dna(model), type: gate.type, kind: 'gate', r: gate.radius || 5000 });
  }
  if (missing.size) throw new Error(`原生舰船目录缺少模型：${[...missing].map((id) => `#${id}`).join('、')}`);
  return { ships, scenes: plan.skies.map(scenePath).filter(Boolean), charges: plan.charges,
    effects: plan.effects, environment: plan.environment };
}
