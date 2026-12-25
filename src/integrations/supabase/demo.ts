import { format, subDays, addDays } from 'date-fns';
import { BASE_XP_TO_LEVEL, DEFAULT_HABITS, XP_PER_HABIT } from '@/types/habit';
import { createLocalClient, type LocalDatabase, type LocalUser, type Row, type Tables } from './localClient';

export const DEMO_EMAIL = 'demo@lifescript.com';

const DEMO_FLAG = 'lifescript_demo';

const DEMO_USER: LocalUser = {
  id: 'demo-user',
  email: DEMO_EMAIL,
  user_metadata: { display_name: 'Demo User' },
};

export const isDemoMode = () => {
  try {
    return localStorage.getItem(DEMO_FLAG) === 'on';
  } catch {
    return false;
  }
};

/** Fills in this month's habits, which the app keeps in localStorage rather than the database. */
const seedHabits = () => {
  if (localStorage.getItem('habitquest_data')) return;

  const now = new Date();
  const pastDays = Array.from({ length: now.getDate() - 1 }, (_, index) => index + 1);
  const habits = DEFAULT_HABITS.map((habit, slot) => ({
    ...habit,
    completedDays: pastDays
      .filter((date) => now.getDate() - date <= 6 || (date * 7 + slot * 5) % 6 !== 0)
      .slice(-habit.goal),
  }));

  let level = 1;
  let xp = habits.reduce((sum, habit) => sum + habit.completedDays.length, 0) * XP_PER_HABIT;
  while (xp >= BASE_XP_TO_LEVEL * level) {
    xp -= BASE_XP_TO_LEVEL * level;
    level++;
  }

  localStorage.setItem(
    'habitquest_data',
    JSON.stringify({
      habits,
      progress: { level, xp, xpToNextLevel: BASE_XP_TO_LEVEL * level, streak: 0 },
      currentMonth: format(now, 'yyyy-MM'),
    }),
  );
  // Yesterday is complete, so the missed-habit check has nothing to log.
  localStorage.setItem('habitquest_last_exception_check', format(subDays(now, 1), 'yyyy-MM-dd'));
};

/** Switches this browser to the sample account and opens it. */
export const startDemo = () => {
  localStorage.setItem(DEMO_FLAG, 'on');
  seedHabits();
  // A full load, so the Supabase client is chosen again and no cached queries remain.
  window.location.assign('/dashboard');
};

const HISTORY_DAYS = 30;
const XP_PER_LEVEL = 100;

const day = (offset: number) => format(addDays(new Date(), offset), 'yyyy-MM-dd');
const at = (offset: number, time: string) => new Date(`${day(offset)}T${time}:00`).toISOString();

const ROUTINES = [
  { title: 'Morning run', category: 'health', start: '06:30', end: '07:15', days: [1, 3, 5, 6] },
  { title: 'Deep work block', category: 'work', start: '09:30', end: '11:30', days: [1, 2, 3, 4, 5] },
  { title: 'Read 20 pages', category: 'study', start: '21:00', end: '21:45', days: [1, 2, 3, 4, 5, 6, 7] },
];

const DAILY_BLOCKS = [
  { title: 'Plan the day', start: '08:30', end: '08:45' },
  { title: 'Review pull requests', start: '14:00', end: '15:00' },
  { title: 'Evening walk', start: '18:30', end: '19:00' },
];

const MEALS = [
  { meal_type: 'breakfast', food_items: 'Oats with banana and milk', calories: 340, protein: 13, carbs: 58, fats: 7, fiber: 7 },
  { meal_type: 'lunch', food_items: 'Dal, rice and salad', calories: 560, protein: 21, carbs: 92, fats: 11, fiber: 14 },
  { meal_type: 'dinner', food_items: 'Paneer curry with two rotis', calories: 620, protein: 28, carbs: 58, fats: 30, fiber: 9 },
];

