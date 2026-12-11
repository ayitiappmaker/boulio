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
  carrier: readFileSync('src/components/CarrierChoice.tsx', 'utf8'),
  logo: readFileSync('src/components/BrandLogo.tsx', 'utf8'),
  account: readFileSync('src/app/account.tsx', 'utf8'),
  i18n: readFileSync('src/lib/i18n.ts', 'utf8'),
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
check('disabled control uses a light neutral surface and muted text', files.theme.includes("disabled: '#F0F4F2'") && files.theme.includes("disabledText: '#52655E'"));
check('brand yellow, Digicel red, and Natcom blue are defined', files.theme.includes("brandYellow: '#F2C530'") && files.theme.includes("digicel: '#E60026'") && files.theme.includes("natcom: '#0072CE'"));
check('yellow is not the primary button color', !files.button.includes('brandYellow') && !files.button.includes('#F2C530'));

check('primary button stays solid green', files.button.includes('backgroundColor: Colors.light.primary'));
check('primary button text stays white', files.button.includes("color: '#FFFFFF'"));
check('secondary button is white with a green outline', files.button.includes('backgroundColor: Colors.light.surface') && files.button.includes('borderColor: Colors.light.primary'));
check('secondary button text is green', files.button.includes('color: Colors.light.primary'));
check('disabled button uses the neutral gray tokens', files.button.includes('backgroundColor: Colors.light.disabled') && files.button.includes('color: Colors.light.disabledText'));
check('disabled button stays non-interactive', files.button.includes('disabled={disabled}') && files.button.includes('pressed && !disabled'));
check('button labels use Inter semibold', files.button.includes('fontFamily: Fonts.semiBold'));
check('buttons use the reference corner radius', files.button.includes('borderRadius: Radius.control') && files.theme.includes('control: 14'));
check('disabled continue text does not add Andikape', !files.button.includes('Andikape') && !files.topup.includes('Andikape'));

check('chips keep their radio selection behavior', files.chip.includes('accessibilityRole="radio"') && files.chip.includes('onPress={() => onChange(option)}'));
check('selected chips use a check as well as color', files.chip.includes('✓') && files.chip.includes('accessibilityElementsHidden'));
check('unselected chips stay on a white surface', files.chip.includes('backgroundColor: Colors.light.surface') && files.chip.includes('borderColor: Colors.light.border'));

check('selected products use a soft green surface, green border, and check', files.product.includes('backgroundColor: Colors.light.primarySoft') && files.product.includes('borderColor: Colors.light.primary') && files.product.includes('✓'));
check('product cards do not use the illustrative reference prices', !files.product.includes('650') && !files.product.includes('5.99'));
check('product payment stays on the product total', files.product.includes('product.totalUsd') && files.product.includes('getRecipientReceivesLabel'));
check('product selection behavior is unchanged', files.product.includes('onPress={onPress}') && files.product.includes('accessibilityState={{ checked: Boolean(selected) }}'));

check('airtime cards mark selection with a check', files.airtime.includes('✓') && files.airtime.includes('accessibilityState={{ checked: Boolean(selected) }}'));
check('airtime card presses are unchanged', files.airtime.includes('onPress={onPress}'));

check('language selection no longer uses the blue wash', !files.layout.includes('#EFF6FF') && files.layout.includes('backgroundColor: Colors.light.primarySoft'));
check('language selection shows a check', files.layout.includes('✓') && files.layout.includes('setLanguage(language.code)'));

check('back actions use the secondary button without new handlers', (files.topup.match(/variant="secondary"/g) ?? []).length === 7 && files.topup.includes('onPress={() => setSendStep(1)}') && files.topup.includes('confirmSendOrder()'));
check('payment button guards stay in place without an email requirement', files.topup.includes('disabled={sendSubmitting || !selectedSendProduct || sendCheckoutBlocked || !senderPhoneValid || !sendPhoneValid || !confirmedSendCarrier || carrierMismatch || unresolvedSendCarrierMismatch}') && !files.topup.includes('keyboardType="email-address"'));
check('country choices keep a 48 point target', files.phone.includes('minHeight: Layout.minTouchTarget'));
check('carrier cards are white with carrier colors and a centered mark', files.carrier.includes('Colors.light.digicel') && files.carrier.includes('Colors.light.natcom') && files.carrier.includes('backgroundColor: Colors.light.surface') && !files.carrier.includes('backgroundColor: Colors.light.primary'));
check('carrier choice keeps the same selection callback', files.topup.includes('<CarrierChoice value={sendCarrier}') && files.topup.includes('onChange={changeSendCarrier}'));
check('the official logo file is displayed without redrawing it', files.logo.includes("require('@/assets/images/branding/boulio-logo.png')") && files.logo.includes('contentFit="contain"') && files.logo.includes('1600 / 845'));
check('navigation keeps Akèy, Voye minit, Rezilta, and Kont', files.layout.includes("ios: 'house'") && files.layout.includes("ios: 'iphone'") && files.layout.includes("ios: 'list.number'") && files.layout.includes("ios: 'person.circle'") && files.i18n.includes("topup: 'Voye minit'") && files.i18n.includes("account: 'Kont'") && !files.layout.includes('Istorik') && !files.layout.includes('house.fill'));
check('tab icons are 25dp outline marks without an active background', files.layout.includes('size={25}') && !files.layout.includes('tabIconActive') && files.layout.includes('fontSize: 12') && files.layout.includes('Colors.light.textSecondary'));
check('the header does not show a sign-in action', !files.layout.includes("t('signIn')"));
check('account overview does not show a sign-in button', !files.account.includes("label={t('signIn')}") && !files.account.includes("label={t('createAccount')}"));

if (failed > 0) {
  console.error(`${failed} visual foundation checks failed`);
  process.exit(1);
}

console.log('visual foundation checks passed');
