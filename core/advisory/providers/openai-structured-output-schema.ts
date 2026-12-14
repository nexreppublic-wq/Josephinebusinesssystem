import { z } from "zod";

const unsupportedKeywords = new Set([
  "allOf",
  "not",
  "dependentRequired",
  "dependentSchemas",
  "if",
  "then",
  "else",
  "patternProperties",
  "uniqueItems",
]);

export interface OpenAIStructuredSchemaIssue {
  code: string;
  path: string;
}

export interface OpenAIStructuredSchemaAudit {
  issues: OpenAIStructuredSchemaIssue[];
  objectPropertyCount: number;
  maximumNestingDepth: number;
  enumValueCount: number;
}

export class OpenAIStructuredSchemaCompatibilityError extends Error {
  constructor(readonly audit: OpenAIStructuredSchemaAudit) {
    super("Structured Output schema is not compatible with OpenAI strict mode.");
    this.name = "OpenAIStructuredSchemaCompatibilityError";
  }
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function auditOpenAIStructuredOutputSchema(
  raw: Record<string, unknown>,
): OpenAIStructuredSchemaAudit {
  const issues: OpenAIStructuredSchemaIssue[] = [];
  let objectPropertyCount = 0;
  let maximumNestingDepth = 0;
  let enumValueCount = 0;

  if (raw.type !== "object") issues.push({ code: "ROOT_MUST_BE_OBJECT", path: "$" });
  if (Object.hasOwn(raw, "anyOf")) issues.push({ code: "ROOT_ANY_OF_UNSUPPORTED", path: "$" });

  const visit = (value: unknown, path: string, depth: number): void => {
    const schema = objectValue(value);
    if (!schema) return;
    maximumNestingDepth = Math.max(maximumNestingDepth, depth);
    for (const keyword of unsupportedKeywords) {
      if (Object.hasOwn(schema, keyword)) {
        issues.push({ code: `UNSUPPORTED_KEYWORD_${keyword.toUpperCase()}`, path });
      }
    }
    if (schema.type === "object") {
      if (schema.additionalProperties !== false) {
        issues.push({ code: "ADDITIONAL_PROPERTIES_MUST_BE_FALSE", path });
      }
      const properties = objectValue(schema.properties) ?? {};
      const keys = Object.keys(properties);
      objectPropertyCount += keys.length;
      const required = new Set(Array.isArray(schema.required) ? schema.required : []);
      for (const key of keys) {
        if (!required.has(key)) {
          issues.push({ code: "ALL_PROPERTIES_MUST_BE_REQUIRED", path: `${path}.properties.${key}` });
        }
        visit(properties[key], `${path}.properties.${key}`, depth + 1);
      }
    }
    if (Array.isArray(schema.enum)) enumValueCount += schema.enum.length;
    if (schema.items) visit(schema.items, `${path}.items`, depth + 1);
    if (Array.isArray(schema.anyOf)) {
      schema.anyOf.forEach((item, index) => visit(item, `${path}.anyOf[${index}]`, depth + 1));
    }
    const definitions = objectValue(schema.$defs);
    if (definitions) {
      for (const [name, definition] of Object.entries(definitions)) {
        visit(definition, `${path}.$defs.${name}`, 1);
      }
    }
  };
  visit(raw, "$", 1);
  if (objectPropertyCount > 5_000) {
    issues.push({ code: "PROPERTY_LIMIT_EXCEEDED", path: "$" });
  }
  if (maximumNestingDepth > 10) {
    issues.push({ code: "NESTING_LIMIT_EXCEEDED", path: "$" });
  }
  if (enumValueCount > 1_000) {
    issues.push({ code: "ENUM_LIMIT_EXCEEDED", path: "$" });
  }
  return { issues, objectPropertyCount, maximumNestingDepth, enumValueCount };
}

export function assertOpenAIStructuredOutputSchema(
  raw: Record<string, unknown>,
): OpenAIStructuredSchemaAudit {
  const audit = auditOpenAIStructuredOutputSchema(raw);
  if (audit.issues.length > 0) throw new OpenAIStructuredSchemaCompatibilityError(audit);
  return audit;
}

export function toOpenAIStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const converted = z.toJSONSchema(schema) as Record<string, unknown>;
  // This annotation is not part of the model's output contract.
  delete converted.$schema;
  assertOpenAIStructuredOutputSchema(converted);
  return converted;
}
