import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CharacterProfile,
  ChatMessage,
  GeminiVoiceName,
  MemoryItem,
  PreferredLanguage,
  VoiceLanguage,
  WhatsAppStyleProfile,
} from './types';

export type LiveCallStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'muted'
  | 'error';

export interface StartLiveCallOptions {
  character: CharacterProfile;
  userName: string;
  voiceLanguage: VoiceLanguage;
  preferredLanguage: PreferredLanguage;
  voiceName: GeminiVoiceName;
  speechRate: number;
  history: ChatMessage[];
  memories: MemoryItem[];
  styleProfile: WhatsAppStyleProfile | null;
  matureModeEnabled?: boolean;
  sendGreeting?: boolean;
}

export interface UseGeminiLiveCallOptions {
  onTurnCommitted?: (characterId: CharacterProfile['id'], role: 'user' | 'assistant', text: string) => void;
  onFallbackNeeded?: (reason: string) => void;
  onNotify?: (msg: string) => void;
}

/**
 * Downsamples a Float32 PCM buffer from `inputRate` (e.g., 44100/48000 Hz)
 * to 16000 Hz mono signed 16-bit little-endian PCM, encoded as base64.
 */
function downsampleFloatToPcm16Base64(input: Float32Array, inputRate: number): string {
  const targetRate = 16_000;
  let int16: Int16Array;

  if (inputRate === targetRate) {
    int16 = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
  } else {
    const ratio = inputRate / targetRate;
    const outLength = Math.max(1, Math.floor(input.length / ratio));
    int16 = new Int16Array(outLength);
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < outLength) {
      const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
        accum += input[i];
        count++;
      }
      const sample = count > 0 ? accum / count : 0;
      const clamped = Math.max(-1, Math.min(1, sample));
      int16[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
  }

  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Full-duplex real-time voice call hook backed by Gemini Live API (`gemini-4-live`)
 * over a same-origin WebSocket bridge at `/api/live-call`.
 * - Input: 16kHz mono 16-bit LE PCM streamed continuously from mic (echo-cancelled)
 * - Output: 24kHz mono 16-bit LE PCM played gaplessly via Web Audio API
 * - Supports instant barge-in interruption, live transcripts, mute, speaker mute, and graceful fallback.
 */
export function useGeminiLiveCall({
  onTurnCommitted,
  onFallbackNeeded,
  onNotify,
}: UseGeminiLiveCallOptions = {}) {
  const [status, setStatus] = useState<LiveCallStatus>('idle');
  const [activeVoiceName, setActiveVoiceName] = useState<string | null>(null);
  const [isMuted, setIsMutedState] = useState(false);
  const [speakerMuted, setSpeakerMutedState] = useState(false);
  const [permissionState, setPermissionState] = useState<'prompt' | 'granted' | 'denied' | 'unsupported'>(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return 'unsupported';
    }
    return 'prompt';
  });
  const [micLevel, setMicLevel] = useState(0);
  const [aiLevel, setAiLevel] = useState(0);
  const [bands, setBands] = useState<number[]>(() => Array(12).fill(0.08));
  const [liveUserTranscript, setLiveUserTranscript] = useState('');
  const [liveAiTranscript, setLiveAiTranscript] = useState('');
  const [wasInterrupted, setWasInterrupted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Refs for callbacks and real-time audio loops (avoids stale closures)
  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const aiSpeakingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interruptedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduledSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextStartTimeRef = useRef(0);
  const energyDecayRef = useRef(0);
  const activeSessionRef = useRef(false);
  const readyReceivedRef = useRef(false);
  const activeCharIdRef = useRef<CharacterProfile['id']>('male');
  const isMutedRef = useRef(false);
  const speakerMutedRef = useRef(false);
  const speechRateRef = useRef(1.0);
  const isAiSpeakingRef = useRef(false);
  const userTranscriptAccRef = useRef('');
  const aiTranscriptAccRef = useRef('');
  const fallbackFiredRef = useRef(false);

  const callbacksRef = useRef({ onTurnCommitted, onFallbackNeeded, onNotify });
  callbacksRef.current = { onTurnCommitted, onFallbackNeeded, onNotify };

  const stopAiPlayback = useCallback(() => {
    if (aiSpeakingTimerRef.current) {
      clearTimeout(aiSpeakingTimerRef.current);
      aiSpeakingTimerRef.current = null;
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
    nextStartTimeRef.current = 0;
    energyDecayRef.current = 0;
    isAiSpeakingRef.current = false;
    setAiLevel(0);
  }, []);

  const commitPendingTurn = useCallback((role: 'user' | 'assistant') => {
    const ref = role === 'user' ? userTranscriptAccRef : aiTranscriptAccRef;
    const text = ref.current.trim();
    ref.current = '';
    if (!text) return;
    callbacksRef.current.onTurnCommitted?.(activeCharIdRef.current, role, text);
  }, []);

  const teardown = useCallback(
    (notifyClose = false) => {
      activeSessionRef.current = false;
      readyReceivedRef.current = false;

      // Save any trailing spoken turn before clearing
      commitPendingTurn('user');
      commitPendingTurn('assistant');

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (interruptedTimerRef.current) {
        clearTimeout(interruptedTimerRef.current);
        interruptedTimerRef.current = null;
      }

      stopAiPlayback();

      if (processorRef.current) {
        try {
          processorRef.current.onaudioprocess = null;
          processorRef.current.disconnect();
        } catch {
          // ignore
        }
        processorRef.current = null;
      }
      if (silentGainRef.current) {
        try {
          silentGainRef.current.disconnect();
        } catch {
          // ignore
        }
        silentGainRef.current = null;
      }
      if (sourceNodeRef.current) {
        try {
          sourceNodeRef.current.disconnect();
        } catch {
          // ignore
        }
        sourceNodeRef.current = null;
      }
      analyserRef.current = null;

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (inputCtxRef.current) {
        void inputCtxRef.current.close().catch(() => undefined);
        inputCtxRef.current = null;
      }
      if (outputCtxRef.current) {
        void outputCtxRef.current.close().catch(() => undefined);
        outputCtxRef.current = null;
      }

      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'end' }));
          }
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close(1000, 'Ended by user');
        } catch {
          // ignore
        }
      }

      isMutedRef.current = false;
      setIsMutedState(false);
      setStatus('idle');
      setMicLevel(0);
      setAiLevel(0);
      setBands(Array(12).fill(0.08));
      setLiveUserTranscript('');
      setLiveAiTranscript('');
      setWasInterrupted(false);
      setActiveVoiceName(null);
      if (notifyClose) {
        setErrorMessage(null);
      }
    },
    [commitPendingTurn, stopAiPlayback]
  );

  useEffect(() => {
    return () => {
      teardown(false);
    };
  }, [teardown]);

  const setMuted = useCallback((muted: boolean) => {
    isMutedRef.current = muted;
    setIsMutedState(muted);
    if (streamRef.current) {
      streamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = !muted;
      });
    }
    if (muted) {
      setMicLevel(0);
      setBands(Array(12).fill(0.08));
      if (activeSessionRef.current && readyReceivedRef.current) {
        setStatus('muted');
      }
    } else if (activeSessionRef.current && readyReceivedRef.current) {
      setStatus(isAiSpeakingRef.current ? 'speaking' : 'listening');
    }
  }, []);

  const setSpeakerMuted = useCallback(
    (muted: boolean) => {
      speakerMutedRef.current = muted;
      setSpeakerMutedState(muted);
      if (muted && isAiSpeakingRef.current) {
        stopAiPlayback();
        if (activeSessionRef.current && readyReceivedRef.current) {
          setStatus(isMutedRef.current ? 'muted' : 'listening');
        }
      }
    },
    [stopAiPlayback]
  );

  const interrupt = useCallback(() => {
    stopAiPlayback();
    setWasInterrupted(true);
    if (interruptedTimerRef.current) clearTimeout(interruptedTimerRef.current);
    interruptedTimerRef.current = setTimeout(() => setWasInterrupted(false), 1100);
    if (activeSessionRef.current && readyReceivedRef.current) {
      setStatus(isMutedRef.current ? 'muted' : 'listening');
    }
  }, [stopAiPlayback]);

  const schedulePcm24kChunk = useCallback((base64Data: string, sampleRate = 24_000) => {
    const outCtx = outputCtxRef.current;
    if (!outCtx || speakerMutedRef.current || !activeSessionRef.current) return;
    if (outCtx.state === 'suspended') {
      void outCtx.resume().catch(() => undefined);
    }

    const raw = decodeBase64ToBytes(base64Data);
    const usableLen = raw.length - (raw.length % 2);
    if (usableLen < 2) return;

    const sampleCount = usableLen / 2;
    const float32 = new Float32Array(sampleCount);
    const view = new DataView(raw.buffer, raw.byteOffset, usableLen);
    let sumSq = 0;
    for (let i = 0; i < sampleCount; i++) {
      const sample = view.getInt16(i * 2, true) / 32768;
      float32[i] = sample;
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / sampleCount);
    energyDecayRef.current = Math.max(energyDecayRef.current, Math.min(1, rms * 3.8));

    const audioBuffer = outCtx.createBuffer(1, sampleCount, sampleRate);
    audioBuffer.copyToChannel(float32, 0);

    const src = outCtx.createBufferSource();
    src.buffer = audioBuffer;
    const rate = Math.max(0.85, Math.min(1.25, speechRateRef.current || 1.0));
    src.playbackRate.value = rate;
    src.connect(outCtx.destination);

    const startAt = Math.max(outCtx.currentTime + 0.03, nextStartTimeRef.current);
    src.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration / rate;
    scheduledSourcesRef.current.push(src);

    isAiSpeakingRef.current = true;
    if (!isMutedRef.current) {
      setStatus('speaking');
    }

    src.onended = () => {
      scheduledSourcesRef.current = scheduledSourcesRef.current.filter((n) => n !== src);
    };

    if (aiSpeakingTimerRef.current) {
      clearTimeout(aiSpeakingTimerRef.current);
    }
    const remainingMs = Math.max(60, (nextStartTimeRef.current - outCtx.currentTime) * 1000) + 120;
    aiSpeakingTimerRef.current = setTimeout(() => {
      if (!activeSessionRef.current) return;
      isAiSpeakingRef.current = false;
      setAiLevel(0);
      setStatus(isMutedRef.current ? 'muted' : 'listening');
    }, remainingMs);
  }, []);

  const setSpeechRate = useCallback((rate: number) => {
    speechRateRef.current = rate;
  }, []);

  const startCall = useCallback(
    async (opts: StartLiveCallOptions): Promise<boolean> => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setPermissionState('unsupported');
        setErrorMessage('This browser does not support live microphone calls.');
        return false;
      }

      teardown(true);
      fallbackFiredRef.current = false;
      activeSessionRef.current = true;
      activeCharIdRef.current = opts.character.id;
      speechRateRef.current = opts.speechRate || 1.0;
      userTranscriptAccRef.current = '';
      aiTranscriptAccRef.current = '';
      setErrorMessage(null);
      setStatus('connecting');
      setLiveUserTranscript('');
      setLiveAiTranscript('');
      setWasInterrupted(false);

      // Unlock AudioContexts inside the user gesture so autoplay never blocks audio
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

      let outCtx: AudioContext | null = null;
      let inCtx: AudioContext | null = null;
      try {
        outCtx = new AudioCtx({ sampleRate: 24_000 });
        if (outCtx.state === 'suspended') {
          await outCtx.resume().catch(() => undefined);
        }
        outputCtxRef.current = outCtx;
      } catch {
        outCtx = new AudioCtx();
        outputCtxRef.current = outCtx;
      }

      // Request echo-cancelled microphone access
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        streamRef.current = stream;
        setPermissionState('granted');
      } catch {
        setPermissionState('denied');
        setErrorMessage('Microphone access is blocked. Please allow mic permission to start a call.');
        teardown(false);
        setStatus('error');
        return false;
      }

      if (!activeSessionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      // Build input capture graph (explicit downsampling guarantees 16kHz PCM on every device)
      try {
        inCtx = new AudioCtx();
        if (inCtx.state === 'suspended') {
          await inCtx.resume().catch(() => undefined);
        }
        inputCtxRef.current = inCtx;

        const source = inCtx.createMediaStreamSource(stream);
        sourceNodeRef.current = source;

        const analyser = inCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.65;
        analyserRef.current = analyser;
        source.connect(analyser);

        const processor = inCtx.createScriptProcessor(2048, 1, 1);
        processorRef.current = processor;

        // Route processor through a muted gain node so onaudioprocess fires without echoing mic to speakers
        const silentGain = inCtx.createGain();
        silentGain.gain.value = 0;
        silentGainRef.current = silentGain;

        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(inCtx.destination);

        processor.onaudioprocess = (ev: AudioProcessingEvent) => {
          if (!activeSessionRef.current || !readyReceivedRef.current || isMutedRef.current) return;
          const ws = wsRef.current;
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          const channelData = ev.inputBuffer.getChannelData(0);
          const base64Pcm = downsampleFloatToPcm16Base64(channelData, ev.inputBuffer.sampleRate);
          try {
            ws.send(JSON.stringify({ type: 'audio', data: base64Pcm }));
          } catch {
            // ignore transient send error
          }
        };

        // Visual level & waveform loop
        const timeData = new Uint8Array(analyser.fftSize);
        const freqData = new Uint8Array(analyser.frequencyBinCount);
        let lastUi = 0;
        const tick = (now: number) => {
          if (!activeSessionRef.current) return;
          energyDecayRef.current *= 0.87;
          if (now - lastUi > 55) {
            lastUi = now;
            setAiLevel(
              isAiSpeakingRef.current ? Math.min(1, Math.max(0.08, energyDecayRef.current)) : 0
            );
            if (isMutedRef.current) {
              setMicLevel(0);
            } else if (analyserRef.current) {
              analyserRef.current.getByteTimeDomainData(timeData);
              let sumSq = 0;
              for (let i = 0; i < timeData.length; i++) {
                const norm = (timeData[i] - 128) / 128;
                sumSq += norm * norm;
              }
              const rms = Math.sqrt(sumSq / timeData.length);
              setMicLevel(Math.min(1, rms * 4.2));

              analyserRef.current.getByteFrequencyData(freqData);
              const nextBands: number[] = [];
              const step = Math.max(1, Math.floor((freqData.length * 0.55) / 12));
              for (let b = 0; b < 12; b++) {
                const val = freqData[b * step + 1] / 255;
                nextBands.push(Math.max(0.08, Math.min(1, val * 1.3)));
              }
              setBands(nextBands);
            }
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch {
        setErrorMessage('Could not initialize microphone audio engine.');
        teardown(false);
        setStatus('error');
        return false;
      }

      // Open same-origin WebSocket bridge to Gemini Live API
      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProtocol}//${window.location.host}/api/live-call`;
      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        teardown(false);
        if (!fallbackFiredRef.current) {
          fallbackFiredRef.current = true;
          callbacksRef.current.onFallbackNeeded?.('Live voice connection unavailable');
        }
        return false;
      }
      wsRef.current = ws;

      const triggerFallback = (reason: string) => {
        if (fallbackFiredRef.current || !activeSessionRef.current) return;
        fallbackFiredRef.current = true;
        teardown(false);
        callbacksRef.current.onFallbackNeeded?.(reason);
      };

      const connectTimeout = setTimeout(() => {
        if (activeSessionRef.current && !readyReceivedRef.current) {
          triggerFallback('Live voice took too long to connect');
        }
      }, 10_000);

      ws.onopen = () => {
        if (!activeSessionRef.current) {
          clearTimeout(connectTimeout);
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'setup',
            character: opts.character,
            userName: opts.userName,
            voiceLanguage: opts.voiceLanguage,
            preferredLanguage: opts.preferredLanguage,
            voiceName: opts.voiceName,
            history: opts.history.slice(-14).map((m) => ({
              role: m.role,
              content: m.content,
              timestamp: m.timestamp,
            })),
            memories: opts.memories.slice(0, 60).map((m) => ({
              content: m.content,
              category: m.category,
              pinned: m.pinned,
            })),
            styleProfile: opts.styleProfile,
            matureModeEnabled: Boolean(opts.matureModeEnabled),
            sendGreeting: opts.sendGreeting !== false,
          })
        );
      };

      ws.onmessage = (event) => {
        if (!activeSessionRef.current) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = String(msg.type || '');

        if (type === 'ready') {
          clearTimeout(connectTimeout);
          readyReceivedRef.current = true;
          setActiveVoiceName(typeof msg.voiceName === 'string' ? msg.voiceName : opts.voiceName);
          setStatus(isMutedRef.current ? 'muted' : 'listening');
          return;
        }

        if (type === 'audio' && typeof msg.data === 'string') {
          schedulePcm24kChunk(msg.data, Number(msg.sampleRate) || 24_000);
          return;
        }

        if (type === 'input_transcript' && typeof msg.text === 'string') {
          if (aiTranscriptAccRef.current.trim()) {
            commitPendingTurn('assistant');
          }
          userTranscriptAccRef.current = `${userTranscriptAccRef.current} ${msg.text}`.replace(/\s+/g, ' ').trim();
          setLiveUserTranscript(userTranscriptAccRef.current);
          return;
        }

        if (type === 'output_transcript' && typeof msg.text === 'string') {
          if (userTranscriptAccRef.current.trim()) {
            commitPendingTurn('user');
          }
          aiTranscriptAccRef.current = `${aiTranscriptAccRef.current}${msg.text}`;
          setLiveAiTranscript(aiTranscriptAccRef.current.trim());
          return;
        }

        if (type === 'interrupted') {
          commitPendingTurn('assistant');
          interrupt();
          return;
        }

        if (type === 'turn_complete') {
          commitPendingTurn('user');
          commitPendingTurn('assistant');
          if (!isAiSpeakingRef.current && activeSessionRef.current) {
            setStatus(isMutedRef.current ? 'muted' : 'listening');
          }
          return;
        }

        if (type === 'error') {
          clearTimeout(connectTimeout);
          const message = String(msg.message || 'Live voice connection error.');
          if (msg.fallbackRecommended && !readyReceivedRef.current) {
            triggerFallback(message);
          } else {
            setErrorMessage(message);
            callbacksRef.current.onNotify?.(message);
          }
          return;
        }

        if (type === 'closed') {
          clearTimeout(connectTimeout);
          const shouldFallback = Boolean(msg.fallbackRecommended) && !readyReceivedRef.current;
          if (shouldFallback) {
            triggerFallback('Live voice channel unavailable');
          } else if (activeSessionRef.current) {
            teardown(false);
          }
        }
      };

      ws.onerror = () => {
        clearTimeout(connectTimeout);
        if (!readyReceivedRef.current) {
          triggerFallback('Could not connect to live voice server');
        }
      };

      ws.onclose = () => {
        clearTimeout(connectTimeout);
        if (!readyReceivedRef.current && activeSessionRef.current) {
          triggerFallback('Live voice connection closed unexpectedly');
        } else if (activeSessionRef.current) {
          teardown(false);
        }
      };

      return true;
    },
    [teardown, schedulePcm24kChunk, commitPendingTurn, interrupt]
  );

  const endCall = useCallback(() => {
    teardown(true);
  }, [teardown]);

  return {
    status,
    isActive: status !== 'idle' && status !== 'error',
    isConnecting: status === 'connecting',
    isSpeaking: status === 'speaking',
    isMuted,
    speakerMuted,
    permissionState,
    activeVoiceName,
    micLevel,
    aiLevel,
    bands,
    liveUserTranscript,
    liveAiTranscript,
    wasInterrupted,
    errorMessage,
    startCall,
    endCall,
    setMuted,
    setSpeakerMuted,
    interrupt,
    setSpeechRate,
  };
}
