import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateExerciseInput } from '../../db/repository';
import { MUSCLE_GROUPS, MUSCLE_LABELS } from '../../domain/types';
import type { DailyExerciseRecord, ExerciseDefinition, MuscleGroup } from '../../domain/types';
import { ExercisePicker } from '../exercises/ExercisePicker';
import type { CustomExerciseInput, ExerciseEdit } from './service';

type GroupInput = { sets: string; reps: string; weightKg: string };

type EditProps = Readonly<{
  exercise: DailyExerciseRecord;
  exerciseLibrary?: readonly ExerciseDefinition[];
  recentExerciseKeys?: readonly string[];
  onCreateCustomExercise?: (input: CreateExerciseInput) => Promise<ExerciseDefinition>;
  onOpenReplace?: () => void;
  onOpenReassign?: () => void;
  saving: boolean;
  onSave: (input: ExerciseEdit) => Promise<unknown>;
  onCancel: () => void;
  onDirty: () => void;
}>;

type AddProps = Readonly<{
  exercise?: undefined;
  exerciseLibrary?: readonly ExerciseDefinition[];
  recentExerciseKeys?: readonly string[];
  onCreateCustomExercise?: (input: CreateExerciseInput) => Promise<ExerciseDefinition>;
  onOpenReplace?: undefined;
  onOpenReassign?: undefined;
  saving: boolean;
  onSave: (input: CustomExerciseInput, exerciseKey: string) => Promise<unknown>;
  onCancel: () => void;
  onDirty: () => void;
}>;

type Props = EditProps | AddProps;

