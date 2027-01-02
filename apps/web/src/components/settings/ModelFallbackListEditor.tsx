'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';

import {
  ArrowDownIcon,
  ArrowUpIcon,
  BasicTooltip,
  Button,
  Plus,
  Trash2,
} from '@/components/system';
import {
  ModelReasoningPicker,
  ModelReasoningPickerTrigger,
  type ModelReasoningPickerModel,
} from '@/components/tasks/ModelReasoningPicker';
import {
  MAX_MODEL_FALLBACKS_PER_ROLE,
  type ModelFallbackEntry,
  type ReasoningEffort,
} from '@roomote/types';

type MoveDirection = 'up' | 'down';

function getPickerLabel(roleLabel: string, index: number): string {
  return `${roleLabel} fallback ${index + 1} model and reasoning`;
}

function getMoveLabel(
  roleLabel: string,
  index: number,
  direction: MoveDirection,
): string {
  return `Move ${roleLabel} fallback ${index + 1} ${direction}`;
}

function getRemoveLabel(roleLabel: string, index: number): string {
  return `Remove ${roleLabel} fallback ${index + 1}`;
}

function getAddLabel(roleLabel: string): string {
  return `Add ${roleLabel} fallback`;
}

function FallbackRow({
  roleLabel,
  index,
  isLast,
  entry,
  modelName,
  options,
  modelDefaultReasoningEffort,
  defaultReasoningEffort,
  disabled,
  onEntryChange,
  onMove,
  onRemove,
}: {
  roleLabel: string;
  index: number;
  isLast: boolean;
  entry: ModelFallbackEntry;
  modelName: string;
  options: ModelReasoningPickerModel[];
  /** Level used without a saved one, or null without reasoning support. */
  modelDefaultReasoningEffort: ReasoningEffort | null;
  defaultReasoningEffort: ReasoningEffort;
  disabled: boolean;
  onEntryChange: (entry: ModelFallbackEntry, focusLabels: string[]) => void;
  onMove: (direction: MoveDirection, event: MouseEvent) => void;
  onRemove: (event: MouseEvent) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  // Every save disables the picker, which would cut a drag of the reasoning
  // slider short. The level is therefore saved once, when the picker closes.
  // A refetch can put another model in this row, which must not get the level.
  const [draft, setDraft] = useState<ModelFallbackEntry | null>(null);
  const draftReasoningEffort =
    draft?.modelId === entry.modelId ? draft.reasoningEffort : null;
  const reasoningEffort = draftReasoningEffort ?? entry.reasoningEffort;

  const handleOpenChange = (open: boolean) => {
    setPickerOpen(open);
    if (open) return;
    setDraft(null);
    if (
      draftReasoningEffort !== null &&
      draftReasoningEffort !== entry.reasoningEffort
    ) {
      onEntryChange({ ...entry, reasoningEffort: draftReasoningEffort }, [
        getPickerLabel(roleLabel, index),
      ]);
    }
  };

  return (
    <li className="flex min-w-0 items-start gap-2">
      <span
        aria-hidden="true"
        className="w-3 shrink-0 text-xs leading-9 tabular-nums text-muted-foreground"
      >
        {index + 1}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start sm:flex-row sm:items-center sm:gap-2">
        <ModelReasoningPicker
          open={pickerOpen}
          onOpenChange={handleOpenChange}
          trigger={
            // One width for every row, so that the buttons line up.
            <ModelReasoningPickerTrigger
              label={modelName}
              reasoningEffort={
                modelDefaultReasoningEffort &&
                (reasoningEffort ?? modelDefaultReasoningEffort)
              }
              appearance="select"
              className="w-full min-w-0 max-w-80 justify-start [&>svg]:ml-auto"
              disabled={disabled}
              ariaLabel={getPickerLabel(roleLabel, index)}
            />
          }
          models={options}
          model={entry.modelId}
          onModelChange={() => {}}
          onModelSelectionChange={(selection) => {
            setDraft(null);
            onEntryChange(
              {
                modelId: selection.model,
                reasoningEffort: selection.reasoningEffort,
              },
              [getPickerLabel(roleLabel, index)],
            );
          }}
          reasoningEffort={reasoningEffort}
          defaultReasoningEffort={defaultReasoningEffort}
          onReasoningEffortChange={(effort) =>
            setDraft({ modelId: entry.modelId, reasoningEffort: effort })
          }
          drawerDescription="A model change applies immediately. The reasoning level is saved when you close this picker. Swipe down or tap outside to dismiss."
          disabled={disabled}
        />
        <div className="-ml-2 flex shrink-0 items-center sm:ml-0">
          <BasicTooltip content="Move up">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 text-muted-foreground"
              aria-label={getMoveLabel(roleLabel, index, 'up')}
              disabled={disabled || index === 0}
              onClick={(event) => onMove('up', event)}
            >
              <ArrowUpIcon />
            </Button>
          </BasicTooltip>
          <BasicTooltip content="Move down">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 text-muted-foreground"
              aria-label={getMoveLabel(roleLabel, index, 'down')}
              disabled={disabled || isLast}
              onClick={(event) => onMove('down', event)}
            >
              <ArrowDownIcon />
            </Button>
          </BasicTooltip>
          <BasicTooltip content="Remove fallback">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 text-muted-foreground"
              aria-label={getRemoveLabel(roleLabel, index)}
              disabled={disabled}
              onClick={onRemove}
            >
              <Trash2 />
            </Button>
          </BasicTooltip>
        </div>
      </div>
    </li>
  );
}

/** Edits the ordered fallbacks of one model role. Every change is complete. */
export function ModelFallbackListEditor({
  roleLabel,
  entries,
  options,
  getModelName,
  getModelDefaultReasoning,
  defaultReasoningEffort,
  disabled,
  onChange,
}: {
  roleLabel: string;
  entries: ModelFallbackEntry[];
  /** Enabled models without the role's default model. */
  options: ModelReasoningPickerModel[];
  getModelName: (modelId: string) => string;
  getModelDefaultReasoning: (modelId: string) => ReasoningEffort | null;
  defaultReasoningEffort: ReasoningEffort;
  disabled: boolean;
  onChange: (entries: ModelFallbackEntry[]) => void;
}) {
  const [addPickerOpen, setAddPickerOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusLabelsRef = useRef<string[] | null>(null);
  const wasDisabledRef = useRef(disabled);

  const usedModelIds = new Set(entries.map(({ modelId }) => modelId));
  const unusedOptions = options.filter(({ id }) => !usedModelIds.has(id));
  const canAdd =
    entries.length < MAX_MODEL_FALLBACKS_PER_ROLE && unusedOptions.length > 0;

  // Controls are disabled while a change is saved, which drops keyboard focus.
  // Return it to the control that continues the same action.
  useEffect(() => {
    const isSaveSettled = wasDisabledRef.current && !disabled;
    wasDisabledRef.current = disabled;
    const labels = focusLabelsRef.current;
    const root = rootRef.current;
    if (!isSaveSettled || !labels || !root) return;

    focusLabelsRef.current = null;
    const { activeElement, body } = document;
    if (activeElement !== body && !root.contains(activeElement)) return;
    const buttons = [...root.querySelectorAll('button:enabled')];
    const target = labels
      .map((label) =>
        buttons.find((button) => button.getAttribute('aria-label') === label),
      )
      .find((button) => button instanceof HTMLElement);
    // An open picker restores its own focus and returns it to its trigger on
    // closing.
    if (target?.getAttribute('aria-expanded') !== 'true') target?.focus();
  }, [disabled]);

  const save = (next: ModelFallbackEntry[], focusLabels: string[] | null) => {
    focusLabelsRef.current = focusLabels;
    onChange(next);
  };

  // A click without a pointer comes from the keyboard.
  const forKeyboard = (event: MouseEvent, labels: string[]) =>
    event.detail === 0 ? labels : null;

  const moveEntry = (
    index: number,
    direction: MoveDirection,
    event: MouseEvent,
  ) => {
    const target = direction === 'up' ? index - 1 : index + 1;
    const next = [...entries];
    next.splice(target, 0, ...next.splice(index, 1));
    save(
      next,
      forKeyboard(event, [
        getMoveLabel(roleLabel, target, direction),
        getMoveLabel(roleLabel, target, direction === 'up' ? 'down' : 'up'),
      ]),
    );
  };

  const removeEntry = (index: number, event: MouseEvent) => {
    save(
      entries.filter((_, entryIndex) => entryIndex !== index),
      forKeyboard(event, [
        getRemoveLabel(roleLabel, index),
        getRemoveLabel(roleLabel, index - 1),
        getAddLabel(roleLabel),
      ]),
    );
  };

  const addEntry = (modelId: string) => {
    setAddPickerOpen(false);
    save(
      [
        ...entries,
        { modelId, reasoningEffort: getModelDefaultReasoning(modelId) },
      ],
      [getAddLabel(roleLabel), getPickerLabel(roleLabel, entries.length)],
    );
  };

  return (
    <div ref={rootRef} className="space-y-2 pt-1">
      <span className="text-xs font-medium text-muted-foreground">
        Fallbacks
      </span>
      {entries.length > 0 ? (
        <ol className="space-y-2">
          {entries.map((entry, index) => (
            <FallbackRow
              // Keyed by position: another model must not close the open picker.
              key={index}
              roleLabel={roleLabel}
              index={index}
              isLast={index === entries.length - 1}
              entry={entry}
              modelName={getModelName(entry.modelId)}
              options={options.filter(
                ({ id }) => id === entry.modelId || !usedModelIds.has(id),
              )}
              modelDefaultReasoningEffort={getModelDefaultReasoning(
                entry.modelId,
              )}
              defaultReasoningEffort={defaultReasoningEffort}
              disabled={disabled}
              onEntryChange={(nextEntry, focusLabels) =>
                save(
                  entries.map((current, entryIndex) =>
                    entryIndex === index ? nextEntry : current,
                  ),
                  focusLabels,
                )
              }
              onMove={(direction, event) => moveEntry(index, direction, event)}
              onRemove={(event) => removeEntry(index, event)}
            />
          ))}
        </ol>
      ) : null}
      {canAdd ? (
        <ModelReasoningPicker
          open={addPickerOpen}
          onOpenChange={setAddPickerOpen}
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-4 flex"
              aria-label={getAddLabel(roleLabel)}
              disabled={disabled}
            >
              <Plus />
              Add fallback
            </Button>
          }
          models={unusedOptions}
          model=""
          onModelChange={addEntry}
          reasoningEffort={null}
          // The level depends on the model and can be changed once it is listed.
          supportedReasoningEfforts={[]}
          onReasoningEffortChange={() => {}}
          disabled={disabled}
        />
      ) : null}
      {!canAdd && entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Enable another model to add a fallback.
        </p>
      ) : null}
    </div>
  );
}
