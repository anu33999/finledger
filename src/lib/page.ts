export type SP = Promise<Record<string, string | string[] | undefined>>;
/** First value of a query parameter as a string. */
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
