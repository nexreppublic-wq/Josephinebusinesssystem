export class DeploymentError extends Error { constructor(code: string); }
export interface DeploymentConfiguration {
  root: string; projectId: string; environmentId: string; serviceId: string; port: number; username: string; ownerSetupEmail?: string; publicOrigin: string;
  paths: { database: string; assets: string; usageOutbox: string; license: string; privateConfig: string; temporary: string };
  environment: Record<string, string>;
}
export function deploymentConfiguration(env: Record<string, string | undefined>, appRoot: string): DeploymentConfiguration;
export function mountTableContains(text: string, path: string): boolean;
