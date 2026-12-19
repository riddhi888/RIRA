import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CharacterId,
  GeminiVoiceName,
  PreferredLanguage,
  VoiceEngine,
  VoiceLanguage,
} from './types';

export type PlaybackStatus = 'idle' | 'speaking' | 'paused';

export interface VoiceSupportSummary {
  ttsSupported: boolean;
  sttNativeSupported: boolean;
  bengaliAvailable: boolean;
  hindiAvailable: boolean;
  englishAvailable: boolean;
  voices: SpeechSynthesisVoice[];
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [altIndex: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const FEMALE_VOICE_HINTS = [
  'female',
  'woman',
  'ananya',
  'lekha',
  'tanisha',
  'kalpana',
  'heera',
  'swara',
  'nisha',
  'aditi',
  'raveena',
  'neerja',
  'samantha',
  'karen',
  'victoria',
  'zira',
  'aria',
  'jenny',
  'sonia',
  'natasha',
  'veena',
  'tessa',
  'moira',
  'fiona',
];

const MALE_VOICE_HINTS = [
  'male',
  'man',
  'rishi',
  'hemant',
  'prabhat',
  'madhur',
  'nabanita',
  'bashkar',
  'pradeep',
  'david',
  'mark',
  'alex',
  'daniel',
  'guy',
  'ryan',
  'thomas',
  'oliver',
  'george',
  'arthur',
  'aaron',
];

export function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

export function isNativeSttSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

export function summarizeVoiceSupport(voices: SpeechSynthesisVoice[]): VoiceSupportSummary {
  const langs = voices.map((v) => v.lang.toLowerCase());
  return {
    ttsSupported: isTtsSupported(),
    sttNativeSupported: isNativeSttSupported(),
    bengaliAvailable: langs.some((l) => l.startsWith('bn')),
    hindiAvailable: langs.some((l) => l.startsWith('hi')),
    englishAvailable: langs.some((l) => l.startsWith('en')),
    voices,
  };
}

export function useBrowserVoices(): VoiceSupportSummary {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => {
    if (!isTtsSupported()) return [];
    return window.speechSynthesis.getVoices();
  });

  useEffect(() => {
    if (!isTtsSupported()) return;
    const update = () => {
      setVoices(window.speechSynthesis.getVoices());
    };
    update();
    window.speechSynthesis.addEventListener?.('voiceschanged', update);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', update);
    };
  }, []);

  return summarizeVoiceSupport(voices);
}

