import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';

import type { TaskSession } from './hooks';

const { passthrough } = vi.hoisted(() => ({
  passthrough: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/layout', () => ({
  WorkspaceSurface: passthrough,
  useRegisterCommands: vi.fn(),
}));
vi.mock('./hooks', () => ({
  ArtifactLinkProvider: passthrough,
  PreviewPaneProvider: passthrough,
  TaskSidePanelProvider: passthrough,
  useLogFiles: () => [],
  useSandboxTaskPhase: () => null,
  useDiffView: () => ({}),
  useSleepInvalidation: vi.fn(),
  useTaskSidePanel: () => ({ isViewActive: () => false }),
}));
vi.mock('./sidebar-actions', () => ({
  SidebarActions: () => null,
  isTaskRunAsleep: () => false,
}));
vi.mock('./Header', () => ({ Header: () => null }));
vi.mock('./Messages', () => ({ Messages: () => null }));
vi.mock('./FileSearch', () => ({ FileSearch: () => null }));
vi.mock('./CommandSearch', () => ({ CommandSearch: () => null }));
vi.mock('./PreviewCommand', () => ({ PreviewCommand: () => null }));
vi.mock('./PreviewPaneLayout', () => ({ PreviewPaneLayout: passthrough }));
vi.mock('./ErrorFallback', () => ({ ConnectionStatusBanner: () => null }));
vi.mock('./OnboardingCompletionMessage', () => ({
  OnboardingCompletionMessage: () => null,
}));
vi.mock('./startup', () => ({ ProductTips: () => null, Startup: () => null }));
vi.mock('./TaskRobotIconScope', () => ({ TaskRobotIconScope: passthrough }));

// The real TaskInputStack, with panels that have nothing to show.
vi.mock('./PendingUserInputRequestPanel', () => ({
  PendingUserInputRequestPanel: () => null,
  PendingUserInputRequestStateProvider: passthrough,
  usePendingUserInputRequestState: () => ({ shouldHidePromptInput: false }),
}));
vi.mock('./ActiveSubtasksList', () => ({ ActiveSubtasksList: () => null }));
vi.mock('./PendingEnvVarRequestPanel', () => ({
  PendingEnvVarRequestPanel: () => null,
}));
vi.mock('./PendingToolApprovalsPanel', () => ({
  PendingToolApprovalsPanel: () => null,
}));
vi.mock('./QueuedMessages', () => ({ QueuedMessages: () => null }));
vi.mock('./prompt-input', () => ({
  PromptInput: () => <div data-testid="prompt-input" />,
}));

import { MemoizedLiveContent } from './LiveContent';

function renderTray(sessionState: TaskSession['sessionState']) {
  const { container } = render(
    <MemoizedLiveContent
      session={
        {
          sessionState,
          taskId: 'task-123',
          taskRun: { id: 1 },
          artifacts: [],
        } as unknown as TaskSession
      }
      newTaskHref="/"
    />,
  );

  return container.querySelector('.composer-frame');
}

describe('LiveContent input tray', () => {
  it('hides the frame while a booting task has nothing to put in it', () => {
    const tray = renderTray('booting');

    expect(tray).toBeEmptyDOMElement();
    expect(tray).toHaveClass('empty:hidden');
  });

  it('frames the prompt input once the task is interactive', () => {
    expect(renderTray('interactive')).toContainElement(
      screen.getByTestId('prompt-input'),
    );
  });
});
