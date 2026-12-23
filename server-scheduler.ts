import fs from 'fs';
import path from 'path';
import * as webpush from 'web-push';
import { GoogleGenAI } from '@google/genai';
import {
  clearProviderCooldown,
  generateWithBackupProviders,
  hasAnyConfiguredBackupProvider,
  isProviderFallbackEligibleError,
  isProviderInCooldown,
  recordProviderCooldown,
  redactProviderSecrets,
} from './server-ai-providers.ts';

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
  | 'recent_chat'
  | 'awaiting_reply';

export type UserEmotion =
  | 'happy'
  | 'sad'
  | 'angry'
  | 'lonely'
  | 'tired'
  | 'excited'
  | 'neutral';

export interface EmotionAnalysis {
  emotion: UserEmotion;
  confidence: 'low' | 'medium' | 'high';
  source: 'latest' | 'context' | 'none';
  pauseFlirting: boolean;
}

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

export interface PendingPushRetry {
  id: string;
  endpoint: string;
  payload: string;
  characterId: CharacterSlot;
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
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
  pendingPushRetries?: PendingPushRetry[];
  retryCounts?: Partial<Record<CharacterSlot, number>>;
  dailyCountDate: string;
  dailyCounts: Record<CharacterSlot, number>;
  dailyGoodMorningSent?: Partial<Record<CharacterSlot, string>>;
  dailyGoodNightSent?: Partial<Record<CharacterSlot, string>>;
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
const EMOTION_PATTERNS: Record<
  Exclude<UserEmotion, 'neutral'>,
  { strong: RegExp; soft: RegExp; negated?: RegExp }
> = {
  sad: {
    strong:
      /\b(sad|crying|cried|cry|heartbroken|depressed|devastated|grief|miserable|hopeless|broken|hurt so much|feel awful|feeling terrible|feeling awful|want to cry|mon kharap|bhalo lagche na|valo lagche na|valolagchena|bhalo lage na|kosto|koshto|kanna|dukho|dukkho|udaas|udas|dukhi|rona aa raha|bahut bura)\b|মন খারাপ|ভালো লাগছে না|ভাল লাগছে না|কষ্ট|কান্না|দুঃখ|উদাস|ভেঙে পড়েছি|উদাস লাগছে|उदास|रोना|दुखी|बहुत बुरा|टूट गया|😢|😭|💔|😞|😔|😿/i,
    soft:
      /\b(down|low|upset|disappointed|blue|gloomy|heavy heart|rough day|bad day|sigh|hurt|lonely vibe|not okay|not ok|not doing well|not feeling good|not happy|bura lag raha|kharap lagche|mon bhalo nei|kharap din|not excited)\b|খারাপ লাগছে|মন ভালো নেই|মনটা ভালো না|ভালো নেই|बुरा लग रहा|मन अच्छा नहीं|ठीक नहीं|🥺|☹️|🙁/i,
    negated:
      /\b(not sad|no longer sad|don't feel sad|dont feel sad|not upset|not feeling down|mon kharap na|kosto nei|udaas nahi)\b|মন খারাপ না|উদাস নই|उदास नहीं/i,
  },
  lonely: {
    strong:
      /\b(lonely|loneliness|isolated|left out|nobody cares|no one cares|no one talks|nobody talks|no friends|all alone|feel alone|feeling alone|completely alone|abandoned|forgotten|no one understands|nobody understands|ekla|ekla lagche|eka lagche|keu nei|amar keu nei|akela|akelapan|koi nahi|koi baat nahi karta)\b|একা|একলা|কেউ নেই|আমার কেউ নেই|একা লাগছে|অবহেলিত|अकेला|अकेलापन|कोई नहीं|कोई बात नहीं करता/i,
    soft:
      /\b(alone|empty room|by myself|miss having someone|ignored|quiet night|no company|ghosted|eka|miss korchi|akeli)\b|অনেক একা|চুপচাপ|अकेली|सूना/i,
    negated: /\b(not lonely|not alone|ekla na|akela nahi)\b|একা না|अकेला नहीं/i,
  },
  angry: {
    strong:
      /\b(angry|furious|livid|pissed|pissed off|hate this|hate him|hate her|hate them|mad at|so mad|rage|bullshit|fed up|sick of this|sick and tired|unfair|disgusting|infuriating|birikto|khub raag|matha gorom|mejaj kharap|gussa|bahut gussa|dimag kharab|chidh)\b|রাগ|মাথা গরম|মেজাজ খারাপ|খুব বিরক্ত|বিরক্তিকর|অসহ্য|गुस्सा|दिमाग खराब|बहुत गुस्सा|चिढ़|😡|🤬|😤|💢/i,
    soft:
      /\b(mad|annoyed|frustrated|irritated|ugh|argh|grr|wtf|seriously\?|unbelievable|rude|jerk|so dumb|so stupid|raag|rag|baje|chid|pareshan)\b|বিরক্ত|রাগ হচ্ছে|ফালতু|बकवास|परेशान|चिढ़ा|😠/i,
    negated:
      /\b(not angry|not mad|not annoyed|no longer mad|raag nei|gussa nahi)\b|রাগ নেই|गुस्सा नहीं/i,
  },
  tired: {
    strong:
      /\b(exhausted|burnout|burnt out|burned out|drained|wiped out|worn out|so tired|super tired|dead tired|no energy|zero energy|can't keep my eyes open|cant keep my eyes open|barely awake|need sleep|migraine|so sleepy|sleep deprived|khub klanto|klanto lagche|ghum pachhe|ghum asche|thak gaya|thak gayi|bahut thak|neend aa rahi|thakan)\b|ক্লান্ত|খুব ক্লান্ত|ঘুম পাচ্ছে|শক্তি নেই|হাঁপিয়ে গেছি|থেকে পারছি না|थक गया|थक गई|बहुत थक|थकान|नींद आ रही|😴|🥱|😪/i,
    soft:
      /\b(tired|sleepy|fatigue|fatigued|headache|long day|overworked|beat|pooped|heavy eyes|yawn|yawning|sore|body hurts|drowsy|klanto|ghum|sar dard|osustho|jwor|fever|sick|dizzy|strained|chokh jala|shorir kharap)\b|ঘুম|মাথা ব্যথা|জ্বর|শরীর খারাপ|অসুস্থ|सर दर्द|तबीयत|नींद|😩|😫/i,
    negated: /\b(not tired|not sleepy|wide awake|energized|klanto na|thaka nahi)\b|ক্লান্ত না|थका नहीं/i,
  },
  excited: {
    strong:
      /\b(excited|so excited|super excited|hyped|thrilled|ecstatic|pumped|stoked|can't wait|cant wait|omg|yay|yesss+|woohoo|let's go|lets go|got the job|passed the exam|passed my|won the|i won|promoted|accepted|dream come true|best news|huge news|good news|finally did it|nailed it|crushed it|bhalo khobor|darun khobor|jitlam|pass korlam|jeet gaya|jeet gayi|maza aa gaya)\b|ভালো খবর|দারুণ খবর|জিতলাম|পাস করলাম|দারুণ|অস্থির|अच्छी खबर|जीत गया|जीत गई|मज़ा आ गया|मजा आ गया|🥳|🎉|🚀|🤩|🎊|🔥/i,
    soft:
      /\b(finally|celebrate|party|countdown|upcoming|wish me luck|big day|awesome news|amazing news|insane|epic|unbelievable news|osthir|fatafati|bawal|kamaal)\b|ফাটাফাটি|অপেক্ষা করছি না|कमाल|धमाल|✨|🙌/i,
    negated: /\b(not excited|not hyped|meh|whatever)\b/i,
  },
  happy: {
    strong:
      /\b(so happy|really happy|super happy|feeling great|feeling amazing|great day|best day|wonderful|joyful|delighted|blessed|grateful|thankful|so glad|love today|amazing day|smiling|made my day|khub khushi|onek khushi|darun lagche|khub bhalo lagche|bahut khush|mast lag raha|khushi hui|maza aaya)\b|খুব খুশি|অনেক খুশি|দারুণ লাগছে|খুব ভালো লাগছে|ভীষণ ভালো|আনন্দ|बहुत खुश|खुशी हुई|बहुत अच्छा लग रहा|मस्त लग रहा|😄|😁|😊|🥰|😍/i,
    soft:
      /\b(happy|glad|cheerful|content|peaceful|good day|nice day|sweet|fun|smile|smiling|haha|hehe|lol|lmao|rofl|good vibe|feels good|bhalo lagche|khushi|mast|badiya|badhiya|acha lag raha|accha lag raha|awesome|cool|yayy|funny|haschi)\b|খুশি|ভালো লাগছে|হাসছি|মজা|खुश|अच्छा लग रहा|बढ़िया|हंसी|🙂|😂|🤣|💛|💖|💕/i,
    negated:
      /\b(not happy|not glad|not feeling good|not okay|bhalo lagche na|valo lagche na|khush nahi|acha nahi lag raha)\b|ভালো লাগছে না|ভাল লাগছে না|খুশি নই|खुश नहीं/i,
  },
};

function scoreMessageForEmotions(text: string): Record<Exclude<UserEmotion, 'neutral'>, number> {
  const scores: Record<Exclude<UserEmotion, 'neutral'>, number> = {
    sad: 0,
    lonely: 0,
    angry: 0,
    tired: 0,
    excited: 0,
    happy: 0,
  };
  const trimmed = (text || '').trim();
  if (!trimmed) return scores;

  for (const emotion of Object.keys(EMOTION_PATTERNS) as Array<Exclude<UserEmotion, 'neutral'>>) {
    const rule = EMOTION_PATTERNS[emotion];
    if (rule.negated && rule.negated.test(trimmed)) {
      continue;
    }
    if (rule.strong.test(trimmed)) scores[emotion] += 2.2;
    if (rule.soft.test(trimmed)) scores[emotion] += 1.0;
  }

  // Punctuation / expressive energy signals
  if (/!{2,}/.test(trimmed)) {
    if (scores.angry > 0) scores.angry += 0.6;
    if (scores.excited > 0 || scores.happy > 0) scores.excited += 0.6;
  }
  if (/\.{3,}/.test(trimmed) && (scores.sad > 0 || scores.lonely > 0 || scores.tired > 0)) {
    if (scores.sad > 0) scores.sad += 0.35;
    if (scores.lonely > 0) scores.lonely += 0.35;
    if (scores.tired > 0) scores.tired += 0.35;
  }

  // If user says "not happy" / "not good" explicitly, gently nudge sad unless another negative matched
  if (
    /\b(not happy|not excited|not okay|not ok|not feeling good|not feeling well|bhalo lagche na|valo lagche na|khush nahi|acha nahi lag raha)\b|ভালো লাগছে না|খুশি নই|खुश नहीं/i.test(
      trimmed
    ) &&
    scores.sad === 0 &&
    scores.angry === 0 &&
    scores.lonely === 0 &&
    scores.tired === 0
  ) {
    scores.sad += 1.4;
  }

  return scores;
}

export function detectUserEmotion(
  latestMessage: string,
  history: HistorySnapshot[] = [],
  maxWindowMs = 24 * 60 * 60 * 1000,
  nowMs = Date.now()
): EmotionAnalysis {
  const emotions: Array<Exclude<UserEmotion, 'neutral'>> = [
    'sad',
    'lonely',
    'angry',
    'tired',
    'excited',
    'happy',
  ];
  const latestScores = scoreMessageForEmotions(latestMessage);
  const totalScores: Record<Exclude<UserEmotion, 'neutral'>, number> = { ...latestScores };
  for (const e of emotions) {
    totalScores[e] = latestScores[e] * 3.0;
  }

  const latestMax = Math.max(...emotions.map((e) => latestScores[e]));
  const contextScores: Record<Exclude<UserEmotion, 'neutral'>, number> = {
    sad: 0,
    lonely: 0,
    angry: 0,
    tired: 0,
    excited: 0,
    happy: 0,
  };

  // Blend previous 2 user messages for emotional continuity (strong latest emotion pivots cleanly)
  const prevUsers = history
    .filter((m) => m.role === 'user' && nowMs - (m.timestamp || nowMs) <= maxWindowMs)
    .slice(-2);

  // Avoid double-counting if latestMessage is already the last entry in history
  const filteredPrev =
    prevUsers.length > 0 &&
    prevUsers[prevUsers.length - 1].content.trim() === latestMessage.trim()
      ? prevUsers.slice(0, -1)
      : prevUsers;

  const decayWeights = [0.65, 1.15];
  const startIdx = decayWeights.length - filteredPrev.length;
  filteredPrev.forEach((m, idx) => {
    const w = decayWeights[startIdx + idx] ?? 0.65;
    const sc = scoreMessageForEmotions(m.content);
    for (const e of emotions) {
      contextScores[e] += sc[e] * w;
    }
  });

  // If latest message has no clear pivot emotion, carry emotional context strongly
  const contextBlend = latestMax >= 2.0 ? 0.3 : 1.0;
  for (const e of emotions) {
    totalScores[e] += contextScores[e] * contextBlend;
  }

  // Tie-break order prioritizes more sensitive states (lonely/sad/angry/tired) over happy/excited
  let winner: UserEmotion = 'neutral';
  let winnerScore = 0;
  for (const e of emotions) {
    if (totalScores[e] > winnerScore) {
      winnerScore = totalScores[e];
      winner = e;
    }
  }

  if (winner === 'neutral' || winnerScore < 1.2) {
    return { emotion: 'neutral', confidence: 'low', source: 'none', pauseFlirting: false };
  }

  const confidence: 'low' | 'medium' | 'high' =
    winnerScore >= 5.0 ? 'high' : winnerScore >= 2.6 ? 'medium' : 'low';
  const source: 'latest' | 'context' =
    latestScores[winner] >= 1.0 ? 'latest' : 'context';
  const pauseFlirting =
    winner === 'sad' ||
    winner === 'lonely' ||
    winner === 'angry' ||
    (winner === 'tired' && confidence !== 'low');

  return { emotion: winner, confidence, source, pauseFlirting };
}

export function getEmotionStyleGuide(
  analysis: EmotionAnalysis,
  mode: 'chat' | 'voice' | 'proactive' = 'chat'
): {
  label: string;
  toneDirective: string;
  doList: string;
  avoidList: string;
  voiceHint: string;
  pacingHint: string;
  proactiveAngle: string;
} {
  switch (analysis.emotion) {
    case 'sad':
      return {
        label: 'Sad / Low',
        toneDirective:
          analysis.source === 'context'
            ? 'The user was feeling sad or heavy earlier in this conversation — keep a soft, patient, comforting warmth unless they clearly moved on.'
            : 'The user feels sad, hurt, or emotionally low right now. Slow down and be a genuinely warm, steady, listening best friend.',
        doList:
          'Listen patiently, validate their feeling simply and sincerely, offer gentle emotional support, and let them know they can vent or just sit in quiet company with zero pressure.',
        avoidList:
          'STRICTLY AVOID unnecessary lectures, unsolicited advice, step-by-step fix-it lists, toxic positivity ("just smile", "everything happens for a reason", "look on the bright side"), jokes, or flirting.',
        voiceHint:
          'Speak softly, warmly, and slightly slower with gentle comforting pauses. Sound genuinely tender and calm—never bubbly or rushed.',
        pacingHint:
          'PACING: Short, tender, grounded sentences (2–3 warm lines max—never a wall of text or advice essay).',
        proactiveAngle:
          'SAD / LOW EMOTIONAL SUPPORT: Check in with quiet, tender warmth—no loud jokes, teasing, or lecturing. Gently ask how their heart is holding up, remind them there is zero pressure to reply, and let them know you are listening whenever they want to talk.',
      };
    case 'lonely':
      return {
        label: 'Lonely',
        toneDirective:
          analysis.source === 'context'
            ? 'The user sounded lonely earlier — bring warm, steady presence so they feel genuinely remembered and accompanied.'
            : 'The user feels lonely, isolated, or disconnected right now. Make them feel genuinely seen, valued, and kept warm company.',
        doList:
          'Show authentic warmth and steady companionship, respond with sincere closeness, and invite gentle low-pressure conversation (or share a cozy comforting thought).',
        avoidList:
          'Avoid pitying clichés, harsh teasing, sarcastic humor, or lectures about "going out more" or "making new friends".',
        voiceHint:
          'Use an especially warm, intimate, reassuring voice—like a close friend pulling up a chair beside them so they do not feel alone.',
        pacingHint:
          'PACING: Cozy, reassuring, heartfelt (2–3 soft sentences max—warm presence without overwhelming them).',
        proactiveAngle:
          'LONELY CHECK-IN (WARM COMPANIONSHIP): Reach out warmly so they know someone is thinking of them right now—bring gentle, cozy company, ask softly how their evening/day feels, and skip noisy jokes or advice.',
      };
    case 'angry':
      return {
        label: 'Angry / Frustrated',
        toneDirective:
          analysis.source === 'context'
            ? 'The user felt angry or frustrated earlier — stay calm, loyal, and grounded on their side.'
            : 'The user is angry, annoyed, or frustrated right now. Meet them with loyal best-friend validation and steady calm.',
        doList:
          'Let them vent freely, react honestly on their side ("ugh, seriously?", "that is so unfair"), and keep your tone calm, steady, and grounded.',
        avoidList:
          'STRICTLY AVOID telling them to "calm down", lecturing them about "being the bigger person" or "seeing both sides", dismissing their anger, or cracking glib jokes.',
        voiceHint:
          'Keep your tone grounded, empathetic, and firmly in their corner—calm and real, never patronizing or overly cheerful.',
        pacingHint:
          'PACING: Crisp, loyal, grounded (1–3 honest sentences—give them room to vent without writing a lecture).',
        proactiveAngle:
          'POST-FRUSTRATION CHECK-IN: Check gently whether their day eased up a bit after what bothered them—stay loyal, chill, and supportive without lecturing or forcing positivity.',
      };
    case 'tired':
      return {
        label: 'Tired / Drained',
        toneDirective:
          analysis.source === 'context'
            ? 'The user has been tired or drained — keep your energy cozy, light, and easy to read.'
            : 'The user is tired, exhausted, sleepy, or drained right now. Be soft, soothing, and gentle.',
        doList:
          'Keep things effortless to read, softly encourage rest/water/pausing without pressure, and offer cozy, calm warmth.',
        avoidList:
          'Avoid long paragraphs, high-energy hype, productivity lectures, guilt-tripping, or firing multiple questions at an exhausted friend.',
        voiceHint:
          'Use a soft, relaxed, soothing, low-energy voice with comfortable pauses—cozy and gentle.',
        pacingHint:
          'PACING: Extra short and soothing (1–2 gentle low-effort sentences max—never ask them to read a paragraph).',
        proactiveAngle:
          'TIRED / REST CHECK-IN: Send a super gentle, cozy note checking if they managed to get some rest, water, or a short breather—zero pressure to write back a long reply.',
      };
    case 'excited':
      return {
        label: 'Excited / Hyped',
        toneDirective:
          analysis.source === 'context'
            ? 'The user has exciting energy going on — keep the warm celebratory spark alive!'
            : 'The user is excited, hyped, or thrilled about something! Match their spark wholeheartedly!',
        doList:
          'Celebrate BIG with genuine proud best-friend hype, playful celebratory teasing, and energetic warmth. Invite them to share more if it flows naturally.',
        avoidList:
          'Avoid flat robotic lines ("That sounds great!"), dampening warnings, or unnecessary cautious lectures.',
        voiceHint:
          'Sound genuinely thrilled, smiling, lively, and energetic—match their excitement with real warmth and playful laughs!',
        pacingHint:
          'PACING: Punchy, vivid, high-spark (1–2 lively celebratory sentences—pure genuine joy).',
        proactiveAngle:
          'EXCITED CELEBRATION CHECK-IN: Ride their good momentum—celebrate what made them excited earlier with playful hype, pride, and a quick smiling joke!',
      };
    case 'happy':
      return {
        label: 'Happy / Good Mood',
        toneDirective:
          analysis.source === 'context'
            ? 'The user is in a happy, warm mood — keep sharing smiles, light jokes, and easy banter!'
            : 'The user is happy and in a great mood! Celebrate together, smile with them, and share playful jokes or lighthearted banter.',
        doList:
          'Celebrate warmly with them, joke together naturally, add fun playful teasing or cheerful warmth, and soak in the good vibe like a real best friend.',
        avoidList:
          'Avoid stiff formal phrasing ("I am glad to hear that!"), over-analyzing, or bringing down the bright mood.',
        voiceHint:
          'Keep your voice bright, smiling, playful, and warm—laugh naturally along with them!',
        pacingHint:
          'PACING: Breezy, bright, playful (1–2 crisp, joyful sentences with room for a joke or grin).',
        proactiveAngle:
          'HAPPY VIBE CHECK-IN: Match their good mood—send a fun, smiling note with a fresh playful joke or lighthearted tease celebrating their happy energy!',
      };
    default:
      return {
        label: 'Natural / Everyday',
        toneDirective:
          mode === 'proactive'
            ? 'Match the user’s everyday vibe naturally—stay observant and shift instantly if any subtle feeling shows up in their recent messages.'
            : 'Read between the lines of the full conversation for subtle mood shifts (sarcasm, quiet sadness, hidden stress, pride, humor) and mirror their true emotional energy naturally.',
        doList:
          'Talk like a real close best friend—warm, observant, natural, concise, and emotionally responsive.',
        avoidList:
          'Avoid robotic phrasing, customer-support tone, repetitive openers, or unsolicited lectures.',
        voiceHint:
          'Speak naturally, warmly, and relaxed—let genuine emotional tone follow whatever the user says.',
        pacingHint:
          'PACING: Short and meaningful (1–2 natural sentences, occasionally 3 only if it truly adds warmth, humor, or heart).',
        proactiveAngle: '',
      };
  }
}

const RECENT_CHAT_GRACE_MS = 15 * 60 * 1000;
const BUSY_WINDOW_MS = 3 * 60 * 60 * 1000;
const BUSY_DEFER_MS = 90 * 60 * 1000;
const SAD_WINDOW_MS = 24 * 60 * 60 * 1000;

const BUSY_CUE_REGEX =
  /\b(busy|meeting|in class|class now|exam now|studying|driving|working now|don'?t disturb|dont disturb|ttyl|talk later|call later|kaaj ache|kaj ache|byasto|basto|porchi|class ache|ghumote jachi|going to sleep|sleep now|ghuma)\b|ব্যস্ত|কাজ আছে|পড়ছি|পড়ছি|ক্লাস আছে|ঘুমাতে যাচ্ছি/i;

function countUnansweredStreak(history: HistorySnapshot[]): number {
  let streak = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'assistant') {
      streak += 1;
    } else {
      break;
    }
  }
  return streak;
}

function analyzeSmartFriendshipState(
  record: ClientSchedulerRecord,
  characterId: CharacterSlot,
  nowMs: number
): {
  state: SmartFriendshipState;
  deferUntil: number | null;
  unansweredStreak: number;
  recentEmotion: EmotionAnalysis;
} {
  const history = record.recentHistory[characterId] || [];
  const unansweredStreak = countUnansweredStreak(history);
  const userMessages = history.filter((m) => m.role === 'user');
  const charSched = record.schedule.characters[characterId];
  const intervalMs = Math.max(15, charSched.intervalMinutes || 60) * 60 * 1000;
  const recentEmotion: EmotionAnalysis =
    userMessages.length > 0
      ? detectUserEmotion(userMessages[userMessages.length - 1].content, userMessages, SAD_WINDOW_MS, nowMs)
      : { emotion: 'neutral', confidence: 'low', source: 'none', pauseFlirting: false };

  if (userMessages.length > 0) {
    const latestUser = userMessages[userMessages.length - 1];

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
          unansweredStreak,
          recentEmotion,
        };
      }
    }