// The badge list that the first migration inserts.
const BADGES: [string, string, string, string, number, string, number][] = [
  ['First Blood', 'Complete your first task', '🎯', 'tasks', 25, 'tasks_completed', 1],
  ['Week Warrior', 'Maintain a 7-day streak', '🔥', 'streaks', 100, 'streak_days', 7],
  ['Century', 'Complete 100 tasks', '💯', 'tasks', 250, 'tasks_completed', 100],
  ['No Excuses', 'Zero exceptions in a week', '💪', 'discipline', 150, 'exception_free_days', 7],
  ['Early Riser', 'Wake up on time for 7 consecutive days', '🌅', 'lifestyle', 100, 'early_rise_streak', 7],
  ['Health Nut', 'Log nutrition for 30 days', '🥗', 'health', 200, 'nutrition_logs', 30],
  ['Streak Master', 'Reach a 30-day streak', '⚡', 'streaks', 300, 'streak_days', 30],
  ['Goal Crusher', 'Complete your first goal', '🏆', 'goals', 100, 'goals_completed', 1],
  ['Level 5', 'Reach level 5', '⭐', 'levels', 150, 'level', 5],
  ['Level 10', 'Reach level 10', '🌟', 'levels', 300, 'level', 10],
];

/** Same sums as the generate-daily-summary edge function. */
const summarise = (date: string, rows: (table: string) => Row[]): Row | null => {
  const entries = rows('schedule_entries').filter((entry) => entry.entry_date === date);
  if (entries.length === 0) return null;

  const routines = entries.filter((entry) => entry.entry_type === 'routine');
  const tasks = entries.filter((entry) => entry.entry_type !== 'routine');
  const done = (list: Row[]) => list.filter((entry) => entry.is_completed).length;
  const total = (table: string, column: string) =>
    rows(table)
      .filter((log) => log.log_date === date)
      .reduce((sum, log) => sum + (Number(log[column]) || 0), 0) || null;

  return {
    user_id: DEMO_USER.id,
    summary_date: date,
    tasks_scheduled: tasks.length,
    tasks_completed: done(tasks),
    routines_scheduled: routines.length,
    routines_completed: done(routines),
    discipline_percentage: Math.round((done(entries) / entries.length) * 100),
    total_xp_earned: done(tasks) * 10 + done(routines) * 5,
    total_calories_in: total('nutrition_logs', 'calories'),
    total_calories_out: total('exercise_logs', 'calories_burned'),
    sleep_hours: total('sleep_logs', 'duration_hours'),
    ai_feedback: null,
  };
};

