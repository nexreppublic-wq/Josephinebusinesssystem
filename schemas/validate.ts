import { ZodError } from "zod";

import {
  contractSchemas,
  type ContractName,
  type ContractOutput,
} from "./registry.js";

export class ContractValidationError extends Error {
  readonly contractName: ContractName;
  readonly issues: ZodError["issues"];

  constructor(contractName: ContractName, error: ZodError) {
    super(`Contract validation failed for ${contractName}.`);
    this.name = "ContractValidationError";
    this.contractName = contractName;
    this.issues = error.issues;
  }
}

export function validateContract<Name extends ContractName>(
  contractName: Name,
  input: unknown,
): ContractOutput<Name> {
  const result = contractSchemas[contractName].safeParse(input);
  if (!result.success) {
    throw new ContractValidationError(contractName, result.error);
  }
  return result.data as ContractOutput<Name>;
}

export function safeValidateContract<Name extends ContractName>(
  contractName: Name,
  input: unknown,
) {
  return contractSchemas[contractName].safeParse(input);
}

