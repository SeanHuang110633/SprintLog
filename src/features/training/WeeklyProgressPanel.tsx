import { useEffect, useState } from 'react';
import { getWeekRange } from '../../domain/dateOnly';
import { getWeeklyProgress } from '../../domain/progress';
import type { MuscleProgress } from '../../domain/progress';
import { MUSCLE_GROUPS } from '../../domain/types';
import type { MuscleGroup, Program } from '../../domain/types';
import type { TrainingService } from './service';

const MUSCLE_LABELS: Record<MuscleGroup, string> = {
  chest: '胸', back: '背', biceps: '二頭肌', triceps: '三頭肌',
  quads: '股四頭肌', hamstrings: '腿後肌', shoulders: '肩', core: '核心',
};

type Props = Readonly<{
  program: Program;
  selectedDate: string;
  service: TrainingService;
  refreshToken: number;
}>;

export function WeeklyProgressPanel({ program, selectedDate, service, refreshToken }: Props) {
  const week = getWeekRange(selectedDate);
  const { startDate, endDate } = week;
  const key = `${program.programId}:${startDate}:${refreshToken}`;
  const [loaded, setLoaded] = useState<{ key: string; progress: readonly MuscleProgress[] } | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const progress = loaded?.key === key ? loaded.progress : null;

  useEffect(() => {
    let active = true;
    void service.getWeeklyProgressExpanded().then(
      (value) => { if (active) setExpanded(value); },
      (reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : '無法載入顯示偏好'); },
    );
    return () => { active = false; };
  }, [service]);

  useEffect(() => {
    let active = true;
    void service.listDailyRecords(program.programId, startDate, endDate).then(
      (records) => { if (active) { setLoaded({ key, progress: getWeeklyProgress(program, records, { startDate, endDate }) }); setError(null); } },
      (reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : '無法讀取本週紀錄'); },
    );
    return () => { active = false; };
  }, [service, program, startDate, endDate, key]);

  async function toggle() {
    const next = !expanded;
    try {
      await service.setWeeklyProgressExpanded(next);
      setExpanded(next);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '無法保存顯示偏好');
    }
  }

  return <section className="panel weekly-panel" aria-labelledby="weekly-heading">
    <div className="weekly-heading-row">
      <div><h2 id="weekly-heading">本週組數</h2><p className="muted">{week.startDate} ～ {week.endDate}（週一至週日）</p></div>
      <button type="button" className="subtle-button" aria-expanded={expanded} aria-controls="weekly-progress-list" onClick={toggle}>
        {expanded ? '收合本週組數 ▴' : '展開本週組數 ▾'}
      </button>
    </div>
    {error && <p role="alert" className="error-box">{error}</p>}
    {expanded && <div id="weekly-progress-list">
      {!progress ? <p role="status">正在計算本週組數…</p> :
        <div className="progress-grid">{MUSCLE_GROUPS.map((muscle) => {
          const item = progress.find((entry) => entry.muscle === muscle)!;
          const percent = item.achievementRate === null ? null : Math.round(item.achievementRate * 100);
          return <div className="muscle-progress" key={muscle}>
            <div className="muscle-progress-header"><strong>{MUSCLE_LABELS[muscle]}</strong><span>{item.completedSets} / {item.plannedSets} 組</span></div>
            {percent === null ? <span className="no-target">— 無目標</span> : <>
              <div className="progress-track" role="progressbar" aria-label={`${MUSCLE_LABELS[muscle]}達成率`}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percent)}
                aria-valuetext={`${item.completedSets} / ${item.plannedSets} 組，${percent}%`}>
                <span style={{ width: `${(item.barFraction ?? 0) * 100}%` }} />
              </div>
              <span className="progress-percent">{percent}%</span>
            </>}
          </div>;
        })}</div>}
    </div>}
  </section>;
}
