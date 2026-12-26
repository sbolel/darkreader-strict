import {canUseDiskCache, isExtension, isFirefox} from './platform';
import {isLocalHostname} from './sensitive-url';

declare const __TEST__: boolean;

declare global {
    interface RequestInit {
        targetAddressSpace?: string;
    }
}

function canCacheRequest(url: string, origin?: string): boolean {
    if (!origin || (isExtension && !canUseDiskCache())) {
        return false;
    }
    try {
        const target = new URL(url);
        return (target.protocol === 'https:' || target.protocol === 'http:') &&
            !target.username && !target.password && target.origin === origin;
    } catch {
        return false;
    }
}

async function getOKResponse(url: string, mimeType?: string, origin?: string, forceCache?: boolean): Promise<Response> {
    const cache: RequestCache = forceCache === true && canCacheRequest(url, origin) ? 'force-cache' : 'no-store';
    const sameOrigin = origin && url.startsWith(`${origin}/`);
    const credentials = sameOrigin ? undefined : 'omit';
    const redirect = mimeType === 'text/css' ? (isFirefox && sameOrigin ? 'manual' : undefined) : 'error';
    // const targetAddressSpace = __TEST__ || sameOrigin ? undefined : 'public';
    let response = await fetch(
        url,
        {
            cache,
            credentials,
            referrer: origin,
            redirect,
            // targetAddressSpace,
        },
    );

    if (isFirefox && response.type === 'opaqueredirect') {
        response = await fetch(
            url,
            {
                // The location behind an opaque redirect is unknown.
                cache: 'no-store',
                credentials: 'omit',
                referrerPolicy: 'no-referrer',
            },
        );
    }

    // Firefox bug, content type is "application/x-unknown-content-type"
    if (isFirefox && mimeType === 'text/css' && url.startsWith('moz-extension://') && url.endsWith('.css')) {
        return response;
    }

    if (response.redirected && (!response.url || shouldIgnoreCors(new URL(response.url)))) {
        void response.body?.cancel().catch(() => {});
        throw new Error('Cross-origin limit reached');
    }

    const contentType = response.headers.get('Content-Type');
    if (mimeType && !(contentType === mimeType || contentType?.startsWith(`${mimeType};`))) {
        void response.body?.cancel().catch(() => {});
        throw new Error(`Mime type mismatch when loading ${url}`);
    }

    if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error(`Unable to load ${url} ${response.status} ${response.statusText}`);
    }

    return response;
}

export async function loadAsDataURL(url: string, mimeType?: string, origin?: string, forceCache?: boolean): Promise<string> {
    const response = await getOKResponse(url, mimeType, origin, forceCache);
    return await readResponseAsDataURL(response);
}

export async function loadAsBlob(url: string, mimeType?: string, origin?: string, forceCache?: boolean): Promise<Blob> {
    const response = await getOKResponse(url, mimeType, origin, forceCache);
    return await response.blob();
}

export async function readResponseAsDataURL(response: Response): Promise<string> {
    const blob = await response.blob();
    const dataURL = await (new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    }));
    return dataURL;
}

export async function loadAsText(url: string, mimeType?: string, origin?: string, forceCache?: boolean): Promise<string> {
    const response = await getOKResponse(url, mimeType, origin, forceCache);
    return await response.text();
}

export function hasTooManyFailures(_origin: string): boolean {
    return false;
}

export function countRequestFailure(_origin: string): void {
}

const MAX_CORS_HOSTS = 16;
const corsHosts = new Set<string>();
const checkedOrigins = new Set<string>();

export function shouldIgnoreCors(url: URL) {
    if (__TEST__) {
        return false;
    }
    const {host, port, protocol} = url;
    const hostname = url.hostname.endsWith('.') ? url.hostname.slice(0, -1) : url.hostname;
    if (!corsHosts.has(host) && corsHosts.size < MAX_CORS_HOSTS) {
        corsHosts.add(host);
    }
    if (checkedOrigins.has(url.origin)) {
        return false;
    }
    if (
        corsHosts.size >= MAX_CORS_HOSTS ||
        protocol !== 'https:' ||
        port !== '' ||
        isLocalHostname(hostname)
    ) {
        return true;
    }
    checkedOrigins.add(url.origin);
    return false;
}
