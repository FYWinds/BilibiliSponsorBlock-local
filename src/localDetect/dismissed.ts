import type { LocalDetectRange } from "./types";

export interface DismissedEntry {
    ranges: [number, number][];
    updatedAt: number;
}

/** "误判" ranges per cid, kept in local storage. */
export type DismissedStore = Record<string, DismissedEntry>;

export const MAX_DISMISSED_VIDEOS = 200;
export const MAX_DISMISSED_RANGES = 50;

export function dismissedRangesFor(store: DismissedStore | undefined, cid: string): LocalDetectRange[] {
    return (store?.[cid]?.ranges ?? []).map(([start, end]) => ({ start, end }));
}

/** Adds ranges for `cid`, keeping the newest entries within both caps. */
export function withDismissedRanges(store: DismissedStore | undefined, cid: string,
    ranges: readonly LocalDetectRange[], now: number): DismissedStore {
    const next: DismissedStore = { ...store };
    next[cid] = {
        ranges: [...(next[cid]?.ranges ?? []), ...ranges.map(({ start, end }): [number, number] => [start, end])]
            .slice(-MAX_DISMISSED_RANGES),
        updatedAt: now,
    };
    const cids = Object.keys(next);
    if (cids.length > MAX_DISMISSED_VIDEOS) {
        cids.sort((a, b) => next[a].updatedAt - next[b].updatedAt)
            .slice(0, cids.length - MAX_DISMISSED_VIDEOS)
            .forEach(old => delete next[old]);
    }
    return next;
}
