import React, { useMemo, useState } from 'react';
import {
  Check,
  Lock,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  FIELD_LIMITS,
  MEMORY_CATEGORIES,
  type CharacterId,
  type CharacterProfile,
  type MemoryCategory,
  type MemoryItem,
} from '../types';
import { CharacterAvatar } from './CharacterAvatar';

interface MemoriesViewProps {
  activeCharacterId: CharacterId;
  characters: Record<CharacterId, CharacterProfile>;
  memoriesByChar: Record<CharacterId, MemoryItem[]>;
  onSelectCharacter: (id: CharacterId) => void;
  onAddMemory: (
    characterId: CharacterId,
    content: string,
    category: MemoryCategory
  ) => Promise<void> | void;
  onUpdateMemory: (memory: MemoryItem) => Promise<void> | void;
  onDeleteMemory: (characterId: CharacterId, memoryId: string) => Promise<void> | void;
  onClearMemories: (characterId: CharacterId) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

export const MemoriesView: React.FC<MemoriesViewProps> = ({
  activeCharacterId,
  characters,
  memoriesByChar,
  onSelectCharacter,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onClearMemories,
  onNotify,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | 'All'>('All');
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState<MemoryCategory>('Personal');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editCategory, setEditCategory] = useState<MemoryCategory>('Personal');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const activeChar = characters[activeCharacterId];
  const otherChar = characters[activeCharacterId === 'male' ? 'female' : 'male'];
  const allMemories = memoriesByChar[activeCharacterId] || [];

  const filteredMemories = useMemo(() => {
    return allMemories
      .filter((m) => (categoryFilter === 'All' ? true : m.category === categoryFilter))
      .filter((m) =>
        searchQuery.trim()
          ? m.content.toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
            m.category.toLowerCase().includes(searchQuery.trim().toLowerCase())
          : true
      )
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.createdAt - a.createdAt;
      });
  }, [allMemories, categoryFilter, searchQuery]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newContent.trim().slice(0, FIELD_LIMITS.MEMORY_CONTENT_MAX);
    if (!clean) return;
    await onAddMemory(activeCharacterId, clean, newCategory);
    setNewContent('');
    onNotify(`Saved memory for ${activeChar.name}`);
  };

  const handleSaveEdit = async (item: MemoryItem) => {
    const clean = editDraft.trim().slice(0, FIELD_LIMITS.MEMORY_CONTENT_MAX);
    setEditingId(null);
    if (!clean) return;
    if (clean === item.content && editCategory === item.category) return;
    await onUpdateMemory({
      ...item,
      content: clean,
      category: editCategory,
      updatedAt: Date.now(),
    });
    onNotify('Memory updated');
  };

  const handleSwitchCharacter = (id: CharacterId) => {
    setConfirmClearAll(false);
    setEditingId(null);
    onSelectCharacter(id);
  };

  return (
    <div className="mx-auto w-full max-w-4xl px-4 pt-6 pb-8 sm:px-6">
      <div className="mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Private Memories
          </h1>
          <p className="mt-1 text-sm text-[#C4B5FD] flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-[#A855F7] shrink-0" />
            <span>
              Isolated vault for {activeChar.name} — never shared with {otherChar.name}.
            </span>
          </p>
        </div>

        {/* Switch between Male Chat and Female Chat memory vaults */}
        <div className="flex items-center gap-2 rounded-2xl bg-[#10031C] border border-[#A855F7]/25 p-1.5 self-start max-w-full overflow-x-auto">
          {(['male', 'female'] as CharacterId[]).map((cid) => {
            const c = characters[cid];
            const isSelected = activeCharacterId === cid;
            return (
              <button
                key={cid}
                type="button"
                onClick={() => handleSwitchCharacter(cid)}
                className={`min-h-[42px] px-3.5 rounded-xl flex items-center gap-2 text-xs font-semibold transition-all whitespace-nowrap ${
                  isSelected
                    ? 'neon-button text-white'
                    : 'text-[#C4B5FD] hover:text-white hover:bg-[#18052B]'
                }`}
              >
                <CharacterAvatar character={c} size="sm" />
                <span>{cid === 'male' ? 'Male Chat' : 'Female Chat'}</span>
                <span className="font-mono-num opacity-80">
                  ({(memoriesByChar[cid] || []).length})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Add Memory Form */}
      <form onSubmit={handleCreate} className="neon-card rounded-2xl p-4 sm:p-5 mb-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
          <span className="text-xs font-semibold text-[#C084FC]">
            Add a long-term memory for {activeChar.name}
          </span>
          {allMemories.length > 0 && (
            <div className="flex items-center gap-2">
              {!confirmClearAll ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="min-h-[34px] px-3 rounded-lg border border-rose-500/35 bg-[#160516] text-[11px] font-medium text-rose-200 hover:border-rose-400 transition-colors"
                >
                  Clear {activeChar.name}’s Memory
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      await onClearMemories(activeCharacterId);
                      setConfirmClearAll(false);
                      onNotify(`Cleared all memories for ${activeChar.name}`);
                    }}
                    className="min-h-[34px] px-3 rounded-lg bg-rose-600 text-[11px] font-semibold text-white"
                  >
                    Confirm Clear All ({allMemories.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="min-h-[34px] px-2.5 rounded-lg border border-[#A855F7]/30 text-[11px] text-[#C4B5FD]"
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            maxLength={FIELD_LIMITS.MEMORY_CONTENT_MAX}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder={`e.g. "Call me Riddhi", "Loves Arijit Singh songs", or "Exam on Friday"`}
            className="flex-1 min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white placeholder-[#7D6D9E] focus:outline-none focus:border-[#A855F7]"
          />
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as MemoryCategory)}
            className="min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3 text-xs font-medium text-[#E9D5FF] focus:outline-none focus:border-[#A855F7]"
            aria-label="Memory category"
          >
            {MEMORY_CATEGORIES.map((cat) => (
              <option key={cat} value={cat} className="bg-[#0A0312]">
                {cat}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={!newContent.trim()}
            className="min-h-[44px] px-4 rounded-xl neon-button text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-45 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Save Memory</span>
          </button>
        </div>
      </form>

      {/* Search & Category Filter */}
      <div className="mb-5 flex flex-col gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search className="w-4 h-4 text-[#9A8AB8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`Search ${activeChar.name}'s memories...`}
            className="w-full min-h-[42px] rounded-xl border border-[#A855F7]/25 bg-[#0D0318] pl-10 pr-3.5 text-sm text-white placeholder-[#7D6D9E] focus:outline-none focus:border-[#A855F7]"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(['All', ...MEMORY_CATEGORIES] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`min-h-[38px] px-3 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                categoryFilter === cat
                  ? 'bg-[#A855F7] text-white'
                  : 'bg-[#120420] border border-[#A855F7]/20 text-[#C4B5FD] hover:text-white'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Memories List */}
      {filteredMemories.length === 0 ? (
        <div className="rounded-3xl border border-[#A855F7]/20 bg-[#0A0312] p-8 text-center">
          <p className="text-base font-medium text-white">
            {allMemories.length === 0
              ? `No memories saved with ${activeChar.name} yet`
              : 'No matching memories found'}
          </p>
          <p className="mt-1.5 text-sm text-[#A998C9] max-w-md mx-auto">
            {allMemories.length === 0
              ? `As you talk with ${activeChar.name}, your name, nickname, interests, favorite things, events, preferences, and emotional context are saved automatically here.`
              : 'Try clearing your search or switching the category filter.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredMemories.map((item) => {
            const isEditing = editingId === item.id;
            const dateLabel = new Date(item.createdAt).toLocaleDateString([], {
              month: 'short',
              day: 'numeric',
            });

            return (
              <article
                key={item.id}
                className="rounded-2xl border border-[#A855F7]/25 bg-[#0E041A] p-4 transition-colors hover:border-[#A855F7]/50"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#C084FC]">
                      <span className="font-semibold">{item.category}</span>
                      <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
                      <span className="text-[#9A8AB8]">
                        {item.source === 'auto' ? 'Learned from chat' : 'Added by you'}
                      </span>
                      <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
                      <span className="font-mono-num text-[#9A8AB8]">{dateLabel}</span>
                      {item.pinned && (
                        <>
                          <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
                          <span className="text-[#4ADE80] font-medium">Pinned</span>
                        </>
                      )}
                    </div>

                    {isEditing ? (
                      <div className="mt-2.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                          type="text"
                          value={editDraft}
                          maxLength={FIELD_LIMITS.MEMORY_CONTENT_MAX}
                          autoFocus
                          onChange={(e) => setEditDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleSaveEdit(item);
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          className="flex-1 min-h-[42px] rounded-xl border border-[#A855F7]/50 bg-[#050505] px-3 text-sm text-white focus:outline-none"
                        />
                        <select
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value as MemoryCategory)}
                          className="min-h-[42px] rounded-xl border border-[#A855F7]/40 bg-[#050505] px-2.5 text-xs text-[#E9D5FF] focus:outline-none"
                          aria-label="Edit memory category"
                        >
                          {MEMORY_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat} className="bg-[#0A0312]">
                              {cat}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleSaveEdit(item)}
                            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl neon-button text-white"
                            aria-label="Save memory"
                          >
                            <Check className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-[#A855F7]/30 bg-[#18052B] text-[#C4B5FD]"
                            aria-label="Cancel edit"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-2 text-sm sm:text-[15px] text-[#F5F3FF] leading-relaxed">
                        {item.content}
                      </p>
                    )}
                  </div>

                  {!isEditing && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void onUpdateMemory({
                            ...item,
                            pinned: !item.pinned,
                            updatedAt: Date.now(),
                          })
                        }
                        className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors ${
                          item.pinned
                            ? 'bg-[#18052B] text-[#A855F7]'
                            : 'text-[#9A8AB8] hover:text-white hover:bg-[#18052B]'
                        }`}
                        title={item.pinned ? 'Unpin memory' : 'Pin memory'}
                        aria-label={item.pinned ? 'Unpin memory' : 'Pin memory'}
                      >
                        {item.pinned ? <Pin className="w-4 h-4" /> : <PinOff className="w-4 h-4" />}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(item.id);
                          setEditDraft(item.content);
                          setEditCategory(item.category);
                        }}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#9A8AB8] hover:text-white hover:bg-[#18052B] transition-colors"
                        title="Edit memory"
                        aria-label="Edit memory"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => void onDeleteMemory(activeCharacterId, item.id)}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#9A8AB8] hover:text-rose-300 hover:bg-[#18052B] transition-colors"
                        title="Delete memory"
                        aria-label="Delete memory"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
