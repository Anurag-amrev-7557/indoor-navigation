import { describe, expect, it } from 'vitest';
import { MinHeap } from '../src/index.js';

describe('MinHeap', () => {
  it('pops items in ascending priority order with FIFO tie-breaking', () => {
    const heap = new MinHeap<string>();
    heap.push('b', 2);
    heap.push('a1', 1);
    heap.push('c', 3);
    heap.push('a2', 1);
    heap.push('a3', 1);

    expect(heap.size).toBe(5);
    expect(heap.pop()).toBe('a1');
    expect(heap.pop()).toBe('a2');
    expect(heap.pop()).toBe('a3');
    expect(heap.pop()).toBe('b');
    expect(heap.pop()).toBe('c');
    expect(heap.pop()).toBeUndefined();
    expect(heap.size).toBe(0);
  });
});
