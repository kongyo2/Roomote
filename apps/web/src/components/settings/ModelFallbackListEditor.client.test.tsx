import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

const mobileState = vi.hoisted(() => ({ current: false }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/models',
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => mobileState.current,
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
  let replaceEntries = (_entries: ModelFallbackEntry[]) => {};

  function Harness() {
    const [entries, setEntries] = useState(initialEntries);
    const [saving, setSaving] = useState(false);
    settle = () => act(() => setSaving(false));
    replaceEntries = (next) => act(() => setEntries(next));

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
  return {
    onChange,
    settle: () => settle(),
    /** Shows another stored list, like a refetch does. */
    replaceEntries: (next: ModelFallbackEntry[]) => replaceEntries(next),
  };
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function listedOptions() {
  return screen.getAllByRole('option').map((option) => option.textContent);
}

describe('ModelFallbackListEditor', () => {
  beforeEach(() => {
    mobileState.current = false;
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

  it('opens the add picker on its first model for the keyboard', () => {
    const { onChange } = renderEditor([fallback('a')]);

    fireEvent.click(button('Add Coding model fallback'));
    const first = screen.getByRole('option', { name: 'Model B' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const second = screen.getByRole('option', { name: 'Model C' });
    expect(second).toHaveFocus();
    fireEvent.click(second);

    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      fallback('a'),
      fallback('c', 'high'),
    ]);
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

  it('drops an unsaved reasoning level when its row shows another model', () => {
    const { onChange, replaceEntries } = renderEditor([
      fallback('b', 'low'),
      fallback('c', 'low'),
    ]);

    const trigger = button('Coding model fallback 1 model and reasoning');
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Reasoning level' }), {
      key: 'End',
    });
    expect(trigger).not.toHaveTextContent('Low');

    replaceEntries([fallback('c', 'low')]);
    expect(trigger).toHaveTextContent('Model CLow');
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('tells phone screen readers when a reasoning level is saved', () => {
    mobileState.current = true;
    renderEditor([fallback('a')]);

    fireEvent.click(button('Coding model fallback 1 model and reasoning'));

    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
      /reasoning level is saved when you close this picker/,
    );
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

  it('returns the focus after a replacement picker closes during the save', async () => {
    const { settle } = renderEditor([fallback('a')], { holdSaves: true });

    const trigger = button('Coding model fallback 1 model and reasoning');
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('option', { name: 'Model B' }));
    fireEvent.keyDown(document, { key: 'Enter' });
    // The closed picker tries to focus its trigger in a timer.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(trigger).not.toHaveFocus();

    settle();
    expect(trigger).toHaveFocus();
  });

  it('keeps the focus in a replacement picker that is still open', () => {
    const { settle } = renderEditor([fallback('a')], { holdSaves: true });

    const trigger = button('Coding model fallback 1 model and reasoning');
    fireEvent.click(trigger);
    const focusTrigger = vi.spyOn(trigger, 'focus');
    fireEvent.click(screen.getByRole('option', { name: 'Model B' }));
    settle();

    expect(focusTrigger).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeVisible();
  });

  it.each(['page', 'picker surface'])(
    'keeps the arrow keys working after a replacement drops the focus to the %s',
    (focusTarget) => {
      const { settle } = renderEditor([fallback('a')], { holdSaves: true });

      fireEvent.click(button('Coding model fallback 1 model and reasoning'));
      const option = screen.getByRole('option', { name: 'Model B' });
      option.focus();
      fireEvent.click(option);
      expect(option).toBeDisabled();
      // Browsers drop the focus of a disabled button, jsdom does not.
      option.blur();
      if (focusTarget === 'picker surface') screen.getByRole('dialog').focus();
      expect(option).not.toHaveFocus();

      settle();
      expect(option).toHaveFocus();
      fireEvent.keyDown(option, { key: 'ArrowDown' });
      expect(screen.getByRole('option', { name: 'Model C' })).toHaveFocus();
    },
  );

  it('leaves the focus alone after a pointer click', () => {
    const { settle } = renderEditor([fallback('a'), fallback('b')], {
      holdSaves: true,
    });

    fireEvent.click(button('Move Coding model fallback 2 up'), { detail: 1 });
    settle();

    expect(document.body).toHaveFocus();
  });
});
