import type { LotteryDraw, LotteryState } from './types';

const TWO_DRAWS: LotteryDraw[] = ['Midday', 'Evening'];
const GEORGIA_DRAWS: LotteryDraw[] = ['Midday', 'Evening', 'Night'];
const TENNESSEE_DRAWS: LotteryDraw[] = ['Morning', 'Midday', 'Evening'];
const TEXAS_DRAWS: LotteryDraw[] = ['Morning', 'Midday', 'Evening', 'Night'];

export function getDrawsForState(state: LotteryState): LotteryDraw[] {
  if (state === 'Georgia') return GEORGIA_DRAWS;
  if (state === 'Tennessee') return TENNESSEE_DRAWS;
  if (state === 'Texas') return TEXAS_DRAWS;
  return TWO_DRAWS;
}
