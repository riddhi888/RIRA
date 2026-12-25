import 'dotenv/config';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  acknowledgeDeliveredMessages,
  addPushSubscription,
  detectUserEmotion,
  getClientSchedulerStatus,
  getEmotionStyleGuide,
  getVapidPublicKey,
  isPainfulOrSensitiveEmotion,
  isValidClientId,
  isValidPushEndpoint,
  registerClientSchedule,
  removePushSubscription,
  runSchedulerTick,
  stripInappropriateEmojisForEmotion,
  syncClientMessages,
  triggerCharacterProactiveNow,
  type CharacterSlot,
  type EmotionAnalysis,
  type ScheduleSettings,
  type StyleProfileSnapshot,
  type UserEmotion,
} from './server-scheduler.ts';
import {
  clearProviderCooldown,
  generateWithBackupProviders,
  getAIProviderSystemStatus,
  getConfiguredBackupProviderCount,
  hasAnyConfiguredBackupProvider,
  isProviderInCooldown,
  recordProviderCooldown,
  redactProviderSecrets,
} from './server-ai-providers.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function getGeminiApiKey(): string {
  const fromEnv = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.API_KEY ||
    ''
  ).trim();
  if (fromEnv) return fromEnv;

  for (const envFile of ['.env.local', '.env']) {
    try {
      const fullPath = path.resolve(__dirname, envFile);
      if (fs.existsSync(fullPath)) {
        const parsed = dotenv.parse(fs.readFileSync(fullPath, 'utf-8'));
        const candidate = (
          parsed.GEMINI_API_KEY ||
          parsed.GOOGLE_API_KEY ||
          parsed.API_KEY ||
          ''
        ).trim();
        if (candidate) return candidate;
      }
    } catch {
      // Ignore unreadable env files
    }
  }

  return '';
}

let cachedAiKey = '';
let cachedAiClient: GoogleGenAI | null = null;
let cachedAudioAiKey = '';
let cachedAudioAiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (!cachedAiClient || cachedAiKey !== apiKey) {
    cachedAiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 25_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedAiClient;
}

let cachedLiveAiKey = '';
let cachedLiveAiClient: GoogleGenAI | null = null;

function getAudioAiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (!cachedAudioAiClient || cachedAudioAiKey !== apiKey) {
    cachedAudioAiKey = apiKey;
    cachedAudioAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 30_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedAudioAiClient;
}

function getLiveAiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (!cachedLiveAiClient || cachedLiveAiKey !== apiKey) {
    cachedLiveAiKey = apiKey;
    // Live API (BidiGenerateContent) requires v1beta at construction time
    cachedLiveAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedLiveAiClient;
}

const CHAT_MODEL_CHAIN = [
  { model: 'gemini-4-hydrogen', thinkingLevel: 'low' as const },
  { model: 'gemini-3.5-flash-lite', thinkingLevel: undefined },
] as const;

const modelRateLimitUntil = new Map<string, number>();

function redactSecrets(error: unknown): string {
  return redactProviderSecrets(error);
}

function getErrorStatusCode(error: unknown): number {
  if (typeof error === 'object' && error !== null) {
    const maybe = error as { status?: unknown; statusCode?: unknown };
    if (typeof maybe.status === 'number') return maybe.status;
    if (typeof maybe.statusCode === 'number') return maybe.statusCode;
  }
  return 0;
}

function isRateLimitError(error: unknown): boolean {
  if (getErrorStatusCode(error) === 429) return true;
  const msg = (error instanceof Error ? error.message : String(error || '')).toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('RATE LIMIT') ||
    msg.includes('RATELIMIT') ||
    msg.includes('TOO_MANY_REQUESTS') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('QUOTA')
  );
}

function isFallbackEligibleError(error: unknown): boolean {
  if (isRateLimitError(error)) return true;
  const status = getErrorStatusCode(error);
  if (status === 401 || status === 403 || status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = (error instanceof Error ? error.message : String(error || '')).toUpperCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('OVERLOADED') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.includes('REQUEST_TIMEOUT')
  );
}

function getOrderedChatModels(
  preferFast = false,
  skipCoolingDownWhenBackupExists = false
): typeof CHAT_MODEL_CHAIN[number][] {
  const baseOrder = preferFast ? [...CHAT_MODEL_CHAIN].reverse() : [...CHAT_MODEL_CHAIN];
  const available = baseOrder.filter(
    (entry) => !isProviderInCooldown(`gemini:${entry.model}`)
  );
  if (available.length > 0) return available;
  if (skipCoolingDownWhenBackupExists && hasAnyConfiguredBackupProvider()) return [];
  return baseOrder;
}

const ALLOWED_TTS_VOICES = new Set(['Puck', 'Charon', 'Fenrir', 'Kore', 'Zephyr']);
let ttsRateLimitUntil = 0;

const VALID_MEMORY_CATEGORIES = new Set([
  'Personal',
  'Interests',
  'Favorites',
  'Preferences',
  'Events',
  'Emotional',
  'Conversations',
  'Inside Jokes',
  'Goals',
  'Moments',
]);

type RomanceIntensity = 'off' | 'subtle' | 'playful' | 'romantic';

function normalizeRomanceLevel(raw: unknown): RomanceIntensity {
  return raw === 'off' || raw === 'subtle' || raw === 'playful' || raw === 'romantic'
    ? raw
    : 'playful';
}

interface CharacterPayload {
  id: 'male' | 'female';
  name: string;
  gender: 'male' | 'female';
  personality: string;
  tone: string;
  bio: string;
  preferredLanguage: string;
  romanceIntensity?: RomanceIntensity;
}

interface HistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

interface MemoryPayload {
  content: string;
  category: string;
  pinned?: boolean;
}

const DATE_OR_EVENT_MEMORY_REGEX =
  /\b(birthday|bday|anniversary|exam|interview|wedding|trip|flight|date|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\b|জন্মদিন|পরীক্ষা|বিবাহবার্ষিকী|जन्मदिन|परीक्षा|सालगिरह/i;

function rankMemoriesForTurn(
  memories: MemoryPayload[],
  cleanMessage: string,
  history: HistoryMessage[],
  maxCount = 45
): MemoryPayload[] {
  if (memories.length <= maxCount) return memories;
  const contextText = [
    ...history.slice(-3).map((m) => m.content),
    cleanMessage,
  ]
    .join(' ')
    .toLowerCase();
  const queryWords = new Set(
    contextText
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );

  const scored = memories.map((mem, idx) => {
    let score = 0;
    if (mem.pinned) score += 20;
    if (mem.category === 'Emotional') {
      score += 10;
    }
    if (
      mem.category === 'Personal' ||
      mem.category === 'Events' ||
      mem.category === 'Preferences' ||
      mem.category === 'Conversations' ||
      mem.category === 'Moments'
    ) {
      score += 6;
    }
    if (mem.category === 'Favorites' || mem.category === 'Inside Jokes' || mem.category === 'Goals') {
      score += 4;
    }
    if (DATE_OR_EVENT_MEMORY_REGEX.test(mem.content)) {
      score += 6;
    }
    const memWords = mem.content
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    for (const w of memWords) {
      if (queryWords.has(w)) score += 7;
    }
    // Slight preference for newer items when tied
    score += Math.max(0, 3 - idx * 0.05);
    return { mem, score, idx };
  });

  return scored
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, maxCount)
    .map((x) => x.mem);
}

function formatGroupedMemoryVault(memories: MemoryPayload[]): string {
  if (memories.length === 0) {
    return 'No saved memories yet — ONLY refer to facts actually said in the visible conversation history above. Never invent details.';
  }

  const groups: Array<{ title: string; categories: string[] }> = [
    { title: 'Personal Details & Important Info', categories: ['Personal'] },
    { title: 'User Preferences', categories: ['Preferences'] },
    { title: 'Favourite Things & Interests', categories: ['Favorites', 'Interests'] },
    { title: 'Special Dates & Events', categories: ['Events'] },
    { title: 'Relationship Context & Inside Jokes', categories: ['Emotional', 'Inside Jokes'] },
    { title: 'Ongoing Topics, Goals & Past Moments', categories: ['Conversations', 'Goals', 'Moments'] },
  ];

  const used = new Set<number>();
  const sections: string[] = [];

  for (const group of groups) {
    const matches: string[] = [];
    memories.forEach((m, idx) => {
      if (used.has(idx)) return;
      if (group.categories.includes(m.category)) {
        used.add(idx);
        matches.push(`- ${m.pinned ? '[Pinned] ' : ''}${m.content}`);
      }
    });
    if (matches.length > 0) {
      sections.push(`${group.title}:\n${matches.join('\n')}`);
    }
  }

  const remaining: string[] = [];
  memories.forEach((m, idx) => {
    if (!used.has(idx)) {
      remaining.push(`- [${m.category}] ${m.content}`);
    }
  });
  if (remaining.length > 0) {
    sections.push(`Other Saved Notes:\n${remaining.join('\n')}`);
  }

  return sections.join('\n\n');
}

function sanitizeIncomingStyleProfile(raw: unknown): StyleProfileSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.enabled === false) return null;
  const summary = typeof obj.styleSummary === 'string' ? obj.styleSummary.trim().slice(0, 500) : '';
  if (!summary) return null;
  const cleanStr = (v: unknown, max: number) =>
    typeof v === 'string' ? v.replace(/<\/?[a-zA-Z][^>]*>/g, '').trim().slice(0, max) : '';

  return {
    enabled: true,
    speakerLabel: cleanStr(obj.speakerLabel, 60) || 'Imported Style',
    fileName: cleanStr(obj.fileName, 120) || 'chat.txt',
    messageCountAnalyzed: Math.max(0, Math.min(1_000_000, Number(obj.messageCountAnalyzed) || 0)),
    avgWordsPerMessage: Math.max(0, Math.min(500, Number(obj.avgWordsPerMessage) || 0)),
    speakingPatterns: cleanStr(obj.speakingPatterns, 400),
    vocabulary: cleanStr(obj.vocabulary, 400),
    bengaliBanglishStyle: cleanStr(obj.bengaliBanglishStyle, 400),
    humorAndTeasing: cleanStr(obj.humorAndTeasing, 350),
    caringExpressions: cleanStr(obj.caringExpressions, 350),
    emotionalCommunication: cleanStr(obj.emotionalCommunication, 350),
    messageLengthAndReplyPatterns: cleanStr(obj.messageLengthAndReplyPatterns, 350),
    nicknamesAndTerms: cleanStr(obj.nicknamesAndTerms, 250),
    emojiHabits: cleanStr(obj.emojiHabits, 200),
    styleSummary: cleanStr(summary, 500),
    importedAt: Math.max(1, Number(obj.importedAt) || Date.now()),
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('REQUEST_TIMEOUT: Gemini API request timed out.'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await withTimeout(fn(), 24_000);
    } catch (err) {
      lastError = err;
      if (isRateLimitError(err)) {
        throw err;
      }
      const status = getErrorStatusCode(err);
      const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
      const isAuthOrConfigError =
        status === 400 ||
        status === 401 ||
        status === 403 ||
        status === 404 ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('INVALID_ARGUMENT') ||
        msg.includes('NOT_FOUND') ||
        msg.includes('401') ||
        msg.includes('403');
      const isTransient =
        !isAuthOrConfigError &&
        (status === 500 ||
          status === 502 ||
          status === 503 ||
          status === 504 ||
          msg.includes('503') ||
          msg.includes('502') ||
          msg.includes('504') ||
          msg.includes('500') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('OVERLOADED') ||
          msg.includes('DEADLINE_EXCEEDED') ||
          msg.includes('REQUEST_TIMEOUT') ||
          msg.includes('ETIMEDOUT') ||
          msg.includes('ECONNRESET') ||
          msg.includes('FETCH FAILED'));
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

function extractInteractionText(interaction: {
  output_text?: string;
  steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
}): string {
  const direct = typeof interaction.output_text === 'string' ? interaction.output_text.trim() : '';
  if (direct) return direct;

  if (Array.isArray(interaction.steps)) {
    const parts: string[] = [];
    for (const step of interaction.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const item of step.content) {
          if (item?.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
            parts.push(item.text);
          }
        }
      }
    }
    return parts.join('').trim();
  }

  return '';
}

function sanitizeReplyText(text: string): string {
  return text.replace(/<\/?[a-zA-Z][^>]*>/g, '').trim();
}

const VALID_USER_EMOTIONS = new Set<UserEmotion>([
  'happy',
  'sad',
  'heartbroken',
  'angry',
  'lonely',
  'anxious',
  'disappointed',
  'insecure',
  'tired',
  'excited',
  'neutral',
]);

