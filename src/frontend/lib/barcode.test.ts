import { expect, mock, test } from 'bun:test';

mock.module('zxing-wasm/reader/zxing_reader.wasm?url', () => ({ default: '/reader.wasm' }));
const { clarify, productCode } = await import('./barcode');

test.each([['3017620422003', '3017620422003'], ['4 001686 301555', '4001686301555'], ['96385074', '96385074'], ['036000291452', '0036000291452']])(
  '%s is a product code', (raw, code) => expect(productCode(raw)).toBe(code));
test.each(['', '3017620422004', '96385075', '00000000', '301762042200', 'abcdefgh', '30176204220031'])(
  '%s is none', (raw) => expect(productCode(raw)).toBeNull());

// 96 wide, 12 high: bars of 4 pixels, the light falls off to the right.
const picture = (value: (x: number, y: number) => number) => {
  const data = new Uint8ClampedArray(96 * 12 * 4);
  for (let i = 0; i < 96 * 12; i++) data.fill(value(i % 96, Math.floor(i / 96)), i * 4, i * 4 + 3);
  return { data, width: 96, height: 12 };
};
const row = ({ data, width }: { data: Uint8ClampedArray; width: number }, y: number) =>
  Array.from({ length: width }, (_, x) => (data[(y * width + x) * 4] ? ' ' : '#')).join('');

test('bars stay where they are in noise and uneven light', () => {
  const bars = (x: number) => Math.floor(x / 4) % 2 === 0;
  const out = clarify(picture((x, y) => ((bars(x) ? 60 : 180) + ((x * 7 + y * 13) % 5) * 12) * (1 - x / 400)));
  expect([out.width, out.height]).toEqual([96, 2]);
  expect(row(out, 0)).toBe('####    '.repeat(12));
  expect(row(out, 1)).toBe('####    '.repeat(12));
});
test('an even surface is white', () => expect(row(clarify(picture((x) => 100 + (x % 3))), 0)).toBe(' '.repeat(96)));
