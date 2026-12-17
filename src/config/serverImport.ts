import { normalizeServerAddress } from "./serverConfig";

export const SERVER_IMPORT_MAX_BYTES = 64 * 1024;
export const SERVER_IMPORT_TIMEOUT_MS = 10_000;
export const COMMUNITY_SERVER_CONFIG_URL = "https://nkbe.top/bilisponsorblock/servers.v4.json";
export const OFFICIAL_MIRROR_NODES_URL = "https://bsb.prts.cc/api/mirror/nodes";

export type ServerNodeMode = "" | "read-write" | "upstream-first" | "read-only";
export type ServerCatalogRole = "primary" | "mirror";

export interface ServerReferenceLatency {
    approxLatencyMs: number;
    checkedAt: string;
    measuredFrom: string;
}

export interface ServerNodeMetadata {
    role?: ServerCatalogRole;
    audited?: boolean;
    region?: string;
    mode?: ServerNodeMode;
    upstreamUrl?: string;
    providerName?: string;
    providerUrl?: string;
    referenceLatency?: ServerReferenceLatency;
}

export interface ParsedServerImport {
    primary: string;
    mirrors: string[];
    metadata?: Record<string, ServerNodeMetadata>;
}

const VALID_SERVER_MODES = new Set<ServerNodeMode>(["", "read-write", "upstream-first", "read-only"]);

export function normalizeImportServerUrl(raw: string): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 2048) return null;

    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return null;
    }

    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname) {
        return null;
    }
    if (url.username || url.password || url.search || url.hash) {
        return null;
    }

    return normalizeServerAddress(`${url.origin}${url.pathname === "/" ? "" : url.pathname}`);
}

export function isServerConfigUrl(raw: string): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || /\s/.test(trimmed)) return null;

    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return null;
    }

    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname) {
        return null;
    }
    if (url.username || url.password) {
        return null;
    }
    const lowerPath = url.pathname.replace(/\/+$/, "").toLowerCase();
    if (
        !lowerPath.endsWith(".json") &&
        !lowerPath.endsWith("/api/mirror/nodes") &&
        !lowerPath.endsWith("/api/mirror/list")
    ) {
        return null;
    }

    return url.toString();
}

function buildResult(addresses: unknown[]): ParsedServerImport | null {
    if (addresses.length === 0) return null;

    const normalized: string[] = [];
    for (const item of addresses) {
        if (typeof item !== "string") return null;
        const address = normalizeImportServerUrl(item);
        if (!address) return null;
        normalized.push(address);
    }

    const primary = normalized[0];
    const mirrors = [...new Set(normalized.slice(1))].filter((address) => address !== primary);
    return { primary, mirrors };
}

function parseReferenceLatency(raw: unknown): ServerReferenceLatency | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const candidate = raw as {
        approxLatencyMs?: unknown;
        checkedAt?: unknown;
        measuredFrom?: unknown;
    };
    if (
        typeof candidate.approxLatencyMs !== "number" ||
        !Number.isFinite(candidate.approxLatencyMs) ||
        candidate.approxLatencyMs < 0
    ) {
        return undefined;
    }
    return {
        approxLatencyMs: Math.round(candidate.approxLatencyMs),
        checkedAt: typeof candidate.checkedAt === "string" ? candidate.checkedAt.trim().slice(0, 32) : "",
        measuredFrom: typeof candidate.measuredFrom === "string" ? candidate.measuredFrom.trim().slice(0, 64) : "",
    };
}