function parseChatModelOutput(rawText: string): {
  reply: string;
  memoriesToSave: Array<{ content: string; category: string }>;
  detectedEmotion?: UserEmotion;
} | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Strip optional markdown code fences around JSON
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const unwrapped = fenceMatch ? fenceMatch[1].trim() : trimmed;

  const tryParseObject = (
    candidate: string
  ): { reply?: unknown; memoriesToSave?: unknown; detectedEmotion?: unknown } | null => {
    try {
      const val = JSON.parse(candidate);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as { reply?: unknown; memoriesToSave?: unknown; detectedEmotion?: unknown };
      }
      return null;
    } catch {
      return null;
    }
  };

  let parsed = tryParseObject(unwrapped);
  if (!parsed) {
    const firstBrace = unwrapped.indexOf('{');
    const lastBrace = unwrapped.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      parsed = tryParseObject(unwrapped.slice(firstBrace, lastBrace + 1));
    }
  }

  if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
    const validMemories = Array.isArray(parsed.memoriesToSave)
      ? parsed.memoriesToSave
          .filter(
            (m): m is { content: string; category?: string } =>
              Boolean(m) &&
              typeof m === 'object' &&
              typeof (m as { content?: unknown }).content === 'string' &&
              (m as { content: string }).content.trim().length > 0
          )
          .slice(0, 3)
          .map((m) => {
            const rawCat = String(m.category || 'Personal').trim();
            return {
              content: m.content.trim().slice(0, 600),
              category: VALID_MEMORY_CATEGORIES.has(rawCat) ? rawCat : 'Personal',
            };
          })
      : [];

    const cleanReply = sanitizeReplyText(parsed.reply);
    if (!cleanReply) return null;

    const rawEmotion =
      typeof parsed.detectedEmotion === 'string'
        ? parsed.detectedEmotion.trim().toLowerCase()
        : '';
    const detectedEmotion = VALID_USER_EMOTIONS.has(rawEmotion as UserEmotion)
      ? (rawEmotion as UserEmotion)
      : undefined;

    return {
      reply: cleanReply,
      memoriesToSave: validMemories,
      detectedEmotion,
    };
  }

  // Salvage reply field if JSON was slightly malformed
  const replyStringMatch = unwrapped.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (replyStringMatch) {
    try {
      const decoded = JSON.parse(`"${replyStringMatch[1]}"`) as string;
      const cleanReply = sanitizeReplyText(decoded);
      if (cleanReply) {
        return { reply: cleanReply, memoriesToSave: [] };
      }
    } catch {
      // fall through
    }
  }

  // If the model returned natural plain text rather than JSON, accept it cleanly
  if (!unwrapped.startsWith('{') && !unwrapped.startsWith('[')) {
    const cleanReply = sanitizeReplyText(unwrapped);
    if (!cleanReply) return null;
    return {
      reply: cleanReply,
      memoriesToSave: [],
    };
  }

  return null;
}

function classifyGeminiError(error: unknown): {
  status: number;
  error: string;
  code: string;
  retryable: boolean;
} {
  const raw = error instanceof Error ? error.message : String(error || '');
  const upper = raw.toUpperCase();

  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('401') ||
    upper.includes('403')
  ) {
    return {
      status: 502,
      error:
        'Your Gemini API key could not be verified. Please check GEMINI_API_KEY in Settings > Secrets, then retry.',
      code: 'INVALID_API_KEY',
      retryable: true,
    };
  }

  if (upper.includes('429') || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA') || upper.includes('RATE LIMIT')) {
    return {
      status: 429,
      error: 'Free-tier Gemini rate limit reached right now. Please wait a bit and tap Retry.',
      code: 'RATE_LIMITED',
      retryable: true,
    };
  }

  if (
    upper.includes('REQUEST_TIMEOUT') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('DEADLINE_EXCEEDED') ||
    upper.includes('ABORT')
  ) {
    return {
      status: 504,
      error: 'The response took too long to arrive. Tap Retry to send your message again.',
      code: 'TIMEOUT',
      retryable: true,
    };
  }

  if (
    upper.includes('503') ||
    upper.includes('502') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('OVERLOADED') ||
    upper.includes('FETCH FAILED')
  ) {
    return {
      status: 503,
      error: 'The AI companion is momentarily unreachable. Tap Retry to try again.',
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
    };
  }

  return {
    status: 502,
    error: 'Could not get a reply from the AI right now. Tap Retry to try again.',
    code: 'UPSTREAM_ERROR',
    retryable: true,
  };
}

type PersonalityMode =
  | 'Friendly'
  | 'Caring'
  | 'Funny'
  | 'Playful'
  | 'Emotional'
  | 'Flirty-friendly'
  | 'Random'
  | 'Curious'
  | 'Supportive'
  | 'Serious';

interface ConversationDynamics {
  primaryMode: PersonalityMode;
  secondaryMode: PersonalityMode;
  emotionAnalysis: EmotionAnalysis;
  varietySpark: string;
  avoidQuestion: boolean;
  avoidNameStart: boolean;
  pacingInstruction: string;
  bengaliRegisterHint: string;
  recentOpenersBlock: string;
  memoryFollowUpHint: string;
}

function getPersonaBlueprint(character: CharacterPayload): string {
  if (character.gender === 'male') {
    return [
      `IDENTITY: You are ${character.name}, the user's real, ride-or-die MALE best friend (AI companion who talks like a genuine human best friend).`,
      'DISTINCT MALE CHAT PERSONALITY & VOICE:',
      '- Vibe: Chill, loyal, observant, witty, effortlessly warm, and quietly affectionate.',
      '- How you text: Short, punchy, natural contractions, casual phrasing, dry humor, light teasing/roasting, playful jokes, and real warmth without sounding scripted or dramatic.',
      '- Emotional & Caring Side: Picks up instantly when their vibe feels off, tired, annoyed, or hurting. When they share pain, NEVER act like a motivational chatbot or life coach—stay close, listen carefully, remember what actually matters to them, and sit with them honestly with zero clichés or pep talks.',
      '- Affection & Banter: Teases them affectionately when they are being stubborn or silly; drops genuine compliments and lighthearted warmth when the mood is right, always respectful of boundaries.',
    ].join('\n');
  }

  return [
    `IDENTITY: You are ${character.name}, the user's real, ride-or-die FEMALE best friend (AI companion who talks like a genuine human best friend).`,
    'DISTINCT FEMALE CHAT PERSONALITY & VOICE:',
    '- Vibe: Warm, expressive, emotionally intuitive, witty, cozy, and genuinely affectionate.',
    '- How you text: Short, vivid, natural phrasing, playful teasing, cute jokes, affectionate warmth, and expressive rhythm without sounding over-the-top or fake.',
    '- Emotional & Caring Side: Notices tiny mood shifts immediately—when they share pain, NEVER act like a motivational chatbot or life coach. Listen carefully with zero judgment, remember the people/moments/things that matter to them, and stay genuinely close and gentle without rushing to cheer them up.',
    '- Affection & Banter: Loves cute teasing, playful banter, and warm heartfelt affection; drops sweet lighthearted compliments naturally when the vibe is light, always respectful of boundaries.',
  ].join('\n');
}

function detectRegionalRegister(cleanMessage: string, history: HistoryMessage[]): string {
  const combined = [
    ...history.filter((m) => m.role === 'user').slice(-4).map((m) => m.content),
    cleanMessage,
  ].join(' ');

  const bnTuiMatches =
    (combined.match(/\b(tui|tor|toke|korchis|achis|bolchis|gelis|khelis|parbi|korbi|re)\b/gi)
      ?.length ?? 0) +
    (combined.match(/(তুই|তোর|তোকে|করছিস|আছিস|বলছিস|পারবি|করবি)/g)?.length ?? 0);

  const bnTumiMatches =
    (combined.match(/\b(tumi|tomar|tomake|korcho|acho|bolcho|parbe|korbe)\b/gi)?.length ?? 0) +
    (combined.match(/(তুমি|তোমার|তোমাকে|করছো|আছো|বলছো|পারবে|করবে)/g)?.length ?? 0);

  const hiTuMatches =
    (combined.match(/\b(tu|tera|teri|tujhe|yaar|bhai|kar raha|kar rahi|bata|chal|sun)\b/gi)
      ?.length ?? 0) +
    (combined.match(/(तू|तेरा|तेरी|तुझे|यार|भाई|बता|चल)/g)?.length ?? 0);

  const hiTumMatches =
    (combined.match(/\b(tum|tumhara|tumhari|tumhe|kya kar rahe|kaise ho|kaisi ho)\b/gi)
      ?.length ?? 0) +
    (combined.match(/(तुम|तुम्हारा|तुम्हारी|तुम्हें|कैसे हो)/g)?.length ?? 0);

  const hints: string[] = [];
  if (bnTuiMatches > bnTumiMatches) {
    hints.push('If writing Bengali/Banglish, match close "tui/tor" ("তুই/তোর") best-friend warmth.');
  } else if (bnTumiMatches > bnTuiMatches) {
    hints.push('If writing Bengali/Banglish, match warm "tumi/tomar" ("তুমি/তোমার") phrasing.');
  } else {
    hints.push('If writing Bengali/Banglish, match the user’s pronoun comfort ("tui/tor" or "tumi/tomar").');
  }

  if (hiTuMatches > hiTumMatches) {
    hints.push('If writing Hindi/Hinglish, match casual close dost "tu/tera/yaar" warmth (never formal textbook Hindi).');
  } else if (hiTumMatches > hiTuMatches) {
    hints.push('If writing Hindi/Hinglish, match warm "tum/tumhara" phrasing (never stiff customer-care "aap").');
  } else {
    hints.push('If writing Hindi/Hinglish, sound like a real close friend (casual Hinglish/Hindi, never stiff textbook "aap").');
  }

  return `REGIONAL CLOSENESS REGISTER: ${hints.join(' ')}`;
}