export function cleanTextForSpeech(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/[*_`~#<>]/g, ' ')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectSpeechLang(
  text: string,
  preferredLanguage: PreferredLanguage,
  voiceLanguage: VoiceLanguage
): string {
  const hasBengaliScript = /[\u0980-\u09FF]/.test(text);
  if (hasBengaliScript) {
    return voiceLanguage === 'bn-IN' ? 'bn-IN' : 'bn-BD';
  }

  const hasHindiScript = /[\u0900-\u097F]/.test(text);
  if (hasHindiScript) {
    return 'hi-IN';
  }

  if (preferredLanguage === 'bengali') return voiceLanguage === 'bn-IN' ? 'bn-IN' : 'bn-BD';
  if (preferredLanguage === 'hindi') return 'hi-IN';
  if (voiceLanguage === 'hi-IN') return 'hi-IN';
  if (voiceLanguage === 'bn-BD' || voiceLanguage === 'bn-IN') {
    // Latin script (e.g. Banglish) reads most naturally with en-IN / en-US when no Bengali script is present
    return 'en-IN';
  }
  return 'en-US';
}

export function pickVoiceForCharacter(
  voices: SpeechSynthesisVoice[],
  targetLang: string,
  gender: CharacterId,
  preferredVoiceURI?: string | null
): { voice: SpeechSynthesisVoice | null; exactLangAvailable: boolean } {
  if (voices.length === 0) {
    return { voice: null, exactLangAvailable: false };
  }

  const baseLang = targetLang.split('-')[0].toLowerCase();

  const langMatched = voices.filter((v) => v.lang.toLowerCase().startsWith(baseLang));
  const exactLangAvailable = langMatched.length > 0;

  if (preferredVoiceURI) {
    const manual = voices.find((v) => v.voiceURI === preferredVoiceURI);
    if (manual && (manual.lang.toLowerCase().startsWith(baseLang) || !exactLangAvailable)) {
      return { voice: manual, exactLangAvailable: manual.lang.toLowerCase().startsWith(baseLang) };
    }
  }

  // Fallback chain if Bengali/Hindi voice isn't installed on device
  let pool = langMatched;
  if (pool.length === 0 && baseLang === 'bn') {
    pool = voices.filter((v) => v.lang.toLowerCase() === 'en-in');
  }
  if (pool.length === 0) {
    pool = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
  }
  if (pool.length === 0) {
    pool = voices;
  }

  const targetLower = targetLang.toLowerCase();
  const desiredHints = gender === 'female' ? FEMALE_VOICE_HINTS : MALE_VOICE_HINTS;
  const oppositeHints = gender === 'female' ? MALE_VOICE_HINTS : FEMALE_VOICE_HINTS;

  const scored = pool.map((v) => {
    let score = 0;
    const name = v.name.toLowerCase();
    const lang = v.lang.toLowerCase();
    if (lang === targetLower) score += 25;
    else if (lang.startsWith(baseLang)) score += 15;
    if (desiredHints.some((h) => name.includes(h))) score += 20;
    if (oppositeHints.some((h) => name.includes(h))) score -= 18;
    if (name.includes('google') || name.includes('natural')) score += 6;
    if (v.default) score += 2;
    return { v, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    voice: scored[0]?.v || null,
    exactLangAvailable,
  };
}

function splitIntoSpeechChunks(text: string): string[] {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) return [];
  const rawParts = cleaned.split(/(?<=[.!?।\n])\s+/);
  const chunks: string[] = [];
  let buffer = '';

  for (const part of rawParts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if ((buffer + ' ' + trimmed).trim().length <= 180) {
      buffer = (buffer + ' ' + trimmed).trim();
    } else {
      if (buffer) chunks.push(buffer);
      if (trimmed.length <= 180) {
        buffer = trimmed;
      } else {
        // Hard-split very long clauses at commas or spaces
        const words = trimmed.split(/\s+/);
        let sub = '';
        for (const w of words) {
          if ((sub + ' ' + w).trim().length > 170) {
            if (sub) chunks.push(sub);
            sub = w;
          } else {
            sub = (sub + ' ' + w).trim();
          }
        }
        buffer = sub;
      }
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}

export interface SpeakOptions {
  messageId: string;
  characterId: CharacterId;
  text: string;
  preferredLanguage: PreferredLanguage;
  voiceLanguage: VoiceLanguage;
  speechRate: number;
  preferredVoiceURI?: string | null;
  onComplete?: () => void;
  onUnavailableNotice?: (msg: string) => void;
}

export function useVoicePlayback() {
  const support = useBrowserVoices();
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [activeCharacterId, setActiveCharacterId] = useState<CharacterId | null>(null);
  const [activeVoiceLabel, setActiveVoiceLabel] = useState<string | null>(null);

  const sessionIdRef = useRef(0);
  const chunksRef = useRef<string[]>([]);
  const chunkIndexRef = useRef(0);
  const currentOptionsRef = useRef<SpeakOptions | null>(null);
  const currentVoiceRef = useRef<{ voice: SpeechSynthesisVoice | null; lang: string }>({
    voice: null,
    lang: 'en-US',
  });

  const stop = useCallback(() => {
    sessionIdRef.current += 1;
    chunksRef.current = [];
    chunkIndexRef.current = 0;
    currentOptionsRef.current = null;
    if (isTtsSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setStatus('idle');
    setActiveMessageId(null);
    setActiveCharacterId(null);
    setActiveVoiceLabel(null);
  }, []);

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      if (isTtsSupported()) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const speakChunkAtIndex = useCallback(
    (index: number, sessionId: number) => {
      if (sessionId !== sessionIdRef.current) return;
      const chunks = chunksRef.current;
      const opts = currentOptionsRef.current;
      if (!opts || index >= chunks.length || !isTtsSupported()) {
        if (sessionId === sessionIdRef.current) {
          setStatus('idle');
          setActiveMessageId(null);
          setActiveCharacterId(null);
          setActiveVoiceLabel(null);
          opts?.onComplete?.();
        }
        return;
      }

      chunkIndexRef.current = index;
      const utterance = new SpeechSynthesisUtterance(chunks[index]);
      const { voice, lang } = currentVoiceRef.current;
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = lang;
      }
      utterance.rate = opts.speechRate;
      utterance.pitch = opts.characterId === 'female' ? 1.05 : 0.94;

      utterance.onend = () => {
        if (sessionId !== sessionIdRef.current) return;
        speakChunkAtIndex(index + 1, sessionId);
      };

      utterance.onerror = (ev) => {
        if (sessionId !== sessionIdRef.current) return;
        if (ev.error === 'interrupted' || ev.error === 'canceled') return;
        setStatus('idle');
        setActiveMessageId(null);
        setActiveCharacterId(null);
        setActiveVoiceLabel(null);
      };

      window.speechSynthesis.speak(utterance);
    },
    []
  );

  const play = useCallback(
    (opts: SpeakOptions) => {
      if (!isTtsSupported()) {
        opts.onUnavailableNotice?.('Text-to-speech is not supported in this browser.');
        return;
      }

      const chunks = splitIntoSpeechChunks(opts.text);
      if (chunks.length === 0) return;

      sessionIdRef.current += 1;
      const mySession = sessionIdRef.current;

      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }

      const voices = window.speechSynthesis.getVoices();
      const targetLang = detectSpeechLang(opts.text, opts.preferredLanguage, opts.voiceLanguage);
      const { voice, exactLangAvailable } = pickVoiceForCharacter(
        voices,
        targetLang,
        opts.characterId,
        opts.preferredVoiceURI
      );

      if (targetLang.startsWith('bn') && !exactLangAvailable) {
        opts.onUnavailableNotice?.(
          'No native Bengali TTS voice is installed on this browser; using fallback voice.'
        );
      }

      chunksRef.current = chunks;
      chunkIndexRef.current = 0;
      currentOptionsRef.current = opts;
      currentVoiceRef.current = { voice, lang: targetLang };

      setStatus('speaking');
      setActiveMessageId(opts.messageId);
      setActiveCharacterId(opts.characterId);
      setActiveVoiceLabel(voice ? `${voice.name} (${voice.lang})` : targetLang);

      speakChunkAtIndex(0, mySession);
    },
    [speakChunkAtIndex]
  );

  const pause = useCallback(() => {
    if (!isTtsSupported() || status !== 'speaking') return;
    try {
      window.speechSynthesis.pause();
    } catch {
      // ignore
    }
    setStatus('paused');
  }, [status]);

  const resume = useCallback(() => {
    if (!isTtsSupported() || status !== 'paused') return;
    setStatus('speaking');
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        return;
      }
    } catch {
      // fall through to chunk replay
    }

    // Fallback for browsers where speechSynthesis.pause cancels utterance
    const currentIndex = chunkIndexRef.current;
    const mySession = sessionIdRef.current;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    speakChunkAtIndex(currentIndex, mySession);
  }, [status, speakChunkAtIndex]);

  const toggleMessage = useCallback(
    (opts: SpeakOptions) => {
      if (activeMessageId === opts.messageId) {
        if (status === 'speaking') {
          pause();
          return;
        }
        if (status === 'paused') {
          resume();
          return;
        }
      }
      play(opts);
    },
    [activeMessageId, status, pause, resume, play]
  );

  return {
    support,
    status,
    activeMessageId,
    activeCharacterId,
    activeVoiceLabel,
    play,
    pause,
    resume,
    stop,
    toggleMessage,
  };
}

export interface SpeechInputHookOptions {
  language: VoiceLanguage;
  continuous?: boolean;
  silenceTimeoutMs?: number;
  onFinalTranscript?: (text: string) => void;
  onInterimTranscript?: (text: string) => void;
  onError?: (code: string) => void;
  onNotify?: (msg: string) => void;
}

export function useSpeechRecognitionInput({
  language,
  continuous = true,
  silenceTimeoutMs = 0,
  onFinalTranscript,
  onInterimTranscript,
  onError,
  onNotify,
}: SpeechInputHookOptions) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [interimText, setInterimText] = useState('');

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const finalAccRef = useRef('');
  const latestTranscriptRef = useRef('');
  const suppressFinalizeRef = useRef(false);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isRecordingRef = useRef(false);
  const isTranscribingRef = useRef(false);
  isRecordingRef.current = isRecording;
  isTranscribingRef.current = isTranscribing;

  const callbacksRef = useRef({
    onFinalTranscript,
    onInterimTranscript,
    onError,
    onNotify,
    silenceTimeoutMs,
  });
  callbacksRef.current = {
    onFinalTranscript,
    onInterimTranscript,
    onError,
    onNotify,
    silenceTimeoutMs,
  };

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const stopListening = useCallback(() => {
    clearSilenceTimer();
    suppressFinalizeRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    setIsRecording(false);
  }, [clearSilenceTimer]);

  const abortListening = useCallback(() => {
    clearSilenceTimer();
    suppressFinalizeRef.current = true;
    finalAccRef.current = '';
    latestTranscriptRef.current = '';
    setInterimText('');
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    setIsRecording(false);
  }, [clearSilenceTimer]);

  useEffect(() => {
    return () => {
      abortListening();
    };
  }, [abortListening]);

  const startMediaRecorderFallback = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setIsRecording(false);
        if (suppressFinalizeRef.current) {
          suppressFinalizeRef.current = false;
          return;
        }
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 250) return;

        setIsTranscribing(true);
        try {
          const reader = new FileReader();
          const base64 = await new Promise<string>((resolve, reject) => {
            reader.onerror = () => reject(new Error('Failed to read audio'));
            reader.onload = () => {
              const res = String(reader.result || '');
              const idx = res.indexOf(',');
              resolve(idx >= 0 ? res.slice(idx + 1) : res);
            };
            reader.readAsDataURL(blob);
          });

          const response = await fetch('/api/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64: base64,
              mimeType,
              languageHint: language,
            }),
          });
          const data = await response.json();
          if (suppressFinalizeRef.current) {
            suppressFinalizeRef.current = false;
            return;
          }
          if (!response.ok) {
            throw new Error(data.error || 'Voice transcription failed');
          }
          const transcript = String(data.transcript || '').trim();
          if (transcript) {
            callbacksRef.current.onFinalTranscript?.(transcript);
          } else {
            callbacksRef.current.onNotify?.('Could not hear speech clearly. Try again.');
          }
        } catch (err) {
          callbacksRef.current.onNotify?.(
            err instanceof Error ? err.message : 'Voice transcription failed'
          );
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start();
      setIsRecording(true);
    } catch {
      setIsRecording(false);
      callbacksRef.current.onError?.('not-allowed');
      callbacksRef.current.onNotify?.('Microphone permission is required for voice input.');
    }
  }, [language]);

  const startListening = useCallback(() => {
    if (isRecordingRef.current || isTranscribingRef.current) return;
    clearSilenceTimer();
    suppressFinalizeRef.current = false;
    finalAccRef.current = '';
    latestTranscriptRef.current = '';
    setInterimText('');

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (SpeechRec) {
      try {
        const recognition = new SpeechRec();
        recognition.lang = language || 'en-US';
        recognition.interimResults = true;
        recognition.continuous = continuous;

        recognition.onresult = (event: SpeechRecognitionEventLike) => {
          if (suppressFinalizeRef.current) return;
          let finalized = '';
          let interim = '';
          for (let i = 0; i < event.results.length; i++) {
            const txt = event.results[i][0]?.transcript || '';
            if (event.results[i].isFinal) {
              finalized += (finalized ? ' ' : '') + txt.trim();
            } else {
              interim += (interim ? ' ' : '') + txt.trim();
            }
          }
          finalAccRef.current = finalized.trim();
          const combined = [finalized, interim].filter(Boolean).join(' ').trim();
          latestTranscriptRef.current = combined;
          setInterimText(combined);
          callbacksRef.current.onInterimTranscript?.(combined);

          if (combined && callbacksRef.current.silenceTimeoutMs > 0) {
            clearSilenceTimer();
            silenceTimerRef.current = setTimeout(() => {
              if (recognitionRef.current === recognition) {
                try {
                  recognition.stop();
                } catch {
                  // ignore
                }
              }
            }, callbacksRef.current.silenceTimeoutMs);
          }
        };

        recognition.onerror = (event) => {
          clearSilenceTimer();
          const code = event.error || 'unknown';
          if (recognitionRef.current === recognition) {
            recognitionRef.current = null;
          }
          setIsRecording(false);
          if (code === 'aborted' || suppressFinalizeRef.current) return;
          if (code === 'no-speech') {
            callbacksRef.current.onError?.('no-speech');
            return;
          }
          if (code === 'not-allowed' || code === 'audio-capture') {
            callbacksRef.current.onError?.(code);
            callbacksRef.current.onNotify?.(
              'Microphone access denied. Please allow microphone permissions.'
            );
          } else if (code === 'network' || code === 'service-not-allowed') {
            void startMediaRecorderFallback();
          } else {
            callbacksRef.current.onError?.(code);
          }
        };

        recognition.onend = () => {
          clearSilenceTimer();
          if (recognitionRef.current === recognition) {
            recognitionRef.current = null;
          }
          setIsRecording(false);
          const wasSuppressed = suppressFinalizeRef.current;
          suppressFinalizeRef.current = false;
          const finalOut = (finalAccRef.current || latestTranscriptRef.current).trim();
          finalAccRef.current = '';
          latestTranscriptRef.current = '';
          setInterimText('');
          if (!wasSuppressed && finalOut) {
            callbacksRef.current.onFinalTranscript?.(finalOut);
          }
        };

        recognitionRef.current = recognition;
        recognition.start();
        setIsRecording(true);
        return;
      } catch {
        // Fallback below
      }
    }

    void startMediaRecorderFallback();
  }, [language, continuous, clearSilenceTimer, startMediaRecorderFallback]);

  const toggleListening = useCallback(() => {
    if (isRecordingRef.current) {
      stopListening();
    } else {
      startListening();
    }
  }, [stopListening, startListening]);

  return {
    isRecording,
    isTranscribing,
    interimText,
    startListening,
    stopListening,
    abortListening,
    toggleListening,
  };
}

export type MicPermissionState = 'prompt' | 'granted' | 'denied' | 'unsupported';

export interface CallAudioMonitorOptions {
  isAiSpeaking: boolean;
  bargeInEnabled: boolean;
  onBargeIn?: () => void;
}

/**
 * Monitors live microphone audio levels via Web Audio API during an active voice call,
 * manages echo-cancelled MediaStream tracks & mute, and detects sustained user speech
 * to allow natural barge-in interruption while the AI is speaking.
 */
export function useCallAudioMonitor({
  isAiSpeaking,
  bargeInEnabled,
  onBargeIn,
}: CallAudioMonitorOptions) {
  const [permissionState, setPermissionState] = useState<MicPermissionState>(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return 'unsupported';
    }
    return 'prompt';
  });
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [isMuted, setIsMutedState] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [bands, setBands] = useState<number[]>(() => Array(12).fill(0.08));

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const noiseFloorRef = useRef(0.015);
  const bargeStartRef = useRef<number | null>(null);
  const aiSpeakingSinceRef = useRef<number>(0);
  const bargeCooldownUntilRef = useRef<number>(0);
  const lastUiPushRef = useRef<number>(0);

  const stateRef = useRef({ isAiSpeaking, bargeInEnabled, isMuted, onBargeIn });
  stateRef.current = { isAiSpeaking, bargeInEnabled, isMuted, onBargeIn };

  useEffect(() => {
    if (isAiSpeaking) {
      aiSpeakingSinceRef.current = performance.now();
      bargeStartRef.current = null;
    } else {
      bargeStartRef.current = null;
    }
  }, [isAiSpeaking]);

  const stopMonitor = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    bargeStartRef.current = null;
    setIsMonitoring(false);
    setMicLevel(0);
    setBands(Array(12).fill(0.08));
  }, []);

  const setMuted = useCallback((muted: boolean) => {
    setIsMutedState(muted);
    if (streamRef.current) {
      streamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = !muted;
      });
    }
    if (muted) {
      bargeStartRef.current = null;
      setMicLevel(0);
      setBands(Array(12).fill(0.08));
    }
  }, []);

  const requestMicAndStart = useCallback(async (): Promise<boolean> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setPermissionState('unsupported');
      return false;
    }
    stopMonitor();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      stream.getAudioTracks().forEach((track) => {
        track.enabled = !stateRef.current.isMuted;
      });
      setPermissionState('granted');

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }
      audioCtxRef.current = ctx;

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      const timeData = new Uint8Array(analyser.fftSize);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      setIsMonitoring(true);

      const tick = (now: number) => {
        if (!streamRef.current) return;

        const { isAiSpeaking: aiOn, bargeInEnabled: canBarge, isMuted: muted, onBargeIn: fire } =
          stateRef.current;

        if (muted) {
          if (now - lastUiPushRef.current > 90) {
            lastUiPushRef.current = now;
            setMicLevel(0);
          }
          rafRef.current = requestAnimationFrame(tick);
          return;
        }

        analyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const norm = (timeData[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        const scaledLevel = Math.min(1, rms * 3.8);

        // Adapt ambient noise floor slowly when AI is quiet
        if (!aiOn) {
          if (rms < noiseFloorRef.current) {
            noiseFloorRef.current = noiseFloorRef.current * 0.9 + rms * 0.1;
          } else if (rms < noiseFloorRef.current * 2.2) {
            noiseFloorRef.current = noiseFloorRef.current * 0.995 + rms * 0.005;
          }
        }

        // Barge-in speech detection while AI is speaking
        if (aiOn && canBarge && now > bargeCooldownUntilRef.current) {
          const postStartElapsed = now - aiSpeakingSinceRef.current;
          const threshold = Math.max(0.085, noiseFloorRef.current * 3.8 + 0.05);
          if (postStartElapsed > 420 && rms > threshold) {
            if (bargeStartRef.current === null) {
              bargeStartRef.current = now;
            } else if (now - bargeStartRef.current >= 270) {
              bargeStartRef.current = null;
              bargeCooldownUntilRef.current = now + 900;
              fire?.();
            }
          } else {
            bargeStartRef.current = null;
          }
        }

        if (now - lastUiPushRef.current > 55) {
          lastUiPushRef.current = now;
          setMicLevel(scaledLevel);
          analyser.getByteFrequencyData(freqData);
          const nextBands: number[] = [];
          const step = Math.max(1, Math.floor((freqData.length * 0.55) / 12));
          for (let b = 0; b < 12; b++) {
            const val = freqData[b * step + 1] / 255;
            nextBands.push(Math.max(0.08, Math.min(1, val * 1.25)));
          }
          setBands(nextBands);
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
      return true;
    } catch {
      setPermissionState('denied');
      setIsMonitoring(false);
      return false;
    }
  }, [stopMonitor]);

  useEffect(() => {
    return () => {
      stopMonitor();
    };
  }, [stopMonitor]);

  return {
    permissionState,
    isMonitoring,
    isMuted,
    micLevel,
    bands,
    requestMicAndStart,
    setMuted,
    stopMonitor,
  };
}

export interface StreamSpeakOptions {
  messageId: string;
  characterId: CharacterId;
  text: string;
  preferredLanguage: PreferredLanguage;
  voiceLanguage: VoiceLanguage;
  speechRate: number;
  voiceEngine: VoiceEngine;
  geminiVoice: GeminiVoiceName;
  browserVoiceURI?: string | null;
  onComplete?: () => void;
  onEngineNotice?: (label: string) => void;
  onUnavailableNotice?: (msg: string) => void;
}

/**
 * Streams natural free Gemini TTS (24kHz mono 16-bit LE PCM) via Web Audio API for
 * ultra-low time-to-first-audio (~0.6s), instant barge-in cancellation, and seamless
 * fallback to free browser SpeechSynthesis whenever offline or rate-limited.
 */
export function useStreamingVoiceCallPlayer(
  browserPlayback: ReturnType<typeof useVoicePlayback>
) {
  const [isStreamingSpeaking, setIsStreamingSpeaking] = useState(false);
  const [activeEngineLabel, setActiveEngineLabel] = useState<string | null>(null);
  const [aiLevel, setAiLevel] = useState(0);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [speakingCharacterId, setSpeakingCharacterId] = useState<CharacterId | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const scheduledSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const sessionIdRef = useRef(0);
  const nextStartTimeRef = useRef(0);
  const levelRafRef = useRef<number | null>(null);
  const energyDecayRef = useRef(0);
  const pendingFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const browserPlaybackRef = useRef(browserPlayback);
  browserPlaybackRef.current = browserPlayback;

  const ensureAudioContext = useCallback(() => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume().catch(() => undefined);
    }
    return audioCtxRef.current;
  }, []);

  const stop = useCallback(() => {
    sessionIdRef.current += 1;
    if (pendingFallbackTimerRef.current) {
      clearTimeout(pendingFallbackTimerRef.current);
      pendingFallbackTimerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    for (const src of scheduledSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    scheduledSourcesRef.current = [];
    if (levelRafRef.current !== null) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    energyDecayRef.current = 0;
    nextStartTimeRef.current = 0;
    browserPlaybackRef.current.stop();
    setIsStreamingSpeaking(false);
    setAiLevel(0);
    setSpeakingMessageId(null);
    setSpeakingCharacterId(null);
    setActiveEngineLabel(null);
  }, []);

  useEffect(() => {
    return () => {
      stop();
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => undefined);
        audioCtxRef.current = null;
      }
    };
  }, [stop]);

  const speakWithBrowserFallback = useCallback(
    (opts: StreamSpeakOptions, mySession: number) => {
      if (mySession !== sessionIdRef.current) return;
      setIsStreamingSpeaking(false);
      setActiveEngineLabel('Device Voice');
      setSpeakingMessageId(opts.messageId);
      setSpeakingCharacterId(opts.characterId);
      opts.onEngineNotice?.('Device Voice');

      browserPlaybackRef.current.play({
        messageId: opts.messageId,
        characterId: opts.characterId,
        text: opts.text,
        preferredLanguage: opts.preferredLanguage,
        voiceLanguage: opts.voiceLanguage,
        speechRate: opts.speechRate,
        preferredVoiceURI: opts.browserVoiceURI,
        onUnavailableNotice: opts.onUnavailableNotice,
        onComplete: () => {
          if (mySession !== sessionIdRef.current) return;
          setAiLevel(0);
          setSpeakingMessageId(null);
          setSpeakingCharacterId(null);
          setActiveEngineLabel(null);
          opts.onComplete?.();
        },
      });
    },
    []
  );

  const speak = useCallback(
    async (opts: StreamSpeakOptions) => {
      const cleaned = cleanTextForSpeech(opts.text);
      if (!cleaned) {
        opts.onComplete?.();
        return;
      }

      stop();
      const mySession = sessionIdRef.current;

      if (opts.voiceEngine === 'browser') {
        speakWithBrowserFallback(opts, mySession);
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const ctx = ensureAudioContext();
        const response = await fetch('/api/tts/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            text: cleaned,
            voice: opts.geminiVoice,
            language: detectSpeechLang(cleaned, opts.preferredLanguage, opts.voiceLanguage),
            characterGender: opts.characterId,
          }),
        });

        if (mySession !== sessionIdRef.current) return;

        if (!response.ok || !response.body) {
          speakWithBrowserFallback(opts, mySession);
          return;
        }

        const sampleRate = Number(response.headers.get('X-Sample-Rate')) || 24_000;
        const voiceUsed = response.headers.get('X-Voice-Used') || opts.geminiVoice;
        const label = `AI Voice (${voiceUsed})`;

        setIsStreamingSpeaking(true);
        setActiveEngineLabel(label);
        setSpeakingMessageId(opts.messageId);
        setSpeakingCharacterId(opts.characterId);
        opts.onEngineNotice?.(label);

        const reader = response.body.getReader();
        let carryByte: number | null = null;
        let startedAnyChunk = false;
        nextStartTimeRef.current = Math.max(ctx.currentTime + 0.04, nextStartTimeRef.current);

        // Drive smooth visual AI waveform pulse from actual streamed sample energy
        let lastUi = 0;
        const animateLevel = (now: number) => {
          if (mySession !== sessionIdRef.current) return;
          energyDecayRef.current *= 0.88;
          if (now - lastUi > 55) {
            lastUi = now;
            setAiLevel(Math.min(1, Math.max(0.08, energyDecayRef.current)));
          }
          levelRafRef.current = requestAnimationFrame(animateLevel);
        };
        levelRafRef.current = requestAnimationFrame(animateLevel);

        const schedulePcmChunk = (bytes: Uint8Array) => {
          if (mySession !== sessionIdRef.current || bytes.length < 2) return;
          let working: Uint8Array;
          if (carryByte !== null) {
            working = new Uint8Array(bytes.length + 1);
            working[0] = carryByte;
            working.set(bytes, 1);
            carryByte = null;
          } else {
            working = bytes;
          }

          if (working.length % 2 === 1) {
            carryByte = working[working.length - 1];
            working = working.subarray(0, working.length - 1);
          }
          if (working.length < 2) return;

          const sampleCount = working.length / 2;
          const float32 = new Float32Array(sampleCount);
          const view = new DataView(working.buffer, working.byteOffset, working.byteLength);
          let sumSq = 0;
          for (let i = 0; i < sampleCount; i++) {
            const sample = view.getInt16(i * 2, true) / 32768;
            float32[i] = sample;
            sumSq += sample * sample;
          }
          const rms = Math.sqrt(sumSq / sampleCount);
          energyDecayRef.current = Math.max(energyDecayRef.current, Math.min(1, rms * 3.6));

          const buffer = ctx.createBuffer(1, sampleCount, sampleRate);
          buffer.copyToChannel(float32, 0);

          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.playbackRate.value = Math.max(0.75, Math.min(1.4, opts.speechRate || 1.0));
          source.connect(ctx.destination);

          const startAt = Math.max(ctx.currentTime + 0.02, nextStartTimeRef.current);
          source.start(startAt);
          nextStartTimeRef.current = startAt + buffer.duration / source.playbackRate.value;
          startedAnyChunk = true;

          scheduledSourcesRef.current.push(source);
          source.onended = () => {
            scheduledSourcesRef.current = scheduledSourcesRef.current.filter((s) => s !== source);
          };
        };

        while (true) {
          const { value, done } = await reader.read();
          if (mySession !== sessionIdRef.current) {
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            return;
          }
          if (done) break;
          if (value && value.length > 0) {
            schedulePcmChunk(value);
          }
        }

        if (!startedAnyChunk) {
          speakWithBrowserFallback(opts, mySession);
          return;
        }

        // Wait cleanly for the final scheduled AudioBufferSourceNode to finish playing
        const remainingMs = Math.max(0, (nextStartTimeRef.current - ctx.currentTime) * 1000) + 90;
        pendingFallbackTimerRef.current = setTimeout(() => {
          if (mySession !== sessionIdRef.current) return;
          if (levelRafRef.current !== null) {
            cancelAnimationFrame(levelRafRef.current);
            levelRafRef.current = null;
          }
          setIsStreamingSpeaking(false);
          setAiLevel(0);
          setSpeakingMessageId(null);
          setSpeakingCharacterId(null);
          setActiveEngineLabel(null);
          opts.onComplete?.();
        }, remainingMs);
      } catch (err) {
        if (mySession !== sessionIdRef.current) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        speakWithBrowserFallback(opts, mySession);
      }
    },
    [stop, ensureAudioContext, speakWithBrowserFallback]
  );

  const isBrowserSpeaking = browserPlayback.status === 'speaking';
  const isSpeaking = isStreamingSpeaking || isBrowserSpeaking;

  // Drive subtle pulsing AI level while browser SpeechSynthesis is active
  useEffect(() => {
    if (!isBrowserSpeaking || isStreamingSpeaking) return;
    let frame = 0;
    let active = true;
    const pulse = (t: number) => {
      if (!active) return;
      const lvl = 0.25 + 0.45 * Math.abs(Math.sin(t / 150) * Math.cos(t / 290));
      setAiLevel(lvl);
      frame = requestAnimationFrame(pulse);
    };
    frame = requestAnimationFrame(pulse);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      setAiLevel(0);
    };
  }, [isBrowserSpeaking, isStreamingSpeaking]);

  return {
    isSpeaking,
    isStreamingSpeaking,
    aiLevel,
    activeEngineLabel: activeEngineLabel || browserPlayback.activeVoiceLabel,
    speakingMessageId: speakingMessageId || browserPlayback.activeMessageId,
    speakingCharacterId: speakingCharacterId || browserPlayback.activeCharacterId,
    unlockAudio: ensureAudioContext,
    speak,
    stop,
  };
}
