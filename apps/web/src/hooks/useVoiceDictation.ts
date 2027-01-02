'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionEvent extends Event {
  results: SpeechRecognitionResultList;
  resultIndex: number;
}

const SPEECH_RECOGNITION_ERRORS = [
  'aborted',
  'audio-capture',
  'bad-grammar',
  'language-not-supported',
  'network',
  'no-speech',
  'not-allowed',
  'phrases-not-supported',
  'service-not-allowed',
] as const;

type KnownSpeechRecognitionError = (typeof SPEECH_RECOGNITION_ERRORS)[number];

const KNOWN_SPEECH_RECOGNITION_ERROR_SET: ReadonlySet<string> = new Set(
  SPEECH_RECOGNITION_ERRORS,
);

interface SpeechRecognitionErrorEvent extends Event {
  error: KnownSpeechRecognitionError | (string & {});
  message: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

type RestartablePhase = 'idle' | 'waiting_for_prompt';

export const DICTATION_END_GRACE_MS = 5_000;
const DICTATION_RESTART_DELAY_MS = 100;

function getSpeechRecognition(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }

  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

function isKnownSpeechRecognitionError(
  error: string,
): error is KnownSpeechRecognitionError {
  return KNOWN_SPEECH_RECOGNITION_ERROR_SET.has(error);
}

function isRestartablePhase(phase: string): phase is RestartablePhase {
  return phase === 'idle' || phase === 'waiting_for_prompt';
}

interface UseVoiceDictationOptions {
  onTranscript: (text: string, isFinal: boolean) => void;

  onAutoSend?: (text: string) => void;

  getPrefix?: () => string;

  autoSend?: boolean;

  autoRestart?: boolean;

  taskPhase?: string;

  disabled?: boolean;
}

interface UseVoiceDictationReturn {
  isSupported: boolean;

  isRecording: boolean;

  toggle: () => void;

  stop: () => void;
}

export function useVoiceDictation({
  onTranscript,
  onAutoSend,
  getPrefix,
  autoSend = false,
  autoRestart = false,
  taskPhase,
  disabled = false,
}: UseVoiceDictationOptions): UseVoiceDictationReturn {
  const [isRecording, setIsRecording] = useState(false);
  const [isSupported, setIsSupported] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const endGraceTimerRef = useRef<number | null>(null);

  const voiceModeActive = useRef(false);

  const intentionalStop = useRef(false);

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const onAutoSendRef = useRef(onAutoSend);
  onAutoSendRef.current = onAutoSend;

  const getPrefixRef = useRef(getPrefix);
  getPrefixRef.current = getPrefix;

  const autoSendRef = useRef(autoSend);
  autoSendRef.current = autoSend;

  const prefixRef = useRef('');

  useEffect(() => {
    setIsSupported(!!getSpeechRecognition());
  }, []);

  const stopRecording = useCallback(() => {
    intentionalStop.current = true;

    if (endGraceTimerRef.current !== null) {
      window.clearTimeout(endGraceTimerRef.current);
      endGraceTimerRef.current = null;
    }

    if (recognitionRef.current) {
      recognitionRef.current.abort();
      recognitionRef.current = null;
    }

    setIsRecording(false);
  }, []);

  const startRecording = useCallback(() => {
    if (disabled) {
      return;
    }

    const SpeechRecognition = getSpeechRecognition();

    if (!SpeechRecognition) {
      return;
    }

    if (recognitionRef.current) {
      recognitionRef.current.abort();
      recognitionRef.current = null;
    }

    intentionalStop.current = false;
    const recognition = new SpeechRecognition();
    recognition.interimResults = true;
    recognition.continuous = autoSendRef.current;

    recognition.onstart = () => {
      prefixRef.current = getPrefixRef.current?.() ?? '';
      setIsRecording(true);
    };

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      if (endGraceTimerRef.current !== null) {
        window.clearTimeout(endGraceTimerRef.current);
        endGraceTimerRef.current = null;
      }

      let interimTranscript = '';
      let finalTranscript = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];

        if (!result?.[0]) {
          continue;
        }

        if (result.isFinal) {
          finalTranscript += result[0].transcript;
        } else {
          interimTranscript += result[0].transcript;
        }
      }

      const prefix = prefixRef.current;

      if (finalTranscript) {
        const trimmed = finalTranscript.trim();
        onTranscriptRef.current(prefix + trimmed, true);

        if (autoSendRef.current && onAutoSendRef.current && trimmed) {
          onAutoSendRef.current(trimmed);
        }
      } else if (interimTranscript) {
        onTranscriptRef.current(prefix + interimTranscript, false);
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
      if (event.error === 'aborted') {
        return;
      }

      if (isKnownSpeechRecognitionError(event.error)) {
        console.warn('[voice-dictation] SpeechRecognition error:', event.error);
      } else {
        console.warn(
          '[voice-dictation] Unknown SpeechRecognition error:',
          event.error,
        );
      }

      setIsRecording(false);
      recognitionRef.current = null;
    };

    recognition.onend = () => {
      if (!intentionalStop.current && voiceModeActive.current) {
        if (!autoSendRef.current && endGraceTimerRef.current === null) {
          endGraceTimerRef.current = window.setTimeout(() => {
            endGraceTimerRef.current = null;
            voiceModeActive.current = false;
            stopRecording();
          }, DICTATION_END_GRACE_MS);
        }

        setTimeout(() => {
          if (voiceModeActive.current && !intentionalStop.current) {
            try {
              recognition.start();
            } catch {
              setIsRecording(false);
              recognitionRef.current = null;
            }
          }
        }, DICTATION_RESTART_DELAY_MS);

        return;
      }

      setIsRecording(false);
      recognitionRef.current = null;
    };

    recognitionRef.current = recognition;

    try {
      recognition.start();
    } catch {
      setIsRecording(false);
      recognitionRef.current = null;
    }
  }, [disabled, stopRecording]);

  const toggle = useCallback(() => {
    if (isRecording) {
      voiceModeActive.current = false;
      stopRecording();
    } else {
      voiceModeActive.current = true;
      startRecording();
    }
  }, [isRecording, startRecording, stopRecording]);

  useEffect(() => {
    if (!autoRestart || !voiceModeActive.current || !taskPhase || disabled) {
      return;
    }

    const shouldRestart = isRestartablePhase(taskPhase) && !isRecording;

    if (shouldRestart) {
      const timer = setTimeout(() => {
        if (voiceModeActive.current && !isRecording) {
          startRecording();
        }
      }, 300);

      return () => clearTimeout(timer);
    }
  }, [taskPhase, autoRestart, isRecording, startRecording, disabled]);

  useEffect(() => {
    return () => {
      voiceModeActive.current = false;

      if (recognitionRef.current) {
        recognitionRef.current.abort();
        recognitionRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (disabled && isRecording) {
      stopRecording();
    }
  }, [disabled, isRecording, stopRecording]);

  return { isSupported, isRecording, toggle, stop: stopRecording };
}
