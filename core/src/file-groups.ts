import type { RemoteBmp } from './models';

export type UploadedChunk = RemoteBmp & { email: string };

export type FileGroup = {
    email: string;
    accountId?: string;
    fileHash: string;
    fileId: string;
    name: string;
    folder: string;
    at: number;
    chunkCount: number | null;
    chunks: UploadedChunk[];
    complete: boolean;
    /** Every known chunk is in Google Photos trash. */
    trashed?: boolean;
    /** Trashed siblings of a file that still has active chunks. */
    trashedChunks?: UploadedChunk[];
};

function chunksAreComplete(chunks: readonly UploadedChunk[], count: number | null): boolean {
    return (
        count !== null &&
        chunks.length === count &&
        chunks.every((chunk, index) => chunk.chunkIndex === index)
    );
}

/** The direct-token CLI library has no server account id, so email remains its owner key. */
export function ownerKey(file: { email: string; accountId?: string }): string {
    return file.accountId ?? file.email;
}

export function fileKey(file: { email: string; fileId: string; accountId?: string }): string {
    return `${ownerKey(file)}:${file.fileId}`;
}

export function groupChunks(items: UploadedChunk[]): FileGroup[] {
    const byOwner = new Map<string, Map<string, FileGroup>>();
    let chunkPositions: Map<FileGroup, Map<number, number>> | undefined;
    let lastOwner = '';
    let lastOwnerMap: Map<string, FileGroup> | undefined;

    for (let i = 0; i < items.length; i++) {
        const chunk = items[i];
        const owner = chunk.accountId ?? chunk.email;
        if (owner !== lastOwner || !lastOwnerMap) {
            lastOwner = owner;
            lastOwnerMap = byOwner.get(owner);
            if (!lastOwnerMap) {
                lastOwnerMap = new Map();
                byOwner.set(owner, lastOwnerMap);
            }
        }
        const ownerMap = lastOwnerMap;

        const group = ownerMap.get(chunk.fileId);
        if (!group) {
            const name = chunk.displayName ?? chunk.originalName;
            ownerMap.set(chunk.fileId, {
                email: chunk.email,
                ...(chunk.accountId ? { accountId: chunk.accountId } : {}),
                fileHash: chunk.fileHash,
                fileId: chunk.fileId,
                name: name ?? `File ${chunk.fileHash.slice(0, 12)}`,
                folder: chunk.displayFolder ?? chunk.folder ?? '',
                at: chunk.at,
                chunkCount: null,
                chunks: [chunk],
                complete: false
            });
            continue;
        }

        let positions = chunkPositions?.get(group);
        let position: number | undefined;
        if (positions) {
            position = positions.get(chunk.chunkIndex);
        } else if (group.chunks[0].chunkIndex === chunk.chunkIndex) {
            position = 0;
        }

        const current = position === undefined ? undefined : group.chunks[position];
        if (current) {
            if (!current.trashed && chunk.trashed) continue;
            if ((current.trashed ?? false) === (chunk.trashed ?? false) && current.at > chunk.at)
                continue;
        }

        if (position === undefined) {
            // Single-chunk files need no map. Positions stay valid until the final sort.
            if (!positions) {
                positions = new Map([[group.chunks[0].chunkIndex, 0]]);
                chunkPositions ??= new Map();
                chunkPositions.set(group, positions);
            }
            positions.set(chunk.chunkIndex, group.chunks.length);
            group.chunks.push(chunk);
        } else {
            group.chunks[position] = chunk;
        }

        if (chunk.chunkIndex === 0) {
            const name = chunk.displayName ?? chunk.originalName;
            if (name) group.name = name;
            group.folder = chunk.displayFolder ?? chunk.folder ?? '';
        }
    }

    const result: FileGroup[] = [];
    for (const ownerMap of byOwner.values()) {
        for (const group of ownerMap.values()) {
            const chunks = group.chunks;
            if (chunks.length === 1) {
                const only = chunks[0];
                group.at = only.at;
                group.chunkCount = only.isLast ? only.chunkIndex + 1 : null;
                group.complete = only.isLast && only.chunkIndex === 0;
                result.push(group);
                continue;
            }

            chunks.sort((first, second) => first.chunkIndex - second.chunkIndex);
            let latest = 0;
            let chunkCount: number | null = null;
            let contiguous = true;
            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i];
                if (chunk.at > latest) latest = chunk.at;
                if (chunkCount === null && chunk.isLast) chunkCount = chunk.chunkIndex + 1;
                if (chunk.chunkIndex !== i) contiguous = false;
            }
            group.at = latest;
            group.chunkCount = chunkCount;
            group.complete = contiguous && chunkCount === chunks.length;
            result.push(group);
        }
    }

    return result;
}

/** Split grouped chunks into the active Files view and the Trash view. */
export function partitionFileGroups(items: UploadedChunk[]): {
    files: FileGroup[];
    trash: FileGroup[];
} {
    const files: FileGroup[] = [];
    const trash: FileGroup[] = [];

    for (const group of groupChunks(items)) {
        const trashedChunks = group.chunks.filter((chunk) => chunk.trashed);
        if (!trashedChunks.length) {
            files.push(group);
            continue;
        }

        const chunks = group.chunks.filter((chunk) => !chunk.trashed);
        if (!chunks.length) {
            trash.push({ ...group, trashed: true });
            continue;
        }

        files.push({
            ...group,
            chunks,
            complete: chunksAreComplete(chunks, group.chunkCount),
            trashedChunks
        });
    }

    return { files, trash };
}
