import { Activity, CalendarDays, ChartNoAxesCombined } from 'lucide-react';
import { EmptyState } from './components/EmptyState';

export function App() {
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
          <p className="intro-copy">記下每天實際完成的重訓，清楚掌握每週八大肌群的訓練進度。</p>
        </section>

        <EmptyState />

        <section className="feature-strip" aria-label="功能概覽">
          <div className="feature-item"><CalendarDays size={19} aria-hidden="true" /><span>按日期查看課表</span></div>
          <div className="feature-item"><ChartNoAxesCombined size={19} aria-hidden="true" /><span>追蹤每週完成組數</span></div>
        </section>
      </main>

      <footer className="site-footer">你的訓練紀錄，從今天開始。</footer>
    </div>
  );
}
