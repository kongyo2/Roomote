import { z } from 'zod';

export const agentMailAddressSchema = z.union([
  z.string(),
  z
    .object({
      address: z.string().optional(),
      email: z.string().optional(),
      name: z.string().optional(),
    })
    .passthrough(),
]);

export const agentMailAttachmentSchema = z
  .object({
    attachment_id: z.string(),
    filename: z.string().optional(),
    content_type: z.string().optional(),
    size: z.number().optional(),
  })
  .passthrough();

export const agentMailMessageSchema = z
  .object({
    message_id: z.string(),
    thread_id: z.string(),
    inbox_id: z.string(),
    organization_id: z.string().optional(),
    from: z.union([agentMailAddressSchema, z.array(agentMailAddressSchema)]),
    to: z.array(agentMailAddressSchema).optional(),
    cc: z.array(agentMailAddressSchema).optional(),
    bcc: z.array(agentMailAddressSchema).optional(),
    subject: z.string().optional(),
    text: z.string().optional(),
    html: z.string().optional(),
    extracted_text: z.string().optional(),
    extracted_html: z.string().optional(),
    timestamp: z.string(),
    in_reply_to: z.string().optional(),
    references: z.array(z.string()).optional(),
    labels: z.array(z.string()).optional(),
    attachments: z.array(agentMailAttachmentSchema).optional(),
    authentication_results: z
      .object({
        spf: z.string().optional(),
        dkim: z.string().optional(),
        dmarc: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const agentMailThreadSummarySchema = z
  .object({
    thread_id: z.string(),
    last_message_id: z.string().optional(),
    message_count: z.number().optional(),
  })
  .passthrough();

const agentMailDeliveryFailureRecipientSchema = z.union([
  z.string(),
  z
    .object({
      address: z.string().optional(),
      status: z.string().optional(),
    })
    .passthrough(),
]);

export const agentMailBounceSchema = z
  .object({
    inbox_id: z.string(),
    thread_id: z.string().optional(),
    message_id: z.string().optional(),
    timestamp: z.string().optional(),
    type: z.string().optional(),
    sub_type: z.string().optional(),
    recipients: z.array(agentMailDeliveryFailureRecipientSchema).optional(),
  })
  .passthrough();

export const agentMailComplaintSchema = z
  .object({
    inbox_id: z.string(),
    thread_id: z.string().optional(),
    message_id: z.string().optional(),
    timestamp: z.string().optional(),
    type: z.string().optional(),
    sub_type: z.string().optional(),
    recipients: z.array(agentMailDeliveryFailureRecipientSchema).optional(),
  })
  .passthrough();

export const agentMailWebhookEventSchema = z
  .object({
    type: z.literal('event').optional(),
    event_type: z.string(),
    event_id: z.string().optional(),
    message: agentMailMessageSchema.optional(),
    thread: agentMailThreadSummarySchema.optional(),
    bounce: agentMailBounceSchema.optional(),
    complaint: agentMailComplaintSchema.optional(),
  })
  .passthrough();

export type AgentMailAddress = z.infer<typeof agentMailAddressSchema>;
export type AgentMailAttachment = z.infer<typeof agentMailAttachmentSchema>;
export type AgentMailMessage = z.infer<typeof agentMailMessageSchema>;
export type AgentMailThreadSummary = z.infer<
  typeof agentMailThreadSummarySchema
>;
export type AgentMailWebhookEvent = z.infer<typeof agentMailWebhookEventSchema>;

export function parseAgentMailWebhookEvent(
  value: unknown,
): AgentMailWebhookEvent | null {
  const parsed = agentMailWebhookEventSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}

export type AgentMailDeliveryFailure = z.infer<typeof agentMailBounceSchema>;

export function isAgentMailMessageReceivedEvent(
  event: AgentMailWebhookEvent,
): boolean {
  return event.event_type === 'message.received';
}

export function isAgentMailMessageBouncedEvent(
  event: AgentMailWebhookEvent,
): boolean {
  return event.event_type === 'message.bounced';
}

export function isAgentMailMessageComplainedEvent(
  event: AgentMailWebhookEvent,
): boolean {
  return event.event_type === 'message.complained';
}

export function isAgentMailPermanentBounce(
  bounce: AgentMailDeliveryFailure,
): boolean {
  return (bounce.type ?? '').trim().toLowerCase() === 'permanent';
}

export function getAgentMailDeliveryFailureRecipients(
  failure: AgentMailDeliveryFailure,
): string[] {
  const addresses = (failure.recipients ?? [])
    .map((recipient) =>
      normalizeAgentMailAddress(
        typeof recipient === 'string' ? recipient : (recipient.address ?? ''),
      ),
    )
    .filter((address): address is string => Boolean(address));
  return [...new Set(addresses)];
}

function findTagEnd(html: string, openAt: number): number {
  let quote: '"' | "'" | null = null;
  for (let index = openAt; index < html.length; index += 1) {
    const char = html.charAt(index);
    if (quote) {
      if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '>') {
      return index;
    }
  }
  return -1;
}

function stripElementWithContent(html: string, tagName: string): string {
  const lower = html.toLowerCase();
  const openToken = `<${tagName}`;
  let result = '';
  let cursor = 0;

  const isTagNameBoundary = (index: number): boolean => {
    const next = lower.charAt(index);
    return next === '>' || next === '/' || /\s/.test(next);
  };

  for (;;) {
    const openAt = lower.indexOf(openToken, cursor);
    if (openAt === -1) {
      result += html.slice(cursor);
      return result;
    }
    if (!isTagNameBoundary(openAt + openToken.length)) {
      result += html.slice(cursor, openAt + openToken.length);
      cursor = openAt + openToken.length;
      continue;
    }
    result += `${html.slice(cursor, openAt)} `;

    const openTagEnd = findTagEnd(html, openAt);
    if (openTagEnd === -1) {
      return result;
    }

    const closePattern = `</${tagName}`;
    let closeAt = lower.indexOf(closePattern, openTagEnd + 1);
    while (
      closeAt !== -1 &&
      !isTagNameBoundary(closeAt + closePattern.length)
    ) {
      closeAt = lower.indexOf(closePattern, closeAt + closePattern.length);
    }
    if (closeAt === -1) {
      return result;
    }
    const closeEnd = lower.indexOf('>', closeAt);
    if (closeEnd === -1) {
      return result;
    }
    cursor = closeEnd + 1;
  }
}

function stripHtmlTags(html: string): string {
  return stripElementWithContent(
    stripElementWithContent(html, 'script'),
    'style',
  )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|blockquote|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

export function getAgentMailMessageBodyText(message: AgentMailMessage): string {
  const extractedText = message.extracted_text?.trim();

  if (extractedText) {
    return extractedText;
  }

  const text = message.text?.trim();

  if (text) {
    return text;
  }

  const html = message.extracted_html ?? message.html;

  return html ? stripHtmlTags(html).trim() : '';
}

function readAddressString(address: AgentMailAddress): string | undefined {
  if (typeof address === 'string') {
    return address;
  }

  return address.address ?? address.email;
}

export function hasAgentMailAuthenticationResults(
  message: AgentMailMessage,
): boolean {
  return (
    message.authentication_results !== undefined &&
    message.authentication_results !== null
  );
}

export function isAgentMailSenderAuthenticated(
  message: AgentMailMessage,
): boolean {
  return message.authentication_results?.dmarc?.toLowerCase() === 'pass';
}

export function getAgentMailSenderAddress(
  message: AgentMailMessage,
): string | null {
  const from = Array.isArray(message.from) ? message.from[0] : message.from;

  if (from === undefined) {
    return null;
  }

  return normalizeAgentMailAddress(from);
}

export function normalizeAgentMailAddress(
  value: AgentMailAddress,
): string | null {
  const raw = readAddressString(value)?.trim();

  if (!raw) {
    return null;
  }

  const angleMatch = /<([^<>]+)>/.exec(raw);
  const candidate = (angleMatch?.[1] ?? raw).trim().toLowerCase();

  return candidate.includes('@') ? candidate : null;
}

function readHeader(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const lowered = name.toLowerCase();

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowered && typeof value === 'string') {
      return value;
    }
  }

  return undefined;
}

export function isAgentMailAutoGeneratedMessage(
  message: AgentMailMessage,
): boolean {
  const headersValue = (message as Record<string, unknown>).headers;
  const headers =
    headersValue &&
    typeof headersValue === 'object' &&
    !Array.isArray(headersValue)
      ? (headersValue as Record<string, string>)
      : {};

  const autoSubmitted = readHeader(headers, 'Auto-Submitted')
    ?.trim()
    .toLowerCase();

  if (autoSubmitted && autoSubmitted !== 'no') {
    return true;
  }

  const precedence = readHeader(headers, 'Precedence')?.trim().toLowerCase();

  if (precedence && ['bulk', 'list', 'junk'].includes(precedence)) {
    return true;
  }

  const labels = (message.labels ?? []).map((label) => label.toLowerCase());

  return labels.includes('auto-generated') || labels.includes('auto-submitted');
}
