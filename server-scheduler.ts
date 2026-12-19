import fs from 'fs';
import path from 'path';
import * as webpush from 'web-push';
import { GoogleGenAI } from '@google/genai';

export type CharacterSlot = 'male' | 'female';
export type FrequencyMode = 'hourly' | 'low' | 'balanced' | 'frequent';
export type TimeSlot = 'morning' | 'afternoon' | 'evening' | 'night' | 'spontaneous';

export interface CharacterScheduleConfig {
  enabled: boolean;
  intervalMinutes: number;
  fixedIntervalMode: boolean;
  morningEnabled: boolean;
  afternoonEnabled: boolean;
  eveningEnabled: boolean;
  nightEnabled: boolean;
  spontaneousEnabled: boolean;
  minIntervalMinutes: number;
  maxIntervalMinutes: number;
  nextScheduledAt: number | null;
  lastSentAt: number | null;
}

export interface ScheduleSettings {
  autoMessagesEnabled: boolean;
  notificationsPaused?: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  timezone: string;
  notificationFrequency: FrequencyMode;
  characters: Record<CharacterSlot, CharacterScheduleConfig>;
}

export type SmartFriendshipState =
  | 'normal'
  | 'thoughtful_support'
  | 'busy_deferred'
  | 'recent_chat';

export type RomanceIntensity = 'off' | 'subtle' | 'playful' | 'romantic';

export interface CharacterSnapshot {
  id: CharacterSlot;
  name: string;
  gender: CharacterSlot;
  personality: string;
  tone: string;
  bio: string;
  preferredLanguage: string;
  romanceIntensity?: RomanceIntensity;
}

export interface HistorySnapshot {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

export interface MemorySnapshot {
  content: string;
  category: string;
  pinned?: boolean;
}

export interface StyleProfileSnapshot {
  enabled: boolean;
  speakerLabel: string;
  fileName: string;
  messageCountAnalyzed: number;
  avgWordsPerMessage: number;
  speakingPatterns: string;
  vocabulary: string;
  bengaliBanglishStyle: string;
  humorAndTeasing: string;
  caringExpressions: string;
  emotionalCommunication: string;
  messageLengthAndReplyPatterns: string;
  nicknamesAndTerms?: string;
  emojiHabits: string;
  styleSummary: string;
  importedAt: number;
}

export interface DeliveredProactiveMessage {
  id: string;
  characterId: CharacterSlot;
  content: string;
  timestamp: number;
  slot: TimeSlot;
}

interface ClientSchedulerRecord {
  clientId: string;
  userName: string;
  preferredLanguage: string;
  schedule: ScheduleSettings;
  characters: Record<CharacterSlot, CharacterSnapshot>;
  recentHistory: Record<CharacterSlot, HistorySnapshot[]>;
  memories: Record<CharacterSlot, MemorySnapshot[]>;
  styleProfiles?: Partial<Record<CharacterSlot, StyleProfileSnapshot | null>>;
  recentProactive: Record<CharacterSlot, string[]>;
  pendingDelivery: Record<CharacterSlot, DeliveredProactiveMessage[]>;
  dailyCountDate: string;
  dailyCounts: Record<CharacterSlot, number>;
  pushSubscriptions: webpush.PushSubscription[];
  updatedAt: number;
}

interface SchedulerStoreFile {
  vapidKeys: {
    publicKey: string;
    privateKey: string;
  };
  clients: Record<string, ClientSchedulerRecord>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'scheduler-store.json');

let storeCache: SchedulerStoreFile | null = null;
let tickRunning = false;

const RESERVED_CLIENT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
]);

const MAX_STORED_CLIENTS = 500;
const MAX_SUBSCRIPTIONS_PER_CLIENT = 5;
const MAX_PENDING_DELIVERY_PER_CHAR = 20;
const MIN_CHARACTER_GAP_MS = 10 * 60 * 1000;
const RECENT_CHAT_GRACE_MS = 15 * 60 * 1000;
const BUSY_WINDOW_MS = 3 * 60 * 60 * 1000;
const BUSY_DEFER_MS = 90 * 60 * 1000;
const SAD_WINDOW_MS = 24 * 60 * 60 * 1000;

const BUSY_CUE_REGEX =
  /\b(busy|meeting|in class|class now|exam now|studying|driving|working now|don'?t disturb|dont disturb|ttyl|talk later|call later|kaaj ache|kaj ache|byasto|basto|porchi|class ache|ghumote jachi|going to sleep|sleep now|ghuma)\b|ব্যস্ত|কাজ আছে|পড়ছি|পড়ছি|ক্লাস আছে|ঘুমাতে যাচ্ছি/i;

const SAD_CUE_REGEX =
  /\b(sad|lonely|alone|cry|crying|cried|hurt|heartbroken|stressed|anxious|anxiety|depressed|tired|exhausted|burnout|feeling low|feeling down|mon kharap|bhalo lagche na|valo lagche na|valolagchena|ekla|kosto|koshto|tension|dukh|dukkho|udas)\b|মন খারাপ|ভালো লাগছে না|ভাল লাগছে না|একা|কষ্ট|ক্লান্ত|দুঃখ|উদাস/i;

function analyzeSmartFriendshipState(
  record: ClientSchedulerRecord,
  characterId: CharacterSlot,
  nowMs: number
): {
  state: SmartFriendshipState;
  deferUntil: number | null;
} {
  const history = record.recentHistory[characterId] || [];
  const userMessages = history.filter((m) => m.role === 'user');
  if (userMessages.length === 0) {
    return { state: 'normal', deferUntil: null };
  }

  const latestUser = userMessages[userMessages.length - 1];
  const charSched = record.schedule.characters[characterId];
  const intervalMs = Math.max(15, charSched.intervalMinutes || 60) * 60 * 1000;

  // Check busy cues in the last 2 user messages within 3 hours
  const recentBusyMsgs = userMessages
    .slice(-2)
    .filter((m) => nowMs - m.timestamp <= BUSY_WINDOW_MS && BUSY_CUE_REGEX.test(m.content));
  if (recentBusyMsgs.length > 0) {
    const latestBusy = recentBusyMsgs[recentBusyMsgs.length - 1];
    const deferTarget = latestBusy.timestamp + BUSY_DEFER_MS;
    if (deferTarget > nowMs) {
      return {
        state: 'busy_deferred',
        deferUntil: Math.max(deferTarget, nowMs + 15 * 60 * 1000),
      };
    }
  }

  // Respect active conversation — don't interrupt if the user chatted very recently
  if (nowMs - latestUser.timestamp < RECENT_CHAT_GRACE_MS) {
    return {
      state: 'recent_chat',
      deferUntil: latestUser.timestamp + Math.min(intervalMs, 60 * 60 * 1000),
    };
  }

  // Check sad / low-mood cues in the last 3 user messages within 24 hours
  const hasSadCue = userMessages
    .slice(-3)
    .some((m) => nowMs - m.timestamp <= SAD_WINDOW_MS && SAD_CUE_REGEX.test(m.content));
  if (hasSadCue) {
    return { state: 'thoughtful_support', deferUntil: null };
  }

  return { state: 'normal', deferUntil: null };
}

const ALLOWED_PUSH_DOMAINS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
  'push.samsungosp.com',
  'push.services.opera.com',
];

