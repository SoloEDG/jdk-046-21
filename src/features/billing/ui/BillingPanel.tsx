import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Box, CheckCircle2, ChevronRight, Fuel, ReceiptText, ShieldCheck, Split } from 'lucide-react';
import type { Voyage } from '../../../shared/document';
import { port } from '../../orbits/model/ports';
import { buildArchiveBill, getCanonicalBill } from '../lib/bill';
import type { FuelBill } from '../model/types';
import { BillDetailDialog } from './BillDetailDialog';

interface Props {
  archive: Voyage | null;
}

type Source = 'canonical' | 'live';

export function BillingPanel({ archive }: Props) {
  const canonical = useMemo(() => getCanonicalBill(), []);
  const live = useMemo(() => (archive ? buildArchiveBill(archive) : null), [archive]);
  const [source, setSource] = useState<Source>('canonical');
  const [openId, setOpenId] = useState<string | null>(null);

  // 一趟真实航程归档后，默认按本次回放给同车货主分单；标准三货主场景仍可手动切回。
  useEffect(() => {
    if (archive) setSource('live');
  }, [archive]);

  const bill: FuelBill | null = source === 'canonical' ? canonical : live;
  const allocatedDisplay = bill ? Object.values(bill.displayFees).reduce((sum, value) => sum + value, 0) : 0;

  return <section className="panel billing-panel" data-testid="billing-panel" aria-label="油费分单">
    <div className="panel-head">
      <h2><ReceiptText size={16} /> 油费分单</h2>
      <span className="meta"><Split size={12} /> SHAPLEY · {bill?.id ?? '—'}</span>
    </div>
    <div className="panel-body">
      <div className="bill-source-tabs" role="tablist" aria-label="分单数据来源">
        <button type="button" role="tab" aria-selected={source === 'canonical'}
          data-testid="bill-source-canonical"
          className={source === 'canonical' ? 'active' : ''}
          onClick={() => setSource('canonical')}>标准三货主航次</button>
        <button type="button" role="tab" aria-selected={source === 'live'}
          data-testid="bill-source-live"
          className={source === 'live' ? 'active' : ''}
          disabled={!archive || !live}
          title={archive ? '按最近一次真实回放分单' : '完成一趟航程后可按本次回放分单'}
          onClick={() => setSource('live')}>本次回放分单</button>
      </div>

      {!bill ? <p className="empty">完成首趟航程后，可按真实回放给同车货主分单；也可先查看标准三货主航次。</p> : <>
        <div className="bill-total" data-testid="bill-total">
          <div className="bill-total-cell">
            <span>真实回放整趟油耗</span>
            <strong data-testid="bill-actual-fuel">{bill.actualFuel.toFixed(2)} <small>u</small></strong>
          </div>
          <div className="bill-total-cell">
            <span>各货主应摊合计</span>
            <strong className="bill-balanced" data-testid="bill-allocated-total">{allocatedDisplay.toFixed(2)} <small>u</small>
              <CheckCircle2 size={15} />
            </strong>
          </div>
        </div>
        <div className="bill-bridge">
          <span>对照可行基准 <b>{bill.benchmarkFuel.toFixed(1)} u</b></span>
          <span className={bill.deviationExtra >= 0 ? 'bridge-dev' : 'bridge-good'}>
            实飞偏离 {bill.deviationExtra >= 0 ? '+' : ''}{bill.deviationExtra.toFixed(2)} u
          </span>
          <span className="bridge-equals">Σ费用 = 实际油耗</span>
        </div>

        <ul className="bill-rows">
          {bill.items.map(item => {
            const displayFee = bill.displayFees[item.parcel.id] ?? item.fee;
            const displayBase = bill.displayBase[item.parcel.id] ?? item.baseShare;
            const displayDev = displayFee - displayBase;
            return <li key={item.parcel.id}>
              <button type="button" className="bill-row" data-testid={`bill-row-${item.parcel.id}`}
                aria-label={`查看 ${item.parcel.owner} ${item.parcel.name} 的费用比对，应摊 ${displayFee.toFixed(2)} u`}
                onClick={() => setOpenId(item.parcel.id)}>
                <span className={'cargo-icon ' + item.parcel.color}><Box size={15} /></span>
                <span className="bill-row-main">
                  <span className="bill-row-name">{item.parcel.name}<small>货主 · {item.parcel.owner}</small></span>
                  <span className="bill-row-sub">{item.parcel.mass.toFixed(1)} t · 基准 {displayBase.toFixed(1)} + 偏离 {displayDev.toFixed(1)} · 共享省 {item.saving.toFixed(1)} u</span>
                </span>
                <span className="bill-row-fee">
                  <strong>{displayFee.toFixed(2)}<small> u</small></strong>
                  <span>点开比对 <ChevronRight size={11} /></span>
                </span>
              </button>
            </li>;
          })}
        </ul>

        <div className="bill-explain">
          <p data-testid="bill-saving-explain">
            <ShieldCheck size={14} className="explain-icon" />
            <span><b>省下的共享部分：</b>
              {bill.items.length} 件单独承运合计 {(bill.items.reduce((sum, item) => sum + item.standaloneCost, 0)).toFixed(1)} u，
              同车最优可行航程 {bill.benchmarkFuel.toFixed(1)} u，共享省下
              <b className="save-num"> {(bill.items.reduce((sum, item) => sum + item.standaloneCost, 0) - bill.benchmarkFuel).toFixed(1)} u</b>
              （含共用船体与一次航迹）。
            </span>
          </p>
          <p data-testid="bill-refuel-explain">
            <Fuel size={14} className="explain-icon" />
            <span>{routeFactText(bill)}</span>
          </p>
          <p data-testid="bill-deviation-explain">
            <Fuel size={14} className="explain-icon" />
            <span>{deviationText(bill)}</span>
          </p>
          <p className={'bill-signature ' + (bill.signature.signed ? 'signed' : 'unsigned')} data-testid="bill-signature">
            <CheckCircle2 size={14} />
            <span>收入仍由真实签收决定：{bill.signature.label}
              {bill.signature.signed ? `，本趟确认运费 +${bill.signature.reward} CR` : '，未签收不计运费收入'}。</span>
          </p>
        </div>

        <details className="bill-method">
          <summary>分摊口径与名称无关性</summary>
          <ul>{bill.notes.map(note => <li key={note}>{note}</li>)}</ul>
        </details>
      </>}
    </div>
    {bill && openId && <BillDetailDialog bill={bill} itemId={openId} onClose={() => setOpenId(null)} />}
  </section>;
}

