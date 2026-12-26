import { Activity, CalendarDays, ChartNoAxesCombined } from 'lucide-react';
import { EmptyState } from './components/EmptyState';
import { useWorkspace } from './app/useWorkspace';
import { useState } from 'react';
import { ProgramPanel } from './features/programs/ProgramPanel';
import { DailyPanel } from './features/training/DailyPanel';
import { WeeklyProgressPanel } from './features/training/WeeklyProgressPanel';
import { toTaipeiDateOnly } from './domain/dateOnly';
import { BackupPanel } from './features/backup/BackupPanel';
import { CloudPanel } from './features/cloud/CloudPanel';
import { GoogleConnectionPanel } from './features/sync/GoogleConnectionPanel';

export function App() {
  const workspace = useWorkspace();
  const [unsavedDailyEdit, setUnsavedDailyEdit] = useState(false);
  const [selectedDate, setSelectedDate] = useState(() => toTaipeiDateOnly(new Date()));
  const [progressRefresh, setProgressRefresh] = useState(0);
  const [importRevision, setImportRevision] = useState(0);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const activeProgram = workspace.programs.find((entry) => entry.programId === workspace.activeProgramId)?.program;
  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href={import.meta.env.BASE_URL} aria-label="SprintLog 首頁">
          <span className="brand-mark" aria-hidden="true"><Activity size={22} strokeWidth={2.5} /></span>
          <span>SprintLog</span>
        </a>
        <span className="local-badge">本機優先</span>
      </header>

      <main className="main-content">
        <section className="intro" aria-labelledby="page-title">
          <p className="eyebrow">SPRINT TRAINING LOG</p>
          <h1 id="page-title">每一次訓練，<br /><span>都看得見進步。</span></h1>
          <p className="intro-copy">記下每天實際完成的重訓，清楚掌握每週十一種肌群的訓練進度。</p>
        </section>

        {workspace.error && <p role="alert" className="error-box">{workspace.error}</p>}
        {!workspace.services && !workspace.error && <p role="status">正在載入本機資料…</p>}
        {workspace.services && <>
          {workspace.programs.length === 0 && <EmptyState />}
          <ProgramPanel
            service={workspace.services.programs}
            programs={workspace.programs}
            activeProgramId={workspace.activeProgramId}
            onChange={workspace.refresh}
            beforeProgramChange={() => {
              if (unsavedDailyEdit && !window.confirm('當日編輯尚未儲存，確定切換週期？')) return false;
              setUnsavedDailyEdit(false);
              setSelectedDate(toTaipeiDateOnly(new Date()));
              return true;
            }}
          />
          {activeProgram && <WeeklyProgressPanel program={activeProgram} selectedDate={selectedDate}
            service={workspace.services.training} refreshToken={progressRefresh} />}
          {activeProgram && <DailyPanel key={`${activeProgram.programId}:${importRevision}`} program={activeProgram}
            service={workspace.services.training} onUnsavedChange={setUnsavedDailyEdit}
            onDateChange={setSelectedDate} onRecordSaved={() => setProgressRefresh((current) => current + 1)} />}
          <BackupPanel service={workspace.services.backup}
            beforeImport={() => !unsavedDailyEdit || window.confirm('當日編輯尚未儲存，確定匯入備份？')}
            onImported={async () => {
              await workspace.refresh();
              setUnsavedDailyEdit(false);
              setImportRevision((current) => current + 1);
              setProgressRefresh((current) => current + 1);
            }} />
          <CloudPanel repository={workspace.services.repository} backup={workspace.services.backup}
            refreshToken={progressRefresh + importRevision} onRestored={async () => {
              await workspace.refresh();
              setImportRevision((current) => current + 1);
              setProgressRefresh((current) => current + 1);
            }} />
          {import.meta.env.VITE_ENABLE_LEGACY_GOOGLE_MIGRATION === 'true' && import.meta.env.VITE_GOOGLE_CLIENT_ID
            && <details className="legacy-migration" onToggle={(event) => setLegacyOpen(event.currentTarget.open)}>
            <summary>從舊 Google 試算表補回紀錄</summary>
            {legacyOpen && <GoogleConnectionPanel migrationOnly repository={workspace.services.repository} backup={workspace.services.backup}
              refreshToken={progressRefresh + importRevision} onRestored={async () => {
                await workspace.refresh();
                setImportRevision((current) => current + 1);
                setProgressRefresh((current) => current + 1);
              }} />}
          </details>}
        </>}

        <section className="feature-strip" aria-label="功能概覽">
          <div className="feature-item"><CalendarDays size={19} aria-hidden="true" /><span>按日期查看課表</span></div>
          <div className="feature-item"><ChartNoAxesCombined size={19} aria-hidden="true" /><span>追蹤每週完成組數</span></div>
        </section>
      </main>

      <footer className="site-footer">你的訓練紀錄，從今天開始。</footer>
    </div>
  );
}
