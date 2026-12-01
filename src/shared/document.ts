import type { Vec } from './geometry';

export type PortId = 'dawn' | 'jade' | 'ember' | 'relay';

export interface Contract {
  id: string;
  title: string;
  origin: PortId;
  target: PortId;
  cargoIds: readonly string[];
  duration: number;
  reward: number;
}

export interface ActiveOrder extends Contract {
  deadline: number;
}

export interface FlightPlan {
  wait: number;
  coast: number;
  correction: Vec;
  guidedBrake: boolean;
}

export interface Burn {
  time: number;
  delta: Vec;
  label: string;
}

export interface FlightFrame {
  time: number;
  position: Vec;
  velocity: Vec;
  fuel: number;
  mass: number;
}

export interface FlightEvent {
  time: number;
  kind: 'launch' | 'burn' | 'dock' | 'miss';
  label: string;
}

export type FlightResult = 'delivered' | 'late' | 'missed' | 'outOfFuel' | 'incomplete';

export interface Voyage {
  id: number;
  origin: PortId;
  order: ActiveOrder;
  frames: readonly FlightFrame[];
  events: readonly FlightEvent[];
  result: FlightResult;
  reward: number;
  /** 起航时实际在舱的全部托运件（含订单之外的搭运件） */
  cargoIds?: readonly string[];
  /** 本次航程实际执行的计划（用于实飞-计划偏差核对） */
  plan?: FlightPlan;
  /** 全程累计耗油（多段补给航程为各点火耗油之和）；缺省时由首尾燃料差推算 */
  fuelUsed?: number;
  /** 航程中途的加油点停靠记录 */
  refuelStops?: readonly { port: PortId; time: number; fuelAfter: number }[];
}

export interface Ship {
  port: PortId;
  fuel: number;
}
