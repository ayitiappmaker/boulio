import type { LotteryGame } from '@/lib/types';

const EXPECTED_DIGITS: Record<LotteryGame, number> = {
  'Pick 3': 3,
  'Pick 4': 4,
};

export function formatLotteryDigits(game: LotteryGame, numbers: string[]): string | null {
  const expected = EXPECTED_DIGITS[game];
  const combined = numbers.map((number) => number.trim()).filter((number) => number.length > 0).join('');
  if (combined.length !== expected || !/^\d+$/.test(combined)) {
    return null;
  }
  return combined;
}
