import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  MessageSquareHeart,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CharacterId,
  CharacterProfile,
  WhatsAppStyleProfile,
} from '../types';
import {
  analyzeWhatsAppStyleRemote,
  buildRedactedStyleSamples,
  computeSpeakerMetrics,
  readAndParseWhatsAppFile,
  type WhatsAppParseResult,
} from '../whatsapp';
import { CharacterAvatar } from './CharacterAvatar';

interface WhatsAppImportCardProps {
  characters: Record<CharacterId, CharacterProfile>;
  styleProfilesByChar: Record<CharacterId, WhatsAppStyleProfile | null>;
  initialCharacterId?: CharacterId;
  onSaveStyleProfile: (profile: WhatsAppStyleProfile) => Promise<void> | void;
  onToggleStyleProfile: (characterId: CharacterId, enabled: boolean) => Promise<void> | void;
  onDeleteStyleProfile: (characterId: CharacterId) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

export const WhatsAppImportCard: React.FC<WhatsAppImportCardProps> = ({
  characters,
  styleProfilesByChar,
  initialCharacterId = 'male',
  onSaveStyleProfile,
  onToggleStyleProfile,
  onDeleteStyleProfile,
  onNotify,
}) => {
  const [selectedCharId, setSelectedCharId] = useState<CharacterId>(initialCharacterId);
  const [parsedChat, setParsedChat] = useState<WhatsAppParseResult | null>(null);
  const [selectedSender, setSelectedSender] = useState<string>('');
  const [customLabel, setCustomLabel] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmDeleteFor, setConfirmDeleteFor] = useState<CharacterId | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeChar = characters[selectedCharId];
  const savedProfile = styleProfilesByChar[selectedCharId];

  const speakerMetrics = useMemo(() => {
    if (!parsedChat || !selectedSender) return null;
    return computeSpeakerMetrics(parsedChat.messages, selectedSender);
  }, [parsedChat, selectedSender]);

  const handleSelectCharacter = (cid: CharacterId) => {
    setSelectedCharId(cid);
    setErrorMsg(null);
    setConfirmDeleteFor(null);
  };

  const handleFileSelected = async (file?: File) => {
    if (!file) return;
    setErrorMsg(null);
    setIsParsing(true);
    try {
      const parsed = await readAndParseWhatsAppFile(file);
      setParsedChat(parsed);
      const defaultSender = parsed.participants[0]?.sender || '';
      setSelectedSender(defaultSender);
      setCustomLabel(defaultSender.slice(0, 60));
    } catch (err) {
      setParsedChat(null);
      setSelectedSender('');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse the WhatsApp file.');
    } finally {
      setIsParsing(false);
    }
  };

  const handleCancelDraft = () => {
    setParsedChat(null);
    setSelectedSender('');
    setCustomLabel('');
    setErrorMsg(null);
  };

