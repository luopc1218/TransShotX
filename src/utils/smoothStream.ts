/**
 * Industry-standard 60fps adaptive smooth text streamer (ChatGPT / Claude / Cherry Studio style).
 * Absorbs bursty SSE chunks (e.g. Gemini's 50-150 char chunks) and releases them smoothly
 * frame-by-frame at 60fps, accelerating dynamically when the backlog grows so it never lags behind.
 */
export class SmoothTextBuffer {
  private queue = "";
  private rafId: number | null = null;
  private onFlush: (delta: string) => void;
  private onComplete?: () => void;
  private finished = false;

  constructor(onFlush: (delta: string) => void, onComplete?: () => void) {
    this.onFlush = onFlush;
    this.onComplete = onComplete;
  }

  push(chunk: string) {
    if (!chunk) return;
    this.queue += chunk;
    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  finish() {
    this.finished = true;
    if (this.queue.length === 0 && this.rafId === null) {
      this.onComplete?.();
    } else if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  cancel() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.queue = "";
    this.finished = false;
  }

  private tick = () => {
    this.rafId = null;
    const len = this.queue.length;
    if (len === 0) {
      if (this.finished) {
        this.onComplete?.();
      }
      return;
    }

    // Adaptive release rate: silky 2 chars/frame for small queues, faster when large bursts arrive
    const step = len > 120 ? Math.ceil(len / 8) : len > 40 ? Math.ceil(len / 12) : 2;
    // Slice cleanly by Unicode code points so surrogate pairs/emojis never split
    const chars = Array.from(this.queue);
    const take = Math.min(step, chars.length);
    const out = chars.slice(0, take).join("");
    this.queue = chars.slice(take).join("");

    this.onFlush(out);

    if (this.queue.length > 0) {
      this.rafId = requestAnimationFrame(this.tick);
    } else if (this.finished) {
      this.onComplete?.();
    }
  };
}
