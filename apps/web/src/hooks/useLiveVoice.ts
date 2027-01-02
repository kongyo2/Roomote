'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useTRPCClient } from '@/trpc/client';
import { playVoiceCue } from '@/lib/voice-cues';
import { useVoiceConsent } from '@/components/layout/VoiceConsentProvider';
import {
  chunkSpeakableText,
  stripVoiceAnnotations,
  toSpeakableText,
} from '@/lib/voice-speech';

const DELEGATION_TRANSCRIPT_SETTLE_MS = 250;
const UTTERANCE_SILENCE_FLUSH_MS = 1_500;
const UNSPOKEN_DELEGATION_EXPIRY_MS = 3_000;
const SPOKEN_TURN_SETTLE_MS = 1_200;
const SESSION_START_TIMEOUT_MS = 15_000;
const PEER_DISCONNECT_GRACE_MS = 3_000;
const INPUT_LEVEL_SAMPLE_MS = 100;

export type LiveVoiceStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'error';

interface UseLiveVoiceOptions {
  onUtterance: (text: string, delegationId: string | null) => void;
  onSpokenTurn?: (text: string) => void;
  onHeardTurn?: (text: string) => void;
  onSpokenTurnDelta?: (text: string) => void;
  onHeardTurnDelta?: (text: string) => void;
  disabled?: boolean;
}

interface UseLiveVoiceReturn {
  active: boolean;
  status: LiveVoiceStatus;
  start: () => Promise<void>;
  stop: (options?: { silent?: boolean }) => void;
  speak: (markdown: string, delegationId: string | null) => void;
  micMuted: boolean;
  setMicMuted: (muted: boolean) => void;
  outputMuted: boolean;
  setOutputMuted: (muted: boolean) => void;
  startedAt: number | null;
  inputLevel: number;
  deliveringUtterances: number;
}

type LiveServerEvent = {
  type?: string;
  delta?: string;
  offset_ms?: number;
  start_ms?: number;
  end_ms?: number;
  delegation?: { id?: string; target?: string };
  error?: { message?: string };
};

interface PendingDelegation {
  id: string;
  offsetMs: number | undefined;
  expiryTimer: number | null;
}

async function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return;

  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      peer.removeEventListener('icegatheringstatechange', handleState);
      reject(new Error('Timed out while preparing the voice connection'));
    }, 10_000);
    const handleState = () => {
      if (peer.iceGatheringState !== 'complete') return;
      window.clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', handleState);
      resolve();
    };

    peer.addEventListener('icegatheringstatechange', handleState);
    handleState();
  });
}

