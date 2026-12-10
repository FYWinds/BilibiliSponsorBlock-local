import { ActionType, SponsorTime } from "../types";
import type { LocalDetectCategory, LocalDetectRange, LocalDetectSegment } from "./types";

/** A model segment at least half covered by known ranges is a duplicate. */
export const MAX_COVERAGE = 0.5;
/** Residual pieces shorter than this are boundary disagreement (model start MAE ≈ 3 s). */
export const MIN_RESIDUAL_SECONDS = 5;
/** Segments spanning this share of the video are never skipped automatically. */
export const FULL_VIDEO_RATIO = 0.75;
/** Updates overlapping a previous emission this much keep its UUID. */
export const IDENTITY_IOU = 0.5;
const MAX_IDENTITIES = 200;

export interface LocalModelIdentity extends LocalDetectRange {
    uuid: string;
}

export interface MergedLocalSegment extends LocalDetectRange {
    uuid: string;
    category: LocalDetectCategory;
    confidence: number;
    fullVideoGuard: boolean;
}

export interface MergeInput {
    cid: string;
    /** Video duration in seconds; 0 when unknown (disables the full-video guard). */
    duration: number;
    model: readonly LocalDetectSegment[];
    /** Every range the server, drafts or the user already spoke about (S ∪ D). */
    covered: readonly LocalDetectRange[];
    /** Identities emitted earlier for this cid. */
    identities: readonly LocalModelIdentity[];
    nextSeq: number;
}

export interface MergeOutput {
    segments: MergedLocalSegment[];
    identities: LocalModelIdentity[];
    nextSeq: number;
}

function isRange(range: LocalDetectRange): boolean {
    return Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start;
}

/** Sorted, disjoint union of the valid ranges. */
export function unionRanges(ranges: readonly LocalDetectRange[]): LocalDetectRange[] {
    const union: LocalDetectRange[] = [];
    for (const range of ranges.filter(isRange).sort((a, b) => a.start - b.start)) {
        const last = union[union.length - 1];
        if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
        else union.push({ start: range.start, end: range.end });
    }
    return union;
}

/**
 * S ∪ D: every skip or mute range already known for the cid, plus the user's "误判" ranges.
 * Hidden and downvoted segments count too, so the model cannot revive what the user rejected.
 */
export function knownRanges(segments: readonly Pick<SponsorTime, "segment" | "actionType">[],
    dismissed: readonly LocalDetectRange[]): LocalDetectRange[] {
    return [
        ...segments.filter(({ segment, actionType }) => segment.length === 2 &&
            (actionType === ActionType.Skip || actionType === ActionType.Mute))
            .map(({ segment: [start, end] }) => ({ start, end })),
        ...dismissed,
    ];
}

function overlap(a: LocalDetectRange, b: LocalDetectRange): number {
    return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

export function intersectionOverUnion(a: LocalDetectRange, b: LocalDetectRange): number {
    const intersection = overlap(a, b);
    const union = a.end - a.start + (b.end - b.start) - intersection;
    return union > 0 ? intersection / union : 0;
}

/** `range` minus a sorted, disjoint union. */
function subtract(range: LocalDetectRange, union: readonly LocalDetectRange[]): LocalDetectRange[] {
    const pieces: LocalDetectRange[] = [];
    let cursor = range.start;
    for (const covered of union) {
        if (covered.end <= cursor) continue;
        if (covered.start >= range.end) break;
        if (covered.start > cursor) pieces.push({ start: cursor, end: covered.start });
        cursor = covered.end;
        if (cursor >= range.end) return pieces;
    }
    pieces.push({ start: cursor, end: range.end });
    return pieces;
}

/**
 * Server segments own every range they cover; the model only fills gaps. Kept pieces get a
 * stable UUID: a piece overlapping an earlier emission by IoU ≥ 0.5 inherits its UUID, so
 * boundary updates do not restart rule-engine visits.
 */
export function mergeLocalModelSegments(input: MergeInput): MergeOutput {
    const union = unionRanges(input.covered);
    const pieces: Omit<MergedLocalSegment, "uuid">[] = [];
    for (const segment of input.model) {
        if (!isRange(segment)) continue;
        const length = segment.end - segment.start;
        const covered = union.reduce((sum, range) => sum + overlap(segment, range), 0);
        if (covered / length >= MAX_COVERAGE) continue;
        const fullVideoGuard = input.duration > 0 && length >= FULL_VIDEO_RATIO * input.duration;
        for (const piece of subtract(segment, union)) {
            if (piece.end - piece.start < MIN_RESIDUAL_SECONDS) continue;
            pieces.push({ ...piece, category: segment.category, confidence: segment.confidence, fullVideoGuard });
        }
    }
    pieces.sort((a, b) => a.start - b.start || a.end - b.end);

    // Best matches first; each identity and each piece is used at most once.
    const matches = pieces.flatMap((piece, pieceIndex) => input.identities.map((identity, identityIndex) =>
        ({ pieceIndex, identityIndex, score: intersectionOverUnion(piece, identity) })))
        .filter(match => match.score >= IDENTITY_IOU)
        .sort((a, b) => b.score - a.score);
    const uuids: (string | undefined)[] = new Array(pieces.length);
    const usedIdentities = new Set<number>();
    for (const { pieceIndex, identityIndex } of matches) {
        if (uuids[pieceIndex] !== undefined || usedIdentities.has(identityIndex)) continue;
        uuids[pieceIndex] = input.identities[identityIndex].uuid;
        usedIdentities.add(identityIndex);
    }

    let nextSeq = input.nextSeq;
    const segments = pieces.map((piece, index) => ({ ...piece, uuid: uuids[index] ?? `lm-${input.cid}-${nextSeq++}` }));
    const identities = [
        ...input.identities.filter((_, index) => !usedIdentities.has(index)),
        ...segments.map(({ uuid, start, end }) => ({ uuid, start, end })),
    ].slice(-MAX_IDENTITIES);
    return { segments, identities, nextSeq };
}
