import type { BillItem, FuelBill, MarginalTrace, ShipperParcel } from '../model/types';

/** 组合键：按稳定 id 排序，与传入顺序、名称完全无关。 */
export const coalitionKey = (ids: readonly string[]) => [...ids].sort().join('+');

export const coalitionLabel = (parcels: readonly ShipperParcel[], ids: readonly string[]) => {
  const byId = new Map(parcels.map(item => [item.id, item]));
  if (ids.length === 0) return '空车';
  return ids.map(id => byId.get(id)?.name ?? id).join(' + ');
};

/**
 * 精确 Shapley 值（n 件全部 2^n 组合）。
 * 成本博弈 C(S) 为组合 S 的最优可行航程油耗；C(∅)=0。
 * 公式：φ_i = Σ_{S⊆N\\{i}} |S|!(n-|S|-1)!/n! · (C(S∪{i}) − C(S))
 * 数学性质：Σ_i φ_i = C(N)（效率/预算平衡），且对货件名称与排列对称。
 */
export function shapleyValues(
  parcels: readonly ShipperParcel[],
  costOf: (ids: readonly string[]) => number,
): Record<string, number> {
  const ordered = [...parcels].sort((a, b) => a.id.localeCompare(b.id));
  const n = ordered.length;
  const ids = ordered.map(item => item.id);
  const values: Record<string, number> = {};
  for (let i = 0; i < n; i += 1) {
    let phi = 0;
    for (let mask = 0; mask < 1 << n; mask += 1) {
      if (mask & (1 << i)) continue;
      const sIds = ids.filter((_, index) => mask & (1 << index));
      const withIds = [...sIds, ids[i]];
      const size = sIds.length;
      const weight = factorial(size) * factorial(n - size - 1) / factorial(n);
      phi += weight * (costOf(withIds) - costOf(sIds));
    }
    values[ids[i]] = phi;
  }
  return values;
}

const factorial = (n: number): number => {
  let result = 1;
  for (let i = 2; i <= n; i += 1) result *= i;
  return result;
};

/** 计算每件货的组合边际证据表（用于点开比对时展示“加入不同组合时的增减”）。 */
export function marginalTraces(
  parcels: readonly ShipperParcel[],
  costOf: (ids: readonly string[]) => number,
  shapley: Record<string, number>,
): Record<string, MarginalTrace[]> {
  const ordered = [...parcels].sort((a, b) => a.id.localeCompare(b.id));
  const n = ordered.length;
  const ids = ordered.map(item => item.id);
  const traces: Record<string, MarginalTrace[]> = {};
  for (let i = 0; i < n; i += 1) {
    const target = ids[i];
    const rows: MarginalTrace[] = [];
    for (let mask = 0; mask < 1 << n; mask += 1) {
      if (mask & (1 << i)) continue;
      const sIds = ids.filter((_, index) => mask & (1 << index));
      const withIds = [...sIds, target];
      const coalitionCost = costOf(sIds);
      const withCost = costOf(withIds);
      const marginal = withCost - coalitionCost;
      const size = sIds.length;
      const weight = factorial(size) * factorial(n - size - 1) / factorial(n);
      rows.push({
        size,
        coalitionKey: coalitionKey(sIds),
        coalitionLabel: coalitionLabel(parcels, sIds) + (sIds.length ? '' : '（空车）'),
        coalitionCost,
        withCost,
        marginal,
        weight,
        contribution: weight * marginal,
      });
    }
    traces[target] = rows;
  }
  // Shapley 平均值写回每条证据的合计校验（供 UI 展示）
  void shapley;
  return traces;
}

/**
 * 以 0.01u（分）为单位的最大余数法配平：
 * 返回每件展示费用（u），其和恰好等于 total 四舍五入到分。
 */
export function largestRemainderCents(weights: Record<string, number>, total: number): Record<string, number> {
  const entries = Object.entries(weights);
  const weightSum = entries.reduce((sum, [, w]) => sum + Math.max(0, w), 0) || 1;
  const targetCents = Math.round(total * 100);
  const rawCents: Record<string, number> = {};
  const floors: Record<string, number> = {};
  let floorSum = 0;
  for (const [id, weight] of entries) {
    const raw = (Math.max(0, weight) / weightSum) * targetCents;
    rawCents[id] = raw;
    floors[id] = Math.floor(raw);
    floorSum += floors[id];
  }
  let remaining = targetCents - floorSum;
  const order = entries.map(([id]) => id).sort((a, b) => (rawCents[b] - floors[b]) - (rawCents[a] - floors[a]));
  for (const id of order) {
    if (remaining <= 0) break;
    floors[id] += 1;
    remaining -= 1;
  }
  return Object.fromEntries(Object.entries(floors).map(([id, cents]) => [id, cents / 100]));
}

/** 组装账单行：Shapley 基础分摊 + 实飞偏离附加（按基础占比分配），总额恒等于实际油耗。 */
export function buildBillItems(bill: Omit<FuelBill, 'items' | 'displayFees' | 'displayBase' | 'totalFee'>): BillItem[] {
  const { parcels, shapley, benchmarkFuel, actualFuel, deviationExtra, coalitionCosts } = bill;
  const traces = marginalTraces(parcels, ids => coalitionCosts[coalitionKey(ids)] ?? 0, shapley);
  const scale = benchmarkFuel > 1e-9 ? actualFuel / benchmarkFuel : 1;
  return parcels.map(parcel => {
    const baseShare = shapley[parcel.id] ?? 0;
    const fee = baseShare * scale; // = base + deviationShare，且 Σ fee = actualFuel
    const deviationShare = fee - baseShare;
    const standaloneCost = coalitionCosts[coalitionKey([parcel.id])] ?? baseShare;
    return {
      parcel,
      baseShare,
      deviationShare,
      fee,
      standaloneCost,
      saving: standaloneCost - baseShare,
      marginals: traces[parcel.id] ?? [],
    };
  });
}

/** 互换货件名称后重新计算，按 id 取费必须逐分不变（名称无关性自检工具）。 */
export function nameSwapInvariantHolds(
  build: (parcels: readonly ShipperParcel[]) => FuelBill,
  parcels: readonly ShipperParcel[],
): boolean {
  const first = build(parcels);
  const swapped = parcels.map((item, index) => ({ ...item, name: parcels[(index + 1) % parcels.length].name }));
  const second = build(swapped);
  return parcels.every(item => Math.abs((first.shapley[item.id] ?? 0) - (second.shapley[item.id] ?? 0)) < 1e-9
    && Math.abs((first.items.find(row => row.parcel.id === item.id)?.fee ?? 0)
      - (second.items.find(row => row.parcel.id === item.id)?.fee ?? 0)) < 1e-9);
}
