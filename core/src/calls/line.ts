/**
 * One SIM, one call at a time. Every conversation runs inside line.run(),
 * so an inbound call never collides with an alarm that is dialling out.
 */
export class Line {
  #busy = false;
  #queue: (() => void)[] = [];

  get busy(): boolean {
    return this.#busy;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.#busy) await new Promise<void>((resolve) => this.#queue.push(resolve));
    this.#busy = true;
    try {
      return await fn();
    } finally {
      this.#busy = false;
      this.#queue.shift()?.();
    }
  }
}
