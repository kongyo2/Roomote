'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { LucideIcon } from 'lucide-react';

export interface PaletteCommand {
  id: string;
  icon: LucideIcon;
  label: string;
  action: () => void;
  group?: string;
  keywords?: string[];
}

interface CommandPaletteContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  commands: PaletteCommand[];
  registerCommands: (commands: PaletteCommand[]) => () => void;
}

const CommandPaletteContext = createContext<CommandPaletteContextValue>({
  open: false,
  setOpen: () => {},
  commands: [],
  registerCommands: () => () => {},
});

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  const [registry, setRegistry] = useState<Map<string, PaletteCommand[]>>(
    () => new Map(),
  );

  const registerCommands = useCallback(
    (cmds: PaletteCommand[]): (() => void) => {
      const key = `reg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setRegistry((prev) => {
        const next = new Map(prev);
        next.set(key, cmds);
        return next;
      });
      return () => {
        setRegistry((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
      };
    },
    [],
  );

  const commands = Array.from(registry.values()).flat();

  return (
    <CommandPaletteContext.Provider
      value={{ open, setOpen, commands, registerCommands }}
    >
      {children}
    </CommandPaletteContext.Provider>
  );
}

export function useCommandPalette() {
  return useContext(CommandPaletteContext);
}

export function useRegisterCommands(commands: PaletteCommand[]) {
  const { registerCommands } = useCommandPalette();
  const key = commands.map((c) => c.id).join(',');

  useEffect(() => {
    if (commands.length === 0) return;
    return registerCommands(commands);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures identity
  }, [key, registerCommands]);
}
