import type { DbAdapter } from '../db/adapter.ts';
import { extractEmbeddedImagesFromPdf } from './ocr.ts';
import { resolveAppSecretFromSettings } from './secretVault.ts';
import { assertSafeExternalUrl } from './security.ts';
import { resolveEffectiveAppSetting } from './systemVars.ts';

export type ActiveAiProvider = 'openai-compatible' | 'ollama';
export type AiProviderKind = ActiveAiProvider | 'unconfigured';
export type AiProviderPreference = 'auto' | ActiveAiProvider;
export type AiCapability = 'llm' | 'embedding';
export type AiTruncateStrategy = 'head_tail' | 'head';

export interface AiContextLimits {
  contextMaxTokens: number;
  maxOutputTokens: number;
  embeddingMaxTokens: number;
  truncateStrategy: AiTruncateStrategy;
  maxInputChars: number;
  maxEmbeddingChars: number;
}

export interface AiRuntimeStatus {
  enabled: boolean;
  provider: AiProviderKind;
  fallbackEnabled: boolean;
  fallbackProvider: ActiveAiProvider | null;
  llmProvider: AiProviderKind;
  llmFallbackProvider: ActiveAiProvider | null;
  llmModel: string;
  llmFallbackModel: string;
  embeddingProvider: AiProviderKind;
  embeddingFallbackProvider: ActiveAiProvider | null;
  embeddingModel: string;
  embeddingFallbackModel: string;
  preferLlmProvider: AiProviderPreference;
  preferEmbeddingProvider: AiProviderPreference;
  openaiBaseUrlConfigured: boolean;
  openaiApiKeyConfigured: boolean;
  openaiApiKeySource: 'env' | 'db' | 'unset';
  openaiApiKeyDecryptionUnavailable: boolean;
  ollamaBaseUrlConfigured: boolean;
  ollamaApiKeyConfigured: boolean;
  ollamaApiKeySource: 'env' | 'db' | 'unset';
  ollamaApiKeyDecryptionUnavailable: boolean;
  autoCategorize: boolean;
  autoCalendarExtract: boolean;
  autoEmbed: boolean;
  ocrFallbackOnEmpty: boolean;
  contextMaxTokens: number;
  maxOutputTokens: number;
  embeddingMaxTokens: number;
  truncateStrategy: AiTruncateStrategy;
  openaiLimits: AiContextLimits;
  ollamaLimits: AiContextLimits;
}

export interface AiConnectionTestResult {
  ok: true;
  provider: 'openai-compatible' | 'ollama';
  endpoint: string;
  latencyMs: number;
  models: string[];
}

export interface CategorizationResult {
  suggestedTitle: string;
  correspondent: string;
  documentType: string;
  tags: string[];
  documentDate: string | null;
  summary: string;
}

export interface ExtractedCalendarEvent {
  title: string;
  eventDate: string;
  eventTime: string | null;
  category: string;
  description: string;
  reminderDays: number;
}

export async function getSettingMap(db: DbAdapter): Promise<Record<string, string>> {
  const rows = await db.query<{ key: string; value: string }>('SELECT key, value FROM app_settings');
  const map: Record<string, string> = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return map;
}

function parseBoundedInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function resolveProviderLimitRaw(
  settings: Record<string, string>,
  providerKey:
    | 'OPENAI_CONTEXT_MAX_TOKENS'
    | 'OPENAI_MAX_OUTPUT_TOKENS'
    | 'OPENAI_EMBEDDING_MAX_TOKENS'
    | 'OLLAMA_CONTEXT_MAX_TOKENS'
    | 'OLLAMA_MAX_OUTPUT_TOKENS'
    | 'OLLAMA_EMBEDDING_MAX_TOKENS',
  legacyKey: 'AI_CONTEXT_MAX_TOKENS' | 'AI_MAX_OUTPUT_TOKENS' | 'AI_EMBEDDING_MAX_TOKENS',
  fallbackDefault: number
): string {
  const specific = resolveEffectiveAppSetting(providerKey, settings);
  if (specific.source === 'env' || specific.source === 'system') {
    return specific.value;
  }
  const legacy = resolveEffectiveAppSetting(legacyKey, settings);
  if (legacy.source === 'env' || legacy.source === 'system') {
    return legacy.value;
  }
  return String(fallbackDefault);
}

export function resolveAiContextLimitsForProvider(
  settings: Record<string, string>,
  provider: ActiveAiProvider
): AiContextLimits {
  const isOpenAi = provider === 'openai-compatible';
  const contextDefault = isOpenAi ? 32768 : 8192;
  const outputDefault = isOpenAi ? 4096 : 2048;
  const embedDefault = isOpenAi ? 8192 : 2048;

  const contextMaxTokens = parseBoundedInt(
    resolveProviderLimitRaw(
      settings,
      isOpenAi ? 'OPENAI_CONTEXT_MAX_TOKENS' : 'OLLAMA_CONTEXT_MAX_TOKENS',
      'AI_CONTEXT_MAX_TOKENS',
      contextDefault
    ),
    contextDefault,
    512,
    262144
  );
  const rawMaxOutput = parseBoundedInt(
    resolveProviderLimitRaw(
      settings,
      isOpenAi ? 'OPENAI_MAX_OUTPUT_TOKENS' : 'OLLAMA_MAX_OUTPUT_TOKENS',
      'AI_MAX_OUTPUT_TOKENS',
      outputDefault
    ),
    outputDefault,
    128,
    32768
  );
  // Ensure output budget never crowds out the input prompt window
  const maxOutputTokens = Math.min(rawMaxOutput, Math.max(128, Math.floor(contextMaxTokens * 0.5)));
  const embeddingMaxTokens = parseBoundedInt(
    resolveProviderLimitRaw(
      settings,
      isOpenAi ? 'OPENAI_EMBEDDING_MAX_TOKENS' : 'OLLAMA_EMBEDDING_MAX_TOKENS',
      'AI_EMBEDDING_MAX_TOKENS',
      embedDefault
    ),
    embedDefault,
    128,
    32768
  );
  const rawStrat = resolveEffectiveAppSetting('AI_TRUNCATE_STRATEGY', settings).value;
  const truncateStrategy: AiTruncateStrategy = rawStrat === 'head' ? 'head' : 'head_tail';

  // Conservative German-text ratio (~3.2 chars/token) + ~350 tokens reserved for system prompt & JSON schema
  const promptOverheadTokens = Math.min(350, Math.floor(contextMaxTokens * 0.25));
  const reservedOutputTokens = Math.min(maxOutputTokens, Math.floor(contextMaxTokens * 0.45));
  const availableInputTokens = Math.max(200, contextMaxTokens - reservedOutputTokens - promptOverheadTokens);
  const maxInputChars = Math.max(600, Math.floor(availableInputTokens * 3.2));
  const maxEmbeddingChars = Math.max(300, Math.floor(embeddingMaxTokens * 3.0));

  return {
    contextMaxTokens,
    maxOutputTokens,
    embeddingMaxTokens,
    truncateStrategy,
    maxInputChars,
    maxEmbeddingChars,
  };
}

export function resolveAiContextLimits(
  settings: Record<string, string>,
  provider: AiProviderKind = 'ollama'
): AiContextLimits {
  return resolveAiContextLimitsForProvider(
    settings,
    provider === 'openai-compatible' ? 'openai-compatible' : 'ollama'
  );
}

export function truncateDocumentText(
  text: string,
  maxChars: number,
  strategy: AiTruncateStrategy = 'head_tail'
): string {
  if (!text || text.length <= maxChars) return text;
  const safeMax = Math.max(200, maxChars);

  if (strategy === 'head') {
    const omitted = text.length - safeMax;
    return `${text.slice(0, safeMax)}\n\n[... ${omitted} weitere Zeichen aufgrund der Kontextbegrenzung gekürzt ...]`;
  }

  // Head + Tail strategy: keep ~70% from the start and ~30% from the end
  const markerReserve = 96;
  const usable = Math.max(160, safeMax - markerReserve);
  const headChars = Math.floor(usable * 0.7);
  const tailChars = Math.max(40, usable - headChars);
  const omitted = Math.max(0, text.length - headChars - tailChars);
  return `${text.slice(0, headChars)}\n\n[... ${omitted} Zeichen in der Dokumentmitte aufgrund der Kontextbegrenzung ausgelassen ...]\n\n${text.slice(text.length - tailChars)}`;
}

function repairJsonStringLiterals(input: string): string {
  // Walk character-by-character to escape raw control chars & invalid backslashes inside JSON strings
  // and strip trailing commas before } or ].
  let out = '';
  let inString = false;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (inString) {
      if (ch === '\\') {
        const next = i + 1 < len ? input[i + 1] : '';
        if (
          next === '"' ||
          next === '\\' ||
          next === '/' ||
          next === 'b' ||
          next === 'f' ||
          next === 'n' ||
          next === 'r' ||
          next === 't'
        ) {
          out += ch + next;
          i += 2;
          continue;
        }
        if (next === 'u' && i + 5 < len && /^[0-9a-fA-F]{4}$/.test(input.slice(i + 2, i + 6))) {
          out += input.slice(i, i + 6);
          i += 6;
          continue;
        }
        // Invalid escape sequence (e.g. Windows path C:\Rechnung in OCR text) -> double-escape backslash
        out += '\\\\';
        i += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        i += 1;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else if (code < 0x20) {
        out += ' ';
      } else {
        out += ch;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Remove trailing commas before closing } or ] outside strings
  return out.replace(/,\s*([}\]])/g, '$1');
}

