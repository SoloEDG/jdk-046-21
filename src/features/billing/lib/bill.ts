import type { Voyage } from '../../../shared/document';
import { cargo, HULL_MASS } from '../../cargo';
import { FUEL_CAPACITY } from '../../maneuvers/model/constants';
import { RESULT_LABEL } from '../../orders';
import { startTime } from '../../replay';
import { buildBillItems, coalitionKey, largestRemainderCents, shapleyValues } from './allocation';
import {
  BILL_COMMITMENT, BILL_CONTEXT, BILL_DEVIATION, BILL_ID, BILL_PARCELS, CARGO_OWNERS,
} from '../model/scenario';
import type { FuelBill, RouteFacts, ShipperParcel, SignatureInfo } from '../model/types';
import {
  bestCoalitionRoute, buildDeviatedActual, measureVoyageFuel, parcelsLoadMass, searchDirect, searchRefuel,
} from './routes';

interface CoalitionScore {
  key: string;
  ids: string[];
  loadMass: number;
  direct: ReturnType<typeof searchDirect>;
  refuel: ReturnType<typeof searchRefuel>;
  cost: number;
}

function signatureOf(voyage: Voyage): SignatureInfo {
  const dock = voyage.events.find(event => event.kind === 'dock');
  const signed = voyage.result === 'delivered';
  return {
    result: voyage.result,
    label: RESULT_LABEL[voyage.result],
    signed,
    reward: signed ? voyage.reward : 0,
    time: dock?.time ?? null,
  };
}

function buildRouteFacts(parcels: readonly ShipperParcel[], scores: Map<string, CoalitionScore>): RouteFacts {
  const pairIds = parcels.map(p => p.id);
  const pairs = [];
  for (let i = 0; i < pairIds.length; i += 1) {
    for (let j = i + 1; j < pairIds.length; j += 1) {
      const ids = [pairIds[i], pairIds[j]];
      const score = scores.get(coalitionKey(ids))!;
      pairs.push({
        key: coalitionKey(ids),
        label: `${parcels[i].name} × ${parcels[j].name}`,
        ids: [ids[0], ids[1]] as [string, string],
        directFuel: score.direct.fuel,
        directFeasible: score.direct.feasible,
        refuelFuel: score.refuel.feasible ? score.refuel.fuel : null,
      });
    }
  }
  const allIds = parcels.map(p => p.id);
  const triple = scores.get(coalitionKey(allIds))!;
  return {
    pairs,
    tripleDirectFuel: triple.direct.fuel,
    tripleDirectFeasible: triple.direct.feasible,
    tripleDirectReason: triple.direct.reason,
    tripleRefuelFuel: triple.refuel.fuel,
    tripleRefuelFeasible: triple.refuel.feasible,
  };
}

/**
 * 通用账单装配：给定货件、承诺上下文与真实回放，
 * 枚举全部载货组合求最优可行航程油耗，做 Shapley 分摊并配平到真实油耗。
 */
