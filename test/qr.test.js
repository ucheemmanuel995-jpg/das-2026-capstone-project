// The QR encoder. Pure checks of the structure the standard requires (always run), plus a decode with a real
// QR reader (OpenCV) when python3 + cv2 happen to be installed. That second check is what proved the codes
// scan; it is reported as skipped, with the reason, on machines that do not have a reader.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeQr } from '../public/js/qr.js';

const TICKET = `v1.${Buffer.from('{"r":"ABCD2345","iat":1795900000}').toString('base64url')}.${'a'.repeat(43)}`;
const bit = (matrix, x, y) => (matrix[y][x] ? 1 : 0);

function readFormat(matrix, first) {
  const size = matrix.length;
  let bits = 0;
  const cells = first
    ? [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]]
    : [[size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8], [size - 8, 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1]];
  cells.forEach(([x, y], i) => { bits |= bit(matrix, x, y) << i; });
  return bits;
}
function bchOk(formatBits) {
  const data = (formatBits ^ 0x5412) >>> 10;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return (((data << 10) | rem) ^ 0x5412) === formatBits;
}

describe('QR encoder structure', () => {
  it('picks the smallest size that fits (21 modules for 1 to 14 bytes, then 25, ...)', () => {
    assert.equal(encodeQr('A').length, 21);
    assert.equal(encodeQr('x'.repeat(14)).length, 21);
    assert.equal(encodeQr('x'.repeat(15)).length, 25);
    assert.equal(encodeQr(TICKET).length, 41);
  });

  it('is square, only booleans, and the same input always gives the same picture', () => {
    const a = encodeQr(TICKET);
    assert.ok(a.every((row) => row.length === a.length && row.every((cell) => typeof cell === 'boolean')));
    assert.deepEqual(a, encodeQr(TICKET));
    assert.notDeepEqual(a, encodeQr(`${TICKET}x`));
  });

  it('has the three finder patterns, the timing lines and the always-dark module', () => {
    const m = encodeQr(TICKET);
    const size = m.length;
    for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 7; x += 1) {
          const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
          assert.equal(bit(m, ox + x, oy + y), ring === 2 ? 0 : 1, `finder at ${ox},${oy} cell ${x},${y}`);
        }
      }
    }
    for (let i = 8; i < size - 8; i += 1) {
      assert.equal(bit(m, i, 6), i % 2 === 0 ? 1 : 0);
      assert.equal(bit(m, 6, i), i % 2 === 0 ? 1 : 0);
    }
    assert.equal(bit(m, 8, size - 8), 1);
  });

  it('writes valid format information twice, for error level M', () => {
    for (const text of ['A', TICKET, 'x'.repeat(200)]) {
      const m = encodeQr(text);
      const first = readFormat(m, true);
      assert.equal(first, readFormat(m, false), 'both copies agree');
      assert.ok(bchOk(first), 'the BCH check holds');
      assert.equal(((first ^ 0x5412) >>> 13) & 3, 0, 'level M');
    }
  });

  it('refuses text that is too long, and anything that is not text', () => {
    assert.throws(() => encodeQr('x'.repeat(400)), RangeError);
    assert.throws(() => encodeQr(42), TypeError);
  });
});

const hasReader = spawnSync('python3', ['-c', 'import cv2, numpy'], { stdio: 'ignore' }).status === 0;

describe('QR encoder decoded by a real reader', { skip: hasReader ? false : 'python3 with cv2 (OpenCV) is not installed here' }, () => {
  it('every size from 1 to 12 decodes back to the exact text', () => {
    const lengths = [1, 14, 15, 26, 42, 62, 84, 106, 122, 152, 180, 213, 250];
    const samples = lengths.map((n) => 'Tk9Q'.repeat(100).slice(0, n)).concat([TICKET, 'é€😀 unicode']);
    const directory = mkdtempSync(join(tmpdir(), 'qr-'));
    try {
      const file = join(directory, 'codes.json');
      writeFileSync(file, JSON.stringify(samples.map((text) => ({ text, matrix: encodeQr(text).map((row) => row.map(Number).join('')) }))));
      const script = [
        'import json,sys,numpy as np,cv2',
        'items=json.load(open(sys.argv[1])); d=cv2.QRCodeDetector(); bad=[]',
        'for it in items:',
        '    m=np.array([[int(c) for c in r] for r in it["matrix"]],dtype=np.uint8)',
        '    img=cv2.resize(np.pad((1-m)*255,4,constant_values=255).astype(np.uint8),None,fx=8,fy=8,interpolation=cv2.INTER_NEAREST)',
        '    t,_,_=d.detectAndDecode(img)',
        '    if t!=it["text"]: bad.append(len(it["text"]))',
        'print(json.dumps(bad))',
      ].join('\n');
      const result = spawnSync('python3', ['-I', '-c', script, file], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [], 'lengths that did not decode');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