function extractBalancedJsonObject(input: string): string | null {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          return input.slice(start, i + 1);
        }
      }
    }
  }
  return null;
}

function tryParseJsonCandidate<T>(candidate: string): T | null {
  const clean = candidate.trim();
  if (!clean) return null;
  try {
    return JSON.parse(clean) as T;
  } catch {
    // Try repaired JSON (raw newlines/tabs/invalid backslashes inside strings, trailing commas)
    try {
      return JSON.parse(repairJsonStringLiterals(clean)) as T;
    } catch {
      return null;
    }
  }
}

export function parseJsonResponse<T>(
  rawContent: string,
  meta?: { finishReason?: string | null; provider?: string }
): T {
  // 1. Strip reasoning/thinking blocks emitted by reasoning models (DeepSeek-R1, Qwen3, QwQ, etc.)
  let cleaned = rawContent
    .replace(/^\uFEFF/, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .trim();

  // If the response still begins with an unclosed <think> block, drop everything before the first '{'
  if (/^<(?:think|thinking)\b/i.test(cleaned)) {
    const braceIdx = cleaned.indexOf('{');
    if (braceIdx !== -1) {
      cleaned = cleaned.slice(braceIdx).trim();
    }
  }

  // 2. Collect candidates in order of specificity: fenced JSON block -> full text -> balanced {...} -> outer {...}
  const candidates: string[] = [];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(cleaned)) !== null) {
    if (match[1]?.trim()) {
      candidates.push(match[1].trim());
    }
  }

  const unfenced = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (unfenced) {
    candidates.push(unfenced);
  }

  const balanced = extractBalancedJsonObject(unfenced);
  if (balanced && balanced !== unfenced) {
    candidates.push(balanced);
  }

  const firstBrace = unfenced.indexOf('{');
  const lastBrace = unfenced.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const sliced = unfenced.slice(firstBrace, lastBrace + 1);
    if (!candidates.includes(sliced)) {
      candidates.push(sliced);
    }
  }

  for (const candidate of candidates) {
    const parsed = tryParseJsonCandidate<T>(candidate);
    if (parsed !== null && typeof parsed === 'object') {
      return parsed;
    }
  }

  const reason = (meta?.finishReason || '').toLowerCase();
  if (reason === 'length' || reason === 'max_tokens') {
    throw new Error(
      'KI-Antwort wurde wegen der maximalen Antwortlänge (max_tokens / num_predict) abgeschnitten und enthält unvollständiges JSON. Bitte erhöhen Sie die max. Antwortlänge unter System & Verwaltung → KI.'
    );
  }

  const preview = unfenced.replace(/\s+/g, ' ').slice(0, 120);
  throw new Error(
    preview
      ? `KI-API hat kein gültiges JSON zurückgegeben (Vorschau: „${preview}“).`
      : 'KI-API hat kein gültiges JSON zurückgegeben.'
  );
}

function buildOpenAiEndpoint(baseUrlRaw: string, suffix: 'chat/completions' | 'embeddings' | 'models'): string {
  const parsed = assertSafeExternalUrl(baseUrlRaw);
  const clean = parsed.toString().replace(/\/+$/, '');
  if (parsed.pathname.replace(/\/+$/, '').endsWith('/v1')) {
    return `${clean}/${suffix}`;
  }
  return `${clean}/v1/${suffix}`;
}

function buildOllamaEndpoint(baseUrlRaw: string, suffix: 'api/chat' | 'api/embed' | 'api/embeddings' | 'api/tags'): string {
  const parsed = assertSafeExternalUrl(baseUrlRaw);
  const clean = parsed.toString().replace(/\/+$/, '');
  return `${clean}/${suffix}`;
}

