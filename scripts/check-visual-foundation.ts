import { readFileSync } from 'node:fs';

const files = {
  theme: readFileSync('src/constants/theme.ts', 'utf8'),
  button: readFileSync('src/components/PrimaryButton.tsx', 'utf8'),
  chip: readFileSync('src/components/ChipSelector.tsx', 'utf8'),
  product: readFileSync('src/components/TopUpAmountCard.tsx', 'utf8'),
  airtime: readFileSync('src/components/AirtimeAmountCard.tsx', 'utf8'),
  layout: readFileSync('src/app/_layout.tsx', 'utf8'),
  topup: readFileSync('src/app/topup.tsx', 'utf8'),
  phone: readFileSync('src/components/SenderPhoneField.tsx', 'utf8'),
};

let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}`);
    return;
  }
  console.log(`PASS ${name}`);
}

check('approved primary green is unchanged', files.theme.includes("primary: '#08664C'"));
check('approved background is unchanged', files.theme.includes("background: '#FFFFFF'"));
check('approved primary text is unchanged', files.theme.includes("textPrimary: '#142C28'"));
check('approved secondary text is unchanged', files.theme.includes("textSecondary: '#52655E'"));
check('approved secondary surface is unchanged', files.theme.includes("surfaceMuted: '#F0F4F2'"));
check('approved border is unchanged', files.theme.includes("border: '#DDE5E1'"));
check('Inter remains the shared typeface', files.theme.includes("regular: 'Inter_400Regular'") && files.theme.includes("semiBold: 'Inter_600SemiBold'"));
check('disabled control uses a neutral gray', files.theme.includes("disabled: '#D9DDDB'") && files.theme.includes("disabledText: '#3D4A46'"));

check('primary button stays solid green', files.button.includes('backgroundColor: Colors.light.primary'));
check('primary button text stays white', files.button.includes("color: '#FFFFFF'"));
check('secondary button is white with a green outline', files.button.includes('backgroundColor: Colors.light.surface') && files.button.includes('borderColor: Colors.light.primary'));
check('secondary button text is green', files.button.includes('color: Colors.light.primary'));
check('disabled button uses the neutral gray tokens', files.button.includes('backgroundColor: Colors.light.disabled') && files.button.includes('color: Colors.light.disabledText'));
check('disabled button stays non-interactive', files.button.includes('disabled={disabled}') && files.button.includes('pressed && !disabled'));
check('button labels use Inter semibold', files.button.includes('fontFamily: Fonts.semiBold'));

check('chips keep their radio selection behavior', files.chip.includes('accessibilityRole="radio"') && files.chip.includes('onPress={() => onChange(option)}'));
check('selected chips use a check as well as color', files.chip.includes('✓') && files.chip.includes('accessibilityElementsHidden'));
check('unselected chips stay on a white surface', files.chip.includes('backgroundColor: Colors.light.surface') && files.chip.includes('borderColor: Colors.light.border'));

const badgeStart = files.product.indexOf('selectedBadge:');
const badgeBlock = files.product.slice(badgeStart, files.product.indexOf('selectedBadgePlaceholder:'));
check('selected product badge is white with green text', badgeBlock.includes('backgroundColor: Colors.light.surface') && files.product.includes('selectedBadgeText:') && files.product.slice(files.product.indexOf('selectedBadgeText:')).includes('color: Colors.light.primary'));
check('selected product tag no longer uses the off-palette gray', !files.product.includes('#D9DFE8'));
check('product selection behavior is unchanged', files.product.includes('onPress={onPress}') && files.product.includes('accessibilityState={{ checked: Boolean(selected) }}'));

check('airtime cards mark selection with a check', files.airtime.includes('✓') && files.airtime.includes('accessibilityState={{ checked: Boolean(selected) }}'));
check('airtime card presses are unchanged', files.airtime.includes('onPress={onPress}'));

check('language selection no longer uses the blue wash', !files.layout.includes('#EFF6FF') && files.layout.includes('backgroundColor: Colors.light.primarySoft'));
check('language selection shows a check', files.layout.includes('✓') && files.layout.includes('setLanguage(language.code)'));

check('back actions use the secondary button without new handlers', (files.topup.match(/variant="secondary"/g) ?? []).length === 7 && files.topup.includes('onPress={() => setSendStep(1)}') && files.topup.includes('confirmSendOrder()'));
check('payment button guards are unchanged', files.topup.includes('disabled={sendSubmitting || !selectedSendProduct || sendCheckoutBlocked || !senderPhoneValid || !senderEmailValid || !sendPhoneValid || !confirmedSendCarrier || carrierMismatch || unresolvedSendCarrierMismatch}'));
check('country choices keep a 48 point target', files.phone.includes('minHeight: Layout.minTouchTarget'));

if (failed > 0) {
  console.error(`${failed} visual foundation checks failed`);
  process.exit(1);
}

console.log('visual foundation checks passed');
