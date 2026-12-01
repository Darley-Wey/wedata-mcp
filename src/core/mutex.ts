/**
 * Serializes asynchronous operations in FIFO order so callers never interleave
 * mutations on shared session state.
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T> | T): Promise<T> {
    const pending = this.tail.then(() => operation());
    this.tail = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }
}