function parseCatalogServers(servers: unknown[]): ParsedServerImport | null {
    if (servers.length === 0) return null;

    const primaries: string[] = [];
    const mirrors: string[] = [];
    const metadata: Record<string, ServerNodeMetadata> = {};
    const seen = new Map<string, ServerCatalogRole>();

    for (const entry of servers) {
        if (!entry || typeof entry !== "object") return null;
        const item = entry as {
            url?: unknown;
            role?: unknown;
            region?: unknown;
            mode?: unknown;
            upstreamUrl?: unknown;
            provider?: unknown;
            referenceLatency?: unknown;
        };
        const address = typeof item.url === "string" ? normalizeImportServerUrl(item.url) : null;
        if (!address) return null;

        const role: ServerCatalogRole = item.role === "primary" ? "primary" : "mirror";
        const prevRole = seen.get(address);
        if (prevRole !== undefined && !(prevRole === "mirror" && role === "primary")) {
            continue;
        }

        const nodeMeta: ServerNodeMetadata = { role };
        if (typeof item.region === "string" && item.region.trim()) {
            nodeMeta.region = item.region.trim().slice(0, 32);
        }
        if (typeof item.mode === "string" && VALID_SERVER_MODES.has(item.mode as ServerNodeMode) && item.mode !== "") {
            nodeMeta.mode = item.mode as ServerNodeMode;
        }
        if (typeof item.upstreamUrl === "string" && item.upstreamUrl.trim()) {
            const normalizedUpstream = normalizeImportServerUrl(item.upstreamUrl);
            if (normalizedUpstream) nodeMeta.upstreamUrl = normalizedUpstream;
        }
        if (item.provider && typeof item.provider === "object") {
            const provider = item.provider as { name?: unknown; url?: unknown };
            if (typeof provider.name === "string" && provider.name.trim()) {
                nodeMeta.providerName = provider.name.trim().slice(0, 80);
            }
            if (typeof provider.url === "string" && provider.url.trim()) {
                nodeMeta.providerUrl = provider.url.trim().slice(0, 300);
            }
        }
        const referenceLatency = parseReferenceLatency(item.referenceLatency);
        if (referenceLatency) {
            nodeMeta.referenceLatency = referenceLatency;
        }

        if (prevRole === "mirror" && role === "primary") {
            const mirrorIdx = mirrors.indexOf(address);
            if (mirrorIdx !== -1) mirrors.splice(mirrorIdx, 1);
            primaries.push(address);
        } else if (role === "primary") {
            primaries.push(address);
        } else {
            mirrors.push(address);
        }
        seen.set(address, role);
        metadata[address] = nodeMeta;
    }

    const ordered = [...primaries, ...mirrors];
    if (ordered.length === 0) return null;

    return {
        primary: ordered[0],
        mirrors: ordered.slice(1),
        metadata,
    };
}

function parseMirrorNodesPayload(entries: unknown[]): ParsedServerImport | null {
    if (entries.length === 0) return null;

    const primaries: string[] = [];
    const mirrors: string[] = [];
    const metadata: Record<string, ServerNodeMetadata> = {};
    const seen = new Map<string, ServerCatalogRole>();

    for (const entry of entries) {
        if (!entry || typeof entry !== "object") return null;
        const item = entry as {
            url?: unknown;
            type?: unknown;
            role?: unknown;
            name?: unknown;
            online?: unknown;
            ready?: unknown;
        };
        if (item.online === false || item.ready === false) continue;

        const address = typeof item.url === "string" ? normalizeImportServerUrl(item.url) : null;
        if (!address) return null;

        const rawRole = item.type ?? item.role;
        const role: ServerCatalogRole = rawRole === "primary" ? "primary" : "mirror";
        const prevRole = seen.get(address);
        if (prevRole !== undefined && !(prevRole === "mirror" && role === "primary")) {
            continue;
        }

        const nodeMeta: ServerNodeMetadata = {
            role,
            audited: true,
        };
        if (typeof item.name === "string") {
            const trimmedName = item.name.trim();
            if (trimmedName && trimmedName !== "主站") {
                nodeMeta.providerName = trimmedName.slice(0, 80);
            }
        }

        if (prevRole === "mirror" && role === "primary") {
            const mirrorIdx = mirrors.indexOf(address);
            if (mirrorIdx !== -1) mirrors.splice(mirrorIdx, 1);
            primaries.push(address);
        } else if (role === "primary") {
            primaries.push(address);
        } else {
            mirrors.push(address);
        }
        seen.set(address, role);
        metadata[address] = nodeMeta;
    }

    const ordered = [...primaries, ...mirrors];
    if (ordered.length === 0) return null;

    return {
        primary: ordered[0],
        mirrors: ordered.slice(1),
        metadata,
    };
}

