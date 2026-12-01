import type { ActiveOrder, Burn, FlightEvent, FlightFrame, FlightResult, PortId, Voyage } from '../../../shared/document';
import { add, length, scale, sub, vec } from '../../../shared/geometry';
import type { Vec } from '../../../shared/geometry';
import { fuelFor } from '../../maneuvers/lib/burns';
import { canDock } from '../../maneuvers/lib/capture';
import { STEP } from '../../maneuvers/model/constants';
import { portState } from '../../orbits/lib/ephemeris';
import { port as portOf } from '../../orbits/model/ports';
import type { BillContext, ComputedLeg, LegParams, RouteEvaluation, RouteMode } from '../model/types';

const ARRIVAL_TAIL = 12;
const EPS = 1e-7;

const PORT_NAMES: Record<PortId, string> = {
  dawn: portOf('dawn').name,
  jade: portOf('jade').name,
  ember: portOf('ember').name,
  relay: portOf('relay').name,
};

const portName = (id: PortId) => PORT_NAMES[id] ?? id;

/** 与 maneuvers/lib/burns.makeBurns 同一套点火几何，但使用绝对起航时刻。 */
export function makeLegBurns(
  origin: PortId,
  target: PortId,
  depart: number,
  coast: number,
  correction: Vec = vec(0, 0),
  guidedBrake = true,
): Burn[] {
  const approach = depart + coast;
  const source = portState(origin, depart);
  const destination = portState(target, approach);
  const transfer = add(scale(sub(destination.position, source.position), 1 / coast), correction);
  const initial: Burn = { time: depart, delta: sub(transfer, source.velocity), label: '转移点火' };
  if (!guidedBrake) return [initial];
  return [initial, { time: approach, delta: sub(destination.velocity, transfer), label: '交会制动' }];
}

const legBurnFuel = (burns: readonly Burn[], mass: number) =>
  burns.reduce((sum, burn) => sum + fuelFor(burn, mass), 0);

export const contextMass = (ctx: BillContext, loadMass: number) => ctx.hullMass + loadMass;

export function parcelsLoadMass(parcels: readonly { mass: number }[]) {
  return parcels.reduce((sum, item) => sum + item.mass, 0);
}

interface TimelineLeg {
  params: LegParams;
  clockStart: number;
  depart: number;
  arrival: number;
  burns: Burn[];
  costs: number[];
  fuel: number;
}

/** 把一种方案展开成带绝对时刻的航段时间线（不生成帧）。 */
function buildTimeline(
  ctx: BillContext,
  mass: number,
  mode: RouteMode,
  legs: LegParams[],
): { timeline: TimelineLeg[]; finalArrival: number; deadlineOk: boolean } {
  const timeline: TimelineLeg[] = [];
  let clockStart = ctx.baseTime;
  const count = mode === 'direct' ? 1 : 2;
  for (let index = 0; index < count; index += 1) {
    const params = legs[index] ?? { wait: 0, coast: 24, correction: vec(0, 0), guidedBrake: true };
    const origin: PortId = index === 0 ? ctx.origin : ctx.refuelPort;
    const target: PortId = index === count - 1 ? ctx.target : ctx.refuelPort;
    const depart = clockStart + params.wait;
    const arrival = depart + params.coast;
    const burns = makeLegBurns(origin, target, depart, params.coast, params.correction, params.guidedBrake);
    const costs = burns.map(burn => fuelFor(burn, mass));
    timeline.push({ params, clockStart, depart, arrival, burns, costs, fuel: costs.reduce((a, b) => a + b, 0) });
    // 中途在加油点停靠 dwell 后，才开始下一航段的时钟
    clockStart = arrival + (index < count - 1 ? ctx.stopDwell : 0);
  }
  const finalArrival = timeline.at(-1)!.arrival;
  return { timeline, finalArrival, deadlineOk: finalArrival <= ctx.deadline + EPS };
}

interface Score {
  legs: LegParams[];
  fuel: number;
  feasible: boolean;
  reason?: string;
  timeline: TimelineLeg[];
  arrival: number;
}

