async function* events(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  let data = [];
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    if (buffer.length > 8 * 1024 * 1024) throw new Error('The API sent an oversized streaming event.');
    for (const raw of lines) {
      const line = raw.replace(/\r$/, '');
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      if (line || !data.length) continue;
      const value = data.join('\n');
      data = [];
      yield value;
    }
  }
  buffer += decoder.decode();
  if (buffer.startsWith('data:')) data.push(buffer.slice(5).trimStart());
  if (data.length) yield data.join('\n');
}

export async function responsesStream(body, onText) {
  for await (const frame of events(body)) {
    if (frame === '[DONE]') break;
    const event = JSON.parse(frame);
    if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
      if (typeof event.delta === 'string') onText(event.delta);
    }
    if (event.type === 'response.completed' || event.type === 'response.incomplete') return event.response;
    if (event.type === 'response.failed' || event.type === 'error') {
      throw new Error(event.response?.error?.message ?? event.message ?? 'The streaming request failed.');
    }
  }
  throw new Error('The provider ended the stream before sending the completed response.');
}

export async function chatStream(body, onText) {
  let content = '';
  let reasoning = '';
  let usage;
  let ended = false;
  const calls = new Map();
  for await (const frame of events(body)) {
    if (frame === '[DONE]') {
      ended = true;
      break;
    }
    const event = JSON.parse(frame);
    if (event.error) throw new Error(event.error.message ?? 'The streaming request failed.');
    if (event.usage) usage = event.usage;
    const choice = event.choices?.[0];
    const delta = choice?.delta;
    if (choice?.finish_reason) ended = true;
    if (typeof delta?.reasoning_content === 'string') reasoning += delta.reasoning_content;
    const text = delta?.content ?? delta?.refusal;
    if (typeof text === 'string') {
      content += text;
      onText(text);
    }
    for (const { index, function: fn, ...part } of delta?.tool_calls ?? []) {
      if (!Number.isInteger(index) || index < 0 || index >= 8) throw new Error('The provider sent an invalid tool call index.');
      const before = calls.get(index);
      calls.set(index, {
        ...before, ...part, type: part.type ?? before?.type ?? 'function',
        function: {
          ...before?.function, ...fn,
          name: (before?.function.name ?? '') + (fn?.name ?? ''),
          arguments: (before?.function.arguments ?? '') + (fn?.arguments ?? ''),
        },
      });
    }
  }
  if (!ended) throw new Error('The provider ended the stream before sending the completed response.');
  const message = { content: content || null };
  if (reasoning) message.reasoning_content = reasoning;
  if (calls.size) message.tool_calls = [...calls].sort(([left], [right]) => left - right).map(([, call]) => call);
  return { choices: [{ message }], usage };
}
