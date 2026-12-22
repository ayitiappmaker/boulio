import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const calls = [];
const router = { push: destination => calls.push(['push', destination]), back: () => calls.push(['back']), replace: destination => calls.push(['replace', destination]) };
const jsx = (type, props) => ({ type, props: props ?? {} });
const native = { Pressable: 'Pressable', Text: 'Text', View: 'View', ScrollView: 'ScrollView', TextInput: 'TextInput', Linking: { openURL: () => {} }, Platform: { OS: 'web' }, StyleSheet: { create: value => value } };
const baseModules = {
  react: { useRef: value => ({ current: value }), useState: value => [value, () => {}] },
  'react/jsx-runtime': { jsx, jsxs: jsx },
  'react-native': native,
  'expo-router': { useRouter: () => router, useLocalSearchParams: () => ({}) },
  '@/components/PrimaryButton': { PrimaryButton: 'PrimaryButton' },
  '@/constants/theme': { Colors: { light: { background: '#fff', surface: '#fff', text: '#000', textSecondary: '#555', primary: '#08664c', border: '#ddd', primarySoft: '#eee' } }, Layout: { readingMaxWidth: 560, minTouchTarget: 44 }, Radius: { md: 12 }, Spacing: { xs: 8, sm: 12, md: 16, lg: 24, xl: 32, xxl: 48 } },
  '@/lib/i18n': { t: key => key, useLanguage: () => 'ht' },
  '@/lib/auth': { sendPasswordResetEmail: () => {}, signInWithEmailPassword: () => {}, signUpWithEmailPassword: () => {} },
  '@/lib/passwordPolicy': { isPasswordLongEnough: () => true },
  '@/lib/commercial': { getCommercialAccounts: () => [] },
  '@/lib/commercialRegistrationDraft': { getRegistrationDraft: () => null },
  '@/lib/webLoginDestination': { resolveWebLoginDestination: () => '/account' },
  '@/lib/loginSubmissionGate': { createLoginSubmissionGate: () => ({ enter: () => true, leave: () => {} }) },
};
function render(relativePath, overrides = {}) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const context = { exports: {}, window: { location: { assign: path => calls.push(['assign', path]) }, history: { back: () => calls.push(['historyBack']) } }, require: name => ({ ...baseModules, ...overrides })[name] };
  vm.runInNewContext(code, context);
  return context.exports.default();
}
function find(root, predicate) {
  if (!root || typeof root !== 'object') return null;
  if (predicate(root)) return root;
  for (const child of [root.props?.children].flat(Infinity)) {
    const match = find(child, predicate);
    if (match) return match;
  }
  return null;
}

test('Enskri opens choice; personal and business retain existing destinations', () => {
  calls.length = 0;
  const login = render('../app/login.tsx');
  find(login, node => node.type === 'Pressable' && node.props.children?.props?.children === 'signUp').props.onPress();
  assert.deepEqual(calls[0], ['assign', '/register-choice']);
  const choice = render('../app/register-choice.tsx');
  find(choice, node => node.props?.accessibilityLabel === 'personalAccount').props.onPress();
  find(choice, node => node.props?.accessibilityLabel === 'businessAccount').props.onPress();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.slice(1))), [
    ['assign', '/login?mode=signUp'],
    ['assign', '/business/register'],
  ]);
});

test('choice back control returns through router history', () => {
  calls.length = 0;
  const choice = render('../app/register-choice.tsx');
  find(choice, node => node.props?.accessibilityLabel === 'back').props.onPress();
  assert.deepEqual(calls, [['historyBack']]);
});

test('personal destination opens the existing consumer signup mode', () => {
  const login = render('../app/login.tsx', { 'expo-router': { useRouter: () => router, useLocalSearchParams: () => ({ mode: 'signUp' }) } });
  assert.ok(find(login, node => node.type === 'Text' && node.props.children === 'signUp'));
});

test('native registration navigation retains router history', () => {
  calls.length = 0;
  const nativeModules = { 'react-native': { ...native, Platform: { OS: 'ios' } } };
  const login = render('../app/login.tsx', nativeModules);
  find(login, node => node.type === 'Pressable' && node.props.children?.props?.children === 'signUp').props.onPress();
  const choice = render('../app/register-choice.tsx', nativeModules);
  find(choice, node => node.props?.accessibilityLabel === 'personalAccount').props.onPress();
  find(choice, node => node.props?.accessibilityLabel === 'businessAccount').props.onPress();
  find(choice, node => node.props?.accessibilityLabel === 'back').props.onPress();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['push', '/register-choice'],
    ['push', { pathname: '/login', params: { mode: 'signUp' } }],
    ['push', '/business/register'],
    ['back'],
  ]);
});

test('web login close navigates to the public website in the same tab', () => {
  calls.length = 0;
  const login = render('../app/login.tsx');
  find(login, node => node.type === 'Pressable' && node.props.accessibilityLabel === 'close').props.onPress();
  assert.deepEqual(calls, [['assign', 'https://boulio.app']]);
});

test('native login close keeps router back navigation', () => {
  calls.length = 0;
  const login = render('../app/login.tsx', { 'react-native': { ...native, Platform: { OS: 'ios' } } });
  find(login, node => node.type === 'Pressable' && node.props.accessibilityLabel === 'close').props.onPress();
  assert.deepEqual(calls, [['back']]);
});
