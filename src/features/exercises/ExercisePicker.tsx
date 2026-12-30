import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateExerciseInput } from '../../db/repository';
import { findSimilarExercises, searchExercises } from '../../domain/exercises';
import { MUSCLE_GROUPS, MUSCLE_LABELS } from '../../domain/types';
import type { ExerciseDefinition, MuscleGroup } from '../../domain/types';

type Props = Readonly<{
  open: boolean;
  title?: string;
  library: readonly ExerciseDefinition[];
  recentKeys?: readonly string[];
  initialQuery?: string;
  initialMuscle?: MuscleGroup | 'all';
  onSelect: (exercise: ExerciseDefinition) => void;
  onCreateCustom?: (input: CreateExerciseInput) => Promise<ExerciseDefinition>;
  onClose: () => void;
}>;

export function ExercisePicker({
  open,
  title = '選擇訓練動作',
  library,
  recentKeys = [],
  initialQuery = '',
  initialMuscle = 'all',
  onSelect,
  onCreateCustom,
  onClose,
}: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [muscle, setMuscle] = useState<MuscleGroup | 'all'>(initialMuscle);
  const [creating, setCreating] = useState(false);

  // Inline custom creation form state
  const [newName, setNewName] = useState('');
  const [newEnglishName, setNewEnglishName] = useState('');
  const [newPrimaryMuscle, setNewPrimaryMuscle] = useState<MuscleGroup>(initialMuscle === 'all' ? 'chest' : initialMuscle);
  const [newSecondaryMuscles, setNewSecondaryMuscles] = useState<readonly MuscleGroup[]>([]);
  const [newEquipment, setNewEquipment] = useState('');
  const [newAliasesText, setNewAliasesText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const results = useMemo(
    () => searchExercises(library, { query, muscle, includeInactive: false, recentKeys }),
    [library, query, muscle, recentKeys],
  );

  const similarMatches = useMemo(
    () => (creating && newName.trim() ? findSimilarExercises(library, newName) : []),
    [creating, library, newName],
  );

  if (!open) return null;

  function openCreateForm() {
    setNewName(query.trim());
    setNewEnglishName('');
    setNewPrimaryMuscle(muscle === 'all' ? 'chest' : muscle);
    setNewSecondaryMuscles([]);
    setNewEquipment('');
    setNewAliasesText('');
    setError(null);
    setCreating(true);
  }

  function toggleSecondary(target: MuscleGroup) {
    setNewSecondaryMuscles((curr) => (
      curr.includes(target) ? curr.filter((m) => m !== target) : [...curr, target]
    ));
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault();
    if (!onCreateCustom) return;
    const trimmed = newName.trim();
    if (!trimmed) {
      setError('請輸入動作名稱');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const aliases = newAliasesText
        .split(/[,，、\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await onCreateCustom({
        name: trimmed,
        ...(newEnglishName.trim() ? { englishName: newEnglishName.trim() } : {}),
        primaryMuscle: newPrimaryMuscle,
        secondaryMuscles: newSecondaryMuscles.filter((m) => m !== newPrimaryMuscle),
        ...(newEquipment.trim() ? { equipment: newEquipment.trim() } : {}),
        aliases,
      });
      setCreating(false);
      onSelect(created);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '建立動作失敗');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="sheet-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="exercise-picker-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet-header">
          <h3>{creating ? '新增自訂動作' : title}</h3>
          <button type="button" className="subtle-button compact-btn" onClick={onClose}>關閉</button>
        </div>

        {!creating ? (
          <>
            <div className="picker-search-bar">
              <input
                type="search"
                aria-label="搜尋動作"
                placeholder="搜尋中文、英文、別名或識別碼（例如：深蹲、Squat）"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoFocus
              />
            </div>

            <div className="muscle-chips" role="group" aria-label="主要肌群篩選">
              <button
                type="button"
                className={`chip-btn${muscle === 'all' ? ' is-selected' : ''}`}
                onClick={() => setMuscle('all')}
              >
                全部
              </button>
              {MUSCLE_GROUPS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`chip-btn${muscle === m ? ' is-selected' : ''}`}
                  onClick={() => setMuscle(m)}
                >
                  {MUSCLE_LABELS[m]}
                </button>
              ))}
            </div>

            <div className="picker-list" role="listbox" aria-label="動作清單">
              {results.length === 0 ? (
                <div className="notice">
                  <p>找不到符合「{query}」的動作。</p>
                  {onCreateCustom && (
                    <button type="button" onClick={openCreateForm}>
                      新增自訂動作{query.trim() ? `「${query.trim()}」` : ''}
                    </button>
                  )}
                </div>
              ) : (
                results.map((item) => {
                  const isRecent = recentKeys.includes(item.exerciseKey);
                  return (
                    <button
                      key={item.exerciseKey}
                      type="button"
                      className="picker-option"
                      onClick={() => onSelect(item)}
                    >
                      <div className="picker-option-main">
                        <strong>{item.name}</strong>
                        {item.englishName && <span className="muted">{item.englishName}</span>}
                      </div>
                      <div className="picker-option-meta">
                        <span className="pill-badge">{MUSCLE_LABELS[item.primaryMuscle]}</span>
                        {isRecent && <span className="pill-badge">最近使用</span>}
                        {item.isCustom && <span className="pill-badge">自訂</span>}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {onCreateCustom && results.length > 0 && (
              <div className="sheet-footer">
                <button type="button" className="subtle-button" onClick={openCreateForm}>
                  + 新增自訂動作
                </button>
              </div>
            )}
          </>
        ) : (
          <form className="form-grid" onSubmit={submitCreate} aria-label="新增自訂動作表單">
            <label>
              動作名稱（必填）
              <input
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="例如：機械臥推、保加利亞分腿蹲"
                required
                autoFocus
              />
            </label>

            {similarMatches.length > 0 && (
              <div className="notice" role="status">
                <p><strong>發現相似既有動作</strong>（系統不會自動合併，請自行確認）：</p>
                <div className="similar-list">
                  {similarMatches.slice(0, 4).map(({ exercise }) => (
                    <div key={exercise.exerciseKey} className="similar-row">
                      <span>{exercise.name}（{MUSCLE_LABELS[exercise.primaryMuscle]}）{!exercise.isActive ? ' [已停用]' : ''}</span>
                      {exercise.isActive && (
                        <button
                          type="button"
                          className="subtle-button compact-btn"
                          onClick={() => onSelect(exercise)}
                        >
                          直接選用
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label>
              主要肌群（必填）
              <select
                value={newPrimaryMuscle}
                onChange={(event) => setNewPrimaryMuscle(event.target.value as MuscleGroup)}
              >
                {MUSCLE_GROUPS.map((m) => (
                  <option key={m} value={m}>{MUSCLE_LABELS[m]}</option>
                ))}
              </select>
            </label>

            <div className="form-grid two-column">
              <label>
                英文名稱（選填）
                <input
                  value={newEnglishName}
                  onChange={(event) => setNewEnglishName(event.target.value)}
                  placeholder="例如：Machine Chest Press"
                />
              </label>
              <label>
                使用器材（選填）
                <input
                  value={newEquipment}
                  onChange={(event) => setNewEquipment(event.target.value)}
                  placeholder="例如：machine / barbell / dumbbell"
                />
              </label>
            </div>

            <label>
              搜尋別名（選填，以逗號或頓號分隔）
              <input
                value={newAliasesText}
                onChange={(event) => setNewAliasesText(event.target.value)}
                placeholder="例如：機械胸推、Chest Press"
              />
            </label>

            <fieldset className="secondary-muscle-field">
              <legend>次要肌群（選填，僅保存不計入週組數）</legend>
              <div className="muscle-chips">
                {MUSCLE_GROUPS.filter((m) => m !== newPrimaryMuscle).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`chip-btn${newSecondaryMuscles.includes(m) ? ' is-selected' : ''}`}
                    onClick={() => toggleSecondary(m)}
                  >
                    {MUSCLE_LABELS[m]}
                  </button>
                ))}
              </div>
            </fieldset>

            <p className="muted">系統將自動產生永久固定的唯一識別碼，無需手動輸入英文 Key。</p>

            {error && <p role="alert" className="error-box">{error}</p>}

            <div className="button-row">
              <button type="submit" disabled={busy}>建立並選取</button>
              <button type="button" className="subtle-button" onClick={() => setCreating(false)} disabled={busy}>
                返回搜尋
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
