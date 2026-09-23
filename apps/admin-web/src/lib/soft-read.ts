export interface SoftRead<T> {
  value: T | null;
  error: unknown;
}

/**
 * A read whose refusal costs one section rather than the whole screen.
 *
 * A screen is usually several unrelated queries, and the permission matrix
 * does not hand the same set to everybody — a senior technician may read SOS
 * calls and is refused overages outright. Inside a `Promise.all` the first
 * rejection throws away the other results, so somebody entitled to most of a
 * screen would be shown a refusal instead of it. A failure here becomes a
 * null, and a null leaves its section out or shows the reason in its place.
 *
 * The error is kept beside the null so the screen can still say *why* when
 * every read failed at once, which is the API being unreachable rather than a
 * permission, and deserves the reason rather than an empty page.
 */
export async function softRead<T>(work: () => Promise<T>): Promise<SoftRead<T>> {
  try {
    return { value: await work(), error: null };
  } catch (error) {
    return { value: null, error };
  }
}
