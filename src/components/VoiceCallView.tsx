import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Hand,
  MessageCircle,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  RotateCcw,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  GEMINI_VOICE_OPTIONS,
  VOICE_LANGUAGE_OPTIONS,
  type CharacterId,
  type CharacterProfile,
  type ChatMessage,
  type GeminiVoiceName,
  type UserSettings,
  type VoiceEngine,
  type VoiceLanguage,
  type VoicePreferences,
} from '../types';
import {
  useCallAudioMonitor,
  useSpeechRecognitionInput,
  useStreamingVoiceCallPlayer,
  type useVoicePlayback,
} from '../voice';
import { CharacterAvatar } from './CharacterAvatar';

interface VoiceCallViewProps {
  activeCharacterId: CharacterId;
  characters: Record<CharacterId, CharacterProfile>;
  messages: ChatMessage[];
  settings: UserSettings;
  voicePrefs: VoicePreferences;
  isThinking: boolean;
  chatError?: string | null;
  playback: ReturnType<typeof useVoicePlayback>;
  onSelectCharacter: (id: CharacterId) => void;
  onSendMessage: (
    text: string,
    options?: { voiceCallMode?: boolean }
  ) => Promise<ChatMessage | null | void>;
  onRetryMessage?: (messageId: string) => Promise<ChatMessage | null | void>;
  onVoiceLanguageChange: (lang: VoiceLanguage) => void;
  onUpdateVoicePrefs: (next: VoicePreferences) => void;
  onOpenTextChat: () => void;
  onNotify: (msg: string) => void;
}

type CallState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'muted';

const SPEED_STEPS = [0.9, 1.0, 1.15] as const;

function formatCallDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getPreviewSampleText(
  char: CharacterProfile,
  lang: VoiceLanguage
): string {
  if (lang === 'bn-BD' || lang === 'bn-IN') {
    return `হাই! আমি ${char.name}, তোমার কথা শুনতে খুব ভালো লাগছে।`;
  }
  if (lang === 'hi-IN') {
    return `अरे! मैं ${char.name} हूँ, बताओ आज तुम्हारा दिन कैसा चल रहा है?`;
  }
  return `Hey! It's ${char.name}. Ready to talk whenever you are!`;
}