function scoreSchedule(ctx: BillContext, mass: number, mode: RouteMode, legs: LegParams[]): Score {
  const { timeline, finalArrival, deadlineOk } = buildTimeline(ctx, mass, mode, legs);
  if (!deadlineOk) return { legs, fuel: Infinity, feasible: false, reason: '超出订单承诺时限', timeline, arrival: finalArrival };
  for (const leg of timeline) {
    // 每个航段起航前油箱加满（首段为出发满载，后续段为加油点补给）
    if (leg.fuel > ctx.capacity + 1e-6) {
      return { legs, fuel: timeline.reduce((s, l) => s + l.fuel, 0), feasible: false,
        reason: `航段耗油 ${leg.fuel.toFixed(1)} u 超过油箱容量 ${ctx.capacity} u`, timeline, arrival: finalArrival };
    }
  }
  const fuel = timeline.reduce((sum, leg) => sum + leg.fuel, 0);
  return { legs, fuel, feasible: true, timeline, arrival: finalArrival };
}

const zeroCorrection = (): Vec => vec(0, 0);
const legParams = (wait: number, coast: number): LegParams => ({ wait, coast, correction: zeroCorrection(), guidedBrake: true });

/** 直达方案网格寻优：可重选出发时机（wait）与转移时长，承诺截止时刻不变。 */
export function searchDirect(ctx: BillContext, mass: number): Score {
  let best: Score | null = null;
  let bestRaw: Score | null = null;
  for (let wait = 0; wait <= 40; wait += 1) {
    for (let coast = 12; coast <= 98; coast += 1) {
      if (ctx.baseTime + wait + coast > ctx.deadline + EPS) continue;
      const candidate = scoreSchedule(ctx, mass, 'direct', [legParams(wait, coast)]);
      if (!bestRaw || candidate.fuel < bestRaw.fuel) bestRaw = candidate;
      if (candidate.feasible && (!best || candidate.fuel < best.fuel)) best = candidate;
    }
  }
  // 即使没有容量可行解，也返回油耗最低的方案用于举证“直达不可行”
  return best ?? bestRaw!;
}

/** 经加油点方案网格寻优：两段转移，中间停靠补给（各段独立受油箱容量约束）。 */
export function searchRefuel(ctx: BillContext, mass: number): Score {
  const coarse: Score[] = [];
  for (let w1 = 0; w1 <= 24; w1 += 2) {
    for (let c1 = 14; c1 <= 88; c1 += 2) {
      for (let w2 = 0; w2 <= 24; w2 += 2) {
        for (let c2 = 14; c2 <= 96; c2 += 2) {
          const candidate = scoreSchedule(ctx, mass, 'refuel', [legParams(w1, c1), legParams(w2, c2)]);
          if (Number.isFinite(candidate.fuel)) coarse.push(candidate);
        }
      }
    }
  }
  const feasibleCoarse = coarse.filter(item => item.feasible).sort((a, b) => a.fuel - b.fuel);
  const seed = feasibleCoarse[0] ?? coarse.sort((a, b) => a.fuel - b.fuel)[0];
  if (!seed) return scoreSchedule(ctx, mass, 'refuel', [legParams(0, 24), legParams(0, 24)]);

  // 粗解附近做一步细网格抛光
  const base = seed.legs;
  let best = seed;
  for (const dw1 of [-2, -1, 0, 1, 2]) for (const dc1 of [-2, -1, 0, 1, 2])
    for (const dw2 of [-2, -1, 0, 1, 2]) for (const dc2 of [-2, -1, 0, 1, 2]) {
      const w1 = clampRound(base[0].wait + dw1, 0, 40);
      const c1 = clampRound(base[0].coast + dc1, 12, 98);
      const w2 = clampRound(base[1].wait + dw2, 0, 40);
      const c2 = clampRound(base[1].coast + dc2, 12, 98);
      const candidate = scoreSchedule(ctx, mass, 'refuel', [legParams(w1, c1), legParams(w2, c2)]);
      if (candidate.feasible && candidate.fuel < best.fuel) best = candidate;
    }
  return best;
}

const clampRound = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));

