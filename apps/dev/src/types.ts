export interface ScriptOptions {
  reset: boolean;
  verbose: boolean;
  autoNgrok: boolean;
  publicUrl?: string;
  skipWorkerReleaseBuild: boolean;
  useRelease: boolean;
  workerReleaseChannel: 'stable' | 'preview';
  workerReleaseVersion?: string;
}
