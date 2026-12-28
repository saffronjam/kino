import { expect, test } from 'bun:test'
import { pairingCode } from '../src/scan-tv'

test('only accepts Kino pairing URLs for this server', () => {
  const origin = 'https://kino.test'
  expect(pairingCode(origin + '/#pair/ABCD-2345', origin)).toBe('ABCD-2345')
  for (const value of [
    'https://other.test/#pair/ABCD-2345',
    origin + '.invalid/#pair/ABCD-2345',
    origin + '/#pair/0123-4567',
    origin + '/#pair/ABCD-2345/more',
    origin + '/#invite/ABCD-2345',
    'ABCD-2345',
  ]) {
    expect(pairingCode(value, origin)).toBeUndefined()
  }
})
