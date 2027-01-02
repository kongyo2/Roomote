'use client';

import {
  type ChangeEvent,
  type ChangeEventHandler,
  type ClipboardEventHandler,
  type ComponentProps,
  type FormEvent,
  type FormEventHandler,
  type HTMLAttributes,
  type KeyboardEventHandler,
  type RefObject,
  Children,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ChatStatus, FileUIPart, SourceDocumentUIPart } from 'ai';
import {
  AtSignIcon,
  CornerDownLeftIcon,
  FileIcon,
  Loader2Icon,
  PlusIcon,
  SquareIcon,
  SquareSlashIcon,
  XIcon,
} from '@/components/system';

import { generateClientUuid } from '@/lib/client-uuid';
import { cn } from '@/lib/utils';
import { useIsMobile } from '@/hooks/useIsMobile';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
  BasicTooltip,
} from '@/components/system';

interface AttachmentsContext {
  files: (FileUIPart & { id: string })[];
  add: (files: File[] | FileList) => void;
  remove: (id: string) => void;
  clear: () => void;
  openFileDialog: () => void;
  fileInputRef: RefObject<HTMLInputElement | null>;
}

interface TextInputContext {
  value: string;
  setInput: (v: string) => void;
  clear: () => void;
}

interface PromptInputControllerProps {
  textInput: TextInputContext;
  attachments: AttachmentsContext;
  __registerFileInput: (
    ref: RefObject<HTMLInputElement | null>,
    open: () => void,
  ) => void;
}

const PromptInputController = createContext<PromptInputControllerProps | null>(
  null,
);
const ProviderAttachmentsContext = createContext<AttachmentsContext | null>(
  null,
);

const useOptionalPromptInputController = () =>
  useContext(PromptInputController);

const useOptionalProviderAttachments = () =>
  useContext(ProviderAttachmentsContext);

const LocalAttachmentsContext = createContext<AttachmentsContext | null>(null);

export const usePromptInputAttachments = () => {
  const provider = useOptionalProviderAttachments();
  const local = useContext(LocalAttachmentsContext);
  const context = local ?? provider;

  if (!context) {
    throw new Error(
      'usePromptInputAttachments must be used within a PromptInput or PromptInputProvider',
    );
  }

  return context;
};

interface ReferencedSourcesContext {
  sources: (SourceDocumentUIPart & { id: string })[];
  add: (sources: SourceDocumentUIPart[] | SourceDocumentUIPart) => void;
  remove: (id: string) => void;
  clear: () => void;
}

const LocalReferencedSourcesContext =
  createContext<ReferencedSourcesContext | null>(null);

function getPastedFiles(items: DataTransferItemList | undefined): File[] {
  if (!items) {
    return [];
  }

  const pastedFiles: File[] = [];

  for (const item of items) {
    if (item.kind !== 'file') {
      continue;
    }

    const file = item.getAsFile();

    if (file) {
      pastedFiles.push(file);
    }
  }

  return pastedFiles;
}

function clipboardContainsTabularText(
  clipboardData: DataTransfer | null | undefined,
): boolean {
  if (!clipboardData) {
    return false;
  }

  const tabSeparatedText = clipboardData
    .getData('text/tab-separated-values')
    .trim();

  if (tabSeparatedText.length > 0) {
    return true;
  }

  const csvText = clipboardData.getData('text/csv').trim();

  if (csvText.length > 0) {
    return true;
  }

  const html = clipboardData.getData('text/html');

  if (
    /<table[\s>]/i.test(html) ||
    (/<tr[\s>]/i.test(html) && /<td[\s>]/i.test(html))
  ) {
    return true;
  }

  const plainText = clipboardData.getData('text/plain');

  return /\t/.test(plainText) && /\r?\n/.test(plainText);
}

type PromptInputActionAddAttachmentsProps = ComponentProps<
  typeof DropdownMenuItem
> & {
  label?: string;
};

export const PromptInputActionAddAttachments = ({
  label = 'Files',
  ...props
}: PromptInputActionAddAttachmentsProps) => {
  const attachments = usePromptInputAttachments();

  return (
    <DropdownMenuItem
      {...props}
      onSelect={() => {
        attachments.openFileDialog();
      }}
    >
      <FileIcon className="mr-2 size-4" /> {label}
    </DropdownMenuItem>
  );
};

type PromptInputActionAddContextProps = ComponentProps<
  typeof DropdownMenuItem
> & {
  label?: string;
};

