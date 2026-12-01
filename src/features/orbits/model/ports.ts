import type { PortId } from '../../../shared/document';

export interface Port {
  id: PortId;
  name: string;
  code: string;
  radius: number;
  period: number;
  phase: number;
  captureRadius: number;
  captureSpeed: number;
  color: string;
  /** orbit = 常规轨道港；fuel = 途中加油点（可停靠补给） */
  kind?: 'orbit' | 'fuel';
}

export const PORTS: readonly Port[] = [
  { id: 'dawn', name: '曙光港', code: 'DAWN', radius: 72, period: 104, phase: 2.8, captureRadius: 4.5, captureSpeed: 2.4, color: '#72c9ed', kind: 'orbit' },
  { id: 'jade', name: '翡翠站', code: 'JADE', radius: 132, period: 162, phase: -1.2, captureRadius: 5, captureSpeed: 2.7, color: '#88e2b8', kind: 'orbit' },
  { id: 'ember', name: '余烬港', code: 'EMBER', radius: 184, period: 229, phase: .25, captureRadius: 6, captureSpeed: 2.8, color: '#f49c86', kind: 'orbit' },
  { id: 'relay', name: '灯台加油站', code: 'LAMP', radius: 66, period: 83, phase: -3.07, captureRadius: 6, captureSpeed: 3.1, color: '#e9b868', kind: 'fuel' },
];

export const FUEL_PORTS = PORTS.filter(item => item.kind === 'fuel');

export const port = (id: PortId) => PORTS.find(item => item.id === id)!;
