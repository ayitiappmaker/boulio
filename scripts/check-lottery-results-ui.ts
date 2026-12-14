import { readFileSync } from 'node:fs';

import { formatLotteryDigits } from '../src/lib/lotteryNumbers.ts';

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
check('an unavailable date distinguishes missing results from a source failure', results.includes("t('resultsUnavailable')") && results.includes("t(unavailableReason ? 'resultsSourceUnavailable' : 'resultsUnavailableDetail')"));
check('date navigation and refresh request the selected date and ignore late responses', results.includes('fetchLotteryResultsFeed({}, listQuery.date)') && results.includes('[listQuery.date, refreshRevision]') && results.includes('if (active) setFeed(nextFeed)') && results.includes('<RefreshControl'));
check('sample and stale results stay labeled', results.includes('resultsStatus_'));
check('navigation controls keep a 48 point target', results.includes('minHeight: Layout.minTouchTarget'));
check('the five languages have the new lottery copy', i18n.split('lotteryOfficialOnly:').length === 6 && i18n.split('lotteryToday:').length === 6 && i18n.split('lotteryYesterday:').length === 6);
check('today and yesterday shortcuts use the draw calendar', results.includes("t('lotteryToday')") && results.includes("t('lotteryYesterday')") && results.includes('shiftIsoDate(today, -1)') && results.includes('getDrawDate()'));
check('midday stays the daytime draw and evening stays Aswè', results.includes("t('lotteryDaytime')") && i18n.includes("lotteryDaytime: 'Midi'") && i18n.includes("lotteryEvening: 'Aswè'") && !results.includes('lotteryMorning'));
check('published examples are not hardcoded', !results.includes('5972') && !results.includes('0649') && !card.includes('5972') && !card.includes('0649'));
check('digits combine into one number and keep leading zeros', formatLotteryDigits('Pick 3', ['0', '4', '5']) === '045' && formatLotteryDigits('Pick 4', ['0', '6', '4', '9']) === '0649' && formatLotteryDigits('Pick 3', ['3', '4', '5']) === '345' && formatLotteryDigits('Pick 4', ['06', '49']) === '0649');
check('incomplete numbers are not padded or truncated', formatLotteryDigits('Pick 3', ['3', '4']) === null && formatLotteryDigits('Pick 4', ['5', '9', '7', '2', '0']) === null && formatLotteryDigits('Pick 3', ['12', '3', '4']) === null);
check('day and evening cards use separate surfaces', card.includes('primarySoft') && card.includes('#FBF6E4') && card.includes("backgroundColor: Colors.light.primary"));

if (failed) {
  console.error(`${failed} lottery results checks failed`);
  process.exit(1);
}

console.log('lottery results checks passed');