/** 任意组合的最优可行航程：直达与经加油点中取油耗最低的可行方案。 */
export function bestCoalitionRoute(ctx: BillContext, loadMass: number): RouteEvaluation {
  const mass = contextMass(ctx, loadMass);
  const direct = searchDirect(ctx, mass);
  const refuel = searchRefuel(ctx, mass);
  const candidates = [direct, refuel].filter(score => score.feasible);
  const winner = candidates.sort((a, b) => a.fuel - b.fuel)[0];
  if (winner) return evaluateScore(ctx, mass, winner, 'coalition');
  // 全部不可行：返回油耗最低的方案并标记不可行
  const fallback = [direct, refuel].sort((a, b) => a.fuel - b.fuel)[0];
  return evaluateScore(ctx, mass, fallback, 'coalition');
}

/** 用显式方案试算对照航程（交互控件使用）。 */
export function evaluatePlan(
  ctx: BillContext,
  loadMass: number,
  mode: RouteMode,
  legs: LegParams[],
  options: { id?: number; title?: string; extraBurns?: Burn[] } = {},
): RouteEvaluation {
  const mass = contextMass(ctx, loadMass);
  const score = scoreSchedule(ctx, mass, mode, legs);
  return evaluateScore(ctx, mass, score, options.id ?? 900, options.title, options.extraBurns);
}

function evaluateScore(
  ctx: BillContext,
  mass: number,
  score: Score,
  id: number | 'coalition',
  title?: string,
  extraBurns?: Burn[],
): RouteEvaluation {
  const numericId = typeof id === 'number' ? id : 900;
  const simulated = simulateTimeline(ctx, mass, score, extraBurns);
  const mode: RouteMode = score.timeline.length === 1 ? 'direct' : 'refuel';
  const tankChecks = score.timeline.map((leg, index) => ({
    leg: index,
    startFuel: ctx.capacity,
    burnFuel: leg.fuel,
    endFuel: Math.max(0, ctx.capacity - leg.fuel),
    refueled: index > 0,
  }));
  const evidence: string[] = [];
  score.timeline.forEach((leg, index) => {
    const endpoints = legEndpoints(ctx, index, score.timeline.length);
    const from = portName(endpoints.origin);
    const to = portName(endpoints.target);
    evidence.push(`${from} → ${to}：等待 ${leg.params.wait.toFixed(1)}，转移 ${leg.params.coast.toFixed(1)}，${leg.burns.length} 次点火，耗油 ${leg.fuel.toFixed(2)} u`);
    leg.burns.forEach((burn, i) => evidence.push(`  · ${formatTick(burn.time)} ${burn.label} Δv=${length(burn.delta).toFixed(2)} 耗油 ${leg.costs[i].toFixed(2)} u`));
  });
  if (mode === 'refuel') evidence.push(`中途停靠 ${portName(ctx.refuelPort)} 加油 ${ctx.stopDwell} 时刻，油箱补至 ${ctx.capacity} u`);
  evidence.push(`承诺截止 T+${ctx.deadline.toFixed(0)}，实际到港 T+${score.arrival.toFixed(1)}；${score.feasible ? '方案可行' : '方案不可行：' + (score.reason ?? '未知')}`);

  const order: ActiveOrder = {
    id: title ?? 'billing-evidence',
    title: title ?? '对照可行航程',
    origin: ctx.origin,
    target: ctx.target,
    cargoIds: [],
    duration: ctx.deadline - ctx.baseTime,
    reward: 0,
    deadline: ctx.deadline,
  };
  const voyage: Voyage = {
    id: numericId,
    origin: ctx.origin,
    order,
    frames: simulated.frames,
    events: simulated.events,
    result: simulated.result,
    reward: 0,
    fuelUsed: simulated.fuelUsed,
    refuelStops: mode === 'refuel'
      ? [{ port: ctx.refuelPort, time: score.timeline[0].arrival + ctx.stopDwell, fuelAfter: ctx.capacity }]
      : undefined,
  };
  return {
    mode, mass, legs: score.timeline.map((leg, index) => toComputedLeg(ctx, leg, index, score.timeline.length)), totalFuel: score.fuel === Infinity ? simulated.fuelUsed : score.fuel,
    arrival: score.arrival, feasible: score.feasible && simulated.feasible,
    reason: score.reason ?? simulated.reason, tankChecks, voyage, evidence,
  };
}

