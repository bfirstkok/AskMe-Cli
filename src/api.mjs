import { chatStream, responsesStream } from './stream.mjs';

export function redact(value, secret) {
  return secret ? value.replaceAll(secret, '[redacted]') : value;
}

export function terminalText(value) {
  return value.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function functionTool(name, description, properties, required = Object.keys(properties)) {
  return { type: 'function', function: { name, description, parameters: {
    type: 'object', properties, required, additionalProperties: false,
  } } };
}

function responsesInput(message) {
  if (message.responseItems) return message.responseItems;
  if (message.role === 'tool') {
    return { type: 'function_call_output', call_id: message.tool_call_id, output: message.content };
  }
  return { role: message.role, content: message.content };
}

function unpackResponses(data) {
  if (!Array.isArray(data?.output)) return null;
  const toolCalls = data.output.filter((item) => item?.type === 'function_call').map((item) => ({
    type: 'function', id: item.call_id, function: { name: item.name, arguments: item.arguments },
  }));
  const text = data.output.filter((item) => item?.type === 'message' && Array.isArray(item.content))
    .flatMap((item) => item.content)
    .map((part) => part?.type === 'output_text' ? part.text : part?.refusal)
    .filter((part) => typeof part === 'string').join('\n');
  return { tool_calls: toolCalls, content: text || null, responseItems: data.output };
}

export async function requestJson(endpoint, key, timeout, payload, { cancel, stream } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  const signal = cancel ? AbortSignal.any([deadline, cancel]) : deadline;
  const checkSignal = () => {
    if (cancel?.aborted) throw cancel.reason;
    if (deadline.aborted) throw new Error('The API request timed out.');
  };
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  let response;
  try {
    response = await fetch(endpoint, {
      method: payload === undefined ? 'GET' : 'POST', redirect: 'error', signal, headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  } catch (error) {
    checkSignal();
    throw new Error(`Could not reach the API (${error.cause?.code ?? error.name}). Check the base URL and connection.`);
  }
  if (response.ok && stream && response.headers.get('content-type')?.includes('text/event-stream')) {
    try {
      return await stream(response.body);
    } catch (error) {
      checkSignal();
      throw error;
    }
  }
  const data = await response.json().catch(() => null);
  checkSignal();
  if (!response.ok) {
    const detail = [data?.error?.message, data?.message, data?.detail, data?.error].find((part) => typeof part === 'string');
    const message = detail ? `: ${terminalText(redact(detail, key)).slice(0, 350)}` : '';
    const hint = response.status === 401 ? ' Check the active API key or use askme-cli login to replace the saved key on Windows.' : '';
    const error = new Error(`Provider returned HTTP ${response.status}${message}${hint}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function usageFrom(data) {
  const usage = data?.usage;
  const readCount = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const input = readCount(usage?.input_tokens ?? usage?.prompt_tokens);
  const output = readCount(usage?.output_tokens ?? usage?.completion_tokens);
  const total = readCount(usage?.total_tokens) ?? (input !== null && output !== null ? input + output : null);
  const credits = Number.isFinite(usage?.credits_used) && usage.credits_used >= 0 ? usage.credits_used : null;
  return { input, output, total, credits };
}

export function providerClient(config, key, { onUsage, onTextOnly, toolsEnabled = true } = {}) {
  const responses = config.wire_api === 'responses';
  const resource = responses ? '/responses' : '/chat/completions';
  const endpoint = config.base_url.endsWith(resource) ? config.base_url : config.base_url + resource;

  return async function complete(messages, tools, { onText, signal } = {}) {
    const payload = responses ? {
      model: config.model,
      input: messages.flatMap(responsesInput),
      store: false,
      include: ['reasoning.encrypted_content'],
    } : { model: config.model, messages };
    const options = { cancel: signal };
    if (onText) {
      payload.stream = true;
      if (!responses) payload.stream_options = { include_usage: true };
      options.stream = (body) => (responses ? responsesStream : chatStream)(body, onText);
    }
    if (toolsEnabled && tools.length) {
      payload.tools = responses ? tools.map((tool) => ({ type: 'function', ...tool.function, strict: false })) : tools;
    }
    let data;
    while (true) {
      try {
        data = await requestJson(endpoint, key, config.timeout_ms, payload, options);
        break;
      } catch (error) {
        if (![400, 422].includes(error.status)) throw error;
        const unsupported = /support|unexpected|not allowed|unknown|unrecognized|extra inputs/i.test(error.message);
        if (unsupported && payload.stream && /\bstream(?:_options)?\b/i.test(error.message)) {
          delete payload.stream;
          delete payload.stream_options;
          continue;
        }
        if (!onTextOnly || !payload.tools || !unsupported || !/\btools?\b|function.?call/i.test(error.message) ||
          messages.some((message) => message.role === 'tool')) throw error;
        toolsEnabled = false;
        onTextOnly();
        delete payload.tools;
      }
    }
    onUsage?.(usageFrom(data));
    const message = responses ? unpackResponses(data) : data?.choices?.[0]?.message;
    const calls = message?.tool_calls ?? [];
    if (!message || !Array.isArray(calls) || (!toolsEnabled && calls.length) || calls.length > 8 ||
      calls.some((call) => call?.type !== 'function' || typeof call.id !== 'string' || !call.id ||
        typeof call.function?.name !== 'string' || typeof call.function?.arguments !== 'string') ||
      new Set(calls.map((call) => call.id)).size !== calls.length) {
      throw new Error(`The provider returned an unsupported ${responses ? 'Responses API' : 'Chat Completions'} response.`);
    }
    const content = message.content ?? message.refusal ?? null;
    if (typeof content !== 'string' && (content !== null || !calls.length)) {
      throw new Error('The provider returned no assistant text or supported tool calls.');
    }
    const result = { role: 'assistant', content };
    if (calls.length) result.tool_calls = calls;
    if (typeof message.reasoning_content === 'string') result.reasoning_content = message.reasoning_content;
    if (responses) result.responseItems = message.responseItems;
    return result;
  };
}

export async function checkTools(complete) {
  const tools = [functionTool('connection_test', 'Report readiness', { ready: { type: 'boolean' } })];
  const messages = [{ role: 'user', content: 'Call connection_test exactly once with ready set to true. After receiving its result, finish with a short text confirmation.' }];
  const response = await complete(messages, tools);
  const [call] = response.tool_calls ?? [];
  let ready = false;
  if (response.tool_calls?.length === 1 && call.function.name === 'connection_test') {
    try {
      ready = JSON.parse(call.function.arguments)?.ready === true;
    } catch {
      // Malformed arguments indicate the model failed the capability check.
    }
  }
  if (!ready) throw new Error('The API replied, but this model did not complete the required tool call.');
  messages.push(response, { role: 'tool', tool_call_id: call.id, content: '{"ok":true}' });
  const final = await complete(messages, tools);
  if (final.tool_calls?.length || !final.content?.trim()) {
    throw new Error('The model did not return a text reply after the tool result.');
  }
}
