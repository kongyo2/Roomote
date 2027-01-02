import {
  currentEpochSeconds,
  signArtifactIdWithKey,
  verifyArtifactSignatureWithKeys,
} from '@roomote/sdk/server';
import {
  getArtifactSigningKey,
  getArtifactSigningKeyPrevious,
} from '@/lib/server/env';

export { currentEpochSeconds };

export function signArtifactId(artifactId: string, ts: number): string {
  return signArtifactIdWithKey({
    artifactId,
    ts,
    signingKey: getArtifactSigningKey(),
  });
}

export function verifyArtifactSignature(
  artifactId: string,
  signature: string,
  ts: number,
): boolean {
  return verifyArtifactSignatureWithKeys({
    artifactId,
    signature,
    ts,
    currentSigningKey: getArtifactSigningKey(),
    previousSigningKey: getArtifactSigningKeyPrevious(),
  });
}