const formatTick = (time: number) => 'T+' + time.toFixed(1).padStart(5, '0');

function legEndpoints(ctx: BillContext, index: number, count: number): { origin: PortId; target: PortId } {
  return {
    origin: index === 0 ? ctx.origin : ctx.refuelPort,
    target: index === count - 1 ? ctx.target : ctx.refuelPort,
  };
}

function toComputedLeg(ctx: BillContext, leg: TimelineLeg, index: number, count: number): ComputedLeg {
  const endpoints = legEndpoints(ctx, index, count);
  return {
    index, origin: endpoints.origin, target: endpoints.target,
    clockStart: leg.clockStart, depart: leg.depart, coast: leg.params.coast, arrival: leg.arrival, wait: leg.params.wait,
    burns: leg.burns, burnCosts: leg.costs, fuel: leg.fuel,
  };
}

/**
 * 按与 maneuvers/model/voyage.ts 相同的步进方式回放整条时间线，
 * 支持中途加油停靠与额外偏离点火，产出可被 sampleVoyage / OrbitCanvas 使用的帧与事件。
 */
function simulateTimeline(
  ctx: BillContext,
  mass: number,
  score: Score,
  extraBurns?: Burn[],
): { frames: FlightFrame[]; events: FlightEvent[]; result: FlightResult; fuelUsed: number; feasible: boolean; reason?: string } {
  const frames: FlightFrame[] = [];
  const events: FlightEvent[] = [];
  let fuel = ctx.capacity;
  let fuelUsed = 0;
  let result: FlightResult = 'missed';
  let feasible = true;
  let reason: string | undefined;

  for (let legIndex = 0; legIndex < score.timeline.length; legIndex += 1) {
    const leg = score.timeline[legIndex];
    const isLast = legIndex === score.timeline.length - 1;
    const origin: PortId = legIndex === 0 ? ctx.origin : ctx.refuelPort;
    const target: PortId = isLast ? ctx.target : ctx.refuelPort;
    const legExtra = (extraBurns ?? []).filter(burn => burn.time >= leg.clockStart - EPS && burn.time <= leg.arrival + ARRIVAL_TAIL);
    const burns = [...leg.burns, ...legExtra].sort((a, b) => a.time - b.time);
    const launch = leg.depart;
    const limit = leg.arrival + ARRIVAL_TAIL;
    let frame: FlightFrame = { time: leg.clockStart, ...portState(origin, leg.clockStart), fuel, mass };
    frames.push(frame);

    let docked = false;
    for (let next = leg.clockStart; next <= limit + STEP; ) {
      const dt = next - frame.time;
      const state = next <= launch + EPS
        ? portState(origin, next)
        : { position: add(frame.position, scale(frame.velocity, dt)), velocity: frame.velocity };
      frame = { ...frame, ...state, time: next };
      const burn = burns.find(item => Math.abs(item.time - next) < 1e-7);
      if (burn) {
        const cost = fuelFor(burn, mass);
        if (cost > fuel + 1e-7) {
          feasible = false; reason = '点火失败 · 燃料不足';
          events.push({ time: next, kind: 'miss', label: '点火失败 · 燃料不足' });
          frames.push(frame);
          return { frames, events, result: 'outOfFuel', fuelUsed, feasible, reason };
        }
        fuel = Math.max(0, fuel - cost);
        fuelUsed += cost;
        frame = { ...frame, fuel, velocity: add(frame.velocity, burn.delta) };
        const isFirstScheduled = burn === leg.burns[0];
        events.push({ time: next, kind: isFirstScheduled ? 'launch' : 'burn', label: burn.label });
      }
      if (next > launch + EPS && canDock(frame, target)) {
        const onTime = next <= ctx.deadline + EPS;
        if (isLast) {
          result = onTime ? 'delivered' : 'late';
          events.push({ time: next, kind: 'dock', label: onTime ? '交会 · 真实签收' : '交会 · 逾期到港' });
        } else {
          events.push({ time: next, kind: 'dock', label: `停靠 ${portName(target)} · 加油补给` });
          // 加油：存量补满（消耗仍计入 fuelUsed）
          fuel = ctx.capacity;
          frame = { ...frame, fuel };
          events.push({ time: leg.arrival + ctx.stopDwell, kind: 'dock', label: `补给完成 · 燃料补至 ${ctx.capacity} u` });
        }
        frames.push(frame);
        docked = true;
        break;
      }
      if (next >= limit) {
        events.push({ time: next, kind: 'miss', label: '错过交会 · 拖船返航' });
        frames.push(frame);
        if (isLast) result = 'missed';
        break;
      }
      frames.push(frame);
      const upcoming = burns.find(item => item.time > next + 1e-7);
      next = Math.min(next + STEP, upcoming?.time ?? Infinity, limit);
    }
    if (!docked && isLast) {
      result = 'missed';
      feasible = false;
    }
    // 非末段若未停靠（理论上不会），直接终止
    if (!docked && !isLast) {
      feasible = false; reason = '加油点交会失败';
      break;
    }
  }
  return { frames, events, result, fuelUsed, feasible, reason };
}

