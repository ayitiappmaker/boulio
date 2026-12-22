import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const jsx = (type, props) => ({ type, props: props ?? {} });
const stub = () => null;
const gate = { createLoginSubmissionGate() { let busy = false; return { enter() { if (busy) return false; busy = true; return true; }, leave() { busy = false; } }; } };

function find(root, predicate) {
  if (!root || typeof root !== 'object') return null;
  if (predicate(root)) return root;
  for (const child of [root.props?.children].flat(Infinity)) {
    const match = find(child, predicate);
    if (match) return match;
  }
  return null;
}

function harness(kind, platform = 'web') {
  const business = kind === 'business';
  const path = business ? '../app/business/register.tsx' : '../app/login.tsx';
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const states = [], refs = [];
  let stateCursor = 0, refCursor = 0, signupCalls = 0;
  let finishSignup;
  const pendingSignup = new Promise(resolve => { finishSignup = resolve; });
  const saved = [];
  const copy = { requiredFields: 'required', passwordTooShort: 'short', passwordMismatch: 'mismatch', confirmPassword: 'confirm', password: 'password', creatingAccount: 'creating', createAccount: 'create', signupFailedRetry: 'generic', signupUncertain: 'uncertain', unfinishedRegistrationRecovery: 'recover', registrationDiagnostic: {} };
  const react = {
    useState(initial) {
      const index = stateCursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
  };
  const native = { View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView', Linking: {}, Platform: { OS: platform }, StyleSheet: { create: value => value } };
  const modules = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native': native,
    'expo-router': { useRouter: () => ({ replace: stub, back: stub }), useLocalSearchParams: () => ({ mode: 'signUp' }) },
    'expo-symbols': { SymbolView: 'SymbolView' },
    '@/components/PrimaryButton': { PrimaryButton: 'PrimaryButton' },
    '@/components/business/businessTheme': { BusinessColors: {}, BusinessFonts: {}, BusinessStyles: {} },
    '@/components/business/BusinessLayout': { BusinessLayout: 'BusinessLayout' },
    '@/constants/theme': { Colors: { light: {} }, Layout: {}, Radius: {}, Spacing: {} },
    '@/lib/i18n': { t: key => key, useLanguage: stub },
    '@/lib/commercialI18n': { useCommercialCopy: () => copy },
    '@/lib/auth': {
      getCurrentSession: async () => null,
      signUpWithEmailPassword: async () => { signupCalls++; return pendingSignup; },
      signInWithEmailPassword: stub, sendPasswordResetEmail: stub, resendSignupConfirmation: stub,
    },
    '@/lib/passwordPolicy': { isPasswordLongEnough: value => value.length >= 12 },
    '@/lib/loginSubmissionGate': gate,
    '@/lib/commercial': { createRegistrationRequestId: () => 'synthetic-id', registerCommercialAccount: stub, getCommercialAccounts: stub },
    '@/lib/commercialRegistrationDraft': {
      getRegistrationDraftRecord: async () => null,
      getRegistrationDraft: async () => null,
      saveRegistrationDraft: async (_email, registration, state) => { saved.push({ registration, state }); },
      clearRegistrationDraft: stub,
    },
    '@/lib/commercialSignupOutcome': { CommercialSignupError: class extends Error {} },
    '@/lib/commercialRegistrationDiagnostics': {
      RegistrationDiagnosticError: class extends Error {},
      registrationStage: async (_code, action) => action(),
      secureRegistrationRequestId: action => action(),
    },
    '@/lib/commercialRegistrationRecovery': {
      registrationAction: () => 'proceed', protectedRegistration: (_existing, candidate) => candidate,
      confirmedRegistration: (_existing, candidate) => candidate,
    },
    '@/lib/webLoginDestination': { resolveWebLoginDestination: stub },
  };
  const context = { exports: {}, require: name => { assert.ok(modules[name], name); return modules[name]; } };
  vm.runInNewContext(code, context);
  function render() { stateCursor = 0; refCursor = 0; return context.exports.default(); }
  render();
  if (business) {
    states[1] = 'Synthetic business'; states[2] = 'owner@example.test'; states[3] = '5550000';
    states[4] = 'abcdefghijkl'; states[5] = 'abcdefghijkl';
  } else {
    states[1] = 'owner@example.test'; states[2] = 'abcdefghijkl';
  }
  function controls() {
    const tree = render();
    const passwordField = find(tree, node => node.type === 'TextInput' && (business ? node.props.accessibilityLabel === 'confirm' : node.props.secureTextEntry));
    const button = find(tree, node => node.type === 'PrimaryButton' && node.props.label === (business ? 'create' : 'signUp'));
    assert.ok(passwordField); assert.ok(button);
    return { passwordField, button, tree };
  }
  return { states, saved, controls, finishSignup, get signupCalls() { return signupCalls; } };
}

for (const kind of ['personal', 'business']) {
  test(`${kind}: Enter and button share one in-flight signup`, async () => {
    const app = harness(kind);
    const { passwordField, button, tree } = app.controls();
    assert.equal(typeof passwordField.props.onSubmitEditing, 'function');
    assert.equal(find(tree, node => node.type === 'TextInput' && node.props.multiline === true), null);
    passwordField.props.onSubmitEditing();
    passwordField.props.onSubmitEditing();
    button.props.onPress();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.signupCalls, 1);
    app.finishSignup(null);
    await new Promise(resolve => setImmediate(resolve));
    if (kind === 'business') assert.equal(app.saved.at(-1).state, 'awaiting_verification');
  });

  test(`${kind}: invalid password keeps validation and native has no Enter handler`, async () => {
    const app = harness(kind);
    app.states[kind === 'business' ? 4 : 2] = 'short';
    app.controls().passwordField.props.onSubmitEditing();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.signupCalls, 0);
    assert.equal(app.states[kind === 'business' ? 9 : 5], kind === 'business' ? 'short' : 'passwordTooShort');
    const nativeApp = harness(kind, 'ios');
    assert.equal(nativeApp.controls().passwordField.props.onSubmitEditing, undefined);
  });
}

for (const kind of ['personal', 'business']) {
  test(`${kind}: registration button alone still submits once`, async () => {
    const app = harness(kind);
    app.controls().button.props.onPress();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.signupCalls, 1);
    app.finishSignup(null);
    await new Promise(resolve => setImmediate(resolve));
  });
}

test('business: mismatched confirmation keeps existing validation and no signup', async () => {
  const app = harness('business');
  app.states[5] = 'different-password';
  app.controls().passwordField.props.onSubmitEditing();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.signupCalls, 0);
  assert.equal(app.states[9], 'mismatch');
});
