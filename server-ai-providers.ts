import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type AIProviderId =
  | 'gemini'
  | 'groq'
  | 'cerebras'
  | 'openrouter'
  | 'mistral'
  | 'cohere'
  | 'huggingface'
  | 'custom_free';

interface CooldownEntry {
  until: number;
  reason: string;
  lastStatus: number;
  consecutiveFailures: number;
  isDailyQuota: boolean;
  lastFailureAt: number;
}

interface OpenAICompatibleProviderConfig {
  id: Exclude<AIProviderId, 'gemini'>;
  label: string;
  endpoint: string;
  apiKey: string;
  models: string[];
  extraHeaders?: Record<string, string>;
  supportsJsonObjectMode?: boolean;
}

export interface BackupGenerationOptions {
  systemInstruction: string;
  promptInput: string;
  jsonMode?: boolean;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
  preferFast?: boolean;
}

export interface BackupGenerationResult {
  text: string;
  provider: Exclude<AIProviderId, 'gemini'>;
  model: string;
}

const providerCooldowns = new Map<string, CooldownEntry>();

let cachedEnvFileValues: Record<string, string> | null = null;
let cachedEnvReadAt = 0;

function getServerEnv(keys: string[]): string {
  for (const key of keys) {
    const val = (process.env[key] || '').trim();
    if (val) return val;
  }

  // Re-read .env.local / .env at most once every 30s in case secrets change on disk
  const now = Date.now();
  if (!cachedEnvFileValues || now - cachedEnvReadAt > 30_000) {
    const merged: Record<string, string> = {};
    for (const envFile of ['.env', '.env.local']) {
      try {
        const fullPath = path.resolve(__dirname, envFile);
        if (fs.existsSync(fullPath)) {
          const parsed = dotenv.parse(fs.readFileSync(fullPath, 'utf-8'));
          Object.assign(merged, parsed);
        }
      } catch {
        // Ignore unreadable env files
      }
    }
    cachedEnvFileValues = merged;
    cachedEnvReadAt = now;
  }

  for (const key of keys) {
    const val = (cachedEnvFileValues[key] || '').trim();
    if (val) return val;
  }
  return '';
}

export function redactProviderSecrets(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return raw
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/gsk_[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/sk-or-[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/hf_[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/csk-[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/Bearer\s+[0-9A-Za-z._-]{16,}/gi, 'Bearer [REDACTED]');
}

export function getProviderErrorStatus(error: unknown): number {
  if (typeof error === 'object' && error !== null) {
    const maybe = error as { status?: unknown; statusCode?: unknown };
    if (typeof maybe.status === 'number') return maybe.status;
    if (typeof maybe.statusCode === 'number') return maybe.statusCode;
  }
  return 0;
}

export function isProviderRateLimitError(error: unknown): boolean {
  if (getProviderErrorStatus(error) === 429) return true;
  const msg = (error instanceof Error ? error.message : String(error || '')).toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('RATE LIMIT') ||
    msg.includes('RATELIMIT') ||
    msg.includes('TOO_MANY_REQUESTS') ||
    msg.includes('TOO MANY REQUESTS') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('QUOTA') ||
    msg.includes('INSUFFICIENT_QUOTA')
  );
}

export function isProviderDailyQuotaError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    msg.includes('per day') ||
    msg.includes('per_day') ||
    msg.includes('daily') ||
    msg.includes('rpd') ||
    msg.includes('insufficient_quota') ||
    msg.includes('exceeded your current quota')
  );
}

export function isProviderFallbackEligibleError(error: unknown): boolean {
  if (isProviderRateLimitError(error)) return true;
  const status = getProviderErrorStatus(error);
  if (status === 401 || status === 402 || status === 403 || status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = (error instanceof Error ? error.message : String(error || '')).toUpperCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('OVERLOADED') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.includes('REQUEST_TIMEOUT') ||
    msg.includes('TIMED OUT') ||
    msg.includes('TIMEOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('FETCH FAILED')
  );
}

export function parseRetryAfterMs(headerValue: string | null | undefined): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(60 * 60_000, Math.max(15_000, Math.round(seconds * 1000)));
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) {
      return Math.min(60 * 60_000, Math.max(15_000, delta));
    }
  }
  return null;
}

