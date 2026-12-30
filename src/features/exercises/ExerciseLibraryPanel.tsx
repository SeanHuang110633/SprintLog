import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateExerciseInput, TrainingRepository } from '../../db/repository';
import {
  buildExerciseLibraryExport,
  findSimilarExercises,
  searchExercises,
} from '../../domain/exercises';
import { MUSCLE_GROUPS, MUSCLE_LABELS } from '../../domain/types';
import type { ExerciseDefinition, MuscleGroup } from '../../domain/types';

type Props = Readonly<{
  repository: TrainingRepository;
  library: readonly ExerciseDefinition[];
  onChanged: () => Promise<void>;
}>;

export function ExerciseLibraryPanel({ repository, library, onChanged }: Props) {
  const [query, setQuery] = useState('');
  const [muscle, setMuscle] = useState<MuscleGroup | 'all'>('all');
  const [scope, setScope] = useState<'active' | 'builtin' | 'custom' | 'inactive'>('active');
  const [adding, setAdding] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Form state for add / edit
  const [name, setName] = useState('');
  const [englishName, setEnglishName] = useState('');
  const [primaryMuscle, setPrimaryMuscle] = useState<MuscleGroup>('chest');
  const [equipment, setEquipment] = useState('');
  const [aliasesText, setAliasesText] = useState('');

  const filtered = useMemo(() => {
    const base = searchExercises(library, { query, muscle, includeInactive: true });
    return base.filter((item) => {
      if (scope === 'active') return item.isActive;
      if (scope === 'builtin') return !item.isCustom && item.isActive;
      if (scope === 'custom') return item.isCustom && item.isActive;
      return !item.isActive;
    });
  }, [library, query, muscle, scope]);

  const similar = useMemo(
    () => (adding && name.trim() ? findSimilarExercises(library, name) : []),
    [adding, library, name],
  );

  const activeCount = library.filter((item) => item.isActive).length;
  const customCount = library.filter((item) => item.isCustom).length;

  function openAdd() {
    setEditingKey(null);
    setName('');
    setEnglishName('');
    setPrimaryMuscle(muscle === 'all' ? 'chest' : muscle);
    setEquipment('');
    setAliasesText('');
    setError('');
    setMessage('');
    setAdding(true);
  }

  function openEdit(item: ExerciseDefinition) {
    setAdding(false);
    setEditingKey(item.exerciseKey);
    setName(item.name);
    setEnglishName(item.englishName ?? '');
    setPrimaryMuscle(item.primaryMuscle);
    setEquipment(item.equipment ?? '');
    setAliasesText(item.aliases.join('、'));
    setError('');
    setMessage('');
  }

  function closeForm() {
    setAdding(false);
    setEditingKey(null);
    setError('');
  }

  async function submitAdd(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const input: CreateExerciseInput = {
        name,
        ...(englishName.trim() ? { englishName } : {}),
        primaryMuscle,
        ...(equipment.trim() ? { equipment } : {}),
        aliases: aliasesText.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean),
      };
      const created = await repository.createCustomExercise(input);
      await onChanged();
      setAdding(false);
      setMessage(`已新增自訂動作「${created.name}」（識別碼：${created.exerciseKey}）。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '新增失敗');
    } finally {
      setBusy(false);
    }
  }

  async function submitEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingKey) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const updated = await repository.updateExerciseDefinition(editingKey, {
        name,
        englishName,
        primaryMuscle,
        equipment,
        aliases: aliasesText.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean),
      });
      await onChanged();
      setEditingKey(null);
      setMessage(`已更新動作「${updated.name}」（識別碼 ${updated.exerciseKey} 維持不變）。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '更新失敗');
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(item: ExerciseDefinition) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await repository.setExerciseActive(item.exerciseKey, !item.isActive);
      await onChanged();
      setMessage(item.isActive
        ? `已停用「${item.name}」（歷史紀錄不受影響）。`
        : `已重新啟用「${item.name}」。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '狀態更新失敗');
    } finally {
      setBusy(false);
    }
  }

  async function deleteUnused(item: ExerciseDefinition) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await repository.deleteCustomExerciseIfUnused(item.exerciseKey);
      await onChanged();
      setMessage(`已刪除未使用的自訂動作「${item.name}」。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '刪除失敗');
    } finally {
      setBusy(false);
    }
  }

  function exportLibraryJson() {
    const payload = buildExerciseLibraryExport(library);
    const json = JSON.stringify(payload, null, 2);
    try {
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `sprintlog-exercise-library-${payload.exportedAt.slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      // Fallback in non-browser environments
    }
    setMessage(`已匯出 ${payload.exercises.length} 個啟用中動作（可供 AI 生成下一週期課表參考）。`);
    setError('');
  }

  return (
    <section className="panel" aria-labelledby="exercise-library-heading">
      <div className="weekly-heading-row">
        <div>
          <h2 id="exercise-library-heading">動作資料庫</h2>
          <p className="muted">共 {activeCount} 個啟用動作（內建 27 · 自訂 {customCount}）· 所有重訓週期共用</p>
        </div>
        <div className="button-row exercise-actions">
          <button type="button" className="subtle-button" onClick={openAdd} disabled={busy}>+ 新增動作</button>
          <button type="button" className="subtle-button" onClick={exportLibraryJson} disabled={busy}>匯出動作 JSON</button>
        </div>
      </div>

      {adding && (
        <form className="exercise-form" onSubmit={submitAdd} aria-label="新增動作資料庫項目">
          <h4>新增自訂動作</h4>
          <div className="form-grid two-column">
            <label>動作名稱（必填）<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
            <label>
              主要肌群（必填）
              <select value={primaryMuscle} onChange={(e) => setPrimaryMuscle(e.target.value as MuscleGroup)}>
                {MUSCLE_GROUPS.map((m) => <option key={m} value={m}>{MUSCLE_LABELS[m]}</option>)}
              </select>
            </label>
            <label>英文名稱（選填）<input value={englishName} onChange={(e) => setEnglishName(e.target.value)} /></label>
            <label>使用器材（選填）<input value={equipment} onChange={(e) => setEquipment(e.target.value)} /></label>
          </div>
          <label className="note-field">
            搜尋別名（選填，以逗號或頓號分隔）
            <input value={aliasesText} onChange={(e) => setAliasesText(e.target.value)} placeholder="例如：機械胸推、Chest Press" />
          </label>
          {similar.length > 0 && (
            <div className="notice">
              <p>相似既有動作提醒：{similar.slice(0, 3).map((s) => `${s.exercise.name}（${MUSCLE_LABELS[s.exercise.primaryMuscle]}）`).join('、')}。請確認是否需要另建新動作。</p>
            </div>
          )}
          <div className="button-row">
            <button type="submit" disabled={busy}>建立自訂動作</button>
            <button type="button" className="subtle-button" onClick={closeForm} disabled={busy}>取消</button>
          </div>
        </form>
      )}

      {editingKey && (
        <form className="exercise-form" onSubmit={submitEdit} aria-label="編輯動作資料庫項目">
          <h4>編輯動作（識別碼固定：{editingKey}）</h4>
          <div className="form-grid two-column">
            <label>動作名稱<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
            <label>
              主要肌群
              <select value={primaryMuscle} onChange={(e) => setPrimaryMuscle(e.target.value as MuscleGroup)}>
                {MUSCLE_GROUPS.map((m) => <option key={m} value={m}>{MUSCLE_LABELS[m]}</option>)}
              </select>
            </label>
            <label>英文名稱<input value={englishName} onChange={(e) => setEnglishName(e.target.value)} /></label>
            <label>使用器材<input value={equipment} onChange={(e) => setEquipment(e.target.value)} /></label>
          </div>
          <label className="note-field">
            搜尋別名（以逗號或頓號分隔）
            <input value={aliasesText} onChange={(e) => setAliasesText(e.target.value)} />
          </label>
          <div className="button-row">
            <button type="submit" disabled={busy}>保存動作設定</button>
            <button type="button" className="subtle-button" onClick={closeForm} disabled={busy}>取消</button>
          </div>
        </form>
      )}

      {message && <p role="status" className="success-box">{message}</p>}
      {error && <p role="alert" className="error-box">{error}</p>}

      <details className="library-details">
        <summary>管理全部動作（搜尋、編輯別名、停用）</summary>
        <div className="form-grid two-column">
          <label>
            搜尋動作
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="中文、英文、別名或識別碼"
            />
          </label>
          <label>
            肌群篩選
            <select value={muscle} onChange={(e) => setMuscle(e.target.value as MuscleGroup | 'all')}>
              <option value="all">全部肌群</option>
              {MUSCLE_GROUPS.map((m) => <option key={m} value={m}>{MUSCLE_LABELS[m]}</option>)}
            </select>
          </label>
        </div>

        <div className="muscle-chips" role="group" aria-label="動作分類篩選">
          {([
            ['active', '全部啟用'],
            ['builtin', '內建動作'],
            ['custom', '自訂動作'],
            ['inactive', '已停用'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`chip-btn${scope === key ? ' is-selected' : ''}`}
              onClick={() => setScope(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="library-list">
          {filtered.length === 0 ? (
            <p className="muted">沒有符合條件的動作。</p>
          ) : (
            filtered.map((item) => (
              <article key={item.exerciseKey} className={`exercise-card${!item.isActive ? ' removed' : ''}`}>
                <div className="exercise-row">
                  <div className="exercise-info">
                    <div className="exercise-title">
                      <strong>{item.name}</strong>
                      {item.englishName && <span>{item.englishName}</span>}
                      <span className="pill-badge">{MUSCLE_LABELS[item.primaryMuscle]}</span>
                      <span className="pill-badge">{item.isCustom ? '自訂' : '內建'}</span>
                      {!item.isActive && <span className="pill-badge">已停用</span>}
                    </div>
                    <p className="muted library-meta">
                      Key：{item.exerciseKey}
                      {item.aliases.length > 0 ? ` · 別名：${item.aliases.join('、')}` : ''}
                    </p>
                  </div>
                  <div className="button-row exercise-actions">
                    <button type="button" className="subtle-button compact-btn" onClick={() => openEdit(item)} disabled={busy}>
                      編輯
                    </button>
                    <button type="button" className="subtle-button compact-btn" onClick={() => { void toggleActive(item); }} disabled={busy}>
                      {item.isActive ? '停用' : '重新啟用'}
                    </button>
                    {item.isCustom && (
                      <button type="button" className="subtle-button compact-btn" onClick={() => { void deleteUnused(item); }} disabled={busy}>
                        刪除
                      </button>
                    )}
                  </div>
                </div>
              </article>
            ))
          )}
        </div>
      </details>
    </section>
  );
}
