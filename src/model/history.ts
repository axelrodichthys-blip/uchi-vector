/** Snapshot-based undo history. Each entry is a serialised document state. */
export class History {
  private stack: string[] = [];
  private idx = -1;
  constructor(private limit = 200) {}

  reset(state: string) { this.stack = [state]; this.idx = 0; }

  /** Record a new state. Returns false when it equals the current one. */
  push(state: string): boolean {
    if (this.stack[this.idx] === state) return false;
    this.stack = this.stack.slice(0, this.idx + 1);
    this.stack.push(state);
    if (this.stack.length > this.limit) this.stack.shift();
    this.idx = this.stack.length - 1;
    return true;
  }
  undo(): string | null { if (this.idx <= 0) return null; return this.stack[--this.idx]; }
  redo(): string | null { if (this.idx >= this.stack.length - 1) return null; return this.stack[++this.idx]; }
  canUndo() { return this.idx > 0; }
  canRedo() { return this.idx < this.stack.length - 1; }
  current() { return this.stack[this.idx]; }
}
