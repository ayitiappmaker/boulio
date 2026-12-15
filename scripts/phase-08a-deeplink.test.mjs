import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { getStateFromPath } = require('expo-router/build/react-navigation/core/getStateFromPath')

test('Expo Router retains deep-link query parameters and handles malformed encodings', () => {
  const options = { screens: { index: 'index' } }
  for (const [query, expected] of [
    ['x=hello%20world', 'hello world'],
    ['x=%ZZ', '%ZZ'],
    ['x=%ED%A0%80', '%ED%A0%80'],
    ['x=%E0%A4%A', '%E0%A4%A'],
  ]) {
    const state = getStateFromPath(`/index?${query}`, options)
    assert.equal(state.routes[0].params.x, expected)
  }
})