export function recordProviderCooldown(
  providerKey: string,
  error: unknown,
  retryAfterMs?: number | null
): void {
  const status = getProviderErrorStatus(error);
  const rateLimited = isProviderRateLimitError(error);
  const daily = rateLimited && isProviderDailyQuotaError(error);
  const prev = providerCooldowns.get(providerKey);
  const consecutiveFailures = (prev?.consecutiveFailures || 0) + 1;

  let cooldownMs: number;
  if (retryAfterMs && retryAfterMs > 0) {
    cooldownMs = retryAfterMs;
  } else if (daily) {
    // Daily quota resets over hours; re-probe Gemini/backup every 60 min automatically.
    cooldownMs = 60 * 60_000;
  } else if (rateLimited) {
    // RPM/TPM limit: 2m -> 5m -> 10m capped
    cooldownMs = Math.min(10 * 60_000, 2 * 60_000 * consecutiveFailures);
  } else if (status === 401 || status === 402 || status === 403) {
    cooldownMs = 30 * 60_000;
  } else {
    // Transient 5xx / timeout: 90s -> 3m -> 5m capped
    cooldownMs = Math.min(5 * 60_000, 90_000 * consecutiveFailures);
  }

  providerCooldowns.set(providerKey, {
    until: Date.now() + cooldownMs,
    reason: redactProviderSecrets(error).slice(0, 160),
    lastStatus: status,
    consecutiveFailures,
    isDailyQuota: daily,
    lastFailureAt: Date.now(),
  });
}

export function clearProviderCooldown(providerKey: string): void {
  providerCooldowns.delete(providerKey);
}

export function isProviderInCooldown(providerKey: string): boolean {
  const entry = providerCooldowns.get(providerKey);
  if (!entry) return false;
  if (Date.now() >= entry.until) {
    // Quota window elapsed — automatically clear so the provider (especially Gemini) is retried.
    return false;
  }
  return true;
}

export function getProviderCooldownRemainingMs(providerKey: string): number {
  const entry = providerCooldowns.get(providerKey);
  if (!entry) return 0;
  return Math.max(0, entry.until - Date.now());
}