export const PromptInputActionAddContext = ({
  label = 'Context',
  ...props
}: PromptInputActionAddContextProps) => {
  return (
    <DropdownMenuItem {...props}>
      <AtSignIcon className="mr-2 size-4" /> {label}
    </DropdownMenuItem>
  );
};

type PromptInputActionAddCommandProps = ComponentProps<
  typeof DropdownMenuItem
> & {
  label?: string;
};

export const PromptInputActionAddCommand = ({
  label = 'Commands',
  ...props
}: PromptInputActionAddCommandProps) => {
  return (
    <DropdownMenuItem {...props}>
      <SquareSlashIcon className="mr-2 size-4" /> {label}
    </DropdownMenuItem>
  );
};

export interface PromptInputMessage {
  text: string;
  files: FileUIPart[];
}

type PromptInputProps = Omit<ComponentProps<'form'>, 'onSubmit' | 'onError'> & {
  accept?: string;
  multiple?: boolean;
  globalDrop?: boolean;
  syncHiddenInput?: boolean;
  maxFiles?: number;
  maxFileSize?: number;
  onError?: (err: {
    code: 'max_files' | 'max_file_size' | 'accept';
    message: string;
  }) => void;
  onSubmit: (
    message: PromptInputMessage,
    event: FormEvent<HTMLFormElement>,
  ) => boolean | void | Promise<boolean | void>;
  clearOnSubmit?: boolean;
  keepFocusOnSubmit?: boolean;
};

