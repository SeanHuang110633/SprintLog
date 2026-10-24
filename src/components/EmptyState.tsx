import { ClipboardList } from 'lucide-react';

export function EmptyState() {
  return (
    <section className="empty-card" aria-labelledby="empty-title">
      <div className="empty-icon" aria-hidden="true"><ClipboardList size={27} strokeWidth={1.8} /></div>
      <div>
        <p className="card-kicker">尚無訓練週期</p>
        <h2 id="empty-title">準備好開始記錄了嗎？</h2>
        <p className="card-copy">匯入訓練課表後，就能逐日記錄完成內容，並查看一週的訓練組數。</p>
        <p className="coming-soon">課表匯入功能建置中</p>
      </div>
    </section>
  );
}
