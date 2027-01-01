import {
  fastAgentHumanFollowUpEventSchema,
  isClosedSetupEvent,
  isSetupOwnedEvent,
} from './fast-agent';

const CLOSED_AT = '2026-09-09T12:00:00.000Z';
const BEFORE = '2026-09-09T11:59:59.999Z';
const AFTER = '2026-09-09T12:00:00.001Z';

const setupOwned = ['setup', 'input_response'] as const;

describe('fastAgentHumanFollowUpEventSchema', () => {
  const event = {
    type: 'human_follow_up',
    eventId: 'capability-response:1',
    currentMessageId: 'capability-response:1',
    userId: 'user-1',
    question: 'The administrator answered.',
    turnSource: 'platform_event',
    platformEventKind: 'input_response',
  };

  it('keeps the time of the administrator action', () => {
    expect(
      fastAgentHumanFollowUpEventSchema.parse({
        ...event,
        userActionAt: AFTER,
      }).userActionAt,
    ).toBe(AFTER);
  });

  it('accepts events stored without an action time', () => {
    expect(
      fastAgentHumanFollowUpEventSchema.parse(event).userActionAt,
    ).toBeUndefined();
  });
});

describe('isSetupOwnedEvent', () => {
  it.each(setupOwned)('recognizes a %s platform event', (platformEventKind) => {
    expect(
      isSetupOwnedEvent({ turnSource: 'platform_event', platformEventKind }),
    ).toBe(true);
  });

  it.each([
    ['a typed reply', {}],
    ['a typed reply in a web turn', { turnSource: 'human' }],
    [
      'a human turn that carries a setup kind',
      { turnSource: 'human', platformEventKind: 'setup' },
    ],
    ['a platform event without a kind', { turnSource: 'platform_event' }],
    ...['delegated_task', 'automation', 'scheduled_wakeup'].map(
      (platformEventKind) =>
        [
          `a ${platformEventKind} event`,
          { turnSource: 'platform_event', platformEventKind },
        ] as const,
    ),
  ] as const)('excludes %s', (_label, event) => {
    expect(isSetupOwnedEvent(event)).toBe(false);
  });
});

describe('isClosedSetupEvent', () => {
  describe.each(setupOwned)('for a %s event', (platformEventKind) => {
    const event = { turnSource: 'platform_event', platformEventKind };

    it.each([
      ['without an action time', undefined, true],
      ['with an invalid action time', 'later', true],
      ['answered before setup was left', BEFORE, true],
      ['answered at the same time', CLOSED_AT, true],
      ['answered after setup was left', AFTER, false],
      // 11:30 UTC, although its text sorts after CLOSED_AT.
      [
        'answered before, written in another time zone',
        '2026-09-09T13:30:00.000+02:00',
        true,
      ],
    ])('%s', (_label, userActionAt, expected) => {
      expect(isClosedSetupEvent({ ...event, userActionAt }, CLOSED_AT)).toBe(
        expected,
      );
      expect(isClosedSetupEvent({ ...event, userActionAt }, null)).toBe(false);
    });
  });

  it.each([
    ['a typed reply', {}],
    [
      'a delegated task result',
      { turnSource: 'platform_event', platformEventKind: 'delegated_task' },
    ],
    [
      'a scheduled wake-up',
      { turnSource: 'platform_event', platformEventKind: 'scheduled_wakeup' },
    ],
  ])('never closes %s', (_label, event) => {
    expect(isClosedSetupEvent(event, CLOSED_AT)).toBe(false);
    expect(
      isClosedSetupEvent({ ...event, userActionAt: BEFORE }, CLOSED_AT),
    ).toBe(false);
  });
});
