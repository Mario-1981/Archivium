import type { DbAdapter } from '../db/adapter.ts';
import { assertSafeExternalUrl } from './security.ts';
import { resolveEffectiveAppSetting } from './systemVars.ts';

export type AiProviderKind = 'openai-compatible' | 'ollama' | 'unconfigured';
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
  llmModel: string;
  embeddingModel: string;
  openaiBaseUrlConfigured: boolean;
  openaiApiKeyConfigured: boolean;
  ollamaBaseUrlConfigured: boolean;
  ollamaApiKeyConfigured: boolean;
  autoVerifyOcr: boolean;
  autoCategorize: boolean;
  autoCalendarExtract: boolean;
  autoEmbed: boolean;
  contextMaxTokens: number;
  maxOutputTokens: number;
  embeddingMaxTokens: number;
  truncateStrategy: AiTruncateStrategy;
}

export interface AiConnectionTestResult {
  ok: true;
  provider: 'openai-compatible' | 'ollama';
  endpoint: string;
  latencyMs: number;
  models: string[];
}

export interface OcrVerificationResult {
  verifiedText: string;
  correctionsSummary: string;
  confidenceScore: number;
  issuesFound: string[];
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

export function resolveAiContextLimits(settings: Record<string, string>): AiContextLimits {
  const contextMaxTokens = parseBoundedInt(
    resolveEffectiveAppSetting('AI_CONTEXT_MAX_TOKENS', settings).value,
    8192,
    512,
    262144
  );
  const rawMaxOutput = parseBoundedInt(
    resolveEffectiveAppSetting('AI_MAX_OUTPUT_TOKENS', settings).value,
    2048,
    128,
    32768
  );
  // Ensure output budget never crowds out the input prompt window
  const maxOutputTokens = Math.min(rawMaxOutput, Math.max(128, Math.floor(contextMaxTokens * 0.5)));
  const embeddingMaxTokens = parseBoundedInt(
    resolveEffectiveAppSetting('AI_EMBEDDING_MAX_TOKENS', settings).value,
    2048,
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

function parseJsonResponse<T>(rawContent: string): T {
  const trimmed = rawContent.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as T;
  } catch {
    const firstBrace = unfenced.indexOf('{');
    const lastBrace = unfenced.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(unfenced.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error('KI-API hat kein gültiges JSON zurückgegeben.');
  }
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

function buildOllamaHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const key = (process.env.OLLAMA_API_KEY || '').trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export async function getAiRuntimeStatus(db: DbAdapter): Promise<AiRuntimeStatus> {
  const settings = await getSettingMap(db);
  const aiEnabledSetting = settings.ai_enabled !== 'false';

  const openAiBaseUrl = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
  const openAiLlmModel = resolveEffectiveAppSetting('OPENAI_LLM_MODEL', settings).value;
  const openAiEmbeddingModel = resolveEffectiveAppSetting('OPENAI_EMBEDDING_MODEL', settings).value;

  const ollamaBaseUrl = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
  const ollamaLlmModel = resolveEffectiveAppSetting('OLLAMA_LLM_MODEL', settings).value;
  const ollamaEmbeddingModel = resolveEffectiveAppSetting('OLLAMA_EMBEDDING_MODEL', settings).value;

  const openAiApiKeyConfigured = Boolean((process.env.OPENAI_API_KEY || '').trim());
  const ollamaApiKeyConfigured = Boolean((process.env.OLLAMA_API_KEY || '').trim());

  const hasOpenAi = Boolean(openAiBaseUrl && openAiApiKeyConfigured);
  const hasOllama = Boolean(ollamaBaseUrl);

  const prefer = settings.ai_prefer_provider || 'auto';
  let provider: AiProviderKind = 'unconfigured';

  if (prefer === 'ollama') {
    provider = hasOllama ? 'ollama' : 'unconfigured';
  } else if (prefer === 'openai-compatible') {
    provider = hasOpenAi ? 'openai-compatible' : 'unconfigured';
  } else {
    if (hasOpenAi) {
      provider = 'openai-compatible';
    } else if (hasOllama) {
      provider = 'ollama';
    }
  }

  const limits = resolveAiContextLimits(settings);

  return {
    enabled: aiEnabledSetting && provider !== 'unconfigured',
    provider,
    llmModel:
      provider === 'openai-compatible'
        ? openAiLlmModel
        : provider === 'ollama'
          ? ollamaLlmModel
          : '',
    embeddingModel:
      provider === 'openai-compatible'
        ? openAiEmbeddingModel
        : provider === 'ollama'
          ? ollamaEmbeddingModel
          : '',
    openaiBaseUrlConfigured: Boolean(openAiBaseUrl),
    openaiApiKeyConfigured: openAiApiKeyConfigured,
    ollamaBaseUrlConfigured: Boolean(ollamaBaseUrl),
    ollamaApiKeyConfigured,
    autoVerifyOcr: settings.ai_auto_verify_ocr !== 'false',
    autoCategorize: settings.ai_auto_categorize !== 'false',
    autoCalendarExtract: settings.ai_auto_calendar !== 'false',
    autoEmbed: settings.ai_auto_embed !== 'false',
    contextMaxTokens: limits.contextMaxTokens,
    maxOutputTokens: limits.maxOutputTokens,
    embeddingMaxTokens: limits.embeddingMaxTokens,
    truncateStrategy: limits.truncateStrategy,
  };
}

export async function testAiApiConnection(
  db: DbAdapter,
  targetProvider: 'openai-compatible' | 'ollama',
  overrideBaseUrl?: string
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
    const endpoint = buildOllamaEndpoint(baseUrlRaw, 'api/tags');
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: buildOllamaHeaders(),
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
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!baseUrlRaw) {
    throw new Error('Bitte zuerst eine OpenAI-kompatible Endpunkt-URL (OPENAI_API_BASE_URL) angeben.');
  }
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY ist nicht in den Server-Umgebungsvariablen hinterlegt.');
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

async function callOpenAiCompatibleJson<T>(
  db: DbAdapter,
  systemPrompt: string,
  userPrompt: string,
  model: string
): Promise<T> {
  const settings = await getSettingMap(db);
  const baseUrlRaw = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value;
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!baseUrlRaw || !apiKey) {
    throw new Error('OpenAI-kompatible API ist nicht vollständig konfiguriert (OPENAI_API_BASE_URL & OPENAI_API_KEY).');
  }
  const finalUrl = buildOpenAiEndpoint(baseUrlRaw, 'chat/completions');

  const limits = resolveAiContextLimits(settings);

  const res = await fetch(finalUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: limits.maxOutputTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`OpenAI-kompatible API Fehler (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('Leere Antwort vom OpenAI-kompatiblen Endpunkt.');
  }
  return parseJsonResponse<T>(content);
}

async function callOllamaJson<T>(
  db: DbAdapter,
  systemPrompt: string,
  userPrompt: string,
  model: string
): Promise<T> {
  const settings = await getSettingMap(db);
  const baseUrlRaw = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
  if (!baseUrlRaw) {
    throw new Error('Ollama API ist nicht konfiguriert (OLLAMA_API_BASE_URL).');
  }
  const finalUrl = buildOllamaEndpoint(baseUrlRaw, 'api/chat');
  const limits = resolveAiContextLimits(settings);

  const res = await fetch(finalUrl, {
    method: 'POST',
    headers: buildOllamaHeaders(),
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      options: {
        num_ctx: limits.contextMaxTokens,
        num_predict: limits.maxOutputTokens,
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
  const data = (await res.json()) as { message?: { content?: string }; response?: string };
  const content = data.message?.content || data.response;
  if (!content) {
    throw new Error('Leere Antwort vom Ollama-Endpunkt.');
  }
  return parseJsonResponse<T>(content);
}

async function callActiveLlmJson<T>(
  db: DbAdapter,
  systemPrompt: string,
  userPrompt: string
): Promise<T> {
  const status = await getAiRuntimeStatus(db);
  if (!status.enabled || status.provider === 'unconfigured') {
    throw new Error(
      'KI ist deaktiviert oder nicht eingerichtet. Bitte konfigurieren Sie zuerst eine OpenAI-kompatible API oder Ollama API unter Sicherheit & System.'
    );
  }
  if (status.provider === 'ollama') {
    return callOllamaJson<T>(db, systemPrompt, userPrompt, status.llmModel);
  }
  return callOpenAiCompatibleJson<T>(db, systemPrompt, userPrompt, status.llmModel);
}

export async function verifyOcrWithAi(
  db: DbAdapter,
  rawOcrText: string,
  title: string
): Promise<OcrVerificationResult> {
  const settings = await getSettingMap(db);
  const limits = resolveAiContextLimits(settings);
  const trimmed = truncateDocumentText(rawOcrText, limits.maxInputChars, limits.truncateStrategy);
  const prompt = `Prüfe und korrigiere das folgende OCR-Ergebnis eines deutschsprachigen Dokuments (Titel: "${title}").
Korrigiere typische OCR-Fehler (z.B. verwechselte Zeichen wie 0/O, 1/l, defekte Umlaute, falsche Zeilenumbrüche, getrennte Wörter), ohne inhaltliche Fakten, Zahlen oder Datumsangaben zu erfinden.

OCR-Rohtext:
"""
${trimmed}
"""`;

  const parsed = await callActiveLlmJson<Partial<OcrVerificationResult>>(
    db,
    'Du bist ein präziser OCR-Prüfungsassistent für eine Dokumentenverwaltung. Antworte ausschließlich als JSON mit Feldern: verifiedText (string), correctionsSummary (string auf Deutsch), confidenceScore (0-100 integer), issuesFound (string[]).',
    prompt
  );

  return {
    verifiedText: parsed.verifiedText || rawOcrText,
    correctionsSummary: parsed.correctionsSummary || 'OCR-Text erfolgreich geprüft.',
    confidenceScore: Math.max(0, Math.min(100, Number(parsed.confidenceScore) || 92)),
    issuesFound: Array.isArray(parsed.issuesFound) ? parsed.issuesFound : [],
  };
}

export async function categorizeDocumentWithAi(
  db: DbAdapter,
  text: string,
  filename: string,
  existingCorrespondents: string[],
  existingTypes: string[],
  existingTags: string[]
): Promise<CategorizationResult> {
  const settings = await getSettingMap(db);
  const limits = resolveAiContextLimits(settings);
  const trimmed = truncateDocumentText(text, limits.maxInputChars, limits.truncateStrategy);
  const prompt = `Analysiere dieses Dokument (Dateiname: "${filename}") und kategorisiere es für ein Paperless-Archiv.
Bevorzuge nach Möglichkeit bestehende Einträge, lege aber bei Bedarf präzise neue deutsche Bezeichnungen an.

Bestehende Korrespondenten: ${existingCorrespondents.join(', ') || 'Keine'}
Bestehende Dokumenttypen: ${existingTypes.join(', ') || 'Rechnung, Vertrag, Behörde, Versicherung, Steuer, Korrespondenz'}
Bestehende Schlagwörter: ${existingTags.join(', ') || 'Keine'}

Dokumentinhalt:
"""
${trimmed}
"""`;

  const parsed = await callActiveLlmJson<Partial<CategorizationResult>>(
    db,
    'Du bist ein Dokumenten-Klassifikationssystem. Antworte ausschließlich als JSON: { "suggestedTitle": string, "correspondent": string, "documentType": string, "tags": string[], "documentDate": "YYYY-MM-DD" | null, "summary": string }.',
    prompt
  );

  const dateValid =
    parsed.documentDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.documentDate) ? parsed.documentDate : null;

  return {
    suggestedTitle: parsed.suggestedTitle || filename,
    correspondent: parsed.correspondent || 'Unbekannt',
    documentType: parsed.documentType || 'Korrespondenz',
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 5) : [],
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
  const settings = await getSettingMap(db);
  const limits = resolveAiContextLimits(settings);
  const trimmed = truncateDocumentText(text, limits.maxInputChars, limits.truncateStrategy);
  const today = new Date().toISOString().slice(0, 10);
  const categoryList =
    existingCategories.length > 0
      ? existingCategories
      : ['Zahlungsfrist', 'Termin', 'Kündigungsfrist', 'Behördenfrist', 'Wiedervorlage'];
  const prompt = `Extrahiere alle konkreten Termine, Zahlungsfristen, Kündigungsfristen, Wiedervorlagen oder Deadlines aus diesem Dokument ("${documentTitle}").
Heutiges Datum zur Orientierung: ${today}.
Bevorzugte Kalender-Kategorien: ${categoryList.join(', ')}.
Extrahiere NUR Termine, die eindeutig im Text genannt sind (mit Datum YYYY-MM-DD). Wenn kein Termin vorkommt, gib ein leeres Array zurück.

Dokumentinhalt:
"""
${trimmed}
"""`;

  const res = await callActiveLlmJson<{ events?: ExtractedCalendarEvent[] }>(
    db,
    'Antworte ausschließlich als JSON: { "events": [{ "title": string, "eventDate": "YYYY-MM-DD", "eventTime": "HH:MM" | null, "category": string, "description": string, "reminderDays": number }] }.',
    prompt
  );

  return (Array.isArray(res.events) ? res.events : []).filter(
    (e) => e && typeof e.eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.eventDate)
  );
}

export async function generateEmbeddingWithAi(db: DbAdapter, text: string): Promise<number[]> {
  const status = await getAiRuntimeStatus(db);
  if (!status.enabled || status.provider === 'unconfigured') {
    throw new Error(
      'KI ist deaktiviert oder nicht eingerichtet. Bitte konfigurieren Sie zuerst eine OpenAI-kompatible API oder Ollama API.'
    );
  }

  const settings = await getSettingMap(db);
  const limits = resolveAiContextLimits(settings);
  const input = truncateDocumentText(text, limits.maxEmbeddingChars, limits.truncateStrategy).trim();
  if (!input) return [];

  if (status.provider === 'ollama') {
    const baseUrlRaw = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value;
    if (!baseUrlRaw) {
      throw new Error('Ollama API ist nicht konfiguriert (OLLAMA_API_BASE_URL).');
    }

    // Modern Ollama (>=0.3) uses POST /api/embed; fallback to legacy POST /api/embeddings on 404
    const embedUrl = buildOllamaEndpoint(baseUrlRaw, 'api/embed');
    const res = await fetch(embedUrl, {
      method: 'POST',
      headers: buildOllamaHeaders(),
      body: JSON.stringify({
        model: status.embeddingModel,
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
        headers: buildOllamaHeaders(),
        body: JSON.stringify({
          model: status.embeddingModel,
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
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  const finalUrl = buildOpenAiEndpoint(baseUrlRaw, 'embeddings');

  const res = await fetch(finalUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: status.embeddingModel,
      input,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Embedding API Fehler (${res.status}): ${body.slice(0, 180)}`);
  }
  const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
  return data.data?.[0]?.embedding || [];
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
  const settings = await getSettingMap(db);
  const limits = resolveAiContextLimits(settings);
  const perDocBudget = Math.max(
    300,
    Math.floor((limits.maxInputChars - Math.min(800, query.length + 250)) / Math.max(1, documents.length))
  );

  const contextBlock = documents
    .map(
      (d) =>
        `[${d.asn} — ${d.title} | Absender: ${d.correspondent || 'Unbekannt'} | Datum: ${d.documentDate || 'Unbekannt'}]\n${truncateDocumentText(d.excerpt, perDocBudget, limits.truncateStrategy)}`
    )
    .join('\n\n---\n\n');

  const prompt = `Beantworte die folgende Suchanfrage ausschließlich anhand der bereitgestellten Archiv-Dokumente. Zitiere relevante Dokumente anhand ihrer Archivnummer (z.B. ASN-0001). Antworte kompakt und sachlich auf Deutsch.

Anfrage: ${query}

Relevante Dokumente:
${contextBlock}`;

  const res = await callActiveLlmJson<{ answer?: string }>(
    db,
    'Du bist die semantische Such-Engine eines Dokumentenarchivs. Antworte ausschließlich als JSON: { "answer": string }. Nenne immer die genaue Archivnummer der Quelle.',
    prompt
  );
  return (res.answer || '').trim();
}