function routeFactText(bill: FuelBill): ReactNode {
  const cap = bill.context.capacity;
  const refuelName = port(bill.context.refuelPort).name;
  const facts = bill.facts;
  if (bill.source === 'scenario' && bill.parcels.length === 3 && facts.pairs.length === 3) {
    const directValues = facts.pairs.map(p => p.directFuel);
    const min = Math.min(...directValues).toFixed(1);
    const max = Math.max(...directValues).toFixed(1);
    const pairText = facts.pairs.map(p => `${p.label} 直达 ${p.directFuel.toFixed(1)} u`).join('；');
    return <>
      <b>加油点绕行：</b>任意两件同车均可绕过一次{refuelName}——{pairText}，均低于油箱 {cap} u（区间 {min}–{max} u）；
      三件一起直达需 <b className="warn-num">{facts.tripleDirectFuel.toFixed(1)} u</b> &gt; {cap} u，
      <b>不能直达</b>，必须经{refuelName}补给，经停可行航程 {facts.tripleRefuelFuel.toFixed(1)} u（两段各 {bill.benchmark.legs.map(l => l.fuel.toFixed(1)).join(' / ')} u，均不超容）。
    </>;
  }
  const pairText = facts.pairs.map(p => `${p.label}：直达 ${p.directFuel.toFixed(1)} u（${p.directFeasible ? '可行，可绕过加油点' : '超容'}）`).join('；');
  return <>
    <b>停港与直达：</b>对照航程可重选出发时机与停港，订单承诺（{port(bill.commitment.origin).name}→{port(bill.commitment.target).name}，截止 T+{bill.commitment.duration}）照旧。
    {pairText ? ` ${pairText}。` : ''}
    全件组合最优方案为{bill.benchmark.mode === 'direct' ? '直达' : `经${refuelName}补给`}，耗油 {bill.benchmarkFuel.toFixed(1)} u。
  </>;
}

function deviationText(bill: FuelBill): ReactNode {
  const event = bill.actualVoyage.events.find(item => item.label.includes('偏离'));
  if (Math.abs(bill.deviationExtra) < 0.01) {
    return <><b>实飞偏离：</b>真实回放油耗与对照基准一致，无额外偏离耗油；各项费用即 Shapley 基础分摊。</>;
  }
  const sign = bill.deviationExtra > 0 ? '额外耗掉' : '节约';
  return <>
    <b>实飞偏离计划：</b>{event ? `回放中 ${formatTick(event.time)}「${event.label}」，` : ''}
    真实油耗 {bill.actualFuel.toFixed(2)} u 相对对照基准 {bill.benchmarkFuel.toFixed(2)} u {sign}
    <b className={bill.deviationExtra > 0 ? 'warn-num' : 'save-num'}> {Math.abs(bill.deviationExtra).toFixed(2)} u</b>，
    按各件 Shapley 基准占比分摊。
  </>;
}

function formatTick(time: number) {
  return 'T+' + time.toFixed(1).padStart(5, '0');
}