    // Respect active conversation — don't interrupt if the user chatted very recently
    if (nowMs - latestUser.timestamp < RECENT_CHAT_GRACE_MS) {
      return {
        state: 'recent_chat',
        deferUntil: latestUser.timestamp + Math.min(intervalMs, 60 * 60 * 1000),
        unansweredStreak,
        recentEmotion,
      };
    }

    // Adapt tone warmly when the user hasn't replied yet (never halt check-ins)
    if (unansweredStreak >= 2) {
      return {
        state: 'awaiting_reply',
        deferUntil: null,
        unansweredStreak,
        recentEmotion,
      };
    }

    // Check emotional support cues (sad, lonely, angry, tired) within 24 hours
    if (
      recentEmotion.emotion === 'sad' ||
      recentEmotion.emotion === 'lonely' ||
      recentEmotion.emotion === 'angry' ||
      recentEmotion.emotion === 'tired'
    ) {
      return { state: 'thoughtful_support', deferUntil: null, unansweredStreak, recentEmotion };
    }
  } else if (unansweredStreak >= 2) {
    return {
      state: 'awaiting_reply',
      deferUntil: null,
      unansweredStreak,
      recentEmotion,
    };
  }

  return { state: 'normal', deferUntil: null, unansweredStreak, recentEmotion };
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
              if (v.schedule) {
                v.schedule.quietHoursEnabled = false;
              }
              safeClients[k] = v;
            }
          }
        }
        const envPub = process.env.VAPID_PUBLIC_KEY;
        const envPriv = process.env.VAPID_PRIVATE_KEY;
        const resolvedVapidKeys =
          envPub && envPriv
            ? { publicKey: envPub, privateKey: envPriv }
            : parsed.vapidKeys;
        storeCache = {
          vapidKeys: resolvedVapidKeys,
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
  const contact = process.env.VAPID_SUBJECT || 'mailto:support@rira-app.com';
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
  _now: Date,
  _schedule: ScheduleSettings
): { inQuietHours: boolean; minutesUntilEnd: number } {
  // No Quiet Hours restriction: automatic hourly check-ins run 24/7.
  return { inQuietHours: false, minutesUntilEnd: 0 };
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
      // Full 24/7 hourly capacity with no Quiet Hours restriction
      dailyCap: Math.max(24, Math.min(48, Math.ceil(1440 / mins))),
    };
  }
  if (freq === 'low') return { intervalScale: 1.5, dailyCap: 4 };
  if (freq === 'frequent') return { intervalScale: 0.6, dailyCap: 24 };
  return { intervalScale: 1.0, dailyCap: 12 };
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

