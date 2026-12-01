import { useEffect, useMemo, useState } from 'react';
import { Pause, Play, Rewind } from 'lucide-react';
import type { PortId, Voyage } from '../../../shared/document';
import { round } from '../../../shared/geometry';
import { formatTime } from '../../../shared/time';
import { OrbitCanvas } from '../../orbits/ui/OrbitCanvas';
import { FlightEvents } from '../../replay/ui/FlightEvents';
import { sampleVoyage } from '../../replay/lib/sample';
import { endTime, startTime } from '../../replay/model/playback';
import { measureVoyageFuel } from '../lib/routes';

interface Props {
  voyage: Voyage;
  target?: PortId | null;
  /** 是否显示事件列表（弹窗内默认显示） */
  showEvents?: boolean;
  testId?: string;
}

/** 账单比对用的小型真实回放：自带播放/ seek，复用主航图与事件列表。 */
export function MiniReplay({ voyage, target = null, showEvents = true, testId }: Props) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const start = startTime(voyage);
  const end = endTime(voyage);
  const time = cursor ?? end;
  const frame = useMemo(() => sampleVoyage(voyage, time), [voyage, time]);
  const trail = useMemo(
    () => [...voyage.frames.filter(point => point.time < time), frame],
    [voyage, time, frame],
  );
  const fuelUsed = useMemo(() => measureVoyageFuel(voyage), [voyage]);

  useEffect(() => {
    setCursor(null);
    setPlaying(false);
  }, [voyage]);

  useEffect(() => {
    if (!playing) return;
    let previous = performance.now();
    let animation = 0;
    const advance = (now: number) => {
      const elapsed = now - previous;
      previous = now;
      setCursor(value => {
        const next = Math.min(end, (value ?? start) + elapsed * 0.025);
        return next;
      });
      animation = requestAnimationFrame(advance);
    };
    animation = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(animation);
  }, [playing, start, end]);

  useEffect(() => {
    if (cursor !== null && cursor >= end) setPlaying(false);
  }, [cursor, end]);

  const seek = (value: number | null) => {
    setPlaying(false);
    setCursor(value);
  };

  return <div className="mini-replay" data-testid={testId}>
    <div className="mini-replay-controls">
      <button type="button" title="跳至起航" aria-label="跳至起航" onClick={() => seek(start)}><Rewind size={14} /></button>
      <button type="button" title={playing ? '暂停' : '播放'} aria-label={playing ? '暂停回放' : '播放回放'}
        onClick={() => { if (cursor === null || cursor >= end) setCursor(start); setPlaying(!playing); }}>
        {playing ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <span className="numeric">{formatTime(time)}</span>
      <span className="mini-fuel">累计耗油 <strong>{round(fuelUsed, 2)} u</strong> · 存量 {round(frame.fuel)} u</span>
    </div>
    <input type="range" min={start} max={end} step="any" value={time} aria-label="回放进度"
      onChange={event => seek(event.currentTarget.valueAsNumber)} />
    <div className="mini-map"><OrbitCanvas time={time} target={target ?? voyage.order.target} ship={frame} trail={trail} forecast={false} /></div>
    {showEvents && <div className="mini-events"><FlightEvents events={voyage.events} time={time} onSeek={seek} /></div>}
  </div>;
}