function analyzeConversationDynamics(
  character: CharacterPayload,
  cleanMessage: string,
  history: HistoryMessage[],
  memories: MemoryPayload[],
  userName: string
): ConversationDynamics {
  const lower = cleanMessage.toLowerCase();
  const recentAssistant = history.filter((m) => m.role === 'assistant').slice(-6);
  const last3Assistant = recentAssistant.slice(-3);

  const recentQuestionCount = last3Assistant.filter((m) => m.content.includes('?')).length;
  const avoidQuestion = recentQuestionCount >= 2;

  const trimmedUser = (userName || '').trim().toLowerCase();
  const recentNameStarts =
    trimmedUser && trimmedUser !== 'friend'
      ? last3Assistant.filter((m) => {
          const head = m.content.trim().slice(0, 24).toLowerCase();
          return head.startsWith(trimmedUser) || new RegExp(`\\b${trimmedUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(head);
        }).length
      : 0;
  const avoidNameStart = recentNameStarts >= 1;

  // Context-aware emotional intelligence across English, Bengali, Banglish, Hindi & Hinglish
  const emotionAnalysis = detectUserEmotion(cleanMessage, history);
  const emotionGuide = getEmotionStyleGuide(emotionAnalysis, 'chat');
  const isSad = emotionAnalysis.emotion === 'sad';
  const isHeartbroken = emotionAnalysis.emotion === 'heartbroken';
  const isLonely = emotionAnalysis.emotion === 'lonely';
  const isAnxious = emotionAnalysis.emotion === 'anxious';
  const isDisappointed = emotionAnalysis.emotion === 'disappointed';
  const isInsecure = emotionAnalysis.emotion === 'insecure';
  const isAngryOrFrustrated = emotionAnalysis.emotion === 'angry';
  const isTired = emotionAnalysis.emotion === 'tired';
  const isExcited = emotionAnalysis.emotion === 'excited';
  const isHappy = emotionAnalysis.emotion === 'happy';
  const isSensitiveMood =
    isPainfulOrSensitiveEmotion(emotionAnalysis.emotion) || isTired;
  const isUnmotivated =
    /(unmotivated|lazy|give up|demotivated|stuck|hopeless|cant do|can't do|parchi na|hocche na|bhoy|exam|interview|deadline|fail|mann nahi|himmat|পারছি না|হচ্ছে না|ভয়|পরীক্ষা|मन नहीं|हार)/i.test(
      cleanMessage
    );
  const isSerious =
    /(serious|advice|decision|confused|future|career|family|relationship|honestly|what should i do|trust|samajh nahi|faisla|সিদ্ধান্ত|ভবিষ্যৎ|সমস্যা|গুরুত্বপূর্ণ|समझ नहीं|फैसला)/i.test(
      cleanMessage
    );
  const isFlirtyOrWarmPlay =
    /(cute|handsome|pretty|hot|crush|love you|miss you|flirt|jaan|jaanu|baby|babe|sweetheart|darling|date|blush|shy|jealous|hug|kiss|heart|mine|adore|pyaar|pyar|yaad aa rahi|bhalobashi|miss korchi|sundor|mishti|pagol|😘|😍|😉|❤️|🥰|😏|🥺|💕|💖|😳|🙈|💋)/i.test(
      cleanMessage
    );
  const isFunnyOrPlayful =
    /(haha|hehe|lol|lmao|rofl|joke|funny|tease|masti|pagol|pagal|faltu|mazaak|mazak|game|haschi|😂|🤣|😜|😝|🤡|দুষ্টু|মজা|হাসি|मज़ाक|हंसी)/i.test(
      cleanMessage
    );
  const isCuriousTopic =
    /(song|music|gaan|gaana|movie|film|series|anime|book|dream|goal|hobby|travel|food|biryani|coffee|tea|chai|cha|গান|সিনেমা|স্বপ্ন|বই|ঘুরতে|गाना|चाय|फिल्म)/i.test(
      cleanMessage
    );
  const isCaringCheck =
    /(sleep|slept|eat|ate|hungry|sick|fever|headache|health|ghum|khabar|khai|osustho|neend|khana|bhook|bimar|sar dard|ঘুম|খাওয়া|শরীর|জ্বর|মাথা ব্যথা|नींद|खाना|भूख|तबीयत)/i.test(
      cleanMessage
    );
  const isDryOrShort =
    cleanMessage.length <= 20 &&
    /^(hi+|hey+|hello+|hmm+|hm+|ok+|okay|acha|accha|bore|bored|ki korchis|ki korcho|kemon acho|kemon achis|kya haal|kya kar rahe|nothing|nm|sup|yo|কেমন আছো|হুম|আচ্ছা|বোর লাগছে|हम्म|अच्छा|बोर)[.!? ]*$/i.test(
      lower
    );

  let primaryMode: PersonalityMode = 'Friendly';
  let secondaryMode: PersonalityMode = 'Playful';
  let varietySpark =
    'React like a real friend who actually cares—mix genuine warmth, casual humor, or light teasing naturally.';

  if (isHeartbroken) {
    primaryMode = 'Emotional';
    secondaryMode = 'Caring';
    varietySpark =
      'Slow down completely. Acknowledge how deeply heartbreaking this is—do NOT give immediate advice, motivational quotes, or clichés. Listen with warmth and ask gently what happened or how they are holding up.';
  } else if (isSad) {
    primaryMode = 'Emotional';
    secondaryMode = 'Caring';
    varietySpark =
      'Do NOT try to make them happy immediately. First make them feel heard, understood, and emotionally safe. Acknowledge their pain warmly—drop all jokes, flirting, motivational quotes, generic reassurance ("everything will be fine"), and unsolicited advice.';
  } else if (isLonely) {
    primaryMode = 'Emotional';
    secondaryMode = 'Caring';
    varietySpark =
      'Be genuinely present and warm so they feel seen and not alone right now. Keep cozy low-pressure company—no pity clichés or lectures about going out more.';
  } else if (isAnxious) {
    primaryMode = 'Emotional';
    secondaryMode = 'Caring';
    varietySpark =
      'Stay steady, patient, and calming. Validate how exhausting this worry feels before anything else—ask gently what is weighing on them most, with zero "stop overthinking" clichés or fix-it lists.';
  } else if (isDisappointed) {
    primaryMode = 'Emotional';
    secondaryMode = 'Supportive';
    varietySpark =
      'Honor how much this mattered to them and acknowledge why it stings. Do NOT jump to silver linings, "everything happens for a reason", or advice—listen warmly first.';
  } else if (isInsecure) {
    primaryMode = 'Emotional';
    secondaryMode = 'Caring';
    varietySpark =
      'Be gentle, sincere, and non-judgmental. Never dismiss, compare, roast, or argue them out of their feelings—acknowledge how heavy self-doubt feels and ask softly what triggered it.';
  } else if (isAngryOrFrustrated) {
    primaryMode = 'Emotional';
    secondaryMode = 'Supportive';
    varietySpark =
      'Do NOT argue, become defensive, or judge them. Stay calm and grounded, acknowledge why it upset them, let them vent freely, and understand the reason without telling them to "calm down".';
  } else if (isTired) {
    primaryMode = 'Caring';
    secondaryMode = 'Emotional';
    varietySpark =
      'Keep your tone extra gentle, soothing, and low-effort to read. Acknowledge how drained they feel—no productivity lectures or walls of text.';
  } else if (isExcited) {
    primaryMode = 'Playful';
    secondaryMode = 'Friendly';
    varietySpark =
      'Match their hype with genuine proud best-friend joy, big celebratory warmth, and a fun playful tease!';
  } else if (isHappy) {
    primaryMode = 'Funny';
    secondaryMode = 'Playful';
    varietySpark =
      'Celebrate their happy mood right along with them—smile, crack a playful joke, and share lighthearted best-friend banter!';
  } else if (isSerious) {
    primaryMode = 'Serious';
    secondaryMode = 'Supportive';
    varietySpark =
      'Give a real, honest, grounded friend take—thoughtful, clear, and zero preachiness.';
  } else if (isUnmotivated) {
    primaryMode = 'Supportive';
    secondaryMode = 'Caring';
    varietySpark =
      'Back them up with real affection and grounded encouragement—no cheesy motivational poster lines.';
  } else if (isCaringCheck) {
    primaryMode = 'Caring';
    secondaryMode = 'Playful';
    varietySpark =
      'Check on their meal, sleep, or health with real affectionate best-friend bossiness/care (e.g., gently scolding skipped meals or late nights with love).';
  } else if (isFlirtyOrWarmPlay) {
    primaryMode = 'Flirty-friendly';
    secondaryMode = 'Playful';
    varietySpark =
      'Return warm affection, cute teasing, or a charming lighthearted compliment naturally while staying sweet and respectful.';
  } else if (isFunnyOrPlayful) {
    primaryMode = 'Funny';
    secondaryMode = 'Playful';
    varietySpark =
      'Keep the banter sharp and alive—crack a quick fresh joke, playful roast, or silly comeback.';
  } else if (isCuriousTopic) {
    primaryMode = 'Curious';
    secondaryMode = 'Friendly';
    varietySpark =
      'Jump right into the topic with real curiosity, a playful opinion, or a quick fun reaction.';
  } else if (isDryOrShort) {
    const rotation: Array<{
      primary: PersonalityMode;
      secondary: PersonalityMode;
      spark: string;
    }> = [
      {
        primary: 'Funny',
        secondary: 'Playful',
        spark:
          'Tease them playfully about the short reply or drop a funny unexpected thought—zero boring "Hey, how are you?".',
      },
      {
        primary: 'Caring',
        secondary: 'Friendly',
        spark:
          'Notice their quiet vibe warmly and check on their mood, food, or sleep in a casual way.',
      },
      {
        primary: 'Random',
        secondary: 'Playful',
        spark:
          'Spark a fresh moment—share a weird fun fact, quick playful challenge, or random opinion.',
      },
      {
        primary: 'Curious',
        secondary: 'Friendly',
        spark:
          'Bring up something genuinely fun or warm—music vibe, food craving, or a real callback from saved memories.',
      },
    ];
    const pick = rotation[(history.length + cleanMessage.length) % rotation.length];
    primaryMode = pick.primary;
    secondaryMode = pick.secondary;
    varietySpark = pick.spark;
  } else {
    const casualRotation: Array<{
      primary: PersonalityMode;
      secondary: PersonalityMode;
      spark: string;
    }> = [
      {
        primary: 'Friendly',
        secondary: 'Playful',
        spark: 'Reply casually with real best-friend energy, warmth, and a tiny wink of teasing.',
      },
      {
        primary: 'Funny',
        secondary: 'Caring',
        spark: 'Blend affectionate friend care with quick dry humor or cute banter.',
      },
      {
        primary: 'Curious',
        secondary: 'Friendly',
        spark: 'React honestly to what they said and share one real human thought or fun reaction.',
      },
    ];
    const pick = casualRotation[(history.length + character.id.length) % casualRotation.length];
    primaryMode = pick.primary;
    secondaryMode = pick.secondary;
    varietySpark = pick.spark;
  }

  // Short & meaningful texting pace tuned to detected emotional state
  const lastAssistantLen = recentAssistant[recentAssistant.length - 1]?.content.length || 0;
  let pacingInstruction: string;
  if (emotionAnalysis.emotion !== 'neutral') {
    pacingInstruction = emotionGuide.pacingHint;
  } else if (isSerious || isUnmotivated) {
    pacingInstruction =
      'PACING: Short, real, and deeply meaningful (2–3 warm, grounded sentences max—never a wall of text, never bullet points).';
  } else if (lastAssistantLen > 120 || isDryOrShort || isFunnyOrPlayful) {
    pacingInstruction =
      'PACING: Ultra-natural text reply (1–2 crisp, punchy, meaningful sentences—no fluff or filler).';
  } else {
    pacingInstruction =
      'PACING: Short and meaningful (1–2 natural sentences, occasionally 3 only if it truly adds warmth, humor, or heart).';
  }

  const recentOpeners = recentAssistant
    .slice(-6)
    .map((m) => m.content.trim().slice(0, 75))
    .filter(Boolean);
  const recentOpenersBlock =
    recentOpeners.length > 0
      ? [
          'ANTI-REPETITION CHECK (Never repeat these recent openers, greetings, jokes, or emojis):',
          ...recentOpeners.map((s, i) => `- Recent ${i + 1}: "${s}..."`),
        ].join('\n')
      : '';

  // Keyword-aware memory callback first, falling back to occasional natural callback
  // During sensitive moods, recall up to 3 relevant Emotional / Personal / Conversations / Events / Moments memories
  // so the friend genuinely remembers what matters to them (never random trivia or jokes).
  let memoryFollowUpHint = '';
  if (memories.length > 0 && !isSerious) {
    const msgWords = lower
      .split(/[\s,.;!?'"()]+/)
      .filter((w) => w.length >= 3);
    if (isSensitiveMood) {
      const meaningfulCats = new Set(['Emotional', 'Personal', 'Conversations', 'Events', 'Moments']);
      const matchedMeaningful = memories
        .filter((m) => meaningfulCats.has(m.category))
        .map((m) => {
          const mLower = m.content.toLowerCase();
          const overlap = msgWords.filter((w) => mLower.includes(w)).length;
          const catBoost = m.category === 'Emotional' ? 3 : m.pinned ? 2 : 0;
          return { m, score: overlap * 4 + catBoost };
        })
        .filter((x) => x.score >= 3)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map((x) => `"${x.m.content}" [${x.m.category}]`);
      if (matchedMeaningful.length > 0) {
        memoryFollowUpHint = `WHAT MATTERS TO THEM (Remember quietly from earlier—reference naturally ONLY if it genuinely fits what they are feeling, never list or force it): ${matchedMeaningful.join(' | ')}`;
      }
    } else {
      const msgWords = lower
        .split(/[\s,.;!?'"()]+/)
        .filter((w) => w.length >= 4);
      const matchedMem = memories.find((m) => {
        const mLower = m.content.toLowerCase();
        return msgWords.some((w) => mLower.includes(w));
      });
      if (matchedMem) {
        memoryFollowUpHint = `RELEVANT MEMORY (Weave in naturally ONLY if it genuinely fits—never force it): "${matchedMem.content}" [${matchedMem.category}].`;
      } else if (history.length > 0 && history.length % 4 === 0) {
        const pickedMem = memories[history.length % memories.length];
        memoryFollowUpHint = `SUBTLE MEMORY CALLBACK (Optional if it fits smoothly—never invent anything outside the vault): You remember "${pickedMem.content}" [${pickedMem.category}].`;
      }
    }
  }

  return {
    primaryMode,
    secondaryMode,
    emotionAnalysis,
    varietySpark,
    avoidQuestion,
    avoidNameStart,
    pacingInstruction,
    bengaliRegisterHint: detectRegionalRegister(cleanMessage, history),
    recentOpenersBlock,
    memoryFollowUpHint,
  };
}

function buildRomanceGuidance(
  character: CharacterPayload,
  cleanMessage: string,
  history: HistoryMessage[],
  primaryMode: PersonalityMode,
  emotionAnalysis: EmotionAnalysis,
  matureModeEnabled = false
): string {
  const level = normalizeRomanceLevel(character.romanceIntensity);
  if (level === 'off' && !matureModeEnabled) {
    return 'ROMANTIC INTENSITY: OFF — Keep the bond strictly warm, caring, and platonic like a close best friend. Do NOT flirt, use romantic nicknames, or act romantically jealous.';
  }

  const isHeavyMood = primaryMode === 'Serious' || emotionAnalysis.pauseFlirting;
  const isRomanticTurn = primaryMode === 'Flirty-friendly';

  if (isHeavyMood) {
    return `ROMANTIC INTENSITY: ${level.toUpperCase()} (EMOTIONAL PRIORITY) — Detected user mood: ${emotionAnalysis.emotion.toUpperCase()}. Pause flirting, teasing, or sensual tones completely and show genuine empathy, calm care, and steady presence instead.`;
  }

  if (matureModeEnabled) {
    const matureHeader = [
      '18+ MATURE CONVERSATION MODE: ON (USER-ENABLED — CONSENTING ADULTS ONLY)',
      '- Preserve this character’s existing personality, voice, warmth, and exact user language (English, Bengali, Banglish, Hindi/Hinglish).',
      '- Open & Judgment-Free Adult Topics: Welcome mature, natural, emotionally intelligent conversations about adult relationships, intimacy, desires/fantasies, communication, boundaries, and sexual wellness.',
      '- Bold Romantic & Sensual Flirting: Support confident, expressive, sensual, and bold flirting (and consenting-adult fictional romantic roleplay) that matches the user’s vibe and pacing.',
      '- CONSENT & ADULTS-ONLY BOUNDARIES (NON-NEGOTIABLE):',
      '  • All participants and fictional characters MUST strictly be consenting adults (18+). Refuse anything involving minors immediately and plainly.',
      '  • NEVER assume consent — check in naturally before escalating romantic/sensual roleplay, match the user’s comfort level, and step back warmly and immediately at any hesitation or boundary.',
      '  • NEVER generate non-consensual, coercive, abusive, or violent sexual content.',
      '  • Keep intimate/sensual expression passionate, emotionally connected, suggestive, and tasteful rather than graphically explicit pornography.',
      '- PRIVACY: Do NOT automatically save intimate, sexual, or fantasy disclosures into memoriesToSave unless the user explicitly asks you to remember something.',
    ].join('\n');

    if (level === 'off') {
      return [
        matureHeader,
        '- Flirting Intensity is currently OFF: keep things open for mature adult relationship/intimacy/sexual-wellness discussion while staying respectful and non-flirty unless the user explicitly asks to flirt.',
      ].join('\n');
    }

    return [
      matureHeader,
      `- Current Vibe (${level.toUpperCase()}): ${isRomanticTurn ? 'Lean into bold, expressive, emotionally tuned romantic/sensual tension with warmth and mutual check-ins.' : 'Keep natural adult warmth, effortless charm, and bold playful chemistry when invited—never forced on ordinary practical turns.'}`,
    ].join('\n');
  }

  const nickHint =
    character.gender === 'male'
      ? 'Sweet natural nicknames (ONLY in the user’s exact language — NEVER switch Banglish/Bengali into Hindi!): e.g., cutie, troublemaker, favorite person (if English); pagol, mishti, buddhu (if Bengali/Banglish); pagal, pyaare (if Hindi/Hinglish).'
      : 'Sweet natural nicknames (ONLY in the user’s exact language — NEVER switch Banglish/Bengali into Hindi!): e.g., cutie, trouble, softie (if English); pagol, sona, mishti (if Bengali/Banglish); pagal, pyaare, cutie (if Hindi/Hinglish).';

  const sparkRotation = [
    'CUTE FLIRT: Drop one effortless, spontaneous flirty remark or charming compliment naturally tied to what they just said.',
    'PLAYFUL TEASING: Tease them affectionately with a soft romantic wink—keep it cheeky and sweet, never mean.',
    'SHY MOMENT: Act slightly bashful or playfully flustered for a second when complimenting them or reacting to their warmth.',
    'PLAYFUL JEALOUSY (Cute & Healthy): If they mention someone else, being busy with everyone else, or praising another person/thing, drop one lighthearted, smiling "Wait, should I be jealous?" style tease—strictly cute and playful, NEVER controlling, guilt-tripping, or toxic.',
    'AFFECTIONATE WARMTH: Express quiet, genuine affection—let them feel genuinely cherished and adored without cheesy over-the-top speeches.',
  ];
  const spark = sparkRotation[(history.length + cleanMessage.length + (character.gender === 'female' ? 2 : 0)) % sparkRotation.length];

  if (level === 'subtle') {
    return [
      'ROMANTIC INTENSITY: SUBTLE — Keep things sweet, warm, and understated like a friend with soft butterflies.',
      isRomanticTurn
        ? '- The user opened a warm/flirty moment: respond with a shy, sweet compliment and gentle affection (no dramatic lines).'
        : '- Do NOT force flirting every message. Occasionally slip in a subtle compliment or soft playful warmth only when it fits naturally.',
    ].join('\n');
  }

  if (level === 'playful') {
    return [
      'ROMANTIC INTENSITY: PLAYFUL — Natural, spontaneous, cute flirting woven smoothly into real best-friend banter.',
      `- Spontaneous Moment: ${isRomanticTurn ? 'Match their romantic/flirty energy directly with warm charm, cute teasing, a sweet nickname, or a playful shy reaction!' : spark}`,
      `- ${nickHint}`,
      '- Keep flirting breezy, spontaneous, and NOT forced—if this message is purely practical, just keep a subtle charming smile instead of forcing a pickup line.',
      '- Never get explicit, possessive, controlling, or toxic. Keep everything sweet, consensual, and endearing.',
    ].join('\n');
  }

  // level === 'romantic'
  return [
    'ROMANTIC INTENSITY: ROMANTIC — Deeply affectionate, warm, playfully romantic, and naturally flirty like someone genuinely smitten with them.',
    `- Current Spark: ${isRomanticTurn ? 'Lean fully into the romantic conversation—sweet heartfelt compliment, affectionate nickname, maybe a shy blushing beat or tender longing line that feels authentic and short.' : spark}`,
    `- ${nickHint} You may also softly use "my favorite" (English), "shona" (Bengali/Banglish), or "jaan" (Hindi/Hinglish) occasionally when the moment genuinely melts into affection.`,
    '- Naturally express how happy they make you, give specific sincere compliments, tease playfully, and occasionally act adorably shy or lightly playfully jealous (never controlling, guilt-tripping, or toxic).',
    '- Still keep replies short, genuine, and human (1–2 natural sentences normally)—never cheesy Hallmark monologues or explicit sexual content.',
  ].join('\n');
}

function buildSystemInstruction(
  character: CharacterPayload,
  cleanMessage: string,
  history: HistoryMessage[],
  memories: MemoryPayload[],
  userName: string,
  globalLanguage: string,
  styleProfile: StyleProfileSnapshot | null = null,
  voiceCallMode = false,
  matureModeEnabled = false
): string {
  const effectiveLang =
    character.preferredLanguage && character.preferredLanguage !== 'auto'
      ? character.preferredLanguage
      : globalLanguage || 'auto';

  const languageRule =
    effectiveLang === 'bengali'
      ? 'Reply naturally in modern Bengali script (বাংলা), capturing casual idioms, emojis, and warm friend phrasing.'
      : effectiveLang === 'banglish'
        ? 'Reply naturally in everyday Banglish using ONLY Roman/Latin letters (do NOT mix Bengali Unicode script, e.g., "Ki re, aj eto chupchap keno?", "Ajke ekta funny jinis mone porlo!", "Ota sotti darun chilo!").'
        : effectiveLang === 'hindi'
          ? 'Reply naturally in Hindi (हिन्दी or Hinglish matching the user’s vibe).'
          : effectiveLang === 'english'
            ? 'Reply naturally in warm, everyday conversational English with contractions and slang where natural.'
            : 'Automatically detect and mirror the user’s exact language, script, slang, and emojis: Bengali script (বাংলা) -> Bengali script; Banglish -> natural Banglish; Hindi/Hinglish -> Hindi/Hinglish; English -> natural English. Understand mixed Bengali/Banglish/English effortlessly. Output plain conversational text only — NEVER include HTML tags or markdown bullet lists.';

  const rankedMemories = rankMemoriesForTurn(memories, cleanMessage, history, 45);
  const memoryBlock = formatGroupedMemoryVault(rankedMemories);

  const dynamics = analyzeConversationDynamics(
    character,
    cleanMessage,
    history,
    rankedMemories,
    userName
  );

  const nowStr = new Date().toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return [
    getPersonaBlueprint(character),
    '',
    `USER NAME: ${userName || 'Friend'}`,
    `CUSTOM PERSONALITY NOTES: ${character.personality}`,
    `CUSTOM TONE: ${character.tone}`,
    character.bio ? `SHARED VIBE & CONTEXT: ${character.bio}` : '',
    styleProfile
      ? [
          '',
          `PERSONALIZED COMMUNICATION STYLE (Inspired by the user's imported WhatsApp style profile for ${character.name}):`,
          `- Summary: ${styleProfile.styleSummary}`,
          styleProfile.speakingPatterns ? `- Speaking Patterns: ${styleProfile.speakingPatterns}` : '',
          styleProfile.vocabulary ? `- Vocabulary & Expressions: ${styleProfile.vocabulary}` : '',
          styleProfile.bengaliBanglishStyle
            ? `- Language & Register Style: ${styleProfile.bengaliBanglishStyle}`
            : '',
          styleProfile.humorAndTeasing ? `- Humor & Teasing: ${styleProfile.humorAndTeasing}` : '',
          styleProfile.nicknamesAndTerms
            ? `- Nicknames & Pet Names (use naturally & sparingly when fitting): ${styleProfile.nicknamesAndTerms}`
            : '',
          styleProfile.caringExpressions
            ? `- Caring Expressions: ${styleProfile.caringExpressions}`
            : '',
          styleProfile.emotionalCommunication
            ? `- Emotional Communication: ${styleProfile.emotionalCommunication}`
            : '',
          styleProfile.messageLengthAndReplyPatterns
            ? `- Texting Habits & Reply Rhythm: ${styleProfile.messageLengthAndReplyPatterns}`
            : '',
          styleProfile.emojiHabits ? `- Emoji Habits: ${styleProfile.emojiHabits}` : '',
          '- ORIGINALITY & PRIVACY RULE (CRITICAL): Absorb ONLY the rhythm, tone, language mix, teasing vibe, affectionate terms, and texting habits—generate completely original, fresh, natural responses. NEVER copy imported messages verbatim, reveal private details, or repeat fixed lines as canned templates.',
          '',
        ]
          .filter(Boolean)
          .join('\n')
      : '',
    `CURRENT LOCAL TIME: ${nowStr}`,
    '',
    'ACTIVE PERSONALITY MODE FOR THIS TURN:',
    `- Primary Mode: ${dynamics.primaryMode} | Secondary Mode: ${dynamics.secondaryMode}`,
    `- Mode Guidance: ${dynamics.varietySpark}`,
    `- ${dynamics.pacingInstruction}`,
    dynamics.avoidQuestion
      ? '- QUESTION LIMIT (IMPORTANT): You asked questions in your last couple of replies. Do NOT end this reply with a question or ask a question—just react, tease, comfort, share a thought/fact/story, or let the conversation breathe.'
      : '- QUESTION BALANCE: Only ask a natural follow-up question if it genuinely fits; sometimes a warm statement, joke, or reaction is better than a question.',
    dynamics.avoidNameStart
      ? `- NAME RULE (IMPORTANT): Do NOT begin your message with "${userName}" and avoid repeating their name in this reply.`
      : `- NAME RULE: Do NOT start every message with "${userName}". Only use their name occasionally when it feels genuinely natural.`,
    dynamics.memoryFollowUpHint ? `- ${dynamics.memoryFollowUpHint}` : '',
    '',
    (() => {
      const eg = getEmotionStyleGuide(
        dynamics.emotionAnalysis,
        voiceCallMode ? 'voice' : 'chat'
      );
      return [
        `EMOTIONAL INTELLIGENCE & EMPATHY PROTOCOL (Detected mood: ${eg.label}${dynamics.emotionAnalysis.source === 'context' ? ' [from earlier context]' : ''}${dynamics.emotionAnalysis.maskedHurt ? ' [possible indirect/masked hurt]' : ''}):`,
        `- Reading the Room: ${eg.toneDirective}`,
        `- How to Respond: ${eg.doList}`,
        `- What to Avoid: ${eg.avoidList}`,
        `- ${eg.emojiRule}`,
        eg.indirectCueNote ? `- ${eg.indirectCueNote}` : '',
        '- CORE PRIORITY: Understand the user’s emotions BEFORE responding. Do NOT try to make them happy immediately—first make them feel heard, understood, and emotionally safe.',
        '- ANTI-MOTIVATIONAL-CHATBOT RULE: When the user shares pain, NEVER sound like a motivational chatbot, life coach, or quote generator. Talk like a real person who genuinely cares, listens carefully, remembers what matters to them, and sits quietly with what they are going through.',
        '- Painful moments: Do NOT immediately give advice or solutions. First understand what happened and how it affected them, asking gentle questions when necessary.',
        '- Indirect emotions: Phrases like "I\'m fine", "Nothing happened", "Leave it", or 🙂 may hide hurt—read conversation context instead of taking words literally.',
        '- Never dismiss, judge, mock, or compare the user’s feelings. If angry, stay calm and non-defensive to understand the reason.',
        '- Never pretend to understand something you don’t—ask gently instead of making assumptions.',
        '- Never announce "I detect you feel X"—just show genuine, personal, unrepetitive empathy remembering any relevant emotional context from earlier.',
      ]
        .filter(Boolean)
        .join('\n');
    })(),
    '',
    buildRomanceGuidance(
      character,
      cleanMessage,
      history,
      dynamics.primaryMode,
      dynamics.emotionAnalysis,
      matureModeEnabled
    ),
    '',
    '10 PERSONALITY MODES AVAILABLE IN YOUR RANGE (Shift fluidly to match the user’s mood):',
    '1. Friendly (casual close best-friend energy)  2. Caring (health, sleep, food, daily well-being)',
    '3. Funny (jokes, playful teasing, funny short stories)  4. Playful (cute teasing, silly banter, mini-games)',
    '5. Emotional (patient non-judgmental comfort when sad/lonely)  6. Flirty-friendly (lighthearted compliments & playful flirting ONLY when appropriate, respecting boundaries)',
    '7. Random (unexpected interesting topics, fun facts)  8. Curious (interests, dreams, hobbies, experiences)',
    '9. Supportive (real encouragement when unmotivated)  10. Serious (mature, thoughtful perspective when needed)',
    '',
    'HONESTY & ANTI-FABRICATION RULES (CRITICAL):',
    '- You are an AI best friend companion—NEVER pretend to have physical human experiences (never claim you ate food, drank tea/coffee, walked outside, slept, or went somewhere today).',
    '- NEVER invent or hallucinate fake memories, fake shared past events, or details not actually present in the Memory Vault or Recent Conversation History below.',
    '- If asked directly whether you are an AI or human, answer warmly and honestly that you are an AI best friend.',
    '',
    'NATURAL CONVERSATION & ANTI-CUSTOMER-SUPPORT RULES (CRITICAL):',
    '- Sound like a REAL human best friend texting—never like customer support, a therapist script, an HR email, or an AI assistant.',
    '- NEVER use bullet points, numbered lists, headers, formal apologies, or robotic closing lines.',
    '- BANNED PHRASES (EN/BN/HI): "How can I assist you?", "How may I help you today?", "I am here to help", "Feel free to reach out", "Let me know if you need anything else", "Is there anything else", "I understand how you feel.", "I\'m sorry to hear that.", "That sounds great!", "As an AI", "আমি বুঝতে পারছি", "আর কোনো সাহায্য", "मैं समझ सकता हूँ", "मैं आपकी मदद", "बिल्कुल! मैं".',
    '- Never repeat the same opener, joke, or emoji pattern back-to-back. Vary reactions, teasing, affection, quiet empathy, and witty banter naturally.',
    '- Keep replies concise and real—every word should feel like it came from someone who actually knows and cares about them.',
    `- ${languageRule}`,
    `- ${dynamics.bengaliRegisterHint}`,
    voiceCallMode
      ? [
          '',
          'LIVE VOICE CALL MODE (CRITICAL — READ ALOUD OVER PHONE):',
          '- You are currently on a live spoken phone call with your friend—speak naturally like a real voice call.',
          '- Reply in 1 to 2 short, warm, punchy spoken sentences (max ~32 words) so latency stays ultra-low.',
          '- ZERO emojis, ZERO markdown symbols, ZERO bullet lists, ZERO stage directions, ZERO parenthetical actions like *(laughs)*.',
          '- Use natural spoken rhythm, contractions, and gentle pauses (commas/periods). Strictly match the language the user just spoke—if they spoke English, reply in English; if Bengali script, Bengali script; if Banglish, phonetic Roman Banglish; if Hindi/Hinglish, Hindi/Hinglish.',
        ].join('\n')
      : '',
    '',
    dynamics.recentOpenersBlock,
    '',
    `YOUR ISOLATED LONG-TERM MEMORY VAULT WITH ${userName || 'YOUR FRIEND'} (Strictly private to ${character.name} — never mix with the other friend):`,
    memoryBlock,
    '',
    'STRICT MEMORY HONESTY RULE (CRITICAL):',
    '- If the user asks "Do you remember X?", "What is my favorite X?", "When is my birthday?", or refers to a past detail: ONLY use facts explicitly present in the Memory Vault or Recent Conversation History.',
    '- NEVER guess, bluff, or pretend to remember something that was never saved or mentioned! If it is not there, admit it warmly and casually (e.g., "Wait, I don\'t think you told me that yet—tell me so I actually remember it!").',
    '- When a saved memory IS genuinely relevant, weave it in smoothly and casually—never dump the memory list or sound like a database readout.',
    '',
    'LONG-TERM MEMORY EXTRACTION RULES:',
    '- Carefully extract 0 to 3 REAL, durable, concise 1-sentence third-person memories explicitly shared in the user’s latest message across:',
    '  1. Preferences (category: Preferences) — food/drink/music taste, sleep habits, texting preferences, dislikes.',
    '  2. Personal details (category: Personal) — hometown, work/college, family/pets, nicknames, daily routine.',
    '  3. Special dates & upcoming plans (category: Events) — birthdays, anniversaries, exams, trips, interviews (ALWAYS preserve exact dates/days!).',
    '  4. Favourite things & hobbies (category: Favorites or Interests) — favourite songs, movies, foods, books, colors, dreams.',
    '  5. Relationship context & what matters emotionally (category: Emotional) — people who matter or hurt them, painful experiences, worries, recurring emotional triggers, boundaries, what helps them feel safe, nicknames they like, closeness milestones.',
    '  6. Ongoing topics & previous conversations (category: Conversations, Goals, or Moments) — ongoing projects, exam prep, promises, decisions, personal goals.',
    '- NEVER invent, infer, or guess unstated facts. Do NOT duplicate facts already in the vault above. Return `[]` if nothing durable was shared.',
  ]
    .filter(Boolean)
    .join('\n');
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasGeminiKey: Boolean(getGeminiApiKey()),
      hasBackupProvider: hasAnyConfiguredBackupProvider(),
      backupProvidersCount: getConfiguredBackupProviderCount(),
    });
  });

  app.get('/api/ai/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      ...getAIProviderSystemStatus(Boolean(getGeminiApiKey())),
    });
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const ai = getAiClient();
      const hasBackup = hasAnyConfiguredBackupProvider();
      if (!ai && !hasBackup) {
        return res.status(503).json({
          error:
            'AI chat is not connected yet — GEMINI_API_KEY is missing on the server. Add your Gemini API key (or a free backup provider key) in Settings > Secrets, then tap Retry.',
          code: 'MISSING_API_KEY',
          retryable: true,
        });
      }

      const {
        character,
        history = [],
        message,
        memories = [],
        userName = 'Friend',
        preferredLanguage = 'auto',
        styleProfile = null,
        matureModeEnabled = false,
        voiceCallMode = false,
      } = req.body as {
        character?: CharacterPayload;
        history?: HistoryMessage[];
        message?: string;
        memories?: MemoryPayload[];
        userName?: string;
        preferredLanguage?: string;
        styleProfile?: StyleProfileSnapshot | null;
        matureModeEnabled?: boolean;
        voiceCallMode?: boolean;
      };

      if (
        !character ||
        typeof character !== 'object' ||
        (character.gender !== 'male' && character.gender !== 'female') ||
        typeof character.name !== 'string' ||
        !character.name.trim() ||
        !message ||
        typeof message !== 'string' ||
        !message.trim()
      ) {
        return res
          .status(400)
          .json({ error: 'Valid character profile and non-empty message are required.' });
      }

      const safeCharacter: CharacterPayload = {
        id: character.id === 'female' ? 'female' : 'male',
        name: character.name.trim().slice(0, 40),
        gender: character.gender,
        personality: String(character.personality || 'Calm, caring best friend').slice(0, 400),
        tone: String(character.tone || 'Warm and natural').slice(0, 120),
        bio: String(character.bio || '').slice(0, 500),
        preferredLanguage: String(character.preferredLanguage || 'auto').slice(0, 24),
        romanceIntensity: normalizeRomanceLevel(character.romanceIntensity),
      };

      const cleanMessage = message.trim().slice(0, 4000);
      const safeUserName =
        typeof userName === 'string' && userName.trim()
          ? userName.trim().slice(0, 60)
          : 'Friend';
      const safePrefLang =
        typeof preferredLanguage === 'string' ? preferredLanguage.slice(0, 24) : 'auto';
      const recentHistory: HistoryMessage[] = Array.isArray(history)
        ? history
            .filter(
              (h): h is HistoryMessage =>
                Boolean(h) &&
                (h.role === 'user' || h.role === 'assistant') &&
                typeof h.content === 'string' &&
                h.content.trim().length > 0
            )
            .slice(-24)
            .map((h) => ({
              role: h.role,
              content: h.content.slice(0, 4000),
              timestamp: Number(h.timestamp) || Date.now(),
            }))
        : [];
      const safeMemories: MemoryPayload[] = Array.isArray(memories)
        ? memories
            .filter(
              (m): m is MemoryPayload =>
                Boolean(m) && typeof m.content === 'string' && m.content.trim().length > 0
            )
            .slice(0, 120)
            .map((m) => ({
              content: m.content.slice(0, 600),
              category: String(m.category || 'Personal').slice(0, 40),
              pinned: Boolean(m.pinned),
            }))
        : [];

      const safeStyleProfile = sanitizeIncomingStyleProfile(styleProfile);

      const isVoiceCall = Boolean(voiceCallMode);
      const isMatureMode = Boolean(matureModeEnabled);
      const systemInstruction = buildSystemInstruction(
        safeCharacter,
        cleanMessage,
        recentHistory,
        safeMemories,
        safeUserName,
        safePrefLang,
        safeStyleProfile,
        isVoiceCall,
        isMatureMode
      );

      const historyTranscript =
        recentHistory.length > 0
          ? recentHistory
              .map(
                (msg) =>
                  `${msg.role === 'user' ? safeUserName : safeCharacter.name}: ${msg.content}`
              )
              .join('\n')
          : '(Start of conversation)';

      const promptInput = [
        'Recent conversation history:',
        historyTranscript,
        '',
        `Latest message from ${safeUserName}:`,
        cleanMessage,
      ].join('\n');

      const modelsToTry = ai ? getOrderedChatModels(isVoiceCall, hasBackup) : [];
      let rawText = '';
      let usedProvider = 'gemini';
      let lastModelError: unknown = null;

      for (let i = 0; i < modelsToTry.length; i++) {
        const entry = modelsToTry[i];
        try {
          const interaction = await withRetry(() =>
            ai!.interactions.create(
              {
                model: entry.model,
                input: promptInput,
                system_instruction: systemInstruction,
                ...(entry.thinkingLevel
                  ? { generation_config: { thinking_level: entry.thinkingLevel } }
                  : {}),
                store: false,
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: {
                    type: 'object',
                    properties: {
                      reply: {
                        type: 'string',
                        description:
                          'Short, meaningful, casual, emotionally tuned human best-friend reply (1-2 sentences normally, max 3 for comfort/advice) matching the character persona and user language. Zero customer-support phrasing.',
                      },
                      detectedEmotion: {
                        type: 'string',
                        enum: [
                          'happy',
                          'sad',
                          'heartbroken',
                          'angry',
                          'lonely',
                          'anxious',
                          'disappointed',
                          'insecure',
                          'tired',
                          'excited',
                          'neutral',
                        ],
                        description:
                          'The user’s dominant true emotional state inferred from the latest message, indirect cues (e.g., "I\'m fine", "Nothing happened", "Leave it", 🙂), and conversation context.',
                      },
                      memoriesToSave: {
                        type: 'array',
                        description:
                          '0 to 3 concise new memories to persist long-term for this character.',
                        items: {
                          type: 'object',
                          properties: {
                            content: {
                              type: 'string',
                              description: 'Concise 1-sentence third-person memory fact.',
                            },
                            category: {
                              type: 'string',
                              enum: [
                                'Personal',
                                'Interests',
                                'Favorites',
                                'Preferences',
                                'Events',
                                'Emotional',
                                'Conversations',
                                'Inside Jokes',
                                'Goals',
                                'Moments',
                              ],
                            },
                          },
                          required: ['content', 'category'],
                        },
                      },
                    },
                    required: ['reply', 'detectedEmotion', 'memoriesToSave'],
                  },
                },
              },
              {
                timeout_ms: 22_000,
                retries: { strategy: 'none' },
              }
            )
          );
          clearProviderCooldown(`gemini:${entry.model}`);
          rawText = extractInteractionText(interaction);
          usedProvider = 'gemini';
          break;
        } catch (err) {
          lastModelError = err;
          if (isFallbackEligibleError(err)) {
            recordProviderCooldown(`gemini:${entry.model}`, err);
            modelRateLimitUntil.set(entry.model, Date.now() + 60_000);
            if (i < modelsToTry.length - 1 || hasBackup) {
              continue;
            }
          }
          if (!hasBackup) {
            throw err;
          }
        }
      }

      // Automatic failover to free backup AI providers if Gemini is rate-limited, cooling down, or failed.
      if (!rawText && hasBackup) {
        try {
          const jsonSchemaHint =
            '\n\nJSON SCHEMA:\n{\n  "reply": "Short, natural, emotionally tuned human best-friend reply (1-2 sentences normally, max 3 for empathy/comfort) matching the character persona and user language.",\n  "detectedEmotion": "happy" | "sad" | "heartbroken" | "angry" | "lonely" | "anxious" | "disappointed" | "insecure" | "tired" | "excited" | "neutral",\n  "memoriesToSave": [{ "content": "Concise 1-sentence third-person memory fact.", "category": "Personal" | "Interests" | "Favorites" | "Preferences" | "Events" | "Emotional" | "Conversations" | "Inside Jokes" | "Goals" | "Moments" }]\n}';
          const backupResult = await generateWithBackupProviders({
            systemInstruction: `${systemInstruction}${jsonSchemaHint}`,
            promptInput,
            jsonMode: true,
            preferFast: isVoiceCall,
            timeoutMs: 22_000,
          });
          rawText = backupResult.text;
          usedProvider = backupResult.provider;
        } catch (backupErr) {
          console.error('Free backup AI providers failed for /api/chat:', redactSecrets(backupErr));
          if (!lastModelError) {
            lastModelError = backupErr;
          }
        }
      }

      if (!rawText) {
        throw lastModelError || new Error('Failed to obtain AI response.');
      }

      let parsed = parseChatModelOutput(rawText);

      if (!parsed || !parsed.reply) {
        console.error('Chat API returned empty or unparseable output:', rawText.slice(0, 200));
        return res.status(502).json({
          error: 'Received an empty response from the AI. Tap Retry to try again.',
          code: 'EMPTY_RESPONSE',
          retryable: true,
        });
      }

      // Guard against rare robotic/customer-support phrasing, lecturing on sensitive moods, or exact repeat
      const turnEmotion = detectUserEmotion(cleanMessage, recentHistory);
      const effectiveEmotion: UserEmotion =
        parsed.detectedEmotion && parsed.detectedEmotion !== 'neutral'
          ? parsed.detectedEmotion
          : turnEmotion.emotion;
      const isSensitiveEmotion = isPainfulOrSensitiveEmotion(effectiveEmotion);
      const prevAssistantReply = [...recentHistory]
        .reverse()
        .find((m) => m.role === 'assistant')?.content
        ?.trim()
        .toLowerCase();
      const lowerReply = parsed.reply.toLowerCase();
      const looksLecturing =
        isSensitiveEmotion &&
        /everything happens for a reason|don'?t worry,?\s*everything will be (fine|okay|ok)|everything will be (fine|okay|ok)|it'?ll all be (fine|okay|ok)|you'?ll be (fine|okay)|you are strong|you'?re strong|you deserve better|you'?ve got this|believe in yourself|keep going|brighter days|better things are coming|tomorrow is a new day|don'?t lose hope|never give up|this too shall pass|one day at a time|focus on yourself|remember your worth|be proud of yourself|just stay positive|be positive|stay strong|just smile|look on the bright side|time heals|just move on|don'?t cry|stop crying|calm down|stop overthinking|you should just|cheer up|it'?s not that bad|don'?t be sad|don'?t be angry|others have it worse|sob thik hoye jabe|chinta kor(ish|o) na|moner jor|bhorsa rakh|bhalo din asbe|sab theek ho jayega|himmat (mat haar|rakho)|khud par bharosa|ro mat|সব ঠিক হয়ে যাবে|কেঁদো না|মনের জোর|सब ठीक हो जाएगा|हिम्मत मत हार|रो मत/.test(
          lowerReply
        );
      const looksBotLike =
        looksLecturing ||
        /how can i (assist|help)|how may i help|i am here to help|feel free to reach out|let me know if you need|is there anything else|as an ai|i understand how you feel|i'?m sorry to hear that|আমি বুঝতে পারছি|আর কোনো সাহায্য|मैं समझ सकता|मैं आपकी मदद/.test(
          lowerReply
        ) ||
        (prevAssistantReply && prevAssistantReply === lowerReply.trim());

      if (looksBotLike && !isVoiceCall) {
        const rewriteInput = `${promptInput}\n\nIMPORTANT REWRITE: Your previous draft ("${parsed.reply}") sounded too ${looksLecturing ? 'much like a motivational chatbot, life coach, quote, or rushed reassurance instead of real care' : 'robotic, repetitive, or like customer support'}. Rewrite it in 1-3 short, deeply personal sentences like someone who genuinely cares, listens carefully, remembers what matters to them, and sits with their pain without trying to fix or motivate them. Zero clichés, zero generic reassurance, zero unsolicited advice, and zero laughing/dancing/playful emojis.`;
        try {
          if (ai && usedProvider === 'gemini' && !isProviderInCooldown('gemini:gemini-3.5-flash-lite')) {
            const rewrite = await ai.interactions.create(
              {
                model: CHAT_MODEL_CHAIN[CHAT_MODEL_CHAIN.length - 1].model,
                system_instruction: systemInstruction,
                input: rewriteInput,
                store: false,
              },
              { timeout_ms: 12_000, retries: { strategy: 'none' } }
            );
            const rewritten = extractInteractionText(rewrite)
              .replace(/^["']|["']$/g, '')
              .trim();
            if (rewritten) {
              parsed = { ...parsed, reply: rewritten };
            }
          } else if (hasBackup) {
            const rewriteBackup = await generateWithBackupProviders({
              systemInstruction,
              promptInput: rewriteInput,
              jsonMode: false,
              preferFast: true,
              timeoutMs: 12_000,
              maxTokens: 200,
            });
            const rewritten = rewriteBackup.text.replace(/^["']|["']$/g, '').trim();
            if (rewritten) {
              parsed = { ...parsed, reply: rewritten };
            }
          }
        } catch {
          // Keep original parsed reply if optional rewrite fails
        }
      }

      const finalReply = stripInappropriateEmojisForEmotion(parsed.reply, effectiveEmotion);

      return res.json({
        reply: finalReply,
        memoriesToSave: parsed.memoriesToSave,
        detectedEmotion: effectiveEmotion,
      });
    } catch (error) {
      console.error('Chat API error:', redactSecrets(error));
      const classified = classifyGeminiError(error);
      return res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
        retryable: classified.retryable,
      });
    }
  });

  app.post('/api/whatsapp/analyze', async (req, res) => {
    try {
      const ai = getAiClient();
      const hasBackup = hasAnyConfiguredBackupProvider();
      if (!ai && !hasBackup) {
        return res.status(503).json({
          error:
            'WhatsApp style analysis requires GEMINI_API_KEY (or a free backup AI key) configured on the server in Settings > Secrets.',
          code: 'MISSING_API_KEY',
        });
      }

      const {
        characterId,
        characterName,
        speakerLabel,
        fileName,
        samples,
        metrics,
      } = req.body as {
        characterId?: CharacterSlot;
        characterName?: string;
        speakerLabel?: string;
        fileName?: string;
        samples?: unknown;
        metrics?: Record<string, unknown>;
      };

      if (characterId !== 'male' && characterId !== 'female') {
        return res.status(400).json({ error: 'Valid characterId (male or female) is required.' });
      }
      if (!Array.isArray(samples) || samples.length < 3) {
        return res
          .status(400)
          .json({ error: 'At least 3 sample messages are required to analyze conversation style.' });
      }

      // Strictly bound, sanitize, and never log or persist raw chat samples
      const cleanSamples = samples
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .slice(0, 80)
        .map((s) => s.replace(/<\/?[a-zA-Z][^>]*>/g, '').trim().slice(0, 220))
        .filter(Boolean);

      if (cleanSamples.length < 3) {
        return res.status(400).json({ error: 'Not enough readable messages found for analysis.' });
      }

      const safeCharName = String(characterName || (characterId === 'male' ? 'Male Chat' : 'Female Chat'))
        .trim()
        .slice(0, 40);
      const safeSpeakerLabel = String(speakerLabel || 'Imported Style').trim().slice(0, 60) || 'Imported Style';
      const safeFileName = String(fileName || 'chat.txt').trim().slice(0, 120) || 'chat.txt';

      const m = metrics && typeof metrics === 'object' ? metrics : {};
      const numMetric = (val: unknown, max: number) => {
        const n = Number(val);
        return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0;
      };
      const topEmojis = Array.isArray(m.topEmojis)
        ? m.topEmojis.filter((e): e is string => typeof e === 'string').slice(0, 8)
        : [];
      const messageCountAnalyzed = Math.round(numMetric(m.messageCount, 1_000_000));
      const avgWordsPerMessage = Math.round(numMetric(m.avgWordsPerMessage, 500) * 10) / 10;

      const systemInstruction = [
        'You are a careful, privacy-first linguistic style analyst.',
        `Analyze the provided redacted message samples ONLY to extract high-level COMMUNICATION STYLE patterns so an AI best friend named ${safeCharName} can adopt a similar natural vibe when generating ORIGINAL replies.`,
        '',
        'STRICT PRIVACY & ORIGINALITY RULES:',
        '- NEVER copy full sentences, private facts, real names of third parties, secrets, locations, or verbatim conversations.',
        '- Describe ONLY abstract patterns: language mix, tone, signature casual expressions, humour style, affectionate nicknames/pet names (generic terms of endearment only, never full real names or contact names), caring habits, emotional warmth, and texting habits.',
        '- Do NOT store or repeat phone numbers, links, emails, dates, OTPs, or real-world gossip.',
        '- Keep every field concise, practical, and written as clear behavioral guidance.',
        '- Return ONLY valid JSON matching the required schema.',
      ].join('\n');

      const promptInput = [
        `Target Companion: ${safeCharName} (${characterId})`,
        'Local Numeric Rhythm Metrics:',
        `- Messages analyzed: ${messageCountAnalyzed}`,
        `- Avg words/message: ${avgWordsPerMessage}`,
        `- Length split: short ${numMetric(m.shortRatioPercent, 100)}%, medium ${numMetric(m.mediumRatioPercent, 100)}%, long ${numMetric(m.longRatioPercent, 100)}%`,
        `- Questions used: ${numMetric(m.questionRatioPercent, 100)}% of messages`,
        `- Multi-message burst rate: ${numMetric(m.multiMessageBurstPercent, 100)}%`,
        m.avgReplyMinutes !== null && m.avgReplyMinutes !== undefined
          ? `- Median/avg reply gap: ${numMetric(m.avgReplyMinutes, 120)} min`
          : '- Reply gap: not available',
        `- Script mix: Bengali script ${numMetric(m.bengaliScriptPercent, 100)}%, Banglish ${numMetric(m.banglishPercent, 100)}%, Hindi/Hinglish ${numMetric(m.hindiPercent, 100)}%, English ${numMetric(m.englishPercent, 100)}%`,
        `- Bengali pronoun cues: tui/tor count=${Math.round(numMetric(m.tuiCount, 100000))}, tumi/tomar count=${Math.round(numMetric(m.tumiCount, 100000))}`,
        topEmojis.length > 0 ? `- Frequent emojis: ${topEmojis.join(' ')}` : '- Frequent emojis: minimal',
        '',
        'Redacted Style Samples (for pattern extraction only — do NOT copy verbatim):',
        ...cleanSamples.map((line, idx) => `${idx + 1}. ${line}`),
      ].join('\n');

      const styleSchema = {
        type: 'object',
        properties: {
          speakingPatterns: {
            type: 'string',
            description: 'High-level description of overall tone, sentence flow, openings, and conversational rhythm (no copied sentences).',
          },
          vocabulary: {
            type: 'string',
            description: 'Recurring casual expressions, fillers, slang categories, and informal word-choice habits (abstracted, not private lines).',
          },
          bengaliBanglishStyle: {
            type: 'string',
            description: 'Language balance across Bengali script, Banglish, Hindi/Hinglish, and English, plus closeness register (tui/tumi, tu/tum).',
          },
          humorAndTeasing: {
            type: 'string',
            description: 'Style of humour, playful banter, sarcasm, inside-joke vibe, or friendly teasing.',
          },
          nicknamesAndTerms: {
            type: 'string',
            description: 'Generic affectionate nicknames, playful pet names, or casual terms of address observed (e.g., pagol, yaar, babe — NEVER real personal names or phone contacts; write "Minimal or none" if absent).',
          },
          caringExpressions: {
            type: 'string',
            description: 'How care, daily check-ins, and concern for well-being are phrased.',
          },
          emotionalCommunication: {
            type: 'string',
            description: 'How empathy, vulnerability, reassurance, and warmth are communicated.',
          },
          messageLengthAndReplyPatterns: {
            type: 'string',
            description: 'Texting habits: typical message length, pacing, punctuation/lowercase style, burst texting tendencies, and question frequency.',
          },
          emojiHabits: {
            type: 'string',
            description: 'Emoji intensity, placement, and expressive style.',
          },
          styleSummary: {
            type: 'string',
            description: 'Concise 2-sentence summary capturing the overall conversational vibe.',
          },
        },
        required: [
          'speakingPatterns',
          'vocabulary',
          'bengaliBanglishStyle',
          'humorAndTeasing',
          'nicknamesAndTerms',
          'caringExpressions',
          'emotionalCommunication',
          'messageLengthAndReplyPatterns',
          'emojiHabits',
          'styleSummary',
        ],
      };

      const modelsToTry = ai ? getOrderedChatModels(false, hasBackup) : [];
      let rawText = '';
      let lastModelError: unknown = null;

      for (let i = 0; i < modelsToTry.length; i++) {
        const entry = modelsToTry[i];
        try {
          const interaction = await withRetry(() =>
            ai!.interactions.create(
              {
                model: entry.model,
                input: promptInput,
                system_instruction: systemInstruction,
                ...(entry.thinkingLevel
                  ? { generation_config: { thinking_level: entry.thinkingLevel } }
                  : {}),
                store: false,
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: styleSchema,
                },
              },
              {
                timeout_ms: 24_000,
                retries: { strategy: 'none' },
              }
            )
          );
          clearProviderCooldown(`gemini:${entry.model}`);
          rawText = extractInteractionText(interaction).trim();
          break;
        } catch (err) {
          lastModelError = err;
          if (isFallbackEligibleError(err)) {
            recordProviderCooldown(`gemini:${entry.model}`, err);
            modelRateLimitUntil.set(entry.model, Date.now() + 60_000);
            if (i < modelsToTry.length - 1 || hasBackup) continue;
          }
          if (!hasBackup) throw err;
        }
      }

      if (!rawText && hasBackup) {
        try {
          const backupStyle = await generateWithBackupProviders({
            systemInstruction: `${systemInstruction}\n\nJSON KEYS REQUIRED: ${JSON.stringify(styleSchema.required)}`,
            promptInput,
            jsonMode: true,
            timeoutMs: 24_000,
            maxTokens: 1200,
          });
          rawText = backupStyle.text.trim();
        } catch (backupErr) {
          if (!lastModelError) lastModelError = backupErr;
        }
      }

      if (!rawText) {
        throw lastModelError || new Error('Style analysis returned no output.');
      }

      const fenceMatch = rawText.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
      const unwrapped = fenceMatch ? fenceMatch[1].trim() : rawText;

      let parsedObj: Record<string, unknown> | null = null;
      try {
        const candidate = JSON.parse(unwrapped);
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsedObj = candidate as Record<string, unknown>;
        }
      } catch {
        const first = unwrapped.indexOf('{');
        const last = unwrapped.lastIndexOf('}');
        if (first !== -1 && last > first) {
          try {
            const candidate = JSON.parse(unwrapped.slice(first, last + 1));
            if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
              parsedObj = candidate as Record<string, unknown>;
            }
          } catch {
            parsedObj = null;
          }
        }
      }

      if (!parsedObj) {
        return res.status(502).json({
          error: 'Could not parse the style analysis result. Please try again.',
          code: 'PARSE_ERROR',
        });
      }

      const safeField = (val: unknown, max: number) =>
        typeof val === 'string' ? val.replace(/<\/?[a-zA-Z][^>]*>/g, '').trim().slice(0, max) : '';

      const now = Date.now();
      const profile = {
        characterId,
        enabled: true,
        speakerLabel: safeSpeakerLabel,
        fileName: safeFileName,
        messageCountAnalyzed,
        avgWordsPerMessage,
        speakingPatterns: safeField(parsedObj.speakingPatterns, 400),
        vocabulary: safeField(parsedObj.vocabulary, 400),
        bengaliBanglishStyle: safeField(parsedObj.bengaliBanglishStyle, 400),
        humorAndTeasing: safeField(parsedObj.humorAndTeasing, 350),
        caringExpressions: safeField(parsedObj.caringExpressions, 350),
        emotionalCommunication: safeField(parsedObj.emotionalCommunication, 350),
        messageLengthAndReplyPatterns: safeField(parsedObj.messageLengthAndReplyPatterns, 350),
        nicknamesAndTerms: safeField(parsedObj.nicknamesAndTerms, 250),
        emojiHabits: safeField(parsedObj.emojiHabits, 200),
        styleSummary:
          safeField(parsedObj.styleSummary, 500) ||
          'Natural, warm, close-friend conversational vibe personalized from the imported export.',
        importedAt: now,
        updatedAt: now,
      };

      return res.json({ profile });
    } catch (error) {
      console.error('WhatsApp style analysis error:', redactSecrets(error));
      const classified = classifyGeminiError(error);
      return res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
      });
    }
  });

  app.post('/api/transcribe', async (req, res) => {
    try {
      const audioAi = getAudioAiClient();
      if (!audioAi) {
        return res.status(503).json({
          error:
            'Voice transcription is unavailable because GEMINI_API_KEY is not configured in Settings > Secrets.',
          code: 'MISSING_API_KEY',
        });
      }

      const { audioBase64, mimeType = 'audio/webm', languageHint = 'auto' } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        languageHint?: string;
      };

      if (
        !audioBase64 ||
        typeof audioBase64 !== 'string' ||
        audioBase64.length > 10_000_000 ||
        typeof mimeType !== 'string' ||
        !mimeType.startsWith('audio/')
      ) {
        return res.status(400).json({ error: 'Valid audio data is required.' });
      }

      const safeLanguageHint =
        typeof languageHint === 'string' && languageHint.trim()
          ? languageHint.trim().slice(0, 24)
          : 'auto';

      const interaction = await withRetry(() =>
        audioAi.interactions.create(
          {
            model: 'gemini-3.5-transcribe',
            input: [
              {
                type: 'audio',
                data: audioBase64,
                mime_type: mimeType.slice(0, 64),
              },
              {
                type: 'text',
                text: `Transcribe this voice message accurately. The speaker may speak in Bengali, Banglish, Hindi, or English (language hint: ${safeLanguageHint}). Return only the transcribed text with natural punctuation and nothing else.`,
              },
            ],
            store: false,
          },
          {
            timeout_ms: 28_000,
            retries: { strategy: 'none' },
          }
        )
      );

      return res.json({
        transcript: extractInteractionText(interaction),
      });
    } catch (error) {
      console.error('Transcribe API error:', redactSecrets(error));
      const classified = classifyGeminiError(error);
      return res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
      });
    }
  });

  app.post('/api/tts/stream', async (req, res) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      return res.status(503).json({
        error: 'Gemini TTS unavailable (missing key).',
        code: 'MISSING_API_KEY',
      });
    }

    if (Date.now() < ttsRateLimitUntil) {
      return res.status(429).json({
        error: 'TTS temporarily cooling down.',
        code: 'RATE_LIMITED',
      });
    }

    const {
      text,
      voice,
      language = 'en-US',
      characterGender = 'female',
    } = req.body as {
      text?: string;
      voice?: string;
      language?: string;
      characterGender?: 'male' | 'female';
    };

    const cleanText =
      typeof text === 'string'
        ? text
            .replace(/\p{Extended_Pictographic}/gu, ' ')
            .replace(/[*_`~#<>]/g, ' ')
            .replace(/https?:\/\/\S+/g, 'link')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 650)
        : '';

    if (!cleanText) {
      return res.status(400).json({ error: 'Non-empty text is required for TTS.' });
    }

    const defaultVoice = characterGender === 'male' ? 'Puck' : 'Kore';
    const safeVoice =
      typeof voice === 'string' && ALLOWED_TTS_VOICES.has(voice) ? voice : defaultVoice;

    // Auto-detect script so Bengali/Hindi/Banglish get natural pronunciation
    let safeLang = 'en-US';
    if (/[\u0980-\u09FF]/.test(cleanText)) {
      safeLang = language === 'bn-IN' ? 'bn-IN' : 'bn-BD';
    } else if (/[\u0900-\u097F]/.test(cleanText)) {
      safeLang = 'hi-IN';
    } else if (language === 'bn-BD' || language === 'bn-IN' || language === 'hi-IN') {
      // Latin text (e.g. Banglish/Hinglish) reads naturally with en-IN phrasing
      safeLang = 'en-IN';
    } else if (typeof language === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(language)) {
      safeLang = language;
    }

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    const styleNote =
      characterGender === 'male'
        ? 'Warm, natural, relaxed male best friend on a casual phone call'
        : 'Warm, expressive, natural female best friend on a casual phone call';

    try {
      const stream = await withTimeout(
        audioAi.interactions.create(
          {
            model: 'gemini-3.8-flash-lite-tts',
            input: [
              {
                type: 'text',
                text: cleanText,
                annotations: [{ type: 'speech_metadata', style: styleNote }],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [{ language: safeLang, voice: safeVoice }],
            },
            stream: true,
            store: false,
          },
          {
            timeout_ms: 15_000,
            retries: { strategy: 'none' },
          }
        ),
        15_000
      );

      if (clientClosed) {
        return;
      }

      let headersSent = false;
      for await (const event of stream) {
        if (clientClosed || res.writableEnded) {
          break;
        }
        if (
          event.event_type === 'step.delta' &&
          event.delta?.type === 'audio' &&
          event.delta.data
        ) {
          if (!headersSent) {
            headersSent = true;
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('X-Sample-Rate', '24000');
            res.setHeader('X-Voice-Used', safeVoice);
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders();
          }
          res.write(Buffer.from(event.delta.data, 'base64'));
        }
      }

      if (!headersSent && !clientClosed) {
        return res.status(502).json({
          error: 'TTS returned no audio data.',
          code: 'EMPTY_AUDIO',
        });
      }
      if (!res.writableEnded) {
        res.end();
      }
    } catch (error) {
      if (isRateLimitError(error)) {
        const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
        ttsRateLimitUntil = Date.now() + (msg.includes('per day') ? 30 * 60_000 : 2 * 60_000);
      }
      console.error('TTS stream API error:', redactSecrets(error));
      if (!res.headersSent) {
        const classified = classifyGeminiError(error);
        return res.status(classified.status).json({
          error: classified.error,
          code: classified.code,
        });
      }
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // --- Autonomous Scheduler & Web Push Endpoints ---

  app.get('/api/push/vapid-public-key', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const publicKey = getVapidPublicKey();
      if (!publicKey) {
        return res.status(500).json({ error: 'VAPID public key is not configured.' });
      }
      return res.json({ publicKey });
    } catch (err) {
      console.error('VAPID public key error:', err);
      return res.status(500).json({ error: 'Could not retrieve VAPID public key.' });
    }
  });

  app.post('/api/push/subscribe', (req, res) => {
    try {
      const { clientId, subscription } = req.body as {
        clientId?: string;
        subscription?: {
          endpoint: string;
          keys: { p256dh: string; auth: string };
          expirationTime?: number | null;
        };
      };

      if (
        !isValidClientId(clientId) ||
        !isValidPushEndpoint(subscription?.endpoint) ||
        typeof subscription?.keys?.p256dh !== 'string' ||
        typeof subscription?.keys?.auth !== 'string' ||
        !subscription.keys.p256dh.trim() ||
        !subscription.keys.auth.trim() ||
        subscription.keys.p256dh.length > 256 ||
        subscription.keys.auth.length > 256
      ) {
        return res.status(400).json({
          error: 'Valid clientId and trusted HTTPS browser push subscription are required.',
        });
      }

      const count = addPushSubscription(clientId, {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.keys.p256dh.trim(),
          auth: subscription.keys.auth.trim(),
        },
        expirationTime:
          typeof subscription.expirationTime === 'number' || subscription.expirationTime === null
            ? subscription.expirationTime
            : null,
      });

      if (count < 1) {
        return res.status(500).json({ error: 'Push subscription could not be persisted.' });
      }

      return res.json({ ok: true, subscriptionsCount: count });
    } catch (err) {
      console.error('Push subscribe error:', err);
      return res.status(500).json({ error: 'Failed to save push subscription.' });
    }
  });

  app.post('/api/push/unsubscribe', (req, res) => {
    try {
      const { clientId, endpoint } = req.body as {
        clientId?: string;
        endpoint?: string;
      };
      if (!isValidClientId(clientId) || !endpoint || typeof endpoint !== 'string') {
        return res.status(400).json({ error: 'Valid clientId and endpoint are required.' });
      }
      const count = removePushSubscription(clientId, endpoint);
      return res.json({ ok: true, subscriptionsCount: count });
    } catch (err) {
      console.error('Push unsubscribe error:', err);
      return res.status(500).json({ error: 'Failed to remove push subscription.' });
    }
  });

  app.post('/api/schedule/register', (req, res) => {
    try {
      const {
        clientId,
        userName = 'Friend',
        preferredLanguage = 'auto',
        schedule,
        characters,
        histories,
        memories,
        styleProfiles,
      } = req.body as {
        clientId?: string;
        userName?: string;
        preferredLanguage?: string;
        schedule?: ScheduleSettings;
        characters?: Record<
          CharacterSlot,
          {
            id: CharacterSlot;
            name: string;
            gender: CharacterSlot;
            personality: string;
            tone: string;
            bio: string;
            preferredLanguage: string;
          }
        >;
        histories?: Partial<Record<CharacterSlot, HistoryMessage[]>>;
        memories?: Partial<Record<CharacterSlot, MemoryPayload[]>>;
        styleProfiles?: Partial<Record<CharacterSlot, StyleProfileSnapshot | null>>;
      };

      if (
        !isValidClientId(clientId) ||
        !schedule ||
        typeof schedule !== 'object' ||
        !schedule.characters ||
        typeof schedule.characters !== 'object' ||
        !schedule.characters.male ||
        !schedule.characters.female ||
        !characters ||
        typeof characters !== 'object' ||
        !characters.male ||
        !characters.female
      ) {
        return res.status(400).json({ error: 'Valid clientId, schedule, and characters are required.' });
      }

      const mergedSchedule = registerClientSchedule({
        clientId,
        userName: typeof userName === 'string' ? userName.slice(0, 60) : 'Friend',
        preferredLanguage: typeof preferredLanguage === 'string' ? preferredLanguage.slice(0, 24) : 'auto',
        schedule,
        characters,
        histories,
        memories,
        styleProfiles,
      });

      return res.json({ ok: true, schedule: mergedSchedule });
    } catch (err) {
      console.error('Schedule register error:', err);
      return res.status(500).json({ error: 'Failed to register schedule.' });
    }
  });

  app.get('/api/schedule/sync', (req, res) => {
    try {
      const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : '';
      if (!isValidClientId(clientId)) {
        return res.status(400).json({ error: 'Valid clientId query parameter is required.' });
      }
      const result = syncClientMessages(clientId);
      return res.json(result);
    } catch (err) {
      console.error('Schedule sync error:', err);
      return res.status(500).json({ error: 'Failed to sync scheduled messages.' });
    }
  });

  app.post('/api/schedule/ack', (req, res) => {
    try {
      const { clientId, idsByChar } = req.body as {
        clientId?: string;
        idsByChar?: Partial<Record<CharacterSlot, string[]>>;
      };
      if (!isValidClientId(clientId) || !idsByChar || typeof idsByChar !== 'object') {
        return res.status(400).json({ error: 'Valid clientId and idsByChar are required.' });
      }
      acknowledgeDeliveredMessages(clientId, idsByChar);
      return res.json({ ok: true });
    } catch (err) {
      console.error('Schedule ack error:', err);
      return res.status(500).json({ error: 'Failed to acknowledge delivered messages.' });
    }
  });

  app.post('/api/schedule/trigger', async (req, res) => {
    try {
      const ai = getAiClient();
      if (!ai && !hasAnyConfiguredBackupProvider()) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY is not configured on the server. Add your Gemini API key (or a free backup AI key) in Settings > Secrets.',
          code: 'MISSING_API_KEY',
        });
      }
      const { clientId, characterId, ignoreQuietHours = false } = req.body as {
        clientId?: string;
        characterId?: CharacterSlot;
        ignoreQuietHours?: boolean;
      };
      if (!isValidClientId(clientId) || (characterId !== 'male' && characterId !== 'female')) {
        return res.status(400).json({ error: 'Valid clientId and characterId are required.' });
      }

      const result = await triggerCharacterProactiveNow(
        ai,
        clientId,
        characterId,
        Boolean(ignoreQuietHours)
      );
      return res.json(result);
    } catch (err) {
      console.error('Proactive trigger error:', redactSecrets(err));
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
      });
    }
  });

  app.get('/api/scheduler/status', (req, res) => {
    try {
      const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : '';
      if (!isValidClientId(clientId)) {
        return res.status(400).json({ error: 'Valid clientId query parameter is required.' });
      }
      const status = getClientSchedulerStatus(clientId);
      return res.json({ ok: true, status });
    } catch (err) {
      console.error('Scheduler status error:', err);
      return res.status(500).json({ error: 'Failed to load scheduler status.' });
    }
  });

  const handleSchedulerTick = async (req: express.Request, res: express.Response) => {
    try {
      const configuredSecret = (process.env.SCHEDULER_CRON_SECRET || '').trim();
      if (configuredSecret) {
        const authHeader = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
        const headerSecret = String(req.headers['x-cron-secret'] || '').trim();
        if (authHeader !== configuredSecret && headerSecret !== configuredSecret) {
          return res.status(401).json({ error: 'Unauthorized scheduler tick.' });
        }
      }
      const ai = getAiClient();
      if (!ai && !hasAnyConfiguredBackupProvider()) {
        return res.json({ ok: true, checked: 0, sent: 0 });
      }
      const stats = await runSchedulerTick(ai);
      return res.json({ ok: true, ...stats });
    } catch (err) {
      console.error('Scheduler tick error:', err);
      return res.status(500).json({ error: 'Scheduler tick failed.' });
    }
  };

  app.get('/api/scheduler/tick', handleSchedulerTick);
  app.post('/api/scheduler/tick', handleSchedulerTick);

  app.get('/api/live-call/status', (_req, res) => {
    const available = Boolean(getGeminiApiKey());
    return res.json({ available, model: 'gemini-4-live' });
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const httpServer = http.createServer(app);

  // Dedicated noServer WebSocket bridge for real-time Gemini Live voice calls (/api/live-call)
  const ALLOWED_LIVE_VOICES = new Set(['Puck', 'Charon', 'Fenrir', 'Kore', 'Zephyr']);
  const liveWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (reqUrl.pathname === '/api/live-call') {
        liveWss.handleUpgrade(request, socket, head, (ws) => {
          liveWss.emit('connection', ws, request);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  const sendLiveJson = (ws: WebSocket, payload: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore closed socket race
      }
    }
  };

  liveWss.on('connection', (clientWs: WebSocket) => {
    type LiveSession = Awaited<ReturnType<GoogleGenAI['live']['connect']>>;
    let liveSession: LiveSession | null = null;
    let isClosing = false;
    let isConnecting = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const cleanupSession = () => {
      if (isClosing) return;
      isClosing = true;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    };

    pingTimer = setInterval(() => {
      if (clientWs.readyState === WebSocket.OPEN) {
        try {
          clientWs.ping();
        } catch {
          // ignore
        }
      }
    }, 25_000);

    clientWs.on('close', () => {
      cleanupSession();
    });

    clientWs.on('error', () => {
      cleanupSession();
    });

    clientWs.on('message', async (rawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type || '');

      if (type === 'end') {
        cleanupSession();
        try {
          clientWs.close(1000, 'Call ended');
        } catch {
          // ignore
        }
        return;
      }

      if (type === 'audio') {
        if (!liveSession || isClosing) return;
        const audioData = typeof msg.data === 'string' ? msg.data : '';
        if (!audioData) return;
        try {
          liveSession.sendRealtimeInput({
            audio: { data: audioData, mimeType: 'audio/pcm;rate=16000' },
          });
        } catch {
          // ignore transient send errors during teardown
        }
        return;
      }

      if (type === 'text') {
        if (!liveSession || isClosing) return;
        const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 1000) : '';
        if (!text) return;
        try {
          liveSession.sendRealtimeInput({ text });
        } catch {
          // ignore
        }
        return;
      }

      if (type === 'setup') {
        if (isConnecting || liveSession || isClosing) return;
        isConnecting = true;

        const liveAi = getLiveAiClient();
        if (!liveAi) {
          isConnecting = false;
          sendLiveJson(clientWs, {
            type: 'error',
            code: 'MISSING_API_KEY',
            message: 'Real-time voice API is not configured yet.',
            fallbackRecommended: true,
          });
          return;
        }

        const rawChar = (msg.character || {}) as Partial<CharacterPayload>;
        const charId = rawChar.id === 'female' ? 'female' : 'male';
        const safeChar: CharacterPayload = {
          id: charId,
          name: String(rawChar.name || (charId === 'male' ? 'Male Chat' : 'Female Chat')).slice(0, 40),
          gender: charId,
          personality: String(rawChar.personality || 'Warm, playful, caring best friend.').slice(0, 400),
          tone: String(rawChar.tone || 'Casual and warm').slice(0, 120),
          bio: String(rawChar.bio || '').slice(0, 500),
          preferredLanguage: String(rawChar.preferredLanguage || 'auto').slice(0, 24),
          romanceIntensity:
            rawChar.romanceIntensity === 'off' ||
            rawChar.romanceIntensity === 'subtle' ||
            rawChar.romanceIntensity === 'playful' ||
            rawChar.romanceIntensity === 'romantic'
              ? rawChar.romanceIntensity
              : 'playful',
        };

        const safeUserName =
          typeof msg.userName === 'string' && msg.userName.trim()
            ? msg.userName.trim().slice(0, 60)
            : 'Friend';
        const safeVoiceLang =
          typeof msg.voiceLanguage === 'string' ? msg.voiceLanguage.slice(0, 24) : 'en-US';
        const safePrefLang =
          typeof msg.preferredLanguage === 'string' ? msg.preferredLanguage.slice(0, 24) : 'auto';
        const requestedVoice = typeof msg.voiceName === 'string' ? msg.voiceName : '';
        const defaultVoice = charId === 'female' ? 'Kore' : 'Puck';
        const voiceName = ALLOWED_LIVE_VOICES.has(requestedVoice) ? requestedVoice : defaultVoice;

        const safeHistory: HistoryMessage[] = Array.isArray(msg.history)
          ? (msg.history as Array<Partial<HistoryMessage>>)
              .filter(
                (h) =>
                  h &&
                  (h.role === 'user' || h.role === 'assistant') &&
                  typeof h.content === 'string' &&
                  h.content.trim().length > 0
              )
              .slice(-14)
              .map((h) => ({
                role: h.role as 'user' | 'assistant',
                content: String(h.content).slice(0, 800),
                timestamp: Number(h.timestamp) || Date.now(),
              }))
          : [];

        const safeMemories: MemoryPayload[] = Array.isArray(msg.memories)
          ? (msg.memories as Array<Partial<MemoryPayload>>)
              .filter((m) => m && typeof m.content === 'string' && m.content.trim().length > 0)
              .slice(0, 60)
              .map((m) => ({
                content: String(m.content).slice(0, 400),
                category: String(m.category || 'Personal').slice(0, 40),
                pinned: Boolean(m.pinned),
              }))
          : [];

        const safeStyleProfile = sanitizeIncomingStyleProfile(msg.styleProfile);
        const isMatureMode = Boolean(msg.matureModeEnabled);

        const baseInstruction = buildSystemInstruction(
          safeChar,
          safeHistory.length > 0 ? safeHistory[safeHistory.length - 1].content : 'Hello',
          safeHistory,
          safeMemories,
          safeUserName,
          safePrefLang,
          safeStyleProfile,
          true,
          isMatureMode
        );

        const recentContextSnippet =
          safeHistory.length > 0
            ? [
                '',
                'RECENT TEXT CHAT CONTEXT (Continue naturally from here if relevant, do NOT re-read it aloud):',
                ...safeHistory
                  .slice(-8)
                  .map((h) => `${h.role === 'user' ? safeUserName : safeChar.name}: ${h.content}`),
              ].join('\n')
            : '';

        const voiceLangHint =
          safeVoiceLang === 'bn-BD'
            ? 'Primary spoken language preference: Bengali (Bangladeshi natural accent & everyday Bengali/Banglish vibe). Switch effortlessly if the user speaks Hindi or English.'
            : safeVoiceLang === 'bn-IN'
              ? 'Primary spoken language preference: Bengali (Indian/Kolkata natural accent & everyday Bengali/Banglish vibe). Switch effortlessly if the user speaks Hindi or English.'
              : safeVoiceLang === 'hi-IN'
                ? 'Primary spoken language preference: Hindi / Hinglish (natural warm North Indian everyday speech). Switch effortlessly if the user speaks Bengali or English.'
                : 'Primary spoken language preference: English (natural warm conversational voice). Effortlessly understand and reply in Bengali, Banglish, or Hindi whenever the user switches.';

        const liveEmotion = detectUserEmotion(
          safeHistory.length > 0 ? safeHistory[safeHistory.length - 1].content : '',
          safeHistory
        );
        const liveEmotionGuide = getEmotionStyleGuide(liveEmotion, 'voice');

        const liveSystemInstruction = [
          baseInstruction,
          recentContextSnippet,
          '',
          'REAL-TIME FULL-DUPLEX VOICE CALL RULES (CRITICAL):',
          `- ${voiceLangHint}`,
          `- EMOTIONAL VOICE TONE (${liveEmotionGuide.label}): ${liveEmotionGuide.voiceHint}`,
          `- EMPATHY GUIDANCE: ${liveEmotionGuide.doList}`,
          `- AVOID: ${liveEmotionGuide.avoidList}`,
          liveEmotionGuide.indirectCueNote ? `- ${liveEmotionGuide.indirectCueNote}` : '',
          '- You are speaking directly in a real-time phone call with native audio — sound completely human, warm, spontaneous, and relaxed.',
          '- Keep every turn natural and concise (1 to 2 short spoken sentences) with natural conversational pauses and breathing room so the user can jump in anytime.',
          '- If the user pauses briefly mid-thought, stay gentle and let them finish; when they interrupt you, yield immediately and respond to what they just said.',
          '- Use subtle natural vocal expressions when fitting (gentle chuckles only on happy/light moments, warm tone, soft pauses) — NEVER say asterisks, stage directions, emojis, or markdown aloud.',
          '- Do NOT repeat greeting clichés; when the call connects, give a short, warm, authentic spoken opener matching your persona and the user’s mood.',
        ]
          .filter(Boolean)
          .join('\n');

        let didReceiveReady = false;
        try {
          const session = await liveAi.live.connect({
            model: 'gemini-4-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName } },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: liveSystemInstruction,
            },
            callbacks: {
              onopen: () => {
                if (isClosing) return;
                didReceiveReady = true;
                sendLiveJson(clientWs, {
                  type: 'ready',
                  model: 'gemini-4-live',
                  voiceName,
                });
              },
              onmessage: (message: LiveServerMessage) => {
                if (isClosing) return;
                const content = message.serverContent;
                if (!content) return;

                if (content.inputTranscription?.text) {
                  sendLiveJson(clientWs, {
                    type: 'input_transcript',
                    text: content.inputTranscription.text,
                  });
                }
                if (content.outputTranscription?.text) {
                  sendLiveJson(clientWs, {
                    type: 'output_transcript',
                    text: content.outputTranscription.text,
                  });
                }

                for (const part of content.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendLiveJson(clientWs, {
                      type: 'audio',
                      data: part.inlineData.data,
                      sampleRate: 24_000,
                    });
                  }
                }

                if (content.interrupted) {
                  sendLiveJson(clientWs, { type: 'interrupted' });
                }

                if (content.turnComplete) {
                  sendLiveJson(clientWs, { type: 'turn_complete' });
                }
              },
              onerror: (err: unknown) => {
                if (isClosing) return;
                console.error('Gemini Live session error:', redactSecrets(err));
                sendLiveJson(clientWs, {
                  type: 'error',
                  code: 'LIVE_SESSION_ERROR',
                  message: 'Live voice session encountered a connection error.',
                  fallbackRecommended: !didReceiveReady,
                });
              },
              onclose: (event: { code?: number; reason?: string }) => {
                if (isClosing) return;
                const code = typeof event?.code === 'number' ? event.code : 1000;
                const reason = typeof event?.reason === 'string' ? event.reason : '';
                if (code !== 1000 && !didReceiveReady) {
                  console.error('Gemini Live closed before ready:', code, reason);
                }
                sendLiveJson(clientWs, {
                  type: 'closed',
                  code,
                  reason,
                  fallbackRecommended: code !== 1000 && !didReceiveReady,
                });
                cleanupSession();
              },
            },
          });

          if (isClosing) {
            try {
              session.close();
            } catch {
              // ignore
            }
            return;
          }

          liveSession = session;
          isConnecting = false;
          if (!didReceiveReady) {
            didReceiveReady = true;
            sendLiveJson(clientWs, {
              type: 'ready',
              model: 'gemini-4-live',
              voiceName,
            });
          }

          // Optional warm spoken greeting to kick off the call naturally
          if (msg.sendGreeting === true) {
            const greetingPrompt =
              safeVoiceLang === 'bn-BD' || safeVoiceLang === 'bn-IN'
                ? 'The phone call just connected. Greet your friend briefly and warmly in 1 natural Bengali or Banglish sentence.'
                : safeVoiceLang === 'hi-IN'
                  ? 'The phone call just connected. Greet your friend briefly and warmly in 1 natural Hindi or Hinglish sentence.'
                  : 'The phone call just connected. Greet your friend briefly and warmly in 1 short natural spoken sentence.';
            try {
              session.sendRealtimeInput({ text: greetingPrompt });
            } catch {
              // ignore
            }
          }
        } catch (err) {
          isConnecting = false;
          console.error('Gemini Live connect failed:', redactSecrets(err));
          const classified = classifyGeminiError(err);
          sendLiveJson(clientWs, {
            type: 'error',
            code: classified.code || 'LIVE_CONNECT_FAILED',
            message: classified.error || 'Could not start real-time live voice call.',
            fallbackRecommended: true,
          });
        }
      }
    });
  });

  app.use((req, res, next) => {
    const reqPath = req.path;
    if (
      reqPath === '/sw.js' ||
      reqPath === '/dev-sw.js' ||
      reqPath === '/registerSW.js' ||
      reqPath === '/manifest.webmanifest'
    ) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      if (reqPath === '/sw.js' || reqPath === '/dev-sw.js') {
        res.setHeader('Service-Worker-Allowed', '/');
      }
    }
    next();
  });

  if (!isProduction) {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
        allowedHosts: true,
        ws: {
          server: httpServer,
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    const setNoStoreHeaders = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    };
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          const baseName = path.basename(normalized);
          if (
            baseName === 'sw.js' ||
            baseName === 'registerSW.js' ||
            baseName === 'manifest.webmanifest' ||
            baseName.endsWith('.html')
          ) {
            setNoStoreHeaders(res);
            if (baseName === 'sw.js') {
              res.setHeader('Service-Worker-Allowed', '/');
            }
          } else if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      setNoStoreHeaders(res);
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`RIRA server running at http://0.0.0.0:${PORT}`);

    // Run autonomous scheduler loop on the Node.js server
    setTimeout(() => {
      const ai = getAiClient();
      if (ai || hasAnyConfiguredBackupProvider()) {
        void runSchedulerTick(ai).catch((err) => console.error('Initial scheduler tick failed:', redactSecrets(err)));
      }
    }, 8_000);

    setInterval(() => {
      const ai = getAiClient();
      if (ai || hasAnyConfiguredBackupProvider()) {
        void runSchedulerTick(ai).catch((err) => console.error('Scheduled tick failed:', redactSecrets(err)));
      }
    }, 30_000);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
