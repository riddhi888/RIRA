import type { CharacterId, WhatsAppStyleProfile } from './types';

export interface ParsedWhatsAppMessage {
  sender: string;
  content: string;
  timestampMs: number | null;
}

export interface WhatsAppParticipantSummary {
  sender: string;
  messageCount: number;
  avgWords: number;
  topEmojis: string[];
}

export interface WhatsAppParseResult {
  fileName: string;
  totalMessages: number;
  messages: ParsedWhatsAppMessage[];
  participants: WhatsAppParticipantSummary[];
  skippedSystemOrMedia: number;
}

export interface WhatsAppLocalMetrics {
  messageCount: number;
  avgWordsPerMessage: number;
  shortRatioPercent: number;
  mediumRatioPercent: number;
  longRatioPercent: number;
  questionRatioPercent: number;
  multiMessageBurstPercent: number;
  avgReplyMinutes: number | null;
  bengaliScriptPercent: number;
  banglishPercent: number;
  hindiPercent: number;
  englishPercent: number;
  tuiCount: number;
  tumiCount: number;
  topEmojis: string[];
}

const MAX_WHATSAPP_FILE_BYTES = 15 * 1024 * 1024;
const MAX_PARSED_MESSAGES = 12_000;
const MAX_SAMPLE_MESSAGES = 75;
const MAX_SAMPLE_CHARS_TOTAL = 10_000;

// Clean invisible directional/formatting characters WhatsApp inserts around timestamps
function cleanLineMarks(line: string): string {
  return line
    .replace(/[\u200e\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/[\u202f\u00a0]/g, ' ');
}

const ANDROID_LINE_RE =
  /^(\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?)\s*[-–—]\s*([^:]+?):\s(.*)$/i;
const IOS_LINE_RE =
  /^\[(\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?)\]\s*([^:]+?):\s(.*)$/i;
const SYSTEM_ANDROID_RE =
  /^(\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?)\s*[-–—]\s*/i;
const SYSTEM_IOS_RE =
  /^\[(\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?)\]\s*/i;

const IGNORED_CONTENT_RE =
  /^(<media omitted>|media omitted|image omitted|video omitted|audio omitted|sticker omitted|gif omitted|document omitted|contact card omitted|location omitted|you deleted this message|this message was deleted|null|missed voice call|missed video call|waiting for this message.*|messages and calls are end-to-end encrypted.*)$/i;

const EMOJI_RE =
  /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1FA70}-\u{1FAFF}]/gu;

const BANGLISH_MARKER_RE =
  /\b(tui|tor|toke|tumi|tomar|tomake|ami|amar|amake|korchis|korcho|achis|acho|bolchis|bolcho|kemon|bhalo|valo|emon|koto|ekhon|ekta|onek|khub|khabo|khai|ghum|mon|kharap|chilo|hobe|hoyeche|hoye|lagche|parchi|parbo|ki|re|na|ta|toh|arey|oi|chol|ajke|kal|sotti|pagol|faltu|darun|sundor|kotha|bujhli|bujhecho|jash|jacchi|ashbo)\b/gi;

const HINGLISH_MARKER_RE =
  /\b(yaar|bhai|arre|kya|kaise|kaisi|kar raha|kar rahi|bata|sun|chal|accha|bahut|thoda|zyada|mast|pyaar|pyar|tera|teri|tujhe|mera|meri|mujhe|nahi|hun|hoon|hain|acha|khana|neend|gussa|pagal|mazaak|dost|baat)\b/gi;

const NICKNAME_MARKER_RE =
  /\b(pagol|pagal|pagli|mishti|shona|sona|jaan|jaanu|baby|babe|cutie|buddhu|dost|yaar|bhai|bro|bestie|sweetie|darling|trouble|troublemaker|pookie|softie|laddu|pyaare)\b|পাগল|সোনা|মিষ্টি|जान|पगले|पगली/i;

const TUI_RE =
  /\b(tui|tor|toke|korchis|achis|bolchis|gelis|khelis|parbi|korbi|bujhli|ashbi|khabi)\b|(তুই|তোর|তোকে|করছিস|আছিস|বলছিস|পারবি|করবি)/gi;
const TUMI_RE =
  /\b(tumi|tomar|tomake|korcho|acho|bolcho|parbe|korbe|bujhecho|ashbe|khabe|khao)\b|(তুমি|তোমার|তোমাকে|করছো|আছো|বলছো|পারবে|করবে)/gi;

