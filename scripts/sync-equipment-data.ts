import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Syncs a trimmed OSRS equipment dataset (item id, name, slot, combat bonuses) into
 * data/equipment/equipment.json, for routes/equipment.ts to serve and the frontend's gear picker
 * to compute bonuses/splash-safety entirely client-side.
 *
 * No item metadata like this exists anywhere else in this codebase or backend — routes/items.ts
 * only maps a numeric item id to a rendered icon (see render-item-icons.ts), with no name, slot,
 * or bonus data attached. Sourcing that from scratch (e.g. scraping the OSRS Wiki's Bucket query
 * API directly) turned out to need a lot of custom machinery — pagination around a 5000-row cap,
 * no working cross-bucket join, per-page dedupe — for data that already exists, maintained,
 * elsewhere.
 *
 * Source: DayV-git/osrsreboxed-db's docs/items-complete.json, a single JSON (~37MB) keyed by
 * item id, already joining item identity and equipment bonuses per record. This is a fork of
 * 0xNeffarion/osrsreboxed-db (itself a fork of the now-archived osrsbox/osrsbox-db) — the
 * "official" 0xNeffarion fork has gone stale (no push since 2025-01-07 despite its README still
 * claiming weekly updates), while the DayV-git fork is the one actually being kept current. If
 * this fork also goes quiet, check whether maintenance has moved again before re-pointing here.
 *
 * Also writes data/equipment/items.json, a slimmer id+name list of every item (not just
 * equipable ones), served by routes/items.ts's GET /items for the gear picker's inventory mode.
 *
 * Usage:
 *   npm run sync-equipment-data              # skips the download if the source hasn't changed
 *   npm run sync-equipment-data -- --force    # re-download and re-sync regardless
 */

const GITHUB_REPO = 'DayV-git/osrsreboxed-db';
const SOURCE_PATH = 'docs/items-complete.json';
const SOURCE_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/master/${SOURCE_PATH}`;
const LATEST_COMMIT_URL = `https://api.github.com/repos/${GITHUB_REPO}/commits?path=${SOURCE_PATH}&per_page=1`;

const OUT_DIR = path.resolve(__dirname, '..', 'data', 'equipment');
const OUT_FILE = path.join(OUT_DIR, 'equipment.json');
const ITEM_LIST_FILE = path.join(OUT_DIR, 'items.json');
const ICONS_DIR = path.resolve(__dirname, '..', 'data', 'item-icons');
const VERSION_FILE = path.join(OUT_DIR, 'source-version.txt');

const forceArg = process.argv.includes('--force');

type EquipmentSlot =
  | 'head'
  | 'cape'
  | 'neck'
  | 'weapon'
  | 'body'
  | 'shield'
  | 'legs'
  | 'hands'
  | 'feet'
  | 'ring'
  | 'ammo';

const KNOWN_SLOTS: ReadonlySet<string> = new Set<EquipmentSlot>([
  'head',
  'cape',
  'neck',
  'weapon',
  'body',
  'shield',
  'legs',
  'hands',
  'feet',
  'ring',
  'ammo',
]);

interface EquipmentItem {
  id: number;
  name: string;
  slot: EquipmentSlot;
  isTwoHanded: boolean;
  bonuses: {
    stabAttack: number;
    slashAttack: number;
    crushAttack: number;
    rangeAttack: number;
    magicAttack: number;
    stabDefence: number;
    slashDefence: number;
    crushDefence: number;
    rangeDefence: number;
    magicDefence: number;
    strength: number;
    rangedStrength: number;
    prayer: number;
    magicDamage: number;
  };
}

// Only the fields we actually read from each source record — items-complete.json entries carry
// many more (examine text, release date, a base64 icon, ...) that we deliberately don't keep.
interface SourceItem {
  id: number;
  name: string;
  equipable_by_player?: boolean;
  duplicate?: boolean;
  placeholder?: boolean;
  noted?: boolean;
  stackable?: boolean;
  equipment?: {
    attack_stab: number;
    attack_slash: number;
    attack_crush: number;
    attack_magic: number;
    attack_ranged: number;
    defence_stab: number;
    defence_slash: number;
    defence_crush: number;
    defence_magic: number;
    defence_ranged: number;
    melee_strength: number;
    ranged_strength: number;
    magic_damage: number;
    prayer: number;
    slot: string;
  };
}