export function assembleBill(input: {
  id: string;
  title: string;
  source: FuelBill['source'];
  parcels: ShipperParcel[];
  context: FuelBill['context'];
  commitment: FuelBill['commitment'];
  actualVoyage: Voyage;
  actualFuel?: number;
}): FuelBill {
  const { parcels, context, commitment, actualVoyage } = input;
  const n = parcels.length;
  const allMasks = Array.from({ length: 1 << n }, (_, mask) =>
    parcels.filter((_, index) => mask & (1 << index)).map(item => item.id));

  const scores = new Map<string, CoalitionScore>();
  const coalitionCosts: Record<string, number> = {};
  for (const ids of allMasks) {
    const key = coalitionKey(ids);
    if (key === '') {
      coalitionCosts[''] = 0;
      continue;
    }
    const subset = parcels.filter(item => ids.includes(item.id));
    const loadMass = parcelsLoadMass(subset);
    const direct = searchDirect(context, context.hullMass + loadMass);
    const refuel = searchRefuel(context, context.hullMass + loadMass);
    const feasible = [direct, refuel].filter(score => score.feasible).sort((a, b) => a.fuel - b.fuel);
    const cost = feasible[0]?.fuel ?? Math.min(direct.fuel, refuel.fuel);
    scores.set(key, { key, ids, loadMass, direct, refuel, cost });
    coalitionCosts[key] = cost;
  }

  const shapley = shapleyValues(parcels, ids => coalitionCosts[coalitionKey(ids)] ?? 0);
  const totalLoad = parcelsLoadMass(parcels);
  const benchmark = bestCoalitionRoute(context, totalLoad);
  const benchmarkFuel = benchmark.totalFuel;
  const actualFuel = input.actualFuel ?? measureVoyageFuel(actualVoyage);
  const deviationExtra = actualFuel - benchmarkFuel;
  const facts = buildRouteFacts(parcels, scores);
  const signature = signatureOf(actualVoyage);

  const base: Omit<FuelBill, 'items' | 'displayFees' | 'displayBase' | 'totalFee'> = {
    id: input.id,
    title: input.title,
    source: input.source,
    parcels,
    context,
    commitment,
    actualVoyage,
    actualFuel,
    benchmark,
    coalitionCosts,
    shapley,
    benchmarkFuel,
    deviationExtra,
    signature,
    facts,
    notes: [
      '分摊基数：遍历每件货加入全部 2^n 个载货组合时的油耗增减，取 Shapley 边际贡献平均。',
      '组合油耗取该组合在固定订单承诺（航线、截止时刻不变）下，可重选出发时机与停港的最优可行航程。',
      `配平规则：各项最终费用按 Shapley 基数等比落到真实油耗 ${actualFuel.toFixed(2)} u，费用之和恒等于实际油耗。`,
      '货件费用只取决于稳定 id 与质量，互换名称或排列顺序不改变各自费用。',
      '运费收入以真实签收为准：未签收航程不计收入。',
    ],
  };

  const items = buildBillItems(base);
  const feeWeights: Record<string, number> = Object.fromEntries(items.map(item => [item.parcel.id, item.fee]));
  const displayFees = largestRemainderCents(feeWeights, actualFuel);
  const displayBase = largestRemainderCents(shapley, benchmarkFuel);
  const totalFee = items.reduce((sum, item) => sum + item.fee, 0);

  return { ...base, items, displayFees, displayBase, totalFee };
}

let canonicalCache: FuelBill | null = null;

/** 标准三货主航次账单（含“两件可绕过加油点、三件不能直达”的设计场景与实飞偏离）。 */
export function buildCanonicalBill(): FuelBill {
  const benchmark = bestCoalitionRoute(BILL_CONTEXT, parcelsLoadMass(BILL_PARCELS));
  const { voyage: actualVoyage } = buildDeviatedActual(
    BILL_CONTEXT,
    parcelsLoadMass(BILL_PARCELS),
    benchmark,
    BILL_DEVIATION,
    303,
  );
  if (actualVoyage.result === 'delivered') actualVoyage.reward = BILL_COMMITMENT.reward;
  return assembleBill({
    id: BILL_ID,
    title: BILL_COMMITMENT.title,
    source: 'scenario',
    parcels: BILL_PARCELS.map(item => ({ ...item })),
    context: BILL_CONTEXT,
    commitment: BILL_COMMITMENT,
    actualVoyage,
  });
}

export function getCanonicalBill(): FuelBill {
  if (!canonicalCache) canonicalCache = buildCanonicalBill();
  return canonicalCache;
}

/** 把本会话真实回放航程适配成同构分单账单（货舱全部在舱件均参与分摊）。 */
export function buildArchiveBill(voyage: Voyage): FuelBill | null {
  const ids = voyage.cargoIds ?? voyage.order.cargoIds;
  if (!ids.length) return null;
  const parcels: ShipperParcel[] = ids.map(id => {
    const item = cargo(id);
    return {
      id,
      name: item.name,
      owner: CARGO_OWNERS[id] ?? item.name,
      mass: item.mass,
      code: item.code,
      color: item.color as ShipperParcel['color'],
    };
  });
  const context = {
    origin: voyage.order.origin,
    target: voyage.order.target,
    refuelPort: 'relay' as const,
    baseTime: startTime(voyage),
    deadline: voyage.order.deadline,
    capacity: FUEL_CAPACITY,
    stopDwell: 6,
    hullMass: HULL_MASS,
  };
  const commitment = {
    id: voyage.order.id,
    title: voyage.order.title,
    origin: voyage.order.origin,
    target: voyage.order.target,
    duration: voyage.order.duration,
    reward: voyage.order.reward,
    cargoIds: voyage.order.cargoIds,
  };
  return assembleBill({
    id: `FL-${String(voyage.id).padStart(3, '0')}`,
    title: voyage.order.title,
    source: 'archive',
    parcels,
    context,
    commitment,
    actualVoyage: voyage,
  });
}
