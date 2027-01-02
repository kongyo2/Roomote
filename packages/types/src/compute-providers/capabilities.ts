import type { ComputeProvider } from './compute-provider';

export interface ComputeProviderCapabilities {
  supportsCreateInstance: boolean;
  supportsDestroyInstance: boolean;
  supportsCommandExecution: boolean;
  supportsCommandOutputStreaming: boolean;
  supportsCommandOutputLookup: boolean;
  supportsSnapshots: boolean;
  supportsStandbyResume: boolean;
  supportsResume: boolean;
  supportsFileWrite: boolean;
  supportsDockerProjects: boolean;
  credentialEgress: ComputeProviderCredentialEgressCapability;
}

export type ComputeProviderCredentialEgressCapability =
  | 'api_proxy'
  | 'unsupported';

export type ComputeProviderCommandOutputSource =
  | 'central'
  | 'provider'
  | 'none';

export const DOCKER_CAPABILITIES: ComputeProviderCapabilities = {
  supportsCreateInstance: false,
  supportsDestroyInstance: false,
  supportsCommandExecution: false,
  supportsCommandOutputStreaming: false,
  supportsCommandOutputLookup: false,
  supportsSnapshots: false,
  supportsStandbyResume: true,
  supportsResume: true,
  supportsFileWrite: false,
  supportsDockerProjects: true,
  credentialEgress: 'api_proxy',
};

export const MODAL_CAPABILITIES: ComputeProviderCapabilities = {
  supportsCreateInstance: true,
  supportsDestroyInstance: true,
  supportsCommandExecution: true,
  supportsCommandOutputStreaming: false,
  supportsCommandOutputLookup: false,
  supportsSnapshots: true,
  supportsStandbyResume: false,
  supportsResume: true,
  supportsFileWrite: true,
  supportsDockerProjects: true,
  credentialEgress: 'api_proxy',
};

export const DAYTONA_CAPABILITIES: ComputeProviderCapabilities = {
  supportsCreateInstance: true,
  supportsDestroyInstance: true,
  supportsCommandExecution: true,
  supportsCommandOutputStreaming: true,
  supportsCommandOutputLookup: true,
  supportsSnapshots: true,
  supportsStandbyResume: false,
  supportsResume: true,
  supportsFileWrite: true,
  supportsDockerProjects: true,
  credentialEgress: 'api_proxy',
};

export const E2B_CAPABILITIES: ComputeProviderCapabilities = {
  supportsCreateInstance: true,
  supportsDestroyInstance: true,
  supportsCommandExecution: true,
  supportsCommandOutputStreaming: true,
  supportsCommandOutputLookup: true,
  supportsSnapshots: true,
  supportsStandbyResume: false,
  supportsResume: true,
  supportsFileWrite: true,
  supportsDockerProjects: true,
  credentialEgress: 'api_proxy',
};

export const BLAXEL_CAPABILITIES: ComputeProviderCapabilities = {
  supportsCreateInstance: true,
  supportsDestroyInstance: true,
  supportsCommandExecution: true,
  supportsCommandOutputStreaming: true,
  supportsCommandOutputLookup: true,
  supportsSnapshots: false,
  supportsStandbyResume: true,
  supportsResume: true,
  supportsFileWrite: true,
  supportsDockerProjects: true,
  credentialEgress: 'api_proxy',
};

export const BOX_CAPABILITIES: ComputeProviderCapabilities = {
  supportsCreateInstance: true,
  supportsDestroyInstance: true,
  supportsCommandExecution: true,
  supportsCommandOutputStreaming: true,
  supportsCommandOutputLookup: true,
  supportsSnapshots: true,
  supportsStandbyResume: true,
  supportsResume: true,
  supportsFileWrite: true,
  supportsDockerProjects: true,
  credentialEgress: 'api_proxy',
};

export const AZURE_CAPABILITIES: ComputeProviderCapabilities = {
  supportsCreateInstance: true,
  supportsDestroyInstance: true,
  supportsCommandExecution: true,
  supportsCommandOutputStreaming: true,
  supportsCommandOutputLookup: true,
  supportsSnapshots: true,
  supportsStandbyResume: true,
  supportsResume: true,
  supportsFileWrite: true,
  supportsDockerProjects: true,
  credentialEgress: 'api_proxy',
};

export function getComputeProviderCapabilities(
  provider: ComputeProvider,
): ComputeProviderCapabilities {
  switch (provider) {
    case 'modal':
    case 'roomote':
      return MODAL_CAPABILITIES;
    case 'docker':
      return DOCKER_CAPABILITIES;
    case 'daytona':
      return DAYTONA_CAPABILITIES;
    case 'e2b':
      return E2B_CAPABILITIES;
    case 'blaxel':
      return BLAXEL_CAPABILITIES;
    case 'box':
      return BOX_CAPABILITIES;
    case 'azure':
      return AZURE_CAPABILITIES;
    default: {
      const _exhaustive: never = provider;
      throw new Error(`Unsupported provider: ${_exhaustive}`);
    }
  }
}

export function getComputeProviderCommandOutputSource(
  provider: ComputeProvider,
): ComputeProviderCommandOutputSource {
  if (provider === 'roomote') return 'central';

  return getComputeProviderCapabilities(provider).supportsCommandOutputLookup
    ? 'provider'
    : 'none';
}

export function getComputeProviderCredentialEgressCapability(
  provider: ComputeProvider,
): ComputeProviderCredentialEgressCapability {
  return getComputeProviderCapabilities(provider).credentialEgress;
}
