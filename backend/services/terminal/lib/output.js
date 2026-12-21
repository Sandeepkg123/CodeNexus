// The recent output of one shell, so a client that reconnects can be sent
// what it missed (terminal:init with a resumeToken, see index.js).
//
// Offsets count UTF-16 code units (JavaScript string length) since the shell
// started, which is also what the client adds up from the terminal:data
// strings it receives. The oldest whole chunks are dropped first, so a replay
// rarely starts in the middle of an escape sequence.

export class OutputBuffer {
  constructor(maxChars = 200_000) {
    this.maxChars = maxChars;
    this.chunks = [];
    this.size = 0; // characters kept
    this.total = 0; // characters ever pushed
  }

  /** Offset of the oldest character still kept. */
  get start() {
    return this.total - this.size;
  }

  push(data) {
    const text = String(data ?? "");
    if (!text) return;
    this.chunks.push(text);
    this.size += text.length;
    this.total += text.length;
    while (this.size > this.maxChars && this.chunks.length > 1) this.size -= this.chunks.shift().length;
    if (this.size > this.maxChars) {
      // A single chunk bigger than the whole buffer: keep its end.
      this.chunks[0] = this.chunks[0].slice(this.chunks[0].length - this.maxChars);
      this.size = this.chunks[0].length;
    }
  }

  /** The output after `offset`. An offset older than the buffer gets everything kept. */
  since(offset) {
    const from = Math.max(Number.isSafeInteger(offset) ? offset : this.total, this.start);
    if (from >= this.total) return "";
    let skip = from - this.start;
    const out = [];
    for (const chunk of this.chunks) {
      if (skip >= chunk.length) {
        skip -= chunk.length;
        continue;
      }
      out.push(skip ? chunk.slice(skip) : chunk);
      skip = 0;
    }
    return out.join("");
  }
}