export function useLiveVoice({
  onUtterance,
  onSpokenTurn,
  onHeardTurn,
  onSpokenTurnDelta,
  onHeardTurnDelta,
  disabled = false,
}: UseLiveVoiceOptions): UseLiveVoiceReturn {
  const trpcClient = useTRPCClient();
  const requestVoiceConsent = useVoiceConsent();
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState<LiveVoiceStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [micMuted, setMicMutedState] = useState(false);
  const [outputMuted, setOutputMutedState] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [inputLevel, setInputLevel] = useState(0);
  const [deliveringUtterances, setDeliveringUtterances] = useState(0);
  const onSpokenTurnRef = useRef(onSpokenTurn);
  onSpokenTurnRef.current = onSpokenTurn;
  const onHeardTurnRef = useRef(onHeardTurn);
  onHeardTurnRef.current = onHeardTurn;
  const onSpokenTurnDeltaRef = useRef(onSpokenTurnDelta);
  onSpokenTurnDeltaRef.current = onSpokenTurnDelta;
  const onHeardTurnDeltaRef = useRef(onHeardTurnDelta);
  onHeardTurnDeltaRef.current = onHeardTurnDelta;
  const outputTranscriptRef = useRef('');
  const outputSettleTimerRef = useRef<number | null>(null);
  const peerDisconnectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (error) toast.error(error);
  }, [error]);

  const peerRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const outputAudioRef = useRef<HTMLAudioElement | null>(null);
  const inputAudioContextRef = useRef<AudioContext | null>(null);
  const inputLevelFrameRef = useRef<number | null>(null);
  const lastInputLevelSampleRef = useRef(0);

  const stopInputLevelMeter = useCallback(() => {
    if (inputLevelFrameRef.current !== null) {
      window.cancelAnimationFrame(inputLevelFrameRef.current);
      inputLevelFrameRef.current = null;
    }
    const context = inputAudioContextRef.current;
    inputAudioContextRef.current = null;
    if (context) void context.close();
    setInputLevel(0);
  }, []);

  const startInputLevelMeter = useCallback(
    (stream: MediaStream) => {
      stopInputLevelMeter();
      if (!window.AudioContext) return;

      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.frequencyBinCount);
      inputAudioContextRef.current = context;

      const measure = (now: number) => {
        if (now - lastInputLevelSampleRef.current >= INPUT_LEVEL_SAMPLE_MS) {
          lastInputLevelSampleRef.current = now;
          analyser.getByteTimeDomainData(samples);
          let sumSquares = 0;
          for (const sample of samples) {
            const normalized = (sample - 128) / 128;
            sumSquares += normalized * normalized;
          }
          setInputLevel(
            Math.min(1, Math.sqrt(sumSquares / samples.length) * 4),
          );
        }
        inputLevelFrameRef.current = window.requestAnimationFrame(measure);
      };
      inputLevelFrameRef.current = window.requestAnimationFrame(measure);
    },
    [stopInputLevelMeter],
  );
  const activeRef = useRef(false);
  const connectingRef = useRef(false);
  const startGenerationRef = useRef(0);
  const onUtteranceRef = useRef(onUtterance);
  onUtteranceRef.current = onUtterance;

  const inputTranscriptRef = useRef('');
  const pendingDelegationsRef = useRef<PendingDelegation[]>([]);
  const delegationTimerRef = useRef<number | null>(null);
  const silenceTimerRef = useRef<number | null>(null);
  const speakingTimerRef = useRef<number | null>(null);
  const deliveryChainRef = useRef<Promise<void>>(Promise.resolve());

  const deliverUtterance = useCallback(
    (rawUtterance: string, delegationId: string | null) => {
      const utterance = stripVoiceAnnotations(rawUtterance);
      if (!utterance) return;
      const generation = startGenerationRef.current;
      setDeliveringUtterances((count) => count + 1);
      deliveryChainRef.current = deliveryChainRef.current
        .then(async () => {
          let text = utterance;
          try {
            const cleaned = await trpcClient.voice.cleanTranscript.mutate({
              text: utterance,
            });
            if (cleaned.text.trim()) text = cleaned.text.trim();
          } catch {
            // The raw transcript still carries the request.
          }
          if (startGenerationRef.current !== generation) return;
          onUtteranceRef.current(text, delegationId);
        })
        .finally(() => {
          setDeliveringUtterances((count) => Math.max(0, count - 1));
        });
    },
    [trpcClient],
  );

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const clearPeerDisconnectTimer = useCallback(() => {
    if (peerDisconnectTimerRef.current !== null) {
      window.clearTimeout(peerDisconnectTimerRef.current);
      peerDisconnectTimerRef.current = null;
    }
  }, []);

  const flushSpokenTurn = useCallback(() => {
    if (outputSettleTimerRef.current !== null) {
      window.clearTimeout(outputSettleTimerRef.current);
      outputSettleTimerRef.current = null;
    }
    const spoken = stripVoiceAnnotations(outputTranscriptRef.current);
    outputTranscriptRef.current = '';
    if (spoken) onSpokenTurnRef.current?.(spoken);
  }, []);

  const flushDelegation = useCallback(() => {
    delegationTimerRef.current = null;
    const delegation = pendingDelegationsRef.current[0];
    const utterance = inputTranscriptRef.current.trim();

    if (!delegation || !utterance) return;

    pendingDelegationsRef.current.shift();
    inputTranscriptRef.current = '';
    clearSilenceTimer();
    deliverUtterance(utterance, delegation.id);
  }, [clearSilenceTimer, deliverUtterance]);

  const removePendingDelegation = useCallback(
    (delegation: PendingDelegation) => {
      if (delegation.expiryTimer !== null) {
        window.clearTimeout(delegation.expiryTimer);
        delegation.expiryTimer = null;
      }
      pendingDelegationsRef.current = pendingDelegationsRef.current.filter(
        (pending) => pending !== delegation,
      );
    },
    [],
  );

  const settleEarlyDelegations = useCallback(
    (speechStartMs: number | undefined) => {
      for (const delegation of [...pendingDelegationsRef.current]) {
        if (delegation.expiryTimer === null) continue;
        const madeBeforeSpeech =
          speechStartMs !== undefined &&
          delegation.offsetMs !== undefined &&
          delegation.offsetMs <= speechStartMs;
        if (madeBeforeSpeech) {
          console.info(
            `[voice] Ignoring delegation ${delegation.id}: made before this speech started`,
          );
          removePendingDelegation(delegation);
        } else {
          window.clearTimeout(delegation.expiryTimer);
          delegation.expiryTimer = null;
        }
      }
    },
    [removePendingDelegation],
  );

  const scheduleDelegationFlush = useCallback(() => {
    if (delegationTimerRef.current !== null) {
      window.clearTimeout(delegationTimerRef.current);
    }
    delegationTimerRef.current = window.setTimeout(
      flushDelegation,
      DELEGATION_TRANSCRIPT_SETTLE_MS,
    );
  }, [flushDelegation]);

  const scheduleSilenceFlush = useCallback(() => {
    clearSilenceTimer();
    silenceTimerRef.current = window.setTimeout(() => {
      silenceTimerRef.current = null;
      const utterance = stripVoiceAnnotations(inputTranscriptRef.current);
      if (pendingDelegationsRef.current.length > 0) return;
      inputTranscriptRef.current = '';
      if (utterance) onHeardTurnRef.current?.(utterance);
    }, UTTERANCE_SILENCE_FLUSH_MS);
  }, [clearSilenceTimer]);

  const handleServerEvent = useCallback(
    (raw: string) => {
      let event: LiveServerEvent;
      try {
        event = JSON.parse(raw) as LiveServerEvent;
      } catch {
        return;
      }

      switch (event.type) {
        case 'session.input_transcript.delta':
          if (event.delta) {
            if (outputTranscriptRef.current) flushSpokenTurn();
            const speechStarting = !inputTranscriptRef.current.trim();
            inputTranscriptRef.current += event.delta;
            if (speechStarting) settleEarlyDelegations(event.start_ms);
            onHeardTurnDeltaRef.current?.(
              stripVoiceAnnotations(inputTranscriptRef.current),
            );
            setStatus('listening');
            if (pendingDelegationsRef.current.length > 0) {
              scheduleDelegationFlush();
            } else {
              scheduleSilenceFlush();
            }
          }
          break;
        case 'session.output_transcript.delta':
          setStatus('speaking');
          if (event.delta) {
            outputTranscriptRef.current += event.delta;
            onSpokenTurnDeltaRef.current?.(
              stripVoiceAnnotations(outputTranscriptRef.current),
            );
          }
          if (speakingTimerRef.current !== null) {
            window.clearTimeout(speakingTimerRef.current);
          }
          speakingTimerRef.current = window.setTimeout(() => {
            if (activeRef.current) setStatus('listening');
          }, 800);
          if (outputSettleTimerRef.current !== null) {
            window.clearTimeout(outputSettleTimerRef.current);
          }
          outputSettleTimerRef.current = window.setTimeout(
            flushSpokenTurn,
            SPOKEN_TURN_SETTLE_MS,
          );
          break;
        case 'session.delegation.created':
          if (event.delegation?.target === 'client' && event.delegation.id) {
            const delegation: PendingDelegation = {
              id: event.delegation.id,
              offsetMs: event.offset_ms,
              expiryTimer: null,
            };
            if (!inputTranscriptRef.current.trim()) {
              delegation.expiryTimer = window.setTimeout(() => {
                delegation.expiryTimer = null;
                removePendingDelegation(delegation);
              }, UNSPOKEN_DELEGATION_EXPIRY_MS);
            }
            pendingDelegationsRef.current.push(delegation);
            scheduleDelegationFlush();
          }
          break;
        case 'error':
          console.error('[voice] GPT-Live reported an error', event);
          setError(event.error?.message ?? 'Voice conversation error');
          setStatus('error');
          break;
        default:
          break;
      }
    },
    [
      flushSpokenTurn,
      removePendingDelegation,
      scheduleDelegationFlush,
      scheduleSilenceFlush,
      settleEarlyDelegations,
    ],
  );

  const release = useCallback(
    (
      peer: RTCPeerConnection | null,
      channel: RTCDataChannel | null,
      mic: MediaStream | null,
      audio: HTMLAudioElement | null,
    ) => {
      mic?.getTracks().forEach((track) => track.stop());
      channel?.close();
      peer?.close();
      if (audio) {
        audio.pause();
        audio.srcObject = null;
      }
    },
    [],
  );

  const stop = useCallback(
    (options?: { silent?: boolean }) => {
      const wasActive = activeRef.current;
      startGenerationRef.current += 1;
      connectingRef.current = false;
      activeRef.current = false;
      clearPeerDisconnectTimer();
      stopInputLevelMeter();

      if (delegationTimerRef.current !== null) {
        window.clearTimeout(delegationTimerRef.current);
        delegationTimerRef.current = null;
      }
      clearSilenceTimer();
      flushSpokenTurn();
      if (speakingTimerRef.current !== null) {
        window.clearTimeout(speakingTimerRef.current);
        speakingTimerRef.current = null;
      }

      const peer = peerRef.current;
      const channel = dataChannelRef.current;
      const mic = micStreamRef.current;
      const audio = outputAudioRef.current;
      peerRef.current = null;
      dataChannelRef.current = null;
      micStreamRef.current = null;
      outputAudioRef.current = null;

      if (channel?.readyState === 'open') {
        channel.send(JSON.stringify({ type: 'session.close' }));
      }
      release(peer, channel, mic, audio);

      inputTranscriptRef.current = '';
      for (const delegation of pendingDelegationsRef.current) {
        if (delegation.expiryTimer !== null) {
          window.clearTimeout(delegation.expiryTimer);
        }
      }
      pendingDelegationsRef.current = [];
      setActive(false);
      setStatus('idle');
      setStartedAt(null);
      setMicMutedState(false);
      setOutputMutedState(false);
      if (wasActive && !options?.silent) playVoiceCue('stop');
    },
    [
      clearPeerDisconnectTimer,
      clearSilenceTimer,
      flushSpokenTurn,
      release,
      stopInputLevelMeter,
    ],
  );

  useEffect(() => {
    if (status === 'error' && (activeRef.current || connectingRef.current)) {
      stop();
    }
  }, [status, stop]);

  const start = useCallback(async () => {
    if (activeRef.current || connectingRef.current || disabled) return;

    if (!(await requestVoiceConsent())) return;
    if (activeRef.current || connectingRef.current || disabled) return;

    const generation = ++startGenerationRef.current;
    const isStale = () => startGenerationRef.current !== generation;
    connectingRef.current = true;
    setError(null);
    setStatus('connecting');

    let mic: MediaStream | null = null;
    let peer: RTCPeerConnection | null = null;
    let channel: RTCDataChannel | null = null;
    let audio: HTMLAudioElement | null = null;

    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (isStale()) {
        release(peer, channel, mic, audio);
        return;
      }
      micStreamRef.current = mic;
      startInputLevelMeter(mic);

      peer = new RTCPeerConnection();
      audio = new Audio();
      audio.autoplay = true;
      peerRef.current = peer;
      outputAudioRef.current = audio;
      peer.addEventListener('track', (event) => {
        if (!audio) return;
        audio.srcObject = new MediaStream([event.track]);
        void audio.play().catch(() => {
          setError('Select play in your browser to hear the conversation');
        });
      });

      const [audioTrack] = mic.getAudioTracks();
      if (!audioTrack) throw new Error('No microphone available');
      peer.addTrack(audioTrack, mic);

      channel = peer.createDataChannel('oai-events');
      dataChannelRef.current = channel;
      channel.addEventListener('message', (event) =>
        handleServerEvent(String(event.data)),
      );
      channel.addEventListener('message', (event) => {
        try {
          const message = JSON.parse(String(event.data)) as LiveServerEvent;
          if (
            message.type === 'session.closed' &&
            startGenerationRef.current === generation
          ) {
            console.info('[voice] GPT-Live closed the session', message);
            stop();
          }
        } catch {
          // Malformed messages are ignored by the main event handler too.
        }
      });
      channel.addEventListener('close', () => {
        if (startGenerationRef.current === generation) {
          console.info('[voice] Data channel closed by the peer');
          stop();
        }
      });
      peer.addEventListener('connectionstatechange', () => {
        const connectionState = peer?.connectionState;
        console.info(`[voice] Peer connection ${connectionState}`);
        if (isStale()) return;

        if (connectionState === 'disconnected') {
          clearPeerDisconnectTimer();
          peerDisconnectTimerRef.current = window.setTimeout(() => {
            peerDisconnectTimerRef.current = null;
            if (!isStale() && peer?.connectionState === 'disconnected') stop();
          }, PEER_DISCONNECT_GRACE_MS);
          return;
        }

        clearPeerDisconnectTimer();
        if (connectionState === 'failed' || connectionState === 'closed') {
          stop();
        }
      });

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await waitForIceGathering(peer);
      if (isStale()) {
        release(peer, channel, mic, audio);
        return;
      }

      const sdp = peer.localDescription?.sdp;
      if (!sdp) throw new Error('Missing voice connection offer');
      const result = await trpcClient.voice.createLiveSession.mutate({ sdp });
      if (isStale()) {
        release(peer, channel, mic, audio);
        return;
      }

      const started = new Promise<void>((resolveStarted, rejectStarted) => {
        const handleStarted = (event: MessageEvent) => {
          try {
            const message = JSON.parse(String(event.data)) as LiveServerEvent;
            if (message.type !== 'session.started') return;
            window.clearTimeout(timeout);
            channel?.removeEventListener('message', handleStarted);
            resolveStarted();
          } catch {
            // Other data-channel messages are handled by handleServerEvent.
          }
        };
        const timeout = window.setTimeout(() => {
          channel?.removeEventListener('message', handleStarted);
          rejectStarted(new Error('Voice session did not start'));
        }, SESSION_START_TIMEOUT_MS);
        channel?.addEventListener('message', handleStarted);
      });
      await Promise.all([
        peer.setRemoteDescription({ type: 'answer', sdp: result.sdp }),
        started,
      ]);
      if (isStale()) {
        release(peer, channel, mic, audio);
        return;
      }

      peerRef.current = peer;
      dataChannelRef.current = channel;
      micStreamRef.current = mic;
      outputAudioRef.current = audio;
      connectingRef.current = false;
      activeRef.current = true;
      setActive(true);
      setStatus('listening');
      setStartedAt(Date.now());
      playVoiceCue('start');
    } catch (caught) {
      console.error('[voice] Could not start the voice conversation', caught);
      release(peer, channel, mic, audio);
      stopInputLevelMeter();
      if (isStale()) return;
      if (peerRef.current === peer) peerRef.current = null;
      if (dataChannelRef.current === channel) dataChannelRef.current = null;
      if (micStreamRef.current === mic) micStreamRef.current = null;
      if (outputAudioRef.current === audio) outputAudioRef.current = null;
      connectingRef.current = false;
      setActive(false);
      setStatus('error');
      setError(
        caught instanceof Error && caught.name === 'NotAllowedError'
          ? 'Microphone access was denied'
          : 'Could not start the voice conversation',
      );
    }
  }, [
    clearPeerDisconnectTimer,
    disabled,
    handleServerEvent,
    release,
    requestVoiceConsent,
    startInputLevelMeter,
    stopInputLevelMeter,
    stop,
    trpcClient,
  ]);

  const speak = useCallback((markdown: string, delegationId: string | null) => {
    const channel = dataChannelRef.current;
    if (!activeRef.current || channel?.readyState !== 'open') return;

    const chunks = chunkSpeakableText(toSpeakableText(markdown));
    for (const content of chunks) {
      channel.send(
        JSON.stringify({
          type: 'session.commentary.append',
          event_id: crypto.randomUUID(),
          delegation_id: delegationId,
          content,
        }),
      );
    }
  }, []);

  const setMicMuted = useCallback((muted: boolean) => {
    setMicMutedState(muted);
    micStreamRef.current
      ?.getAudioTracks()
      .forEach((track) => (track.enabled = !muted));
  }, []);

  const setOutputMuted = useCallback((muted: boolean) => {
    setOutputMutedState(muted);
    if (outputAudioRef.current) outputAudioRef.current.muted = muted;
  }, []);

  useEffect(() => () => stop(), [stop]);

  return {
    active,
    status,
    start,
    stop,
    speak,
    micMuted,
    setMicMuted,
    outputMuted,
    setOutputMuted,
    startedAt,
    inputLevel,
    deliveringUtterances,
  };
}
