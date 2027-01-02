import {
  McpServer,
  type RegisteredTool,
  type ToolCallback,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  AnySchema,
  ZodRawShapeCompat,
} from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodTypeAny } from 'zod';

export function withNullableOptionals<Schema>(schema: Schema): Schema {
  if (schema === undefined || schema === null || typeof schema !== 'object') {
    return schema;
  }
  if (schema instanceof z.ZodType) {
    return allowNullDeep(schema) as Schema;
  }
  return Object.fromEntries(
    Object.entries(schema as Record<string, unknown>).map(([key, field]) => [
      key,
      field instanceof z.ZodType ? allowNullDeep(field) : field,
    ]),
  ) as Schema;
}

function keepDescription<T extends ZodTypeAny>(
  schema: T,
  description: string | undefined,
): T {
  return description === undefined
    ? schema
    : (schema.describe(description) as T);
}

const DECIMAL_NUMBER_PATTERN = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

function deserializeTransportPrimitive(schema: ZodTypeAny): ZodTypeAny {
  if (schema instanceof z.ZodNumber) {
    return keepDescription(
      z.preprocess(
        (value) =>
          typeof value === 'string' && DECIMAL_NUMBER_PATTERN.test(value.trim())
            ? Number(value)
            : value,
        schema,
      ),
      schema.description,
    );
  }

  if (schema instanceof z.ZodBoolean) {
    return keepDescription(
      z.preprocess(
        (value) =>
          value === 'true' ? true : value === 'false' ? false : value,
        schema,
      ),
      schema.description,
    );
  }

  return schema;
}

function allowNullDeep(schema: ZodTypeAny): ZodTypeAny {
  if (schema instanceof z.ZodOptional) {
    const inner = allowNullDeep(schema.unwrap() as ZodTypeAny);
    const nullable =
      inner instanceof z.ZodNullable
        ? inner
        : inner.nullable().transform((value) => value ?? undefined);
    return keepDescription(nullable.optional(), schema.description);
  }
  if (schema instanceof z.ZodDefault) {
    const defaultValue = () => schema.def.defaultValue;
    const inner = allowNullDeep(schema.removeDefault() as ZodTypeAny)
      .nullable()
      .transform((value) => value ?? defaultValue());
    return keepDescription(inner.default(defaultValue), schema.description);
  }
  if (schema instanceof z.ZodNullable) {
    return keepDescription(
      new z.ZodNullable({
        ...schema.def,
        innerType: allowNullDeep(schema.unwrap() as ZodTypeAny),
      }),
      schema.description,
    );
  }
  if (schema instanceof z.ZodPipe) {
    return keepDescription(
      new z.ZodPipe({
        ...schema.def,
        in: allowNullDeep(schema.in as ZodTypeAny),
        out: allowNullDeep(schema.out as ZodTypeAny),
      }),
      schema.description,
    );
  }
  if (schema instanceof z.ZodObject) {
    const shape = withNullableOptionals(schema.shape as z.ZodRawShape);
    return keepDescription(
      new z.ZodObject({ ...schema.def, shape }),
      schema.description,
    );
  }
  if (schema instanceof z.ZodArray) {
    return keepDescription(
      new z.ZodArray({
        ...schema.def,
        element: allowNullDeep(schema.element as ZodTypeAny),
      }),
      schema.description,
    );
  }
  if (schema instanceof z.ZodDiscriminatedUnion) {
    return keepDescription(
      new z.ZodDiscriminatedUnion({
        ...schema.def,
        discriminator: schema.def.discriminator,
        options: schema.options.map((option) =>
          allowNullDeep(option as ZodTypeAny),
        ),
      }),
      schema.description,
    );
  }
  if (schema instanceof z.ZodUnion) {
    const options = (schema.options as ZodTypeAny[]).map(allowNullDeep);
    return keepDescription(
      new z.ZodUnion({
        ...schema.def,
        options: options as [ZodTypeAny, ZodTypeAny, ...ZodTypeAny[]],
      }),
      schema.description,
    );
  }
  return deserializeTransportPrimitive(schema);
}

export class NullableOptionalsMcpServer extends McpServer {
  override registerTool<
    OutputArgs extends ZodRawShapeCompat | AnySchema,
    InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined,
  >(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: InputArgs;
      outputSchema?: OutputArgs;
      annotations?: ToolAnnotations;
      _meta?: Record<string, unknown>;
    },
    cb: ToolCallback<InputArgs>,
  ): RegisteredTool {
    return super.registerTool(
      name,
      { ...config, inputSchema: withNullableOptionals(config.inputSchema) },
      cb,
    );
  }
}