  const handleAnalyzeAndSave = async () => {
    if (!parsedChat || !selectedSender || !speakerMetrics) return;
    if (speakerMetrics.messageCount < 3) {
      setErrorMsg('Please choose a participant with at least 3 readable messages.');
      return;
    }

    setErrorMsg(null);
    setIsAnalyzing(true);
    try {
      const samples = buildRedactedStyleSamples(parsedChat.messages, selectedSender);
      if (samples.length < 3) {
        throw new Error(
          'Not enough clean text messages found for this participant after filtering media and system notices.'
        );
      }

      const profile = await analyzeWhatsAppStyleRemote({
        characterId: selectedCharId,
        characterName: activeChar.name,
        speakerLabel: customLabel.trim() || selectedSender || 'Imported Style',
        fileName: parsedChat.fileName,
        samples,
        metrics: speakerMetrics,
      });

      await onSaveStyleProfile(profile);
      setParsedChat(null);
      setSelectedSender('');
      setCustomLabel('');
      onNotify(`${activeChar.name}'s style personalized from WhatsApp export`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not analyze the conversation style. Please try again.'
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleDelete = async (cid: CharacterId) => {
    await onDeleteStyleProfile(cid);
    setConfirmDeleteFor(null);
    onNotify(`Deleted ${characters[cid].name}'s imported WhatsApp style data`);
  };

  const traitCards = savedProfile
    ? [
        { label: 'Speaking Patterns & Tone', value: savedProfile.speakingPatterns },
        { label: 'Vocabulary & Expressions', value: savedProfile.vocabulary },
        { label: 'Language & Register Style', value: savedProfile.bengaliBanglishStyle },
        { label: 'Humor & Teasing', value: savedProfile.humorAndTeasing },
        { label: 'Nicknames & Pet Names', value: savedProfile.nicknamesAndTerms || '' },
        { label: 'Caring Expressions', value: savedProfile.caringExpressions },
        { label: 'Emotional Communication', value: savedProfile.emotionalCommunication },
        {
          label: 'Texting Habits & Reply Rhythm',
          value: savedProfile.messageLengthAndReplyPatterns,
        },
        { label: 'Emoji Habits', value: savedProfile.emojiHabits },
      ].filter((t) => t.value && t.value.trim().length > 0)
    : [];

  return (
    <section className="neon-card rounded-3xl p-5 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="h-11 w-11 rounded-2xl bg-[#18052B] border border-[#A855F7]/45 flex items-center justify-center shrink-0">
            <MessageSquareHeart className="w-5 h-5 text-[#C084FC]" />
          </div>
          <div>
            <h2 className="font-display text-lg sm:text-xl font-semibold text-white">
              WhatsApp Chat Style Import
            </h2>
            <p className="mt-0.5 text-sm text-[#C4B5FD]">
              Upload an exported WhatsApp <code className="text-[#E9D5FF]">.txt</code> chat file to personalize how each chat talks—without ever copying chats as fixed replies.
            </p>
          </div>
        </div>
      </div>

      {/* Privacy Notice */}
      <div className="rounded-2xl border border-[#A855F7]/20 bg-[#0A0312] px-4 py-3 flex items-start gap-3">
        <ShieldCheck className="w-4 h-4 text-[#4ADE80] shrink-0 mt-0.5" />
        <p className="text-xs text-[#C4B5FD] leading-relaxed">
          <strong className="text-white">Private &amp; secure by design:</strong> Your{' '}
          <code className="text-[#E9D5FF]">.txt</code> file is parsed locally in your browser. Phone numbers, links, emails, and long numeric codes are stripped before style analysis. Raw chat transcripts are <strong className="text-white">never stored</strong> on the server or in the database—only the high-level style traits below are kept, and you can delete them anytime.
        </p>
      </div>

      {/* Selector Tabs for Male Chat & Female Chat */}
      <div className="grid grid-cols-2 gap-3">
        {(['male', 'female'] as CharacterId[]).map((cid) => {
          const char = characters[cid];
          const prof = styleProfilesByChar[cid];
          const isSelected = selectedCharId === cid;
          return (
            <button
              key={cid}
              type="button"
              onClick={() => handleSelectCharacter(cid)}
              className={`min-h-[60px] px-3.5 py-2.5 rounded-2xl border flex items-center gap-3 text-left transition-all ${
                isSelected
                  ? 'border-[#A855F7] bg-[#18052B] shadow-[0_0_20px_rgba(var(--accent-rgb),0.28)]'
                  : 'border-[#A855F7]/20 bg-[#050505] hover:border-[#A855F7]/45'
              }`}
            >
              <CharacterAvatar character={char} size="sm" showOnlineIndicator />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-white truncate">
                  {cid === 'male' ? 'Male Chat' : 'Female Chat'}
                </div>
                <div className="text-[11px] text-[#A998C9] truncate">
                  {prof
                    ? prof.enabled
                      ? `Style active · ${prof.messageCountAnalyzed} msgs`
                      : 'Style paused'
                    : 'No style imported'}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,text/plain"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          void handleFileSelected(file);
        }}
      />

      {/* Error Message */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/40 bg-[#1B0612] px-4 py-3 flex items-start gap-2.5 text-xs text-rose-200"
        >
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span className="flex-1 leading-relaxed">{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-300 hover:text-white"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Step 2: Review Parsed File & Pick Sender */}
      {parsedChat ? (
        <div className="rounded-2xl border border-[#A855F7]/35 bg-[#0A0312] p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-[#18052B] border border-[#A855F7]/35 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5 text-[#C084FC]" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white truncate">
                  {parsedChat.fileName}
                </div>
                <div className="text-xs text-[#A998C9] font-mono-num">
                  {parsedChat.totalMessages.toLocaleString()} text messages parsed ·{' '}
                  {parsedChat.skippedSystemOrMedia.toLocaleString()} media/system skipped
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCancelDraft}
              disabled={isAnalyzing}
              className="min-h-[38px] px-3 rounded-xl border border-[#A855F7]/25 bg-[#050505] hover:text-white text-xs text-[#C4B5FD] self-start sm:self-auto"
            >
              Cancel
            </button>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[#C4B5FD]">
              Whose communication style should{' '}
              <span className="text-white font-semibold">{activeChar.name}</span> learn from?
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {parsedChat.participants.slice(0, 8).map((p) => {
                const active = selectedSender === p.sender;
                return (
                  <button
                    key={p.sender}
                    type="button"
                    onClick={() => {
                      setSelectedSender(p.sender);
                      setCustomLabel(p.sender.slice(0, 60));
                    }}
                    className={`min-h-[52px] px-3.5 py-2.5 rounded-xl border text-left transition-all flex items-center justify-between gap-3 ${
                      active
                        ? 'border-[#A855F7] bg-[#18052B] text-white'
                        : 'border-[#A855F7]/20 bg-[#050505] text-[#C4B5FD] hover:border-[#A855F7]/45'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{p.sender}</div>
                      <div className="text-[11px] opacity-80 font-mono-num">
                        {p.messageCount.toLocaleString()} msgs · avg {p.avgWords} words
                      </div>
                    </div>
                    {p.topEmojis.length > 0 && (
                      <span className="text-sm shrink-0">{p.topEmojis.slice(0, 3).join('')}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Optional label */}
          <label className="block">
            <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
              Private Style Label (optional — you can rename to stay anonymous)
            </span>
            <input
              type="text"
              maxLength={60}
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              placeholder="e.g., Best Friend Vibe"
              className="w-full min-h-[42px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
            />
          </label>

          {/* Local Rhythm Preview */}
          {speakerMetrics && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
              <div className="rounded-xl border border-[#A855F7]/15 bg-[#050505] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[#8C7CA8]">Avg Length</div>
                <div className="text-sm font-semibold text-white font-mono-num mt-0.5">
                  {speakerMetrics.avgWordsPerMessage} words
                </div>
              </div>
              <div className="rounded-xl border border-[#A855F7]/15 bg-[#050505] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[#8C7CA8]">Script Mix</div>
                <div className="text-xs font-semibold text-white font-mono-num mt-0.5">
                  BN {speakerMetrics.bengaliScriptPercent}% · BL {speakerMetrics.banglishPercent}% · HI {speakerMetrics.hindiPercent}% · EN {speakerMetrics.englishPercent}%
                </div>
              </div>
              <div className="rounded-xl border border-[#A855F7]/15 bg-[#050505] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[#8C7CA8]">Burst Texts</div>
                <div className="text-sm font-semibold text-white font-mono-num mt-0.5">
                  {speakerMetrics.multiMessageBurstPercent}%
                </div>
              </div>
              <div className="rounded-xl border border-[#A855F7]/15 bg-[#050505] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[#8C7CA8]">
                  Top Emojis
                </div>
                <div className="text-sm text-white mt-0.5 truncate">
                  {speakerMetrics.topEmojis.length > 0
                    ? speakerMetrics.topEmojis.slice(0, 5).join(' ')
                    : 'Minimal'}
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={isAnalyzing || !selectedSender}
              onClick={() => void handleAnalyzeAndSave()}
              className="min-h-[46px] px-5 rounded-xl neon-button text-sm font-semibold text-white inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Analyzing Style...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Analyze &amp; Personalize {activeChar.name}</span>
                </>
              )}
            </button>
          </div>
        </div>
      ) : savedProfile ? (
        /* Saved Style Profile View */
        <div className="rounded-2xl border border-[#A855F7]/30 bg-[#0A0312] p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <CheckCircle2 className="w-5 h-5 text-[#4ADE80] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white truncate">
                  {savedProfile.speakerLabel} → {activeChar.name}
                </div>
                <div className="text-[11px] text-[#A998C9] font-mono-num truncate">
                  {savedProfile.fileName} · {savedProfile.messageCountAnalyzed.toLocaleString()} msgs · avg{' '}
                  {savedProfile.avgWordsPerMessage} words ·{' '}
                  {new Date(savedProfile.importedAt).toLocaleDateString()}
                </div>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={savedProfile.enabled}
              onClick={() => void onToggleStyleProfile(selectedCharId, !savedProfile.enabled)}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold border transition-all shrink-0 ${
                savedProfile.enabled
                  ? 'neon-button border-transparent text-white'
                  : 'border-[#A855F7]/30 bg-[#050505] text-[#A998C9] hover:text-white'
              }`}
            >
              {savedProfile.enabled ? 'Style: Active' : 'Style: Paused'}
            </button>
          </div>

          <div className="rounded-xl border border-[#A855F7]/20 bg-[#120420] px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#C084FC]">
              Overall Vibe
            </div>
            <p className="mt-1 text-sm text-[#F5F3FF] leading-relaxed">
              {savedProfile.styleSummary}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {traitCards.map((trait) => (
              <div
                key={trait.label}
                className="rounded-xl border border-[#A855F7]/15 bg-[#050505] p-3.5 space-y-1"
              >
                <div className="text-[11px] font-semibold text-[#C084FC]">{trait.label}</div>
                <p className="text-xs text-[#D8CCF5] leading-relaxed">{trait.value}</p>
              </div>
            ))}
          </div>

          <p className="text-[11px] text-[#8C7CA8] leading-relaxed">
            {activeChar.name} uses these patterns for natural tone, pacing, warmth, and vocabulary vibe only—every reply is generated fresh and original without copying imported chats.
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#A855F7]/15">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[42px] px-4 rounded-xl border border-[#A855F7]/35 bg-[#18052B] hover:bg-[#23083D] text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors"
            >
              <Upload className="w-3.5 h-3.5 text-[#C084FC]" />
              <span>Import Another .txt</span>
            </button>

            {confirmDeleteFor !== selectedCharId ? (
              <button
                type="button"
                onClick={() => setConfirmDeleteFor(selectedCharId)}
                className="min-h-[42px] px-4 rounded-xl border border-rose-500/35 bg-[#140414] hover:border-rose-400 text-xs font-medium text-rose-200 inline-flex items-center gap-2 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Imported Data</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteFor(null)}
                  className="min-h-[42px] px-3 rounded-xl border border-[#A855F7]/25 bg-[#050505] text-xs text-[#C4B5FD]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(selectedCharId)}
                  className="min-h-[42px] px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Confirm Delete</span>
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Empty Upload Dropzone */
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            void handleFileSelected(file);
          }}
          className={`rounded-2xl border-2 border-dashed p-6 sm:p-8 text-center transition-all ${
            isDragging
              ? 'border-[#C084FC] bg-[#18052B]'
              : 'border-[#A855F7]/30 bg-[#0A0312] hover:border-[#A855F7]/55'
          }`}
        >
          <div className="mx-auto h-12 w-12 rounded-2xl bg-[#18052B] border border-[#A855F7]/40 flex items-center justify-center">
            {isParsing ? (
              <Loader2 className="w-6 h-6 text-[#C084FC] animate-spin" />
            ) : (
              <Upload className="w-6 h-6 text-[#C084FC]" />
            )}
          </div>
          <div className="mt-3 font-display text-base font-semibold text-white">
            {isParsing
              ? 'Reading WhatsApp chat locally...'
              : `Upload WhatsApp .txt for ${activeChar.name}`}
          </div>
          <p className="mt-1 text-xs text-[#A998C9] max-w-md mx-auto leading-relaxed">
            In WhatsApp, open a chat → tap Menu (⋮) → Export chat → <strong className="text-[#E9D5FF]">Without media</strong>, then upload the <code className="text-[#E9D5FF]">.txt</code> file here (max 15 MB).
          </p>
          <button
            type="button"
            disabled={isParsing}
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 min-h-[44px] px-5 rounded-xl neon-button text-xs sm:text-sm font-semibold text-white inline-flex items-center gap-2 disabled:opacity-60"
          >
            <FileText className="w-4 h-4" />
            <span>Choose WhatsApp .txt File</span>
          </button>
        </div>
      )}
    </section>
  );
};
