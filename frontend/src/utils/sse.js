// Minimal Server-Sent Events reader for a fetch() Response body.
// EventSource can't send a POST body or cookies the way we need, so we parse
// the stream ourselves: events are separated by a blank line, with
// "event:" and "data:" lines inside. Comment lines (": ping") are ignored.

function parseEvent(raw) {
  let type = "message";
  let data = "";
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) type = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (!data) return null;
  try {
    return { type, data: JSON.parse(data) };
  } catch {
    return { type, data: { content: data } };
  }
}

/** Calls onEvent(type, data) for every event until the stream ends. */
export async function readEventStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const raw of events) {
        const event = parseEvent(raw);
        if (event) onEvent(event.type, event.data);
      }
    }
    const last = parseEvent(buffer);
    if (last) onEvent(last.type, last.data);
  } finally {
    reader.releaseLock();
  }
}
