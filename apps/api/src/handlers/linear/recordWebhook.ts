import {
  and,
  db,
  webhooks as webhooksTable,
  eq,
  isNull,
} from '@roomote/db/server';

import type { WebhookResponse } from '../../types';
import { redactWebhookPayload } from '../webhook-payload-redaction';

const UNKNOWN_HANDLER_OUTCOME_ERROR =
  'Webhook handler outcome is unknown because a redelivery found its durable claim nonterminal; the handler was not replayed';

function escapeForLog(value: string): string {
  return value.replace(/[\r\n]/g, '\\n');
}

export async function recordLinearWebhook<T>(
  webhookId: string,
  event: string,
  payload: T,
  handler: () => Promise<WebhookResponse>,
): Promise<void> {
  console.log(
    `[recordLinearWebhook] Received webhook ${escapeForLog(webhookId)} for event ${escapeForLog(event)}`,
  );

  let insertedRecord: { id: string } | undefined;
  let hadInsertError = false;

  try {
    const [result] = await db
      .insert(webhooksTable)
      .values({
        deliveryId: webhookId,
        provider: 'linear',
        event,
        payload: redactWebhookPayload(payload),
      })
      .onConflictDoNothing()
      .returning({ id: webhooksTable.id });
    insertedRecord = result;

    if (result) {
      console.log(
        `[recordLinearWebhook] Successfully claimed webhook ${escapeForLog(webhookId)} - processing`,
      );
    } else {
      console.log(
        `[recordLinearWebhook] Skipping duplicate webhook ${escapeForLog(webhookId)} (already processed or in progress)`,
      );
    }
  } catch (insertError) {
    hadInsertError = true;
    console.error(
      `[recordLinearWebhook] Failed to insert placeholder for webhook ${escapeForLog(webhookId)} - proceeding with handler anyway:`,
      insertError instanceof Error ? insertError.message : insertError,
    );
  }

  if (!hadInsertError && insertedRecord === undefined) {
    try {
      const [recovered] = await db
        .update(webhooksTable)
        .set({
          failedAt: new Date(),
          error: UNKNOWN_HANDLER_OUTCOME_ERROR,
        })
        .where(
          and(
            eq(webhooksTable.provider, 'linear'),
            eq(webhooksTable.deliveryId, webhookId),
            isNull(webhooksTable.succeededAt),
            isNull(webhooksTable.failedAt),
          ),
        )
        .returning({ id: webhooksTable.id });

      if (recovered) {
        console.warn(
          `[recordLinearWebhook] Finalized unclassified webhook ${escapeForLog(webhookId)} without replaying its handler`,
        );
      }
    } catch (recoveryError) {
      console.error(
        `[recordLinearWebhook] Failed to finalize unclassified webhook ${escapeForLog(webhookId)}:`,
        recoveryError instanceof Error ? recoveryError.message : recoveryError,
      );
    }
    return;
  }

  let response: WebhookResponse;

  try {
    response = await handler();
  } catch (error) {
    response = {
      status: 'error',
      message:
        error instanceof Error ? error.message : 'Unknown handler exception',
    };
  }

  if (insertedRecord) {
    try {
      await db
        .update(webhooksTable)
        .set({
          succeededAt: response.status === 'ok' ? new Date() : null,
          failedAt: response.status === 'error' ? new Date() : null,
          error:
            response.status === 'error'
              ? (response.message ?? 'Unknown error')
              : null,
        })
        .where(eq(webhooksTable.id, insertedRecord.id));
    } catch (updateError) {
      console.error(
        `[recordLinearWebhook] Failed to update webhook ${escapeForLog(webhookId)} for event ${escapeForLog(event)}:`,
        updateError instanceof Error ? updateError.message : updateError,
      );
    }
  } else {
    console.warn(
      `[recordLinearWebhook] Handler executed for webhook ${escapeForLog(webhookId)} but no database record exists (insert failed)`,
    );
  }
}