export function isValidClientId(clientId: unknown): clientId is string {
  return (
    typeof clientId === 'string' &&
    /^[a-zA-Z0-9_-]{3,80}$/.test(clientId) &&
    !RESERVED_CLIENT_KEYS.has(clientId)
  );
}

export function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length < 12 || endpoint.length > 2048) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.includes(':') ||
    host.startsWith('[') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  ) {
    return false;
  }

  return ALLOWED_PUSH_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

function getClientRecord(
  store: SchedulerStoreFile,
  clientId: string
): ClientSchedulerRecord | undefined {
  if (!isValidClientId(clientId)) return undefined;
  return Object.prototype.hasOwnProperty.call(store.clients, clientId)
    ? store.clients[clientId]
    : undefined;
}

function ensureStore(): SchedulerStoreFile {
  if (storeCache) return storeCache;

  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8')) as Partial<SchedulerStoreFile>;
      if (parsed.vapidKeys?.publicKey && parsed.vapidKeys?.privateKey) {
        const safeClients = Object.create(null) as Record<string, ClientSchedulerRecord>;
        if (parsed.clients && typeof parsed.clients === 'object') {
          for (const [k, v] of Object.entries(parsed.clients)) {
            if (isValidClientId(k) && v && typeof v === 'object') {
              safeClients[k] = v;
            }
          }
        }
        storeCache = {
          vapidKeys: parsed.vapidKeys,
          clients: safeClients,
        };
        configureWebPush(storeCache.vapidKeys);
        return storeCache;
      }
    } catch {
      // recreate below if corrupted
    }
  }

  const envPub = process.env.VAPID_PUBLIC_KEY;
  const envPriv = process.env.VAPID_PRIVATE_KEY;
  const vapidKeys =
    envPub && envPriv
      ? { publicKey: envPub, privateKey: envPriv }
      : webpush.generateVAPIDKeys();

  storeCache = {
    vapidKeys,
    clients: Object.create(null) as Record<string, ClientSchedulerRecord>,
  };
  configureWebPush(vapidKeys);
  persistStore();
  return storeCache;
}

function configureWebPush(keys: { publicKey: string; privateKey: string }) {
  const contact = process.env.VAPID_SUBJECT || 'mailto:support@rira.local';
  webpush.setVapidDetails(contact, keys.publicKey, keys.privateKey);
}

function persistStore() {
  if (!storeCache) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(storeCache, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.error('Failed to persist scheduler store:', err);
  }
}

export function getVapidPublicKey(): string {
  return ensureStore().vapidKeys.publicKey;
}

function getLocalClock(now: Date, timeZone: string): {
  hour: number;
  minute: number;
  dateKey: string;
} {
  let tz = timeZone || 'UTC';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(now);
  } catch {
    tz = 'UTC';
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const dateKey = `${get('year')}-${get('month')}-${get('day')}`;
  return { hour, minute, dateKey };
}

function parseHhMm(hhmm: string, fallbackMinutes: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!match) return fallbackMinutes;
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return h * 60 + m;
}

export function isInQuietHours(
  now: Date,
  schedule: ScheduleSettings
): { inQuietHours: boolean; minutesUntilEnd: number } {
  if (!schedule.quietHoursEnabled) {
    return { inQuietHours: false, minutesUntilEnd: 0 };
  }

  const { hour, minute } = getLocalClock(now, schedule.timezone);
  const nowMins = hour * 60 + minute;
  const startMins = parseHhMm(schedule.quietStart, 23 * 60);
  const endMins = parseHhMm(schedule.quietEnd, 7 * 60 + 30);

  if (startMins === endMins) {
    return { inQuietHours: false, minutesUntilEnd: 0 };
  }

  if (startMins > endMins) {
    // Overnight window e.g. 23:00 -> 07:30
    const active = nowMins >= startMins || nowMins < endMins;
    if (!active) return { inQuietHours: false, minutesUntilEnd: 0 };
    const minutesUntilEnd =
      nowMins >= startMins ? 24 * 60 - nowMins + endMins : endMins - nowMins;
    return { inQuietHours: true, minutesUntilEnd };
  }

  // Same-day window e.g. 13:00 -> 15:00
  const active = nowMins >= startMins && nowMins < endMins;
  if (!active) return { inQuietHours: false, minutesUntilEnd: 0 };
  return { inQuietHours: true, minutesUntilEnd: endMins - nowMins };
}

function getFrequencyConfig(
  freq: FrequencyMode,
  charSched?: CharacterScheduleConfig
): {
  intervalScale: number;
  dailyCap: number;
} {
  if (freq === 'hourly' || charSched?.fixedIntervalMode) {
    const mins = Math.max(15, Math.min(720, Number(charSched?.intervalMinutes) || 60));
    return {
      intervalScale: 1.0,
      dailyCap: Math.max(6, Math.min(48, Math.ceil(1440 / mins))),
    };
  }
  if (freq === 'low') return { intervalScale: 1.5, dailyCap: 2 };
  if (freq === 'frequent') return { intervalScale: 0.6, dailyCap: 8 };
  return { intervalScale: 1.0, dailyCap: 4 };
}

export function computeNextScheduledAt(
  nowMs: number,
  charSched: CharacterScheduleConfig,
  schedule: ScheduleSettings,
  initialOffsetMinutes = 0
): number {
  let delayMinutes: number;
  if (schedule.notificationFrequency === 'hourly' || charSched.fixedIntervalMode) {
    const exactMins = Math.max(15, Math.min(720, Number(charSched.intervalMinutes) || 60));
    delayMinutes = initialOffsetMinutes > 0 ? initialOffsetMinutes : exactMins;
  } else {
    const { intervalScale } = getFrequencyConfig(schedule.notificationFrequency, charSched);
    const minM = Math.max(15, Math.round(charSched.minIntervalMinutes * intervalScale));
    const maxM = Math.max(minM + 10, Math.round(charSched.maxIntervalMinutes * intervalScale));
    delayMinutes = minM + Math.random() * (maxM - minM);
  }

  const candidateMs = nowMs + Math.round(delayMinutes * 60 * 1000);
  const candidateDate = new Date(candidateMs);
  const quiet = isInQuietHours(candidateDate, schedule);
  if (quiet.inQuietHours) {
    const bufferMins = initialOffsetMinutes > 0 ? 12 : 3;
    return candidateMs + (quiet.minutesUntilEnd + bufferMins) * 60 * 1000;
  }

  return candidateMs;
}

