async function readUtf8Lines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        let newlineIndex = buffer.indexOf('\n');
        while (newlineIndex !== -1) {
          onLine(buffer.slice(0, newlineIndex));
          buffer = buffer.slice(newlineIndex + 1);
          newlineIndex = buffer.indexOf('\n');
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      const trailingLines = buffer.split('\n');
      for (const line of trailingLines) {
        onLine(line);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function parseSseStream(
  stream: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
): Promise<void> {
  await readUtf8Lines(stream, (rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) {
      return;
    }
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') {
      return;
    }
    onData(payload);
  });
}

export async function parseNdjsonStream(
  stream: ReadableStream<Uint8Array>,
  onLine: (jsonLine: string) => void,
): Promise<void> {
  await readUtf8Lines(stream, (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return;
    }
    onLine(trimmed);
  });
}
