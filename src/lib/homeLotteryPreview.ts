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
      (result.publishedAt === null ||
        Number.isFinite(Date.parse(result.publishedAt))) &&
      formatLotteryDigits(
        result.game,
        result.winningNumbers,
      ) !== null
    )
    .sort((a, b) => {
      const order: Record<string, number> = {
        Morning: 0,
        Midday: 1,
        Evening: 2,
        Night: 3,
      };

      if (a.publishedAt && b.publishedAt) {
        return Date.parse(b.publishedAt) -
          Date.parse(a.publishedAt);
      }

      if (a.publishedAt) return -1;
      if (b.publishedAt) return 1;

      return order[b.draw] - order[a.draw] ||
        a.state.localeCompare(b.state);
    });
}


export function selectLatestHomeLotteryDraw(
  results: PublicLotteryResult[],
  drawDate: string,
): PublicLotteryResult[] {
  const eligible = selectHomeLotteryResults(results, drawDate);
  const latest = eligible[0];

  if (!latest) return [];

  const matching = eligible.filter(
    (result) =>
      result.state === latest.state &&
      result.draw === latest.draw &&
      result.date === latest.date
  );

  return ['Pick 3', 'Pick 4'].flatMap((game) => {
    const result = matching.find((item) => item.game === game);
    return result ? [result] : [];
  });
}