function isAllowedCustomEndpoint(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function resolveOpenRouterFreeModel(rawModel: string): string {
  const trimmed = rawModel.trim();
  // Strictly enforce free-only OpenRouter models so paid APIs are never called.
  if (trimmed && trimmed.endsWith(':free')) return trimmed;
  return 'meta-llama/llama-3.3-70b-instruct:free';
}

function getConfiguredBackupProviders(): OpenAICompatibleProviderConfig[] {
  const list: OpenAICompatibleProviderConfig[] = [];

  const groqKey = getServerEnv(['GROQ_API_KEY']);
  if (groqKey) {
    const customModel = getServerEnv(['GROQ_MODEL']);
    list.push({
      id: 'groq',
      label: 'Groq (Free Tier)',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: groqKey,
      models: customModel
        ? [customModel, 'llama-3.1-8b-instant']
        : ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
      supportsJsonObjectMode: true,
    });
  }

  const cerebrasKey = getServerEnv(['CEREBRAS_API_KEY']);
  if (cerebrasKey) {
    const customModel = getServerEnv(['CEREBRAS_MODEL']);
    list.push({
      id: 'cerebras',
      label: 'Cerebras (Free Tier)',
      endpoint: 'https://api.cerebras.ai/v1/chat/completions',
      apiKey: cerebrasKey,
      models: customModel ? [customModel, 'llama3.1-8b'] : ['llama-3.3-70b', 'llama3.1-8b'],
      supportsJsonObjectMode: true,
    });
  }

  const openRouterKey = getServerEnv(['OPENROUTER_API_KEY']);
  if (openRouterKey) {
    const freeModel = resolveOpenRouterFreeModel(getServerEnv(['OPENROUTER_MODEL']));
    list.push({
      id: 'openrouter',
      label: 'OpenRouter (Free Models)',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: openRouterKey,
      models: [freeModel, 'google/gemma-3-27b-it:free'].filter(
        (m, idx, arr) => arr.indexOf(m) === idx
      ),
      extraHeaders: {
        'HTTP-Referer': getServerEnv(['APP_URL']) || 'http://localhost:3000',
        'X-Title': 'RIRA',
      },
      supportsJsonObjectMode: false,
    });
  }

  const mistralKey = getServerEnv(['MISTRAL_API_KEY']);
  if (mistralKey) {
    const customModel = getServerEnv(['MISTRAL_MODEL']);
    list.push({
      id: 'mistral',
      label: 'Mistral (Free Tier)',
      endpoint: 'https://api.mistral.ai/v1/chat/completions',
      apiKey: mistralKey,
      models: customModel
        ? [customModel, 'open-mistral-nemo']
        : ['mistral-small-latest', 'open-mistral-nemo'],
      supportsJsonObjectMode: true,
    });
  }

  const cohereKey = getServerEnv(['COHERE_API_KEY']);
  if (cohereKey) {
    const customModel = getServerEnv(['COHERE_MODEL']);
    list.push({
      id: 'cohere',
      label: 'Cohere (Free Trial)',
      endpoint: 'https://api.cohere.ai/compatibility/v1/chat/completions',
      apiKey: cohereKey,
      models: customModel
        ? [customModel, 'command-r-08-2024']
        : ['command-a-03-2025', 'command-r-08-2024'],
      supportsJsonObjectMode: true,
    });
  }

  const hfKey = getServerEnv(['HF_API_KEY', 'HUGGINGFACE_API_KEY']);
  if (hfKey) {
    const customModel = getServerEnv(['HF_MODEL']);
    list.push({
      id: 'huggingface',
      label: 'Hugging Face (Free Router)',
      endpoint: 'https://router.huggingface.co/v1/chat/completions',
      apiKey: hfKey,
      models: customModel
        ? [customModel, 'Qwen/Qwen2.5-7B-Instruct']
        : ['meta-llama/Llama-3.3-70B-Instruct', 'Qwen/Qwen2.5-7B-Instruct'],
      supportsJsonObjectMode: false,
    });
  }

  const customBaseUrl = getServerEnv(['CUSTOM_FREE_AI_BASE_URL']);
  const customApiKey = getServerEnv(['CUSTOM_FREE_AI_API_KEY']);
  const customModel = getServerEnv(['CUSTOM_FREE_AI_MODEL']);
  if (customBaseUrl && customModel && isAllowedCustomEndpoint(customBaseUrl)) {
    const normalizedEndpoint = customBaseUrl.replace(/\/+$/, '').endsWith('/chat/completions')
      ? customBaseUrl.replace(/\/+$/, '')
      : `${customBaseUrl.replace(/\/+$/, '')}/chat/completions`;
    list.push({
      id: 'custom_free',
      label: 'Custom Free OpenAI-Compatible Endpoint',
      endpoint: normalizedEndpoint,
      apiKey: customApiKey,
      models: [customModel],
      supportsJsonObjectMode: true,
    });
  }

  return list;
}

export function hasAnyConfiguredBackupProvider(): boolean {
  return getConfiguredBackupProviders().length > 0;
}

export function getConfiguredBackupProviderCount(): number {
  return getConfiguredBackupProviders().length;
}

interface OpenAIChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  error?: { message?: string; code?: string | number };
}

function extractCompletionText(data: OpenAIChatCompletionResponse): string {
  const content = data.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((part) => typeof part?.text === 'string')
      .map((part) => part.text || '')
      .join('')
      .trim();
  }
  return '';
}