function parseDateTimeLoose(dateStr: string, timeStr: string): number | null {
  try {
    const dParts = dateStr.split(/[/.-]/).map(Number);
    if (dParts.length !== 3 || dParts.some((n) => !Number.isFinite(n))) return null;

    let year = dParts[2];
    let month = dParts[1];
    let day = dParts[0];

    if (dParts[0] > 1900) {
      year = dParts[0];
      month = dParts[1];
      day = dParts[2];
    } else {
      if (year < 100) year += 2000;
      if (dParts[1] > 12 && dParts[0] <= 12) {
        month = dParts[0];
        day = dParts[1];
      }
    }

    const tClean = timeStr.trim().toLowerCase().replace(/\./g, '');
    const tMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(tClean);
    if (!tMatch) return null;

    let hour = Number(tMatch[1]);
    const minute = Number(tMatch[2]);
    const second = tMatch[3] ? Number(tMatch[3]) : 0;
    const ampm = tMatch[4];

    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;

    const dt = new Date(year, month - 1, day, hour, minute, second);
    const ms = dt.getTime();
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function extractEmojis(text: string): string[] {
  return text.match(EMOJI_RE) || [];
}

function getTopEmojis(messages: ParsedWhatsAppMessage[], max = 6): string[] {
  const counts = new Map<string, number>();
  for (const m of messages) {
    for (const em of extractEmojis(m.content)) {
      counts.set(em, (counts.get(em) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([em]) => em);
}

export function sanitizeWhatsAppSampleText(raw: string): string {
  return raw
    // Strip URLs
    .replace(/https?:\/\/\S+|www\.\S+/gi, '[link]')
    // Strip email addresses
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]')
    // Strip phone-like sequences and long numeric tokens (OTPs, account numbers, cards)
    .replace(/(?:\+?\d[\d\s\-()]{6,}\d)/g, '[number]')
    .replace(/\b\d{4,}\b/g, '[digits]')
    // Strip @mentions
    .replace(/@[A-Za-z0-9_.-]{2,}/g, '@friend')
    // Strip WhatsApp edited markers
    .replace(/<this message was edited>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

export function parseWhatsAppChatText(rawText: string, fileName = 'chat.txt'): WhatsAppParseResult {
  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const parsed: ParsedWhatsAppMessage[] = [];
  let skippedSystemOrMedia = 0;

  let current: ParsedWhatsAppMessage | null = null;

  const commitCurrent = () => {
    if (!current) return;
    const cleaned = current.content
      .replace(/<this message was edited>/gi, '')
      .trim();
    const senderClean = current.sender.trim().slice(0, 60);
    if (!cleaned || !senderClean || IGNORED_CONTENT_RE.test(cleaned)) {
      skippedSystemOrMedia += 1;
    } else if (/messages and calls are end-to-end encrypted/i.test(cleaned)) {
      skippedSystemOrMedia += 1;
    } else {
      parsed.push({
        sender: senderClean,
        content: cleaned.slice(0, 1200),
        timestampMs: current.timestampMs,
      });
    }
    current = null;
  };

  for (const rawLine of lines) {
    const line = cleanLineMarks(rawLine);
    const match = ANDROID_LINE_RE.exec(line) || IOS_LINE_RE.exec(line);
    if (match) {
      commitCurrent();
      current = {
        sender: match[3],
        content: match[4],
        timestampMs: parseDateTimeLoose(match[1], match[2]),
      };
      continue;
    }

    // Check if this is a WhatsApp system event line (no "sender: message" pattern)
    if (SYSTEM_ANDROID_RE.test(line) || SYSTEM_IOS_RE.test(line)) {
      commitCurrent();
      skippedSystemOrMedia += 1;
      continue;
    }

    // Multi-line continuation of the previous message
    if (current && line.trim()) {
      current.content += `\n${line}`;
    }
  }
  commitCurrent();

  // Keep the most recent window so large exports stay snappy & relevant
  const recentMessages =
    parsed.length > MAX_PARSED_MESSAGES ? parsed.slice(-MAX_PARSED_MESSAGES) : parsed;

  const bySender = new Map<string, ParsedWhatsAppMessage[]>();
  for (const msg of recentMessages) {
    const existing = bySender.get(msg.sender);
    if (existing) existing.push(msg);
    else bySender.set(msg.sender, [msg]);
  }

  const participants: WhatsAppParticipantSummary[] = Array.from(bySender.entries())
    .map(([sender, msgs]) => {
      const totalWords = msgs.reduce((sum, m) => sum + countWords(m.content), 0);
      return {
        sender,
        messageCount: msgs.length,
        avgWords: msgs.length > 0 ? Math.round((totalWords / msgs.length) * 10) / 10 : 0,
        topEmojis: getTopEmojis(msgs, 4),
      };
    })
    .sort((a, b) => b.messageCount - a.messageCount);

  return {
    fileName: fileName.slice(0, 120),
    totalMessages: recentMessages.length,
    messages: recentMessages,
    participants,
    skippedSystemOrMedia,
  };
}

export async function readAndParseWhatsAppFile(file: File): Promise<WhatsAppParseResult> {
  if (!file.name.toLowerCase().endsWith('.txt') && file.type && !file.type.startsWith('text/')) {
    throw new Error('Please upload an exported WhatsApp .txt file.');
  }
  if (file.size === 0) {
    throw new Error('That file appears to be empty.');
  }
  if (file.size > MAX_WHATSAPP_FILE_BYTES) {
    throw new Error('File is too large (max 15 MB). Export the chat without media.');
  }

  const text = await file.text();
  const result = parseWhatsAppChatText(text, file.name);
  if (result.totalMessages < 5) {
    throw new Error(
      'Could not find enough WhatsApp messages in this .txt file. Export the chat from WhatsApp ("Without media") and try again.'
    );
  }
  return result;
}

export function computeSpeakerMetrics(
  allMessages: ParsedWhatsAppMessage[],
  targetSender: string
): WhatsAppLocalMetrics {
  const speakerMsgs = allMessages.filter((m) => m.sender === targetSender);
  const count = speakerMsgs.length;
  if (count === 0) {
    return {
      messageCount: 0,
      avgWordsPerMessage: 0,
      shortRatioPercent: 0,
      mediumRatioPercent: 0,
      longRatioPercent: 0,
      questionRatioPercent: 0,
      multiMessageBurstPercent: 0,
      avgReplyMinutes: null,
      bengaliScriptPercent: 0,
      banglishPercent: 0,
      hindiPercent: 0,
      englishPercent: 0,
      tuiCount: 0,
      tumiCount: 0,
      topEmojis: [],
    };
  }

  let totalWords = 0;
  let shortCount = 0;
  let medCount = 0;
  let longCount = 0;
  let questionCount = 0;
  let bengaliScriptCount = 0;
  let banglishCount = 0;
  let hindiCount = 0;
  let englishCount = 0;
  let tuiCount = 0;
  let tumiCount = 0;

  for (const m of speakerMsgs) {
    const words = countWords(m.content);
    totalWords += words;
    if (words <= 4) shortCount += 1;
    else if (words <= 15) medCount += 1;
    else longCount += 1;

    if (m.content.includes('?')) questionCount += 1;

    const hasBengaliScript = /[\u0980-\u09FF]/.test(m.content);
    const hasDevanagari = /[\u0900-\u097F]/.test(m.content);
    const hasBanglish = BANGLISH_MARKER_RE.test(m.content);
    BANGLISH_MARKER_RE.lastIndex = 0;
    const hasHinglish = HINGLISH_MARKER_RE.test(m.content);
    HINGLISH_MARKER_RE.lastIndex = 0;

    if (hasBengaliScript) bengaliScriptCount += 1;
    else if (hasDevanagari) hindiCount += 1;
    else if (hasBanglish) banglishCount += 1;
    else if (hasHinglish) hindiCount += 1;
    else englishCount += 1;

    tuiCount += (m.content.match(TUI_RE) || []).length;
    tumiCount += (m.content.match(TUMI_RE) || []).length;
  }

  // Reply latency & multi-message burst rhythm across full conversation
  let consecutiveCount = 0;
  const replyDeltasMins: number[] = [];
  for (let i = 1; i < allMessages.length; i++) {
    const prev = allMessages[i - 1];
    const curr = allMessages[i];
    if (curr.sender !== targetSender) continue;
    if (prev.sender === targetSender) {
      consecutiveCount += 1;
    } else if (prev.timestampMs && curr.timestampMs && curr.timestampMs >= prev.timestampMs) {
      const diffMins = (curr.timestampMs - prev.timestampMs) / 60_000;
      if (diffMins <= 120) {
        replyDeltasMins.push(diffMins);
      }
    }
  }

  const avgReplyMinutes =
    replyDeltasMins.length > 0
      ? Math.round(
          (replyDeltasMins.reduce((a, b) => a + b, 0) / replyDeltasMins.length) * 10
        ) / 10
      : null;

  return {
    messageCount: count,
    avgWordsPerMessage: Math.round((totalWords / count) * 10) / 10,
    shortRatioPercent: Math.round((shortCount / count) * 100),
    mediumRatioPercent: Math.round((medCount / count) * 100),
    longRatioPercent: Math.round((longCount / count) * 100),
    questionRatioPercent: Math.round((questionCount / count) * 100),
    multiMessageBurstPercent: Math.round((consecutiveCount / count) * 100),
    avgReplyMinutes,
    bengaliScriptPercent: Math.round((bengaliScriptCount / count) * 100),
    banglishPercent: Math.round((banglishCount / count) * 100),
    hindiPercent: Math.round((hindiCount / count) * 100),
    englishPercent: Math.round((englishCount / count) * 100),
    tuiCount,
    tumiCount,
    topEmojis: getTopEmojis(speakerMsgs, 8),
  };
}

/**
 * Selects a diverse, PII-redacted sample of the chosen speaker's messages
 * for server-side style analysis. No full raw chat log leaves the browser.
 */
export function buildRedactedStyleSamples(
  allMessages: ParsedWhatsAppMessage[],
  targetSender: string
): string[] {
  const speakerMsgs = allMessages
    .filter((m) => m.sender === targetSender)
    .map((m) => sanitizeWhatsAppSampleText(m.content))
    .filter((text) => text.length >= 2 && text !== '[link]' && text !== '[number]');

  if (speakerMsgs.length === 0) return [];

  const buckets = {
    humor: [] as string[],
    nicknames: [] as string[],
    caring: [] as string[],
    emotional: [] as string[],
    bengaliOrBanglish: [] as string[],
    hindiOrHinglish: [] as string[],
    longer: [] as string[],
    general: [] as string[],
  };

  for (const text of speakerMsgs) {
    if (NICKNAME_MARKER_RE.test(text)) {
      buckets.nicknames.push(text);
    } else if (/(haha|hehe|lol|lmao|pagol|faltu|joke|funny|masti|mazaak|😂|🤣|😜|😝|মজা|হাসি|मज़ाक)/i.test(text)) {
      buckets.humor.push(text);
    } else if (/(eat|ate|food|sleep|slept|rest|care|safe|ghum|khabar|khai|osustho|bhalo thak|khana|neend|খেয়েছ|ঘুম|ভালো থেকো|खाना|नींद)/i.test(text)) {
      buckets.caring.push(text);
    } else if (/(miss|sad|lonely|sorry|hurt|love|proud|feel|heart|mon kharap|kosto|ekla|bhalobashi|pyaar|yaad|❤️|🥺|🫂|😢|মন খারাপ|কষ্ট|प्यार)/i.test(text)) {
      buckets.emotional.push(text);
    } else if (/[\u0980-\u09FF]/.test(text) || BANGLISH_MARKER_RE.test(text)) {
      BANGLISH_MARKER_RE.lastIndex = 0;
      buckets.bengaliOrBanglish.push(text);
    } else if (/[\u0900-\u097F]/.test(text) || HINGLISH_MARKER_RE.test(text)) {
      HINGLISH_MARKER_RE.lastIndex = 0;
      buckets.hindiOrHinglish.push(text);
    } else if (countWords(text) >= 14) {
      buckets.longer.push(text);
    } else {
      buckets.general.push(text);
    }
  }

  const pickSpread = (arr: string[], limit: number): string[] => {
    if (arr.length <= limit) return arr;
    const out: string[] = [];
    const step = arr.length / limit;
    for (let i = 0; i < limit; i++) {
      out.push(arr[Math.floor(i * step)]);
    }
    return out;
  };

  const candidates = [
    ...pickSpread(buckets.nicknames, 12),
    ...pickSpread(buckets.humor, 12),
    ...pickSpread(buckets.caring, 12),
    ...pickSpread(buckets.emotional, 12),
    ...pickSpread(buckets.bengaliOrBanglish, 14),
    ...pickSpread(buckets.hindiOrHinglish, 12),
    ...pickSpread(buckets.longer, 8),
    ...pickSpread(buckets.general, 14),
  ];

  const seen = new Set<string>();
  const finalSamples: string[] = [];
  let totalChars = 0;

  for (const s of candidates) {
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    if (finalSamples.length >= MAX_SAMPLE_MESSAGES) break;
    if (totalChars + s.length > MAX_SAMPLE_CHARS_TOTAL) break;
    seen.add(key);
    finalSamples.push(s);
    totalChars += s.length;
  }

  return finalSamples;
}

export async function analyzeWhatsAppStyleRemote(params: {
  characterId: CharacterId;
  characterName: string;
  speakerLabel: string;
  fileName: string;
  samples: string[];
  metrics: WhatsAppLocalMetrics;
}): Promise<WhatsAppStyleProfile> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 55_000);
  try {
    const res = await fetch('/api/whatsapp/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        characterId: params.characterId,
        characterName: params.characterName,
        speakerLabel: params.speakerLabel.slice(0, 60),
        fileName: params.fileName.slice(0, 120),
        samples: params.samples,
        metrics: params.metrics,
      }),
    });
    const raw = await res.text();
    let data: Partial<WhatsAppStyleProfile> & { error?: string; profile?: WhatsAppStyleProfile } = {};
    if (raw) {
      try {
        data = JSON.parse(raw) as typeof data;
      } catch {
        data = {};
      }
    }
    if (!res.ok || !data.profile) {
      throw new Error(
        data.error ||
          'Could not analyze the WhatsApp style right now. Check your connection and try again.'
      );
    }
    return data.profile;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Style analysis timed out. Please try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }
}
