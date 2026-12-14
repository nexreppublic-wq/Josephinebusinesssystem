export class ProductionPromptSkill {
  constructor({ productionPackageBuilder }) {
    this.builder = productionPackageBuilder;
  }

  createCanonicalPackage(input) {
    return this.builder.build(input);
  }

  describeContract() {
    return {
      output: "CANONICAL_PRODUCTION_PACKAGE",
      toolAgnostic: true,
      invokesProductionTool: false,
      consumesCredits: false,
      createsAsset: false,
      requiredNextApprovalGate: "C_PRODUCTION"
    };
  }
}