export const PromptInput = ({
  autoComplete: formAutoComplete,
  className,
  accept,
  multiple,
  globalDrop,
  id: formId,
  syncHiddenInput,
  maxFiles,
  maxFileSize,
  method: formMethod,
  name: formName,
  onError,
  onSubmit,
  clearOnSubmit = true,
  keepFocusOnSubmit = false,
  children,
  ...props
}: PromptInputProps) => {
  const promptInputId = useId().replace(/:/g, '');
  const generatedFormId = `prompt-input-form-${promptInputId}`;
  const controller = useOptionalPromptInputController();
  const usingProvider = !!controller;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const submitFocusCleanupRef = useRef<(() => void) | null>(null);

  const [items, setItems] = useState<(FileUIPart & { id: string })[]>([]);
  const files = usingProvider ? controller.attachments.files : items;

  const [referencedSources, setReferencedSources] = useState<
    (SourceDocumentUIPart & { id: string })[]
  >([]);

  const filesRef = useRef(files);
  filesRef.current = files;

  const openFileDialogLocal = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const matchesAccept = useCallback(
    (f: File) => {
      if (!accept || accept.trim() === '') {
        return true;
      }

      const normalizedFileType = f.type.trim().toLowerCase();
      const normalizedFileName = f.name.trim().toLowerCase();
      const patterns = accept
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      return patterns.some((pattern) => {
        const normalizedPattern = pattern.toLowerCase();

        if (normalizedPattern.startsWith('.')) {
          return normalizedFileName.endsWith(normalizedPattern);
        }

        if (normalizedPattern.endsWith('/*')) {
          const prefix = normalizedPattern.slice(0, -1);
          return normalizedFileType.startsWith(prefix);
        }

        return normalizedFileType === normalizedPattern;
      });
    },
    [accept],
  );

  const addLocal = useCallback(
    (fileList: File[] | FileList) => {
      const incoming = Array.from(fileList);
      const accepted = incoming.filter((f) => matchesAccept(f));

      if (incoming.length && accepted.length === 0) {
        onError?.({
          code: 'accept',
          message: 'No files match the accepted types.',
        });

        return;
      }

      const withinSize = (f: File) =>
        maxFileSize ? f.size <= maxFileSize : true;

      const sized = accepted.filter(withinSize);

      if (accepted.length > 0 && sized.length === 0) {
        onError?.({
          code: 'max_file_size',
          message: 'All files exceed the maximum size.',
        });

        return;
      }

      setItems((prev) => {
        const capacity =
          typeof maxFiles === 'number'
            ? Math.max(0, maxFiles - prev.length)
            : undefined;

        const capped =
          typeof capacity === 'number' ? sized.slice(0, capacity) : sized;

        if (typeof capacity === 'number' && sized.length > capacity) {
          onError?.({
            code: 'max_files',
            message: 'Too many files. Some were not added.',
          });
        }

        const next: (FileUIPart & { id: string })[] = [];

        for (const file of capped) {
          next.push({
            id: generateClientUuid(),
            type: 'file',
            url: URL.createObjectURL(file),
            mediaType: file.type,
            filename: file.name,
          });
        }

        return prev.concat(next);
      });
    },
    [matchesAccept, maxFiles, maxFileSize, onError],
  );

  const removeLocal = useCallback(
    (id: string) =>
      setItems((prev) => {
        const found = prev.find((file) => file.id === id);

        if (found?.url) {
          URL.revokeObjectURL(found.url);
        }

        return prev.filter((file) => file.id !== id);
      }),
    [],
  );

  const addWithProviderValidation = useCallback(
    (fileList: File[] | FileList) => {
      const incoming = Array.from(fileList);
      const accepted = incoming.filter((f) => matchesAccept(f));

      if (incoming.length && accepted.length === 0) {
        onError?.({
          code: 'accept',
          message: 'No files match the accepted types.',
        });

        return;
      }

      const withinSize = (f: File) =>
        maxFileSize ? f.size <= maxFileSize : true;

      const sized = accepted.filter(withinSize);

      if (accepted.length > 0 && sized.length === 0) {
        onError?.({
          code: 'max_file_size',
          message: 'All files exceed the maximum size.',
        });

        return;
      }

      const currentCount = files.length;

      const capacity =
        typeof maxFiles === 'number'
          ? Math.max(0, maxFiles - currentCount)
          : undefined;

      const capped =
        typeof capacity === 'number' ? sized.slice(0, capacity) : sized;

      if (typeof capacity === 'number' && sized.length > capacity) {
        onError?.({
          code: 'max_files',
          message: 'Too many files. Some were not added.',
        });
      }

      if (capped.length > 0) {
        controller?.attachments.add(capped);
      }
    },
    [matchesAccept, maxFileSize, maxFiles, onError, files.length, controller],
  );

  const clearAttachments = useCallback(
    () =>
      usingProvider
        ? controller?.attachments.clear()
        : setItems((prev) => {
            for (const file of prev) {
              if (file.url) {
                URL.revokeObjectURL(file.url);
              }
            }
            return [];
          }),
    [usingProvider, controller],
  );

  const clearReferencedSources = useCallback(
    () => setReferencedSources([]),
    [],
  );

  const add = usingProvider ? addWithProviderValidation : addLocal;

  const remove = usingProvider ? controller.attachments.remove : removeLocal;

  const openFileDialog = usingProvider
    ? controller.attachments.openFileDialog
    : openFileDialogLocal;

  const clear = useCallback(() => {
    clearAttachments();
    clearReferencedSources();
  }, [clearAttachments, clearReferencedSources]);

  useEffect(() => {
    if (!usingProvider) {
      return;
    }

    controller.__registerFileInput(inputRef, () => inputRef.current?.click());
  }, [usingProvider, controller]);

  useEffect(() => {
    if (syncHiddenInput && inputRef.current && files.length === 0) {
      inputRef.current.value = '';
    }
  }, [files, syncHiddenInput]);

  useEffect(() => {
    const form = formRef.current;

    if (!form) {
      return;
    }

    if (globalDrop) {
      return;
    }

    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };

    const onDrop = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }

      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        add(e.dataTransfer.files);
      }
    };

    form.addEventListener('dragover', onDragOver);

    form.addEventListener('drop', onDrop);

    return () => {
      form.removeEventListener('dragover', onDragOver);
      form.removeEventListener('drop', onDrop);
    };
  }, [add, globalDrop]);

  useEffect(() => {
    if (!globalDrop) {
      return;
    }

    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };

    const onDrop = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }

      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        add(e.dataTransfer.files);
      }
    };

    document.addEventListener('dragover', onDragOver);
    document.addEventListener('drop', onDrop);

    return () => {
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('drop', onDrop);
    };
  }, [add, globalDrop]);

  useEffect(
    () => () => {
      submitFocusCleanupRef.current?.();

      if (!usingProvider) {
        for (const f of filesRef.current) {
          if (f.url) {
            URL.revokeObjectURL(f.url);
          }
        }
      }
    },
    [usingProvider],
  );

  const handleChange: ChangeEventHandler<HTMLInputElement> = (event) => {
    if (event.currentTarget.files) {
      add(event.currentTarget.files);
    }

    event.currentTarget.value = '';
  };

  const convertBlobUrlToDataUrl = async (
    url: string,
  ): Promise<string | null> => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();

      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  };

  const attachmentsCtx = useMemo<AttachmentsContext>(
    () => ({
      files: files.map((item) => ({ ...item, id: item.id })),
      add,
      remove,
      clear: clearAttachments,
      openFileDialog,
      fileInputRef: inputRef,
    }),
    [files, add, remove, clearAttachments, openFileDialog],
  );

  const refsCtx = useMemo<ReferencedSourcesContext>(
    () => ({
      sources: referencedSources,
      add: (incoming: SourceDocumentUIPart[] | SourceDocumentUIPart) => {
        const array = Array.isArray(incoming) ? incoming : [incoming];
        setReferencedSources((prev) =>
          prev.concat(array.map((s) => ({ ...s, id: generateClientUuid() }))),
        );
      },
      remove: (id: string) => {
        setReferencedSources((prev) => prev.filter((s) => s.id !== id));
      },
      clear: clearReferencedSources,
    }),
    [referencedSources, clearReferencedSources],
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = (event) => {
    event.preventDefault();

    const form = event.currentTarget;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    let shouldRestoreFocus =
      keepFocusOnSubmit &&
      (form.contains(document.activeElement) ||
        (submitter != null && form.contains(submitter)));
    let focusFrame: number | null = null;

    submitFocusCleanupRef.current?.();

    const cancelFocusForOutsideInteraction = (interactionEvent: Event) => {
      if (
        shouldRestoreFocus &&
        interactionEvent.target instanceof Node &&
        !form.contains(interactionEvent.target)
      ) {
        shouldRestoreFocus = false;
      }
    };

    const cleanupSubmitFocus = () => {
      document.removeEventListener(
        'pointerdown',
        cancelFocusForOutsideInteraction,
        true,
      );
      document.removeEventListener(
        'focusin',
        cancelFocusForOutsideInteraction,
        true,
      );
      if (focusFrame !== null) cancelAnimationFrame(focusFrame);
      shouldRestoreFocus = false;
      if (submitFocusCleanupRef.current === cleanupSubmitFocus) {
        submitFocusCleanupRef.current = null;
      }
    };

    if (shouldRestoreFocus) {
      document.addEventListener(
        'pointerdown',
        cancelFocusForOutsideInteraction,
        true,
      );
      document.addEventListener(
        'focusin',
        cancelFocusForOutsideInteraction,
        true,
      );
      submitFocusCleanupRef.current = cleanupSubmitFocus;
    }

    const finishSubmit = (succeeded: boolean) => {
      if (!succeeded || !shouldRestoreFocus) {
        cleanupSubmitFocus();
        return;
      }

      focusFrame = requestAnimationFrame(() => {
        focusFrame = null;
        if (shouldRestoreFocus) {
          form.querySelector<HTMLTextAreaElement>('textarea')?.focus();
        }
        cleanupSubmitFocus();
      });
    };

    const text = usingProvider
      ? controller.textInput.value
      : (() => {
          const formData = new FormData(form);
          return (formData.get('message') as string) || '';
        })();

    const clearAll = () => {
      clear();

      if (usingProvider) {
        controller.textInput.clear();
      } else {
        form.reset();
      }
    };

    Promise.all(
      files.map(async ({ id: _id, ...item }) => {
        if (item.url?.startsWith('blob:')) {
          const dataUrl = await convertBlobUrlToDataUrl(item.url);
          return { ...item, url: dataUrl ?? item.url };
        }

        return item;
      }),
    )
      .then((convertedFiles: FileUIPart[]) => {
        try {
          const result = onSubmit({ text, files: convertedFiles }, event);

          if (result instanceof Promise) {
            result
              .then((succeeded) => {
                if (succeeded !== false && clearOnSubmit) clearAll();
                finishSubmit(succeeded !== false);
              })
              .catch(() => {
                finishSubmit(false);
              });
          } else {
            if (result !== false && clearOnSubmit) clearAll();
            finishSubmit(result !== false);
          }
        } catch {
          finishSubmit(false);
        }
      })
      .catch(() => {
        finishSubmit(false);
      });
  };

  const inner = (
    <>
      <input
        accept={accept}
        aria-label="Upload files"
        className="hidden"
        multiple={multiple}
        onChange={handleChange}
        ref={inputRef}
        title="Upload files"
        type="file"
      />
      <form
        autoComplete={formAutoComplete ?? 'off'}
        className={cn('w-full', className)}
        id={formId ?? generatedFormId}
        method={formMethod ?? 'post'}
        name={formName ?? generatedFormId}
        onSubmit={handleSubmit}
        ref={formRef}
        {...props}
      >
        <div className="overflow-hidden rounded-none shadow-none">
          {children}
        </div>
      </form>
    </>
  );

  const withReferencedSources = (
    <LocalReferencedSourcesContext.Provider value={refsCtx}>
      {inner}
    </LocalReferencedSourcesContext.Provider>
  );

  return (
    <LocalAttachmentsContext.Provider value={attachmentsCtx}>
      {withReferencedSources}
    </LocalAttachmentsContext.Provider>
  );
};

