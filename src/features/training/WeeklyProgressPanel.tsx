import { useEffect, useMemo, useState } from 'react';
import { addCalendarDays, getWeekRange } from '../../domain/dateOnly';
import { getCycleWeeklyProgress } from '../../domain/progress';
import type { MuscleProgress } from '../../domain/progress';
import { getWeeklyRunningStats } from '../../domain/running';
import type { WeeklyRunningStats } from '../../domain/running';
import { isRunningProgram, isStrengthProgram, MUSCLE_GROUPS, MUSCLE_LABELS } from '../../domain/types';
import type { DateOnly, Program } from '../../domain/types';
import type { TrainingService } from './service';

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;

type Props = Readonly<{
  program: Program;
  cyclePrograms?: readonly Program[];
  selectedDate: string;
  onSelectDate?: (date: DateOnly) => void;
  service: TrainingService;
  refreshToken: number;
}>;

export function WeeklyProgressPanel({
  program,
  cyclePrograms,
  selectedDate,
  onSelectDate,
  service,
  refreshToken,
}: Props) {
  const programs = useMemo(
    () => (cyclePrograms && cyclePrograms.length > 0 ? cyclePrograms : [program]),
    [cyclePrograms, program],
  );
  const strengthPrograms = useMemo(() => programs.filter(isStrengthProgram), [programs]);
  const runningPrograms = useMemo(() => programs.filter(isRunningProgram), [programs]);

  const week = getWeekRange(selectedDate);
  const { startDate, endDate } = week;
  const programIdsKey = programs.map((item) => item.programId).join(',');
  const key = `${programIdsKey}:${startDate}:${refreshToken}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    progress: readonly MuscleProgress[];
    runningStats: WeeklyRunningStats | null;
  } | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const progress = loaded?.key === key ? loaded.progress : null;
  const runningStats = loaded?.key === key ? loaded.runningStats : null;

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
    const ids = programs.map((item) => item.programId);
    void service.listCycleDailyRecords(ids, startDate, endDate).then(
      (records) => {
        if (!active) return;
        const muscleProgress = getCycleWeeklyProgress(programs, records, { startDate, endDate });
        const runStats = runningPrograms.length > 0
          ? getWeeklyRunningStats(runningPrograms, records, { startDate, endDate })
          : null;
        setLoaded({ key, progress: muscleProgress, runningStats: runStats });
        setError(null);
      },
      (reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : '無法讀取本週紀錄'); },
    );
    return () => { active = false; };
  }, [service, programs, runningPrograms, startDate, endDate, key]);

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

  const weekDays = useMemo(() => (
    WEEKDAY_LABELS.map((weekday, idx) => {
      const date = addCalendarDays(startDate, idx);
      const strengthTitles = strengthPrograms.flatMap((p) => p.sessions.filter((s) => s.date === date).map((s) => s.title));
      const runningTitles = runningPrograms.flatMap((p) => p.sessions.filter((s) => s.date === date).map((s) => s.title));
      const isMissingRunDate = runningPrograms.some((p) => p.missingPlanDates?.includes(date));
      return { date, weekday, strengthTitles, runningTitles, isMissingRunDate };
    })
  ), [startDate, strengthPrograms, runningPrograms]);

  return <section className="panel weekly-panel" aria-labelledby="weekly-heading">
    <div className="weekly-heading-row">
      <div>
        <h2 id="weekly-heading">本週組數</h2>
        <p className="muted">{week.startDate} ～ {week.endDate}（週一至週日）</p>
      </div>
      <button type="button" className="subtle-button" aria-expanded={expanded} aria-controls="weekly-progress-list" onClick={toggle}>
        {expanded ? '收合本週組數 ▴' : '展開本週組數 ▾'}
      </button>
    </div>
    {error && <p role="alert" className="error-box">{error}</p>}
    {expanded && <div id="weekly-progress-list">
      {runningPrograms.length > 0 && (
        <div className="week-calendar" aria-label="本週課表日曆">
          {weekDays.map((day) => {
            const active = day.date === selectedDate;
            const hasAny = day.strengthTitles.length > 0 || day.runningTitles.length > 0 || day.isMissingRunDate;
            return (
              <button
                key={day.date}
                type="button"
                className={`week-day-chip${active ? ' is-active' : ''}`}
                onClick={() => onSelectDate?.(day.date)}
              >
                <span className="week-day-head">週{day.weekday} · {day.date.slice(5)}</span>
                {day.strengthTitles.map((title, idx) => (
                  <span key={`s-${idx}`} className="week-day-tag">{title}</span>
                ))}
                {day.runningTitles.map((title, idx) => (
                  <span key={`r-${idx}`} className="week-day-tag is-run">{title}</span>
                ))}
                {day.isMissingRunDate && day.runningTitles.length === 0 && (
                  <span className="week-day-tag is-missing">跑課未確認</span>
                )}
                {!hasAny && <span className="week-day-empty">—</span>}
              </button>
            );
          })}
        </div>
      )}

      {!progress ? <p role="status">正在計算本週組數…</p> : <>
        {strengthPrograms.length > 0 && (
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
          })}</div>
        )}

        {runningStats && (
          <div className="running-weekly-summary" aria-label="本週跑動統計">
            <h3>本週跑動統計</h3>
            <div className="running-stat-cards">
              <div className="running-stat-card">
                <span className="muted">跑課完成堂數</span>
                <strong>{runningStats.completedSessions} / {runningStats.plannedSessions} 堂</strong>
              </div>
              <div className="running-stat-card">
                <span className="muted">主跑量（實際／預計）</span>
                <strong>
                  {runningStats.actualMainDistanceM} / {runningStats.plannedMainDistanceM} m
                  {runningStats.hasIndeterminatePlan ? '（含未確定區間）' : ''}
                </strong>
              </div>
            </div>

            {runningStats.categories.length > 0 && (
              <div className="running-category-list">
                {runningStats.categories.map((cat) => (
                  <div className="running-category-row" key={cat.category}>
                    <strong>{cat.category}</strong>
                    <span>{cat.completedSessions} / {cat.plannedSessions} 堂 · {cat.actualMainDistanceM} / {cat.plannedMainDistanceM} m</span>
                  </div>
                ))}
              </div>
            )}

            {runningStats.unplannedSessions > 0 && (
              <p className="muted">
                未排課補登：{runningStats.unplannedCompletedSessions} / {runningStats.unplannedSessions} 堂（實跑 {runningStats.unplannedActualDistanceM} m，不計入原訂分母）
              </p>
            )}

            {runningStats.timings.length > 0 && (
              <div className="running-timings">
                <h4>計時摘要（同距離／同段）</h4>
                {runningStats.timings.map((stat) => (
                  <p className="muted" key={stat.key}>
                    <strong>{stat.label}</strong>：最快 {stat.fastestSec} 秒 · 平均 {stat.averageSec} 秒（{stat.count} 趟）
                    {stat.targetRange && stat.onTargetCount !== undefined
                      ? ` · 達標 ${stat.onTargetCount} / ${stat.count}（目標 ${stat.targetRange[0]}–${stat.targetRange[1]} 秒）`
                      : ''}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </>}
    </div>}
  </section>;
}