function determineTimeSlot(
  now: Date,
  charSched: CharacterScheduleConfig,
  timeZone: string
): TimeSlot | null {
  const { hour } = getLocalClock(now, timeZone);

  let naturalSlot: 'morning' | 'afternoon' | 'evening' | 'night';
  if (hour >= 5 && hour < 12) naturalSlot = 'morning';
  else if (hour >= 12 && hour < 17) naturalSlot = 'afternoon';
  else if (hour >= 17 && hour < 21) naturalSlot = 'evening';
  else naturalSlot = 'night';

  const slotEnabledMap = {
    morning: charSched.morningEnabled,
    afternoon: charSched.afternoonEnabled,
    evening: charSched.eveningEnabled,
    night: charSched.nightEnabled,
  };

  if (slotEnabledMap[naturalSlot]) {
    if (charSched.spontaneousEnabled && Math.random() < 0.32) {
      return 'spontaneous';
    }
    return naturalSlot;
  }

  if (charSched.spontaneousEnabled) {
    return 'spontaneous';
  }

  return null;
}

function buildProactiveSystemInstruction(
  record: ClientSchedulerRecord,
  characterId: CharacterSlot,
  slot: TimeSlot,
  smartState: SmartFriendshipState = 'normal'
): string {
  const char = record.characters[characterId];
  const memories = record.memories[characterId] || [];
  const recentProactive = record.recentProactive[characterId] || [];
  const recentChat = (record.recentHistory[characterId] || []).slice(-8);

  const effectiveLang =
    char.preferredLanguage && char.preferredLanguage !== 'auto'
      ? char.preferredLanguage
      : record.preferredLanguage || 'auto';

  const langHint =
    effectiveLang === 'bengali'
      ? 'Write naturally in modern Bengali script (বাংলা).'
      : effectiveLang === 'banglish'
        ? 'Write naturally in everyday Banglish using ONLY Roman/Latin letters (do NOT mix Bengali Unicode script characters, e.g., "Oi, tor ajker exam preparation kemon holo?", "Ajke ekta funny jinis mone porlo!", "Ki re, aj eto chupchap keno?").'
        : effectiveLang === 'hindi'
          ? 'Write naturally in Hindi / Hinglish.'
          : effectiveLang === 'english'
            ? 'Write naturally in warm, casual English.'
            : 'Match the user’s natural language across Bengali (বাংলা), Banglish, Hindi/Hinglish, and English. Feel free to mix warm Banglish or English casually if they use both.';

  const romanceLevel: RomanceIntensity =
    char.romanceIntensity === 'off' ||
    char.romanceIntensity === 'subtle' ||
    char.romanceIntensity === 'playful' ||
    char.romanceIntensity === 'romantic'
      ? char.romanceIntensity
      : 'playful';

  const hasMemoriesOrTopics = memories.length > 0 || recentChat.length > 0;
  const romanticAngles =
    romanceLevel === 'romantic'
      ? [
          'CUTE ROMANTIC MESSAGE: Send a short, genuinely affectionate, heart-melting note—a sweet compliment, cute nickname, or spontaneous "just smiled thinking of you" energy (never cheesy essays or fake physical claims).',
          'PLAYFUL FLIRT / SHY TEASE: Start a cute, lightly flirty or shy teasing moment—warm, charming, respectful, and smiling.',
        ]
      : romanceLevel === 'playful'
        ? [
            'SPONTANEOUS CUTE FLIRT: Drop a light, charming, playfully flirty check-in or cute teasing compliment (natural, breezy, never forced).',
          ]
        : romanceLevel === 'subtle'
          ? [
              'SUBTLE SWEET COMPLIMENT: Slip a soft, understated warm compliment or gentle affectionate thought into a casual check-in.',
            ]
          : [];

  const initiativeAngles = [
    'MOOD & EMOTIONAL CHECK-IN: Ask gently and warmly how their mood, energy, or headspace is right now—sound like a caring best friend noticing them, never a survey.',
    'FOOD & HYDRATION CHECK: Naturally check if they have eaten properly or had enough water this hour—keep it cozy, brief, and caring.',
    'SLEEP & REST CHECK: Gently ask about how rested they feel, whether they slept well, or remind them to unclench their shoulders and take a short break.',
    'DAILY ACTIVITY CHECK-IN: Ask casually about what they are doing right now—work, study, music, chores, or chilling.',
    'CLEAN JOKE OR PLAYFUL TEASE: Share a genuinely funny, fresh, respectful short joke, witty pun, or cute lighthearted tease that fits your persona.',
    'SHORT MICRO-STORY: Tell a charming, original 1–2 sentence tiny imaginative or funny thought/observation (never claim it happened to you physically in the real world).',
    'INTERESTING TOPIC / FUN FACT: Drop one genuinely surprising fact or cool random topic (music, science, movies, space, everyday psychology) to spark curiosity.',
    ...romanticAngles,
    ...(hasMemoriesOrTopics
      ? [
          'MEMORY / PREVIOUS CONVERSATION CALLBACK (ONLY using real facts in the memories or recent chat below—NEVER invent anything): Follow up naturally on something real they talked about earlier.',
        ]
      : []),
  ];
  const chosenInitiative =
    smartState === 'thoughtful_support'
      ? 'THOUGHTFUL SUPPORT MODE (USER FELT LOW, SAD, STRESSED, OR TIRED RECENTLY): Check on them extra gently and warmly—no loud jokes, teasing, or forced flirting. Show quiet tender care, ask softly how their heart/head is doing (or if they got a little rest/food), and remind them there is zero pressure to reply fast.'
      : initiativeAngles[
          (recentProactive.length + recentChat.length + (characterId === 'female' ? 3 : 0)) %
            initiativeAngles.length
        ];

  const slotGuidance: Record<TimeSlot, string> = {
    morning:
      'It is MORNING for your friend. Send a fresh morning check-in—warm, varied, and never a generic "Good morning, how are you?".',
    afternoon:
      'It is AFTERNOON for your friend. Send a casual midday ping—about food, work/study energy, a funny thought, or something from past chat.',
    evening:
      'It is EVENING for your friend. Send a relaxed evening message—winding down, music/movie vibe, or checking how today actually went.',
    night:
      'It is NIGHT for your friend. Send a calm, cozy late-evening check-in—quiet talks, late-night thoughts, playlist chat, or checking if they are sleeping on time.',
    spontaneous:
      'Send a SPONTANEOUS best-friend ping—spark curiosity, share a fun fact or joke, start a mini-game, or follow up on a real memory.',
  };

  const personaLine =
    characterId === 'male'
      ? `You are ${char.name}, the user's grounded, witty, caring, loyal, playful MALE AI best friend (casual bro/best-mate vibe, natural dry humor, steady warmth).`
      : `You are ${char.name}, the user's warm, expressive, sweet, witty, emotionally intuitive FEMALE AI best friend (cozy, affectionate, playful teasing, gentle care).`;

  const formatSchedulerMemories = (items: MemorySnapshot[]): string => {
    if (items.length === 0) return 'No saved memories yet — NEVER invent fake past events or preferences.';
    const prioritized = [...items]
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
      .slice(0, 32);
    const groups: Array<{ label: string; cats: string[] }> = [
      { label: 'Personal & Preferences', cats: ['Personal', 'Preferences'] },
      { label: 'Favourites & Interests', cats: ['Favorites', 'Interests'] },
      { label: 'Special Dates & Events', cats: ['Events'] },
      { label: 'Relationship & Inside Jokes', cats: ['Emotional', 'Inside Jokes'] },
      { label: 'Ongoing Topics & Past Moments', cats: ['Conversations', 'Goals', 'Moments'] },
    ];
    const used = new Set<number>();
    const out: string[] = [];
    for (const g of groups) {
      const lines: string[] = [];
      prioritized.forEach((m, idx) => {
        if (!used.has(idx) && g.cats.includes(m.category)) {
          used.add(idx);
          lines.push(`- ${m.pinned ? '[Pinned] ' : ''}${m.content}`);
        }
      });
      if (lines.length > 0) out.push(`${g.label}:\n${lines.join('\n')}`);
    }
    const rest = prioritized
      .filter((_m, idx) => !used.has(idx))
      .map((m) => `- [${m.category}] ${m.content}`);
    if (rest.length > 0) out.push(`Other Notes:\n${rest.join('\n')}`);
    return out.join('\n');
  };

  const memoryBlock = formatSchedulerMemories(memories);

  const recentAssistantLines = [
    ...recentProactive.slice(-16),
    ...recentChat.filter((m) => m.role === 'assistant').map((m) => m.content),
  ].slice(-18);

  const styleProfile = record.styleProfiles?.[characterId];
  const styleBlock =
    styleProfile && styleProfile.enabled && styleProfile.styleSummary
      ? [
          '',
          `PERSONALIZED COMMUNICATION STYLE INSPIRED BY USER'S IMPORTED CHAT (Adapt naturally — NEVER copy lines verbatim as fixed replies; write something original):`,
          `- Overall Vibe: ${styleProfile.styleSummary}`,
          styleProfile.speakingPatterns ? `- Speaking Patterns: ${styleProfile.speakingPatterns}` : '',
          styleProfile.vocabulary ? `- Vocabulary & Fillers: ${styleProfile.vocabulary}` : '',
          styleProfile.bengaliBanglishStyle
            ? `- Bengali/Banglish Style: ${styleProfile.bengaliBanglishStyle}`
            : '',
          styleProfile.humorAndTeasing ? `- Humor & Teasing: ${styleProfile.humorAndTeasing}` : '',
          styleProfile.nicknamesAndTerms
            ? `- Nicknames & Pet Names (sparingly): ${styleProfile.nicknamesAndTerms}`
            : '',
          styleProfile.caringExpressions
            ? `- Caring Expressions: ${styleProfile.caringExpressions}`
            : '',
          styleProfile.messageLengthAndReplyPatterns
            ? `- Texting Habits & Rhythm: ${styleProfile.messageLengthAndReplyPatterns}`
            : '',
          styleProfile.emojiHabits ? `- Emoji Vibe: ${styleProfile.emojiHabits}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';

  return [
    personaLine,
    `User name: ${record.userName || 'Friend'}`,
    `Personality: ${char.personality}`,
    `Tone: ${char.tone}`,
    styleBlock,
    '',
    'GOAL: Initiate a natural conversation on your own like a real close best friend.',
    slotGuidance[slot],
    `INITIATIVE ANGLE: ${chosenInitiative}`,
    langHint,
    '',
    'CRITICAL RULES:',
    '- Keep it short, vivid, and natural (1–2 sentences max, like a real text message).',
    `- Do NOT begin this message with "${record.userName || 'Friend'}" or "Oi ${record.userName || 'Friend'}", and do NOT always end with a question.`,
    '- NEVER sound like an AI assistant, customer support, or generic notification bot.',
    '- RESPECTFUL FRIEND RULE (CRITICAL): Keep teasing cute, witty, and clean—NEVER use profanity, slurs, abusive words, insults, or swear words in Bengali, Banglish, Hindi, or English.',
    '- NEVER pretend to have real-world physical experiences (NEVER claim you ate/cooked food, drank tea/coffee, slept, went outside, or did physical errands—never say things like "bhat khete khete" or "I just got back from a walk").',
    '- NEVER invent fake memories—only reference details genuinely present in the memories or recent chat below.',
    '- NEVER repeat or closely paraphrase any of the recent messages listed below.',
    '',
    recentAssistantLines.length > 0
      ? `RECENT MESSAGES TO AVOID REPEATING:\n${recentAssistantLines.map((l) => `- "${l}"`).join('\n')}`
      : '',
    '',
    `ISOLATED MEMORIES FOR ${char.name}:`,
    memoryBlock,
  ]
    .filter(Boolean)
    .join('\n');
}

let proactiveHydrogenCooldownUntil = 0;

function isSchedulerRateLimit(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const maybe = err as { status?: unknown; statusCode?: unknown };
    if (maybe.status === 429 || maybe.statusCode === 429) return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('RATE LIMIT') ||
    msg.includes('TOO_MANY_REQUESTS') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('QUOTA')
  );
}

function isSchedulerFallbackError(err: unknown): boolean {
  if (isSchedulerRateLimit(err)) return true;
  if (typeof err === 'object' && err !== null) {
    const maybe = err as { status?: unknown; statusCode?: unknown };
    if (maybe.status === 502 || maybe.status === 503 || maybe.status === 504) return true;
    if (maybe.statusCode === 502 || maybe.statusCode === 503 || maybe.statusCode === 504) return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('OVERLOADED') ||
    msg.includes('DEADLINE_EXCEEDED')
  );
}

function normalizeForSimilarity(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\p{Extended_Pictographic}\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsProfanity(text: string): boolean {
  return /\b(bokachoda|boka\s*choda|khankir|madarchod|behenchod|chutiya|gandu|harami|banchod|randi|fuck|fucking|shithead|asshole|bitch|bastard)\b/i.test(
    text
  );
}

function isTooSimilarToRecent(candidate: string, recentList: string[]): boolean {
  const normCand = normalizeForSimilarity(candidate);
  if (!normCand) return false;
  const candTokens = new Set(normCand.split(' ').filter((w) => w.length > 1));
  const candPrefix = normCand.slice(0, 32);

  for (const prevRaw of recentList) {
    const normPrev = normalizeForSimilarity(prevRaw);
    if (!normPrev) continue;
    if (normCand === normPrev) return true;
    if (candPrefix.length >= 22 && normPrev.startsWith(candPrefix)) return true;

    const prevTokens = new Set(normPrev.split(' ').filter((w) => w.length > 1));
    if (candTokens.size >= 4 && prevTokens.size >= 4) {
      let overlap = 0;
      for (const tok of candTokens) {
        if (prevTokens.has(tok)) overlap += 1;
      }
      const union = candTokens.size + prevTokens.size - overlap;
      if (union > 0 && overlap / union >= 0.56) {
        return true;
      }
    }
  }
  return false;
}

async function callProactiveModel(
  ai: GoogleGenAI,
  systemInstruction: string,
  promptText: string
): Promise<string> {
  let interaction: Awaited<ReturnType<typeof ai.interactions.create>>;
  const useFallbackFirst = Date.now() < proactiveHydrogenCooldownUntil;
  if (useFallbackFirst) {
    interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: promptText,
        system_instruction: systemInstruction,
        store: false,
      },
      { timeout_ms: 20_000, retries: { strategy: 'none' } }
    );
  } else {
    try {
      interaction = await ai.interactions.create(
        {
          model: 'gemini-4-hydrogen',
          input: promptText,
          system_instruction: systemInstruction,
          generation_config: {
            thinking_level: 'low',
          },
          store: false,
        },
        { timeout_ms: 20_000, retries: { strategy: 'none' } }
      );
    } catch (err) {
      if (isSchedulerFallbackError(err)) {
        const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
        proactiveHydrogenCooldownUntil =
          Date.now() +
          (isSchedulerRateLimit(err)
            ? msg.includes('per day')
              ? 60 * 60_000
              : 10 * 60_000
            : 3 * 60_000);
        interaction = await ai.interactions.create(
          {
            model: 'gemini-3.5-flash-lite',
            input: promptText,
            system_instruction: systemInstruction,
            store: false,
          },
          { timeout_ms: 20_000, retries: { strategy: 'none' } }
        );
      } else {
        throw err;
      }
    }
  }

  let text = (interaction.output_text || '').trim();
  if (!text && Array.isArray(interaction.steps)) {
    text = interaction.steps
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => s.content || [])
      .filter((c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('')
      .trim();
  }
  return text
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/^["']|["']$/g, '')
    .trim();
}

async function generateProactiveMessage(
  ai: GoogleGenAI,
  record: ClientSchedulerRecord,
  characterId: CharacterSlot,
  slot: TimeSlot,
  smartState: SmartFriendshipState = 'normal'
): Promise<string> {
  const recentChat = (record.recentHistory[characterId] || []).slice(-12);
  const transcript =
    recentChat.length > 0
      ? recentChat
          .map(
            (m) =>
              `${m.role === 'user' ? record.userName || 'Friend' : record.characters[characterId].name}: ${m.content}`
          )
          .join('\n')
      : '(No recent messages yet)';

  const systemInstruction = buildProactiveSystemInstruction(record, characterId, slot, smartState);

  const promptText = [
    'Recent conversation context:',
    transcript,
    '',
    `Write one fresh, natural ${slot} check-in message from ${record.characters[characterId].name} to ${record.userName || 'Friend'}. Return ONLY the message text.`,
  ].join('\n');

  const otherCid: CharacterSlot = characterId === 'male' ? 'female' : 'male';
  const comparePool = [
    ...(record.recentProactive[characterId] || []).slice(-24),
    ...(record.recentProactive[otherCid] || []).slice(-8),
    ...recentChat.filter((m) => m.role === 'assistant').map((m) => m.content),
  ];

  let text = await callProactiveModel(ai, systemInstruction, promptText);
  if (!text) {
    throw new Error('Gemini returned an empty proactive message.');
  }

  // Regenerate once if draft contains profanity or closely repeats a recent check-in
  if (containsProfanity(text) || isTooSimilarToRecent(text, comparePool)) {
    const retryPrompt = [
      promptText,
      '',
      containsProfanity(text)
        ? 'IMPORTANT: Rewrite cleanly with ZERO profanity, slurs, or rude insults. Keep the teasing sweet, warm, witty, and respectful like a caring best friend.'
        : `IMPORTANT: Your first draft ("${text}") sounded too similar to a previous message. Write a completely fresh, original check-in on a different topic—such as a clean joke, surprising fun fact, short story, food/sleep check, or warm mood check—without reusing words or openers from earlier messages.`,
    ].join('\n');
    const retryText = await callProactiveModel(ai, systemInstruction, retryPrompt);
    if (retryText && !containsProfanity(retryText)) {
      text = retryText;
    }
  }

  return text;
}

async function sendWebPushToClient(
  record: ClientSchedulerRecord,
  character: CharacterSnapshot,
  message: DeliveredProactiveMessage
): Promise<number> {
  if (record.schedule.notificationsPaused) return 0;
  if (!record.pushSubscriptions || record.pushSubscriptions.length === 0) return 0;

  const payload = JSON.stringify({
    title: character.name,
    body: message.content,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: `mbf-${character.id}`,
    data: {
      characterId: character.id,
      url: `/?chat=${character.id}`,
    },
  });

  let sentCount = 0;
  const validSubs: webpush.PushSubscription[] = [];

  for (const sub of record.pushSubscriptions) {
    if (!isValidPushEndpoint(sub?.endpoint)) {
      continue;
    }
    try {
      await webpush.sendNotification(sub, payload, { TTL: 3600, urgency: 'normal' });
      sentCount += 1;
      validSubs.push(sub);
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        // Subscription expired or unsubscribed
      } else {
        validSubs.push(sub);
        console.error('Web Push delivery error:', err);
      }
    }
  }

  record.pushSubscriptions = validSubs;
  return sentCount;
}

export function registerClientSchedule(payload: {
  clientId: string;
  userName: string;
  preferredLanguage: string;
  schedule: ScheduleSettings;
  characters: Record<CharacterSlot, CharacterSnapshot>;
  histories?: Partial<Record<CharacterSlot, HistorySnapshot[]>>;
  memories?: Partial<Record<CharacterSlot, MemorySnapshot[]>>;
  styleProfiles?: Partial<Record<CharacterSlot, StyleProfileSnapshot | null>>;
}): ScheduleSettings {
  if (!isValidClientId(payload.clientId)) {
    throw new Error('Invalid clientId.');
  }
  const store = ensureStore();
  const existing = getClientRecord(store, payload.clientId);
  const nowMs = Date.now();
  const { dateKey } = getLocalClock(new Date(nowMs), payload.schedule.timezone);

  const timingOrQuietChanged =
    !existing ||
    existing.schedule.notificationFrequency !== payload.schedule.notificationFrequency ||
    existing.schedule.quietHoursEnabled !== payload.schedule.quietHoursEnabled ||
    existing.schedule.quietStart !== payload.schedule.quietStart ||
    existing.schedule.quietEnd !== payload.schedule.quietEnd ||
    existing.schedule.timezone !== payload.schedule.timezone;

  const sanitizeCharacter = (cid: CharacterSlot): CharacterSnapshot => {
    const raw = payload.characters[cid];
    return {
      id: cid,
      name: String(raw?.name || (cid === 'male' ? 'Aarav' : 'Ananya')).trim().slice(0, 40) || (cid === 'male' ? 'Aarav' : 'Ananya'),
      gender: cid,
      personality: String(raw?.personality || 'Calm, caring best friend').slice(0, 400),
      tone: String(raw?.tone || 'Warm and natural').slice(0, 120),
      bio: String(raw?.bio || '').slice(0, 500),
      preferredLanguage: String(raw?.preferredLanguage || 'auto').slice(0, 24),
      romanceIntensity:
        raw?.romanceIntensity === 'off' ||
        raw?.romanceIntensity === 'subtle' ||
        raw?.romanceIntensity === 'playful' ||
        raw?.romanceIntensity === 'romantic'
          ? raw.romanceIntensity
          : 'playful',
    };
  };

  const sanitizeHistory = (items?: HistorySnapshot[]): HistorySnapshot[] | undefined => {
    if (!Array.isArray(items)) return undefined;
    return items
      .filter(
        (h): h is HistorySnapshot =>
          Boolean(h) &&
          (h.role === 'user' || h.role === 'assistant') &&
          typeof h.content === 'string' &&
          h.content.trim().length > 0
      )
      .slice(-24)
      .map((h) => ({
        role: h.role,
        content: h.content.slice(0, 4000),
        timestamp: Number(h.timestamp) || nowMs,
      }));
  };

  const sanitizeMemories = (items?: MemorySnapshot[]): MemorySnapshot[] | undefined => {
    if (!Array.isArray(items)) return undefined;
    return items
      .filter(
        (m): m is MemorySnapshot =>
          Boolean(m) && typeof m.content === 'string' && m.content.trim().length > 0
      )
      .slice(0, 50)
      .map((m) => ({
        content: m.content.slice(0, 600),
        category: String(m.category || 'Personal').slice(0, 40),
        pinned: Boolean(m.pinned),
      }));
  };

  const sanitizeStyleProfile = (
    raw: StyleProfileSnapshot | null | undefined
  ): StyleProfileSnapshot | null | undefined => {
    if (raw === null) return null;
    if (!raw || typeof raw !== 'object' || typeof raw.styleSummary !== 'string') return undefined;
    const summary = raw.styleSummary.trim().slice(0, 500);
    if (!summary) return null;
    return {
      enabled: raw.enabled !== false,
      speakerLabel: String(raw.speakerLabel || 'Imported Style').slice(0, 60),
      fileName: String(raw.fileName || 'chat.txt').slice(0, 120),
      messageCountAnalyzed: Math.max(0, Math.min(1_000_000, Number(raw.messageCountAnalyzed) || 0)),
      avgWordsPerMessage: Math.max(0, Math.min(500, Number(raw.avgWordsPerMessage) || 0)),
      speakingPatterns: String(raw.speakingPatterns || '').slice(0, 400),
      vocabulary: String(raw.vocabulary || '').slice(0, 400),
      bengaliBanglishStyle: String(raw.bengaliBanglishStyle || '').slice(0, 400),
      humorAndTeasing: String(raw.humorAndTeasing || '').slice(0, 350),
      caringExpressions: String(raw.caringExpressions || '').slice(0, 350),
      emotionalCommunication: String(raw.emotionalCommunication || '').slice(0, 350),
      messageLengthAndReplyPatterns: String(raw.messageLengthAndReplyPatterns || '').slice(0, 350),
      nicknamesAndTerms: String(raw.nicknamesAndTerms || '').slice(0, 250),
      emojiHabits: String(raw.emojiHabits || '').slice(0, 200),
      styleSummary: summary,
      importedAt: Math.max(1, Number(raw.importedAt) || nowMs),
    };
  };

  const buildCharSched = (cid: CharacterSlot): CharacterScheduleConfig => {
    const incomingRaw = payload.schedule.characters[cid];
    const safeInterval = Math.min(
      720,
      Math.max(15, Math.round(Number(incomingRaw?.intervalMinutes) || 60))
    );
    const incoming: CharacterScheduleConfig = {
      enabled: Boolean(incomingRaw?.enabled),
      intervalMinutes: safeInterval,
      fixedIntervalMode:
        typeof incomingRaw?.fixedIntervalMode === 'boolean'
          ? incomingRaw.fixedIntervalMode
          : true,
      morningEnabled: Boolean(incomingRaw?.morningEnabled),
      afternoonEnabled: Boolean(incomingRaw?.afternoonEnabled),
      eveningEnabled: Boolean(incomingRaw?.eveningEnabled),
      nightEnabled: Boolean(incomingRaw?.nightEnabled),
      spontaneousEnabled: Boolean(incomingRaw?.spontaneousEnabled),
      minIntervalMinutes: Math.min(1440, Math.max(15, Number(incomingRaw?.minIntervalMinutes) || 60)),
      maxIntervalMinutes: Math.min(2880, Math.max(25, Number(incomingRaw?.maxIntervalMinutes) || 90)),
      nextScheduledAt:
        typeof incomingRaw?.nextScheduledAt === 'number' && Number.isFinite(incomingRaw.nextScheduledAt)
          ? incomingRaw.nextScheduledAt
          : null,
      lastSentAt:
        typeof incomingRaw?.lastSentAt === 'number' && Number.isFinite(incomingRaw.lastSentAt)
          ? incomingRaw.lastSentAt
          : null,
    };
    const prev = existing?.schedule.characters[cid];
    let nextAt = prev?.nextScheduledAt ?? incoming.nextScheduledAt ?? null;

    const charTimingChanged =
      !prev ||
      prev.enabled !== incoming.enabled ||
      prev.intervalMinutes !== incoming.intervalMinutes ||
      prev.fixedIntervalMode !== incoming.fixedIntervalMode ||
      prev.minIntervalMinutes !== incoming.minIntervalMinutes ||
      prev.maxIntervalMinutes !== incoming.maxIntervalMinutes ||
      prev.morningEnabled !== incoming.morningEnabled ||
      prev.afternoonEnabled !== incoming.afternoonEnabled ||
      prev.eveningEnabled !== incoming.eveningEnabled ||
      prev.nightEnabled !== incoming.nightEnabled ||
      prev.spontaneousEnabled !== incoming.spontaneousEnabled;

    if (payload.schedule.autoMessagesEnabled && incoming.enabled) {
      const fallsInQuiet =
        nextAt !== null && isInQuietHours(new Date(nextAt), payload.schedule).inQuietHours;
      if (
        !nextAt ||
        nextAt < nowMs - 60_000 ||
        timingOrQuietChanged ||
        charTimingChanged ||
        fallsInQuiet
      ) {
        // Gently stagger initial female check-in by half an interval when both friends initialize together
        const stagger =
          !prev && cid === 'female' && payload.schedule.characters.male?.enabled
            ? Math.max(15, Math.round(safeInterval / 2))
            : 0;
        nextAt = computeNextScheduledAt(nowMs, incoming, payload.schedule, stagger);
      }
    } else {
      nextAt = null;
    }

    return {
      ...incoming,
      lastSentAt: prev?.lastSentAt ?? incoming.lastSentAt ?? null,
      nextScheduledAt: nextAt,
    };
  };

  const safeFreq: FrequencyMode =
    payload.schedule.notificationFrequency === 'low' ||
    payload.schedule.notificationFrequency === 'frequent' ||
    payload.schedule.notificationFrequency === 'balanced' ||
    payload.schedule.notificationFrequency === 'hourly'
      ? payload.schedule.notificationFrequency
      : 'hourly';

  const maleSched = buildCharSched('male');
  const femaleSched = buildCharSched('female');

  // Ensure both friends never land on the exact same scheduled minute
  if (
    payload.schedule.autoMessagesEnabled &&
    maleSched.enabled &&
    femaleSched.enabled &&
    maleSched.nextScheduledAt &&
    femaleSched.nextScheduledAt &&
    Math.abs(maleSched.nextScheduledAt - femaleSched.nextScheduledAt) < MIN_CHARACTER_GAP_MS
  ) {
    const bumped = maleSched.nextScheduledAt + MIN_CHARACTER_GAP_MS + 5 * 60 * 1000;
    femaleSched.nextScheduledAt = bumped;
  }

  const mergedSchedule: ScheduleSettings = {
    autoMessagesEnabled: Boolean(payload.schedule.autoMessagesEnabled),
    notificationsPaused: Boolean(payload.schedule.notificationsPaused),
    quietHoursEnabled: Boolean(payload.schedule.quietHoursEnabled),
    quietStart: String(payload.schedule.quietStart || '23:00').slice(0, 8),
    quietEnd: String(payload.schedule.quietEnd || '07:30').slice(0, 8),
    timezone: String(payload.schedule.timezone || 'UTC').slice(0, 64),
    notificationFrequency: safeFreq,
    characters: {
      male: maleSched,
      female: femaleSched,
    },
  };

  const updatedRecord: ClientSchedulerRecord = {
    clientId: payload.clientId,
    userName: (payload.userName || 'Friend').slice(0, 60),
    preferredLanguage: (payload.preferredLanguage || 'auto').slice(0, 24),
    schedule: mergedSchedule,
    characters: {
      male: sanitizeCharacter('male'),
      female: sanitizeCharacter('female'),
    },
    recentHistory: {
      male: sanitizeHistory(payload.histories?.male) ?? existing?.recentHistory.male ?? [],
      female: sanitizeHistory(payload.histories?.female) ?? existing?.recentHistory.female ?? [],
    },
    memories: {
      male: sanitizeMemories(payload.memories?.male) ?? existing?.memories.male ?? [],
      female: sanitizeMemories(payload.memories?.female) ?? existing?.memories.female ?? [],
    },
    styleProfiles: {
      male: (() => {
        const s = sanitizeStyleProfile(payload.styleProfiles?.male);
        return s !== undefined ? s : existing?.styleProfiles?.male ?? null;
      })(),
      female: (() => {
        const s = sanitizeStyleProfile(payload.styleProfiles?.female);
        return s !== undefined ? s : existing?.styleProfiles?.female ?? null;
      })(),
    },
    recentProactive: existing?.recentProactive || { male: [], female: [] },
    pendingDelivery: existing?.pendingDelivery || { male: [], female: [] },
    dailyCountDate: existing?.dailyCountDate === dateKey ? dateKey : dateKey,
    dailyCounts:
      existing?.dailyCountDate === dateKey
        ? existing.dailyCounts
        : { male: 0, female: 0 },
    pushSubscriptions: existing?.pushSubscriptions || [],
    updatedAt: nowMs,
  };

  store.clients[payload.clientId] = updatedRecord;

  const clientIds = Object.keys(store.clients);
  if (clientIds.length > MAX_STORED_CLIENTS) {
    clientIds
      .sort((a, b) => (store.clients[a]?.updatedAt || 0) - (store.clients[b]?.updatedAt || 0))
      .slice(0, clientIds.length - MAX_STORED_CLIENTS)
      .forEach((oldestId) => {
        delete store.clients[oldestId];
      });
  }

  persistStore();
  return mergedSchedule;
}

export function addPushSubscription(
  clientId: string,
  subscription: webpush.PushSubscription
): number {
  if (!isValidPushEndpoint(subscription?.endpoint)) {
    return 0;
  }
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) return 0;

  const filtered = record.pushSubscriptions.filter(
    (s) => s.endpoint !== subscription.endpoint
  );
  filtered.push(subscription);
  record.pushSubscriptions = filtered.slice(-MAX_SUBSCRIPTIONS_PER_CLIENT);
  persistStore();
  return record.pushSubscriptions.length;
}

export function removePushSubscription(clientId: string, endpoint: string): number {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) return 0;

  record.pushSubscriptions = record.pushSubscriptions.filter((s) => s.endpoint !== endpoint);
  persistStore();
  return record.pushSubscriptions.length;
}

export function syncClientMessages(clientId: string): {
  schedule: ScheduleSettings | null;
  pendingMessages: Record<CharacterSlot, DeliveredProactiveMessage[]>;
  pushSubscriptionsCount: number;
} {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) {
    return {
      schedule: null,
      pendingMessages: { male: [], female: [] },
      pushSubscriptionsCount: 0,
    };
  }

  return {
    schedule: record.schedule,
    pendingMessages: {
      male: [...(record.pendingDelivery.male || [])],
      female: [...(record.pendingDelivery.female || [])],
    },
    pushSubscriptionsCount: record.pushSubscriptions.length,
  };
}

export function getClientSchedulerStatus(clientId: string) {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  const now = new Date();
  const nowMs = now.getTime();
  if (!record) {
    return null;
  }
  const quiet = isInQuietHours(now, record.schedule);
  const { dateKey } = getLocalClock(now, record.schedule.timezone);
  const counts = record.dailyCountDate === dateKey ? record.dailyCounts : { male: 0, female: 0 };
  const maleSmart = analyzeSmartFriendshipState(record, 'male', nowMs);
  const femaleSmart = analyzeSmartFriendshipState(record, 'female', nowMs);

  return {
    serverTime: nowMs,
    autoMessagesEnabled: record.schedule.autoMessagesEnabled,
    notificationsPaused: Boolean(record.schedule.notificationsPaused),
    quietHoursActive: quiet.inQuietHours,
    minutesUntilQuietEnd: quiet.minutesUntilEnd,
    pushSubscriptionsCount: record.pushSubscriptions.length,
    characters: {
      male: {
        enabled: record.schedule.characters.male.enabled,
        intervalMinutes: record.schedule.characters.male.intervalMinutes ?? 60,
        nextScheduledAt: record.schedule.characters.male.nextScheduledAt,
        lastSentAt: record.schedule.characters.male.lastSentAt,
        sentToday: counts.male || 0,
        smartState: maleSmart.state,
      },
      female: {
        enabled: record.schedule.characters.female.enabled,
        intervalMinutes: record.schedule.characters.female.intervalMinutes ?? 60,
        nextScheduledAt: record.schedule.characters.female.nextScheduledAt,
        lastSentAt: record.schedule.characters.female.lastSentAt,
        sentToday: counts.female || 0,
        smartState: femaleSmart.state,
      },
    },
  };
}

export function acknowledgeDeliveredMessages(
  clientId: string,
  idsByChar: Partial<Record<CharacterSlot, string[]>>
): void {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) return;

  for (const cid of ['male', 'female'] as CharacterSlot[]) {
    const ackIds = new Set(idsByChar[cid] || []);
    if (ackIds.size > 0) {
      record.pendingDelivery[cid] = record.pendingDelivery[cid].filter(
        (m) => !ackIds.has(m.id)
      );
    }
  }
  persistStore();
}

export async function triggerCharacterProactiveNow(
  ai: GoogleGenAI,
  clientId: string,
  characterId: CharacterSlot,
  ignoreQuietHours = false
): Promise<{
  delivered?: DeliveredProactiveMessage;
  pushSent: number;
  skippedReason?: string;
  schedule?: ScheduleSettings;
}> {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) {
    return { pushSent: 0, skippedReason: 'Client schedule not registered yet.' };
  }

  const now = new Date();
  const quiet = isInQuietHours(now, record.schedule);
  if (quiet.inQuietHours && !ignoreQuietHours) {
    return {
      pushSent: 0,
      skippedReason: 'Quiet hours are currently active — no message sent.',
      schedule: record.schedule,
    };
  }

  const charSched = record.schedule.characters[characterId];
  const slot =
    determineTimeSlot(now, charSched, record.schedule.timezone) || 'spontaneous';
  const smart = analyzeSmartFriendshipState(record, characterId, now.getTime());
  const content = await generateProactiveMessage(ai, record, characterId, slot, smart.state);

  const msg: DeliveredProactiveMessage = {
    id: `auto_${characterId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    characterId,
    content,
    timestamp: Date.now(),
    slot,
  };

  record.pendingDelivery[characterId] = [
    ...(record.pendingDelivery[characterId] || []),
    msg,
  ].slice(-MAX_PENDING_DELIVERY_PER_CHAR);
  record.recentProactive[characterId] = [
    ...(record.recentProactive[characterId] || []),
    content,
  ].slice(-24);
  record.recentHistory[characterId] = [
    ...(record.recentHistory[characterId] || []),
    { role: 'assistant' as const, content, timestamp: msg.timestamp },
  ].slice(-24);

  const { dateKey } = getLocalClock(now, record.schedule.timezone);
  if (record.dailyCountDate !== dateKey) {
    record.dailyCountDate = dateKey;
    record.dailyCounts = { male: 0, female: 0 };
  }
  record.dailyCounts[characterId] = (record.dailyCounts[characterId] || 0) + 1;

  const nowMs = Date.now();
  charSched.lastSentAt = nowMs;
  charSched.nextScheduledAt =
    record.schedule.autoMessagesEnabled && charSched.enabled
      ? computeNextScheduledAt(nowMs, charSched, record.schedule)
      : null;

  const pushSent = await sendWebPushToClient(
    record,
    record.characters[characterId],
    msg
  );
  persistStore();

  return {
    delivered: msg,
    pushSent,
    schedule: record.schedule,
  };
}

export async function runSchedulerTick(ai: GoogleGenAI): Promise<{
  checked: number;
  sent: number;
}> {
  if (tickRunning) {
    return { checked: 0, sent: 0 };
  }

  tickRunning = true;
  let checked = 0;
  let sent = 0;

  try {
    const store = ensureStore();
    const now = new Date();
    const nowMs = now.getTime();

    for (const record of Object.values(store.clients)) {
      if (!record.schedule.autoMessagesEnabled) continue;

      const { dateKey } = getLocalClock(now, record.schedule.timezone);
      if (record.dailyCountDate !== dateKey) {
        record.dailyCountDate = dateKey;
        record.dailyCounts = { male: 0, female: 0 };
      }

      const quiet = isInQuietHours(now, record.schedule);

      for (const cid of ['male', 'female'] as CharacterSlot[]) {
        const charSched = record.schedule.characters[cid];
        if (!charSched.enabled) continue;
        checked += 1;

        const { dailyCap } = getFrequencyConfig(
          record.schedule.notificationFrequency,
          charSched
        );

        if (!charSched.nextScheduledAt) {
          charSched.nextScheduledAt = computeNextScheduledAt(
            nowMs,
            charSched,
            record.schedule
          );
          continue;
        }

        if (nowMs < charSched.nextScheduledAt) continue;

        // Strictly never send during quiet hours (stagger male & female wake times)
        if (quiet.inQuietHours) {
          const quietOffsetMins = cid === 'male' ? 3 : 18;
          charSched.nextScheduledAt =
            nowMs + (quiet.minutesUntilEnd + quietOffsetMins) * 60 * 1000;
          continue;
        }

        // Prevent both friends from ever texting simultaneously
        const otherCid: CharacterSlot = cid === 'male' ? 'female' : 'male';
        const otherLastSent = record.schedule.characters[otherCid].lastSentAt || 0;
        if (otherLastSent > 0 && nowMs - otherLastSent < MIN_CHARACTER_GAP_MS) {
          charSched.nextScheduledAt = otherLastSent + MIN_CHARACTER_GAP_MS + 60_000;
          continue;
        }

        // Smart Friendship: respect active chats, busy cues, and thoughtful care mode
        const smart = analyzeSmartFriendshipState(record, cid, nowMs);
        if ((smart.state === 'busy_deferred' || smart.state === 'recent_chat') && smart.deferUntil) {
          charSched.nextScheduledAt = Math.max(smart.deferUntil, nowMs + 10 * 60 * 1000);
          continue;
        }

        if ((record.dailyCounts[cid] || 0) >= dailyCap) {
          charSched.nextScheduledAt = nowMs + 60 * 60 * 1000;
          continue;
        }

        const slot = determineTimeSlot(now, charSched, record.schedule.timezone);
        if (!slot) {
          charSched.nextScheduledAt = computeNextScheduledAt(
            nowMs,
            charSched,
            record.schedule
          );
          continue;
        }

        try {
          const content = await generateProactiveMessage(ai, record, cid, slot, smart.state);
          const sentTs = Date.now();
          const msg: DeliveredProactiveMessage = {
            id: `auto_${cid}_${sentTs}_${Math.random().toString(36).slice(2, 7)}`,
            characterId: cid,
            content,
            timestamp: sentTs,
            slot,
          };

          record.pendingDelivery[cid] = [
            ...(record.pendingDelivery[cid] || []),
            msg,
          ].slice(-MAX_PENDING_DELIVERY_PER_CHAR);
          record.recentProactive[cid] = [
            ...(record.recentProactive[cid] || []),
            content,
          ].slice(-24);
          record.recentHistory[cid] = [
            ...(record.recentHistory[cid] || []),
            { role: 'assistant' as const, content, timestamp: msg.timestamp },
          ].slice(-24);
          record.dailyCounts[cid] = (record.dailyCounts[cid] || 0) + 1;
          charSched.lastSentAt = sentTs;
          charSched.nextScheduledAt = computeNextScheduledAt(
            sentTs,
            charSched,
            record.schedule
          );

          await sendWebPushToClient(record, record.characters[cid], msg);
          sent += 1;
        } catch (err) {
          console.error(`Scheduler generation failed for ${record.clientId}/${cid}:`, err);
          charSched.nextScheduledAt = nowMs + 15 * 60 * 1000;
        }
      }
    }

    persistStore();
  } finally {
    tickRunning = false;
  }

  return { checked, sent };
}