async function resolveLatestCommitSha(): Promise<string> {
  const response = await fetch(LATEST_COMMIT_URL, {
    headers: { 'User-Agent': 'ardy-host-sync-equipment-data' },
  });
  if (!response.ok) {
    throw new Error(`GitHub API returned ${response.status} for ${LATEST_COMMIT_URL}`);
  }
  const commits: Array<{ sha: string }> = await response.json();
  if (!commits[0]?.sha) {
    throw new Error(`No commits found for ${SOURCE_PATH} in ${GITHUB_REPO}`);
  }
  return commits[0].sha;
}

function readStoredVersion(): string | null {
  if (!existsSync(VERSION_FILE)) return null;
  return readFileSync(VERSION_FILE, 'utf8').trim() || null;
}

async function downloadSource(): Promise<Record<string, SourceItem>> {
  console.log(`Downloading ${SOURCE_URL} (~37MB)...`);
  const response = await fetch(SOURCE_URL);
  if (!response.ok) {
    throw new Error(`Failed to download items-complete.json: ${response.status}`);
  }
  return (await response.json()) as Record<string, SourceItem>;
}

// items-complete.json marks two-handed weapons with equipment_slot '2h' (confirmed against a
// live sample during planning) — also tolerating 'weapon2h' in case that naming shifts between
// snapshots, since either way it means the same thing: weapon slot, shield slot blocked.
function mapSlot(rawSlot: string): { slot: EquipmentSlot; isTwoHanded: boolean } | null {
  if (rawSlot === '2h' || rawSlot === 'weapon2h') {
    return { slot: 'weapon', isTwoHanded: true };
  }
  if (KNOWN_SLOTS.has(rawSlot)) {
    return { slot: rawSlot as EquipmentSlot, isTwoHanded: false };
  }
  return null;
}

function buildDataset(source: Record<string, SourceItem>): EquipmentItem[] {
  const items: EquipmentItem[] = [];
  let skippedUnknownSlot = 0;

  for (const raw of Object.values(source)) {
    if (!raw.equipable_by_player || !raw.equipment) continue;
    if (raw.duplicate || raw.placeholder) continue;
    if (!Number.isInteger(raw.id)) continue;

    const mapped = mapSlot(raw.equipment.slot);
    if (!mapped) {
      skippedUnknownSlot += 1;
      continue;
    }

    items.push({
      id: raw.id,
      name: raw.name,
      slot: mapped.slot,
      isTwoHanded: mapped.isTwoHanded,
      bonuses: {
        stabAttack: raw.equipment.attack_stab,
        slashAttack: raw.equipment.attack_slash,
        crushAttack: raw.equipment.attack_crush,
        rangeAttack: raw.equipment.attack_ranged,
        magicAttack: raw.equipment.attack_magic,
        stabDefence: raw.equipment.defence_stab,
        slashDefence: raw.equipment.defence_slash,
        crushDefence: raw.equipment.defence_crush,
        rangeDefence: raw.equipment.defence_ranged,
        magicDefence: raw.equipment.defence_magic,
        strength: raw.equipment.melee_strength,
        rangedStrength: raw.equipment.ranged_strength,
        prayer: raw.equipment.prayer,
        magicDamage: raw.equipment.magic_damage,
      },
    });
  }

  if (skippedUnknownSlot > 0) {
    console.warn(`Skipped ${skippedUnknownSlot} equipable item(s) with an unrecognized slot value.`);
  }

  return dedupeCosmeticVariants(items);
}

