import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookmarkPlus,
  Brain,
  Check,
  Copy,
  Mic,
  MicOff,
  Pause,
  PhoneCall,
  Play,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Smile,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  VOICE_LANGUAGE_OPTIONS,
  type CharacterId,
  type CharacterProfile,
  type ChatMessage,
  type UserSettings,
  type VoiceLanguage,
  type VoicePreferences,
} from '../types';
import { useSpeechRecognitionInput, type useVoicePlayback } from '../voice';
import { CharacterAvatar } from './CharacterAvatar';
import { EmojiPickerPopover } from './EmojiPickerPopover';

interface ChatViewProps {
  activeCharacterId: CharacterId;
  characters: Record<CharacterId, CharacterProfile>;
  messages: ChatMessage[];
  memoriesCount: number;
  settings: UserSettings;
  voicePrefs: VoicePreferences;
  playback: ReturnType<typeof useVoicePlayback>;
  isTyping: boolean;
  chatError: string | null;
  onSelectCharacter: (id: CharacterId) => void;
  onBackHome: () => void;
  onOpenVoiceMode: (id: CharacterId) => void;
  onOpenMemories: (id: CharacterId) => void;
  onOpenProfileSettings: (id: CharacterId) => void;
  onSendMessage: (text: string) => Promise<ChatMessage | null | void>;
  onRetryMessage: (messageId: string) => Promise<ChatMessage | null | void>;
  onDismissError: () => void;
  onDeleteMessage: (messageId: string) => Promise<void> | void;
  onPinMemoryFromMessage: (msg: ChatMessage) => Promise<void> | void;
  onVoiceLanguageChange: (lang: VoiceLanguage) => void;
  onUpdateVoicePrefs: (next: VoicePreferences) => void;
  onNotify: (msg: string) => void;
}

const STARTER_PROMPTS_BY_CHAR: Record<
  CharacterId,
  { label: string; text: string }[]
> = {
  male: [
    { label: 'Catch up', text: 'Hey! How’s your vibe today? Tell me something good or ask about my day.' },
    { label: 'Banglish', text: 'Kemon acho bhai? Aajke ki korcho?' },
    { label: 'Movies & Music', text: 'What song or movie should we talk about tonight?' },
    { label: 'Feeling low', text: 'Feeling a little tired and low today, honestly.' },
  ],
  female: [
    { label: 'Catch up', text: 'Hey! Today was a lot — can we just talk for a bit?' },
    { label: 'বাংলা', text: 'কি খবর? আজকে মনটা কেমন?' },
    { label: 'Hindi / Laughs', text: 'Kya haal hai? Koi funny baat ya joke sunao na!' },
    { label: 'Music & Life', text: 'Let’s talk music, movies, and how the day went.' },
  ],
};