type PromptInputBodyProps = HTMLAttributes<HTMLDivElement>;

export const PromptInputBody = ({
  className,
  ...props
}: PromptInputBodyProps) => (
  <div className={cn('contents', className)} {...props} />
);

type PromptInputTextareaProps = ComponentProps<typeof InputGroupTextarea> & {
  submitWithMetaKey?: boolean;
};

const supportsFieldSizing =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('field-sizing', 'content');

export const PromptInputTextarea = ({
  id,
  onChange,
  onKeyDown,
  className,
  enterKeyHint,
  name,
  placeholder,
  submitWithMetaKey,
  ref: externalRef,
  ...props
}: PromptInputTextareaProps) => {
  const textareaId = useId().replace(/:/g, '');
  const controller = useOptionalPromptInputController();
  const attachments = usePromptInputAttachments();
  const isMobile = useIsMobile();
  const [isComposing, setIsComposing] = useState(false);
  const internalRef = useRef<HTMLTextAreaElement>(null);

  const mergedRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      internalRef.current = node;

      if (typeof externalRef === 'function') {
        externalRef(node);
      } else if (externalRef) {
        (externalRef as { current: HTMLTextAreaElement | null }).current = node;
      }
    },
    [externalRef],
  );

  const autoResize = useCallback(() => {
    const el = internalRef.current;

    if (!el || supportsFieldSizing) {
      return;
    }

    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  const controlledValue = controller
    ? controller.textInput.value
    : (props.value as string | undefined);

  useEffect(() => {
    autoResize();
  }, [controlledValue, autoResize]);

  const handleKeyDown: KeyboardEventHandler<HTMLTextAreaElement> = (e) => {
    if (e.key === 'Enter' && isMobile) {
      return;
    }

    onKeyDown?.(e);

    if (e.defaultPrevented) {
      return;
    }

    if (e.key === 'Escape' && !isComposing && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
      return;
    }

    if (e.key === 'Enter') {
      if (isComposing || e.nativeEvent.isComposing) {
        return;
      }

      if (submitWithMetaKey) {
        if (!e.metaKey && !e.ctrlKey) {
          return;
        }
      } else if (e.shiftKey) {
        return;
      }

      e.preventDefault();

      const form = e.currentTarget.form;

      const submitButton = form?.querySelector(
        'button[type="submit"]',
      ) as HTMLButtonElement | null;

      if (submitButton?.disabled) {
        return;
      }

      form?.requestSubmit();
    }

    if (
      e.key === 'Backspace' &&
      e.currentTarget.value === '' &&
      attachments.files.length > 0
    ) {
      e.preventDefault();
      const lastAttachment = attachments.files.at(-1);

      if (lastAttachment) {
        attachments.remove(lastAttachment.id);
      }
    }
  };

  const handlePaste: ClipboardEventHandler<HTMLTextAreaElement> = (event) => {
    const pastedFiles = getPastedFiles(event.clipboardData?.items);

    if (pastedFiles.length === 0) {
      return;
    }

    const hasOnlyImageFiles = pastedFiles.every((file) =>
      file.type.startsWith('image/'),
    );

    if (
      hasOnlyImageFiles &&
      clipboardContainsTabularText(event.clipboardData)
    ) {
      return;
    }

    event.preventDefault();
    attachments.add(pastedFiles);
  };

  const controlledProps = controller
    ? {
        value: controller.textInput.value,
        onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
          controller.textInput.setInput(e.currentTarget.value);
          onChange?.(e);
          autoResize();
        },
      }
    : {
        onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
          onChange?.(e);
          autoResize();
        },
      };

  return (
    <InputGroupTextarea
      className={cn(
        'field-sizing-content disabled:bg-transparent disabled:opacity-50 transition-all',
        'max-h-[50svh] overflow-y-auto',
        'p-4',
        className,
      )}
      data-op-ignore="true"
      enterKeyHint={
        enterKeyHint ?? (isMobile || submitWithMetaKey ? 'enter' : 'send')
      }
      id={id ?? `prompt-input-textarea-${textareaId}`}
      name={name ?? 'message'}
      onCompositionEnd={() => setIsComposing(false)}
      onCompositionStart={() => setIsComposing(true)}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      placeholder={placeholder}
      autoComplete="off"
      {...props}
      {...controlledProps}
      ref={mergedRef}
    />
  );
};

