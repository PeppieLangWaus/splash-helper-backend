/**
 * Grand Exchange price lookups, backed by the OSRS Wiki's public real-time prices API
 * (https://prices.runescape.wiki/api/v1/osrs/latest). That API asks callers to identify
 * themselves via User-Agent and not poll more than once a minute — this fetches the *entire*
 * latest snapshot (one request covers every item in the game) into an in-memory cache refreshed
 * at most once a minute, so any number of per-item lookups through getItemPrices() below cost
 * the Wiki nothing extra.
 */

const LATEST_PRICES_URL = 'https://prices.runescape.wiki/api/v1/osrs/latest';
const USER_AGENT = 'SplashHelper/1.0 (+https://splasher.help)';
const CACHE_TTL_MS = 60_000;

interface WikiPricePoint {
  high: number | null;
  highTime?: number;
  low: number | null;
  lowTime?: number;
}

interface WikiLatestResponse {
  data: Record<string, WikiPricePoint>;
}

let cache: { data: Record<string, WikiPricePoint>; fetchedAt: number } | null = null;
// Coalesces concurrent refreshes into one upstream request rather than one per caller.
let inFlight: Promise<Record<string, WikiPricePoint>> | null = null;

async function fetchLatestSnapshot(): Promise<Record<string, WikiPricePoint>> {
  const res = await fetch(LATEST_PRICES_URL, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`OSRS Wiki prices API responded ${res.status}`);
  const body = (await res.json()) as WikiLatestResponse;
  return body.data ?? {};
}

async function getSnapshot(): Promise<Record<string, WikiPricePoint>> {
  if (cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) return cache.data;
  if (!inFlight) {
    inFlight = fetchLatestSnapshot()
      .then((data) => {
        cache = { data, fetchedAt: Date.now() };
        return data;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** A single "current price" for an item — the average of the Wiki's most recent high/low trade
 *  prices, whichever side is available if only one is, or null if the item isn't tradeable (or
 *  has no recent trade data at all). */
function priceFromPoint(point: WikiPricePoint | undefined): number | null {
  if (!point) return null;
  const { high, low } = point;
  if (high != null && low != null) return Math.round((high + low) / 2);
  return high ?? low ?? null;
}

/** Looks up current GE prices for a set of item ids. Falls back to `null` for every id (rather
 *  than throwing) if the upstream snapshot fetch fails, so a Wiki outage degrades to "price
 *  unknown" instead of breaking whatever's asking for a loadout's cost. */
export async function getItemPrices(ids: number[]): Promise<Record<number, number | null>> {
  let snapshot: Record<string, WikiPricePoint>;
  try {
    snapshot = await getSnapshot();
  } catch (err) {
    console.error('Failed to fetch OSRS Wiki GE prices:', err);
    return Object.fromEntries(ids.map((id) => [id, null]));
  }
  return Object.fromEntries(ids.map((id) => [id, priceFromPoint(snapshot[String(id)])]));
}
