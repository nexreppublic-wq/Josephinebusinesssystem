import {
  loadOpenAIResponsesProviderConfig,
  OpenAIResponsesProviderAdapter,
} from "../../agent-runtime/providers/openai-responses-provider.adapter.js";
import type {
  AdvisoryProviderAdapter,
  AdvisoryProviderDefinition,
  AdvisoryProviderFactory,
} from "./advisory-provider.adapter.js";
import type {ApplicationDatabase} from '../../../database/database.js';
import {StudentPersonalizationService} from '../../working-preferences/student-personalization.service.js';
import {studentDefaultModel,studentScopedModelEnvironment} from '../../provider-connection/student-model-catalog.js';
import {employeePresentationRequest} from '../../working-preferences/employee-presentation-request.js';

export class ConfiguredAdvisoryProviderFactory implements AdvisoryProviderFactory {
  constructor(
    readonly environment: Readonly<Record<string, string | undefined>> = process.env,
    readonly database?:ApplicationDatabase,
  ) {}

  create(definition: AdvisoryProviderDefinition): AdvisoryProviderAdapter {
    let adapter:OpenAIResponsesProviderAdapter|null=null;
    const build=async()=>{const scoped=this.database?await new StudentPersonalizationService(this.database).environment(definition.agentId,this.environment):studentScopedModelEnvironment(this.environment,studentDefaultModel(definition.agentId));
    const config = loadOpenAIResponsesProviderConfig(
      definition.structuredOutputName,
      definition.structuredOutputSchema,
      scoped,
    );
    return new OpenAIResponsesProviderAdapter({
      ...config,
      maxOutputTokens:4096,maxInputTokens:128000,maxTaskCostUsd:.5,
      usageExecutionContext: {
        category: "business",
        purpose: `owner-strategy:${definition.contributionType}`,
      },
      // The advisory runtime persists the correlated record transactionally in
      // the existing Usage Ledger after every controlled/real provider outcome.
      usageSink: async () => undefined,
    });};
    const database=this.database;
    return {providerKey:'openai',get modelKey(){return adapter?.modelKey??studentDefaultModel(definition.agentId);},get lastResponseMetrics(){return adapter?.lastResponseMetrics??null;},get lastUsageRecord(){return adapter?.lastUsageRecord??null;},async generateStructured(request){adapter=await build();return adapter.generateStructured(database?await employeePresentationRequest(request,definition.agentId,new StudentPersonalizationService(database)):request);}};
  }
}

