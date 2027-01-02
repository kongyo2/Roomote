import { fireEvent, render, screen, within } from '@testing-library/react';

import { SetupIntegrationList } from './SetupIntegrationList';

const mocks = vi.hoisted(() => ({ integrationsProps: vi.fn() }));

vi.mock('@/components/settings/McpIcon', () => ({ McpIcon: () => null }));
vi.mock('@/components/settings/Integrations', () => ({
  Integrations: (props: unknown) => {
    mocks.integrationsProps(props);
    return null;
  },
}));

function renderList({
  connected = [],
  hideConnected,
}: {
  connected?: string[];
  hideConnected: boolean;
}) {
  return render(
    <SetupIntegrationList
      integrationIds={['notion', 'sentry']}
      connectedIntegrationIds={new Set(connected)}
      hideConnected={hideConnected}
    />,
  );
}

function expectConfigurationRequest(integrationId: string, sequence: number) {
  expect(mocks.integrationsProps).toHaveBeenLastCalledWith({
    integrationIds: ['notion', 'sentry'],
    configurationRequest: { integrationId, sequence },
    showCatalog: false,
  });
}

describe('SetupIntegrationList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens the configuration of the chosen integration on every click', () => {
    renderList({ hideConnected: false });
    expect(mocks.integrationsProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ configurationRequest: null }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Connect Sentry' }));
    expectConfigurationRequest('sentry', 1);

    fireEvent.click(screen.getByRole('button', { name: 'Connect Sentry' }));
    expectConfigurationRequest('sentry', 2);

    fireEvent.click(screen.getByRole('button', { name: 'Connect Notion' }));
    expectConfigurationRequest('notion', 3);
  });

  it('shows connected integrations without a connect action', () => {
    renderList({ connected: ['notion'], hideConnected: false });

    const notion = screen.getByText('Notion').closest('li')!;
    const sentry = screen.getByText('Sentry').closest('li')!;
    expect(within(notion).getByText('Connected')).toBeVisible();
    expect(within(notion).queryByRole('button')).toBeNull();
    expect(within(sentry).queryByText('Connected')).toBeNull();
    expect(
      within(sentry).getByRole('button', { name: 'Connect Sentry' }),
    ).toBeVisible();
  });

  it('leaves out connected integrations when they are hidden', () => {
    renderList({ connected: ['notion'], hideConnected: true });

    expect(screen.queryByText('Notion')).toBeNull();
    expect(screen.queryByText('Connected')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(mocks.integrationsProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ integrationIds: ['sentry'] }),
    );
  });
});
