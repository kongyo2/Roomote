const AUTOMATION_LABEL_ACRONYMS = new Set(['pr', 'ci', 'mcp']);

const AUTOMATION_LABEL_KEY_OVERRIDES = new Map([
  ['issue_fixer', 'Triage Issues'],
  ['custom_automation', 'Custom'],
]);

const AUTOMATION_LABEL_TOKEN_OVERRIDES = new Map([['codeql', 'CodeQL']]);

export type AutomationLabelOptions = {
  actorDisplayName?: string | null;
};

function resolveCustomAutomationDisplayName(
  options?: AutomationLabelOptions,
): string | null {
  const name = options?.actorDisplayName?.trim();
  return name ? name : null;
}

export function formatAutomationLabel(
  key: string,
  options?: AutomationLabelOptions,
): string {
  if (key === 'custom_automation') {
    const customName = resolveCustomAutomationDisplayName(options);
    if (customName) {
      return customName;
    }
  }

  const keyOverride = AUTOMATION_LABEL_KEY_OVERRIDES.get(key);
  if (keyOverride) {
    return keyOverride;
  }

  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map((word) => {
      const override = AUTOMATION_LABEL_TOKEN_OVERRIDES.get(word);
      if (override) return override;
      return AUTOMATION_LABEL_ACRONYMS.has(word)
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

export function formatAutomationAttributionLabel(
  key: string,
  options?: AutomationLabelOptions,
): string {
  const name = formatAutomationLabel(key, options);
  return name ? `${name} Automation` : '';
}
