export const MAX_IMAGE_BYTES = 512 * 1024;

export function readInlineImage(url: string): {type: string; bytes: Uint8Array<ArrayBuffer>} {
    const comma = url.indexOf(',');
    if (url.length > MAX_IMAGE_BYTES || comma < 0) {
        throw new Error('Invalid or oversized inline image');
    }
    const metadata = url.slice(5, comma).toLowerCase().split(';');
    const type = metadata[0];
    const content = url.slice(comma + 1);
    if (metadata.includes('base64')) {
        const binary = atob(content.includes('%') ? decodeURIComponent(content) : content);
        return {type, bytes: Uint8Array.from(binary, (c) => c.charCodeAt(0))};
    }
    const bytes = new Uint8Array(Math.min(MAX_IMAGE_BYTES, content.length * 3));
    const {read, written} = new TextEncoder().encodeInto(content, bytes);
    if (read !== content.length) {
        throw new Error('Inline image exceeds the byte limit');
    }
    // Data URLs percent-encode bytes, including non-UTF-8 bytes in raster images.
    let length = 0;
    for (let i = 0; i < written; i++) {
        if (bytes[i] === 0x25 && i + 2 < written) {
            const digits = String.fromCharCode(bytes[i + 1], bytes[i + 2]);
            if (/^[\da-f]{2}$/i.test(digits)) {
                bytes[length++] = parseInt(digits, 16);
                i += 2;
                continue;
            }
        }
        bytes[length++] = bytes[i];
    }
    return {type, bytes: bytes.subarray(0, length)};
}

export function toImageDataURL(type: string, bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return `data:${type};base64,${btoa(binary)}`;
}

// Content-Length can be missing, inaccurate, or refer to compressed bytes.
export async function readImageBytes(response: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const body = response.body;
    if (!body || Number(response.headers.get('Content-Length')) > maxBytes) {
        void body?.cancel().catch(() => {});
        throw new Error('Image body is missing or exceeds the byte limit');
    }
    const reader = body.getReader();
    const cancel = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', cancel);
    let bytes = new Uint8Array(Math.min(maxBytes, 4096));
    let length = 0;
    try {
        while (!signal.aborted) {
            const {done, value} = await reader.read();
            if (done) {
                if (!signal.aborted) {
                    return bytes.subarray(0, length);
                }
                break;
            }
            if (value.byteLength > maxBytes - length) {
                throw new Error('Image exceeds the byte limit');
            }
            const required = length + value.byteLength;
            if (required > bytes.length) {
                const next = new Uint8Array(Math.min(maxBytes, Math.max(required, bytes.length * 2)));
                next.set(bytes);
                bytes = next;
            }
            bytes.set(value, length);
            length = required;
        }
        throw new Error('Image analysis cancelled');
    } catch (err) {
        cancel();
        throw err;
    } finally {
        signal.removeEventListener('abort', cancel);
        reader.releaseLock();
    }
}

export interface ImageSize {
    width: number;
    height: number;
}

// Read the dimensions before handing compressed pixels to the browser decoder.
// Leave other raster formats in their original page style.
export function getRasterSize(bytes: Uint8Array): ImageSize | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
        return {width: view.getUint32(16), height: view.getUint32(20)};
    }
    if (bytes.length >= 10 && (view.getUint32(0) === 0x47494638) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
        return {width: view.getUint16(6, true), height: view.getUint16(8, true)};
    }
    if (bytes.length >= 30 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
        switch (view.getUint32(12)) {
            case 0x56503858: // VP8X canvas dimensions, little-endian 24-bit values
                return {width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(26, true) >>> 8)};
            case 0x5650384c: { // VP8L
                const sizes = view.getUint32(21, true);
                return {width: 1 + (sizes & 0x3fff), height: 1 + ((sizes >>> 14) & 0x3fff)};
            }
            case 0x56503820: // VP8 frame header
                return {width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff};
        }
    }
    if (bytes.length >= 4 && view.getUint16(0) === 0xffd8) {
        let offset = 2;
        while (offset + 4 <= bytes.length && bytes[offset++] === 0xff) {
            const marker = bytes[offset++];
            if (marker === 0xff) {
                offset--;
                continue;
            }
            const length = view.getUint16(offset);
            if (length < 2 || offset + length > bytes.length || marker === 0xda || marker === 0xd9) {
                break;
            }
            // Start-of-frame markers contain precision, height and width.
            if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
                return {width: view.getUint16(offset + 5), height: view.getUint16(offset + 3)};
            }
            offset += length;
        }
    }
    return null;
}
