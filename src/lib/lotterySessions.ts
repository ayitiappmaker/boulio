import type { LotteryDraw, LotteryState } from './types';

const TWO_DRAWS: LotteryDraw[] = ['Midday', 'Evening'];
const GEORGIA_DRAWS: LotteryDraw[] = ['Midday', 'Evening', 'Night'];

export function getDrawsForState(state: LotteryState): LotteryDraw[] {
  return state === 'Georgia' ? GEORGIA_DRAWS : TWO_DRAWS;
}