export function mergeServerNodeMetadata(
    existing?: ServerNodeMetadata,
    incoming?: ServerNodeMetadata
): ServerNodeMetadata | undefined {
    if (!existing && !incoming) return undefined;
    if (!existing) return { ...incoming };
    if (!incoming) return { ...existing };

    const merged: ServerNodeMetadata = {};
    const role: ServerCatalogRole | undefined =
        existing.role === "primary" || incoming.role === "primary"
            ? "primary"
            : (incoming.role ?? existing.role);
    if (role) merged.role = role;
    if (existing.audited || incoming.audited) merged.audited = true;

    const region = incoming.region || existing.region;
    if (region) merged.region = region;

    const mode = incoming.mode || existing.mode;
    if (mode) merged.mode = mode;

    const upstreamUrl = incoming.upstreamUrl || existing.upstreamUrl;
    if (upstreamUrl) merged.upstreamUrl = upstreamUrl;

    const providerName = existing.providerName || incoming.providerName;
    if (providerName) merged.providerName = providerName;

    const providerUrl = existing.providerUrl || incoming.providerUrl;
    if (providerUrl) merged.providerUrl = providerUrl;

    const referenceLatency = incoming.referenceLatency ?? existing.referenceLatency;
    if (referenceLatency) merged.referenceLatency = referenceLatency;

    return merged;
}

export function compareServerNodes(
    a: { address: string; meta?: ServerNodeMetadata },
    b: { address: string; meta?: ServerNodeMetadata }
): number {
    const aPrimary = a.meta?.role === "primary";
    const bPrimary = b.meta?.role === "primary";
    if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;

    const aAudited = Boolean(a.meta?.audited);
    const bAudited = Boolean(b.meta?.audited);
    if (aAudited !== bAudited) return aAudited ? -1 : 1;

    return a.address.localeCompare(b.address);
}

export function mergeParsedServerImports(
    imports: ParsedServerImport[]
): { result: ParsedServerImport; duplicatesMerged: number } | null {
    const mergedMetadata: Record<string, ServerNodeMetadata> = {};
    const orderedUnique: string[] = [];
    const seen = new Set<string>();
    let duplicatesMerged = 0;

    for (const item of imports) {
        const addresses = [item.primary, ...item.mirrors].map(normalizeImportServerUrl).filter((v): v is string => Boolean(v));
        for (const address of addresses) {
            const incomingMeta =
                item.metadata?.[address] ?? {
                    role: address === normalizeImportServerUrl(item.primary) ? "primary" : "mirror",
                };
            if (seen.has(address)) {
                duplicatesMerged += 1;
                mergedMetadata[address] = mergeServerNodeMetadata(mergedMetadata[address], incomingMeta) ?? incomingMeta;
            } else {
                seen.add(address);
                orderedUnique.push(address);
                mergedMetadata[address] = mergeServerNodeMetadata(undefined, incomingMeta) ?? incomingMeta;
            }
        }
    }

    if (orderedUnique.length === 0) return null;

    const sorted = [...orderedUnique].sort((a, b) =>
        compareServerNodes({ address: a, meta: mergedMetadata[a] }, { address: b, meta: mergedMetadata[b] })
    );

    return {
        result: {
            primary: sorted[0],
            mirrors: sorted.slice(1),
            metadata: mergedMetadata,
        },
        duplicatesMerged,
    };
}

export function parseServerImportText(raw: string): ParsedServerImport | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
            return buildResult(parsed);
        }
        if (parsed && typeof parsed === "object") {
            const obj = parsed as {
                primary?: unknown;
                mirrors?: unknown;
                servers?: unknown;
                nodes?: unknown;
                data?: { nodes?: unknown };
            };
            if (Array.isArray(obj.servers)) {
                return parseCatalogServers(obj.servers);
            }
            if (typeof obj.primary === "string") {
                const mirrors =
                    obj.mirrors === undefined ? [] : Array.isArray(obj.mirrors) ? obj.mirrors : null;
                if (!mirrors) return null;
                return buildResult([obj.primary, ...mirrors]);
            }
            if (Array.isArray(obj.mirrors)) {
                return parseMirrorNodesPayload(obj.mirrors);
            }
            const nodes = Array.isArray(obj.nodes)
                ? obj.nodes
                : obj.data && typeof obj.data === "object" && Array.isArray(obj.data.nodes)
                  ? obj.data.nodes
                  : null;
            if (nodes) {
                const usesMirrorNodeFormat = nodes.some(
                    (node) => node && typeof node === "object" && typeof (node as { url?: unknown }).url === "string"
                );
                if (usesMirrorNodeFormat) {
                    return parseMirrorNodesPayload(nodes);
                }
                return buildResult(
                    nodes.map((node) =>
                        node && typeof node === "object" ? (node as { address?: unknown }).address : null
                    )
                );
            }
            return null;
        }
        return null;
    } catch {
        const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
        return buildResult(tokens);
    }
}
