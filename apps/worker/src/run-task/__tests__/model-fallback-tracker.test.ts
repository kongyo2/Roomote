import type { ModelFallbackEntry } from '@roomote/types';

import { ModelFallbackTracker } from '../model-fallback-tracker';

const entry = (modelId: string): ModelFallbackEntry => ({
  modelId,
  reasoningEffort: null,
});

describe('ModelFallbackTracker', () => {
  const chain = [entry('b'), entry('c')];

  it('offers each model once until the request ends', () => {
    const tracker = new ModelFallbackTracker();

    expect(tracker.next('coding', chain, 'a')).toEqual(entry('b'));
    tracker.markFailed('coding', 'a');
    expect(tracker.next('coding', chain, 'b')).toEqual(entry('c'));
    tracker.markFailed('coding', 'b');
    expect(tracker.next('coding', chain, 'c')).toBeNull();
    expect(tracker.tried('coding', 'c')).toEqual(['a', 'b', 'c']);

    tracker.reset();
    expect(tracker.tried('coding', 'c')).toEqual(['c']);
    expect(tracker.next('coding', chain, 'c')).toEqual(entry('b'));
  });

  it('skips an unavailable model without listing it as tried', () => {
    const tracker = new ModelFallbackTracker();
    tracker.markFailed('coding', 'a');
    tracker.markUnavailable('coding', 'b');

    expect(tracker.next('coding', chain, 'a')).toEqual(entry('c'));
    expect(tracker.tried('coding', 'a')).toEqual(['a']);

    tracker.reset();
    expect(tracker.next('coding', chain, 'a')).toEqual(entry('b'));
  });

  it('tracks roles separately', () => {
    const tracker = new ModelFallbackTracker();
    tracker.markFailed('coding', 'b');

    expect(tracker.next('explore', chain, 'a')).toEqual(entry('b'));
    expect(tracker.tried('explore', 'a')).toEqual(['a']);
  });

  it('remembers failures while a switch is pending', () => {
    const tracker = new ModelFallbackTracker();
    tracker.markFailed('coding', 'a');
    tracker.beginSwitch();
    tracker.reset();
    expect(tracker.tried('coding', 'b')).toEqual(['a', 'b']);

    tracker.endSwitch();
    tracker.reset();
    expect(tracker.tried('coding', 'b')).toEqual(['b']);
  });

  it('reports an exhausted list once per model and request', () => {
    const tracker = new ModelFallbackTracker();
    expect(tracker.markExhausted('explore', 'c')).toBe(true);
    expect(tracker.markExhausted('explore', 'c')).toBe(false);
    expect(tracker.markExhausted('coding', 'c')).toBe(true);

    tracker.reset(['explore']);
    expect(tracker.markExhausted('explore', 'c')).toBe(true);
    expect(tracker.markExhausted('coding', 'c')).toBe(false);
  });

  it('ends the request only for the given roles', () => {
    const tracker = new ModelFallbackTracker();
    tracker.markFailed('coding', 'a');
    tracker.markFailed('explore', 'a');
    tracker.markUnavailable('explore', 'b');
    tracker.reset(['coding']);

    expect(tracker.tried('coding', 'b')).toEqual(['b']);
    expect(tracker.next('explore', chain, 'a')).toEqual(entry('c'));
    expect(tracker.next('explore', chain, 'c')).toBeNull();
  });
});
