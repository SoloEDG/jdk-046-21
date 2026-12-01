import type { ActiveOrder, Burn, FlightEvent, FlightFrame, FlightResult, PortId, Voyage } from '../../../shared/document';
import type { Vec } from '../../../shared/geometry';

/** 一件同车托运件（货主的货物）。分摊只依赖稳定 id 与质量，与名称/排列顺序无关。 */
export interface ShipperParcel {
  id: string;
  /** 货物名称（仅展示；互换名称不改变按 id 归属的费用） */
  name: string;
  /** 货主名称 */
  owner: string;
  /** 质量（吨） */
  mass: number;
  /** 短代码 */
  code: string;
  /** 配色 token，对应 style.css 中的 cargo-icon 颜色类 */
  color: 'mint' | 'amber' | 'blue' | 'rose';
}

/** 分单所依据的固定订单承诺：航线两端与截止时刻不可被对照航程改写。 */
export interface BillCommitment {
  id: string;
  title: string;
  origin: PortId;
  target: PortId;
  /** 相对时钟零点的时限（与 ActiveOrder.deadline 同单位） */
  duration: number;
  reward: number;
  cargoIds: readonly string[];
}

export interface BillContext {
  origin: PortId;
  target: PortId;
  /** 可选的中途加油点 */
  refuelPort: PortId;
  baseTime: number;
  /** 绝对截止时刻 = baseTime + duration */
  deadline: number;
  capacity: number;
  /** 加油停靠耗时 */
  stopDwell: number;
  hullMass: number;
}

export type RouteMode = 'direct' | 'refuel';

/** 一条航段的机动参数（与 FlightPlan 同构，但时刻为绝对时刻）。 */
export interface LegParams {
  /** 本段起航前的等待（相对本段时钟起点） */
  wait: number;
  /** 转移时长 */
  coast: number;
  correction: Vec;
  guidedBrake: boolean;
}

export interface ComputedLeg {
  index: number;
  origin: PortId;
  target: PortId;
  /** 本段时钟起点（上一段到达/补给完成时刻） */
  clockStart: number;
  depart: number;
  coast: number;
  arrival: number;
  wait: number;
  burns: Burn[];
  burnCosts: number[];
  fuel: number;
}

export interface RouteEvaluation {
  mode: RouteMode;
  /** 含船体的总质量 */
  mass: number;
  legs: ComputedLeg[];
  /** 全程累计耗油（各次点火之和；中途加油不冲减消耗） */
  totalFuel: number;
  arrival: number;
  feasible: boolean;
  reason?: string;
  /** 每段起航时的油箱存量与该段耗油，用于可行性举证 */
  tankChecks: { leg: number; startFuel: number; burnFuel: number; endFuel: number; refueled: boolean }[];
  /** 可回放的有据航程记录 */
  voyage: Voyage;
  /** 人读的航迹凭证行 */
  evidence: string[];
}

/** 单个货件在全部组合中的边际贡献明细（Shapley 依据）。 */
export interface MarginalTrace {
  /** 不含该件的组合 S 的件数 */
  size: number;
  /** 不含该件的组合，按 id 排序的键 */
  coalitionKey: string;
  coalitionLabel: string;
  coalitionCost: number;
  withCost: number;
  marginal: number;
  weight: number;
  contribution: number;
}

export interface BillItem {
  parcel: ShipperParcel;
  /** Shapley 基础分摊（对最优可行 grand coalition 油耗 C(N)），求和 = benchmarkFuel */
  baseShare: number;
  /** 实飞偏离附加的分摊，求和 = deviationExtra */
  deviationShare: number;
  /** 最终应摊油费 = baseShare + deviationShare */
  fee: number;
  /** 该件单独承运时的最优可行油耗 C({i}) */
  standaloneCost: number;
  /** 相对单独承运省下的共享部分 */
  saving: number;
  /** 该件的全部组合边际证据 */
  marginals: MarginalTrace[];
}

export interface SignatureInfo {
  result: FlightResult;
  label: string;
  signed: boolean;
  reward: number;
  time: number | null;
}

export interface RouteFacts {
  /** 任意两件组合：直达方案油耗与可行性（证明可绕过加油点） */
  pairs: { key: string; label: string; ids: [string, string]; directFuel: number; directFeasible: boolean; refuelFuel: number | null }[];
  tripleDirectFuel: number;
  tripleDirectFeasible: boolean;
  tripleRefuelFuel: number;
  tripleRefuelFeasible: boolean;
  /** 直达若不可行时的失败原因 */
  tripleDirectReason?: string;
}

export interface FuelBill {
  id: string;
  title: string;
  source: 'scenario' | 'archive';
  parcels: ShipperParcel[];
  context: BillContext;
  commitment: BillCommitment;
  /** 真实回放航程 */
  actualVoyage: Voyage;
  /** 真实回放实测整趟油耗 */
  actualFuel: number;
  /** 对照基准：全部件组合的最优可行航程 */
  benchmark: RouteEvaluation;
  /** C(S)：每个组合（排序 id 键）的最优可行油耗 */
  coalitionCosts: Record<string, number>;
  /** Shapley 基础分摊，键为 parcel.id */
  shapley: Record<string, number>;
  benchmarkFuel: number;
  /** 实飞相对对照基准额外耗掉的油 */
  deviationExtra: number;
  items: BillItem[];
  /** 最终费用合计（原始精度，恒等于 actualFuel） */
  totalFee: number;
  /** 按分（0.01u）最大余数法配平后的展示费用，键为 parcel.id */
  displayFees: Record<string, number>;
  /** 与展示费用同精度配平的 Shapley 基础分摊，键为 parcel.id；displayFees − displayBase 即展示偏离附加 */
  displayBase: Record<string, number>;
  signature: SignatureInfo;
  facts: RouteFacts;
  /** 账单生成说明 */
  notes: string[];
}

export type { ActiveOrder, FlightFrame };
