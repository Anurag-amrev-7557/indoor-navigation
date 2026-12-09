interface HeapEntry<T> {
  item: T;
  priority: number;
  seq: number;
}

/**
 * Deterministic binary-heap min-priority queue with FIFO tie-breaking for equal priorities.
 */
export class MinHeap<T> {
  private readonly entries: HeapEntry<T>[] = [];
  private nextSeq = 0;

  /**
   * Number of items currently in the heap.
   */
  get size(): number {
    return this.entries.length;
  }

  /**
   * Inserts an item with the given numeric priority.
   *
   * @param item - Value to enqueue.
   * @param priority - Priority key (smaller values pop first).
   */
  push(item: T, priority: number): void {
    const entry: HeapEntry<T> = { item, priority, seq: this.nextSeq++ };
    this.entries.push(entry);
    this.siftUp(this.entries.length - 1);
  }

  /**
   * Removes and returns the item with the smallest priority, or `undefined` if empty.
   *
   * @returns The lowest-priority item, or `undefined`.
   */
  pop(): T | undefined {
    const first = this.entries[0];
    if (first === undefined) {
      return undefined;
    }
    const last = this.entries.pop();
    if (this.entries.length > 0 && last !== undefined) {
      this.entries[0] = last;
      this.siftDown(0);
    }
    return first.item;
  }

  private lessThan(i: number, j: number): boolean {
    const a = this.entries[i];
    const b = this.entries[j];
    if (a === undefined || b === undefined) {
      return false;
    }
    if (a.priority !== b.priority) {
      return a.priority < b.priority;
    }
    return a.seq < b.seq;
  }

  private swap(i: number, j: number): void {
    const a = this.entries[i];
    const b = this.entries[j];
    if (a !== undefined && b !== undefined) {
      this.entries[i] = b;
      this.entries[j] = a;
    }
  }

  private siftUp(index: number): void {
    let idx = index;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!this.lessThan(idx, parent)) {
        break;
      }
      this.swap(idx, parent);
      idx = parent;
    }
  }

  private siftDown(index: number): void {
    let idx = index;
    const len = this.entries.length;
    while (idx < len) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;

      if (left < len && this.lessThan(left, smallest)) {
        smallest = left;
      }
      if (right < len && this.lessThan(right, smallest)) {
        smallest = right;
      }
      if (smallest === idx) {
        break;
      }
      this.swap(idx, smallest);
      idx = smallest;
    }
  }
}