const seed = (): Tables => {
  const now = new Date();
  const user_id = DEMO_USER.id;
  const tables: Tables = {};
  let nextId = 0;
  const add = (table: string, row: Row): Row => {
    const full = { id: `demo-${++nextId}`, user_id, created_at: now.toISOString(), updated_at: now.toISOString(), ...row };
    (tables[table] ??= []).push(full);
    return full;
  };

  const routines = ROUTINES.map(({ title, category, start, end, days }) =>
    add('routines', {
      title,
      category,
      description: null,
      start_time: start,
      end_time: end,
      duration_minutes: null,
      days_of_week: days,
      is_active: true,
      is_flexible: false,
      xp_reward: 5,
    }),
  );

  for (let ago = HISTORY_DAYS; ago >= 0; ago--) {
    const date = day(-ago);
    const weekday = subDays(now, ago).getDay() || 7;
    // The last six days are fully done, which is the streak on the profile.
    const skips = (slot: number) => ago > 6 && (ago * 7 + slot * 5) % 6 === 0;
    const isDone = (slot: number, end: string) =>
      ago === 0 ? new Date(`${date}T${end}:00`) < now : !skips(slot);

    const blocks = [
      ...routines
        .filter((routine) => (routine.days_of_week as number[]).includes(weekday))
        .map((routine) => ({
          title: routine.title as string,
          start: routine.start_time as string,
          end: routine.end_time as string,
          routine_id: routine.id as string,
        })),
      ...DAILY_BLOCKS.map((block) => ({ ...block, routine_id: null })),
    ];
    blocks.forEach((block, slot) => {
      const completed = isDone(slot, block.end);
      add('schedule_entries', {
        title: block.title,
        entry_date: date,
        start_time: block.start,
        end_time: block.end,
        entry_type: block.routine_id ? 'routine' : 'task',
        routine_id: block.routine_id,
        task_id: null,
        is_completed: completed,
        completed_at: completed ? at(-ago, block.end) : null,
      });
    });

    const sleep = [7.5, 6.5, 8, 7, 7.25, 6, 7.75][ago % 7];
    add('sleep_logs', {
      log_date: date,
      sleep_time: null,
      wake_time: null,
      duration_hours: sleep,
      quality: sleep >= 7.5 ? 'excellent' : sleep >= 7 ? 'good' : 'fair',
      notes: null,
    });
    const steps = 6200 + ((ago * 1370) % 5600);
    if (ago % 2 === 0) {
      add('exercise_logs', {
        log_date: date,
        exercise_type: 'running',
        duration_minutes: 35,
        calories_burned: 310,
        steps,
        distance_km: 4.8,
        notes: null,
        created_at: at(-ago, '07:20'),
      });
    }
    MEALS.slice(0, ago === 0 ? 2 : 3).forEach((meal, index) =>
      add('nutrition_logs', {
        log_date: date,
        meal_type: meal.meal_type,
        food_items: meal.food_items,
        calories: meal.calories,
        protein_grams: meal.protein,
        carbs_grams: meal.carbs,
        fats_grams: meal.fats,
        fiber_grams: meal.fiber,
        notes: null,
        created_at: at(-ago, ['08:15', '13:10', '20:00'][index]),
      }),
    );
    add('daily_goals', {
      goal_date: date,
      steps_target: 10000,
      steps_actual: ago === 0 ? 4300 : steps,
      work_hours_target: 8,
      work_hours_actual: ago === 0 ? 3 : 6 + (ago % 3),
      sleep_hours_target: 8,
      sleep_hours_actual: sleep,
      notes: null,
    });
  }

  const goals = [
    { title: 'Ship the portfolio redesign', category: 'work', progress: 70, due: 5, description: 'Rebuild the site and publish case studies' },
    { title: 'Run a 10K', category: 'health', progress: 45, due: 28, description: 'Build up from 5 km with three runs a week' },
    { title: 'Finish the TypeScript course', category: 'study', progress: 100, due: -4, description: 'All modules and the final project' },
  ].map(({ title, category, progress, due, description }) =>
    add('goals', {
      title,
      category,
      description,
      progress_percentage: progress,
      is_completed: progress === 100,
      target_date: day(due),
    }),
  );
  goals.forEach((goal) =>
    [0.25, 0.5, 0.75, 1].forEach((share, index) =>
      add('goal_progress_history', {
        goal_id: goal.id,
        progress_percentage: Math.round((goal.progress_percentage as number) * share),
        recorded_at: at(-21 + index * 7, '19:00'),
      }),
    ),
  );

  const task = (title: string, priority: string, difficulty: number, scheduled: number, goal: number | null, doneAgo?: number) =>
    add('tasks', {
      title,
      description: null,
      priority,
      difficulty,
      estimated_minutes: 45,
      xp_reward: difficulty * 5,
      due_date: null,
      scheduled_date: day(scheduled),
      scheduled_start_time: null,
      scheduled_end_time: null,
      goal_id: goal === null ? null : goals[goal].id,
      is_completed: doneAgo !== undefined,
      completed_at: doneAgo === undefined ? null : at(-doneAgo, '11:00'),
    });
  task('Write the project case study', 'high', 4, 0, 0);
  task('Book a slot for the 10K race', 'medium', 1, 0, 1);
  task('Clear the inbox', 'low', 2, 0, null, 0);
  task('Test the site on a phone', 'high', 3, 1, 0);
  task('Buy new running shoes', 'low', 1, 3, 1);
  task('Draft the landing page copy', 'medium', 3, -1, 0, 1);
  task('Submit the final course project', 'high', 5, -4, 2, 4);

  add('reminders', { content: 'Drink water before the run', priority: 2, is_completed: false, reminder_time: null });
  add('reminders', { content: 'Call home this evening', priority: 3, is_completed: false, reminder_time: null });

  add('notes', { title: 'Weekly review', content: 'Mornings go best when the plan is written the night before.', tags: ['review'] });
  add('notes', { title: 'Running log', content: 'Easy pace for the first 2 km, then settle at 6:10 per km.', tags: ['health'] });

  [
    { ago: 9, reason: 'tired', mood: 'neutral', details: 'Late night at work', genuine: true },
    { ago: 13, reason: 'phone_distraction', mood: 'frustrated', details: 'Lost an hour to scrolling', genuine: false },
    { ago: 18, reason: 'had_to_go_out', mood: 'happy', details: 'Family dinner', genuine: true },
    { ago: 24, reason: 'phone_distraction', mood: 'sad', details: null, genuine: false },
  ].forEach(({ ago, reason, mood, details, genuine }) =>
    add('exception_logs', {
      exception_date: day(-ago),
      reason_category: reason,
      reason_details: details,
      mood,
      was_genuine: genuine,
      reflection_note: null,
      task_id: null,
      routine_id: null,
      schedule_entry_id: null,
      created_at: at(-ago, '21:30'),
    }),
  );

  add('schedule_templates', { title: 'Inbox and planning', start_time: '08:45', end_time: '09:15', days_of_week: [1, 2, 3, 4, 5], is_active: true });

  for (let ago = HISTORY_DAYS; ago >= 1; ago--) {
    const summary = summarise(day(-ago), (table) => tables[table] ?? []);
    if (summary) add('daily_summaries', summary);
  }

  const badges = BADGES.map(([name, description, icon, category, xp_reward, requirement_type, requirement_value]) =>
    add('badges', { name, description, icon, category, xp_reward, requirement_type, requirement_value }),
  );
  ['First Blood', 'Week Warrior', 'Level 5', 'Goal Crusher', 'Level 10'].forEach((name, index) =>
    add('user_badges', {
      badge_id: badges.find((badge) => badge.name === name)?.id,
      earned_at: at(-22 + index * 5, '20:00'),
    }),
  );

  const total = (column: string) => tables.daily_summaries.reduce((sum, row) => sum + (row[column] as number), 0);
  const xp = total('total_xp_earned');
  tables.profiles = [
    {
      id: user_id,
      display_name: 'Demo User',
      avatar_url: null,
      xp_points: xp,
      level: Math.floor(xp / XP_PER_LEVEL) + 1,
      current_streak: 6,
      best_streak: 12,
      streak_freeze_count: 2,
      total_tasks_completed: total('tasks_completed'),
      calorie_goal: 2100,
      activity_level: 'moderate',
      age: 25,
      weight_kg: 70,
      height_cm: 175,
      gender: null,
      created_at: at(-60, '09:00'),
      updated_at: now.toISOString(),
    },
  ];

  return tables;
};

