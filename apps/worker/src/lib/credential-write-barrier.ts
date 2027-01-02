let engaged = false;
const inFlightWrites = new Set<Promise<unknown>>();

export function isCredentialWriteBarrierEngaged(): boolean {
  return engaged;
}

export async function engageCredentialWriteBarrier(): Promise<void> {
  engaged = true;

  while (inFlightWrites.size > 0) {
    await Promise.allSettled([...inFlightWrites]);
  }
}

export function releaseCredentialWriteBarrier(): void {
  engaged = false;
}

export async function runUnlessCredentialWriteBarrier<T>(
  work: () => Promise<T>,
): Promise<T | null> {
  if (engaged) {
    return null;
  }

  const write = work();
  inFlightWrites.add(write);

  try {
    return await write;
  } finally {
    inFlightWrites.delete(write);
  }
}

export function resetCredentialWriteBarrierForTesting(): void {
  engaged = false;
  inFlightWrites.clear();
}