/** 从真实回放航程实测整趟油耗：优先使用记录的 fuelUsed，否则取首尾燃料差。 */
export function measureVoyageFuel(voyage: Voyage): number {
  if (typeof voyage.fuelUsed === 'number' && Number.isFinite(voyage.fuelUsed)) return voyage.fuelUsed;
  const first = voyage.frames[0];
  const last = voyage.frames.at(-1);
  if (!first || !last) return 0;
  return Math.max(0, first.fuel - last.fuel);
}

/** 构造一个带额外偏离点火的真实回放（用于“实飞偏离计划”叙事与核对）。 */
export function buildDeviatedActual(
  ctx: BillContext,
  loadMass: number,
  benchmark: RouteEvaluation,
  deviation: { delta: Vec; label: string; beforeArrival?: number },
  id: number,
): { voyage: Voyage; deviationCost: number; deviationEvent: FlightEvent | null } {
  const mass = contextMass(ctx, loadMass);
  const lastLeg = benchmark.legs.at(-1)!;
  const devTime = lastLeg.arrival - (deviation.beforeArrival ?? 2);
  const extraBurn: Burn = { time: devTime, delta: deviation.delta, label: deviation.label };
  const score: Score = {
    legs: benchmark.legs.map(leg => ({ wait: leg.wait, coast: leg.coast, correction: vec(0, 0), guidedBrake: true })),
    fuel: benchmark.totalFuel,
    feasible: benchmark.feasible,
    timeline: benchmark.legs.map(leg => ({
      params: { wait: leg.wait, coast: leg.coast, correction: vec(0, 0), guidedBrake: true },
      clockStart: leg.clockStart, depart: leg.depart, arrival: leg.arrival,
      burns: leg.burns, costs: leg.burnCosts, fuel: leg.fuel,
    })),
    arrival: benchmark.arrival,
  };
  const simulated = simulateTimeline(ctx, mass, score, [extraBurn]);
  const deviationCost = fuelFor(extraBurn, mass);
  const order: ActiveOrder = {
    id: 'bill-fl03', title: '翡翠共舱配送', origin: ctx.origin, target: ctx.target,
    cargoIds: [], duration: ctx.deadline - ctx.baseTime, reward: 0, deadline: ctx.deadline,
  };
  const voyage: Voyage = {
    id, origin: ctx.origin, order, frames: simulated.frames, events: simulated.events,
    result: simulated.result, reward: 0, fuelUsed: simulated.fuelUsed,
    refuelStops: [{ port: ctx.refuelPort, time: benchmark.legs[0].arrival + ctx.stopDwell, fuelAfter: ctx.capacity }],
  };
  const deviationEvent = simulated.events.find(event => event.label === deviation.label) ?? null;
  return { voyage, deviationCost, deviationEvent };
}
