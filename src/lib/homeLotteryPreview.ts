import type { PublicLotteryResult } from './publicData';
import { formatLotteryDigits } from './lotteryNumbers';

export function selectHomeLotteryResults(
  results: PublicLotteryResult[],
  drawDate: string,
): PublicLotteryResult[] {
  return results
    .filter((result) =>
      result.date === drawDate &&
      (result.trustStatus === 'verified' ||
        result.trustStatus === 'source_matched') &&
      (result.verificationStatus === 'formally_verified' ||
        result.verificationStatus === 'source_matched') &&
      !!result.publishedAt &&
      Number.isFinite(Date.parse(result.publishedAt)) &&
      formatLotteryDigits(
        result.game,
        result.winningNumbers,
      ) !== null
    )
    .sort((a, b) =>
      Date.parse(b.publishedAt!) -
      Date.parse(a.publishedAt!)
    );
}
