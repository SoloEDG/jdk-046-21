import { FUEL_CAPACITY } from '../../maneuvers/model/constants';
import { HULL_MASS } from '../../cargo/model/catalog';
import type { BillCommitment, BillContext, ShipperParcel } from './types';

/**
 * 标准分单航次 FL-B03「翡翠共舱」：
 * 三件托运件同船从曙光港前往翡翠站，航线中途设有灯台加油站（relay）。
 *
 * 场景硬约束（由 routes 引擎按真实轨道与点火公式计算并在自检中断言）：
 *  - 任意两件组合的直达方案耗油 ≤ 油箱容量 95 u，可以绕过加油点；
 *  - 三件合计的直达方案耗油 > 95 u，不能直达，必须经灯台加油站补给；
 *  - 经加油点的两段航程各自耗油 ≤ 95 u，方案可行。
 */
export const BILL_ID = 'FL-B03';

export const BILL_PARCELS: readonly ShipperParcel[] = [
  { id: 'bp-vaccine', name: '冷链疫苗', owner: '北辰药业', mass: 3.8, code: 'VAX', color: 'mint' },
  { id: 'bp-cells', name: '聚变电池组', owner: '燧光能源', mass: 4.6, code: 'PWR', color: 'amber' },
  { id: 'bp-ore', name: '高纯矿晶', owner: '澜庭地质', mass: 4.2, code: 'GEO', color: 'blue' },
];

export const BILL_COMMITMENT: BillCommitment = {
  id: 'bill-fl03-order',
  title: '翡翠共舱配送 · 三货主同船',
  origin: 'dawn',
  target: 'jade',
  duration: 52,
  reward: 1280,
  cargoIds: BILL_PARCELS.map(item => item.id),
};

export const BILL_CONTEXT: BillContext = {
  origin: BILL_COMMITMENT.origin,
  target: BILL_COMMITMENT.target,
  refuelPort: 'relay',
  baseTime: 0,
  deadline: BILL_COMMITMENT.duration,
  capacity: FUEL_CAPACITY,
  stopDwell: 6,
  hullMass: HULL_MASS,
};

/** 实飞相对对照基准额外加入的偏离点火（靠近末段制动，仍在交会容差内签收）。 */
export const BILL_DEVIATION = { delta: { x: 1.0, y: -0.55 }, label: '航线偏离 · 应急修正点火', beforeArrival: 2 };

/** 本会话真实回放航次中，货件 id → 货主名称（用于把游戏货舱映射成分单货件）。 */
export const CARGO_OWNERS: Record<string, string> = {
  medicine: '北辰药业',
  cells: '燧光能源',
  samples: '澜庭地质',
  valves: '恒压重工',
};
