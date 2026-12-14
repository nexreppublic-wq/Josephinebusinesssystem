export function validTimezone(value: unknown): boolean;
export function resolveGreetingTimezone(configured?: string, browserTimezone?: string): string;
export function greetingTime(now?: Date, configured?: string, browserTimezone?: string): { timezone: string; hour: number; key: string };
