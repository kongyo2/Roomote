import {
  resolveNextModelFallback,
  type ModelFallbackEntry,
  type TaskModelRole,
} from '@roomote/types';

/**
 * Remembers which models a request may not use again. Every switch starts a
 * new harness, so this outlives the harness: without it a list would be walked
 * in circles.
 */
export class ModelFallbackTracker {
  private readonly failed = new Map<TaskModelRole, Set<string>>();
  private readonly unavailable = new Map<TaskModelRole, Set<string>>();
  private readonly exhausted = new Map<TaskModelRole, Set<string>>();
  private switchPending = false;

  next(
    role: TaskModelRole,
    chain: readonly ModelFallbackEntry[],
    activeModelId: string,
  ): ModelFallbackEntry | null {
    return resolveNextModelFallback(chain, activeModelId, [
      ...(this.failed.get(role) ?? []),
      ...(this.unavailable.get(role) ?? []),
    ]);
  }

  markFailed(role: TaskModelRole, modelId: string): void {
    this.add(this.failed, role, modelId);
  }

  /** Skips a model for this request that was never called. */
  markUnavailable(role: TaskModelRole, modelId: string): void {
    this.add(this.unavailable, role, modelId);
  }

  /** The models this request called, in order, ending with the active one. */
  tried(role: TaskModelRole, activeModelId: string): string[] {
    return [...new Set([...(this.failed.get(role) ?? []), activeModelId])];
  }

  /** True only for the first report of this model in the current request. */
  markExhausted(role: TaskModelRole, activeModelId: string): boolean {
    if (this.exhausted.get(role)?.has(activeModelId)) return false;
    this.add(this.exhausted, role, activeModelId);
    return true;
  }

  beginSwitch(): void {
    this.switchPending = true;
  }

  endSwitch(): void {
    this.switchPending = false;
  }

  /**
   * Ends the request for the given roles, or for every role. Does nothing
   * during a switch, whose recovery prompt continues the same request.
   */
  reset(roles?: readonly TaskModelRole[]): void {
    if (this.switchPending) return;
    for (const models of [this.failed, this.unavailable, this.exhausted]) {
      for (const role of roles ?? [...models.keys()]) models.delete(role);
    }
  }

  private add(
    models: Map<TaskModelRole, Set<string>>,
    role: TaskModelRole,
    modelId: string,
  ): void {
    models.set(role, (models.get(role) ?? new Set()).add(modelId));
  }
}
