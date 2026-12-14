import type { ModelProviderAdapter, ModelProviderRequest } from "./model-provider.adapter.js";

export class ControlledTestProviderAdapter implements ModelProviderAdapter {
  readonly providerKey = "controlled-test";
  readonly modelKey = "deterministic-fixture";

  constructor(readonly responseFactory: (request: ModelProviderRequest) => unknown) {}

  async generateStructured(request: ModelProviderRequest): Promise<unknown> {
    return this.responseFactory(request);
  }
}
