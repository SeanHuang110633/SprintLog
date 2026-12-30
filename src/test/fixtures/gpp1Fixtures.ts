import type { StrengthProgram } from '../../domain/types';

const STRENGTH_SESSION_SPECS: readonly Readonly<{ id: string; date: string; title: string; kind: 'rest' | 'A' | 'B' | 'C' }>[] = [
  { id: 'gpp1-2026-11-30', date: '2026-11-30', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-01', date: '2026-12-01', title: 'Weight A｜下肢與胸部', kind: 'A' },
  { id: 'gpp1-2026-12-02', date: '2026-12-02', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-04', date: '2026-12-04', title: 'Weight B｜上肢與後鏈', kind: 'B' },
  { id: 'gpp1-2026-12-05', date: '2026-12-05', title: 'Weight C｜爆發力與核心', kind: 'C' },
  { id: 'gpp1-2026-12-07', date: '2026-12-07', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-08', date: '2026-12-08', title: 'Weight A｜下肢與胸部', kind: 'A' },
  { id: 'gpp1-2026-12-09', date: '2026-12-09', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-11', date: '2026-12-11', title: 'Weight B｜上肢與後鏈', kind: 'B' },
  { id: 'gpp1-2026-12-12', date: '2026-12-12', title: 'Weight C｜爆發力與核心', kind: 'C' },
  { id: 'gpp1-2026-12-14', date: '2026-12-14', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-15', date: '2026-12-15', title: 'Weight A｜下肢與胸部', kind: 'A' },
  { id: 'gpp1-2026-12-16', date: '2026-12-16', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-18', date: '2026-12-18', title: 'Weight B｜上肢與後鏈', kind: 'B' },
  { id: 'gpp1-2026-12-19', date: '2026-12-19', title: 'Weight C｜爆發力與核心', kind: 'C' },
  { id: 'gpp1-2026-12-21', date: '2026-12-21', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-22', date: '2026-12-22', title: 'Weight A｜下肢與胸部', kind: 'A' },
  { id: 'gpp1-2026-12-23', date: '2026-12-23', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-25', date: '2026-12-25', title: 'Weight B｜上肢與後鏈', kind: 'B' },
  { id: 'gpp1-2026-12-26', date: '2026-12-26', title: 'Weight C｜爆發力與核心', kind: 'C' },
  { id: 'gpp1-2026-12-28', date: '2026-12-28', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2026-12-29', date: '2026-12-29', title: 'Weight A｜下肢與胸部', kind: 'A' },
  { id: 'gpp1-2026-12-30', date: '2026-12-30', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2027-01-01', date: '2027-01-01', title: 'Weight B｜上肢與後鏈', kind: 'B' },
  { id: 'gpp1-2027-01-02', date: '2027-01-02', title: 'Weight C｜爆發力與核心', kind: 'C' },
  { id: 'gpp1-2027-01-04', date: '2027-01-04', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2027-01-05', date: '2027-01-05', title: 'Weight A｜下肢與胸部', kind: 'A' },
  { id: 'gpp1-2027-01-06', date: '2027-01-06', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2027-01-08', date: '2027-01-08', title: 'Weight B｜上肢與後鏈', kind: 'B' },
  { id: 'gpp1-2027-01-09', date: '2027-01-09', title: 'Weight C｜爆發力與核心', kind: 'C' },
  { id: 'gpp1-2027-01-11', date: '2027-01-11', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2027-01-12', date: '2027-01-12', title: 'Weight A｜下肢與胸部', kind: 'A' },
  { id: 'gpp1-2027-01-13', date: '2027-01-13', title: '休息日｜核心', kind: 'rest' },
  { id: 'gpp1-2027-01-15', date: '2027-01-15', title: 'Weight B｜上肢與後鏈', kind: 'B' },
  { id: 'gpp1-2027-01-16', date: '2027-01-16', title: 'Weight C｜爆發力與核心', kind: 'C' },
];

/** Sanitized synthetic GPP-1 strength program preserving 35 sessions, date range, and 11 muscle groups. */
export const SYNTHETIC_GPP1_STRENGTH: StrengthProgram = {
  schemaVersion: 1,
  programId: 'gpp1-2026-11-30',
  name: 'GPP-1｜肌肥大與基礎力量（合成測試）',
  goal: '提升肌肉量與基礎力量',
  startDate: '2026-11-30',
  endDate: '2027-01-17',
  sessions: STRENGTH_SESSION_SPECS.map((spec) => {
    if (spec.kind === 'rest') {
      return {
        sessionId: spec.id,
        date: spec.date,
        title: spec.title,
        exercises: [
          {
            exerciseId: `${spec.id}-1`,
            exerciseKey: 'ab_wheel_rollout',
            name: '滾腹輪',
            primaryMuscle: 'core',
            plannedGroups: [{ sets: 2, reps: 10, weightKg: 0 }],
          },
        ],
      };
    }
    if (spec.kind === 'A') {
      return {
        sessionId: spec.id,
        date: spec.date,
        title: spec.title,
        exercises: [
          {
            exerciseId: `${spec.id}-1`,
            exerciseKey: 'barbell_squat',
            name: '槓鈴深蹲',
            primaryMuscle: 'quads',
            plannedGroups: [
              { sets: 1, reps: 3, weightKg: 95 },
              { sets: 3, reps: 8, weightKg: 80 },
            ],
          },
          {
            exerciseId: `${spec.id}-2`,
            exerciseKey: 'romanian_deadlift',
            name: '羅馬尼亞硬舉',
            primaryMuscle: 'hamstrings',
            plannedGroups: [{ sets: 3, reps: 8, weightKg: 75 }],
          },
          {
            exerciseId: `${spec.id}-3`,
            exerciseKey: 'single_leg_standing_calf_raise',
            name: '站姿單腳提踵',
            primaryMuscle: 'calves',
            plannedGroups: [{ sets: 2, reps: 12, weightKg: 10 }],
          },
          {
            exerciseId: `${spec.id}-4`,
            exerciseKey: 'incline_machine_press',
            name: '機械上斜臥推',
            primaryMuscle: 'chest',
            plannedGroups: [{ sets: 3, reps: 8, weightKg: 60 }],
          },
        ],
      };
    }
    if (spec.kind === 'B') {
      return {
        sessionId: spec.id,
        date: spec.date,
        title: spec.title,
        exercises: [
          {
            exerciseId: `${spec.id}-1`,
            exerciseKey: 'barbell_bench_press',
            name: '槓鈴臥推',
            primaryMuscle: 'chest',
            plannedGroups: [{ sets: 3, reps: 8, weightKg: 70 }],
          },
          {
            exerciseId: `${spec.id}-2`,
            exerciseKey: 'single_leg_hip_thrust',
            name: '單腳臀推',
            primaryMuscle: 'glutes',
            plannedGroups: [{ sets: 3, reps: 10, weightKg: 20 }],
          },
          {
            exerciseId: `${spec.id}-3`,
            exerciseKey: 'single_arm_machine_row',
            name: '單手機械划船',
            primaryMuscle: 'back',
            plannedGroups: [{ sets: 3, reps: 10, weightKg: 55 }],
          },
          {
            exerciseId: `${spec.id}-4`,
            exerciseKey: 'copenhagen_plank',
            name: '短槓桿哥本哈根棒式',
            primaryMuscle: 'adductors',
            plannedGroups: [{ sets: 2, reps: 8, weightKg: 0 }],
          },
        ],
      };
    }
    return {
      sessionId: spec.id,
      date: spec.date,
      title: spec.title,
      exercises: [
        {
          exerciseId: `${spec.id}-1`,
          exerciseKey: 'hang_high_pull',
          name: '懸垂高拉',
          primaryMuscle: 'shoulders',
          plannedGroups: [{ sets: 3, reps: 3, weightKg: 40 }],
        },
        {
          exerciseId: `${spec.id}-2`,
          exerciseKey: 'cable_hammer_curl',
          name: '滑輪槌式彎舉',
          primaryMuscle: 'biceps',
          plannedGroups: [{ sets: 2, reps: 10, weightKg: 12 }],
        },
        {
          exerciseId: `${spec.id}-3`,
          exerciseKey: 'cable_triceps_pushdown',
          name: '滑輪三頭下壓',
          primaryMuscle: 'triceps',
          plannedGroups: [{ sets: 2, reps: 10, weightKg: 20 }],
        },
      ],
    };
  }),
};

function runASupportExercises(prefix: string) {
  return [
    {
      exerciseId: `${prefix}-1`,
      exerciseKey: 'dynamic_warmup',
      name: '慢跑與動態熱身',
      phase: 'warmup',
      plannedGroups: [{ sets: 1, reps: 1, durationSec: 900 }],
    },
    {
      exerciseId: `${prefix}-2`,
      exerciseKey: 'ladder_one',
      name: '繩梯｜每格一步',
      phase: 'coordination',
      plannedGroups: [{ sets: 1, reps: 2, repRestSec: 30 }],
    },
    {
      exerciseId: `${prefix}-3`,
      exerciseKey: 'pogo',
      name: '雙腳 Pogo',
      phase: 'plyometrics',
      plannedGroups: [{ sets: 2, reps: 12, setRestSec: [45, 60] }],
    },
    {
      exerciseId: `${prefix}-4`,
      exerciseKey: 'a_march',
      name: 'A March',
      phase: 'drills',
      plannedGroups: [{ sets: 1, reps: 2, distanceM: 20, recovery: '走回起點' }],
    },
    {
      exerciseId: `${prefix}-5`,
      exerciseKey: 'wicket_run',
      name: '小標誌碟節奏跑',
      phase: 'drills',
      plannedGroups: [{ sets: 1, reps: 3, distanceM: [20, 30], repRestSec: [60, 90], notes: '保持自然步頻' }],
    },
    {
      exerciseId: `${prefix}-6`,
      exerciseKey: 'build_up',
      name: '漸速跑',
      phase: 'build_up',
      plannedGroups: [{ sets: 1, reps: 2, distanceM: 50, repRestSec: [90, 120], effortPctByRep: [50, 70] }],
    },
  ];
}

function runBSupportExercises(prefix: string) {
  return [
    {
      exerciseId: `${prefix}-1`,
      exerciseKey: 'dynamic_warmup',
      name: '慢跑與動態熱身',
      phase: 'warmup',
      plannedGroups: [{ sets: 1, reps: 1, durationSec: 900 }],
    },
    {
      exerciseId: `${prefix}-2`,
      exerciseKey: 'a_skip',
      name: 'A Skip',
      phase: 'drills',
      plannedGroups: [{ sets: 1, reps: 2, distanceM: 20, recovery: '走回起點' }],
    },
    {
      exerciseId: `${prefix}-3`,
      exerciseKey: 'build_up',
      name: '漸速跑',
      phase: 'build_up',
      plannedGroups: [{ sets: 1, reps: 3, distanceM: 50, repRestSec: [90, 120], effortPctByRep: [50, 60, 70] }],
    },
  ];
}

function cooldownExercise(prefix: string, index: number) {
  return {
    exerciseId: `${prefix}-${index}`,
    exerciseKey: 'cooldown',
    name: '走路、慢跑與放鬆',
    phase: 'cooldown',
    plannedGroups: [{ sets: 1, reps: 1, durationSec: 600 }],
  };
}

/**
 * Sanitized synthetic GPP-1 running program (schemaVersion 1, no explicit trainingType/cycleId)
 * preserving exact dates, 9 sessions, 5 missingPlanDates, fieldNotes, 5,330 m total main distance,
 * 12/24 actual (1x5x150m, times [25,23,22,21,21], repRestSec [180,240], sanitized note),
 * 12/31 200m x 4, 1/3 3 separate acceleration exercises + [50,70] effortPctByRep,
 * and 1/7 2 x (300m + 100m) segments.
 */
export const SYNTHETIC_GPP1_RUNNING_RAW = {
  schemaVersion: 1,
  programId: 'gpp1-running-2026-11-30',
  name: 'GPP-1｜跑動訓練（合成測試）',
  goal: '週日練加速與途中跑技術，週四練體能與速耐',
  startDate: '2026-11-30',
  endDate: '2027-01-17',
  missingPlanDates: [
    '2026-12-03',
    '2026-12-06',
    '2026-12-10',
    '2026-12-13',
    '2026-12-17',
  ],
  fieldNotes: [
    '雙值陣列表示下限、上限，effortPctByRep 為逐趟主觀出力。',
    'mainDistanceM 僅計主課表。最後一趟後不另加趟休。',
    '只有 12/24 附實跑紀錄。missingPlanDates 表示原訂內容未確認。',
  ],
  sessions: [
    {
      sessionId: 'gpp1-run-2026-12-20',
      date: '2026-12-20',
      title: 'Run A｜加速與途中跑技術',
      maxDurationMin: 90,
      mainDistanceM: 260,
      exercises: [
        ...runASupportExercises('gpp1-run-2026-12-20'),
        {
          exerciseId: 'gpp1-run-2026-12-20-14',
          exerciseKey: 'acceleration',
          name: '30m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 30, repRestSec: 120, effortPct: [70, 80], notes: '保持放鬆' }],
        },
        {
          exerciseId: 'gpp1-run-2026-12-20-15',
          exerciseKey: 'acceleration',
          name: '40m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 40, repRestSec: 180, effortPct: [70, 80] }],
        },
        {
          exerciseId: 'gpp1-run-2026-12-20-16',
          exerciseKey: 'acceleration',
          name: '60m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 60, repRestSec: 240, effortPct: [70, 80] }],
        },
        cooldownExercise('gpp1-run-2026-12-20', 17),
      ],
    },
    {
      sessionId: 'gpp1-run-2026-12-24',
      date: '2026-12-24',
      title: 'Run B｜150m 分組節奏跑',
      maxDurationMin: 90,
      mainDistanceM: 900,
      actual: {
        distanceM: 150,
        sets: 1,
        reps: 5,
        timesSec: [25, 23, 22, 21, 21],
        repRestSec: [180, 240],
        notes: '測試備註：順跑五趟，依序遞增配速。',
      },
      exercises: [
        ...runBSupportExercises('gpp1-run-2026-12-24'),
        {
          exerciseId: 'gpp1-run-2026-12-24-6',
          exerciseKey: 'tempo_150',
          name: '150m 分組跑',
          phase: 'main',
          plannedGroups: [{
            sets: 2,
            reps: 3,
            distanceM: 150,
            repRestSec: 150,
            setRestSec: 300,
            targetTimeSec: [23, 24],
            notes: '組休取代趟休',
          }],
        },
        cooldownExercise('gpp1-run-2026-12-24', 7),
      ],
    },
    {
      sessionId: 'gpp1-run-2026-12-27',
      date: '2026-12-27',
      title: 'Run A｜加速與途中跑技術',
      maxDurationMin: 90,
      mainDistanceM: 190,
      exercises: [
        ...runASupportExercises('gpp1-run-2026-12-27'),
        {
          exerciseId: 'gpp1-run-2026-12-27-15',
          exerciseKey: 'acceleration',
          name: '30m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 3, distanceM: 30, repRestSec: 120, effortPct: [75, 80] }],
        },
        {
          exerciseId: 'gpp1-run-2026-12-27-16',
          exerciseKey: 'acceleration',
          name: '50m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 50, repRestSec: [180, 240], effortPct: [75, 80] }],
        },
        cooldownExercise('gpp1-run-2026-12-27', 17),
      ],
    },
    {
      sessionId: 'gpp1-run-2026-12-31',
      date: '2026-12-31',
      title: 'Run B｜200m 重複跑',
      maxDurationMin: 90,
      mainDistanceM: 800,
      exercises: [
        ...runBSupportExercises('gpp1-run-2026-12-31'),
        {
          exerciseId: 'gpp1-run-2026-12-31-6',
          exerciseKey: 'repeat_200',
          name: '200m 重複跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 4, distanceM: 200, repRestSec: 150, targetTimeSec: [33, 35] }],
        },
        cooldownExercise('gpp1-run-2026-12-31', 7),
      ],
    },
    {
      sessionId: 'gpp1-run-2027-01-03',
      date: '2027-01-03',
      title: 'Run A｜加速與途中跑技術',
      maxDurationMin: 90,
      mainDistanceM: 290,
      exercises: [
        ...runASupportExercises('gpp1-run-2027-01-03'),
        {
          exerciseId: 'gpp1-run-2027-01-03-14',
          exerciseKey: 'acceleration',
          name: '30m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 3, distanceM: 30, repRestSec: 120, effortPct: [80, 85] }],
        },
        {
          exerciseId: 'gpp1-run-2027-01-03-15',
          exerciseKey: 'acceleration',
          name: '40m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 40, repRestSec: 180, effortPct: [80, 85] }],
        },
        {
          exerciseId: 'gpp1-run-2027-01-03-16',
          exerciseKey: 'acceleration',
          name: '60m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 60, repRestSec: 240, effortPct: [80, 85] }],
        },
        cooldownExercise('gpp1-run-2027-01-03', 17),
      ],
    },
    {
      sessionId: 'gpp1-run-2027-01-07',
      date: '2027-01-07',
      title: 'Run B｜300m＋100m 分段跑',
      maxDurationMin: 90,
      mainDistanceM: 800,
      exercises: [
        ...runBSupportExercises('gpp1-run-2027-01-07'),
        {
          exerciseId: 'gpp1-run-2027-01-07-6',
          exerciseKey: 'split_400',
          name: '300m＋100m',
          phase: 'main',
          plannedGroups: [{
            sets: 2,
            reps: 1,
            setRestSec: [600, 720],
            segments: [
              { distanceM: 300, targetTimeSec: [53, 55], restAfterSec: 60 },
              { distanceM: 100, targetTimeSec: [15, 17] },
            ],
            notes: '第二組視恢復狀況執行',
          }],
        },
        cooldownExercise('gpp1-run-2027-01-07', 7),
      ],
    },
    {
      sessionId: 'gpp1-run-2027-01-10',
      date: '2027-01-10',
      title: 'Run A｜加速與途中跑技術',
      maxDurationMin: 90,
      mainDistanceM: 280,
      exercises: [
        ...runASupportExercises('gpp1-run-2027-01-10'),
        {
          exerciseId: 'gpp1-run-2027-01-10-14',
          exerciseKey: 'acceleration',
          name: '30m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 30, repRestSec: 120, effortPct: [80, 85] }],
        },
        {
          exerciseId: 'gpp1-run-2027-01-10-15',
          exerciseKey: 'acceleration',
          name: '50m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 50, repRestSec: [180, 240], effortPct: [80, 85] }],
        },
        {
          exerciseId: 'gpp1-run-2027-01-10-16',
          exerciseKey: 'acceleration',
          name: '60m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 60, repRestSec: 240, effortPct: [80, 85] }],
        },
        cooldownExercise('gpp1-run-2027-01-10', 17),
      ],
    },
    {
      sessionId: 'gpp1-run-2027-01-14',
      date: '2027-01-14',
      title: 'Run B｜400m 重複跑',
      maxDurationMin: 90,
      mainDistanceM: 1600,
      exercises: [
        ...runBSupportExercises('gpp1-run-2027-01-14'),
        {
          exerciseId: 'gpp1-run-2027-01-14-6',
          exerciseKey: 'repeat_400',
          name: '400m 重複跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 4, distanceM: 400, repRestSec: 180, targetTimeSec: [90, 94] }],
        },
        cooldownExercise('gpp1-run-2027-01-14', 7),
      ],
    },
    {
      sessionId: 'gpp1-run-2027-01-17',
      date: '2027-01-17',
      title: 'Run A｜加速與途中跑技術',
      maxDurationMin: 90,
      mainDistanceM: 210,
      exercises: [
        ...runASupportExercises('gpp1-run-2027-01-17'),
        {
          exerciseId: 'gpp1-run-2027-01-17-14',
          exerciseKey: 'acceleration',
          name: '30m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 3, distanceM: 30, repRestSec: 120, effortPct: [80, 85] }],
        },
        {
          exerciseId: 'gpp1-run-2027-01-17-15',
          exerciseKey: 'acceleration',
          name: '60m 站姿起跑',
          phase: 'main',
          plannedGroups: [{ sets: 1, reps: 2, distanceM: 60, repRestSec: 240, effortPct: [80, 85] }],
        },
        cooldownExercise('gpp1-run-2027-01-17', 17),
      ],
    },
  ],
} as const;
