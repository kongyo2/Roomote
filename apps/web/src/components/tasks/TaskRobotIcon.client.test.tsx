import { render } from '@testing-library/react';

const avatarSpy = vi.fn();

vi.mock('@/components/system', () => ({
  Avatar: (props: Record<string, unknown>) => {
    avatarSpy(props);
    return <div data-task-robot-icon={props['data-task-robot-icon']} />;
  },
}));

import { TaskRobotIcon } from './TaskRobotIcon';

describe('TaskRobotIcon', () => {
  beforeEach(() => {
    avatarSpy.mockClear();
  });

  it('renders its assigned asset through the shared extra-small Avatar', () => {
    render(<TaskRobotIcon taskId="task-1" />);

    expect(avatarSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        imageUrl: expect.stringMatching(/^\/task-robots\/robot-\d{3}\.png$/),
        size: 'xs',
        className: expect.stringContaining('rounded-[30%]'),
        alt: '',
      }),
    );
  });

  it('animates a live task and keeps the still image for reduced motion', () => {
    const { container, rerender } = render(<TaskRobotIcon taskId="task-1" />);
    const iconId = container
      .querySelector('[data-task-robot-icon]')
      ?.getAttribute('data-task-robot-icon');
    avatarSpy.mockClear();

    rerender(<TaskRobotIcon taskId="task-1" size="md" live />);

    expect(avatarSpy).not.toHaveBeenCalled();
    const icon = container.querySelector('[data-task-robot-icon]');
    expect(icon).toHaveAttribute('data-task-robot-icon', iconId);
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveClass('size-8', 'rounded-[30%]');
    expect(icon?.querySelector('img')).toHaveAttribute(
      'src',
      `/task-robots/animated/${iconId}.webp`,
    );
    const still = icon?.querySelector('source');
    expect(still).toHaveAttribute('media', '(prefers-reduced-motion: reduce)');
    expect(still).toHaveAttribute('srcset', `/task-robots/${iconId}.png`);
  });
});
