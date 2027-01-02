const VOICE_SPEECH_CHUNK_CHARS = 1_200;

export function toSpeakableText(markdown: string): string {
  let text = markdown;

  text = text.replace(/```[\s\S]*?(?:```|$)/g, ' Code block omitted. ');

  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  text = text.replace(/https?:\/\/\S+/g, 'a link');

  text = text.replace(/`([^`]+)`/g, '$1');

  text = text.replace(/^\s*\|?[-:| ]+\|[-:| ]*$/gm, '');
  text = text.replace(/\s*\|\s*/g, ', ');

  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*[-*+]\s+/gm, '');
  text = text.replace(/^\s*\d+\.\s+/gm, '');
  text = text.replace(/(\*\*|__|~~)/g, '');

  text = text.replace(/[ \t]+/g, ' ');
  text = text.replace(/\n{2,}/g, '\n');

  return text.trim();
}

export function stripVoiceAnnotations(text: string): string {
  return (
    text
      .replace(/\[[a-z][a-z\s'-]{0,40}\]/gi, '')
      .replace(/\[[a-z][a-z\s'-]{0,40}$/i, '')
      .replace(/^[a-z][a-z\s'-]{0,40}\]/i, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

export function splitSpeakableSentences(text: string): string[] {
  const sentences: string[] = [];
  for (const line of text.split('\n')) {
    let remaining = line.trim();
    while (remaining) {
      const end = findFirstSentenceEnd(remaining);
      if (end === -1) {
        sentences.push(remaining);
        break;
      }
      const sentence = remaining.slice(0, end).trim();
      if (sentence) sentences.push(sentence);
      remaining = remaining.slice(end).trim();
    }
  }
  return sentences;
}

function findFirstSentenceEnd(text: string): number {
  for (let i = 0; i < text.length - 1; i++) {
    const char = text[i];
    if (
      (char === '.' || char === '!' || char === '?') &&
      /\s/.test(text[i + 1] ?? '')
    ) {
      return i + 1;
    }
  }
  return -1;
}

export function chunkSpeakableText(
  text: string,
  maxChars = VOICE_SPEECH_CHUNK_CHARS,
): string[] {
  const trimmed = text.trim();

  if (!trimmed) {
    return [];
  }

  const chunks: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxChars) {
    const window = remaining.slice(0, maxChars);
    const newlineBreak = window.lastIndexOf('\n');
    const sentenceBreak = findLastSentenceEnd(window);
    const spaceBreak = window.lastIndexOf(' ');
    const breakAt =
      newlineBreak > 0
        ? newlineBreak
        : sentenceBreak > 0
          ? sentenceBreak
          : spaceBreak;
    const splitAt = breakAt > 0 ? breakAt + 1 : maxChars;
    const chunk = remaining.slice(0, splitAt).trim();

    if (chunk) {
      chunks.push(chunk);
    }

    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) {
    chunks.push(remaining);
  }

  return chunks;
}

function findLastSentenceEnd(window: string): number {
  for (let i = window.length - 2; i >= 0; i--) {
    const char = window[i];

    if (
      (char === '.' || char === '!' || char === '?') &&
      window[i + 1] === ' '
    ) {
      return i + 1;
    }
  }

  return -1;
}
