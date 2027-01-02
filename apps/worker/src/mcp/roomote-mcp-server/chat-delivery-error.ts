export class ChatDeliveryError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly providerErrorCode?: string;

  constructor(input: {
    message: string;
    status: number;
    retryable: boolean;
    providerErrorCode?: string;
  }) {
    super(input.message);
    this.name = 'ChatDeliveryError';
    this.status = input.status;
    this.retryable = input.retryable;
    this.providerErrorCode = input.providerErrorCode;
  }
}

interface ChatDeliveryFailure {
  retryable: boolean;
  providerErrorCode?: string;
}

export function describeChatDeliveryFailure(
  error: unknown,
): ChatDeliveryFailure {
  if (error instanceof ChatDeliveryError) {
    return {
      retryable: error.retryable,
      ...(error.providerErrorCode
        ? { providerErrorCode: error.providerErrorCode }
        : {}),
    };
  }

  return { retryable: true };
}
