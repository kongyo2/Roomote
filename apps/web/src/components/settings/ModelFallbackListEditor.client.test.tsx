import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/models',
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}));

vi.mock('@/hooks/useUser', () => ({
  useUser: () => ({ user: { isAdmin: true } }),
}));

import type { ModelFallbackEntry } from '@roomote/types';

import { ModelFallbackListEditor } from './ModelFallbackListEditor';

const MODEL_NAMES: Record<string, string> = {
  'openrouter/test/a': 'Model A',
  'openrouter/test/b': 'Model B',
  'openrouter/test/c': 'Model C',
  'openrouter/test/d': 'Model D',
  'openrouter/test/e': 'Model E',
  'openrouter/test/f': 'Model F',
};

function fallback(
  letter: string,
  reasoningEffort: ModelFallbackEntry['reasoningEffort'] = 'medium',
): ModelFallbackEntry {
  return { modelId: `openrouter/test/${letter}`, reasoningEffort };
}

/**
 * Keeps the list like the settings page does, and disables the controls until
 * `settle` is called when `holdSaves` is set.
 */
function renderEditor(
  initialEntries: ModelFallbackEntry[],
  {
    holdSaves = false,
    optionLetters = ['a', 'b', 'c', 'd', 'e', 'f'],
  }: { holdSaves?: boolean; optionLetters?: string[] } = {},
) {
  const onChange = vi.fn();
  let settle = () => {};

  function Harness() {
    const [entries, setEntries] = useState(initialEntries);
    const [saving, setSaving] = useState(false);
    settle = () => act(() => setSaving(false));

    return (
      <ModelFallbackListEditor
        roleLabel="Coding model"
        entries={entries}
        options={optionLetters.map((letter) => {
          const id = `openrouter/test/${letter}`;
          return {
            id,
            displayName: MODEL_NAMES[id]!,
            metadata: null,
          };
        })}
        getModelName={(modelId) => MODEL_NAMES[modelId] ?? modelId}
        getModelDefaultReasoning={(modelId) =>
          modelId === 'openrouter/test/f' ? null : 'high'
        }
        defaultReasoningEffort="high"
        disabled={saving}
        onChange={(next) => {
          onChange(next);
          setEntries(next);
          if (holdSaves) setSaving(true);
        }}
      />
    );
  }

  render(<Harness />);
  return { onChange, settle: () => settle() };
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function listedOptions() {
  return screen.getAllByRole('option').map((option) => option.textContent);
}

describe('ModelFallbackListEditor', () => {
  beforeEach(() => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it('adds a model at the end with its default reasoning level', () => {
    const { onChange } = renderEditor([fallback('a')]);

    fireEvent.click(button('Add Coding model fallback'));
    expect(listedOptions()).toEqual([
      'Model B',
      'Model C',
      'Model D',
      'Model E',
      'Model F',
    ]);
    expect(
      screen.getByRole('slider', { name: 'Reasoning level' }),
    ).toHaveAttribute('data-disabled');
    fireEvent.click(screen.getByRole('option', { name: 'Model B' }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      fallback('a'),
      fallback('b', 'high'),
    ]);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(
      button('Coding model fallback 2 model and reasoning'),
    ).toHaveTextContent('Model B');
  });

  it('stores no reasoning level for a model without one', () => {
    const { onChange } = renderEditor([]);

    fireEvent.click(button('Add Coding model fallback'));
    fireEvent.click(screen.getByRole('option', { name: 'Model F' }));

    expect(onChange).toHaveBeenCalledWith([fallback('f', null)]);
  });

  it('moves entries up and down together with their reasoning level', () => {
    const { onChange } = renderEditor([
      fallback('a', 'low'),
      fallback('b', 'medium'),
      fallback('c', 'high'),
    ]);

    fireEvent.click(button('Move Coding model fallback 3 up'));
    expect(onChange).toHaveBeenLastCalledWith([
      fallback('a', 'low'),
      fallback('c', 'high'),
      fallback('b', 'medium'),
    ]);

    fireEvent.click(button('Move Coding model fallback 1 down'));
    expect(onChange).toHaveBeenLastCalledWith([
      fallback('c', 'high'),
      fallback('a', 'low'),
      fallback('b', 'medium'),
    ]);

    expect(button('Move Coding model fallback 1 up')).toBeDisabled();
    expect(button('Move Coding model fallback 1 down')).toBeEnabled();
    expect(button('Move Coding model fallback 3 up')).toBeEnabled();
    expect(button('Move Coding model fallback 3 down')).toBeDisabled();
  });

  it('removes an entry and moves the following ones up', () => {
    const { onChange } = renderEditor([
      fallback('a'),
      fallback('b'),
      fallback('c'),
    ]);

    fireEvent.click(button('Remove Coding model fallback 2'));

    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      fallback('a'),
      fallback('c'),
    ]);
  });

  it('offers a row its own model and the unused ones', () => {
    renderEditor([fallback('a'), fallback('b')], {
      optionLetters: ['a', 'b', 'c'],
    });

    fireEvent.click(button('Coding model fallback 2 model and reasoning'));

    expect(listedOptions()).toEqual(['Model B', 'Model C']);
  });

  it('replaces a model in one change and keeps the picker open', () => {
    const { onChange } = renderEditor([
      fallback('a', 'low'),
      fallback('b', 'low'),
    ]);

    fireEvent.click(button('Coding model fallback 1 model and reasoning'));
    fireEvent.click(screen.getByRole('option', { name: 'Model C' }));

    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      fallback('c', 'low'),
      fallback('b', 'low'),
    ]);
    expect(screen.getByRole('option', { name: 'Model C' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('saves the chosen reasoning level once, when the picker closes', () => {
    const { onChange } = renderEditor([
      fallback('a', 'low'),
      fallback('b', 'low'),
    ]);

    const trigger = button('Coding model fallback 2 model and reasoning');
    fireEvent.click(trigger);
    const slider = screen.getByRole('slider', { name: 'Reasoning level' });
    fireEvent.keyDown(slider, { key: 'ArrowUp' });
    fireEvent.keyDown(slider, { key: 'ArrowUp' });
    expect(trigger).toHaveTextContent('High');
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      fallback('a', 'low'),
      fallback('b', 'high'),
    ]);
  });

  it('keeps an unsaved reasoning level when the model is replaced', () => {
    const { onChange } = renderEditor([fallback('a', 'low')]);

    fireEvent.click(button('Coding model fallback 1 model and reasoning'));
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Reasoning level' }), {
      key: 'ArrowUp',
    });
    fireEvent.click(screen.getByRole('option', { name: 'Model B' }));
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledExactlyOnceWith([fallback('b', 'medium')]);
  });

  it('allows at most five entries', () => {
    renderEditor(['a', 'b', 'c', 'd', 'e'].map((letter) => fallback(letter)));
    expect(
      screen.queryByRole('button', { name: 'Add Coding model fallback' }),
    ).toBeNull();

    fireEvent.click(button('Remove Coding model fallback 5'));
    expect(button('Add Coding model fallback')).toHaveTextContent(
      'Add fallback',
    );
  });

  it('offers no further entry when every model is used', () => {
    renderEditor([fallback('a')], { optionLetters: ['a'] });

    expect(
      screen.queryByRole('button', { name: 'Add Coding model fallback' }),
    ).toBeNull();
    expect(screen.queryByText(/Enable another model/)).toBeNull();
  });

  it('explains an empty list without any model to choose', () => {
    renderEditor([], { optionLetters: [] });

    expect(
      screen.getByText('Enable another model to add a fallback.'),
    ).toBeInTheDocument();
  });

  it('shows the id of a model that is not in the catalog', () => {
    renderEditor([{ modelId: 'removed/model', reasoningEffort: null }]);

    expect(
      button('Coding model fallback 1 model and reasoning'),
    ).toHaveTextContent('removed/model');
    expect(button('Remove Coding model fallback 1')).toBeEnabled();
  });

  it('disables every control during a save and then returns the focus', () => {
    const { settle } = renderEditor(
      [fallback('a'), fallback('b'), fallback('c')],
      { holdSaves: true },
    );

    const moveUp = button('Move Coding model fallback 3 up');
    moveUp.focus();
    fireEvent.click(moveUp);
    for (const control of screen.getAllByRole('button')) {
      expect(control).toBeDisabled();
    }
    (document.activeElement as HTMLElement).blur();

    settle();
    expect(button('Move Coding model fallback 2 up')).toHaveFocus();

    // The first row cannot move further, so the opposite button takes over.
    fireEvent.click(button('Move Coding model fallback 2 up'));
    settle();
    expect(button('Move Coding model fallback 1 down')).toHaveFocus();
  });

  it('leaves the focus alone after a pointer click', () => {
    const { settle } = renderEditor([fallback('a'), fallback('b')], {
      holdSaves: true,
    });

    fireEvent.click(button('Move Coding model fallback 2 up'), { detail: 1 });
    settle();

    expect(document.body).toHaveFocus();
  });
});
