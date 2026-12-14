export type MetaBoundaryRead = "CONNECTED" | "CONNECTING" | "NOT_CONNECTED" | "NEEDS_RECONNECT" | "PERMISSION_LIMITED" | "ERROR" | "UNAVAILABLE";
export type MetaBoundary = { read: MetaBoundaryRead; write: "CONTROLLED_WRITE_PAUSED_ONLY" | "NOT_CONFIGURED"; launch: "NOT_OPEN" };
export declare const META_BOUNDARY_READ_STATES: readonly Exclude<MetaBoundaryRead, "UNAVAILABLE">[];
export declare function metaExecutionBoundary(connection: unknown, server: unknown): MetaBoundary;
export declare function readMetaConnection(fetchImpl?: typeof fetch): Promise<Record<string, unknown> | null>;