type PromptInputHeaderProps = Omit<
  ComponentProps<typeof InputGroupAddon>,
  'align'
>;

export const PromptInputHeader = ({
  className,
  ...props
}: PromptInputHeaderProps) => (
  <InputGroupAddon
    align="block-end"
    className={cn('order-first flex-wrap gap-1', className)}
    {...props}
  />
);

type PromptInputFooterProps = Omit<
  ComponentProps<typeof InputGroupAddon>,
  'align'
>;

export const PromptInputFooter = ({
  className,
  ...props
}: PromptInputFooterProps) => (
  <InputGroupAddon
    align="block-end"
    className={cn('justify-between gap-1', className)}
    {...props}
  />
);

type PromptInputToolsProps = HTMLAttributes<HTMLDivElement>;

export const PromptInputTools = ({
  className,
  ...props
}: PromptInputToolsProps) => (
  <div className={cn('flex items-center gap-1', className)} {...props} />
);

type PromptInputButtonProps = ComponentProps<typeof InputGroupButton>;

export const PromptInputButton = ({
  variant = 'ghost',
  className,
  size,
  ...props
}: PromptInputButtonProps) => {
  const newSize =
    size ?? (Children.count(props.children) > 1 ? 'sm' : 'icon-sm');

  return (
    <InputGroupButton
      className={cn(className)}
      size={newSize}
      type="button"
      variant={variant}
      {...props}
    />
  );
};

