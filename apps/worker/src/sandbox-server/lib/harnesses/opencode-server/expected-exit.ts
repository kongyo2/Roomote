const expectedExits = new WeakSet<object>();

export function markExpectedSubprocessExitIfAlive(subprocess: {
  exitCode: number | null;
  killed: boolean;
}): boolean {
  if (subprocess.exitCode !== null || subprocess.killed) {
    return false;
  }

  expectedExits.add(subprocess);
  return true;
}

export function isExpectedSubprocessExit(subprocess: object): boolean {
  return expectedExits.has(subprocess);
}