// Typical values per 100 g, and the weight of one piece.
const FOODS: { match: RegExp; name: string; piece: number; per100: [number, number, number, number, number] }[] = [
  { match: /banana/i, name: 'Banana', piece: 118, per100: [89, 1.1, 22.8, 0.3, 2.6] },
  { match: /apple/i, name: 'Apple', piece: 182, per100: [52, 0.3, 13.8, 0.2, 2.4] },
  { match: /egg/i, name: 'Egg', piece: 50, per100: [143, 12.6, 0.7, 9.5, 0] },
  { match: /chicken/i, name: 'Chicken breast, cooked', piece: 120, per100: [165, 31, 0, 3.6, 0] },
  { match: /rice/i, name: 'White rice, cooked', piece: 150, per100: [130, 2.7, 28.2, 0.3, 0.4] },
  { match: /oat/i, name: 'Oats, dry', piece: 40, per100: [389, 16.9, 66.3, 6.9, 10.6] },
  { match: /bread|toast/i, name: 'Whole wheat bread', piece: 32, per100: [252, 12.5, 42.7, 3.5, 6] },
  { match: /roti|chapati/i, name: 'Roti', piece: 40, per100: [297, 9.6, 46.4, 7.5, 4.9] },
  { match: /paneer/i, name: 'Paneer', piece: 25, per100: [321, 21.4, 3.6, 25, 0] },
  { match: /dal|lentil/i, name: 'Lentils, cooked', piece: 200, per100: [116, 9, 20.1, 0.4, 7.9] },
  { match: /milk/i, name: 'Whole milk', piece: 244, per100: [61, 3.2, 4.8, 3.3, 0] },
];