async function callOpenAICompatibleModel(
  provider: OpenAICompatibleProviderConfig,
  model: string,
  options: BackupGenerationOptions
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const systemContent = options.jsonMode
    ? `${options.systemInstruction}\n\nIMPORTANT OUTPUT REQUIREMENT: Return ONLY a single valid raw JSON object matching the requested schema. Do NOT wrap it in markdown fences or add commentary outside the JSON.`
    : options.systemInstruction;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(provider.extraHeaders || {}),
  };
  if (provider.apiKey) {
    headers.Authorization = `Bearer ${provider.apiKey}`;
  }

  const bodyPayload: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: systemContent },
      { role: 'user', content: options.promptInput },
    ],
    temperature: options.temperature ?? (options.jsonMode ? 0.7 : 0.85),
    max_tokens: options.maxTokens ?? (options.jsonMode ? 900 : 280),
    stream: false,
  };

  if (options.jsonMode && provider.supportsJsonObjectMode) {
    bodyPayload.response_format = { type: 'json_object' };
  }

  try {
    const res = await fetch(provider.endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(bodyPayload),
    });

    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    const rawText = await res.text();
    let parsed: OpenAIChatCompletionResponse | null = null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as OpenAIChatCompletionResponse) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errMsg = parsed?.error?.message || rawText.slice(0, 240) || `HTTP ${res.status}`;
      const err = new Error(`${provider.label} (${model}) error ${res.status}: ${errMsg}`) as Error & {
        status?: number;
        retryAfterMs?: number | null;
      };
      err.status = res.status;
      err.retryAfterMs = retryAfterMs;
      throw err;
    }

    const text = parsed ? extractCompletionText(parsed) : '';
    if (!text) {
      throw new Error(`${provider.label} (${model}) returned an empty response.`);
    }
    return text;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      const timeoutErr = new Error(`${provider.label} (${model}) request timed out.`) as Error & {
        status?: number;
      };
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function generateWithBackupProviders(
  options: BackupGenerationOptions
): Promise<BackupGenerationResult> {
  const configured = getConfiguredBackupProviders();
  if (configured.length === 0) {
    const err = new Error('No free backup AI provider API keys are configured on the server.') as Error & {
      code?: string;
    };
    err.code = 'NO_BACKUP_PROVIDERS';
    throw err;
  }

  const now = Date.now();
  const ready = configured.filter((p) => !isProviderInCooldown(`backup:${p.id}`));
  // If every backup provider is cooling down, probe the one whose cooldown expires earliest.
  const ordered =
    ready.length > 0
      ? ready
      : [...configured].sort((a, b) => {
          const au = providerCooldowns.get(`backup:${a.id}`)?.until || 0;
          const bu = providerCooldowns.get(`backup:${b.id}`)?.until || 0;
          return au - bu;
        });

  let lastError: unknown = null;

  for (const provider of ordered) {
    const models = options.preferFast ? [...provider.models].reverse() : provider.models;
    for (const model of models) {
      const modelKey = `backup:${provider.id}:${model}`;
      if (ready.length > 0 && isProviderInCooldown(modelKey)) {
        continue;
      }
      try {
        const text = await callOpenAICompatibleModel(provider, model, options);
        clearProviderCooldown(`backup:${provider.id}`);
        clearProviderCooldown(modelKey);
        return { text, provider: provider.id, model };
      } catch (err) {
        lastError = err;
        const retryAfterMs =
          typeof err === 'object' && err !== null && 'retryAfterMs' in err
            ? ((err as { retryAfterMs?: number | null }).retryAfterMs ?? null)
            : null;

        // If a provider rejects response_format json_object with HTTP 400, retry once cleanly without it.
        const status = getProviderErrorStatus(err);
        if (options.jsonMode && provider.supportsJsonObjectMode && status === 400) {
          try {
            const text = await callOpenAICompatibleModel(
              { ...provider, supportsJsonObjectMode: false },
              model,
              options
            );
            clearProviderCooldown(`backup:${provider.id}`);
            clearProviderCooldown(modelKey);
            return { text, provider: provider.id, model };
          } catch (retryErr) {
            lastError = retryErr;
          }
        }

        recordProviderCooldown(modelKey, err, retryAfterMs);
        if (status === 401 || status === 402 || status === 403 || isProviderRateLimitError(err)) {
          recordProviderCooldown(`backup:${provider.id}`, err, retryAfterMs);
          break;
        }
        // Only swallow and continue to next model/provider for retryable errors
        console.warn(
          `[AI Backup] ${provider.label} (${model}) failed (${now}):`,
          redactProviderSecrets(err)
        );
      }
    }
  }

  throw lastError || new Error('All configured free backup AI providers failed.');
}