export const ChatView: React.FC<ChatViewProps> = ({
  activeCharacterId,
  characters,
  messages,
  memoriesCount,
  settings,
  voicePrefs,
  playback,
  isTyping,
  chatError,
  onSelectCharacter,
  onBackHome,
  onOpenVoiceMode,
  onOpenMemories,
  onOpenProfileSettings,
  onSendMessage,
  onRetryMessage,
  onDismissError,
  onDeleteMessage,
  onPinMemoryFromMessage,
  onVoiceLanguageChange,
  onUpdateVoicePrefs,
  onNotify,
}) => {
  const character = characters[activeCharacterId];
  const latestFailedMessage = [...messages]
    .reverse()
    .find((m) => m.role === 'user' && m.status === 'failed');
  const [inputText, setInputText] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const speechPrefixRef = useRef('');

  const {
    isRecording,
    isTranscribing,
    stopListening,
    toggleListening,
  } = useSpeechRecognitionInput({
    language: settings.voiceLanguage,
    continuous: true,
    onInterimTranscript: (combined) => {
      const prefix = speechPrefixRef.current;
      setInputText(prefix ? `${prefix} ${combined}` : combined);
    },
    onFinalTranscript: (finalText) => {
      const prefix = speechPrefixRef.current;
      const merged = prefix ? `${prefix} ${finalText}` : finalText;
      setInputText(merged);
      speechPrefixRef.current = '';
    },
    onNotify,
  });

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isTyping, activeCharacterId]);

  useEffect(() => {
    return () => {
      stopListening();
    };
  }, [activeCharacterId, stopListening]);

  const handleToggleMic = () => {
    if (!isRecording) {
      speechPrefixRef.current = inputText.trim();
    }
    toggleListening();
  };

  const handleSend = async (overrideText?: string) => {
    const textToSend = (overrideText ?? inputText).trim();
    if (!textToSend || isTyping) return;
    if (isRecording) stopListening();
    if (!overrideText) {
      setInputText('');
      speechPrefixRef.current = '';
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }
    setShowEmojiPicker(false);
    const reply = await onSendMessage(textToSend);
    if (reply && voicePrefs.autoSpeakInChat) {
      const replyChar = characters[reply.characterId] || character;
      playback.play({
        messageId: reply.id,
        characterId: reply.characterId,
        text: reply.content,
        preferredLanguage: replyChar.preferredLanguage || settings.preferredLanguage,
        voiceLanguage: settings.voiceLanguage,
        speechRate: voicePrefs.speechRate,
        preferredVoiceURI: voicePrefs.voiceUriByChar[reply.characterId],
        onUnavailableNotice: onNotify,
      });
    }
  };

  const handleRetry = async (messageId: string) => {
    if (isTyping) return;
    const reply = await onRetryMessage(messageId);
    if (reply && voicePrefs.autoSpeakInChat) {
      const replyChar = characters[reply.characterId] || character;
      playback.play({
        messageId: reply.id,
        characterId: reply.characterId,
        text: reply.content,
        preferredLanguage: replyChar.preferredLanguage || settings.preferredLanguage,
        voiceLanguage: settings.voiceLanguage,
        speechRate: voicePrefs.speechRate,
        preferredVoiceURI: voicePrefs.voiceUriByChar[reply.characterId],
        onUnavailableNotice: onNotify,
      });
    }
  };

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    if (!el) {
      setInputText((prev) => prev + emoji);
      return;
    }
    const start = el.selectionStart ?? inputText.length;
    const end = el.selectionEnd ?? inputText.length;
    const next = inputText.slice(0, start) + emoji + inputText.slice(end);
    setInputText(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const formatTime = (ms: number) =>
    new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const formatDateDivider = (ms: number) => {
    const d = new Date(ms);
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'Today';
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  return (
    <div className="mx-auto w-full max-w-4xl flex-1 min-h-0 flex flex-col animate-view-in">
      {/* Chat Header */}
      <header className="shrink-0 border-b border-[#818CF8]/22 glass-bar px-3 sm:px-5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onBackHome}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#D4C6FC] hover:text-white hover:bg-[#1E1448]/80 transition-colors shrink-0 active:scale-95"
              aria-label="Back to Home"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            <CharacterAvatar character={character} size="md" showOnlineIndicator />

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                  {character.name}
                </h2>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-[#C4B5FD]">
                <span className={`font-medium ${isTyping ? 'text-[#F472B6]' : 'text-[#4ADE80]'}`}>
                  {isTyping ? 'Typing...' : character.statusText || 'Online'}
                </span>
                <span aria-hidden="true" className="text-[#818CF8]/60">·</span>
                <span className="truncate">Separate memory &amp; history</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            {/* Switch between Male Chat and Female Chat */}
            <div className="hidden sm:flex items-center rounded-xl bg-[#0D0A26]/90 border border-[#818CF8]/25 p-1">
              {(['male', 'female'] as CharacterId[]).map((cid) => (
                <button
                  key={cid}
                  type="button"
                  onClick={() => onSelectCharacter(cid)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                    activeCharacterId === cid
                      ? 'neon-button text-white'
                      : 'text-[#C4B5FD] hover:text-white'
                  }`}
                >
                  {cid === 'male' ? 'Male Chat' : 'Female Chat'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onOpenVoiceMode(activeCharacterId)}
              className="min-h-[40px] sm:min-h-[44px] px-2.5 sm:px-3 rounded-xl border border-[#F472B6]/40 bg-[#160F38]/90 hover:bg-[#241350] hover:border-[#F472B6]/70 text-xs font-semibold text-[#FCE7F3] inline-flex items-center gap-1.5 transition-all active:scale-95 whitespace-nowrap shadow-[0_0_16px_-6px_rgba(236,72,153,0.5)]"
              title={`Start live voice call with ${character.name}`}
              aria-label={`Start live voice call with ${character.name}`}
            >
              <PhoneCall className="w-4 h-4 text-[#F472B6]" />
              <span className="hidden md:inline">Call</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const nextAuto = !voicePrefs.autoSpeakInChat;
                onUpdateVoicePrefs({ ...voicePrefs, autoSpeakInChat: nextAuto });
                onNotify(nextAuto ? 'Auto-speak replies enabled' : 'Auto-speak replies off');
              }}
              className={`min-h-[40px] min-w-[40px] sm:min-h-[44px] sm:min-w-[44px] flex items-center justify-center rounded-xl border transition-colors ${
                voicePrefs.autoSpeakInChat
                  ? 'border-[#A855F7] bg-[#18052B] text-[#C084FC]'
                  : 'border-[#A855F7]/25 bg-[#120420] text-[#9A8AB8] hover:text-white'
              }`}
              title={voicePrefs.autoSpeakInChat ? 'Auto-speak replies: ON' : 'Auto-speak replies: OFF'}
              aria-label="Toggle automatic voice replies"
            >
              {voicePrefs.autoSpeakInChat ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onOpenMemories(activeCharacterId)}
              className="min-h-[40px] sm:min-h-[44px] px-2.5 sm:px-3 rounded-xl border border-[#A855F7]/25 bg-[#120420] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              title={`View ${character.name}'s memories`}
            >
              <Brain className="w-4 h-4 text-[#A855F7]" />
              <span className="font-mono-num">{memoriesCount}</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenProfileSettings(activeCharacterId)}
              className="min-h-[40px] min-w-[40px] sm:min-h-[44px] sm:min-w-[44px] flex items-center justify-center rounded-xl border border-[#A855F7]/25 bg-[#120420] hover:bg-[#18052B] text-[#E9D5FF] transition-colors"
              aria-label={`${character.name} profile settings`}
            >
              <SlidersHorizontal className="w-4 h-4 text-[#A855F7]" />
            </button>
          </div>
        </div>

        {/* Mobile compact switcher */}
        <div className="mt-2 flex sm:hidden items-center gap-1.5 rounded-xl bg-[#0D0A26]/90 border border-[#818CF8]/22 p-1">
          {(['male', 'female'] as CharacterId[]).map((cid) => (
            <button
              key={cid}
              type="button"
              onClick={() => onSelectCharacter(cid)}
              className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all truncate px-2 ${
                activeCharacterId === cid
                  ? 'neon-button text-white'
                  : 'text-[#C4B5FD]'
              }`}
            >
              {cid === 'male' ? 'Male Chat' : 'Female Chat'}
            </button>
          ))}
        </div>

        {/* Active Voice Playback Bar */}
        {playback.status !== 'idle' && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-[#A855F7]/40 bg-[#140524] px-3 py-1.5 text-xs text-[#E9D5FF]">
            <div className="flex items-center gap-2 min-w-0">
              <Volume2 className="w-3.5 h-3.5 text-[#C084FC] shrink-0" />
              <span className="truncate">
                {playback.status === 'speaking' ? 'Speaking' : 'Paused'}
                {playback.activeVoiceLabel ? ` · ${playback.activeVoiceLabel}` : ''}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  playback.status === 'speaking' ? playback.pause() : playback.resume()
                }
                className="px-2.5 py-1 rounded-lg bg-[#18052B] border border-[#A855F7]/40 text-white inline-flex items-center gap-1"
              >
                {playback.status === 'speaking' ? (
                  <>
                    <Pause className="w-3 h-3" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3 h-3" />
                    <span>Resume</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => playback.stop()}
                className="px-2 py-1 rounded-lg border border-[#A855F7]/25 bg-[#050505] text-[#C4B5FD] hover:text-white inline-flex items-center gap-1"
                aria-label="Stop voice playback"
              >
                <Square className="w-3 h-3" />
                <span>Stop</span>
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Scrollable Messages Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-4 space-y-3">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8">
            <CharacterAvatar character={character} size="xl" showOnlineIndicator />
            <h3 className="mt-4 font-display text-xl font-bold text-white">
              Say hi to {character.name}
            </h3>
            <p className="mt-1.5 text-sm text-[#C4B5FD] max-w-md leading-relaxed">
              {character.id === 'male'
                ? 'Calm, caring, friendly, and a little playful — your own private space to chat in Bengali, Banglish, Hindi, or English.'
                : 'Calm, caring, sweet, and supportive — your own private space to talk about life, music, movies, or your day.'}
            </p>
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full max-w-lg">
              {STARTER_PROMPTS_BY_CHAR[activeCharacterId].map((starter) => (
                <button
                  key={starter.label}
                  type="button"
                  onClick={() => void handleSend(starter.text)}
                  className="text-left rounded-2xl border border-[#A855F7]/30 bg-[#120420] hover:bg-[#18052B] hover:border-[#A855F7]/65 px-4 py-3 transition-all"
                >
                  <div className="text-[11px] font-semibold text-[#C084FC]">{starter.label}</div>
                  <div className="mt-0.5 text-sm text-[#F5F3FF] line-clamp-1">{starter.text}</div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            const prev = messages[idx - 1];
            const next = messages[idx + 1];
            const showDate =
              !prev ||
              new Date(prev.timestamp).toDateString() !== new Date(msg.timestamp).toDateString();
            const isGroupedWithPrev =
              !showDate &&
              prev &&
              prev.role === msg.role &&
              msg.timestamp - prev.timestamp < 5 * 60 * 1000;
            const isGroupedWithNext =
              next &&
              next.role === msg.role &&
              new Date(next.timestamp).toDateString() === new Date(msg.timestamp).toDateString() &&
              next.timestamp - msg.timestamp < 5 * 60 * 1000;

            return (
              <React.Fragment key={msg.id}>
                {showDate && (
                  <div className="flex items-center justify-center gap-3 py-2.5">
                    <span className="h-px w-10 bg-gradient-to-r from-transparent to-[#818CF8]/35" aria-hidden="true" />
                    <span className="text-[11px] font-medium text-[#B7A9E0] tracking-wide">
                      {formatDateDivider(msg.timestamp)}
                    </span>
                    <span className="h-px w-10 bg-gradient-to-l from-transparent to-[#F472B6]/35" aria-hidden="true" />
                  </div>
                )}

                <div
                  className={`flex items-end gap-2 animate-message-in ${
                    isUser ? 'justify-end' : 'justify-start'
                  } ${isGroupedWithPrev ? '-mt-1.5' : ''}`}
                >
                  {!isUser &&
                    (isGroupedWithNext ? (
                      <div className="w-10 shrink-0" aria-hidden="true" />
                    ) : (
                      <CharacterAvatar character={character} size="sm" />
                    ))}

                  <div
                    className={`group max-w-[82%] sm:max-w-[72%] flex flex-col ${
                      isUser ? 'items-end' : 'items-start'
                    }`}
                  >
                    <div
                      className={`px-4 py-2.5 text-sm sm:text-[15px] leading-relaxed whitespace-pre-wrap break-words transition-shadow ${
                        isUser
                          ? msg.status === 'failed'
                            ? 'rounded-[20px] rounded-br-md bg-gradient-to-br from-[#9333EA]/75 to-[#BE185D]/75 border border-rose-400/70 text-white shadow-[0_6px_24px_-6px_rgba(244,63,94,0.4)]'
                            : `neon-bubble-user text-white ${isGroupedWithPrev ? 'rounded-tr-lg' : 'rounded-t-[20px]'} ${isGroupedWithNext ? 'rounded-b-[20px] rounded-br-lg' : 'rounded-bl-[20px] rounded-br-[6px]'}`
                          : `neon-bubble-ai text-[#F7F4FF] ${isGroupedWithPrev ? 'rounded-tl-lg' : 'rounded-t-[20px]'} ${isGroupedWithNext ? 'rounded-b-[20px] rounded-bl-lg' : 'rounded-br-[20px] rounded-bl-[6px]'}`
                      }`}
                    >
                      {msg.content}
                    </div>

                    {isUser && msg.status === 'failed' && (
                      <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-rose-500/35 bg-rose-950/45 px-3 py-1.5 text-xs text-rose-200">
                        <span className="inline-flex items-center gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          <span>{msg.errorMessage || 'Failed to send. Tap Retry to try again.'}</span>
                        </span>
                        <button
                          type="button"
                          disabled={isTyping}
                          onClick={() => void handleRetry(msg.id)}
                          className="px-2.5 py-1 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 border border-rose-400/50 text-white font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Retry</span>
                        </button>
                      </div>
                    )}

                    <div className="mt-1 flex items-center gap-2 px-1">
                      <span className="font-mono-num text-[11px] text-[#9A8AB8]">
                        {msg.status === 'sending'
                          ? 'Sending...'
                          : msg.status === 'failed'
                            ? 'Not delivered'
                            : formatTime(msg.timestamp)}
                      </span>

                      {!isUser && (
                        <button
                          type="button"
                          onClick={() =>
                            playback.toggleMessage({
                              messageId: msg.id,
                              characterId: activeCharacterId,
                              text: msg.content,
                              preferredLanguage:
                                character.preferredLanguage || settings.preferredLanguage,
                              voiceLanguage: settings.voiceLanguage,
                              speechRate: voicePrefs.speechRate,
                              preferredVoiceURI: voicePrefs.voiceUriByChar[activeCharacterId],
                              onUnavailableNotice: onNotify,
                            })
                          }
                          className={`px-2 py-0.5 rounded-md text-[11px] inline-flex items-center gap-1 transition-colors ${
                            playback.activeMessageId === msg.id && playback.status !== 'idle'
                              ? 'bg-[#18052B] border border-[#A855F7]/50 text-[#E9D5FF]'
                              : 'text-[#C4B5FD] hover:text-white hover:bg-[#18052B]'
                          }`}
                          title={
                            playback.activeMessageId === msg.id && playback.status === 'speaking'
                              ? 'Pause voice'
                              : playback.activeMessageId === msg.id && playback.status === 'paused'
                                ? 'Resume voice'
                                : 'Play voice reply'
                          }
                          aria-label={
                            playback.activeMessageId === msg.id && playback.status === 'speaking'
                              ? 'Pause voice reply'
                              : 'Play voice reply'
                          }
                        >
                          {playback.activeMessageId === msg.id && playback.status === 'speaking' ? (
                            <>
                              <Pause className="w-3 h-3 text-[#C084FC]" />
                              <span>Pause</span>
                            </>
                          ) : playback.activeMessageId === msg.id && playback.status === 'paused' ? (
                            <>
                              <Play className="w-3 h-3 text-[#C084FC]" />
                              <span>Resume</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3 h-3" />
                              <span>Listen</span>
                            </>
                          )}
                        </button>
                      )}

                      <div className="flex items-center gap-1 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(msg.content);
                            setCopiedId(msg.id);
                            setTimeout(() => setCopiedId(null), 1500);
                          }}
                          className="p-1 rounded-md text-[#C4B5FD] hover:text-white hover:bg-[#18052B]"
                          title="Copy message"
                          aria-label="Copy message"
                        >
                          {copiedId === msg.id ? (
                            <Check className="w-3.5 h-3.5 text-[#4ADE80]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void onPinMemoryFromMessage(msg)}
                          className="p-1 rounded-md text-[#C4B5FD] hover:text-[#C084FC] hover:bg-[#18052B]"
                          title="Save to memories"
                          aria-label="Save message to memories"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteMessage(msg.id)}
                          className="p-1 rounded-md text-[#C4B5FD] hover:text-rose-300 hover:bg-[#18052B]"
                          title="Delete message"
                          aria-label="Delete message"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </React.Fragment>
            );
          })
        )}

        {isTyping && (
          <div className="flex items-end gap-2 animate-message-in" role="status" aria-live="polite">
            <CharacterAvatar character={character} size="sm" />
            <div className="neon-bubble-ai rounded-[20px] rounded-bl-[6px] px-4 py-3 flex items-center gap-2.5">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                <span className="h-2.5 w-2.5 rounded-full typing-dot-1" />
                <span className="h-2.5 w-2.5 rounded-full typing-dot-2" />
                <span className="h-2.5 w-2.5 rounded-full typing-dot-3" />
              </div>
              <span className="text-xs font-medium text-[#E4DCFC]">{character.name} is typing</span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Composer Bar */}
      <div className="shrink-0 border-t border-[#818CF8]/22 glass-bar px-3 sm:px-5 py-3">
        {chatError && (
          <div
            role="alert"
            className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-100 animate-message-in"
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="leading-snug">{chatError}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {latestFailedMessage && (
                <button
                  type="button"
                  disabled={isTyping}
                  onClick={() => void handleRetry(latestFailedMessage.id)}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/30 hover:bg-rose-500/45 border border-rose-400/50 text-white font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDismissError}
                className="p-1 rounded-lg text-rose-200 hover:text-white hover:bg-rose-500/20"
                aria-label="Dismiss error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
        {(isRecording || isTranscribing) && (
          <div className="mb-2 flex items-center justify-between rounded-xl border border-[#A855F7]/40 bg-[#18052B] px-3 py-1.5 text-xs text-[#F5F3FF]">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#A855F7] animate-ping" />
              <span>
                {isTranscribing
                  ? 'Transcribing voice note...'
                  : 'Listening — speak in Bengali, Hindi, or English'}
              </span>
            </div>
            <select
              value={settings.voiceLanguage}
              onChange={(e) => onVoiceLanguageChange(e.target.value as VoiceLanguage)}
              className="rounded-lg bg-[#050505] border border-[#A855F7]/35 px-2 py-1 text-[11px] text-[#E9D5FF] focus:outline-none"
              aria-label="Voice input language"
            >
              {VOICE_LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-[#050505]">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="relative flex items-end gap-2">
          {showEmojiPicker && (
            <EmojiPickerPopover
              onSelect={insertEmoji}
              onClose={() => setShowEmojiPicker(false)}
            />
          )}

          <button
            type="button"
            onClick={() => setShowEmojiPicker((v) => !v)}
            className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-2xl border transition-colors shrink-0 ${
              showEmojiPicker
                ? 'border-[#A855F7] bg-[#18052B] text-white'
                : 'border-[#A855F7]/25 bg-[#11041E] text-[#C4B5FD] hover:text-white hover:border-[#A855F7]/50'
            }`}
            aria-label="Toggle emoji picker"
          >
            <Smile className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={handleToggleMic}
            disabled={isTranscribing}
            className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-2xl border transition-all shrink-0 ${
              isRecording
                ? 'border-[#A855F7] bg-[#A855F7] text-white shadow-[0_0_20px_rgba(168,85,247,0.75)]'
                : 'border-[#A855F7]/25 bg-[#11041E] text-[#C4B5FD] hover:text-white hover:border-[#A855F7]/50'
            }`}
            aria-label={isRecording ? 'Stop voice input' : 'Start voice input'}
            title={isRecording ? 'Stop voice input' : 'Voice input'}
          >
            {isRecording ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          <div className="flex-1 min-w-0 rounded-2xl border border-[#818CF8]/30 bg-[#070618]/90 focus-within:border-[#F472B6]/80 focus-within:shadow-[0_0_24px_-6px_rgba(236,72,153,0.5)] transition-all">
            <textarea
              ref={textareaRef}
              rows={1}
              value={inputText}
              onChange={(e) => {
                setInputText(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = `${Math.min(e.target.scrollHeight, 128)}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={`Message ${character.name} in Bengali, Banglish, Hindi, or English...`}
              className="w-full resize-none bg-transparent px-3.5 py-2.5 text-sm sm:text-[15px] text-white placeholder-[#8B82B8] focus:outline-none max-h-32"
            />
          </div>

          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={!inputText.trim() || isTyping}
            className="min-h-[44px] min-w-[44px] px-4 flex items-center justify-center rounded-2xl neon-button text-white disabled:opacity-40 disabled:shadow-none shrink-0"
            aria-label="Send message"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
