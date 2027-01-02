export const Z_INDEX = {
  BASE: 10,

  FLOATING_BUTTON: 20,
  MESSAGE_INPUT: 20,

  NAV_HEADER: 30,
  NAV_DRAWER: 40,

  TASK_STICKY_HEADER: 60,

  DIALOG: 70,
  POPOVER: 70,

  TOAST: 80,

  SYSTEM: 90,
  MAX: 999,
} as const;

const Z_INDEX_CLASS_MAP = {
  BASE: 'z-base',
  FLOATING_BUTTON: 'z-floating-button',
  MESSAGE_INPUT: 'z-message-input',
  NAV_HEADER: 'z-nav-header',
  NAV_DRAWER: 'z-nav-drawer',
  TASK_STICKY_HEADER: 'z-task-sticky-header',
  DIALOG: 'z-dialog',
  POPOVER: 'z-popover',
  TOAST: 'z-toast',
  SYSTEM: 'z-system',
  MAX: 'z-max',
} as const;

export function zIndex(level: keyof typeof Z_INDEX): string {
  return Z_INDEX_CLASS_MAP[level];
}
