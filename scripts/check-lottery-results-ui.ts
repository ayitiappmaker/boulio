import { readFileSync } from 'node:fs';

const results = readFileSync('src/app/results.tsx', 'utf8');
const card = readFileSync('src/components/ResultCard.tsx', 'utf8');
const data = readFileSync('src/lib/publicData.ts', 'utf8');
const i18n = readFileSync('src/lib/i18n.ts', 'utf8');

let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

check('the results home uses the approved heading and subtitle', results.includes("t('lotteryResultsHeading')") && results.includes("t('lotteryResultsInstruction')") && i18n.includes("lotteryResultsHeading: 'Rezilta bolèt'") && i18n.includes("lotteryResultsInstruction: 'Gade dènye rezilta Pick 3 ak Pick 4.'"));
check('latest results, another date, and draw browsing are available', results.includes("t('lotteryLatestTitle')") && results.includes("t('lotteryChooseDateTitle')") && results.includes("t('lotteryChooseDrawTitle')"));
check('favorites are deferred because no saved-draw storage exists', !results.includes('lotteryFavorites') && !results.includes('Favori') && !results.includes('AsyncStorage'));
check('results stay informational', !/\b(bet|wager|pari|parier|mise)\b/i.test(results) && !/\b(bet|wager)\b/i.test(card));
check('the screen still reads the public lottery feed', results.includes('fetchLotteryResultsFeed') && !results.includes('supabase'));
check('lottery ingestion is unchanged', data.includes(".from('lottery_results')") && data.includes('result_date'));
check('result cards still show Pick 3 and Pick 4 from the feed', card.includes("result.game === 'Pick 3'") && card.includes("result.game === 'Pick 4'") && results.includes('<ResultCard'));
check('an unavailable date still uses the existing empty state', results.includes("t('resultsUnavailable')") && results.includes("t('resultsUnavailableDetail')"));
check('sample and stale results stay labeled', results.includes('resultsStatus_'));
check('navigation controls keep a 48 point target', results.includes('minHeight: Layout.minTouchTarget'));
check('the five languages have the new lottery copy', ['en', 'ht', 'fr', 'es', 'pt'].every(() => i18n.includes('lotteryOfficialOnly')) && i18n.split('lotteryMorning:').length === 6);

if (failed) {
  console.error(`${failed} lottery results checks failed`);
  process.exit(1);
}

console.log('lottery results checks passed');