function buildOllamaHeaders(
  settings: Record<string, string>,
  overrideApiKey?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const key =
    (overrideApiKey || '').trim() || resolveAppSecretFromSettings('OLLAMA_API_KEY', settings).value;
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export function resolveCapabilityPreference(
  settings: Record<string, string>,
  capability: AiCapability
): AiProviderPreference {
  const envKey = capability === 'llm' ? 'AI_PREFER_LLM_PROVIDER' : 'AI_PREFER_EMBEDDING_PROVIDER';
  const specific = resolveEffectiveAppSetting(envKey, settings);
  if (specific.source === 'env' || specific.source === 'system') {
    if (specific.value === 'ollama' || specific.value === 'openai-compatible') {
      return specific.value;
    }
    return 'auto';
  }
  const legacy = (settings.ai_prefer_provider || '').trim();
  if (legacy === 'ollama' || legacy === 'openai-compatible') {
    return legacy;
  }
  return 'auto';
}

export function resolveProviderExecutionOrderForCapability(
  settings: Record<string, string>,
  capability: AiCapability
): {
  capability: AiCapability;
  prefer: AiProviderPreference;
  primary: AiProviderKind;
  fallbackEnabled: boolean;
  fallbackProvider: ActiveAiProvider | null;
  order: ActiveAiProvider[];
  hasOpenAi: boolean;
  hasOllama: boolean;
} {
  const openAiBaseUrl = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
  const ollamaBaseUrl = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
  const openAiApiKeyConfigured = resolveAppSecretFromSettings('OPENAI_API_KEY', settings).isSet;

  const openAiModel =
    capability === 'llm'
      ? resolveEffectiveAppSetting('OPENAI_LLM_MODEL', settings).value.trim()
      : resolveEffectiveAppSetting('OPENAI_EMBEDDING_MODEL', settings).value.trim();
  const ollamaModel =
    capability === 'llm'
      ? resolveEffectiveAppSetting('OLLAMA_LLM_MODEL', settings).value.trim()
      : resolveEffectiveAppSetting('OLLAMA_EMBEDDING_MODEL', settings).value.trim();

  const hasOpenAi = Boolean(openAiBaseUrl && openAiApiKeyConfigured && openAiModel);
  const hasOllama = Boolean(ollamaBaseUrl && ollamaModel);

  const prefer = resolveCapabilityPreference(settings, capability);
  const fallbackRaw = resolveEffectiveAppSetting('AI_FALLBACK_ON_ERROR', settings).value;
  const fallbackEnabled = fallbackRaw === 'true' || fallbackRaw === '1';

  const order: ActiveAiProvider[] = [];

  if (prefer === 'ollama') {
    if (hasOllama) {
      order.push('ollama');
      if (fallbackEnabled && hasOpenAi) order.push('openai-compatible');
    } else if (hasOpenAi) {
      // Ollama has no model configured for this capability -> route directly to OpenAI
      order.push('openai-compatible');
    }
  } else if (prefer === 'openai-compatible') {
    if (hasOpenAi) {
      order.push('openai-compatible');
      if (fallbackEnabled && hasOllama) order.push('ollama');
    } else if (hasOllama) {
      // OpenAI has no model configured for this capability -> route directly to Ollama
      order.push('ollama');
    }
  } else {
    // auto: OpenAI-compatible prioritized before Ollama when both offer this capability
    if (hasOpenAi) order.push('openai-compatible');
    if (hasOllama && (order.length === 0 || fallbackEnabled)) {
      order.push('ollama');
    }
  }

  const primary: AiProviderKind = order[0] ?? 'unconfigured';
  const fallbackProvider: ActiveAiProvider | null = order.length > 1 ? order[1] : null;

  return {
    capability,
    prefer,
    primary,
    fallbackEnabled,
    fallbackProvider,
    order,
    hasOpenAi,
    hasOllama,
  };
}

export function resolveProviderExecutionOrder(settings: Record<string, string>) {
  return resolveProviderExecutionOrderForCapability(settings, 'llm');
}

export async function getAiRuntimeStatus(db: DbAdapter): Promise<AiRuntimeStatus> {
  const settings = await getSettingMap(db);
  const aiEnabledSetting = settings.ai_enabled !== 'false';

  const openAiBaseUrl = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
  const openAiLlmModel = resolveEffectiveAppSetting('OPENAI_LLM_MODEL', settings).value.trim();
  const openAiEmbeddingModel = resolveEffectiveAppSetting('OPENAI_EMBEDDING_MODEL', settings).value.trim();

  const ollamaBaseUrl = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
  const ollamaLlmModel = resolveEffectiveAppSetting('OLLAMA_LLM_MODEL', settings).value.trim();
  const ollamaEmbeddingModel = resolveEffectiveAppSetting('OLLAMA_EMBEDDING_MODEL', settings).value.trim();

  const openAiKeyState = resolveAppSecretFromSettings('OPENAI_API_KEY', settings);
  const ollamaKeyState = resolveAppSecretFromSettings('OLLAMA_API_KEY', settings);
  const openAiApiKeyConfigured = openAiKeyState.isSet;
  const ollamaApiKeyConfigured = ollamaKeyState.isSet;

  const llmRouting = resolveProviderExecutionOrderForCapability(settings, 'llm');
  const embeddingRouting = resolveProviderExecutionOrderForCapability(settings, 'embedding');

  const provider: AiProviderKind =
    llmRouting.primary !== 'unconfigured' ? llmRouting.primary : embeddingRouting.primary;

  const openaiLimits = resolveAiContextLimitsForProvider(settings, 'openai-compatible');
  const ollamaLimits = resolveAiContextLimitsForProvider(settings, 'ollama');
  const activeLlmLimits = llmRouting.primary === 'openai-compatible' ? openaiLimits : ollamaLimits;
  const activeEmbedLimits =
    embeddingRouting.primary === 'openai-compatible' ? openaiLimits : ollamaLimits;

  const modelFor = (p: AiProviderKind | null, cap: AiCapability): string => {
    if (p === 'openai-compatible') return cap === 'llm' ? openAiLlmModel : openAiEmbeddingModel;
    if (p === 'ollama') return cap === 'llm' ? ollamaLlmModel : ollamaEmbeddingModel;
    return '';
  };

  return {
    enabled:
      aiEnabledSetting &&
      (llmRouting.primary !== 'unconfigured' || embeddingRouting.primary !== 'unconfigured'),
    provider,
    fallbackEnabled: llmRouting.fallbackEnabled,
    fallbackProvider: llmRouting.fallbackProvider ?? embeddingRouting.fallbackProvider,
    llmProvider: llmRouting.primary,
    llmFallbackProvider: llmRouting.fallbackProvider,
    llmModel: modelFor(llmRouting.primary, 'llm'),
    llmFallbackModel: modelFor(llmRouting.fallbackProvider, 'llm'),
    embeddingProvider: embeddingRouting.primary,
    embeddingFallbackProvider: embeddingRouting.fallbackProvider,
    embeddingModel: modelFor(embeddingRouting.primary, 'embedding'),
    embeddingFallbackModel: modelFor(embeddingRouting.fallbackProvider, 'embedding'),
    preferLlmProvider: llmRouting.prefer,
    preferEmbeddingProvider: embeddingRouting.prefer,
    openaiBaseUrlConfigured: Boolean(openAiBaseUrl),
    openaiApiKeyConfigured: openAiApiKeyConfigured,
    openaiApiKeySource: openAiKeyState.source,
    openaiApiKeyDecryptionUnavailable: openAiKeyState.decryptionUnavailable,
    ollamaBaseUrlConfigured: Boolean(ollamaBaseUrl),
    ollamaApiKeyConfigured,
    ollamaApiKeySource: ollamaKeyState.source,
    ollamaApiKeyDecryptionUnavailable: ollamaKeyState.decryptionUnavailable,
    autoCategorize: settings.ai_auto_categorize !== 'false',
    autoCalendarExtract: settings.ai_auto_calendar !== 'false',
    autoEmbed: settings.ai_auto_embed !== 'false',
    ocrFallbackOnEmpty: settings.ai_ocr_fallback !== 'false',
    contextMaxTokens: activeLlmLimits.contextMaxTokens,
    maxOutputTokens: activeLlmLimits.maxOutputTokens,
    embeddingMaxTokens: activeEmbedLimits.embeddingMaxTokens,
    truncateStrategy: activeLlmLimits.truncateStrategy,
    openaiLimits,
    ollamaLimits,
  };
}

export async function testAiApiConnection(
  db: DbAdapter,
  targetProvider: 'openai-compatible' | 'ollama',
  overrideBaseUrl?: string,
  overrideApiKey?: string
): Promise<AiConnectionTestResult> {
  const settings = await getSettingMap(db);
  const started = Date.now();

  if (targetProvider === 'ollama') {
    const effective = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings);
    const baseUrlRaw = effective.lockedByEnv
      ? effective.value
      : (overrideBaseUrl?.trim() || effective.value);
    if (!baseUrlRaw) {
      throw new Error('Bitte zuerst eine Ollama API Endpunkt-URL (OLLAMA_API_BASE_URL) angeben.');
    }
    const ollamaKeyLocked = Boolean((process.env.OLLAMA_API_KEY || '').trim());
    const endpoint = buildOllamaEndpoint(baseUrlRaw, 'api/tags');
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: buildOllamaHeaders(settings, ollamaKeyLocked ? undefined : overrideApiKey),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Ollama API antwortete mit HTTP ${res.status}: ${body.slice(0, 180)}`);
    }
    const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const models = (data.models || [])
      .map((m) => m.name || m.model || '')
      .filter((n): n is string => Boolean(n));

    return {
      ok: true,
      provider: 'ollama',
      endpoint,
      latencyMs: Date.now() - started,
      models,
    };
  }

  const effective = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings);
  const baseUrlRaw = effective.lockedByEnv
    ? effective.value
    : (overrideBaseUrl?.trim() || effective.value);
  const openAiKeyState = resolveAppSecretFromSettings('OPENAI_API_KEY', settings);
  const apiKey = openAiKeyState.fromEnv
    ? openAiKeyState.value
    : (overrideApiKey?.trim() || openAiKeyState.value);
  if (!baseUrlRaw) {
    throw new Error('Bitte zuerst eine OpenAI-kompatible Endpunkt-URL (OPENAI_API_BASE_URL) angeben.');
  }
  if (!apiKey) {
    throw new Error(
      'OPENAI_API_KEY ist weder im Webinterface noch über Server-Umgebungsvariablen hinterlegt.'
    );
  }
  const endpoint = buildOpenAiEndpoint(baseUrlRaw, 'models');
  const res = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenAI-kompatible API antwortete mit HTTP ${res.status}: ${body.slice(0, 180)}`);
  }
  const data = (await res.json()) as { data?: Array<{ id?: string }> };
  const models = (data.data || [])
    .map((m) => m.id || '')
    .filter((id): id is string => Boolean(id))
    .slice(0, 40);

  return {
    ok: true,
    provider: 'openai-compatible',
    endpoint,
    latencyMs: Date.now() - started,
    models,
  };
}

function extractOpenAiMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

async function callOpenAiCompatibleJson<T>(
  settings: Record<string, string>,
  limits: AiContextLimits,
  systemPrompt: string,
  userPrompt: string,
  model: string
): Promise<T> {
  const baseUrlRaw = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
  const apiKey = resolveAppSecretFromSettings('OPENAI_API_KEY', settings).value;
  if (!baseUrlRaw || !apiKey) {
    throw new Error('OpenAI-kompatible API ist nicht vollständig konfiguriert (OPENAI_API_BASE_URL & OPENAI_API_KEY).');
  }
  const finalUrl = buildOpenAiEndpoint(baseUrlRaw, 'chat/completions');

  const requestBody: Record<string, unknown> = {
    model,
    temperature: 0.1,
    max_tokens: limits.maxOutputTokens,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };

  let res = await fetch(finalUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify(requestBody),
  });

  // Fallback for OpenAI-compatible gateways/models that reject response_format: json_object (HTTP 400/422)
  if (!res.ok && (res.status === 400 || res.status === 422)) {
    const errText = await res.text().catch(() => '');
    if (/response_format|json_object/i.test(errText)) {
      delete requestBody.response_format;
      res = await fetch(finalUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(90000),
        body: JSON.stringify(requestBody),
      });
    } else {
      throw new Error(`OpenAI-kompatible API Fehler (${res.status}): ${errText.slice(0, 200)}`);
    }
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenAI-kompatible API Fehler (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{
      finish_reason?: string | null;
      message?: { content?: unknown; refusal?: string | null };
    }>;
  };
  const choice = data.choices?.[0];
  const content = extractOpenAiMessageText(choice?.message?.content);
  if (!content.trim()) {
    const refusal = choice?.message?.refusal;
    if (refusal) {
      throw new Error(`OpenAI-kompatible API lehnte die Anfrage ab: ${refusal.slice(0, 160)}`);
    }
    throw new Error('Leere Antwort vom OpenAI-kompatiblen Endpunkt.');
  }
  return parseJsonResponse<T>(content, {
    finishReason: choice?.finish_reason ?? null,
    provider: 'openai-compatible',
  });
}

