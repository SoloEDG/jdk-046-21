import { useEffect, useMemo, useState } from 'react';
import { BadgeCheck, Box, ChevronRight, Fuel, X } from 'lucide-react';
import type { FuelBill, LegParams, RouteMode } from '../model/types';
import { evaluatePlan, parcelsLoadMass, searchDirect, searchRefuel } from '../lib/routes';
import { port } from '../../orbits/model/ports';
import { MiniReplay } from './MiniReplay';

interface Props {
  bill: FuelBill;
  itemId: string;
  onClose: () => void;
}

export function BillDetailDialog({ bill, itemId, onClose }: Props) {
  const item = bill.items.find(row => row.parcel.id === itemId);
  const [view, setView] = useState<'actual' | 'evidence'>('actual');
  const grandLoad = useMemo(() => parcelsLoadMass(bill.parcels), [bill]);
  const totalMass = bill.context.hullMass + grandLoad;
  const directScore = useMemo(() => searchDirect(bill.context, totalMass), [bill, totalMass]);
  const refuelScore = useMemo(() => searchRefuel(bill.context, totalMass), [bill, totalMass]);

  const [mode, setMode] = useState<RouteMode>(bill.benchmark.mode);
  const [waits, setWaits] = useState<[number, number]>([
    bill.benchmark.legs[0]?.wait ?? 0,
    bill.benchmark.legs[1]?.wait ?? 0,
  ]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const chooseMode = (next: RouteMode) => {
    setMode(next);
    if (next === 'direct') {
      setWaits([directScore.legs[0]?.wait ?? 0, 0]);
    } else {
      setWaits([refuelScore.legs[0]?.wait ?? 0, refuelScore.legs[1]?.wait ?? 0]);
    }
  };

  const trial = useMemo(() => {
    const zero = { x: 0, y: 0 };
    const legs: LegParams[] = mode === 'direct'
      ? [{ wait: waits[0], coast: directScore.legs[0]?.coast ?? 38, correction: zero, guidedBrake: true }]
      : [
          { wait: waits[0], coast: refuelScore.legs[0]?.coast ?? 18, correction: zero, guidedBrake: true },
          { wait: waits[1], coast: refuelScore.legs[1]?.coast ?? 18, correction: zero, guidedBrake: true },
        ];
    return evaluatePlan(bill.context, grandLoad, mode, legs, { id: 910, title: '对照试算航程' });
  }, [bill, grandLoad, mode, waits, directScore, refuelScore]);

  if (!item) return null;
  const deviationEvent = bill.actualVoyage.events.find(event => event.label.includes('偏离'));
  const originName = port(bill.commitment.origin).name;
  const targetName = port(bill.commitment.target).name;
  const feeDisplay = bill.displayFees[item.parcel.id] ?? item.fee;
  const baseDisplay = bill.displayBase[item.parcel.id] ?? item.baseShare;
  const devDisplay = feeDisplay - baseDisplay;

  return <div className="modal-backdrop" data-testid="bill-detail-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal bill-detail" role="dialog" aria-modal="true" aria-label={`${item.parcel.owner}油费分摊比对`} data-testid="bill-detail-dialog">
      <div className="modal-head">
        <span className={'cargo-icon ' + item.parcel.color}><Box size={17} /></span>
        <div className="modal-title">
          <strong>{item.parcel.name} · 货主 {item.parcel.owner}</strong>
          <span>{item.parcel.code} · {item.parcel.mass.toFixed(1)} t · 应摊油费 <b>{feeDisplay.toFixed(2)} u</b></span>
        </div>
        <button type="button" className="modal-close" aria-label="关闭比对" onClick={onClose}><X size={18} /></button>
      </div>

      <div className="modal-body">
        <div className="compare-summary">
          <div><span>真实回放整趟油耗</span><strong>{bill.actualFuel.toFixed(2)} u</strong></div>
          <div><span>对照可行航程</span><strong>{bill.benchmarkFuel.toFixed(2)} u</strong></div>
          <div className={bill.deviationExtra >= 0 ? 'warn' : 'good'}>
            <span>实飞偏离额外耗油</span><strong>{bill.deviationExtra >= 0 ? '+' : ''}{bill.deviationExtra.toFixed(2)} u</strong>
          </div>
          <div><span>本件分摊（基准+偏离）</span><strong>{baseDisplay.toFixed(2)} + {devDisplay.toFixed(2)}</strong></div>
        </div>

        <div className="compare-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={view === 'actual'} className={view === 'actual' ? 'active' : ''}
            data-testid="bill-tab-actual" onClick={() => setView('actual')}>真实回放 · {bill.id}</button>
          <button type="button" role="tab" aria-selected={view === 'evidence'} className={view === 'evidence' ? 'active' : ''}
            data-testid="bill-tab-evidence" onClick={() => setView('evidence')}>可行航程与分摊依据</button>
        </div>

        {view === 'actual' ? <div className="compare-pane" data-testid="bill-compare-actual">
          <MiniReplay voyage={bill.actualVoyage} target={bill.commitment.target} testId="actual-mini-replay" />
          <div className="compare-note">
            {deviationEvent && <p className="deviation-note"><Fuel size={14} />
              真实回放于 {formatTick(deviationEvent.time)} 记录「{deviationEvent.label}」，
              全趟因此多耗 <b>{bill.deviationExtra.toFixed(2)} u</b>；该附加按 Shapley 基准占比分摊，
              本件承担 <b>{devDisplay.toFixed(2)} u</b>。</p>}
            <p className="signature-note"><BadgeCheck size={14} />
              收入仍由真实签收决定：本航次结果为「{bill.signature.label}」
              {bill.signature.signed ? `，确认运费 +${bill.signature.reward} CR` : '，不计运费收入'}。</p>
          </div>
        </div> : <div className="compare-pane" data-testid="bill-compare-evidence">
          <div className="replan-box" data-testid="bill-replan">
            <div className="replan-head">
              <strong>对照航程试算</strong>
              <span className="commitment-lock">订单承诺照旧：{originName} → {targetName} · 截止 T+{bill.commitment.duration}</span>
            </div>
            <div className="stop-switch" role="group" aria-label="停港选择">
              <button type="button" data-testid="bill-stop-direct" aria-pressed={mode === 'direct'}
                className={mode === 'direct' ? 'active' : ''} onClick={() => chooseMode('direct')}>不停港 · 直达</button>
              <button type="button" data-testid="bill-stop-refuel" aria-pressed={mode === 'refuel'}
                className={mode === 'refuel' ? 'active' : ''} onClick={() => chooseMode('refuel')}>经 {port(bill.context.refuelPort).name} 补给</button>
            </div>
            <label className="replan-slider" data-testid="bill-replan-wait">
              <span>出发时机 · 首段等待 <strong>{waits[0].toFixed(1)}</strong></span>
              <input type="range" min={0} max={40} step={0.5} value={waits[0]} aria-label="对照航程出发等待"
                onChange={event => setWaits([Number(event.currentTarget.valueAsNumber), waits[1]])} />
            </label>
            {mode === 'refuel' && <label className="replan-slider">
              <span>加油后出港等待 <strong>{waits[1].toFixed(1)}</strong></span>
              <input type="range" min={0} max={24} step={0.5} value={waits[1]} aria-label="加油后等待"
                onChange={event => setWaits([waits[0], Number(event.currentTarget.valueAsNumber)])} />
            </label>}
            <div className={'trial-result ' + (trial.feasible ? 'ok' : 'bad')} data-testid="bill-trial-result">
              {trial.feasible
                ? <>试算可行：全程耗油 <b>{trial.totalFuel.toFixed(2)} u</b>，T+{trial.arrival.toFixed(1)} 到港（承诺截止 T+{bill.commitment.duration}）。</>
                : <>试算不可行：{trial.reason ?? '未知原因'}（耗油 {Number.isFinite(trial.totalFuel) ? trial.totalFuel.toFixed(2) : '—'} u）</>}
            </div>
            <MiniReplay voyage={trial.voyage} target={bill.commitment.target} showEvents={false} testId="trial-mini-replay" />
          </div>

          <details className="evidence-ledger">
            <summary>账单基准航程凭证（点火几何 / 耗油明细，可回放）</summary>
            <MiniReplay voyage={bill.benchmark.voyage} target={bill.commitment.target} testId="benchmark-mini-replay" />
            <pre className="evidence-pre">{bill.benchmark.evidence.join('\n')}</pre>
          </details>

          <div className="coalition-block">
            <h4>本件加入各载货组合时的用油增减（Shapley 依据）</h4>
            <table className="coalition-table" data-testid="bill-coalition-table">
              <thead><tr>
                <th>载货组合 S</th><th>C(S)</th><th>加入后 C(S+i)</th><th>增减 Δ</th><th>组合权重</th><th>加权</th>
              </tr></thead>
              <tbody>
                {item.marginals.map(row => {
                  const jump = row.size === bill.parcels.length - 1 && row.marginal > 30;
                  return <tr key={row.coalitionKey + row.coalitionLabel} className={jump ? 'marginal-jump' : ''}>
                    <td>{row.coalitionLabel}{jump && <span className="jump-tag">触发加油点切换</span>}</td>
                    <td className="numeric">{row.coalitionCost.toFixed(2)}</td>
                    <td className="numeric">{row.withCost.toFixed(2)}</td>
                    <td className={'numeric ' + (row.marginal >= 0 ? 'pos' : 'neg')}>{row.marginal >= 0 ? '+' : ''}{row.marginal.toFixed(2)}</td>
                    <td className="numeric">{(row.weight * 100).toFixed(1)}%</td>
                    <td className="numeric">{row.contribution.toFixed(3)}</td>
                  </tr>;
                })}
              </tbody>
              <tfoot><tr><td colSpan={5}>Shapley 基础分摊 φ（各项加权之和）</td><td className="numeric"><b>{item.baseShare.toFixed(2)} u</b></td></tr></tfoot>
            </table>
            <p className="table-hint">
              Shapley 基础分摊 φ = {item.baseShare.toFixed(2)} u；计入实飞偏离后本件应摊 <b>{feeDisplay.toFixed(2)} u</b>
              （配平分项：基准 {baseDisplay.toFixed(2)} + 偏离 {devDisplay.toFixed(2)}）；
              各件合计恰为真实油耗 {bill.actualFuel.toFixed(2)} u。
              <ChevronRight size={12} /> 费用按稳定货件 id 归属，互换名称不变。
            </p>
          </div>
        </div>}
      </div>
    </div>
  </div>;
}

function formatTick(time: number) {
  return 'T+' + time.toFixed(1).padStart(5, '0');
}
