import type { GatewayEvent } from "@helixclaw/gateway";

export async function* streamNdjson(response: Response): AsyncIterable<GatewayEvent> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
    }
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        yield JSON.parse(line) as GatewayEvent;
      } catch {
        // skip malformed lines
      }
    }
    if (done) break;
  }

  if (buffer.trim().length > 0) {
    try {
      yield JSON.parse(buffer) as GatewayEvent;
    } catch {
      // ignore trailing malformed line
    }
  }
}
