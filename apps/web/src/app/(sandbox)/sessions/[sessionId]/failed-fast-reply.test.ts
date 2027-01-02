import {
  ACP_ENVELOPE_EVENT_TYPES,
  formatTriedModelsText,
} from '@roomote/types';

import { isActiveRetryNotice, isFailedFastReply } from './failed-fast-reply';

const TRIED = formatTriedModelsText([
  'openai-compatible/qwen3-coder-30b',
  'openrouter/z-ai/glm-5:free',
]);

const ASSISTANT_TEXT = {
  role: 'assistant',
  eventType: ACP_ENVELOPE_EVENT_TYPES.AssistantMessage,
  metadata: null,
};

describe('isFailedFastReply', () => {
  it('finds a failure that closes with the models it tried', () => {
    expect(
      isFailedFastReply(
        ASSISTANT_TEXT,
        `The provider rejected the key.\n\n${TRIED}`,
      ),
    ).toBe(true);
  });

  it('finds a failed setup turn, whose text goes on after the models', () => {
    expect(
      isFailedFastReply(
        { ...ASSISTANT_TEXT, metadata: { setupTurnFailed: true } },
        `It failed.\n\n${TRIED}\n\nCheck the provider.`,
      ),
    ).toBe(true);
  });

  it.each([
    ['a normal reply', 'The job is fixed.'],
    ['a single model', 'It failed.\n\nModels tried: a/b.'],
    ['the sentence in the middle', `It said:\n\n${TRIED}\n\nI fixed it.`],
    ['the sentence inside a paragraph', `It said: ${TRIED}`],
    ['an open code fence', `Log:\n\n\`\`\`\nerror\n\n${TRIED}`],
  ])('ignores %s', (_name, text) => {
    expect(isFailedFastReply(ASSISTANT_TEXT, text)).toBe(false);
  });

  it('ignores a user message and other events', () => {
    const text = `Why?\n\n${TRIED}`;
    expect(isFailedFastReply({ ...ASSISTANT_TEXT, role: 'user' }, text)).toBe(
      false,
    );
    expect(
      isFailedFastReply(
        { ...ASSISTANT_TEXT, eventType: ACP_ENVELOPE_EVENT_TYPES.ToolResult },
        text,
      ),
    ).toBe(false);
  });
});

describe('isActiveRetryNotice', () => {
  const notice = {
    ...ASSISTANT_TEXT,
    metadata: { inferenceRetryNotice: true, inferenceRetryActive: true },
  };

  it('finds a notice that still waits for the provider', () => {
    expect(isActiveRetryNotice(notice)).toBe(true);
  });

  it('ignores the reply that replaced the notice', () => {
    expect(
      isActiveRetryNotice({
        ...notice,
        metadata: { inferenceRetryNotice: true, inferenceRetryActive: false },
      }),
    ).toBe(false);
  });

  it('ignores a normal reply and a user message', () => {
    expect(isActiveRetryNotice(ASSISTANT_TEXT)).toBe(false);
    expect(isActiveRetryNotice({ ...notice, role: 'user' })).toBe(false);
  });
});