export function ExerciseForm(props: Props) {
  const {
    exercise,
    exerciseLibrary,
    recentExerciseKeys,
    onCreateCustomExercise,
    saving,
    onCancel,
    onDirty,
  } = props;
  const isEditingExisting = Boolean(exercise);
  const isPerSetExercise = Boolean(exercise && exercise.actualSets !== undefined);
  const [name, setName] = useState(exercise?.name ?? '');
  const [exerciseKey, setExerciseKey] = useState(exercise?.exerciseKey ?? '');
  const [muscle, setMuscle] = useState<MuscleGroup>(exercise?.primaryMuscle ?? 'quads');
  const [groups, setGroups] = useState<GroupInput[]>(exercise?.actualGroups.map((group) => ({
    sets: String(group.sets), reps: String(group.reps), weightKg: String(group.weightKg),
  })) ?? [{ sets: '1', reps: '8', weightKg: '0' }]);
  const [note, setNote] = useState(exercise?.note ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstInput = useRef<HTMLInputElement>(null);
  const firstGroupInput = useRef<HTMLInputElement>(null);
  const noteInput = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (isPerSetExercise) {
      noteInput.current?.focus();
    } else if (isEditingExisting) {
      firstGroupInput.current?.focus();
    } else {
      firstInput.current?.focus();
    }
  }, [isEditingExisting, isPerSetExercise]);

  function updateGroup(index: number, field: keyof GroupInput, value: string) {
    setGroups((current) => current.map((group, position) => position === index ? { ...group, [field]: value } : group));
    onDirty();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      if (note.trim().length > 500) {
        throw new Error('備註不可超過 500 字');
      }

      if (props.exercise) {
        // P1: Per-set actualSets exercises strictly edit ONLY note (preserving all setIds & completed states!)
        if (props.exercise.actualSets !== undefined) {
          await props.onSave({ note });
        } else {
          if (groups.some((group) => Object.values(group).some((value) => value.trim() === ''))) {
            throw new Error('組數、次數與重量都必須填寫');
          }
          await props.onSave({
            actualGroups: groups.map((group) => ({
              sets: Number(group.sets), reps: Number(group.reps), weightKg: Number(group.weightKg),
            })),
            note,
          });
        }
      } else {
        if (!name.trim() || !exerciseKey.trim()) throw new Error('名稱與動作種類 ID 不可空白');
        if (groups.some((group) => Object.values(group).some((value) => value.trim() === ''))) {
          throw new Error('組數、次數與重量都必須填寫');
        }
        await props.onSave({
          name,
          primaryMuscle: muscle,
          actualGroups: groups.map((group) => ({
            sets: Number(group.sets), reps: Number(group.reps), weightKg: Number(group.weightKg),
          })),
          note,
        }, exerciseKey);
      }
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失敗，請重試');
    }
  }

  const formAriaLabel = exercise
    ? (isPerSetExercise ? `編輯備註 ${exercise.name}` : `編輯 ${exercise.name}`)
    : '新增自訂動作';

  return <form className="exercise-form" onSubmit={submit} aria-label={formAriaLabel}>
    {exercise ? (
      <div className="edit-identity-summary">
        <p className="muted" style={{ margin: 0 }}>
          <strong>{exercise.name}</strong>（{MUSCLE_LABELS[exercise.primaryMuscle]} · <code>{exercise.exerciseKey}</code>）
        </p>
        <p className="muted" style={{ margin: '4px 0 10px' }}>
          {isPerSetExercise
            ? '重量、次數與組數請直接於上方逐組紀錄調整；此處僅編輯備註，不會影響已完成組次。'
            : '舊版分組紀錄可於此調整組別與備註。更換動作請使用「替換動作」，修改定義請前往「動作資料庫」。'}
        </p>
        {(props.onOpenReplace || props.onOpenReassign) && !exercise.removedFromDay && (
          <div className="button-row" style={{ marginTop: 0, marginBottom: 12 }}>
            {props.onOpenReplace && (
              <button type="button" className="subtle-button compact-btn" onClick={() => { onCancel(); props.onOpenReplace?.(); }}>
                替換動作
              </button>
            )}
            {props.onOpenReassign && (
              <button type="button" className="subtle-button compact-btn" onClick={() => { onCancel(); props.onOpenReassign?.(); }}>
                重新指定動作
              </button>
            )}
          </div>
        )}
      </div>
    ) : (
      <>
        {exerciseLibrary && exerciseLibrary.length > 0 && (
          <div className="button-row" style={{ marginTop: 0, marginBottom: 12 }}>
            <button type="button" className="subtle-button" onClick={() => setPickerOpen(true)}>
              從動作資料庫搜尋選取
            </button>
          </div>
        )}
        <div className="form-grid two-column">
          <label>動作名稱<input ref={firstInput} value={name} onChange={(event) => { setName(event.target.value); onDirty(); }} required /></label>
          <label>動作種類 ID<input value={exerciseKey} onChange={(event) => { setExerciseKey(event.target.value); onDirty(); }} required /></label>
          <label>主要肌群<select value={muscle} onChange={(event) => { setMuscle(event.target.value as MuscleGroup); onDirty(); }}>
            {MUSCLE_GROUPS.map((item) => <option key={item} value={item}>{MUSCLE_LABELS[item]}</option>)}
          </select></label>
        </div>
      </>
    )}
    {!isPerSetExercise && (
      <div className="groups-editor">
        {groups.map((group, index) => <div className="group-row" key={index}>
          <label>組數<input ref={index === 0 ? firstGroupInput : undefined} type="number" min="1" step="1" value={group.sets} onChange={(event) => updateGroup(index, 'sets', event.target.value)} required /></label>
          <label>次數<input type="number" min="1" step="1" value={group.reps} onChange={(event) => updateGroup(index, 'reps', event.target.value)} required /></label>
          <label>重量 kg<input type="number" min="0" step="any" value={group.weightKg} onChange={(event) => updateGroup(index, 'weightKg', event.target.value)} required /></label>
          <button type="button" className="subtle-button" onClick={() => { setGroups((current) => current.filter((_, position) => position !== index)); onDirty(); }}>移除這組</button>
        </div>)}
        <button type="button" className="subtle-button" onClick={() => { setGroups((current) => [...current, { sets: '1', reps: '8', weightKg: '0' }]); onDirty(); }}>新增重量組別</button>
      </div>
    )}
    <div className="form-grid note-field">
      <label>備註（選填）<textarea ref={noteInput} rows={2} maxLength={500} placeholder="例如：手感、RPE、技術提醒或組間休息"
        value={note} onChange={(event) => { setNote(event.target.value); onDirty(); }} /></label>
    </div>
    {error && <p role="alert" className="error-box">{error}</p>}
    <div className="button-row">
      <button type="submit" disabled={saving}>{isPerSetExercise ? '保存備註' : '保存當日修改'}</button>
      <button type="button" className="subtle-button" onClick={onCancel}>取消</button>
    </div>
    {pickerOpen && exerciseLibrary && (
      <ExercisePicker
        open={pickerOpen}
        title="從動作資料庫選擇"
        library={exerciseLibrary}
        recentKeys={recentExerciseKeys}
        onSelect={(picked) => {
          setName(picked.name);
          setExerciseKey(picked.exerciseKey);
          setMuscle(picked.primaryMuscle);
          onDirty();
          setPickerOpen(false);
        }}
        onCreateCustom={onCreateCustomExercise}
        onClose={() => setPickerOpen(false)}
      />
    )}
  </form>;
}
