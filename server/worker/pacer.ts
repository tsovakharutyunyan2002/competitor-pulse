import { setTimeout as sleep } from 'node:timers/promises';

/** The only gate to the source: spaces requests evenly, and stops all of them after a 429. */
export class Pacer {
  private readonly gapMs: number;
  private nextSlot = 0;

  constructor(maxRps: number) {
    this.gapMs = 1000 / maxRps;
  }

  /** Waits for this caller's turn. Looks again after sleeping, because a 429 may have moved it. */
  async turn(signal: AbortSignal): Promise<void> {
    for (;;) {
      const now = Date.now();
      if (now >= this.nextSlot) {
        this.nextSlot = now + this.gapMs;
        return;
      }
      await sleep(this.nextSlot - now, undefined, { signal });
    }
  }

  pause(ms: number): void {
    this.nextSlot = Math.max(this.nextSlot, Date.now() + ms);
  }
}
