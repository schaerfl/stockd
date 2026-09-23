import { CHANGELOG, type ChangelogEntry } from '../changelog';

// -v2 because versioning restarted at 0.1.0: a device still holding a 1.x
// value would compare every future release as older and never show the modal.
export const CHANGELOG_SEEN_KEY = 'stockd-changelog-seen-v2';

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.');
  const pb = b.split('.');
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = parseInt(pa[i] ?? '', 10) || 0;
    const nb = parseInt(pb[i] ?? '', 10) || 0;
    if (na !== nb) return na < nb ? -1 : 1;
  }
  return 0;
}

const VERSION_RE = /^\d+(\.\d+)*$/;

// Takes the entry list explicitly so the multi-release cases stay testable —
// there is only ever one entry in CHANGELOG right after a release, which would
// make assertions about ordering and pruning pass vacuously.
export function selectEntries(entries: ChangelogEntry[], seen: string | null): ChangelogEntry[] {
  if (entries.length === 0) return [];
  // No stored version (new user, or a user predating this feature) and values
  // that are not a version at all both collapse to the newest entry only —
  // never the full history. A well-formed version is trusted even when its own
  // entry has since been pruned from the array, so someone returning after
  // several releases still sees every one of them.
  if (!seen || !VERSION_RE.test(seen)) return [entries[0]];
  return entries.filter((e) => compareVersions(e.version, seen) > 0);
}

export function entriesSince(seen: string | null): ChangelogEntry[] {
  return selectEntries(CHANGELOG, seen);
}
