const SHORTENER_API_URL = process.env.SHORTENER_API_URL;
const SHORTENER_API_KEY = process.env.SHORTENER_API_KEY;
const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5173';
const SHORTENER_TIMEOUT_MS = 2500;

export function sceneLongUrl(slug: string): string {
  return `${FRONTEND_URL}/tools/npc-walk?scene=${slug}`;
}

/**
 * Asks Ardy-Host-URL-shortener for a short link to a stored scene. Same contract as
 * generateSetupLink() in routes/auth.ts: unconfigured or failing shortener means the (already
 * short) long URL is returned instead, never an error.
 */
export async function shortenSceneLink(slug: string): Promise<string> {
  const longUrl = sceneLongUrl(slug);
  if (!SHORTENER_API_URL || !SHORTENER_API_KEY) return longUrl;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SHORTENER_TIMEOUT_MS);
  try {
    const response = await fetch(SHORTENER_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': SHORTENER_API_KEY },
      body: JSON.stringify({ url: longUrl }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`shortener responded ${response.status}`);
    const data = (await response.json()) as { shortUrl?: string };
    if (!data.shortUrl) throw new Error('shortener response missing shortUrl');
    return data.shortUrl;
  } catch (err) {
    console.error('shortenSceneLink: falling back to long URL, shortener call failed:', err);
    return longUrl;
  } finally {
    clearTimeout(timeout);
  }
}