async function callOllamaJson<T>(
  settings: Record<string, string>,
  limits: AiContextLimits,
  systemPrompt: string,
  userPrompt: string,
  model: string
): Promise<T> {
  const baseUrlRaw = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
  if (!baseUrlRaw) {
    throw new Error('Ollama API ist nicht konfiguriert (OLLAMA_API_BASE_URL).');
  }
  const finalUrl = buildOllamaEndpoint(baseUrlRaw, 'api/chat');

  const res = await fetch(finalUrl, {
    method: 'POST',
    headers: buildOllamaHeaders(settings),
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      options: {
        num_ctx: limits.contextMaxTokens,
        num_predict: limits.maxOutputTokens,
        temperature: 0.1,
      },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Ollama API Fehler (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    done_reason?: string | null;
    message?: { content?: string; thinking?: string };
    response?: string;
  };
  const content = data.message?.content || data.response || '';
  if (!content.trim()) {
    if (data.message?.thinking && data.done_reason === 'length') {
      throw new Error(
        'Ollama-Modell hat das Antwortlimit (num_predict) vollständig für Denkprozesse verbraucht, ohne JSON auszugeben. Bitte erhöhen Sie max. Antwortlänge (num_predict) oder nutzen Sie ein Nicht-Reasoning-Modell.'
      );
    }
    throw new Error('Leere Antwort vom Ollama-Endpunkt.');
  }
  return parseJsonResponse<T>(content, {
    finishReason: data.done_reason ?? null,
    provider: 'ollama',
  });
}

function getProviderModels(
  settings: Record<string, string>,
  provider: ActiveAiProvider
): { llmModel: string; embeddingModel: string } {
  if (provider === 'ollama') {
    return {
      llmModel: resolveEffectiveAppSetting('OLLAMA_LLM_MODEL', settings).value,
      embeddingModel: resolveEffectiveAppSetting('OLLAMA_EMBEDDING_MODEL', settings).value,
    };
  }
  return {
    llmModel: resolveEffectiveAppSetting('OPENAI_LLM_MODEL', settings).value,
    embeddingModel: resolveEffectiveAppSetting('OPENAI_EMBEDDING_MODEL', settings).value,
  };
}

async function runWithProviderFailover<T>(
  db: DbAdapter,
  capability: AiCapability,
  executor: (ctx: {
    provider: ActiveAiProvider;
    settings: Record<string, string>;
    limits: AiContextLimits;
    llmModel: string;
    embeddingModel: string;
  }) => Promise<T>
): Promise<T> {
  const settings = await getSettingMap(db);
  const aiEnabledSetting = settings.ai_enabled !== 'false';
  const routing = resolveProviderExecutionOrderForCapability(settings, capability);

  if (!aiEnabledSetting) {
    throw new Error(
      'KI-Pipeline ist deaktiviert. Bitte aktivieren Sie die KI unter Sicherheit & System.'
    );
  }
  if (routing.order.length === 0) {
    throw new Error(
      capability === 'embedding'
        ? 'Kein Embedding-Modell konfiguriert. Bitte hinterlegen Sie ein Embedding-Modell bei Ollama oder OpenAI-kompatibel unter Sicherheit & System.'
        : 'Kein LLM-Modell konfiguriert. Bitte hinterlegen Sie ein LLM-Modell bei Ollama oder OpenAI-kompatibel unter Sicherheit & System.'
    );
  }

  const capLabel = capability === 'embedding' ? 'Embedding' : 'LLM';
  const errors: Array<{ provider: ActiveAiProvider; message: string }> = [];

  for (let idx = 0; idx < routing.order.length; idx++) {
    const provider = routing.order[idx];
    const limits = resolveAiContextLimitsForProvider(settings, provider);
    const { llmModel, embeddingModel } = getProviderModels(settings, provider);

    try {
      return await executor({ provider, settings, limits, llmModel, embeddingModel });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push({ provider, message: msg });
      const nextProvider = routing.order[idx + 1];
      if (nextProvider) {
        const fromLabel = provider === 'ollama' ? 'Ollama' : 'OpenAI-kompatibel';
        const toLabel = nextProvider === 'ollama' ? 'Ollama' : 'OpenAI-kompatibel';
        console.warn(
          `[AI Failover · ${capLabel}] ${fromLabel} fehlgeschlagen (${msg}) — wechsle automatisch auf Fallback ${toLabel}.`
        );
      }
    }
  }

  if (errors.length === 1) {
    throw new Error(errors[0].message);
  }
  const summary = errors
    .map((e) => `${e.provider === 'ollama' ? 'Ollama' : 'OpenAI-kompatibel'}: ${e.message}`)
    .join(' | Fallback fehlgeschlagen — ');
  throw new Error(summary);
}

async function callActiveLlmJsonWithLimits<T>(
  db: DbAdapter,
  systemPrompt: string,
  buildUserPrompt: (limits: AiContextLimits) => string
): Promise<T> {
  return runWithProviderFailover(db, 'llm', async ({ provider, settings, limits, llmModel }) => {
    const userPrompt = buildUserPrompt(limits);
    if (provider === 'ollama') {
      return callOllamaJson<T>(settings, limits, systemPrompt, userPrompt, llmModel);
    }
    return callOpenAiCompatibleJson<T>(settings, limits, systemPrompt, userPrompt, llmModel);
  });
}

const MONTH_NAMES_PATTERN =
  '(?:januar|jan\\.?|februar|feb\\.?|m[äa]rz|maerz|mrz\\.?|m[äa]r\\.?|april|apr\\.?|mai|may|juni|jun\\.?|june|juli|jul\\.?|july|august|aug\\.?|september|sept?\\.?|oktober|okt\\.?|october|oct\\.?|november|nov\\.?|dezember|dez\\.?|december|dec\\.?)';

const DATE_PREFIX_RE = /^(?:datum|stand|monat|jahr|zeitraum|vom|ab|bis|per)\s*[:\-]?\s+/i;
const PURE_YEAR_RE = /^(?:19|20)\d{2}(?:\s*[\/\-–]\s*(?:(?:19|20)?\d{2}))?$/;
const NUMERIC_FULL_DATE_RE =
  /^(?:\d{1,2}[.\-\/]\d{1,2}[.\-\/](?:19|20)?\d{2}|(?:19|20)\d{2}[.\-\/]\d{1,2}[.\-\/]\d{1,2})$/;
const NUMERIC_MONTH_YEAR_RE =
  /^(?:(?:0?[1-9]|1[0-2])\s*[.\-\/]\s*(?:19|20)\d{2}|(?:19|20)\d{2}\s*[.\-\/]\s*(?:0?[1-9]|1[0-2]))$/;
const MONTH_ONLY_OR_WITH_DATE_RE = new RegExp(
  `^(?:(?:\\d{1,2}\\.?\\s+)?${MONTH_NAMES_PATTERN}(?:[\\s._\\-/,]+(?:19|20)?\\d{2})?|(?:19|20)\\d{2}[\\s._\\-/,]+${MONTH_NAMES_PATTERN})$`,
  'i'
);
const QUARTER_OR_WEEK_RE =
  /^(?:(?:q[1-4]|h[1-2])(?:[\s._\-\/]+(?:19|20)?\d{2})?|(?:19|20)\d{2}[\s._\-\/]+(?:q[1-4]|h[1-2])|(?:[1-4]\.?\s*quartal|quartal\s*[1-4]|[1-2]\.?\s*halbjahr|halbjahr\s*[1-2])(?:[\s._\-\/]+(?:19|20)?\d{2})?|kw\s*\d{1,2}(?:[\s._\-\/]+(?:19|20)?\d{2})?)$/i;

/**
 * Returns true if a tag string is purely a date, month, year, quarter, or calendar week
 * (e.g. "April 2023", "04/2023", "2024", "15.04.2023", "Q2 2024", "KW 12/2025", "März").
 */
export function isDateLikeTag(raw: string): boolean {
  const normalized = raw.trim().replace(/\s+/g, ' ');
  if (!normalized) return false;
  const cleaned = normalized.replace(DATE_PREFIX_RE, '').trim();
  if (!cleaned) return false;

  return (
    PURE_YEAR_RE.test(cleaned) ||
    NUMERIC_FULL_DATE_RE.test(cleaned) ||
    NUMERIC_MONTH_YEAR_RE.test(cleaned) ||
    MONTH_ONLY_OR_WITH_DATE_RE.test(cleaned) ||
    QUARTER_OR_WEEK_RE.test(cleaned)
  );
}

export function filterValidAiTags(rawTags: unknown, maxTags = 5): string[] {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of rawTags) {
    if (typeof entry !== 'string') continue;
    const clean = entry.trim().replace(/\s+/g, ' ');
    if (!clean || clean.length > 80) continue;
    if (isDateLikeTag(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= maxTags) break;
  }
  return result;
}

export async function categorizeDocumentWithAi(
  db: DbAdapter,
  text: string,
  filename: string,
  existingCorrespondents: string[],
  existingTypes: string[],
  existingTags: string[]
): Promise<CategorizationResult> {
  const safeExistingTags = existingTags.filter((t) => !isDateLikeTag(t));
  const parsed = await callActiveLlmJsonWithLimits<Partial<CategorizationResult>>(
    db,
    'Du bist ein Dokumenten-Klassifikationssystem. Antworte ausschließlich als JSON: { "suggestedTitle": string, "correspondent": string, "documentType": string, "tags": string[], "documentDate": "YYYY-MM-DD" | null, "summary": string }.',
    (limits) => {
      const trimmed = truncateDocumentText(text, limits.maxInputChars, limits.truncateStrategy);
      return `Analysiere dieses Dokument (Dateiname: "${filename}") und kategorisiere es für ein Paperless-Archiv.

Wichtige Regeln:
1. Bevorzuge STRIKT bestehende Einträge (Dokumenttypen, Absender, Schlagwörter) und lege KEINE Synonyme oder Doppelungen an (z.B. nicht neben „Lohn/Gehalt“ zusätzlich „Lohnbescheinigung“ oder „Gehaltsabrechnung“).
2. Verwende als Schlagwörter (tags) AUSSCHLIESSLICH thematische Begriffe (z.B. „Steuer“, „Versicherung“, „Garantie“, „Auto“, „Wichtig“).
3. Verwende NIEMALS Datumsangaben, Monate, Quartale, Kalenderwochen oder bloße Jahreszahlen als Schlagwort (z.B. KEIN „April 2023“, „März“, „04/2023“, „2024“, „Q1 2024“, „KW 12“). Datumsangaben gehören ausschließlich in das Feld "documentDate"!

Bestehende Korrespondenten: ${existingCorrespondents.join(', ') || 'Keine'}
Bestehende Dokumenttypen: ${existingTypes.join(', ') || 'Rechnung, Vertrag, Behörde, Versicherung, Steuer, Korrespondenz'}
Bestehende Schlagwörter: ${safeExistingTags.join(', ') || 'Keine'}

Dokumentinhalt:
"""
${trimmed}
"""`;
    }
  );

  const dateValid =
    parsed.documentDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.documentDate) ? parsed.documentDate : null;

  return {
    suggestedTitle: parsed.suggestedTitle || filename,
    correspondent: parsed.correspondent || 'Unbekannt',
    documentType: parsed.documentType || 'Korrespondenz',
    tags: filterValidAiTags(parsed.tags, 5),
    documentDate: dateValid,
    summary: parsed.summary || '',
  };
}

export async function extractCalendarEventsWithAi(
  db: DbAdapter,
  text: string,
  documentTitle: string,
  existingCategories: string[] = []
): Promise<ExtractedCalendarEvent[]> {
  const today = new Date().toISOString().slice(0, 10);
  const categoryList =
    existingCategories.length > 0
      ? existingCategories
      : ['Zahlungsfrist', 'Termin', 'Kündigungsfrist', 'Behördenfrist', 'Wiedervorlage'];

  const res = await callActiveLlmJsonWithLimits<{ events?: ExtractedCalendarEvent[] }>(
    db,
    'Antworte ausschließlich als JSON: { "events": [{ "title": string, "eventDate": "YYYY-MM-DD", "eventTime": "HH:MM" | null, "category": string, "description": string, "reminderDays": number }] }.',
    (limits) => {
      const trimmed = truncateDocumentText(text, limits.maxInputChars, limits.truncateStrategy);
      return `Extrahiere alle konkreten Termine, Zahlungsfristen, Kündigungsfristen, Wiedervorlagen oder Deadlines aus diesem Dokument ("${documentTitle}").
Heutiges Datum zur Orientierung: ${today}.
Bevorzugte Kalender-Kategorien: ${categoryList.join(', ')}.
Extrahiere NUR Termine, die eindeutig im Text genannt sind (mit Datum YYYY-MM-DD). Wenn kein Termin vorkommt, gib ein leeres Array zurück.

Dokumentinhalt:
"""
${trimmed}
"""`;
    }
  );

  return (Array.isArray(res.events) ? res.events : []).filter(
    (e) => e && typeof e.eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.eventDate)
  );
}