export const VoiceCallView: React.FC<VoiceCallViewProps> = ({
  activeCharacterId,
  characters,
  messages,
  settings,
  voicePrefs,
  isThinking,
  chatError,
  playback,
  onSelectCharacter,
  onSendMessage,
  onRetryMessage,
  onVoiceLanguageChange,
  onUpdateVoicePrefs,
  onOpenTextChat,
  onNotify,
}) => {
  const character = characters[activeCharacterId];

  const [inCall, setInCall] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [wasInterrupted, setWasInterrupted] = useState(false);
  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [showRecentTranscripts, setShowRecentTranscripts] = useState(false);
  const [previewingCharId, setPreviewingCharId] = useState<CharacterId | null>(null);
  const [activeVoiceEngineNote, setActiveVoiceEngineNote] = useState<string | null>(null);

  // Refs to avoid stale closures in async voice callbacks & barge-in handler
  const inCallRef = useRef(false);
  inCallRef.current = inCall;

  const isMutedRef = useRef(false);
  const speakerMutedRef = useRef(speakerMuted);
  speakerMutedRef.current = speakerMuted;

  const turnSeqRef = useRef(0);
  const pendingSendRef = useRef(false);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const charRef = useRef(character);
  charRef.current = character;

  const prefsRef = useRef(voicePrefs);
  prefsRef.current = voicePrefs;

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const startListeningRef = useRef<() => void>(() => undefined);
  const abortListeningRef = useRef<() => void>(() => undefined);

  const callPlayer = useStreamingVoiceCallPlayer(playback);
  const callPlayerRef = useRef(callPlayer);
  callPlayerRef.current = callPlayer;

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const scheduleListenResume = useCallback(
    (delayMs = 260) => {
      clearRestartTimer();
      restartTimerRef.current = setTimeout(() => {
        if (!inCallRef.current || isMutedRef.current || pendingSendRef.current) return;
        if (callPlayerRef.current.isSpeaking) return;
        startListeningRef.current();
      }, delayMs);
    },
    [clearRestartTimer]
  );

  // Interrupt AI immediately (barge-in or manual tap) and listen to user
  const handleInterrupt = useCallback(
    (fromAutoBargeIn = false) => {
      turnSeqRef.current += 1;
      pendingSendRef.current = false;
      clearRestartTimer();
      callPlayerRef.current.stop();
      setPreviewingCharId(null);
      setWasInterrupted(true);
      setTimeout(() => setWasInterrupted(false), 1100);

      if (inCallRef.current && !isMutedRef.current) {
        if (fromAutoBargeIn) {
          // Give STT a tiny beat after killing speaker output to avoid clipping
          scheduleListenResume(120);
        } else {
          abortListeningRef.current();
          scheduleListenResume(90);
        }
      }
    },
    [clearRestartTimer, scheduleListenResume]
  );

  const audioMonitor = useCallAudioMonitor({
    isAiSpeaking: callPlayer.isSpeaking && !speakerMuted && inCall,
    bargeInEnabled: voicePrefs.bargeInEnabled,
    onBargeIn: () => handleInterrupt(true),
  });
  isMutedRef.current = audioMonitor.isMuted;

  const latestAssistantMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return messages[i];
    }
    return null;
  }, [messages]);

  const latestUserMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i];
    }
    return null;
  }, [messages]);

  const speakReplyForCurrentCall = useCallback(
    (msg: ChatMessage, myTurnSeq: number) => {
      if (!inCallRef.current || myTurnSeq !== turnSeqRef.current) return;
      if (speakerMutedRef.current) {
        scheduleListenResume(260);
        return;
      }

      const activeChar = charRef.current;
      const curPrefs = prefsRef.current;
      const curSettings = settingsRef.current;

      // Pause STT while AI speaks so speaker output isn't transcribed as user speech;
      // the Web Audio barge-in monitor stays active to detect user interruption!
      abortListeningRef.current();

      void callPlayerRef.current.speak({
        messageId: msg.id,
        characterId: activeChar.id,
        text: msg.content,
        preferredLanguage: activeChar.preferredLanguage || curSettings.preferredLanguage,
        voiceLanguage: curSettings.voiceLanguage,
        speechRate: curPrefs.speechRate,
        voiceEngine: curPrefs.voiceEngine,
        geminiVoice: curPrefs.geminiVoiceByChar[activeChar.id],
        browserVoiceURI: curPrefs.voiceUriByChar[activeChar.id],
        onEngineNotice: (label) => setActiveVoiceEngineNote(label),
        onUnavailableNotice: onNotify,
        onComplete: () => {
          if (myTurnSeq !== turnSeqRef.current) return;
          scheduleListenResume(260);
        },
      });
    },
    [onNotify, scheduleListenResume]
  );

  const handleSpokenTurn = useCallback(
    async (spokenText: string) => {
      const clean = spokenText.trim();
      if (!clean) {
        if (inCallRef.current && !isMutedRef.current) {
          scheduleListenResume(280);
        }
        return;
      }
      if (pendingSendRef.current) return;

      const myTurnSeq = ++turnSeqRef.current;
      pendingSendRef.current = true;
      clearRestartTimer();
      callPlayerRef.current.stop();
      setPreviewingCharId(null);

      try {
        const reply = await onSendMessage(clean, { voiceCallMode: true });
        if (myTurnSeq !== turnSeqRef.current) return;
        pendingSendRef.current = false;

        if (reply && inCallRef.current) {
          speakReplyForCurrentCall(reply, myTurnSeq);
        } else if (inCallRef.current && !isMutedRef.current) {
          scheduleListenResume(700);
        }
      } catch {
        if (myTurnSeq === turnSeqRef.current) {
          pendingSendRef.current = false;
          if (inCallRef.current && !isMutedRef.current) {
            scheduleListenResume(800);
          }
        }
      }
    },
    [onSendMessage, clearRestartTimer, scheduleListenResume, speakReplyForCurrentCall]
  );

  const speechInput = useSpeechRecognitionInput({
    language: settings.voiceLanguage,
    continuous: true,
    silenceTimeoutMs: 1150,
    onFinalTranscript: (transcript) => {
      void handleSpokenTurn(transcript);
    },
    onError: (code) => {
      if (!inCallRef.current || isMutedRef.current || pendingSendRef.current) return;
      if (code === 'no-speech' && !callPlayerRef.current.isSpeaking) {
        scheduleListenResume(350);
      } else if (code === 'not-allowed' || code === 'audio-capture') {
        audioMonitor.stopMonitor();
        setInCall(false);
        setIsConnecting(false);
      }
    },
    onNotify,
  });

  startListeningRef.current = speechInput.startListening;
  abortListeningRef.current = speechInput.abortListening;

  // Call duration timer
  useEffect(() => {
    if (!inCall) {
      setCallSeconds(0);
      return;
    }
    const start = Date.now();
    const id = setInterval(() => {
      setCallSeconds(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [inCall]);

  // Cleanly end active call on unmount
  const endCallInternal = useCallback(
    (notifySummary = false) => {
      const duration = callSeconds;
      turnSeqRef.current += 1;
      pendingSendRef.current = false;
      clearRestartTimer();
      abortListeningRef.current();
      callPlayerRef.current.stop();
      audioMonitor.stopMonitor();
      audioMonitor.setMuted(false);
      setIsConnecting(false);
      setInCall(false);
      setPreviewingCharId(null);
      setWasInterrupted(false);
      if (notifySummary && duration > 0) {
        onNotify(`Call ended (${formatCallDuration(duration)})`);
      }
    },
    [callSeconds, clearRestartTimer, audioMonitor, onNotify]
  );

  useEffect(() => {
    return () => {
      turnSeqRef.current += 1;
      pendingSendRef.current = false;
      clearRestartTimer();
      abortListeningRef.current();
      callPlayerRef.current.stop();
      audioMonitor.stopMonitor();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cleanly stop active call when switching friends
  const prevCharIdRef = useRef<CharacterId>(activeCharacterId);
  useEffect(() => {
    if (prevCharIdRef.current !== activeCharacterId) {
      prevCharIdRef.current = activeCharacterId;
      if (inCallRef.current || isConnecting) {
        endCallInternal(false);
        onNotify(`Switched to ${characters[activeCharacterId].name}`);
      } else {
        callPlayerRef.current.stop();
        setPreviewingCharId(null);
      }
    }
  }, [activeCharacterId, characters, endCallInternal, isConnecting, onNotify]);

  // Keep STT in sync when user changes voice language mid-call
  useEffect(() => {
    if (inCallRef.current && !isMutedRef.current && !pendingSendRef.current && !callPlayerRef.current.isSpeaking) {
      abortListeningRef.current();
      scheduleListenResume(220);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.voiceLanguage]);

  const handleStartCall = async () => {
    setIsConnecting(true);
    setSpeakerMuted(false);
    audioMonitor.setMuted(false);
    callPlayer.unlockAudio();
    callPlayer.stop();
    setPreviewingCharId(null);

    const granted = await audioMonitor.requestMicAndStart();
    if (!granted) {
      setIsConnecting(false);
      onNotify('Please allow microphone access to start a voice call.');
      return;
    }

    setInCall(true);
    setIsConnecting(false);
    inCallRef.current = true;
    scheduleListenResume(180);
  };

  const handleToggleMute = () => {
    const nextMuted = !audioMonitor.isMuted;
    audioMonitor.setMuted(nextMuted);
    isMutedRef.current = nextMuted;
    if (nextMuted) {
      clearRestartTimer();
      abortListeningRef.current();
    } else if (inCall && !pendingSendRef.current && !callPlayer.isSpeaking) {
      scheduleListenResume(180);
    }
  };

  const handleToggleSpeaker = () => {
    const next = !speakerMuted;
    setSpeakerMuted(next);
    speakerMutedRef.current = next;
    if (next && callPlayer.isSpeaking) {
      callPlayer.stop();
      if (inCall && !isMutedRef.current && !pendingSendRef.current) {
        scheduleListenResume(180);
      }
    }
  };

  const handlePreviewVoice = (charId: CharacterId) => {
    if (previewingCharId === charId && callPlayer.isSpeaking) {
      callPlayer.stop();
      setPreviewingCharId(null);
      return;
    }
    const targetChar = characters[charId];
    setPreviewingCharId(charId);
    callPlayer.unlockAudio();
    void callPlayer.speak({
      messageId: `preview_${charId}_${Date.now()}`,
      characterId: charId,
      text: getPreviewSampleText(targetChar, settings.voiceLanguage),
      preferredLanguage:
        settings.voiceLanguage === 'bn-BD' || settings.voiceLanguage === 'bn-IN'
          ? 'bengali'
          : settings.voiceLanguage === 'hi-IN'
            ? 'hindi'
            : 'english',
      voiceLanguage: settings.voiceLanguage,
      speechRate: voicePrefs.speechRate,
      voiceEngine: voicePrefs.voiceEngine,
      geminiVoice: voicePrefs.geminiVoiceByChar[charId],
      browserVoiceURI: voicePrefs.voiceUriByChar[charId],
      onEngineNotice: (label) => setActiveVoiceEngineNote(label),
      onUnavailableNotice: onNotify,
      onComplete: () => {
        setPreviewingCharId(null);
        if (inCallRef.current && !isMutedRef.current && !pendingSendRef.current) {
          scheduleListenResume(220);
        }
      },
    });
  };

  const handleSwitchCharacter = (cid: CharacterId) => {
    if (cid === activeCharacterId) return;
    onSelectCharacter(cid);
  };

  const cycleSpeechRate = () => {
    const idx = SPEED_STEPS.indexOf(voicePrefs.speechRate as (typeof SPEED_STEPS)[number]);
    const nextRate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    onUpdateVoicePrefs({ ...voicePrefs, speechRate: nextRate });
  };

  const matchingBrowserVoices = useMemo(() => {
    const all = playback.support.voices;
    const filtered = all.filter((v) => {
      const l = v.lang.toLowerCase();
      return l.startsWith('bn') || l.startsWith('hi') || l.startsWith('en');
    });
    return filtered.length > 0 ? filtered : all;
  }, [playback.support.voices]);

  const callState: CallState = isConnecting
    ? 'connecting'
    : !inCall
      ? 'idle'
      : audioMonitor.isMuted
        ? 'muted'
        : isThinking || speechInput.isTranscribing
          ? 'thinking'
          : callPlayer.isSpeaking && !speakerMuted
            ? 'speaking'
            : 'listening';

  const statusLabel = wasInterrupted
    ? 'Interrupted — listening...'
    : callState === 'connecting'
      ? `Calling ${character.name}...`
      : callState === 'muted'
        ? 'Microphone muted'
        : callState === 'thinking'
          ? speechInput.isTranscribing
            ? 'Processing your voice...'
            : `${character.name} is replying...`
          : callState === 'speaking'
            ? `${character.name} is speaking`
            : callState === 'listening'
              ? speechInput.interimText
                ? 'Hearing you...'
                : 'Listening...'
              : 'Tap Start Call to talk live';

  const activeLevel =
    callState === 'speaking'
      ? callPlayer.aiLevel
      : callState === 'listening'
        ? audioMonitor.micLevel
        : 0;

  const waveBars = useMemo(() => {
    if (callState === 'listening' && audioMonitor.isMonitoring) {
      return audioMonitor.bands;
    }
    if (callState === 'speaking') {
      const base = Math.max(0.12, callPlayer.aiLevel);
      return Array.from({ length: 12 }, (_, idx) => {
        const shape = Math.sin(((idx + 0.5) / 12) * Math.PI);
        const shimmer = 0.72 + 0.28 * Math.sin(idx * 1.9 + base * 12);
        return Math.max(0.1, Math.min(1, base * (0.45 + 0.75 * shape) * shimmer));
      });
    }
    if (callState === 'thinking') {
      return Array.from({ length: 12 }, (_, idx) =>
        0.16 + 0.14 * Math.abs(Math.sin(idx * 0.7))
      );
    }
    return Array(12).fill(0.08);
  }, [callState, audioMonitor.isMonitoring, audioMonitor.bands, callPlayer.aiLevel]);

  const activeLangOption =
    VOICE_LANGUAGE_OPTIONS.find((o) => o.value === settings.voiceLanguage) ||
    VOICE_LANGUAGE_OPTIONS[0];

  return (
    <div className="mx-auto w-full max-w-3xl flex-1 min-h-0 flex flex-col px-4 pt-3 pb-5 sm:px-6 justify-between gap-3">
      {/* Top Bar */}
      <div className="space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 rounded-2xl bg-[#11041E] border border-[#A855F7]/25 p-1">
            {(['male', 'female'] as CharacterId[]).map((cid) => {
              const c = characters[cid];
              const selected = activeCharacterId === cid;
              return (
                <button
                  key={cid}
                  type="button"
                  onClick={() => handleSwitchCharacter(cid)}
                  className={`flex-1 min-w-0 min-h-[42px] px-2.5 sm:px-3 rounded-xl flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-semibold transition-all whitespace-nowrap truncate ${
                    selected
                      ? 'neon-button text-white'
                      : 'text-[#C4B5FD] hover:text-white hover:bg-[#18052B]'
                  }`}
                >
                  <CharacterAvatar character={c} size="sm" />
                  <span className="truncate">{c.name}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onOpenTextChat}
            className="min-h-[46px] min-w-[46px] px-3 rounded-2xl border border-[#A855F7]/30 bg-[#120420] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] inline-flex items-center justify-center gap-1.5 shrink-0"
            title="Switch to Text Chat"
            aria-label="Switch to Text Chat"
          >
            <MessageCircle className="w-4 h-4 text-[#C084FC]" />
            <span className="hidden sm:inline">Chat</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <select
            value={settings.voiceLanguage}
            onChange={(e) => onVoiceLanguageChange(e.target.value as VoiceLanguage)}
            aria-label="Voice call language"
            className="min-h-[40px] flex-1 sm:flex-none rounded-xl border border-[#A855F7]/30 bg-[#0A0312] px-3 text-xs sm:text-sm text-white focus:outline-none focus:border-[#A855F7]"
          >
            {VOICE_LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[#0A0312]">
                {opt.label}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            {inCall && (
              <span className="font-mono-num text-xs font-semibold text-[#E9D5FF] px-2.5 py-1.5 rounded-xl bg-[#140524] border border-[#A855F7]/30">
                {formatCallDuration(callSeconds)}
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowVoicePicker((v) => !v)}
              className="min-h-[40px] px-3 rounded-xl border border-[#A855F7]/30 bg-[#0A0312] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] inline-flex items-center gap-1.5"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#C084FC]" />
              <span>Voices</span>
              {showVoicePicker ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Voice Selection for BOTH Characters */}
        {showVoicePicker && (
          <div className="neon-card rounded-2xl p-3.5 sm:p-4 space-y-3.5 animate-message-in max-h-[46dvh] overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 rounded-xl bg-[#050505] border border-[#A855F7]/25 p-1">
                {(
                  [
                    { id: 'auto', label: 'AI Natural Voice' },
                    { id: 'browser', label: 'Device Browser' },
                  ] as Array<{ id: VoiceEngine; label: string }>
                ).map((eng) => (
                  <button
                    key={eng.id}
                    type="button"
                    onClick={() =>
                      onUpdateVoicePrefs({ ...voicePrefs, voiceEngine: eng.id })
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                      voicePrefs.voiceEngine === eng.id
                        ? 'bg-[#A855F7] text-white'
                        : 'text-[#C4B5FD] hover:text-white'
                    }`}
                  >
                    {eng.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={cycleSpeechRate}
                className="min-h-[34px] px-2.5 rounded-lg border border-[#A855F7]/30 bg-[#050505] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] font-mono-num"
                title="Cycle speech playback speed"
              >
                Speed: {voicePrefs.speechRate.toFixed(2).replace(/\.00$/, '.0')}x
              </button>
            </div>

            {voicePrefs.voiceEngine === 'auto' ? (
              <p className="text-[11px] text-[#B9A7DA] leading-relaxed">
                Streams free natural voices in Bengali, Banglish, Hindi, and English, and falls back to your device voice automatically if offline or busy.
              </p>
            ) : (
              <div className="text-[11px] text-[#C4B5FD] flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span>
                  English:{' '}
                  <strong className={playback.support.englishAvailable ? 'text-[#4ADE80]' : 'text-[#A998C9]'}>
                    {playback.support.englishAvailable ? 'Ready' : 'Default'}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-[#A855F7]/40">·</span>
                <span>
                  Hindi:{' '}
                  <strong className={playback.support.hindiAvailable ? 'text-[#4ADE80]' : 'text-[#A998C9]'}>
                    {playback.support.hindiAvailable ? 'Ready' : 'Fallback'}
                  </strong>
                </span>
                <span aria-hidden="true" className="text-[#A855F7]/40">·</span>
                <span>
                  Bengali:{' '}
                  <strong className={playback.support.bengaliAvailable ? 'text-[#4ADE80]' : 'text-amber-300'}>
                    {playback.support.bengaliAvailable ? 'Ready' : 'Fallback'}
                  </strong>
                </span>
              </div>
            )}

            {/* Independent selectors for BOTH Male & Female friends */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(['male', 'female'] as CharacterId[]).map((cid) => {
                const c = characters[cid];
                const isTesting = previewingCharId === cid && callPlayer.isSpeaking;
                return (
                  <div
                    key={cid}
                    className="rounded-xl border border-[#A855F7]/20 bg-[#08020F] p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">
                        {c.name} ({cid === 'male' ? 'Male' : 'Female'})
                      </span>
                      <button
                        type="button"
                        onClick={() => handlePreviewVoice(cid)}
                        className="px-2.5 py-1 rounded-lg border border-[#A855F7]/35 bg-[#18052B] hover:bg-[#240842] text-[11px] font-medium text-[#E9D5FF] shrink-0"
                      >
                        {isTesting ? 'Stop' : 'Test'}
                      </button>
                    </div>

                    {voicePrefs.voiceEngine === 'auto' ? (
                      <select
                        value={voicePrefs.geminiVoiceByChar[cid]}
                        onChange={(e) =>
                          onUpdateVoicePrefs({
                            ...voicePrefs,
                            geminiVoiceByChar: {
                              ...voicePrefs.geminiVoiceByChar,
                              [cid]: e.target.value as GeminiVoiceName,
                            },
                          })
                        }
                        aria-label={`AI voice for ${c.name}`}
                        className="w-full min-h-[38px] rounded-lg border border-[#A855F7]/30 bg-[#050505] px-2.5 text-xs text-white focus:outline-none focus:border-[#A855F7]"
                      >
                        {GEMINI_VOICE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value} className="bg-[#0A0312]">
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        value={voicePrefs.voiceUriByChar[cid] || ''}
                        onChange={(e) =>
                          onUpdateVoicePrefs({
                            ...voicePrefs,
                            voiceUriByChar: {
                              ...voicePrefs.voiceUriByChar,
                              [cid]: e.target.value || null,
                            },
                          })
                        }
                        aria-label={`Device voice for ${c.name}`}
                        className="w-full min-h-[38px] rounded-lg border border-[#A855F7]/30 bg-[#050505] px-2.5 text-xs text-white focus:outline-none focus:border-[#A855F7]"
                      >
                        <option value="" className="bg-[#0A0312]">
                          Auto-select best {cid} voice
                        </option>
                        {matchingBrowserVoices.map((v) => (
                          <option key={v.voiceURI} value={v.voiceURI} className="bg-[#0A0312]">
                            {v.name} ({v.lang})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#A855F7]/15">
              <div className="min-w-0">
                <p className="text-xs font-medium text-white">Allow Auto-Interrupt (Barge-In)</p>
                <p className="text-[11px] text-[#A998C9]">
                  Speak naturally while {character.name} talks to interrupt right away.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={voicePrefs.bargeInEnabled}
                onClick={() =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    bargeInEnabled: !voicePrefs.bargeInEnabled,
                  })
                }
                className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold shrink-0 transition-colors ${
                  voicePrefs.bargeInEnabled
                    ? 'bg-[#A855F7] text-white'
                    : 'bg-[#18052B] text-[#9A8AB8] border border-[#A855F7]/25'
                }`}
              >
                {voicePrefs.bargeInEnabled ? 'On' : 'Off'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Central Call Stage */}
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-4 py-1 overflow-y-auto">
        {/* Audio-Reactive Avatar Halo */}
        <div className="relative flex items-center justify-center h-40 w-40 shrink-0">
          {inCall && (
            <>
              <span
                aria-hidden="true"
                className="absolute inset-0 rounded-full transition-transform duration-75"
                style={{
                  transform: `scale(${1 + activeLevel * 0.34})`,
                  border:
                    callState === 'muted'
                      ? '1px solid rgba(244,63,94,0.3)'
                      : '1px solid rgba(168,85,247,0.45)',
                  background:
                    callState === 'speaking'
                      ? 'radial-gradient(circle, rgba(168,85,247,0.28) 0%, rgba(168,85,247,0) 70%)'
                      : callState === 'listening'
                        ? 'radial-gradient(circle, rgba(192,132,252,0.22) 0%, rgba(168,85,247,0) 70%)'
                        : 'transparent',
                }}
              />
              <span
                aria-hidden="true"
                className={`absolute h-32 w-32 rounded-full border transition-all duration-150 ${
                  callState === 'speaking'
                    ? 'border-[#C084FC]/80 shadow-[0_0_40px_rgba(168,85,247,0.7)]'
                    : callState === 'listening'
                      ? 'border-[#A855F7]/65 shadow-[0_0_28px_rgba(168,85,247,0.45)]'
                      : callState === 'thinking'
                        ? 'border-[#C084FC]/45 animate-pulse'
                        : 'border-rose-500/45'
                }`}
              />
            </>
          )}
          <div className="relative z-10 rounded-3xl p-1">
            <CharacterAvatar character={character} size="xl" showOnlineIndicator />
          </div>
        </div>

        {/* Name, Live State & Waveform */}
        <div className="text-center space-y-1.5 max-w-md px-2">
          <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
            {character.name}
          </h2>
          <p
            className={`text-xs sm:text-sm font-medium ${
              callState === 'muted'
                ? 'text-rose-300'
                : wasInterrupted
                  ? 'text-amber-300'
                  : 'text-[#C084FC]'
            }`}
          >
            {statusLabel}
          </p>

          {/* Compact Voice Metadata Line */}
          {inCall && (
            <p className="text-[11px] text-[#9A8AB8]">
              {activeLangOption.value} ·{' '}
              {speakerMuted
                ? 'Speaker off'
                : activeVoiceEngineNote ||
                  (voicePrefs.voiceEngine === 'browser'
                    ? 'Device Voice'
                    : `AI Voice (${voicePrefs.geminiVoiceByChar[activeCharacterId]})`)}
            </p>
          )}
        </div>

        {/* Live 12-Bar Audio Waveform */}
        <div
          aria-hidden="true"
          className="h-9 flex items-center justify-center gap-1.5 px-4 shrink-0"
        >
          {waveBars.map((lvl, idx) => (
            <span
              key={idx}
              className={`w-1.5 rounded-full transition-all duration-75 ${
                callState === 'muted'
                  ? 'bg-rose-500/35'
                  : callState === 'speaking'
                    ? 'bg-[#C084FC]'
                    : callState === 'listening'
                      ? 'bg-[#A855F7]'
                      : callState === 'thinking'
                        ? 'bg-[#A855F7]/60 animate-pulse'
                        : 'bg-[#A855F7]/25'
              }`}
              style={{
                height: `${Math.max(4, Math.round(lvl * 34))}px`,
              }}
            />
          ))}
        </div>

        {/* Microphone Permission Help Banner */}
        {(audioMonitor.permissionState === 'denied' ||
          audioMonitor.permissionState === 'unsupported') && (
          <div
            role="alert"
            className="w-full max-w-md rounded-2xl border border-amber-400/40 bg-amber-950/35 px-4 py-3 text-xs text-amber-100 space-y-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {audioMonitor.permissionState === 'unsupported'
                  ? 'This browser does not support live microphone calls. Try Chrome, Edge, or Safari on HTTPS.'
                  : `Microphone access is blocked. Enable microphone permission for this site in your browser settings, then tap Start Call again.`}
              </p>
            </div>
          </div>
        )}

        {/* Live Caption / Transcript Card */}
        <div className="w-full max-w-xl neon-card rounded-3xl p-4 space-y-2.5">
          {speechInput.interimText ? (
            <div className="text-sm text-white leading-relaxed">
              <span className="text-[11px] font-semibold text-[#C084FC] block mb-0.5">
                You (live)
              </span>
              {speechInput.interimText}
            </div>
          ) : (
            <>
              {latestUserMsg && (
                <div className="text-xs sm:text-sm text-[#A998C9] leading-relaxed">
                  <span className="text-[#C4B5FD] font-semibold">You: </span>
                  {latestUserMsg.content}
                </div>
              )}

              {chatError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-950/45 px-3 py-2 text-xs text-rose-100 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>{chatError}</span>
                  </span>
                  {latestUserMsg?.status === 'failed' && onRetryMessage && (
                    <button
                      type="button"
                      disabled={isThinking}
                      onClick={() => void onRetryMessage(latestUserMsg.id)}
                      className="px-2.5 py-1 rounded-lg bg-rose-500/30 hover:bg-rose-500/45 border border-rose-400/50 text-white font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Retry</span>
                    </button>
                  )}
                </div>
              )}

              {latestAssistantMsg ? (
                <div className="pt-2 border-t border-[#A855F7]/15 text-sm sm:text-base text-[#F5F3FF] leading-relaxed">
                  <span className="text-[#C084FC] font-semibold">{character.name}: </span>
                  {latestAssistantMsg.content}
                </div>
              ) : (
                <p className="text-xs sm:text-sm text-[#A998C9] text-center py-1 leading-relaxed">
                  Speak naturally in Bengali, Banglish, Hindi, or English once the call starts.
                </p>
              )}

              {messages.length > 2 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowRecentTranscripts((v) => !v)}
                    className="text-xs font-medium text-[#C084FC] hover:text-white transition-colors"
                  >
                    {showRecentTranscripts
                      ? 'Hide transcript'
                      : `Transcript (${Math.min(messages.length, 6)})`}
                  </button>
                </div>
              )}

              {showRecentTranscripts && (
                <div className="pt-2 border-t border-[#A855F7]/15 max-h-32 overflow-y-auto space-y-1.5">
                  {messages.slice(-6).map((m) => (
                    <div key={m.id} className="text-xs leading-relaxed text-[#D8CCF5]">
                      <span className="font-semibold text-[#C084FC]">
                        {m.role === 'user' ? 'You' : character.name}:{' '}
                      </span>
                      {m.content}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Bottom Phone-Call Controls Dock */}
      <div className="shrink-0 pt-1">
        {!inCall && !isConnecting ? (
          <div className="flex flex-col items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleStartCall()}
              className="min-h-[60px] px-9 rounded-full neon-button text-white text-base font-bold inline-flex items-center justify-center gap-2.5 transition-transform active:scale-95"
            >
              <PhoneCall className="w-5 h-5" />
              <span>Start Call</span>
            </button>
            <p className="text-[11px] text-[#9A8AB8] text-center">
              Real-time microphone · Talk to interrupt · Free AI &amp; device voices
            </p>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-3 sm:gap-5">
            {/* Mute / Unmute */}
            <button
              type="button"
              onClick={handleToggleMute}
              className={`h-[56px] w-[56px] sm:h-[60px] sm:w-[60px] rounded-full border flex flex-col items-center justify-center transition-colors ${
                audioMonitor.isMuted
                  ? 'border-rose-400/70 bg-rose-600/25 text-rose-200'
                  : 'border-[#A855F7]/35 bg-[#140524] hover:bg-[#1E0838] text-white'
              }`}
              aria-label={audioMonitor.isMuted ? 'Unmute microphone' : 'Mute microphone'}
              title={audioMonitor.isMuted ? 'Unmute' : 'Mute'}
            >
              {audioMonitor.isMuted ? (
                <MicOff className="w-5 h-5" />
              ) : (
                <Mic className="w-5 h-5 text-[#C084FC]" />
              )}
            </button>

            {/* Interrupt AI / Tap to Speak */}
            <button
              type="button"
              onClick={() => {
                if (callPlayer.isSpeaking || isThinking) {
                  handleInterrupt(false);
                } else if (!audioMonitor.isMuted && !speechInput.isRecording) {
                  scheduleListenResume(60);
                } else if (speechInput.isRecording && speechInput.interimText.trim()) {
                  speechInput.stopListening();
                }
              }}
              className={`h-[56px] px-4 sm:px-5 rounded-full border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                callPlayer.isSpeaking || isThinking
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-200 shadow-[0_0_20px_rgba(245,158,11,0.3)]'
                  : 'border-[#A855F7]/35 bg-[#140524] hover:bg-[#1E0838] text-[#E9D5FF]'
              }`}
              aria-label={
                callPlayer.isSpeaking || isThinking
                  ? 'Interrupt friend and speak'
                  : speechInput.interimText.trim()
                    ? 'Send spoken sentence now'
                    : 'Listen now'
              }
            >
              <Hand className="w-4 h-4 shrink-0" />
              <span>
                {callPlayer.isSpeaking || isThinking
                  ? 'Interrupt'
                  : speechInput.interimText.trim()
                    ? 'Send'
                    : 'Speak'}
              </span>
            </button>

            {/* Speaker On/Off */}
            <button
              type="button"
              onClick={handleToggleSpeaker}
              className={`h-[56px] w-[56px] sm:h-[60px] sm:w-[60px] rounded-full border flex items-center justify-center transition-colors ${
                speakerMuted
                  ? 'border-[#A855F7]/25 bg-[#0A0312] text-[#8E7BAA]'
                  : 'border-[#A855F7]/35 bg-[#140524] hover:bg-[#1E0838] text-white'
              }`}
              aria-label={speakerMuted ? 'Turn speaker on' : 'Mute speaker'}
              title={speakerMuted ? 'Speaker Off' : 'Speaker On'}
            >
              {speakerMuted ? (
                <VolumeX className="w-5 h-5" />
              ) : (
                <Volume2 className="w-5 h-5 text-[#C084FC]" />
              )}
            </button>

            {/* End Call */}
            <button
              type="button"
              onClick={() => endCallInternal(true)}
              className="h-[60px] w-[60px] sm:h-[64px] sm:w-[64px] rounded-full bg-rose-600 hover:bg-rose-500 text-white shadow-[0_0_28px_rgba(225,29,72,0.65)] flex items-center justify-center transition-all active:scale-95"
              aria-label="End call"
              title="End Call"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
