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
  type MemoryItem,
  type UserSettings,
  type VoiceEngine,
  type VoiceLanguage,
  type VoicePreferences,
  type WhatsAppStyleProfile,
} from '../types';
import { useGeminiLiveCall } from '../liveCall';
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
  memories?: MemoryItem[];
  styleProfile?: WhatsAppStyleProfile | null;
  matureModeEnabled?: boolean;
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
  onRecordVoiceTurn?: (
    characterId: CharacterId,
    role: 'user' | 'assistant',
    content: string
  ) => void;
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
  memories = [],
  styleProfile = null,
  matureModeEnabled = false,
  settings,
  voicePrefs,
  isThinking,
  chatError,
  playback,
  onSelectCharacter,
  onSendMessage,
  onRecordVoiceTurn,
  onRetryMessage,
  onVoiceLanguageChange,
  onUpdateVoicePrefs,
  onOpenTextChat,
  onNotify,
}) => {
  const character = characters[activeCharacterId];

  // Live full-duplex call mode (gemini-4-live) vs turn-based fallback mode
  const [callMode, setCallMode] = useState<'none' | 'live' | 'turn'>('none');
  const [turnInCall, setTurnInCall] = useState(false);
  const [turnConnecting, setTurnConnecting] = useState(false);
  const [turnSpeakerMuted, setTurnSpeakerMuted] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [turnInterrupted, setTurnInterrupted] = useState(false);
  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [showRecentTranscripts, setShowRecentTranscripts] = useState(false);
  const [previewingCharId, setPreviewingCharId] = useState<CharacterId | null>(null);
  const [activeVoiceEngineNote, setActiveVoiceEngineNote] = useState<string | null>(null);

  const callModeRef = useRef(callMode);
  callModeRef.current = callMode;

  const turnInCallRef = useRef(false);
  turnInCallRef.current = turnInCall;

  const isTurnMutedRef = useRef(false);
  const turnSpeakerMutedRef = useRef(turnSpeakerMuted);
  turnSpeakerMutedRef.current = turnSpeakerMuted;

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
  const startTurnFallbackRef = useRef<() => Promise<void>>(async () => undefined);

  const callPlayer = useStreamingVoiceCallPlayer(playback);
  const callPlayerRef = useRef(callPlayer);
  callPlayerRef.current = callPlayer;

  const liveCall = useGeminiLiveCall({
    onTurnCommitted: (cid, role, text) => {
      onRecordVoiceTurn?.(cid, role, text);
    },
    onFallbackNeeded: (reason) => {
      if (callModeRef.current !== 'live') return;
      onNotify(`${reason} — switching to standard AI voice call.`);
      void startTurnFallbackRef.current();
    },
    onNotify,
  });
  const liveCallRef = useRef(liveCall);
  liveCallRef.current = liveCall;

  // Keep Live playback speed synced
  useEffect(() => {
    liveCall.setSpeechRate(voicePrefs.speechRate);
  }, [voicePrefs.speechRate, liveCall]);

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
        if (callModeRef.current !== 'turn' || !turnInCallRef.current || isTurnMutedRef.current || pendingSendRef.current) {
          return;
        }
        if (callPlayerRef.current.isSpeaking) return;
        startListeningRef.current();
      }, delayMs);
    },
    [clearRestartTimer]
  );

  // Interrupt AI immediately (turn-based barge-in or manual tap)
  const handleTurnInterrupt = useCallback(
    (fromAutoBargeIn = false) => {
      turnSeqRef.current += 1;
      pendingSendRef.current = false;
      clearRestartTimer();
      callPlayerRef.current.stop();
      setPreviewingCharId(null);
      setTurnInterrupted(true);
      setTimeout(() => setTurnInterrupted(false), 1100);

      if (callModeRef.current === 'turn' && turnInCallRef.current && !isTurnMutedRef.current) {
        if (fromAutoBargeIn) {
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
    isAiSpeaking: callMode === 'turn' && callPlayer.isSpeaking && !turnSpeakerMuted && turnInCall,
    bargeInEnabled: voicePrefs.bargeInEnabled,
    onBargeIn: () => handleTurnInterrupt(true),
  });
  isTurnMutedRef.current = audioMonitor.isMuted;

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
      if (callModeRef.current !== 'turn' || !turnInCallRef.current || myTurnSeq !== turnSeqRef.current) {
        return;
      }
      if (turnSpeakerMutedRef.current) {
        scheduleListenResume(260);
        return;
      }

      const activeChar = charRef.current;
      const curPrefs = prefsRef.current;
      const curSettings = settingsRef.current;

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
        if (callModeRef.current === 'turn' && turnInCallRef.current && !isTurnMutedRef.current) {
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

        if (reply && turnInCallRef.current) {
          speakReplyForCurrentCall(reply, myTurnSeq);
        } else if (turnInCallRef.current && !isTurnMutedRef.current) {
          scheduleListenResume(700);
        }
      } catch {
        if (myTurnSeq === turnSeqRef.current) {
          pendingSendRef.current = false;
          if (turnInCallRef.current && !isTurnMutedRef.current) {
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
      if (callModeRef.current !== 'turn' || !turnInCallRef.current || isTurnMutedRef.current || pendingSendRef.current) {
        return;
      }
      if (code === 'no-speech' && !callPlayerRef.current.isSpeaking) {
        scheduleListenResume(350);
      } else if (code === 'not-allowed' || code === 'audio-capture') {
        audioMonitor.stopMonitor();
        setTurnInCall(false);
        setTurnConnecting(false);
        setCallMode('none');
      }
    },
    onNotify,
  });

  startListeningRef.current = speechInput.startListening;
  abortListeningRef.current = speechInput.abortListening;

  const isInActiveCall =
    callMode === 'live' ? liveCall.isActive : callMode === 'turn' ? turnInCall : false;
  const isConnectingCall =
    callMode === 'live' ? liveCall.isConnecting : callMode === 'turn' ? turnConnecting : false;

  // Call duration timer
  useEffect(() => {
    if (!isInActiveCall || isConnectingCall) {
      if (!isInActiveCall) setCallSeconds(0);
      return;
    }
    const start = Date.now();
    const id = setInterval(() => {
      setCallSeconds(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [isInActiveCall, isConnectingCall]);

  // If Live session drops cleanly back to idle, reset callMode
  useEffect(() => {
    if (callMode === 'live' && liveCall.status === 'idle') {
      setCallMode('none');
    } else if (callMode === 'live' && liveCall.status === 'error') {
      setCallMode('none');
    }
  }, [callMode, liveCall.status]);

  const stopTurnCallInternal = useCallback(() => {
    turnSeqRef.current += 1;
    pendingSendRef.current = false;
    clearRestartTimer();
    abortListeningRef.current();
    callPlayerRef.current.stop();
    audioMonitor.stopMonitor();
    audioMonitor.setMuted(false);
    setTurnConnecting(false);
    setTurnInCall(false);
    setTurnInterrupted(false);
  }, [clearRestartTimer, audioMonitor]);

  const endCallInternal = useCallback(
    (notifySummary = false) => {
      const duration = callSeconds;
      if (callModeRef.current === 'live' || liveCallRef.current.isActive) {
        liveCallRef.current.endCall();
      }
      stopTurnCallInternal();
      setPreviewingCharId(null);
      setCallMode('none');
      setActiveVoiceEngineNote(null);
      if (notifySummary && duration > 0) {
        onNotify(`Call ended (${formatCallDuration(duration)})`);
      }
    },
    [callSeconds, stopTurnCallInternal, onNotify]
  );

  useEffect(() => {
    return () => {
      turnSeqRef.current += 1;
      pendingSendRef.current = false;
      clearRestartTimer();
      abortListeningRef.current();
      callPlayerRef.current.stop();
      audioMonitor.stopMonitor();
      liveCallRef.current.endCall();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cleanly stop active call when switching friends
  const prevCharIdRef = useRef<CharacterId>(activeCharacterId);
  useEffect(() => {
    if (prevCharIdRef.current !== activeCharacterId) {
      prevCharIdRef.current = activeCharacterId;
      if (callModeRef.current !== 'none' || isInActiveCall || isConnectingCall) {
        endCallInternal(false);
        onNotify(`Switched to ${characters[activeCharacterId].name}`);
      } else {
        callPlayerRef.current.stop();
        setPreviewingCharId(null);
      }
    }
  }, [activeCharacterId, characters, endCallInternal, isInActiveCall, isConnectingCall, onNotify]);

  // Keep turn-based STT in sync when user changes voice language mid-call
  useEffect(() => {
    if (
      callModeRef.current === 'turn' &&
      turnInCallRef.current &&
      !isTurnMutedRef.current &&
      !pendingSendRef.current &&
      !callPlayerRef.current.isSpeaking
    ) {
      abortListeningRef.current();
      scheduleListenResume(220);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.voiceLanguage]);

  const startTurnFallback = useCallback(async () => {
    setCallMode('turn');
    callModeRef.current = 'turn';
    setTurnConnecting(true);
    setTurnSpeakerMuted(false);
    audioMonitor.setMuted(false);
    callPlayer.unlockAudio();
    callPlayer.stop();
    setPreviewingCharId(null);

    const granted = await audioMonitor.requestMicAndStart();
    if (!granted) {
      setTurnConnecting(false);
      setCallMode('none');
      onNotify('Please allow microphone access to start a voice call.');
      return;
    }

    setTurnInCall(true);
    setTurnConnecting(false);
    turnInCallRef.current = true;
    scheduleListenResume(180);
  }, [audioMonitor, callPlayer, onNotify, scheduleListenResume]);
  startTurnFallbackRef.current = startTurnFallback;

  const handleStartCall = async () => {
    callPlayer.stop();
    setPreviewingCharId(null);
    setActiveVoiceEngineNote(null);

    // If user explicitly picked Device Browser voice, run turn-based call immediately
    if (voicePrefs.voiceEngine === 'browser') {
      await startTurnFallback();
      return;
    }

    // Default: True real-time full-duplex Gemini Live API (gemini-4-live)
    setCallMode('live');
    callModeRef.current = 'live';
    const ok = await liveCall.startCall({
      character,
      userName: settings.userName,
      voiceLanguage: settings.voiceLanguage,
      preferredLanguage: character.preferredLanguage || settings.preferredLanguage,
      voiceName: voicePrefs.geminiVoiceByChar[character.id],
      speechRate: voicePrefs.speechRate,
      history: messages,
      memories,
      styleProfile,
      matureModeEnabled: Boolean(matureModeEnabled),
      sendGreeting: true,
    });

    if (!ok && callModeRef.current === 'live') {
      setCallMode('none');
    }
  };

  const handleToggleMute = () => {
    if (callMode === 'live') {
      liveCall.setMuted(!liveCall.isMuted);
      return;
    }
    const nextMuted = !audioMonitor.isMuted;
    audioMonitor.setMuted(nextMuted);
    isTurnMutedRef.current = nextMuted;
    if (nextMuted) {
      clearRestartTimer();
      abortListeningRef.current();
    } else if (turnInCall && !pendingSendRef.current && !callPlayer.isSpeaking) {
      scheduleListenResume(180);
    }
  };

  const handleToggleSpeaker = () => {
    if (callMode === 'live') {
      liveCall.setSpeakerMuted(!liveCall.speakerMuted);
      return;
    }
    const next = !turnSpeakerMuted;
    setTurnSpeakerMuted(next);
    turnSpeakerMutedRef.current = next;
    if (next && callPlayer.isSpeaking) {
      callPlayer.stop();
      if (turnInCall && !isTurnMutedRef.current && !pendingSendRef.current) {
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
        if (callModeRef.current === 'turn' && turnInCallRef.current && !isTurnMutedRef.current && !pendingSendRef.current) {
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

  const effectiveMuted = callMode === 'live' ? liveCall.isMuted : audioMonitor.isMuted;
  const effectiveSpeakerMuted = callMode === 'live' ? liveCall.speakerMuted : turnSpeakerMuted;
  const effectiveInterrupted = callMode === 'live' ? liveCall.wasInterrupted : turnInterrupted;
  const effectivePermissionState =
    callMode === 'live' || liveCall.permissionState === 'denied' || liveCall.permissionState === 'unsupported'
      ? liveCall.permissionState
      : audioMonitor.permissionState;
  const isAiCurrentlySpeaking =
    callMode === 'live'
      ? liveCall.isSpeaking && !liveCall.speakerMuted
      : callPlayer.isSpeaking && !turnSpeakerMuted;

  const callState: CallState = isConnectingCall
    ? 'connecting'
    : !isInActiveCall
      ? 'idle'
      : effectiveMuted
        ? 'muted'
        : callMode === 'turn' && (isThinking || speechInput.isTranscribing)
          ? 'thinking'
          : isAiCurrentlySpeaking
            ? 'speaking'
            : 'listening';

  const liveHearingUser =
    callMode === 'live' ? Boolean(liveCall.liveUserTranscript) : Boolean(speechInput.interimText);

  const statusLabel = effectiveInterrupted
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
              ? liveHearingUser
                ? 'Hearing you...'
                : 'Listening...'
              : 'Tap Start Call to talk live';

  const activeLevel =
    callState === 'speaking'
      ? callMode === 'live'
        ? liveCall.aiLevel
        : callPlayer.aiLevel
      : callState === 'listening'
        ? callMode === 'live'
          ? liveCall.micLevel
          : audioMonitor.micLevel
        : 0;

  const waveBars = useMemo(() => {
    if (callState === 'listening') {
      if (callMode === 'live') return liveCall.bands;
      if (audioMonitor.isMonitoring) return audioMonitor.bands;
    }
    if (callState === 'speaking') {
      const base = Math.max(0.12, callMode === 'live' ? liveCall.aiLevel : callPlayer.aiLevel);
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
  }, [callState, callMode, liveCall.bands, liveCall.aiLevel, audioMonitor.isMonitoring, audioMonitor.bands, callPlayer.aiLevel]);

  const activeLangOption =
    VOICE_LANGUAGE_OPTIONS.find((o) => o.value === settings.voiceLanguage) ||
    VOICE_LANGUAGE_OPTIONS[0];

  const activeModeMeta =
    callMode === 'live'
      ? `Live Voice (${liveCall.activeVoiceName || voicePrefs.geminiVoiceByChar[activeCharacterId]})`
      : activeVoiceEngineNote ||
        (voicePrefs.voiceEngine === 'browser'
          ? 'Device Voice'
          : `AI Voice (${voicePrefs.geminiVoiceByChar[activeCharacterId]})`);

  return (
    <div className="mx-auto w-full max-w-3xl flex-1 min-h-0 flex flex-col px-4 pt-3 pb-5 sm:px-6 justify-between gap-3 animate-view-in">
      {/* Top Bar */}
      <div className="space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 rounded-2xl bg-[#0D0A26]/90 border border-[#818CF8]/25 p-1 backdrop-blur-md">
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
                      : 'text-[#C4B5FD] hover:text-white hover:bg-[#1B1242]'
                  }`}
                >
                  <CharacterAvatar character={c} size="sm" />
                  <span className="truncate">{cid === 'male' ? 'Male Chat' : 'Female Chat'}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onOpenTextChat}
            className="min-h-[46px] min-w-[46px] px-3 rounded-2xl border border-[#818CF8]/30 bg-[#120F33]/90 hover:bg-[#1E1448] hover:border-[#F472B6]/50 text-xs font-medium text-[#F5F3FF] inline-flex items-center justify-center gap-1.5 shrink-0 transition-all active:scale-95"
            title="Switch to Text Chat"
            aria-label="Switch to Text Chat"
          >
            <MessageCircle className="w-4 h-4 text-[#F472B6]" />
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
            {isInActiveCall && (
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
                    { id: 'auto', label: 'Real-Time Live AI' },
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
                Uses full-duplex real-time AI audio with natural pauses and instant interruption in Bengali, Banglish, Hindi, and English. Falls back smoothly if offline or busy.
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

            {/* Independent selectors for Male Chat & Female Chat */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(['male', 'female'] as CharacterId[]).map((cid) => {
                const c = characters[cid];
                const label = cid === 'male' ? 'Male Chat' : 'Female Chat';
                const isTesting = previewingCharId === cid && callPlayer.isSpeaking;
                return (
                  <div
                    key={cid}
                    className="rounded-xl border border-[#A855F7]/20 bg-[#08020F] p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">
                        {label} Voice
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
                        aria-label={`AI voice for ${label}`}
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
                        aria-label={`Device voice for ${label}`}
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
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-4 py-1 overflow-y-auto relative">
        {/* Audio-Reactive Aurora Halo */}
        <div className="relative flex items-center justify-center h-44 w-44 shrink-0">
          {(isInActiveCall || isConnectingCall) && callState !== 'muted' && (
            <>
              <span
                aria-hidden="true"
                className="absolute h-36 w-36 rounded-full border border-[#F472B6]/40 animate-call-ripple"
              />
              <span
                aria-hidden="true"
                className="absolute h-36 w-36 rounded-full border border-[#818CF8]/40 animate-call-ripple-delayed"
              />
            </>
          )}
          {(isInActiveCall || isConnectingCall) && (
            <>
              <span
                aria-hidden="true"
                className="absolute inset-0 rounded-full transition-transform duration-75"
                style={{
                  transform: `scale(${1 + activeLevel * 0.34})`,
                  background:
                    callState === 'speaking'
                      ? 'radial-gradient(circle, rgba(236,72,153,0.34) 0%, rgba(168,85,247,0.18) 48%, transparent 74%)'
                      : callState === 'listening'
                        ? 'radial-gradient(circle, rgba(99,102,241,0.32) 0%, rgba(168,85,247,0.16) 50%, transparent 74%)'
                        : callState === 'muted'
                          ? 'radial-gradient(circle, rgba(244,63,94,0.18) 0%, transparent 70%)'
                          : 'transparent',
                }}
              />
              <span
                aria-hidden="true"
                className={`absolute h-36 w-36 rounded-full border transition-all duration-150 ${
                  callState === 'speaking'
                    ? 'border-[#F472B6]/80 shadow-[0_0_46px_rgba(236,72,153,0.6),0_0_24px_rgba(168,85,247,0.45)]'
                    : callState === 'listening'
                      ? 'border-[#818CF8]/75 shadow-[0_0_34px_rgba(99,102,241,0.5)]'
                      : callState === 'thinking' || callState === 'connecting'
                        ? 'border-[#C084FC]/55 animate-pulse'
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
          <h2 className="font-display text-2xl sm:text-3xl font-bold rira-gradient-text">
            {character.name}
          </h2>
          <p
            className={`text-xs sm:text-sm font-medium ${
              callState === 'muted'
                ? 'text-rose-300'
                : effectiveInterrupted
                  ? 'text-amber-300'
                  : callState === 'speaking'
                    ? 'text-[#F472B6]'
                    : 'text-[#A5B4FC]'
            }`}
          >
            {statusLabel}
          </p>

          {isInActiveCall && (
            <p className="text-[11px] text-[#A99ED4]">
              {activeLangOption.value} · {effectiveSpeakerMuted ? 'Speaker off' : activeModeMeta}
            </p>
          )}
        </div>

        {/* Live 12-Bar Gradient Audio Waveform */}
        <div
          aria-hidden="true"
          className="h-10 flex items-center justify-center gap-1.5 px-4 shrink-0"
        >
          {waveBars.map((lvl, idx) => (
            <span
              key={idx}
              className={`w-1.5 rounded-full transition-all duration-75 ${
                callState === 'muted'
                  ? 'bg-rose-500/40'
                  : callState === 'speaking'
                    ? 'bg-gradient-to-t from-[#6366F1] via-[#A855F7] to-[#F472B6] shadow-[0_0_10px_rgba(244,114,182,0.55)]'
                    : callState === 'listening'
                      ? 'bg-gradient-to-t from-[#38BDF8] via-[#6366F1] to-[#C084FC] shadow-[0_0_10px_rgba(99,102,241,0.55)]'
                      : callState === 'thinking' || callState === 'connecting'
                        ? 'bg-gradient-to-t from-[#818CF8]/65 to-[#F472B6]/65 animate-pulse'
                        : 'bg-[#818CF8]/30'
              }`}
              style={{
                height: `${Math.max(5, Math.round(lvl * 38))}px`,
              }}
            />
          ))}
        </div>

        {/* Microphone Permission Help Banner */}
        {(effectivePermissionState === 'denied' ||
          effectivePermissionState === 'unsupported') && (
          <div
            role="alert"
            className="w-full max-w-md rounded-2xl border border-amber-400/40 bg-amber-950/35 px-4 py-3 text-xs text-amber-100 space-y-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {effectivePermissionState === 'unsupported'
                  ? 'This browser does not support live microphone calls. Try Chrome, Edge, or Safari on HTTPS.'
                  : 'Microphone access is blocked. Enable microphone permission for this site in your browser settings, then tap Start Call again.'}
              </p>
            </div>
          </div>
        )}

        {/* Live Caption / Transcript Card */}
        <div className="w-full max-w-xl neon-card rounded-3xl p-4 space-y-2.5">
          {callMode === 'live' && (liveCall.liveUserTranscript || liveCall.liveAiTranscript) ? (
            <>
              {liveCall.liveUserTranscript && (
                <div className="text-xs sm:text-sm text-[#D8CCF5] leading-relaxed">
                  <span className="text-[#C4B5FD] font-semibold">You (live): </span>
                  {liveCall.liveUserTranscript}
                </div>
              )}
              {liveCall.liveAiTranscript && (
                <div className="pt-2 border-t border-[#A855F7]/15 text-sm sm:text-base text-[#F5F3FF] leading-relaxed">
                  <span className="text-[#C084FC] font-semibold">{character.name} (live): </span>
                  {liveCall.liveAiTranscript}
                </div>
              )}
            </>
          ) : callMode === 'turn' && speechInput.interimText ? (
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

              {(chatError || liveCall.errorMessage) && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-950/45 px-3 py-2 text-xs text-rose-100 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>{liveCall.errorMessage || chatError}</span>
                  </span>
                  {callMode === 'turn' && latestUserMsg?.status === 'failed' && onRetryMessage && (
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
        {!isInActiveCall && !isConnectingCall ? (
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
              Real-time voice call · Bengali, Hindi &amp; English · Natural pauses
            </p>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-3 sm:gap-5">
            {/* Mute / Unmute */}
            <button
              type="button"
              onClick={handleToggleMute}
              className={`h-[56px] w-[56px] sm:h-[60px] sm:w-[60px] rounded-full border flex flex-col items-center justify-center transition-all active:scale-95 ${
                effectiveMuted
                  ? 'border-rose-400/70 bg-rose-600/25 text-rose-200 shadow-[0_0_20px_-4px_rgba(244,63,94,0.45)]'
                  : 'border-[#818CF8]/40 bg-[#120F33]/90 hover:bg-[#1E154A] hover:border-[#C084FC]/70 text-white'
              }`}
              aria-label={effectiveMuted ? 'Unmute microphone' : 'Mute microphone'}
              title={effectiveMuted ? 'Unmute' : 'Mute'}
            >
              {effectiveMuted ? (
                <MicOff className="w-5 h-5" />
              ) : (
                <Mic className="w-5 h-5 text-[#A5B4FC]" />
              )}
            </button>

            {/* Interrupt AI / Tap to Speak */}
            <button
              type="button"
              onClick={() => {
                if (callMode === 'live') {
                  if (liveCall.isSpeaking) {
                    liveCall.interrupt();
                  } else if (liveCall.isMuted) {
                    liveCall.setMuted(false);
                  }
                } else if (callPlayer.isSpeaking || isThinking) {
                  handleTurnInterrupt(false);
                } else if (!audioMonitor.isMuted && !speechInput.isRecording) {
                  scheduleListenResume(60);
                } else if (speechInput.isRecording && speechInput.interimText.trim()) {
                  speechInput.stopListening();
                }
              }}
              className={`h-[56px] px-4 sm:px-5 rounded-full border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all active:scale-95 ${
                isAiCurrentlySpeaking || (callMode === 'turn' && isThinking)
                  ? 'border-[#F472B6]/75 bg-[#4A0E3D]/70 text-[#FCE7F3] shadow-[0_0_22px_-4px_rgba(236,72,153,0.5)]'
                  : 'border-[#818CF8]/40 bg-[#120F33]/90 hover:bg-[#1E154A] text-[#E9D5FF]'
              }`}
              aria-label={
                isAiCurrentlySpeaking || (callMode === 'turn' && isThinking)
                  ? 'Interrupt friend and speak'
                  : callMode === 'turn' && speechInput.interimText.trim()
                    ? 'Send spoken sentence now'
                    : 'Listen now'
              }
            >
              <Hand className="w-4 h-4 shrink-0" />
              <span>
                {isAiCurrentlySpeaking || (callMode === 'turn' && isThinking)
                  ? 'Interrupt'
                  : callMode === 'turn' && speechInput.interimText.trim()
                    ? 'Send'
                    : 'Speak'}
              </span>
            </button>

            {/* Speaker On/Off */}
            <button
              type="button"
              onClick={handleToggleSpeaker}
              className={`h-[56px] w-[56px] sm:h-[60px] sm:w-[60px] rounded-full border flex items-center justify-center transition-all active:scale-95 ${
                effectiveSpeakerMuted
                  ? 'border-[#818CF8]/25 bg-[#0A081E] text-[#8E82B5]'
                  : 'border-[#818CF8]/40 bg-[#120F33]/90 hover:bg-[#1E154A] hover:border-[#F472B6]/60 text-white'
              }`}
              aria-label={effectiveSpeakerMuted ? 'Turn speaker on' : 'Mute speaker'}
              title={effectiveSpeakerMuted ? 'Speaker Off' : 'Speaker On'}
            >
              {effectiveSpeakerMuted ? (
                <VolumeX className="w-5 h-5" />
              ) : (
                <Volume2 className="w-5 h-5 text-[#F472B6]" />
              )}
            </button>

            {/* End Call */}
            <button
              type="button"
              onClick={() => endCallInternal(true)}
              className="h-[60px] w-[60px] sm:h-[64px] sm:w-[64px] rounded-full bg-gradient-to-br from-[#F43F5E] to-[#BE123C] hover:brightness-110 text-white shadow-[0_0_30px_rgba(244,63,94,0.6)] flex items-center justify-center transition-all active:scale-95"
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