const lookupNutrition = (body: Row) => {
  const food = FOODS.find(({ match }) => match.test(String(body.query ?? '')));
  if (!food) return { found: false };
  const amount = Number(body.quantity) || 1;
  const factor = (body.unit === 'grams' ? amount : amount * food.piece) / 100;
  const [calories, protein, carbs, fats, fiber] = food.per100.map((value) => value * factor);
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    found: true,
    product_name: food.name,
    nutrients: {
      calories: Math.round(calories),
      protein_grams: round(protein),
      carbs_grams: round(carbs),
      fats_grams: round(fats),
      fiber_grams: round(fiber),
      sugar_grams: 0,
      sodium_mg: 0,
      saturated_fat_grams: 0,
      vitamin_a_iu: 0,
      vitamin_c_mg: 0,
      calcium_mg: 0,
      iron_mg: 0,
    },
  };
};

const motivation = ({ level, streak, tasksCompletedToday, tasksPending }: Row) => {
  const pending = Number(tasksPending) || 0;
  const done = Number(tasksCompletedToday) || 0;
  const next =
    pending > 0
      ? `${pending} task${pending === 1 ? '' : 's'} left today. Start with the hardest one.`
      : 'Today’s list is clear. Use the time to plan tomorrow.';
  return { message: `Level ${level}, ${streak} days in a row and ${done} done today. ${next}` };
};

const generateDailySummary = (body: Row, db: LocalDatabase) => {
  const date = String(body.date ?? day(-1));
  const summary = summarise(date, db.rows);
  if (summary) db.upsert('daily_summaries', summary, ['user_id', 'summary_date']);
  return { success: true, date, summariesGenerated: summary ? 1 : 0 };
};

const endDemo = () => {
  localStorage.removeItem(DEMO_FLAG);
  // Another full load, so real accounts get the real client back.
  window.location.assign('/auth');
};

export const createDemoClient = () =>
  createLocalClient({
    storageKey: 'lifescript_demo_db',
    seed,
    getUser: () => (isDemoMode() ? DEMO_USER : null),
    onSignOut: endDemo,
    // Mirrors the column defaults in supabase/migrations.
    defaults: {
      tasks: { description: null, priority: 'medium', difficulty: 3, xp_reward: 10, is_completed: false, completed_at: null },
      goals: { description: null, category: null, progress_percentage: 0, is_completed: false },
      routines: { category: 'lifestyle', is_flexible: false, days_of_week: [1, 2, 3, 4, 5, 6, 7], xp_reward: 5, is_active: true },
      schedule_entries: { entry_type: 'task', is_completed: false, completed_at: null },
      schedule_templates: { is_active: true },
      reminders: { priority: 1, is_completed: false, reminder_time: null },
      notes: { tags: [] },
      daily_goals: {
        steps_target: 10000,
        steps_actual: 0,
        work_hours_target: 8,
        work_hours_actual: 0,
        sleep_hours_target: 8,
        sleep_hours_actual: 0,
      },
    },
    functions: {
      'ai-motivation': motivation,
      'lookup-nutrition': lookupNutrition,
      'analyze-nutrition': () => ({ identified: false }),
      'generate-daily-summary': generateDailySummary,
      'streak-freeze-feedback': ({ streak_days }) => ({
        message: `Your ${streak_days}-day streak is safe. Pick one small task tomorrow and keep it going.`,
      }),
    },
  });
