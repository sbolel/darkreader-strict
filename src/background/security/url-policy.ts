import {isLocalHostname} from '../../utils/network';

const maxResponseBytes = 2 * 1024 * 1024;

export function isAllowedFetchURL(value: string): boolean {
    try {
        const url = new URL(value);
        const host = url.hostname.replace(/\.$/, '');
        return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
            !isLocalHostname(host) && !/(^|\.)(darkreader\.org|raw\.githubusercontent\.com)$/.test(host);
    } catch {
        return false;
    }
}

export async function fetchStylesheet(value: string): Promise<string> {
    if (!isAllowedFetchURL(value)) {
        throw new Error('Stylesheet URL is restricted');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        const response = await fetch(value, {
            credentials: 'omit',
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
            redirect: 'error',
            signal: controller.signal,
        });
        const mime = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
        if (!response.ok || response.redirected || mime !== 'text/css' || !response.body) {
            throw new Error('Expected a successful CSS response');
        }
        if (Number(response.headers.get('Content-Length')) > maxResponseBytes) {
            throw new Error('Stylesheet exceeds size limit');
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let bytes = 0;
        let css = '';
        try {
            while (true) {
                const {done, value: chunk} = await reader.read();
                if (done) {
                    return css + decoder.decode();
                }
                bytes += chunk.byteLength;
                if (bytes > maxResponseBytes) {
                    throw new Error('Stylesheet exceeds size limit');
                }
                css += decoder.decode(chunk, {stream: true});
            }
        } finally {
            reader.releaseLock();
        }
    } finally {
        controller.abort();
        clearTimeout(timer);
    }
}
