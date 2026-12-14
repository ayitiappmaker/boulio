import type { LotteryDraw, LotteryState } from './types';

// Keep the existing state schedules and hide exceptions on the drawing date.
export function filterScheduledDraws(state: LotteryState, date: string, draws: LotteryDraw[]): LotteryDraw[] {
  const sunday = new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
  if (sunday && state === 'Texas') return [];
  return sunday && state === 'Tennessee' ? draws.filter((draw) => draw === 'Evening') : draws;
}