// items-complete.json's own `duplicate` flag only catches exact data-entry duplicates, not the
// much larger case of genuinely separate item ids that are purely cosmetic recolors of each
// other (e.g. "Rune kiteshield" alone has 17 ids for different heraldry devices, all with
// byte-identical bonuses) — those would otherwise flood the gear picker's item search with
// near-useless repeats of the same name. Collapse any group sharing the same name, slot, and
// bonuses down to a single entry (keeping the lowest id, which is consistently the base/default
// tradeable version rather than a quest/event-reward variant with a later id). Items that share a
// name but genuinely differ in bonuses (e.g. barrows armor's degraded-charge states) are real,
// distinct items and are deliberately left alone — only true stat-for-stat duplicates collapse.
function dedupeCosmeticVariants(items: EquipmentItem[]): EquipmentItem[] {
  const bestByKey = new Map<string, EquipmentItem>();
  for (const item of items) {
    const key = `${item.slot}|${item.name}|${item.isTwoHanded}|${JSON.stringify(item.bonuses)}`;
    const existing = bestByKey.get(key);
    if (!existing || item.id < existing.id) bestByKey.set(key, item);
  }

  const deduped = [...bestByKey.values()];
  const removed = items.length - deduped.length;
  if (removed > 0) {
    console.log(`Collapsed ${removed} cosmetic/id-only duplicate(s) sharing a name, slot, and bonuses.`);
  }
  return deduped;

  items.sort((a, b) => a.id - b.id);
  return items;
}

interface ListedItem {
  id: number;
  name: string;
  stackable?: true;
}

// Every named, real (non-noted, non-placeholder) item, for the gear picker's inventory mode —
// which, unlike the equipment slots, can hold anything (food, runes, potions, tools...). Only id
// and name are kept, plus `stackable` (only written when true) so the picker knows which items
// carry a quantity; the picker has no use for anything else. Items sharing a name collapse to the
// lowest id, same reasoning as dedupeCosmeticVariants above. When data/item-icons/ is populated
// (it isn't in a fresh checkout — see render-item-icons.ts) items without a rendered icon are
// dropped too, so every listed item can actually be drawn.
function buildItemList(source: Record<string, SourceItem>): ListedItem[] {
  const hasLocalIcons = existsSync(ICONS_DIR) && readdirSync(ICONS_DIR).length > 0;
  const lowestIdByName = new Map<string, ListedItem>();

  for (const raw of Object.values(source)) {
    if (raw.duplicate || raw.placeholder || raw.noted) continue;
    if (!Number.isInteger(raw.id) || !raw.name || raw.name === 'null') continue;
    if (hasLocalIcons && !existsSync(path.join(ICONS_DIR, `${raw.id}.png`))) continue;

    const existing = lowestIdByName.get(raw.name);
    if (!existing || raw.id < existing.id) lowestIdByName.set(raw.name, raw.stackable ? { id: raw.id, name: raw.name, stackable: true } : { id: raw.id, name: raw.name });
  }

  return [...lowestIdByName.values()].sort((a, b) => a.id - b.id);
}

async function main(): Promise<void> {
  console.log('Checking latest commit for items-complete.json on GitHub...');
  const latestSha = await resolveLatestCommitSha();
  const storedSha = readStoredVersion();

  if (!forceArg && storedSha === latestSha && existsSync(ITEM_LIST_FILE)) {
    console.log(`Source unchanged since last sync (commit ${latestSha.slice(0, 12)}) — skipping download.`);
    return;
  }

  console.log(
    storedSha === null
      ? 'No previous sync recorded — syncing from scratch.'
      : `Source changed since last sync (${storedSha.slice(0, 12)} -> ${latestSha.slice(0, 12)}) — re-syncing.`,
  );

  const source = await downloadSource();
  const items = buildDataset(source);
  if (items.length === 0) {
    throw new Error('No equipable items found in the downloaded dataset — refusing to write an empty file.');
  }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_FILE, JSON.stringify({ items, sourceVersion: latestSha }, null, 2));
  writeFileSync(VERSION_FILE, latestSha);

  console.log(`Wrote ${items.length} equipment items to ${OUT_FILE}`);

  const itemList = buildItemList(source);
  writeFileSync(ITEM_LIST_FILE, JSON.stringify({ items: itemList, sourceVersion: latestSha }));
  console.log(`Wrote ${itemList.length} items to ${ITEM_LIST_FILE}`);
}

main().catch((error) => {
  console.error('Error:', error);
  process.exitCode = 1;
});
