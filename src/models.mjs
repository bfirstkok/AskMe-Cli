import { requestJson } from './api.mjs';

const askMeFamilies = [
  ['GPT', /^(?:openai\/)?(?:gpt-|chatgpt-|o\d)/i],
  ['Claude', /^claude-/i],
  ['Gemini', /^gemini-/i],
  ['DeepSeek', /^deepseek-/i],
  ['Qwen', /^qwen[\d-]/i],
  ['Perplexity', /^sonar(?:-|$)/i],
  ['Grok', /^grok-/i],
  ['Kimi', /^kimi-/i],
  ['Seed', /^seed-/i],
  ['GLM', /^(?:ZHIPU\/)?glm-/i],
  ['Llama', /^llama-/i],
  ['ผู้ช่วยเฉพาะทาง', /^(?:askme-(?:sale-assistant|prompt-assistant|local-mini)|ksam-(?:regulatory|reports))$/i],
];

export function askMeFamily(id) {
  return askMeFamilies.find(([, pattern]) => pattern.test(id))?.[0];
}

export function askMeOrigin(base) {
  const url = new URL(base);
  return url.hostname.endsWith('.askme.co.th') && /^\/api\/v1\/(?:chat-api|proxy\/openai\/v1)(?:\/|$)/.test(url.pathname)
    ? url.origin : null;
}

export function modelsEndpoint(config) {
  if (config.models_url) return config.models_url;
  const origin = askMeOrigin(config.base_url);
  return origin ? `${origin}/api/v1/chat-api/models`
    : config.base_url.replace(/\/(?:chat\/completions|responses)$/, '') + '/models';
}

const text = (...values) => values.find((value) => typeof value === 'string' && value.trim())?.trim();

export async function listModels(config, key) {
  const payload = await requestJson(modelsEndpoint(config), key, config.timeout_ms);
  const items = [
    payload, payload?.data, payload?.models, payload?.data?.models, payload?.data?.data, payload?.items,
  ].find(Array.isArray);
  if (!items) throw new Error('The model catalog returned an unsupported format.');

  const fromAskMe = Boolean(askMeOrigin(config.base_url));
  const models = new Map();
  for (const entry of items) {
    const item = entry?.model && typeof entry.model === 'object' ? entry.model : entry;
    const id = text(typeof item === 'string' ? item : undefined, item?.model_id, item?.modelId,
      item?.id, item?.model, item?.name);
    if (!id || models.has(id)) continue;
    const source = text(item?.provider?.name, item?.provider?.slug, item?.provider_name,
      item?.provider_slug, item?.provider, item?.owned_by);
    const askme = fromAskMe || source?.toLowerCase() === 'askme';
    const provider = source?.toLowerCase() === 'askme' ? undefined : source;
    const family = askme ? askMeFamily(id) : undefined;
    const name = text(item?.display_name, item?.displayName, item?.name) ?? id;
    const tools = [item?.supports_tool_calling, item?.supports_tools, item?.supportsTools,
      item?.capabilities?.tool_calling, item?.capabilities?.tools].find((value) => typeof value === 'boolean');
    const contextWindow = Number.isSafeInteger(item?.context_window) && item.context_window > 0 ? item.context_window : null;
    models.set(id, { id, name, provider, family, tools, contextWindow });
  }
  return [...models.values()].sort((first, second) => first.name.localeCompare(second.name));
}

export function configForModel(config, model) {
  const askme = askMeOrigin(config.base_url);
  if (!askme) return { ...config, model: model.id };
  const openai = model.provider && !/^(?:system|custom|unknown|openai-compatible)$/i.test(model.provider)
    ? /openai/i.test(model.provider) : /^(?:openai\/)?(?:gpt-(?!oss)|chatgpt-|o\d)/i.test(model.id);
  return {
    ...config,
    model: model.id,
    base_url: askme + (openai ? '/api/v1/proxy/openai/v1' : '/api/v1/chat-api'),
    wire_api: openai ? 'responses' : 'chat-completions',
  };
}
