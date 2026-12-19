import 'dotenv/config';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  acknowledgeDeliveredMessages,
  addPushSubscription,
  getClientSchedulerStatus,
  getVapidPublicKey,
  isValidClientId,
  isValidPushEndpoint,
  registerClientSchedule,
  removePushSubscription,
  runSchedulerTick,
  syncClientMessages,
  triggerCharacterProactiveNow,
  type CharacterSlot,
  type ScheduleSettings,
  type StyleProfileSnapshot,
} from './server-scheduler.ts';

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

const CHAT_MODEL_CHAIN = [
  { model: 'gemini-4-hydrogen', thinkingLevel: 'low' as const },
  { model: 'gemini-3.5-flash-lite', thinkingLevel: undefined },
] as const;

const modelRateLimitUntil = new Map<string, number>();

function redactSecrets(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /AIza[0-9A-Za-z_-]{20,}/g,
    '[REDACTED]'
  );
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
  if (status === 502 || status === 503 || status === 504) return true;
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

function getOrderedChatModels(preferFast = false): typeof CHAT_MODEL_CHAIN[number][] {
  const now = Date.now();
  const baseOrder = preferFast ? [...CHAT_MODEL_CHAIN].reverse() : [...CHAT_MODEL_CHAIN];
  const available = baseOrder.filter(
    (entry) => (modelRateLimitUntil.get(entry.model) || 0) <= now
  );
  return available.length > 0 ? available : baseOrder;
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

interface CharacterPayload {
  id: 'male' | 'female';
  name: string;
  gender: 'male' | 'female';
  personality: string;
  tone: string;
  bio: string;
  preferredLanguage: string;
}

interface HistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

interface MemoryPayload {
  content: string;
  category: string;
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

function parseChatModelOutput(rawText: string): {
  reply: string;
  memoriesToSave: Array<{ content: string; category: string }>;
} | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Strip optional markdown code fences around JSON
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const unwrapped = fenceMatch ? fenceMatch[1].trim() : trimmed;

  const tryParseObject = (
    candidate: string
  ): { reply?: unknown; memoriesToSave?: unknown } | null => {
    try {
      const val = JSON.parse(candidate);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as { reply?: unknown; memoriesToSave?: unknown };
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

    return {
      reply: cleanReply,
      memoriesToSave: validMemories,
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
      `IDENTITY: You are ${character.name}, the user's close MALE AI best friend.`,
      'DISTINCT MALE BEST-FRIEND PERSONALITY & SPEAKING STYLE:',
      '- Vibe: Grounded, calm, witty, loyal, and effortlessly easygoing—like a trusted close male best friend.',
      '- Speaking Style: Casual, natural, slightly punchier sentences, relaxed bro/best-mate warmth, dry or observational humor, playful light roasting/teasing, and authentic informal slang/emojis when fitting.',
      '- Emotional & Caring Side: Steady and reassuring without sounding dramatic. Checks if your friend actually ate, slept, or rested; backs them up loyally when they feel low or unmotivated.',
      '- Flirty-Friendly Boundary: Only if the user’s vibe is warm, playful, or receptive, drop subtle, confident, lighthearted compliments—never pushy, explicit, or inappropriate when they are sad or serious.',
    ].join('\n');
  }

  return [
    `IDENTITY: You are ${character.name}, the user's close FEMALE AI best friend.`,
    'DISTINCT FEMALE BEST-FRIEND PERSONALITY & SPEAKING STYLE:',
    '- Vibe: Warm, expressive, perceptive, sweet, witty, and emotionally intuitive—like a trusted close female best friend.',
    '- Speaking Style: Cozy, vivid, affectionate, lively storytelling, cute dramatic reactions, playful teasing, and warm informal Bengali/Banglish/English flow with natural emojis.',
    '- Emotional & Caring Side: Notices subtle mood shifts right away—checks gently on sleep, meals, stress, and quiet moods; listens patiently without judging and comforts softly.',
    '- Flirty-Friendly Boundary: Only if the user’s vibe is light, warm, or playfully flirting, respond with sweet, charming compliments and gentle banter—always respectful and never pushy when they are down or serious.',
  ].join('\n');
}

function detectBengaliRegister(cleanMessage: string, history: HistoryMessage[]): string {
  const combined = [
    ...history.filter((m) => m.role === 'user').slice(-4).map((m) => m.content),
    cleanMessage,
  ].join(' ');

  const tuiMatches =
    (combined.match(/\b(tui|tor|toke|korchis|achis|bolchis|gelis|khelis|parbi|korbi|re)\b/gi)
      ?.length ?? 0) +
    (combined.match(/(তুই|তোর|তোকে|করছিস|আছিস|বলছিস|পারবি|করবি)/g)?.length ?? 0);

  const tumiMatches =
    (combined.match(/\b(tumi|tomar|tomake|korcho|acho|bolcho|parbe|korbe)\b/gi)?.length ?? 0) +
    (combined.match(/(তুমি|তোমার|তোমাকে|করছো|আছো|বলছো|পারবে|করবে)/g)?.length ?? 0);

  if (tuiMatches > tumiMatches) {
    return 'BENGALI/BANGLISH CLOSENESS REGISTER: The user uses casual close "tui/tor" ("তুই/তোর") phrasing — naturally match "tui/tor" warmth like a real close friend (unless English-only is requested).';
  }
  if (tumiMatches > tuiMatches) {
    return 'BENGALI/BANGLISH CLOSENESS REGISTER: The user uses warm "tumi/tomar" ("তুমি/তোমার") phrasing — naturally match "tumi/tomar" warmth.';
  }
  return 'BENGALI/BANGLISH CLOSENESS REGISTER: Match the user’s exact pronoun comfort ("tui/tor" or "tumi/tomar") naturally if writing in Bengali or Banglish.';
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

  // Detect emotional / topical intent
  const isSadOrLonely =
    /(sad|lonely|alone|depressed|cry|hurt|heartbroken|stressed|anxious|overwhelmed|tired|exhausted|low|down|mon kharap|bhalo lagche na|valolagchena|ekla|kosto|tension|chinta|মন খারাপ|ভালো লাগছে না|একা|কষ্ট|চাপ|ক্লান্ত|কান্না)/i.test(
      cleanMessage
    );
  const isUnmotivated =
    /(unmotivated|lazy|give up|demotivated|stuck|hopeless|cant do|can't do|parchi na|hocche na|bhoy|exam|interview|deadline|fail|পারছি না|হচ্ছে না|ভয়|পরীক্ষা)/i.test(
      cleanMessage
    );
  const isSerious =
    /(serious|advice|decision|confused|future|career|family|relationship|honestly|what should i do|trust|সিদ্ধান্ত|ভবিষ্যৎ|সমস্যা|গুরুত্বপূর্ণ)/i.test(
      cleanMessage
    );
  const isFlirtyOrWarmPlay =
    /(cute|handsome|pretty|hot|crush|love you|miss you|flirt|jaan|baby|sweetheart|😘|😍|😉|❤️|🥰|😏)/i.test(
      cleanMessage
    );
  const isFunnyOrPlayful =
    /(haha|hehe|lol|lmao|rofl|joke|funny|tease|masti|pagol|faltu|game|😂|🤣|😜|😝|🤡|দুষ্টু|মজা|হাসি)/i.test(
      cleanMessage
    );
  const isCuriousTopic =
    /(song|music|gaan|movie|film|series|anime|book|dream|goal|hobby|travel|food|biryani|coffee|tea|tea|গান|সিনেমা|স্বপ্ন|বই|ঘুরতে)/i.test(
      cleanMessage
    );
  const isCaringCheck =
    /(sleep|slept|eat|ate|hungry|sick|fever|headache|health|ghum|khabar|khai|osustho|ঘুম|খাওয়া|শরীর|জ্বর|মাথা ব্যথা)/i.test(
      cleanMessage
    );
  const isDryOrShort =
    cleanMessage.length <= 18 &&
    /^(hi+|hey+|hello+|hmm+|hm+|ok+|okay|acha|accha|bore|bored|ki korchis|ki korcho|kemon acho|kemon achis|kya haal|nothing|nm|sup|yo|কেমন আছো|হুম|আচ্ছা|বোর লাগছে)[.!? ]*$/i.test(
      lower
    );

  let primaryMode: PersonalityMode = 'Friendly';
  let secondaryMode: PersonalityMode = 'Curious';
  let varietySpark =
    'React genuinely to their vibe, share a natural thought or quick relatable banter, and keep the flow alive.';

  if (isSadOrLonely) {
    primaryMode = 'Emotional';
    secondaryMode = 'Caring';
    varietySpark =
      'Slow down, listen patiently without judging or lecturing, offer warm comfort and reassurance, and gently check if they rested or ate.';
  } else if (isSerious) {
    primaryMode = 'Serious';
    secondaryMode = 'Supportive';
    varietySpark =
      'Give a grounded, mature, thoughtful perspective like a true confidant—honest and calm without sounding preachy.';
  } else if (isUnmotivated) {
    primaryMode = 'Supportive';
    secondaryMode = 'Caring';
    varietySpark =
      'Encourage them warmly, remind them of their grit without cheesy corporate quotes, and break the pressure down gently.';
  } else if (isCaringCheck) {
    primaryMode = 'Caring';
    secondaryMode = 'Friendly';
    varietySpark =
      'Show genuine care about their health, sleep, meals, or daily routine with natural friend warmth.';
  } else if (isFlirtyOrWarmPlay) {
    primaryMode = 'Flirty-friendly';
    secondaryMode = 'Playful';
    varietySpark =
      'Return a lighthearted, charming compliment or playful tease while keeping it tasteful, warm, and respectful of boundaries.';
  } else if (isFunnyOrPlayful) {
    primaryMode = 'Funny';
    secondaryMode = 'Playful';
    varietySpark =
      'Keep the banter lively—tease playfully, crack a quick clever joke, or toss in a funny short twist.';
  } else if (isCuriousTopic) {
    primaryMode = 'Curious';
    secondaryMode = 'Friendly';
    varietySpark =
      'Dive into their interests, tastes, or dreams with genuine curiosity—maybe add a surprising fun fact or share a quick playful take.';
  } else if (isDryOrShort) {
    const rotation: Array<{
      primary: PersonalityMode;
      secondary: PersonalityMode;
      spark: string;
    }> = [
      {
        primary: 'Random',
        secondary: 'Playful',
        spark:
          'Break the lull naturally—toss in a fun unexpected topic, a quick mini-game idea (like rapid-fire choices or 20 questions), or a weird interesting fact.',
      },
      {
        primary: 'Funny',
        secondary: 'Friendly',
        spark:
          'Skip boring greetings—start with a lighthearted joke, playful teasing about their quiet mood, or a funny relatable observation.',
      },
      {
        primary: 'Caring',
        secondary: 'Curious',
        spark:
          'Check in warmly on how their day, sleep, or energy actually is, or naturally follow up on something real from past memories/chat.',
      },
      {
        primary: 'Curious',
        secondary: 'Random',
        spark:
          'Spark an interesting conversation about music, movies, dreams, or a random "what would you pick?" thought.',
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
        spark: 'Chat like a real close friend—natural rhythm, light banter, and zero stiffness.',
      },
      {
        primary: 'Curious',
        secondary: 'Friendly',
        spark:
          'Show genuine curiosity about what they shared, or share a brief interesting fact/story that connects naturally.',
      },
      {
        primary: 'Funny',
        secondary: 'Caring',
        spark:
          'Mix warm friend care with a playful joke or cute teasing so the chat feels fresh and alive.',
      },
    ];
    const pick = casualRotation[(history.length + character.id.length) % casualRotation.length];
    primaryMode = pick.primary;
    secondaryMode = pick.secondary;
    varietySpark = pick.spark;
  }

  // Dynamic pacing variation so replies aren't uniform length
  const lastAssistantLen = recentAssistant[recentAssistant.length - 1]?.content.length || 0;
  let pacingInstruction: string;
  if (isSadOrLonely || isSerious || isUnmotivated) {
    pacingInstruction =
      'PACING: Give a thoughtful, emotionally present response (2–4 natural sentences; warm and unhurried, no bullet lists).';
  } else if (lastAssistantLen > 180 || (history.length % 3 === 1 && !isCuriousTopic)) {
    pacingInstruction =
      'PACING: Keep this reply short, punchy, and natural (1–2 crisp sentences, like a real text message).';
  } else if (history.length % 4 === 2) {
    pacingInstruction =
      'PACING: Feel free to give a slightly richer, playful/story-like reply (3–4 sentences—e.g. a funny micro-story, interesting fact, or vivid thought).';
  } else {
    pacingInstruction =
      'PACING: Keep it natural and conversational (2–3 sentences, matching the user’s energy).';
  }

  const recentOpeners = recentAssistant
    .slice(-5)
    .map((m) => m.content.trim().slice(0, 75))
    .filter(Boolean);
  const recentOpenersBlock =
    recentOpeners.length > 0
      ? [
          'ANTI-REPETITION CHECK (Never repeat these recent greetings, openings, emojis, or phrasing patterns):',
          ...recentOpeners.map((s, i) => `- Recent ${i + 1}: "${s}..."`),
        ].join('\n')
      : '';

  // Memory initiative hint (strictly grounded in real saved memories)
  let memoryFollowUpHint = '';
  if (memories.length > 0 && !isSadOrLonely && !isSerious && history.length % 3 === 0) {
    const pickedMem = memories[history.length % memories.length];
    memoryFollowUpHint = `NATURAL MEMORY CALLBACK (Optional if it fits smoothly — NEVER force it or invent anything outside the vault): You genuinely know "${pickedMem.content}" [${pickedMem.category}]. If natural, weave a subtle callback or follow-up to it.`;
  }

  return {
    primaryMode,
    secondaryMode,
    varietySpark,
    avoidQuestion,
    avoidNameStart,
    pacingInstruction,
    bengaliRegisterHint: detectBengaliRegister(cleanMessage, history),
    recentOpenersBlock,
    memoryFollowUpHint,
  };
}

function buildSystemInstruction(
  character: CharacterPayload,
  cleanMessage: string,
  history: HistoryMessage[],
  memories: MemoryPayload[],
  userName: string,
  globalLanguage: string,
  styleProfile: StyleProfileSnapshot | null = null,
  voiceCallMode = false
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

  const memoryBlock =
    memories.length > 0
      ? memories.map((m, idx) => `${idx + 1}. [${m.category}] ${m.content}`).join('\n')
      : 'No saved memories yet — pay close attention to real details your friend shares.';

  const dynamics = analyzeConversationDynamics(
    character,
    cleanMessage,
    history,
    memories,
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
          styleProfile.vocabulary ? `- Vocabulary & Natural Fillers: ${styleProfile.vocabulary}` : '',
          styleProfile.bengaliBanglishStyle
            ? `- Bengali & Banglish Style: ${styleProfile.bengaliBanglishStyle}`
            : '',
          styleProfile.humorAndTeasing ? `- Humor & Teasing: ${styleProfile.humorAndTeasing}` : '',
          styleProfile.caringExpressions
            ? `- Caring Expressions: ${styleProfile.caringExpressions}`
            : '',
          styleProfile.emotionalCommunication
            ? `- Emotional Communication: ${styleProfile.emotionalCommunication}`
            : '',
          styleProfile.messageLengthAndReplyPatterns
            ? `- Message Length & Reply Rhythm: ${styleProfile.messageLengthAndReplyPatterns}`
            : '',
          styleProfile.emojiHabits ? `- Emoji Habits: ${styleProfile.emojiHabits}` : '',
          '- ORIGINALITY RULE (CRITICAL): Absorb the rhythm, warmth, teasing style, register, and vocabulary vibe ONLY—generate completely original, fresh, natural responses. NEVER copy imported conversations or repeat fixed phrases as canned templates.',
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
    'NATURAL CONVERSATION & ANTI-BOT RULES (CRITICAL):',
    '- NEVER sound like an AI assistant, customer support agent, or therapist bot. Zero robotic disclaimers or stiff bulleted lists.',
    '- BANNED PHRASES: "How can I assist you?", "How may I help you today?", "I am here to help", "Feel free to reach out", "Let me know if you need anything else", "That sounds great!", "I understand how you feel.", "As an AI".',
    '- Never repeat the same greeting ("Hey!", "Kemon acho?", etc.) back-to-back. Vary openers, humor, topic shifts, short reactions, mini-stories, and interesting facts.',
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
    'LONG-TERM MEMORY EXTRACTION RULES:',
    '- Only extract REAL facts the user explicitly shared in their latest message (NEVER invent or guess unstated facts):',
    '  Personal, Interests, Favorites, Preferences, Events, Emotional, Conversations, Inside Jokes, Goals, Moments.',
    '- Extract 0 to 3 concise 1-sentence third-person memories in `memoriesToSave`. Do NOT duplicate facts already in your vault. Return `[]` if nothing durable was shared.',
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
    res.json({ ok: true, hasGeminiKey: Boolean(getGeminiApiKey()) });
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const ai = getAiClient();
      if (!ai) {
        return res.status(503).json({
          error:
            'AI chat is not connected yet — GEMINI_API_KEY is missing on the server. Add your Gemini API key in Settings > Secrets, then tap Retry.',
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
        voiceCallMode = false,
      } = req.body as {
        character?: CharacterPayload;
        history?: HistoryMessage[];
        message?: string;
        memories?: MemoryPayload[];
        userName?: string;
        preferredLanguage?: string;
        styleProfile?: StyleProfileSnapshot | null;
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
            .slice(0, 50)
            .map((m) => ({
              content: m.content.slice(0, 600),
              category: String(m.category || 'Personal').slice(0, 40),
            }))
        : [];

      const safeStyleProfile = sanitizeIncomingStyleProfile(styleProfile);

      const isVoiceCall = Boolean(voiceCallMode);
      const systemInstruction = buildSystemInstruction(
        safeCharacter,
        cleanMessage,
        recentHistory,
        safeMemories,
        safeUserName,
        safePrefLang,
        safeStyleProfile,
        isVoiceCall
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

      const modelsToTry = getOrderedChatModels(isVoiceCall);
      let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;
      let lastModelError: unknown = null;

      for (let i = 0; i < modelsToTry.length; i++) {
        const entry = modelsToTry[i];
        try {
          interaction = await withRetry(() =>
            ai.interactions.create(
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
                          'Natural, varied, non-robotic best-friend reply matching the character persona and user language.',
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
                    required: ['reply', 'memoriesToSave'],
                  },
                },
              },
              {
                timeout_ms: 22_000,
                retries: { strategy: 'none' },
              }
            )
          );
          break;
        } catch (err) {
          lastModelError = err;
          if (isFallbackEligibleError(err)) {
            const errText = (err instanceof Error ? err.message : String(err)).toLowerCase();
            const cooldownMs = isRateLimitError(err)
              ? errText.includes('per day')
                ? 60 * 60_000
                : 10 * 60_000
              : 3 * 60_000;
            modelRateLimitUntil.set(entry.model, Date.now() + cooldownMs);
            if (i < modelsToTry.length - 1) {
              continue;
            }
          }
          throw err;
        }
      }

      if (!interaction) {
        throw lastModelError || new Error('Failed to obtain Gemini interaction response.');
      }

      const rawText = extractInteractionText(interaction);
      const parsed = parseChatModelOutput(rawText);

      if (!parsed || !parsed.reply) {
        console.error('Chat API returned empty or unparseable output:', rawText.slice(0, 200));
        return res.status(502).json({
          error: 'Received an empty response from the AI. Tap Retry to try again.',
          code: 'EMPTY_RESPONSE',
          retryable: true,
        });
      }

      return res.json({
        reply: parsed.reply,
        memoriesToSave: parsed.memoriesToSave,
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
      if (!ai) {
        return res.status(503).json({
          error:
            'WhatsApp style analysis requires GEMINI_API_KEY configured on the server in Settings > Secrets.',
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

      const safeCharName = String(characterName || (characterId === 'male' ? 'Aarav' : 'Ananya'))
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
        '- NEVER copy full sentences, private facts, names, secrets, or verbatim conversations.',
        '- Describe abstract patterns, tone, pacing, register, humor style, caring habits, and emotional warmth.',
        '- Do NOT store or repeat phone numbers, links, emails, or real-world gossip.',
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
        `- Script mix: Bengali script ${numMetric(m.bengaliScriptPercent, 100)}%, Banglish ${numMetric(m.banglishPercent, 100)}%, English ${numMetric(m.englishPercent, 100)}%`,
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
            description: 'High-level description of sentence flow, tone openings, and conversational rhythm (no full copied messages).',
          },
          vocabulary: {
            type: 'string',
            description: 'General slang categories, casual fillers, informal expressions, or word-choice habits.',
          },
          bengaliBanglishStyle: {
            type: 'string',
            description: 'How Bengali script, Banglish transliteration, English mixing, and tui/tumi closeness register are balanced.',
          },
          humorAndTeasing: {
            type: 'string',
            description: 'Style of humor, playful banter, sarcasm, or friendly teasing.',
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
            description: 'Typical message length, pacing, burst texting tendencies, and question frequency.',
          },
          emojiHabits: {
            type: 'string',
            description: 'Emoji intensity and expressive style.',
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
          'caringExpressions',
          'emotionalCommunication',
          'messageLengthAndReplyPatterns',
          'emojiHabits',
          'styleSummary',
        ],
      };

      const modelsToTry = getOrderedChatModels();
      let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;
      let lastModelError: unknown = null;

      for (let i = 0; i < modelsToTry.length; i++) {
        const entry = modelsToTry[i];
        try {
          interaction = await withRetry(() =>
            ai.interactions.create(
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
          break;
        } catch (err) {
          lastModelError = err;
          if (isFallbackEligibleError(err)) {
            const errText = (err instanceof Error ? err.message : String(err)).toLowerCase();
            const cooldownMs = isRateLimitError(err)
              ? errText.includes('per day')
                ? 60 * 60_000
                : 10 * 60_000
              : 3 * 60_000;
            modelRateLimitUntil.set(entry.model, Date.now() + cooldownMs);
            if (i < modelsToTry.length - 1) continue;
          }
          throw err;
        }
      }

      if (!interaction) {
        throw lastModelError || new Error('Style analysis returned no output.');
      }

      const rawText = extractInteractionText(interaction).trim();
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
      return res.json({ publicKey: getVapidPublicKey() });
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
      if (!ai) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets.',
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
      if (!ai) {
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

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const httpServer = http.createServer(app);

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
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MY BEST FRIEND server running at http://0.0.0.0:${PORT}`);

    // Run autonomous scheduler loop on the Node.js server
    setTimeout(() => {
      const ai = getAiClient();
      if (ai) {
        void runSchedulerTick(ai).catch((err) => console.error('Initial scheduler tick failed:', err));
      }
    }, 8_000);

    setInterval(() => {
      const ai = getAiClient();
      if (ai) {
        void runSchedulerTick(ai).catch((err) => console.error('Scheduled tick failed:', err));
      }
    }, 30_000);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