export async function generateEmbeddingWithAi(db: DbAdapter, text: string): Promise<number[]> {
  if (!text || !text.trim()) return [];

  return runWithProviderFailover(db, 'embedding', async ({ provider, settings, limits, embeddingModel }) => {
    const input = truncateDocumentText(text, limits.maxEmbeddingChars, limits.truncateStrategy).trim();
    if (!input) return [];

    if (provider === 'ollama') {
      const baseUrlRaw = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
      if (!baseUrlRaw) {
        throw new Error('Ollama API ist nicht konfiguriert (OLLAMA_API_BASE_URL).');
      }

      // Modern Ollama (>=0.3) uses POST /api/embed; fallback to legacy POST /api/embeddings on 404
      const embedUrl = buildOllamaEndpoint(baseUrlRaw, 'api/embed');
      const res = await fetch(embedUrl, {
        method: 'POST',
        headers: buildOllamaHeaders(settings),
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          model: embeddingModel,
          input,
          truncate: true,
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as { embeddings?: number[][]; embedding?: number[] };
        return data.embeddings?.[0] || data.embedding || [];
      }

      if (res.status === 404) {
        const legacyUrl = buildOllamaEndpoint(baseUrlRaw, 'api/embeddings');
        const legacyRes = await fetch(legacyUrl, {
          method: 'POST',
          headers: buildOllamaHeaders(settings),
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            model: embeddingModel,
            prompt: input,
          }),
        });
        if (!legacyRes.ok) {
          const body = await legacyRes.text().catch(() => '');
          throw new Error(`Ollama Embedding API Fehler (${legacyRes.status}): ${body.slice(0, 180)}`);
        }
        const legacyData = (await legacyRes.json()) as { embedding?: number[] };
        return legacyData.embedding || [];
      }

      const body = await res.text().catch(() => '');
      throw new Error(`Ollama Embedding API Fehler (${res.status}): ${body.slice(0, 180)}`);
    }

    const baseUrlRaw = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
    const apiKey = resolveAppSecretFromSettings('OPENAI_API_KEY', settings).value;
    const finalUrl = buildOpenAiEndpoint(baseUrlRaw, 'embeddings');

    const res = await fetch(finalUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        model: embeddingModel,
        input,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Embedding API Fehler (${res.status}): ${body.slice(0, 180)}`);
    }
    const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    return data.data?.[0]?.embedding || [];
  });
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export async function answerSemanticQueryWithAi(
  db: DbAdapter,
  query: string,
  documents: Array<{
    id: number;
    asn: string;
    title: string;
    correspondent: string | null;
    documentDate: string | null;
    excerpt: string;
  }>
): Promise<string> {
  const res = await callActiveLlmJsonWithLimits<{ answer?: string }>(
    db,
    'Du bist die semantische Such-Engine eines Dokumentenarchivs. Antworte ausschließlich als JSON: { "answer": string }. Nenne immer die genaue Archivnummer der Quelle.',
    (limits) => {
      const perDocBudget = Math.max(
        300,
        Math.floor(
          (limits.maxInputChars - Math.min(800, query.length + 250)) / Math.max(1, documents.length)
        )
      );
      const contextBlock = documents
        .map(
          (d) =>
            `[${d.asn} — ${d.title} | Absender: ${d.correspondent || 'Unbekannt'} | Datum: ${d.documentDate || 'Unbekannt'}]\n${truncateDocumentText(d.excerpt, perDocBudget, limits.truncateStrategy)}`
        )
        .join('\n\n---\n\n');

      return `Beantworte die folgende Suchanfrage ausschließlich anhand der bereitgestellten Archiv-Dokumente. Zitiere relevante Dokumente anhand ihrer Archivnummer (z.B. ASN-0001). Antworte kompakt und sachlich auf Deutsch.

Anfrage: ${query}

Relevante Dokumente:
${contextBlock}`;
    }
  );
  return (res.answer || '').trim();
}

export interface NormalizedScanPoint {
  x: number;
  y: number;
}

export interface DocumentScanDetectionResult {
  documentDetected: boolean;
  corners: [NormalizedScanPoint, NormalizedScanPoint, NormalizedScanPoint, NormalizedScanPoint] | null;
  rotation: 0 | 90 | 180 | 270;
  suggestedFilter: 'enhanced' | 'color' | 'grayscale' | 'bw';
  suggestedTitle: string | null;
  notes: string;
  provider: AiProviderKind;
  model: string;
}

function normalizeCornerQuad(
  raw: unknown
): [NormalizedScanPoint, NormalizedScanPoint, NormalizedScanPoint, NormalizedScanPoint] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const pts: NormalizedScanPoint[] = [];
  for (const entry of raw) {
    let x: number;
    let y: number;
    if (Array.isArray(entry) && entry.length >= 2) {
      x = Number(entry[0]);
      y = Number(entry[1]);
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      x = Number(obj.x);
      y = Number(obj.y);
    } else {
      return null;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    // Allow 0..100 or 0..1000 percentage scales if a model returns them
    if (x > 1.5 || y > 1.5) {
      const scale = x > 100 || y > 100 ? 1000 : 100;
      x /= scale;
      y /= scale;
    }
    pts.push({
      x: Math.max(0.005, Math.min(0.995, x)),
      y: Math.max(0.005, Math.min(0.995, y)),
    });
  }

  // Order consistently: TL, TR, BR, BL using centroid angle then top-left rotation
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
  pts.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));

  // Rotate array so index 0 is top-left (smallest x + y)
  let tlIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = pts[i].x + pts[i].y;
    if (s < bestSum) {
      bestSum = s;
      tlIdx = i;
    }
  }
  const ordered = [
    pts[tlIdx % 4],
    pts[(tlIdx + 1) % 4],
    pts[(tlIdx + 2) % 4],
    pts[(tlIdx + 3) % 4],
  ] as [NormalizedScanPoint, NormalizedScanPoint, NormalizedScanPoint, NormalizedScanPoint];

  // Shoelace area check (reject degenerate or tiny boxes < 6% of image)
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = ordered[i];
    const b = ordered[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  const area = Math.abs(area2) / 2;
  if (!Number.isFinite(area) || area < 0.06) return null;

  // Convexity check: all 4 cross products must have the same sign
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = ordered[i];
    const b = ordered[(i + 1) % 4];
    const c = ordered[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-5) return null;
    if (sign === 0) sign = cross > 0 ? 1 : -1;
    else if ((cross > 0 ? 1 : -1) !== sign) return null;
  }

  return ordered;
}

export async function detectDocumentScanWithAi(
  db: DbAdapter,
  imageBase64: string,
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
): Promise<DocumentScanDetectionResult> {
  const cleanBase64 = imageBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
  const dataUrl = `data:${mimeType};base64,${cleanBase64}`;

  const systemPrompt =
    'Du bist ein präziser Dokumenten-Scanner-Assistent. Analysiere das Foto eines Papierdokuments (Brief, Rechnung, Quittung, Vertrag) und gib die exakten 4 Ecken des physischen Blattes, die benötigte Drehung zum aufrechten Lesen sowie den idealen Scan-Filter zurück. Antworte ausschließlich als gültiges JSON ohne Markdown.';

  const userPrompt = `Finde das Hauptdokument in diesem Foto und antworte exakt mit diesem JSON-Schema:
{
  "documentDetected": boolean,
  "corners": [
    { "x": number, "y": number },
    { "x": number, "y": number },
    { "x": number, "y": number },
    { "x": number, "y": number }
  ],
  "rotation": 0 | 90 | 180 | 270,
  "suggestedFilter": "enhanced" | "color" | "grayscale" | "bw",
  "suggestedTitle": string | null,
  "notes": string
}

Regeln:
- corners sind exakt die 4 äußeren Ecken des Papierblattes in der Reihenfolge [oben-links, oben-rechts, unten-rechts, unten-links] als normalisierte Koordinaten zwischen 0.0 und 1.0 (x=0 links, x=1 rechts, y=0 oben, y=1 unten).
- rotation ist die Drehung im Uhrzeigersinn in Grad (0, 90, 180, 270), damit der Text aufrecht lesbar ist.
- suggestedFilter: "enhanced" für weiße Textdokumente/Rechnungen, "color" für farbige Ausweise/Broschüren/Fotos, "bw" für kontrastarme Kassenbons.
- suggestedTitle: kurzer deutscher Dokumenttitel (z.B. "Stromrechnung Stadtwerke"), falls direkt lesbar, sonst null.
- notes: 1 kurzer Satz auf Deutsch.`;

  return runWithProviderFailover(db, 'llm', async ({ provider, settings, limits, llmModel }) => {
    let rawContent = '';

    if (provider === 'openai-compatible') {
      const baseUrlRaw = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
      const apiKey = resolveAppSecretFromSettings('OPENAI_API_KEY', settings).value;
      if (!baseUrlRaw || !apiKey) {
        throw new Error('OpenAI-kompatible API ist nicht vollständig konfiguriert.');
      }
      const finalUrl = buildOpenAiEndpoint(baseUrlRaw, 'chat/completions');
      const res = await fetch(finalUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(25000),
        body: JSON.stringify({
          model: llmModel,
          max_tokens: Math.min(600, limits.maxOutputTokens),
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: [
                { type: 'text', text: userPrompt },
                {
                  type: 'image_url',
                  image_url: {
                    url: dataUrl,
                    detail: 'high',
                  },
                },
              ],
            },
          ],
        }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        if (res.status === 400 || res.status === 422) {
          throw new Error(
            `Das konfigurierte Modell (${llmModel}) unterstützt möglicherweise keine Bilderkennung (Vision): ${body.slice(0, 160)}`
          );
        }
        throw new Error(`KI-API Fehler (${res.status}): ${body.slice(0, 180)}`);
      }
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      rawContent = data.choices?.[0]?.message?.content || '';
    } else {
      const baseUrlRaw = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
      if (!baseUrlRaw) {
        throw new Error('Ollama API ist nicht konfiguriert.');
      }
      const finalUrl = buildOllamaEndpoint(baseUrlRaw, 'api/chat');
      const res = await fetch(finalUrl, {
        method: 'POST',
        headers: buildOllamaHeaders(settings),
        signal: AbortSignal.timeout(25000),
        body: JSON.stringify({
          model: llmModel,
          stream: false,
          format: 'json',
          options: {
            num_ctx: limits.contextMaxTokens,
            num_predict: Math.min(600, limits.maxOutputTokens),
            temperature: 0.1,
          },
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: userPrompt,
              images: [cleanBase64],
            },
          ],
        }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        if (res.status === 400 || res.status === 422) {
          throw new Error(
            `Das konfigurierte Ollama-Modell (${llmModel}) unterstützt keine Bilderkennung (Vision).`
          );
        }
        throw new Error(`Ollama API Fehler (${res.status}): ${body.slice(0, 180)}`);
      }
      const data = (await res.json()) as { message?: { content?: string }; response?: string };
      rawContent = data.message?.content || data.response || '';
    }

    if (!rawContent.trim()) {
      throw new Error('Leere Antwort vom Vision-LLM erhalten.');
    }

    const parsed = parseJsonResponse<{
      documentDetected?: boolean;
      corners?: unknown;
      rotation?: number;
      suggestedFilter?: string;
      suggestedTitle?: string | null;
      notes?: string;
    }>(rawContent);

    const normalizedCorners = normalizeCornerQuad(parsed.corners);
    const rawRot = Number(parsed.rotation);
    const rotation: 0 | 90 | 180 | 270 =
      rawRot === 90 || rawRot === 180 || rawRot === 270 ? rawRot : 0;
    const rawFilter = parsed.suggestedFilter;
    const suggestedFilter: 'enhanced' | 'color' | 'grayscale' | 'bw' =
      rawFilter === 'color' || rawFilter === 'grayscale' || rawFilter === 'bw'
        ? rawFilter
        : 'enhanced';
    const suggestedTitle =
      typeof parsed.suggestedTitle === 'string' && parsed.suggestedTitle.trim().length > 1
        ? parsed.suggestedTitle.trim().slice(0, 120)
        : null;

    return {
      documentDetected: Boolean(parsed.documentDetected && normalizedCorners),
      corners: normalizedCorners,
      rotation,
      suggestedFilter,
      suggestedTitle,
      notes:
        typeof parsed.notes === 'string' && parsed.notes.trim()
          ? parsed.notes.trim().slice(0, 240)
          : normalizedCorners
            ? 'Dokumentgrenzen wurden per Vision-LLM verfeinert.'
            : 'Keine eindeutigen Dokumentkanten vom Vision-LLM erkannt.',
      provider,
      model: llmModel,
    };
  });
}

export interface AiOcrExtractionResult {
  text: string;
  provider: ActiveAiProvider;
  model: string;
  pagesProcessed: number;
  method: 'image-vision' | 'pdf-file' | 'pdf-page-images';
}

function cleanAiTranscribedText(raw: string): string {
  let cleaned = raw.trim();
  // Strip accidental markdown code fences if a model wraps plain text
  const fenceMatch = cleaned.match(/^```(?:text|txt|markdown|md)?\s*([\s\S]*?)```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  if (/^(KEIN_TEXT|NO_TEXT|\[KEIN TEXT\])$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Fallback OCR extraction via the configured LLM (OpenAI-compatible or Ollama)
 * when local PDF text extraction & Tesseract OCR produce no usable text.
 * Supports images directly and PDFs either natively (OpenAI-compatible `file` block)
 * or via extracted embedded page images (compatible with both OpenAI-compatible & Ollama vision models).
 */
export async function extractDocumentTextWithAi(
  db: DbAdapter,
  fileBuffer: Buffer,
  mimeType: string,
  originalFilename: string
): Promise<AiOcrExtractionResult> {
  const normalizedMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const isPdf = normalizedMime === 'application/pdf';
  const isImage =
    normalizedMime === 'image/jpeg' ||
    normalizedMime === 'image/jpg' ||
    normalizedMime === 'image/png' ||
    normalizedMime === 'image/webp' ||
    normalizedMime === 'image/gif';

  if (!isPdf && !isImage) {
    throw new Error(`KI-Textextraktion wird für Dateityp "${mimeType}" nicht unterstützt.`);
  }

  const maxRawBytes = isPdf ? 10 * 1024 * 1024 : 12 * 1024 * 1024;
  if (fileBuffer.length > maxRawBytes) {
    throw new Error(
      `Datei ist für die KI-Textextraktion zu groß (${Math.round(fileBuffer.length / (1024 * 1024))} MB, max. ${Math.round(maxRawBytes / (1024 * 1024))} MB).`
    );
  }

  const systemPrompt =
    'Du bist eine präzise OCR-Texterkennungs-Engine für ein Dokumentenarchiv. Transkribiere ausschließlich den tatsächlich sichtbaren Text des Dokuments vollständig, wahrheitsgetreu und in sinnvoller Lesereihenfolge. Keine Einleitungen, keine Kommentare, kein Markdown-Wrapper, keine Erfindungen. Falls kein lesbarer Text sichtbar ist, antworte exakt mit KEIN_TEXT.';
  const userPrompt =
    'Extrahiere den gesamten lesbaren Text dieses Dokuments (Absender, Empfänger, Datum, Betreff, Fließtext, Tabellenzeilen, Beträge, Fußzeilen) als reinen Text.';

  // Pre-extract embedded raster pages once if it's a PDF (used by Ollama and as fallback if OpenAI-compat rejects `file`)
  const pdfImages = isPdf ? await extractEmbeddedImagesFromPdf(fileBuffer, 8) : [];

  return runWithProviderFailover(db, 'llm', async ({ provider, settings, limits, llmModel }) => {
    const outputBudget = Math.min(4096, Math.max(1024, limits.maxOutputTokens));

    if (provider === 'openai-compatible') {
      const baseUrlRaw = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
      const apiKey = resolveAppSecretFromSettings('OPENAI_API_KEY', settings).value;
      if (!baseUrlRaw || !apiKey) {
        throw new Error('OpenAI-kompatible API ist nicht vollständig konfiguriert.');
      }
      const finalUrl = buildOpenAiEndpoint(baseUrlRaw, 'chat/completions');

      const sendOpenAiContent = async (
        contentBlocks: Array<Record<string, unknown>>
      ): Promise<{ ok: boolean; status: number; text: string; errorBody: string }> => {
        const res = await fetch(finalUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(65000),
          body: JSON.stringify({
            model: llmModel,
            max_tokens: outputBudget,
            temperature: 0.0,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: contentBlocks },
            ],
          }),
        });
        if (!res.ok) {
          const errorBody = await res.text().catch(() => '');
          return { ok: false, status: res.status, text: '', errorBody };
        }
        const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        return {
          ok: true,
          status: res.status,
          text: cleanAiTranscribedText(data.choices?.[0]?.message?.content || ''),
          errorBody: '',
        };
      };

      if (isImage) {
        const safeMime = normalizedMime === 'image/jpg' ? 'image/jpeg' : normalizedMime;
        const dataUrl = `data:${safeMime};base64,${fileBuffer.toString('base64')}`;
        const result = await sendOpenAiContent([
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
        ]);
        if (!result.ok) {
          if (result.status === 400 || result.status === 422) {
            throw new Error(
              `Das konfigurierte Modell (${llmModel}) unterstützt möglicherweise keine Bilderkennung (Vision): ${result.errorBody.slice(0, 160)}`
            );
          }
          throw new Error(`KI-API Fehler (${result.status}): ${result.errorBody.slice(0, 180)}`);
        }
        return {
          text: result.text,
          provider,
          model: llmModel,
          pagesProcessed: 1,
          method: 'image-vision',
        };
      }

      // PDF on OpenAI-compatible: try native `file` content block first (supports all PDF types incl. vector/JBIG2/CCITT)
      const safeFilename = (originalFilename || 'dokument.pdf').replace(/[^\w.\-]/g, '_');
      const pdfDataUrl = `data:application/pdf;base64,${fileBuffer.toString('base64')}`;
      const pdfResult = await sendOpenAiContent([
        { type: 'text', text: userPrompt },
        {
          type: 'file',
          file: {
            filename: safeFilename.toLowerCase().endsWith('.pdf') ? safeFilename : `${safeFilename}.pdf`,
            file_data: pdfDataUrl,
          },
        },
      ]);

      if (pdfResult.ok) {
        return {
          text: pdfResult.text,
          provider,
          model: llmModel,
          pagesProcessed: Math.max(1, pdfImages.length || 1),
          method: 'pdf-file',
        };
      }

      // If endpoint rejected `type: "file"` (400/422), retry using extracted raster page images (`image_url`)
      if ((pdfResult.status === 400 || pdfResult.status === 422) && pdfImages.length > 0) {
        const pageTexts: string[] = [];
        for (const pageImg of pdfImages) {
          const dataUrl = `data:${pageImg.mimeType};base64,${pageImg.buffer.toString('base64')}`;
          const pageRes = await sendOpenAiContent([
            {
              type: 'text',
              text: `${userPrompt} (Seite ${pageImg.pageNumber})`,
            },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
          ]);
          if (!pageRes.ok) {
            throw new Error(
              `Das konfigurierte Modell (${llmModel}) unterstützt weder PDF- noch Bilderkennung (HTTP ${pageRes.status}): ${pageRes.errorBody.slice(0, 160)}`
            );
          }
          if (pageRes.text) {
            pageTexts.push(pageRes.text);
          }
        }
        return {
          text: pageTexts.join('\n\n'),
          provider,
          model: llmModel,
          pagesProcessed: pdfImages.length,
          method: 'pdf-page-images',
        };
      }

      if (pdfResult.status === 400 || pdfResult.status === 422) {
        throw new Error(
          `Das konfigurierte Modell (${llmModel}) unterstützt keine direkte PDF-Verarbeitung: ${pdfResult.errorBody.slice(0, 160)}`
        );
      }
      throw new Error(`KI-API Fehler (${pdfResult.status}): ${pdfResult.errorBody.slice(0, 180)}`);
    }

    // Ollama Vision provider
    const baseUrlRaw = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
    if (!baseUrlRaw) {
      throw new Error('Ollama API ist nicht konfiguriert.');
    }
    const finalUrl = buildOllamaEndpoint(baseUrlRaw, 'api/chat');

    const sendOllamaImage = async (imgBase64: string, promptText: string): Promise<string> => {
      const res = await fetch(finalUrl, {
        method: 'POST',
        headers: buildOllamaHeaders(settings),
        signal: AbortSignal.timeout(90000),
        body: JSON.stringify({
          model: llmModel,
          stream: false,
          options: {
            num_ctx: limits.contextMaxTokens,
            num_predict: outputBudget,
            temperature: 0.0,
          },
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content: promptText,
              images: [imgBase64],
            },
          ],
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        if (res.status === 400 || res.status === 422) {
          throw new Error(
            `Das konfigurierte Ollama-Modell (${llmModel}) unterstützt keine Bilderkennung (Vision).`
          );
        }
        throw new Error(`Ollama API Fehler (${res.status}): ${body.slice(0, 180)}`);
      }
      const data = (await res.json()) as { message?: { content?: string }; response?: string };
      return cleanAiTranscribedText(data.message?.content || data.response || '');
    };

    if (isImage) {
      const text = await sendOllamaImage(fileBuffer.toString('base64'), userPrompt);
      return {
        text,
        provider,
        model: llmModel,
        pagesProcessed: 1,
        method: 'image-vision',
      };
    }

    // PDF on Ollama: OCR extracted page images sequentially (max 6 pages to keep local inference responsive)
    const ollamaPages = pdfImages.slice(0, 6);
    if (ollamaPages.length === 0) {
      throw new Error(
        'PDF enthält keine direkt extrahierbaren Rasterbilder für Ollama Vision (für native PDF-Erkennung wird ein OpenAI-kompatibles Modell mit PDF-Support benötigt).'
      );
    }

    const pageTexts: string[] = [];
    for (const pageImg of ollamaPages) {
      const text = await sendOllamaImage(
        pageImg.buffer.toString('base64'),
        `${userPrompt} (Seite ${pageImg.pageNumber})`
      );
      if (text) {
        pageTexts.push(text);
      }
    }
    return {
      text: pageTexts.join('\n\n'),
      provider,
      model: llmModel,
      pagesProcessed: ollamaPages.length,
      method: 'pdf-page-images',
    };
  });
}

export type TaxonomyCleanupKind = 'document_types' | 'tags' | 'correspondents';

export interface TaxonomyCleanupItemInput {
  id: number;
  name: string;
  usageCount: number;
}

export interface TaxonomyCleanupProposal {
  id: string;
  kind: TaxonomyCleanupKind;
  action: 'merge' | 'delete' | 'rename';
  sourceItems: TaxonomyCleanupItemInput[];
  targetName?: string;
  reason: string;
  source: 'ai' | 'rule';
}

export interface TaxonomyCleanupAnalysisResult {
  summary: string;
  proposals: TaxonomyCleanupProposal[];
  provider: AiProviderKind;
  model: string;
  ruleFallbackOnly?: boolean;
}

interface RawAiCleanupProposal {
  kind?: unknown;
  action?: unknown;
  sourceIds?: unknown;
  targetName?: unknown;
  reason?: unknown;
}

export async function analyzeTaxonomyCleanupWithAi(
  db: DbAdapter,
  input: {
    scopes: TaxonomyCleanupKind[];
    documentTypes: TaxonomyCleanupItemInput[];
    tags: TaxonomyCleanupItemInput[];
    correspondents: TaxonomyCleanupItemInput[];
    instructions?: string;
  }
): Promise<TaxonomyCleanupAnalysisResult> {
  const scopeSet = new Set<TaxonomyCleanupKind>(input.scopes);
  const itemMaps: Record<TaxonomyCleanupKind, Map<number, TaxonomyCleanupItemInput>> = {
    document_types: new Map(input.documentTypes.map((i) => [i.id, i])),
    tags: new Map(input.tags.map((i) => [i.id, i])),
    correspondents: new Map(input.correspondents.map((i) => [i.id, i])),
  };

  // 1. Always collect deterministic date-tag deletions when tags are in scope
  const ruleProposals: TaxonomyCleanupProposal[] = [];
  const ruleDeletedTagIds = new Set<number>();
  if (scopeSet.has('tags')) {
    for (const tag of input.tags) {
      if (isDateLikeTag(tag.name)) {
        ruleDeletedTagIds.add(tag.id);
        ruleProposals.push({
          id: `rule-delete-tags-${tag.id}`,
          kind: 'tags',
          action: 'delete',
          sourceItems: [tag],
          reason: 'Datumsangabe (Monat, Jahr, Datum oder Quartal) — gehört ins Dokumentdatum, nicht in die Schlagwörter.',
          source: 'rule',
        });
      }
    }
  }

  const hasAnyItems =
    (scopeSet.has('document_types') && input.documentTypes.length > 0) ||
    (scopeSet.has('tags') && input.tags.length > 0) ||
    (scopeSet.has('correspondents') && input.correspondents.length > 0);

  if (!hasAnyItems) {
    return {
      summary: 'In den ausgewählten Bereichen sind noch keine Einträge zum Aufräumen vorhanden.',
      proposals: [],
      provider: 'unconfigured',
      model: '',
    };
  }

  // Check AI runtime availability so we can fall back gracefully to rule-only date-tag cleanup if AI is unconfigured
  const runtimeStatus = await getAiRuntimeStatus(db);
  if (!runtimeStatus.enabled || runtimeStatus.llmProvider === 'unconfigured') {
    if (ruleProposals.length > 0) {
      return {
        summary: `KI ist aktuell nicht aktiviert/konfiguriert — per Regel wurden ${ruleProposals.length} Datums-Schlagwörter zum Entfernen erkannt.`,
        proposals: ruleProposals,
        provider: 'unconfigured',
        model: '',
        ruleFallbackOnly: true,
      };
    }
    throw new Error(
      'KI ist aktuell nicht konfiguriert oder deaktiviert. Bitte richten Sie unter System & Verwaltung → KI ein LLM-Modell ein.'
    );
  }

  const formatList = (list: TaxonomyCleanupItemInput[]) =>
    list
      .slice(0, 250)
      .map((i) => `- [ID ${i.id}] "${i.name}" (${i.usageCount} Dok.)`)
      .join('\n');

  const sections: string[] = [];
  if (scopeSet.has('document_types') && input.documentTypes.length > 0) {
    sections.push(`Dokumenttypen (kind: "document_types"):\n${formatList(input.documentTypes)}`);
  }
  if (scopeSet.has('tags') && input.tags.length > 0) {
    sections.push(`Schlagwörter (kind: "tags"):\n${formatList(input.tags)}`);
  }
  if (scopeSet.has('correspondents') && input.correspondents.length > 0) {
    sections.push(`Absender (kind: "correspondents"):\n${formatList(input.correspondents)}`);
  }

  const customInstructions = (input.instructions || '').trim().slice(0, 1000);

  const systemPrompt =
    'Du bist ein erfahrener Archivar für ein deutsches Dokumentenmanagement-System (DMS). Analysiere die vorhandenen Stammdaten (Dokumenttypen, Schlagwörter, Absender) und schlage präzise, sichere Aufräum-Aktionen vor. Antworte ausschließlich als gültiges JSON ohne Markdown.';

  const userPrompt = `Prüfe die folgenden Einträge und schlage sinnvolle Bereinigungen vor.

Ziele beim Aufräumen:
1. "merge": Synonyme, Doppelungen, Singular/Plural-Varianten oder sehr ähnliche Kategorien zusammenführen (z.B. "Lohnbescheinigung" + "Gehaltsbescheinigung" + "Gehaltsabrechnung" -> "Lohn/Gehalt"; oder "Stromrechnung" + "Stromabrechnung" -> "Stromrechnung"). Nutze dafür mindestens 2 sourceIds und einen klaren, kurzen deutschen Zielnamen ("targetName").
2. "delete": Ungeeignete Einträge entfernen — insbesondere Datumsangaben, Monate, Jahre, Quartale, Kalenderwochen in Schlagwörtern (z.B. "April 2023", "2024", "März 2022", "Q1 2024"), reine Nummern, OCR-Müll oder inhaltsleere Füllwörter ("Dokument", "Sonstiges", "Unbekannt").
3. "rename": Einzelne Einträge sauber umbenennen, wenn Tippfehler, komische Groß-/Kleinschreibung oder angehängte Jahreszahlen/Daten bereinigt werden sollten (z.B. "Steuer 2023" -> "Steuer", "versicherung" -> "Versicherung"). Wenn das Ziel bereits existiert, nutze stattdessen "merge" mit beiden IDs!
4. Jede ID darf höchstens in EINEM Vorschlag vorkommen. Erfinde KEINE IDs — nutze ausschließlich die unten angegebenen numerischen IDs.
5. Wenn Einträge bereits sauber und eindeutig sind, lasse sie unverändert.
${customInstructions ? `\nZusätzliche Anweisung des Benutzers (bevorzugt berücksichtigen):\n"""\n${customInstructions}\n"""\n` : ''}
Vorhandene Einträge:
${sections.join('\n\n')}

Antworte exakt in diesem JSON-Format:
{
  "summary": "Kurze deutsche Zusammenfassung (1-2 Sätze) der gefundenen Optimierungen",
  "proposals": [
    {
      "kind": "document_types" | "tags" | "correspondents",
      "action": "merge" | "delete" | "rename",
      "sourceIds": [number],
      "targetName": "Nur bei merge oder rename erforderlich",
      "reason": "Kurze, verständliche Begründung auf Deutsch"
    }
  ]
}`;

  const aiOutcome = await runWithProviderFailover(
    db,
    'llm',
    async ({ provider, settings, limits, llmModel }) => {
      const parsed =
        provider === 'ollama'
          ? await callOllamaJson<{ summary?: string; proposals?: RawAiCleanupProposal[] }>(
              settings,
              limits,
              systemPrompt,
              userPrompt,
              llmModel
            )
          : await callOpenAiCompatibleJson<{ summary?: string; proposals?: RawAiCleanupProposal[] }>(
              settings,
              limits,
              systemPrompt,
              userPrompt,
              llmModel
            );
      return { parsed, provider, model: llmModel };
    }
  );

  const usedKeys = new Set<string>();
  const validatedProposals: TaxonomyCleanupProposal[] = [];

  const rawList = Array.isArray(aiOutcome.parsed.proposals) ? aiOutcome.parsed.proposals : [];
  for (let i = 0; i < rawList.length; i++) {
    const raw = rawList[i];
    if (!raw || typeof raw !== 'object') continue;
    const kind = raw.kind;
    if (kind !== 'document_types' && kind !== 'tags' && kind !== 'correspondents') continue;
    if (!scopeSet.has(kind)) continue;

    const action = raw.action;
    if (action !== 'merge' && action !== 'delete' && action !== 'rename') continue;

    const map = itemMaps[kind];
    const rawIds = Array.isArray(raw.sourceIds) ? raw.sourceIds : [];
    const uniqueIds: number[] = [];
    for (const idVal of rawIds) {
      const num = Number(idVal);
      if (!Number.isInteger(num) || !map.has(num)) continue;
      if (uniqueIds.includes(num)) continue;
      const key = `${kind}:${num}`;
      if (usedKeys.has(key)) continue;
      uniqueIds.push(num);
    }

    if (uniqueIds.length === 0) continue;
    if (action === 'merge' && uniqueIds.length < 2) continue;
    if (action === 'rename' && uniqueIds.length !== 1) continue;

    const targetName =
      typeof raw.targetName === 'string' ? raw.targetName.trim().replace(/\s+/g, ' ').slice(0, 120) : '';

    if (action === 'merge' || action === 'rename') {
      if (!targetName) continue;
      if (kind === 'tags' && isDateLikeTag(targetName)) continue;
      if (
        action === 'rename' &&
        map.get(uniqueIds[0])?.name === targetName
      ) {
        continue;
      }
    }

    const sourceItems = uniqueIds
      .map((id) => map.get(id))
      .filter((x): x is TaxonomyCleanupItemInput => Boolean(x));
    if (sourceItems.length === 0) continue;

    for (const id of uniqueIds) {
      usedKeys.add(`${kind}:${id}`);
    }

    const reason =
      typeof raw.reason === 'string' && raw.reason.trim()
        ? raw.reason.trim().slice(0, 260)
        : action === 'merge'
          ? 'Ähnliche oder doppelte Einträge zusammenführen.'
          : action === 'delete'
            ? 'Ungeeigneter oder überflüssiger Eintrag.'
            : 'Bezeichnung vereinheitlichen.';

    validatedProposals.push({
      id: `ai-${action}-${kind}-${uniqueIds.join('-')}-${i}`,
      kind,
      action,
      sourceItems,
      ...(action === 'merge' || action === 'rename' ? { targetName } : {}),
      reason,
      source: 'ai',
    });
  }

  // Append any deterministic date-tag deletions that the AI missed
  for (const ruleProp of ruleProposals) {
    const tagId = ruleProp.sourceItems[0]?.id;
    if (tagId !== undefined && !usedKeys.has(`tags:${tagId}`)) {
      usedKeys.add(`tags:${tagId}`);
      validatedProposals.unshift(ruleProp);
    }
  }

  const summary =
    typeof aiOutcome.parsed.summary === 'string' && aiOutcome.parsed.summary.trim()
      ? aiOutcome.parsed.summary.trim().slice(0, 400)
      : validatedProposals.length > 0
        ? `${validatedProposals.length} Aufräum-Vorschläge gefunden.`
        : 'Alle geprüften Einträge wirken bereits sauber und einheitlich.';

  return {
    summary,
    proposals: validatedProposals,
    provider: aiOutcome.provider,
    model: aiOutcome.model,
  };
}