export interface AIProviderStatusItem {
  id: AIProviderId;
  label: string;
  role: 'primary' | 'backup';
  configured: boolean;
  available: boolean;
  inCooldown: boolean;
  cooldownRemainingSeconds: number;
  isDailyQuota: boolean;
}

export function getAIProviderSystemStatus(hasGeminiKey: boolean): {
  primaryConfigured: boolean;
  backupConfiguredCount: number;
  providers: AIProviderStatusItem[];
} {
  const geminiModels = ['gemini:gemini-4-hydrogen', 'gemini:gemini-3.5-flash-lite'];
  const geminiCooldownRemainingMs = geminiModels.reduce((min, key) => {
    const rem = getProviderCooldownRemainingMs(key);
    return min === -1 ? rem : Math.min(min, rem);
  }, -1);
  const geminiAnyDaily = geminiModels.some(
    (key) => Boolean(providerCooldowns.get(key)?.isDailyQuota) && isProviderInCooldown(key)
  );
  const geminiAvailable = hasGeminiKey && geminiCooldownRemainingMs === 0;

  const configuredBackups = getConfiguredBackupProviders();
  const configuredMap = new Map(configuredBackups.map((p) => [p.id, p]));

  const backupCatalog: Array<{ id: Exclude<AIProviderId, 'gemini'>; label: string }> = [
    { id: 'groq', label: 'Groq (Free Tier)' },
    { id: 'cerebras', label: 'Cerebras (Free Tier)' },
    { id: 'openrouter', label: 'OpenRouter (Free Models)' },
    { id: 'mistral', label: 'Mistral (Free Tier)' },
    { id: 'cohere', label: 'Cohere (Free Trial)' },
    { id: 'huggingface', label: 'Hugging Face (Free Router)' },
    { id: 'custom_free', label: 'Custom Free OpenAI-Compatible Endpoint' },
  ];

  const providers: AIProviderStatusItem[] = [
    {
      id: 'gemini',
      label: 'Google Gemini (Primary)',
      role: 'primary',
      configured: hasGeminiKey,
      available: geminiAvailable,
      inCooldown: hasGeminiKey && geminiCooldownRemainingMs > 0,
      cooldownRemainingSeconds:
        hasGeminiKey && geminiCooldownRemainingMs > 0
          ? Math.ceil(geminiCooldownRemainingMs / 1000)
          : 0,
      isDailyQuota: geminiAnyDaily,
    },
  ];

  for (const item of backupCatalog) {
    const isConfigured = configuredMap.has(item.id);
    const key = `backup:${item.id}`;
    const remMs = isConfigured ? getProviderCooldownRemainingMs(key) : 0;
    const entry = providerCooldowns.get(key);
    providers.push({
      id: item.id,
      label: item.label,
      role: 'backup',
      configured: isConfigured,
      available: isConfigured && remMs === 0,
      inCooldown: isConfigured && remMs > 0,
      cooldownRemainingSeconds: isConfigured && remMs > 0 ? Math.ceil(remMs / 1000) : 0,
      isDailyQuota: Boolean(entry?.isDailyQuota) && remMs > 0,
    });
  }

  return {
    primaryConfigured: hasGeminiKey,
    backupConfiguredCount: configuredBackups.length,
    providers,
  };
}
