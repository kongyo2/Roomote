'use client';

import { useState, type ReactNode } from 'react';

import {
  integrationToolPolicyKey,
  type IntegrationToolPolicyMode,
} from '@roomote/types';

import { useIntegrationToolAutoApprovalsExperiment } from '@/hooks/useIntegrationToolAutoApprovalsExperiment';
import { useIntegrationToolPolicies } from '@/hooks/useIntegrationToolPolicies';

import {
  Badge,
  BasicTooltip,
  Ban,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  MessageCircleQuestionMark,
  ToggleButton,
  type LucideIcon,
} from '@/components/system';

type ApprovalModeOption = {
  mode: IntegrationToolPolicyMode;
  label: string;
  tooltip: string;
  icon: LucideIcon;
};
const STORED_MODES: ApprovalModeOption[] = [
  {
    mode: 'always_allow',
    label: 'Always allow',
    tooltip: 'Always allow',
    icon: CheckCheck,
  },
  {
    mode: 'ask',
    label: 'Always ask',
    tooltip: 'Always ask',
    icon: MessageCircleQuestionMark,
  },
  { mode: 'reject', label: 'Disable', tooltip: 'Disable', icon: Ban },
];

function IntegrationToolApprovalModeControl({
  toolName,
  value,
  disabled,
  onChange,
}: {
  toolName: string;
  value?: IntegrationToolPolicyMode;
  disabled?: boolean;
  onChange: (mode: IntegrationToolPolicyMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label={`Approval mode for ${toolName}`}
      className="flex shrink-0 items-center"
    >
      {STORED_MODES.map(({ mode, label, tooltip, icon: Icon }) => {
        const checked = mode === value;
        return (
          <BasicTooltip key={mode} content={tooltip}>
            <span>
              <ToggleButton
                variant="ghost"
                size="icon"
                pressed={checked}
                aria-label={label}
                disabled={disabled}
                onPressedChange={() => {
                  onChange(checked ? 'allow' : mode);
                }}
              >
                <Icon aria-hidden="true" />
              </ToggleButton>
            </span>
          </BasicTooltip>
        );
      })}
    </div>
  );
}

type GroupableTool = { name: string; readOnly?: boolean | null };

function groupIntegrationToolsByAccess<T extends GroupableTool>(
  tools: T[],
): { id: string; title: string | null; tools: T[] }[] {
  if (!tools.some((tool) => typeof tool.readOnly === 'boolean')) {
    return tools.length > 0 ? [{ id: 'all', title: null, tools }] : [];
  }
  return [
    {
      id: 'read-only',
      title: 'Read-only tools',
      tools: tools.filter((tool) => tool.readOnly === true),
    },
    {
      id: 'write',
      title: 'Write/delete tools',
      tools: tools.filter((tool) => tool.readOnly !== true),
    },
  ].filter((group) => group.tools.length > 0);
}

function IntegrationToolApprovalGroup({
  title,
  count,
  modes,
  disabled,
  onChangeAll,
  children,
}: {
  title: string | null;
  count: number;
  modes?: IntegrationToolPolicyMode[];
  disabled?: boolean;
  onChangeAll?: (mode: IntegrationToolPolicyMode) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const sharedMode =
    modes && modes.length > 0 && modes.every((mode) => mode === modes[0])
      ? modes[0]
      : undefined;
  const Chevron = open ? ChevronDown : ChevronRight;

  const bulkSelect =
    modes && onChangeAll ? (
      <IntegrationToolApprovalModeControl
        toolName={`all ${title?.toLowerCase() ?? 'tools'}`}
        value={sharedMode}
        disabled={disabled}
        onChange={onChangeAll}
      />
    ) : null;

  if (title === null) {
    return (
      <section aria-label="Tools">
        {bulkSelect ? (
          <div className="flex items-center justify-between gap-3 border-b border-border pb-2">
            <span className="text-sm font-medium">
              All tools{' '}
              <Badge variant="secondary" className="ml-1">
                {count}
              </Badge>
            </span>
            {bulkSelect}
          </div>
        ) : null}
        <div className="divide-y divide-border">{children}</div>
      </section>
    );
  }

  return (
    <section aria-label={title}>
      <div className="flex items-center gap-2 py-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm font-medium"
        >
          <Chevron aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{title}</span>
          <Badge variant="secondary">{count}</Badge>
        </button>
        {bulkSelect}
      </div>
      {open ? <div className="divide-y divide-border">{children}</div> : null}
    </section>
  );
}

export function IntegrationToolApprovalList<T extends ManageableTool>({
  integrationId,
  integrationName,
  scope,
  canManage,
  open,
  tools,
}: {
  integrationId: string | null;
  integrationName: string | null;
  scope: 'deployment' | 'personal';
  canManage: boolean;
  open: boolean;
  tools: T[];
}) {
  const autoExperiment = useIntegrationToolAutoApprovalsExperiment();
  const active =
    canManage && integrationId != null && !autoExperiment.isLoading;
  const autoAvailable = autoExperiment.enabled;
  const shownMode = (mode: IntegrationToolPolicyMode) =>
    !autoAvailable && mode === 'allow' ? 'always_allow' : mode;
  const policies = useIntegrationToolPolicies({
    enabled: open && active,
    scope,
  });
  const modeFor = (tool: ManageableTool) =>
    (integrationId
      ? policies.modes.get(integrationToolPolicyKey(integrationId, tool.name))
      : undefined) ?? (tool.enabled === false ? 'reject' : 'allow');

  return (
    <>
      {groupIntegrationToolsByAccess(tools).map((group) => (
        <IntegrationToolApprovalGroup
          key={group.id}
          title={group.title}
          count={group.tools.length}
          {...(active
            ? {
                modes: group.tools.map((tool) => shownMode(modeFor(tool))),
                onChangeAll: (mode: IntegrationToolPolicyMode) =>
                  policies.setModes(
                    integrationId,
                    group.tools.map((tool) => tool.name),
                    mode,
                  ),
              }
            : {})}
        >
          {group.tools.map((tool) => {
            return (
              <div key={tool.name} className="flex items-start gap-3 py-2.5">
                <div className="min-w-0 flex-1 text-sm">
                  <span title={tool.name}>
                    {prettifyToolName(tool.name, integrationName)}
                  </span>
                  {tool.description ? (
                    <ToolDescription text={tool.description} />
                  ) : null}
                </div>
                {active ? (
                  <IntegrationToolApprovalModeControl
                    toolName={tool.name}
                    value={shownMode(modeFor(tool))}
                    onChange={(mode) => {
                      if (mode === modeFor(tool)) return;
                      policies.setMode(integrationId, tool.name, mode);
                    }}
                  />
                ) : null}
              </div>
            );
          })}
        </IntegrationToolApprovalGroup>
      ))}
    </>
  );
}

type ManageableTool = GroupableTool & {
  description?: string | null;
  enabled?: boolean;
};

function splitToolNameParts(name: string): string[] {
  return name.split(/[-_\s]+/).filter((part) => part.length > 0);
}

function prettifyToolName(
  name: string,
  integrationName: string | null,
): string {
  const nameParts = splitToolNameParts(name);
  const integrationParts = integrationName
    ? splitToolNameParts(integrationName)
    : [];
  const hasIntegrationPrefix =
    integrationParts.length > 0 &&
    integrationParts.every(
      (part, index) => nameParts[index]?.toLowerCase() === part.toLowerCase(),
    );
  const displayParts = hasIntegrationPrefix
    ? nameParts.slice(integrationParts.length)
    : nameParts;

  return (displayParts.length > 0 ? displayParts : nameParts)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

function ToolDescription({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > 140;

  return (
    <div className="text-xs text-muted-foreground">
      <p className={isLong && !expanded ? 'line-clamp-2' : undefined}>{text}</p>
      {isLong ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="mt-0.5 cursor-pointer font-medium text-foreground/80 hover:text-foreground"
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  );
}
