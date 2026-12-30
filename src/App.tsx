import { Activity, CalendarDays, ChartNoAxesCombined } from 'lucide-react';
import { EmptyState } from './components/EmptyState';
import { useWorkspace } from './app/useWorkspace';
import { useState } from 'react';
import { ProgramPanel } from './features/programs/ProgramPanel';
import { DailyPanel } from './features/training/DailyPanel';
import { WeeklyProgressPanel } from './features/training/WeeklyProgressPanel';
import { toTaipeiDateOnly } from './domain/dateOnly';
import { BackupPanel } from './features/backup/BackupPanel';
import type { CloudApi } from './features/cloud/api';
import { CloudPanel } from './features/cloud/CloudPanel';
import { ExerciseLibraryPanel } from './features/exercises/ExerciseLibraryPanel';
import { GoogleConnectionPanel } from './features/sync/GoogleConnectionPanel';

type AppProps = Readonly<{
  cloudApi?: CloudApi;
}>;

export function App({ cloudApi }: AppProps = {}) {
  const workspace = useWorkspace(cloudApi);
  const [unsavedDailyEdit, setUnsavedDailyEdit] = useState(false);
  const [selectedDate, setSelectedDate] = useState(() => toTaipeiDateOnly(new Date()));
  const [progressRefresh, setProgressRefresh] = useState(0);
  const [importRevision, setImportRevision] = useState(0);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const activeProgram = workspace.activeProgram;
  const activeCyclePrograms = workspace.activeCyclePrograms;

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href={import.meta.env.BASE_URL} aria-label="SprintLog 首頁">
          <span className="brand-mark" aria-hidden="true"><Activity size={20} strokeWidth={2.25} /></span>
          <h1 className="brand-title">SprintLog</h1>
        </a>
        <span className="local-badge">本機優先</span>
      </header>

      <main className="main-content">
        {workspace.error && <p role="alert" className="error-box">{workspace.error}</p>}
        {!workspace.services && !workspace.error && (
          <p role="status">
            {workspace.authStatus === 'checking' ? '正在確認雲端帳戶身分與本機資料…' : '正在載入本機資料…'}
          </p>
        )}
        {workspace.services && <>
          {workspace.authMessage && !workspace.workspaceLocked && (
            <p role="status" className="notice">{workspace.authMessage}</p>
          )}
          {workspace.workspaceLocked ? (
            <section className="panel" role="alert" aria-labelledby="workspace-lock-heading">
              <h2 id="workspace-lock-heading">
                {workspace.authStatus === 'auth_required'
                  ? '需要重新登入 Cloudflare Access'
                  : workspace.authStatus === 'verify_failed'
                    ? '雲端身分驗證暫時失敗'
                    : '本機訓練工作區已鎖定'}
              </h2>
              <p className="card-copy">
                {workspace.authMessage ?? (
                  <>
                    目前登入帳戶（<strong>{workspace.activeUserId}</strong>）與此裝置本機訓練資料擁有者（<strong>{workspace.localOwnerUserId}</strong>）不一致。
                    為保護原帳戶的私人課表、每日紀錄與本機備份快照，已暫停讀取、修改、匯出與還原原帳戶資料。
                  </>
                )}
              </p>
              <div className="button-row">
                <button type="button" onClick={() => { void workspace.recheckIdentity(); }}>
                  重新確認身分
                </button>
              </div>
              {workspace.localOwnerUserId && (
                <p className="muted" style={{ marginTop: 10 }}>
                  原帳戶（<strong>{workspace.localOwnerUserId}</strong>）於真正離線狀態或重新驗證登入後仍可正常存取本機資料。
                </p>
              )}
            </section>
          ) : (
            <>
              {workspace.programs.length === 0 && <EmptyState />}
              <ProgramPanel
                service={workspace.services.programs}
                programs={workspace.programs}
                cycles={workspace.cycles}
                activeProgramId={workspace.activeProgramId}
                activeCycleId={workspace.activeCycleId}
                exerciseLibrary={workspace.exerciseLibrary}
                recentExerciseKeys={workspace.recentExerciseKeys}
                onCreateCustomExercise={async (input) => {
                  const created = await workspace.services!.repository.createCustomExercise(input);
                  await workspace.refresh();
                  return created;
                }}
                onChange={async () => {
                  await workspace.refresh();
                  setImportRevision((current) => current + 1);
                  setProgressRefresh((current) => current + 1);
                }}
                beforeProgramChange={() => {
                  if (unsavedDailyEdit && !window.confirm('當日編輯尚未儲存，確定切換週期？')) return false;
                  setUnsavedDailyEdit(false);
                  setSelectedDate(toTaipeiDateOnly(new Date()));
                  return true;
                }}
              />
              {activeProgram && <WeeklyProgressPanel
                program={activeProgram}
                cyclePrograms={activeCyclePrograms}
                selectedDate={selectedDate}
                onSelectDate={(nextDate) => {
                  if (unsavedDailyEdit && !window.confirm('當日編輯尚未儲存，確定離開？')) return;
                  setUnsavedDailyEdit(false);
                  setSelectedDate(nextDate);
                }}
                service={workspace.services.training}
                refreshToken={progressRefresh}
              />}
              {activeProgram && <DailyPanel
                key={`${workspace.activeCycleId ?? activeProgram.programId}:${importRevision}`}
                program={activeProgram}
                cyclePrograms={activeCyclePrograms}
                selectedDate={selectedDate}
                service={workspace.services.training}
                exerciseLibrary={workspace.exerciseLibrary}
                recentExerciseKeys={workspace.recentExerciseKeys}
                onCreateCustomExercise={async (input) => {
                  const created = await workspace.services!.repository.createCustomExercise(input);
                  await workspace.refresh();
                  return created;
                }}
                onUnsavedChange={setUnsavedDailyEdit}
                onDateChange={setSelectedDate}
                onRecordSaved={() => {
                  setProgressRefresh((current) => current + 1);
                  void workspace.refresh();
                }}
              />}
            </>
          )}
          <ExerciseLibraryPanel
            key={`exlib:${workspace.activeUserId}`}
            repository={workspace.services.repository}
            library={workspace.exerciseLibrary}
            onChanged={async () => {
              await workspace.refresh();
              setProgressRefresh((current) => current + 1);
            }}
          />
          <section className="panel data-sync-panel" aria-labelledby="data-sync-heading">
            <h2 id="data-sync-heading">備份與雲端同步</h2>
            <div className="data-sync-sections">
              <CloudPanel embedded repository={workspace.services.repository} backup={workspace.services.backup}
                api={workspace.cloudApi}
                workspaceLocked={workspace.workspaceLocked}
                refreshToken={progressRefresh + importRevision}
                onAccountChanged={async () => {
                  await workspace.recheckIdentity();
                  setProgressRefresh((current) => current + 1);
                }}
                onRestored={async () => {
                  await workspace.refresh();
                  setImportRevision((current) => current + 1);
                  setProgressRefresh((current) => current + 1);
                }} />
              {!workspace.workspaceLocked && (
                <BackupPanel embedded service={workspace.services.backup}
                  beforeImport={() => !unsavedDailyEdit || window.confirm('當日編輯尚未儲存，確定匯入備份？')}
                  onImported={async () => {
                    await workspace.refresh();
                    setUnsavedDailyEdit(false);
                    setImportRevision((current) => current + 1);
                    setProgressRefresh((current) => current + 1);
                  }} />
              )}
            </div>
          </section>
          {!workspace.workspaceLocked && import.meta.env.VITE_ENABLE_LEGACY_GOOGLE_MIGRATION === 'true' && import.meta.env.VITE_GOOGLE_CLIENT_ID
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
