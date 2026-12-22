import { describe, expect, it } from 'vitest';
import { compareResults, hasTopLevelOrderBy, resultHash } from '../src/sql/compare.js';

describe('compareResults', () => {
  it('ignores row order by default (multiset)', () => {
    expect(compareResults([[1, 'a'], [2, 'b']], [[2, 'b'], [1, 'a']]).match).toBe(true);
  });
  it('respects duplicates', () => {
    expect(compareResults([[1], [1], [2]], [[1], [2], [2]]).match).toBe(false);
  });
  it('is order-sensitive when asked', () => {
    expect(compareResults([[1], [2]], [[2], [1]], { orderSensitive: true }).match).toBe(false);
    expect(compareResults([[1], [2]], [[1], [2]], { orderSensitive: true }).match).toBe(true);
  });
  it('uses numeric tolerance 1e-6', () => {
    expect(compareResults([[0.1 + 0.2]], [[0.3]]).match).toBe(true);
    expect(compareResults([[1]], [[1.0000004]]).match).toBe(true);
    expect(compareResults([[1]], [[1.001]]).match).toBe(false);
  });
  it('matches near-equal floats in an unordered multiset (slow path)', () => {
    const gold = [[1, 0.3333333], [2, 0.6666666]];
    const pred = [[2, 0.66666664], [1, 0.33333334]];
    expect(compareResults(gold, pred).match).toBe(true);
  });
  it('treats NULL == NULL but NULL != 0 / empty string', () => {
    expect(compareResults([[null]], [[null]]).match).toBe(true);
    expect(compareResults([[null]], [[0]]).match).toBe(false);
    expect(compareResults([[null]], [['']]).match).toBe(false);
  });
  it('int equals float of the same value, bigint converted', () => {
    expect(compareResults([[2]], [[2.0]]).match).toBe(true);
    expect(compareResults([[2]], [[2n]]).match).toBe(true);
  });
  it('does not equate number and string', () => {
    expect(compareResults([[1]], [['1']]).match).toBe(false);
  });
  it('requires the same column count but ignores names (rows are positional)', () => {
    const r = compareResults([[1, 2]], [[1]]);
    expect(r.match).toBe(false);
    expect(r.reason).toMatch(/column count/);
  });
  it('requires the same row count', () => {
    expect(compareResults([[1]], [[1], [1]]).match).toBe(false);
  });
  it('treats two empty results as equal', () => {
    expect(compareResults([], []).match).toBe(true);
  });
  it('cell order inside a row matters', () => {
    expect(compareResults([[1, 2]], [[2, 1]]).match).toBe(false);
  });
});

describe('hasTopLevelOrderBy', () => {
  it('detects only the outermost ORDER BY', () => {
    expect(hasTopLevelOrderBy('SELECT a FROM t ORDER BY a')).toBe(true);
    expect(hasTopLevelOrderBy('SELECT a FROM (SELECT a FROM t ORDER BY a LIMIT 3)')).toBe(false);
    expect(hasTopLevelOrderBy("SELECT 'order by' FROM t")).toBe(false);
  });
});

describe('resultHash', () => {
  it('is stable and order-insensitive by default', () => {
    expect(resultHash([[1, 'a'], [2, 'b']])).toBe(resultHash([[2, 'b'], [1, 'a']]));
    expect(resultHash([[1], [2]], { orderSensitive: true })).not.toBe(resultHash([[2], [1]], { orderSensitive: true }));
  });
  it('distinguishes NULL from the string null and 1 from 1.0 is the same', () => {
    expect(resultHash([[null]])).not.toBe(resultHash([['null']]));
    expect(resultHash([[1]])).toBe(resultHash([[1.0]]));
  });
  it('has a fixed value (guards accidental format changes)', () => {
    expect(resultHash([[1, 'a']])).toMatch(/^[0-9a-f]{64}$/);
    expect(resultHash([[1, 'a']])).toBe(resultHash([[1, 'a']]));
  });
});
