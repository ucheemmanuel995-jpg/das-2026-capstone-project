import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newId, newReference, referenceCode } from '../src/domain/ids.js';

describe('ids', () => {
  it('newId gives a different id every time', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newId()));
    assert.equal(ids.size, 1000);
  });

  it('newReference is 8 readable characters without 0, O, 1, I', () => {
    for (let i = 0; i < 500; i += 1) assert.match(newReference(), /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(newReference(5).length, 5);
  });

  it('references are not repeated in a large sample', () => {
    assert.equal(new Set(Array.from({ length: 5000 }, () => newReference())).size, 5000);
  });

  it('keeps the old referenceCode name working', () => {
    assert.equal(referenceCode, newReference);
  });

  it('never uses Math.random', () => {
    const source = readFileSync(new URL('../src/domain/ids.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source.replace(/\/\/.*$/gm, ''), /Math\.random/);
  });
});