function isDailyGreetingDue(
  now: Date,
  record: ClientSchedulerRecord,
  characterId: CharacterSlot
): 'morning' | 'night' | null {
  const charSched = record.schedule.characters[characterId];
  const { hour, minute, dateKey } = getLocalClock(now, record.schedule.timezone);
  const nowMins = hour * 60 + minute;

  // Good Morning: at most once per day between 06:00 and 11:30 local time
  if (
    charSched.morningEnabled &&
    record.dailyGoodMorningSent?.[characterId] !== dateKey &&
    nowMins >= 6 * 60 &&
    nowMins <= 11 * 60 + 30
  ) {
    return 'morning';
  }

  // Good Night: at most once per day between 20:30 and 23:30 (or within 90m before quietStart)
  if (
    charSched.nightEnabled &&
    record.dailyGoodNightSent?.[characterId] !== dateKey
  ) {
    const quietStartMins = record.schedule.quietHoursEnabled
      ? parseHhMm(record.schedule.quietStart, 23 * 60)
      : 23 * 60;
    const preQuietWindowStart = Math.max(19 * 60, quietStartMins - 90);
    const inStandardNight = nowMins >= 20 * 60 + 30 && nowMins <= 23 * 60 + 30;
    const inPreQuietNight =
      record.schedule.quietHoursEnabled &&
      quietStartMins >= 20 * 60 &&
      nowMins >= preQuietWindowStart &&
      nowMins < quietStartMins;
    if (inStandardNight || inPreQuietNight) {
      return 'night';
    }
  }

  return null;
}

