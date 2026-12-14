export class WorkflowNotFoundError extends Error {
  constructor(entity: string, id: string) {
    super(`${entity} ${id} was not found.`);
    this.name = "WorkflowNotFoundError";
  }
}

export class InvalidStateTransitionError extends Error {
  constructor(entity: string, from: string, to: string) {
    super(`Invalid ${entity} state transition: ${from} -> ${to}.`);
    this.name = "InvalidStateTransitionError";
  }
}

export class WorkflowAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowAuthorizationError";
  }
}

export class ApprovalGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalGateError";
  }
}

export class DuplicateWorkflowActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DuplicateWorkflowActionError";
  }
}

