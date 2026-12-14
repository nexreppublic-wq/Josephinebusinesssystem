export function isNearChatBottom(element: { scrollHeight: number; scrollTop: number; clientHeight: number }, threshold?: number): boolean;
export function createChatFollowController(
  history: { scrollHeight: number; scrollTop: number; clientHeight: number; addEventListener(type: string, callback: () => void, options?: unknown): void; removeEventListener(type: string, callback: () => void): void },
  indicator: { hidden: boolean; addEventListener(type: string, callback: () => void): void },
  threshold?: number,
): {
  isFollowing(): boolean;
  afterRender(options?: { force?: boolean; hasNewContent?: boolean }): void;
  scrollLatest(): void;
  destroy(): void;
};