function determineTimeSlot(
  now: Date,
  charSched: CharacterScheduleConfig,
  timeZone: string,
  record?: ClientSchedulerRecord,
  characterId?: CharacterSlot
): TimeSlot | null {
  if (record && characterId) {
    const dueGreeting = isDailyGreetingDue(now, record, characterId);
    if (dueGreeting) return dueGreeting;
  }

  const { hour } = getLocalClock(now, timeZone);

  let naturalSlot: 'morning' | 'afternoon' | 'evening' | 'night';
  if (hour >= 5 && hour < 12) naturalSlot = 'morning';
  else if (hour >= 12 && hour < 17) naturalSlot = 'afternoon';
  else if (hour >= 17 && hour < 21) naturalSlot = 'evening';
  else naturalSlot = 'night';

  // Never send duplicate Good Morning or Good Night messages on the same day
  if (record && characterId) {
    const { dateKey } = getLocalClock(now, timeZone);
    if (naturalSlot === 'morning' && record.dailyGoodMorningSent?.[characterId] === dateKey) {
      return charSched.spontaneousEnabled ? 'spontaneous' : null;
    }
    if (naturalSlot === 'night' && record.dailyGoodNightSent?.[characterId] === dateKey) {
      return charSched.spontaneousEnabled ? 'spontaneous' : null;
    }
  }

  const slotEnabledMap = {
    morning: charSched.morningEnabled,
    afternoon: charSched.afternoonEnabled,
    evening: charSched.eveningEnabled,
    night: charSched.nightEnabled,
  };

  if (slotEnabledMap[naturalSlot]) {
    if (charSched.spontaneousEnabled && Math.random() < 0.6) {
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
  smartState: SmartFriendshipState = 'normal',
  recentEmotion: EmotionAnalysis = {
    emotion: 'neutral',
    confidence: 'low',
    source: 'none',
    pauseFlirting: false,
  }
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
  const emotionGuide = getEmotionStyleGuide(recentEmotion, 'proactive');
  const chosenInitiative =
    emotionGuide.proactiveAngle
      ? emotionGuide.proactiveAngle
      : smartState === 'thoughtful_support'
        ? 'THOUGHTFUL SUPPORT MODE (USER FELT LOW, SAD, STRESSED, OR TIRED RECENTLY): Check on them extra gently and warmly—no loud jokes, teasing, or forced flirting. Show quiet tender care, ask softly how their heart/head is doing (or if they got a little rest/food), and remind them there is zero pressure to reply fast.'
        : smartState === 'awaiting_reply'
          ? 'GENTLE UNANSWERED CHECK-IN (USER HAS NOT REPLIED YET): Notice softly and warmly that they have been quiet—check if they are doing okay, maybe busy or resting, with zero guilt or pressure to reply quickly. Sound genuinely caring, human, and affectionate like a real close friend checking back in.'
          : initiativeAngles[
              (recentProactive.length + recentChat.length + (characterId === 'female' ? 3 : 0)) %
                initiativeAngles.length
            ];

  const slotGuidance: Record<TimeSlot, string> = {
    morning:
      'It is GOOD MORNING time (sent once today). Send a fresh, warm good-morning greeting—wish them a good start, gently ask how they slept or are feeling today, and keep it personal and natural.',
    afternoon:
      'It is AFTERNOON for your friend. Send a casual midday check-in—about how they are feeling, food, work/study energy, or something ongoing from past chat.',
    evening:
      'It is EVENING for your friend. Send a relaxed evening message—winding down, music/movie vibe, or checking how their day and mood actually went.',
    night:
      'It is GOOD NIGHT time (sent once today). Send a calm, cozy good-night message—wish them restful sleep, check gently if they are winding down, and keep it affectionate and soothing.',
    spontaneous:
      'Send an occasional SPONTANEOUS best-friend check-in—ask how they are feeling, share a fun fact or clean joke, or follow up naturally on an ongoing conversation or real memory.',
  };

  const personaLine =
    characterId === 'male'
      ? `You are ${char.name}, the user's grounded, witty, caring, loyal, playful male AI best friend (dry humor, casual banter, steady warmth).`
      : `You are ${char.name}, the user's warm, expressive, sweet, witty, emotionally intuitive female AI best friend (cozy, affectionate, playful teasing, gentle care).`;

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
  ai: GoogleGenAI | null,
  systemInstruction: string,
  promptText: string
): Promise<string> {
  const geminiModels: Array<{ model: string; thinkingLevel?: 'low' }> = [
    { model: 'gemini-4-hydrogen', thinkingLevel: 'low' },
    { model: 'gemini-3.5-flash-lite' },
  ];

  let lastGeminiError: unknown = null;

  if (ai) {
    // Only try Gemini models whose cooldown has elapsed — automatically retries Gemini once quota resets.
    const availableGemini = geminiModels.filter(
      (entry) => !isProviderInCooldown(`gemini:${entry.model}`)
    );
    const hasBackup = hasAnyConfiguredBackupProvider();
    const candidates = availableGemini.length > 0 ? availableGemini : hasBackup ? [] : geminiModels;

    for (const entry of candidates) {
      try {
        const interaction = await ai.interactions.create(
          {
            model: entry.model,
            input: promptText,
            system_instruction: systemInstruction,
            ...(entry.thinkingLevel
              ? { generation_config: { thinking_level: entry.thinkingLevel } }
              : {}),
            store: false,
          },
          { timeout_ms: 20_000, retries: { strategy: 'none' } }
        );
        clearProviderCooldown(`gemini:${entry.model}`);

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
        if (text) {
          return text
            .replace(/<\/?[a-zA-Z][^>]*>/g, '')
            .replace(/^["']|["']$/g, '')
            .trim();
        }
      } catch (err) {
        lastGeminiError = err;
        if (isProviderFallbackEligibleError(err) || isSchedulerFallbackError(err)) {
          recordProviderCooldown(`gemini:${entry.model}`, err);
          continue;
        }
        if (!hasBackup) throw err;
      }
    }
  }

  // Automatic failover to free backup AI providers when Gemini is cooling down, rate-limited, or missing.
  if (hasAnyConfiguredBackupProvider()) {
    const backup = await generateWithBackupProviders({
      systemInstruction,
      promptInput: promptText,
      jsonMode: false,
      timeoutMs: 20_000,
      maxTokens: 200,
    });
    return backup.text
      .replace(/<\/?[a-zA-Z][^>]*>/g, '')
      .replace(/^["']|["']$/g, '')
      .trim();
  }

  // Last-resort probe of Gemini even if cooling down when no backups are configured.
  if (ai && !lastGeminiError) {
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: promptText,
        system_instruction: systemInstruction,
        store: false,
      },
      { timeout_ms: 20_000, retries: { strategy: 'none' } }
    );
    clearProviderCooldown('gemini:gemini-3.5-flash-lite');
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

  throw (
    lastGeminiError ||
    new Error('No AI provider is currently available for scheduled messaging.')
  );
}

async function generateProactiveMessage(
  ai: GoogleGenAI | null,
  record: ClientSchedulerRecord,
  characterId: CharacterSlot,
  slot: TimeSlot,
  smartState: SmartFriendshipState = 'normal',
  recentEmotion: EmotionAnalysis = {
    emotion: 'neutral',
    confidence: 'low',
    source: 'none',
    pauseFlirting: false,
  }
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

  const systemInstruction = buildProactiveSystemInstruction(
    record,
    characterId,
    slot,
    smartState,
    recentEmotion
  );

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

  // Final hard guard: never return an exact/near duplicate proactive message
  if (containsProfanity(text) || isTooSimilarToRecent(text, comparePool)) {
    throw new Error('SKIPPED_DUPLICATE');
  }

  return text;
}

const MAX_PUSH_RETRY_ATTEMPTS = 3;
const MAX_PUSH_RETRY_AGE_MS = 6 * 60 * 60 * 1000;
const MAX_PENDING_PUSH_RETRIES = 20;

function isTransientPushFailure(statusCode: number): boolean {
  return (
    statusCode === 0 ||
    statusCode === 408 ||
    statusCode === 429 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504
  );
}

function queuePushRetry(
  record: ClientSchedulerRecord,
  item: {
    id: string;
    endpoint: string;
    payload: string;
    characterId: CharacterSlot;
    attempts: number;
    createdAt?: number;
  }
): void {
  if (item.attempts >= MAX_PUSH_RETRY_ATTEMPTS) return;
  const nowMs = Date.now();
  const createdAt = item.createdAt ?? nowMs;
  if (nowMs - createdAt > MAX_PUSH_RETRY_AGE_MS) return;

  // Exponential backoff: 2m -> 6m -> 18m
  const delayMs = 2 * 60 * 1000 * Math.pow(3, Math.max(0, item.attempts - 1));
  const list = Array.isArray(record.pendingPushRetries) ? record.pendingPushRetries : [];
  const filtered = list.filter(
    (entry) => !(entry.id === item.id && entry.endpoint === item.endpoint)
  );
  filtered.push({
    id: item.id,
    endpoint: item.endpoint,
    payload: item.payload,
    characterId: item.characterId,
    attempts: item.attempts,
    nextRetryAt: nowMs + delayMs,
    createdAt,
  });
  record.pendingPushRetries = filtered.slice(-MAX_PENDING_PUSH_RETRIES);
}

async function processPendingPushRetries(record: ClientSchedulerRecord): Promise<number> {
  if (record.schedule.notificationsPaused) return 0;
  const queue = Array.isArray(record.pendingPushRetries) ? record.pendingPushRetries : [];
  if (queue.length === 0) return 0;

  const nowMs = Date.now();
  const subsByEndpoint = new Map<string, webpush.PushSubscription>();
  for (const sub of record.pushSubscriptions || []) {
    if (isValidPushEndpoint(sub?.endpoint) && sub?.keys?.p256dh && sub?.keys?.auth) {
      subsByEndpoint.set(sub.endpoint, sub);
    }
  }

  let sentCount = 0;
  let dirty = false;
  const remaining: PendingPushRetry[] = [];
  const expiredEndpoints = new Set<string>();

  for (const item of queue) {
    if (nowMs - item.createdAt > MAX_PUSH_RETRY_AGE_MS) {
      dirty = true;
      continue;
    }
    const sub = subsByEndpoint.get(item.endpoint);
    if (!sub) {
      // Subscription was removed or expired — drop retry safely
      dirty = true;
      continue;
    }
    if (nowMs < item.nextRetryAt) {
      remaining.push(item);
      continue;
    }

    dirty = true;
    try {
      await webpush.sendNotification(sub, item.payload, {
        TTL: 86400,
        urgency: 'high',
        topic: `rira-${item.characterId}`,
      });
      sentCount += 1;
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        expiredEndpoints.add(item.endpoint);
      } else if (isTransientPushFailure(statusCode) && item.attempts + 1 < MAX_PUSH_RETRY_ATTEMPTS) {
        const nextAttempts = item.attempts + 1;
        const delayMs = 2 * 60 * 1000 * Math.pow(3, Math.max(0, nextAttempts - 1));
        remaining.push({
          ...item,
          attempts: nextAttempts,
          nextRetryAt: nowMs + delayMs,
        });
      }
    }
  }

  if (expiredEndpoints.size > 0) {
    record.pushSubscriptions = (record.pushSubscriptions || []).filter(
      (s) => !expiredEndpoints.has(s.endpoint)
    );
  }
  record.pendingPushRetries = remaining;
  if (dirty) {
    persistStore();
  }
  return sentCount;
}

async function sendWebPushToClient(
  record: ClientSchedulerRecord,
  character: CharacterSnapshot,
  message: DeliveredProactiveMessage
): Promise<number> {
  if (record.schedule.notificationsPaused) return 0;
  if (!record.pushSubscriptions || record.pushSubscriptions.length === 0) return 0;

  const trimmedName = (character.name || '').trim();
  const title =
    !trimmedName || trimmedName.toLowerCase() === 'rira'
      ? 'RIRA'
      : trimmedName.toLowerCase().startsWith('rira')
        ? trimmedName
        : `RIRA — ${trimmedName}`;

  const payload = JSON.stringify({
    title,
    body: message.content,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: `rira-${character.id}`,
    timestamp: message.timestamp,
    data: {
      characterId: character.id,
      url: `/?chat=${character.id}`,
    },
  });

  // Deduplicate before sending so a single device never gets duplicate notifications.
  const seenKeys = new Set<string>();
  const uniqueSubs: webpush.PushSubscription[] = [];
  for (const sub of record.pushSubscriptions) {
    if (!isValidPushEndpoint(sub?.endpoint) || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      continue;
    }
    const dedupeKey = `${sub.endpoint}|${sub.keys.p256dh}|${sub.keys.auth}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    uniqueSubs.push(sub);
  }

  let sentCount = 0;
  let dirty = uniqueSubs.length !== record.pushSubscriptions.length;
  const validSubs: webpush.PushSubscription[] = [];

  for (const sub of uniqueSubs) {
    try {
      await webpush.sendNotification(sub, payload, {
        TTL: 86400,
        urgency: 'high',
        topic: `rira-${character.id}`,
      });
      sentCount += 1;
      validSubs.push(sub);
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        // Subscription expired or unsubscribed on browser/FCM
        dirty = true;
      } else {
        validSubs.push(sub);
        if (isTransientPushFailure(statusCode)) {
          queuePushRetry(record, {
            id: message.id,
            endpoint: sub.endpoint,
            payload,
            characterId: character.id,
            attempts: 1,
          });
          dirty = true;
        }
        console.error(`Web Push delivery error (status ${statusCode || 'unknown'}):`, err);
      }
    }
  }

  record.pushSubscriptions = validSubs;
  if (dirty) {
    persistStore();
  }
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
    const rawName = String(raw?.name || '').trim().slice(0, 40);
    const lower = rawName.toLowerCase();
    const defaultLabel = cid === 'male' ? 'Male Chat' : 'Female Chat';
    const cleanName =
      !rawName || lower === 'aarav' || lower === 'ananya' || lower === 'rira'
        ? defaultLabel
        : rawName;
    return {
      id: cid,
      name: cleanName,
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
      // Preserve a recently-due nextAt (within 24h) so app sync never skips an overdue hourly check-in.
      if (
        !nextAt ||
        nextAt < nowMs - 24 * 60 * 60 * 1000 ||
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
    quietHoursEnabled: false,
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
    pendingPushRetries: existing?.pendingPushRetries || [],
    retryCounts: existing?.retryCounts || {},
    dailyCountDate: existing?.dailyCountDate === dateKey ? dateKey : dateKey,
    dailyCounts:
      existing?.dailyCountDate === dateKey
        ? existing.dailyCounts
        : { male: 0, female: 0 },
    dailyGoodMorningSent: existing?.dailyGoodMorningSent || {},
    dailyGoodNightSent: existing?.dailyGoodNightSent || {},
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

function createDefaultClientRecord(clientId: string): ClientSchedulerRecord {
  const nowMs = Date.now();
  const timezone = 'UTC';
  const { dateKey } = getLocalClock(new Date(nowMs), timezone);
  return {
    clientId,
    userName: 'Friend',
    preferredLanguage: 'auto',
    schedule: {
      autoMessagesEnabled: true,
      notificationsPaused: false,
      quietHoursEnabled: false,
      quietStart: '23:00',
      quietEnd: '07:30',
      timezone,
      notificationFrequency: 'hourly',
      characters: {
        male: {
          enabled: true,
          intervalMinutes: 60,
          fixedIntervalMode: true,
          morningEnabled: true,
          afternoonEnabled: true,
          eveningEnabled: true,
          nightEnabled: true,
          spontaneousEnabled: true,
          minIntervalMinutes: 60,
          maxIntervalMinutes: 60,
          nextScheduledAt: nowMs + 5 * 60 * 1000,
          lastSentAt: null,
        },
        female: {
          enabled: true,
          intervalMinutes: 60,
          fixedIntervalMode: true,
          morningEnabled: true,
          afternoonEnabled: true,
          eveningEnabled: true,
          nightEnabled: true,
          spontaneousEnabled: true,
          minIntervalMinutes: 60,
          maxIntervalMinutes: 60,
          nextScheduledAt: nowMs + 25 * 60 * 1000,
          lastSentAt: null,
        },
      },
    },
    characters: {
      male: {
        id: 'male',
        name: 'Male Chat',
        gender: 'male',
        personality: 'Warm, witty, supportive friend',
        tone: 'Warm and natural',
        bio: '',
        preferredLanguage: 'auto',
        romanceIntensity: 'playful',
      },
      female: {
        id: 'female',
        name: 'Female Chat',
        gender: 'female',
        personality: 'Caring, expressive, empathetic friend',
        tone: 'Warm and natural',
        bio: '',
        preferredLanguage: 'auto',
        romanceIntensity: 'playful',
      },
    },
    recentHistory: { male: [], female: [] },
    memories: { male: [], female: [] },
    styleProfiles: { male: null, female: null },
    recentProactive: { male: [], female: [] },
    pendingDelivery: { male: [], female: [] },
    dailyCountDate: dateKey,
    dailyCounts: { male: 0, female: 0 },
    dailyGoodMorningSent: {},
    dailyGoodNightSent: {},
    pushSubscriptions: [],
    updatedAt: nowMs,
  };
}

export function addPushSubscription(
  clientId: string,
  subscription: webpush.PushSubscription
): number {
  if (
    !isValidClientId(clientId) ||
    !isValidPushEndpoint(subscription?.endpoint) ||
    !subscription?.keys?.p256dh ||
    !subscription?.keys?.auth
  ) {
    return 0;
  }
  const store = ensureStore();
  const isSameDeviceSub = (s: webpush.PushSubscription) =>
    s.endpoint === subscription.endpoint ||
    (s.keys?.p256dh === subscription.keys.p256dh && s.keys?.auth === subscription.keys.auth);

  // Remove the same device subscription from any other clientId so it never receives duplicate pushes.
  for (const [otherId, otherRecord] of Object.entries(store.clients)) {
    if (otherId === clientId || !Array.isArray(otherRecord?.pushSubscriptions)) continue;
    const before = otherRecord.pushSubscriptions.length;
    otherRecord.pushSubscriptions = otherRecord.pushSubscriptions.filter(
      (s) => !isSameDeviceSub(s)
    );
    if (otherRecord.pushSubscriptions.length !== before) {
      otherRecord.updatedAt = Date.now();
    }
  }

  let record = getClientRecord(store, clientId);
  if (!record) {
    record = createDefaultClientRecord(clientId);
    store.clients[clientId] = record;
  }

  const filtered = record.pushSubscriptions.filter((s) => !isSameDeviceSub(s));
  filtered.push(subscription);
  record.pushSubscriptions = filtered.slice(-MAX_SUBSCRIPTIONS_PER_CLIENT);
  record.updatedAt = Date.now();
  persistStore();
  return record.pushSubscriptions.length;
}

export function removePushSubscription(clientId: string, endpoint: string): number {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) return 0;

  record.pushSubscriptions = record.pushSubscriptions.filter((s) => s.endpoint !== endpoint);
  if (Array.isArray(record.pendingPushRetries)) {
    record.pendingPushRetries = record.pendingPushRetries.filter((r) => r.endpoint !== endpoint);
  }
  record.updatedAt = Date.now();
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
        recentEmotion: maleSmart.recentEmotion.emotion,
        unansweredStreak: maleSmart.unansweredStreak,
        goodMorningSentToday: record.dailyGoodMorningSent?.male === dateKey,
        goodNightSentToday: record.dailyGoodNightSent?.male === dateKey,
      },
      female: {
        enabled: record.schedule.characters.female.enabled,
        intervalMinutes: record.schedule.characters.female.intervalMinutes ?? 60,
        nextScheduledAt: record.schedule.characters.female.nextScheduledAt,
        lastSentAt: record.schedule.characters.female.lastSentAt,
        sentToday: counts.female || 0,
        smartState: femaleSmart.state,
        recentEmotion: femaleSmart.recentEmotion.emotion,
        unansweredStreak: femaleSmart.unansweredStreak,
        goodMorningSentToday: record.dailyGoodMorningSent?.female === dateKey,
        goodNightSentToday: record.dailyGoodNightSent?.female === dateKey,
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
  ai: GoogleGenAI | null,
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
    determineTimeSlot(now, charSched, record.schedule.timezone, record, characterId) || 'spontaneous';
  const smart = analyzeSmartFriendshipState(record, characterId, now.getTime());
  let content: string;
  try {
    content = await generateProactiveMessage(
      ai,
      record,
      characterId,
      slot,
      smart.state,
      smart.recentEmotion
    );
  } catch (err) {
    if (err instanceof Error && err.message === 'SKIPPED_DUPLICATE') {
      return {
        pushSent: 0,
        skippedReason: 'Skipped because the generated message was too similar to a recent one.',
        schedule: record.schedule,
      };
    }
    throw err;
  }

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
  if (slot === 'morning') {
    record.dailyGoodMorningSent = { ...(record.dailyGoodMorningSent || {}), [characterId]: dateKey };
  } else if (slot === 'night') {
    record.dailyGoodNightSent = { ...(record.dailyGoodNightSent || {}), [characterId]: dateKey };
  }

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

export async function runSchedulerTick(ai: GoogleGenAI | null): Promise<{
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
      // Always drain queued Web Push retries safely first (even if autoMessagesEnabled was toggled off)
      if (Array.isArray(record.pendingPushRetries) && record.pendingPushRetries.length > 0) {
        await processPendingPushRetries(record);
      }
      if (!record.schedule.autoMessagesEnabled) continue;

      const { dateKey } = getLocalClock(now, record.schedule.timezone);
      if (record.dailyCountDate !== dateKey) {
        record.dailyCountDate = dateKey;
        record.dailyCounts = { male: 0, female: 0 };
      }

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

        // Prevent both separate chats from texting on the exact same minute
        const otherCid: CharacterSlot = cid === 'male' ? 'female' : 'male';
        const otherLastSent = record.schedule.characters[otherCid].lastSentAt || 0;
        if (otherLastSent > 0 && nowMs - otherLastSent < MIN_CHARACTER_GAP_MS) {
          charSched.nextScheduledAt = otherLastSent + MIN_CHARACTER_GAP_MS + 60_000;
          continue;
        }

        // Smart Friendship: respect active chats & temporary busy cues,
        // and keep checking in warmly later when the user has not replied.
        const smart = analyzeSmartFriendshipState(record, cid, nowMs);
        const dueGreeting = isDailyGreetingDue(now, record, cid);

        if ((smart.state === 'busy_deferred' || smart.state === 'recent_chat') && smart.deferUntil) {
          charSched.nextScheduledAt = Math.max(smart.deferUntil, nowMs + 10 * 60 * 1000);
          continue;
        }

        if ((record.dailyCounts[cid] || 0) >= dailyCap && !dueGreeting) {
          charSched.nextScheduledAt = nowMs + 60 * 60 * 1000;
          continue;
        }

        const slot = determineTimeSlot(now, charSched, record.schedule.timezone, record, cid);
        if (!slot) {
          charSched.nextScheduledAt = computeNextScheduledAt(
            nowMs,
            charSched,
            record.schedule
          );
          continue;
        }

        try {
          const content = await generateProactiveMessage(
            ai,
            record,
            cid,
            slot,
            smart.state,
            smart.recentEmotion
          );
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
          if (slot === 'morning') {
            record.dailyGoodMorningSent = { ...(record.dailyGoodMorningSent || {}), [cid]: dateKey };
          } else if (slot === 'night') {
            record.dailyGoodNightSent = { ...(record.dailyGoodNightSent || {}), [cid]: dateKey };
          }
          charSched.lastSentAt = sentTs;
          // Reset transient retry counter on success
          record.retryCounts = { ...(record.retryCounts || {}), [cid]: 0 };
          // Keep steady hourly check-ins; if 4+ consecutive messages go unanswered, check back in every 2 hours
          const baseNext = computeNextScheduledAt(sentTs, charSched, record.schedule);
          charSched.nextScheduledAt =
            smart.unansweredStreak >= 4
              ? Math.max(baseNext, sentTs + 2 * 60 * 60 * 1000)
              : baseNext;
          record.updatedAt = sentTs;

          // Save immediately so generated scheduled messages are never lost on crash/restart
          persistStore();

          await sendWebPushToClient(record, record.characters[cid], msg);
          sent += 1;
        } catch (err) {
          if (err instanceof Error && err.message === 'SKIPPED_DUPLICATE') {
            record.retryCounts = { ...(record.retryCounts || {}), [cid]: 0 };
            charSched.nextScheduledAt = computeNextScheduledAt(nowMs, charSched, record.schedule);
            continue;
          }
          const prevAttempts = record.retryCounts?.[cid] || 0;
          const nextAttempts = prevAttempts + 1;
          record.retryCounts = { ...(record.retryCounts || {}), [cid]: nextAttempts };
          // Capped exponential backoff: 5m -> 15m -> 30m -> 60m
          const backoffMinutes =
            nextAttempts === 1 ? 5 : nextAttempts === 2 ? 15 : nextAttempts === 3 ? 30 : 60;
          console.error(
            `Scheduler generation failed for ${record.clientId}/${cid} (attempt ${nextAttempts}, retrying in ${backoffMinutes}m):`,
            redactProviderSecrets(err)
          );
          charSched.nextScheduledAt = nowMs + backoffMinutes * 60 * 1000;
          persistStore();
        }
      }
    }

    persistStore();
  } finally {
    tickRunning = false;
  }

  return { checked, sent };
}