type PromptInputActionMenuProps = ComponentProps<typeof DropdownMenu>;

export const PromptInputActionMenu = (props: PromptInputActionMenuProps) => (
  <DropdownMenu {...props} />
);

type PromptInputActionMenuTriggerProps = PromptInputButtonProps;

export const PromptInputActionMenuTrigger = ({
  className,
  children,
  'aria-label': ariaLabel,
  ...props
}: PromptInputActionMenuTriggerProps) => (
  <DropdownMenuTrigger asChild>
    <PromptInputButton
      aria-label={ariaLabel ?? (children ? undefined : 'Add attachments')}
      className={className}
      {...props}
    >
      {children ?? <PlusIcon className="size-4" />}
    </PromptInputButton>
  </DropdownMenuTrigger>
);

type PromptInputActionMenuContentProps = ComponentProps<
  typeof DropdownMenuContent
>;

export const PromptInputActionMenuContent = ({
  className,
  ...props
}: PromptInputActionMenuContentProps) => (
  <DropdownMenuContent align="start" className={cn(className)} {...props} />
);

type PromptInputSubmitProps = ComponentProps<typeof InputGroupButton> & {
  status?: ChatStatus;
  onStop?: () => void;
  tooltip?: string;
};

export const PromptInputSubmit = ({
  className,
  variant = 'default',
  size = 'icon-sm',
  status,
  onStop,
  onClick,
  children,
  tooltip = 'Send (Enter)',
  ...props
}: PromptInputSubmitProps) => {
  const isGenerating = status === 'submitted' || status === 'streaming';

  let Icon = <CornerDownLeftIcon className="size-4" />;

  if (status === 'submitted') {
    Icon = <Loader2Icon className="size-4 animate-spin" />;
  } else if (status === 'streaming') {
    Icon = <SquareIcon className="size-3.5 fill-current" />;
  } else if (status === 'error') {
    Icon = <XIcon className="size-4" />;
  }

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (isGenerating && onStop) {
      e.preventDefault();
      onStop();
      return;
    }
    onClick?.(e);
  };

  return (
    <BasicTooltip content={tooltip}>
      <InputGroupButton
        aria-label={isGenerating ? 'Stop' : 'Submit'}
        className={cn(
          'rounded-full transition-colors',
          isGenerating && 'bg-selected text-primary hover:bg-accent',
          className,
        )}
        onClick={handleClick}
        size={size}
        type={isGenerating && onStop ? 'button' : 'submit'}
        variant={isGenerating ? 'ghost' : variant}
        {...props}
      >
        {children ?? Icon}
      </InputGroupButton>
    </BasicTooltip>
  );
};
