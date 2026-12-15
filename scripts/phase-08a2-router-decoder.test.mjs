import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const config = require('../metro.config.js')
const safeDecoder = require('../src/lib/routerSafeDecoder.cjs')

test('only query-string decoder imports use the patched bridge', () => {
  const calls = []
  const context = { originModulePath: '/app/node_modules/query-string/index.js',
    resolveRequest: (_context, target, platform) => { calls.push([target, platform]); return target } }
  const bridge = path.resolve('src/lib/routerSafeDecoder.cjs')
  assert.equal(config.resolver.resolveRequest(context, 'decode-uri-component', 'android'), bridge)
  context.originModulePath = '/app/node_modules/other/index.js'
  assert.equal(config.resolver.resolveRequest(context, 'decode-uri-component', 'android'), 'decode-uri-component')
  context.originModulePath = '/app/node_modules/query-string/index.js'
  assert.equal(config.resolver.resolveRequest(context, 'other-module', 'android'), 'other-module')
  assert.deepEqual(calls.map(call => call[1]), ['android', 'android', 'android'])
})

test('bridge exports patched upstream decoder and handles malformed percent runs', () => {
  assert.equal(safeDecoder, require('decode-uri-component-fixed').default)
  assert.equal(safeDecoder('hello%20world'), 'hello world')
  assert.equal(safeDecoder('%E0%A4%A'), '%E0%A4%A')
  const malformed = Array.from({ length: 4096 }, (_, index) =>
    `%${Math.floor(index / 256).toString(16).padStart(2, '0')}%${(index % 256).toString(16).padStart(2, '0')}x`).join('') + '%zz'
  const started = performance.now()
  const output = safeDecoder(malformed)
  assert.ok(output.endsWith('%zz'))
  assert.ok(performance.now() - started < 1000, 'malformed input must finish within one second')
})
