import {isFirefox} from './platform';
import {isLocalHostname} from './sensitive-url';
import {getDuration} from './time';

declare const __TEST__: boolean;

declare global {
    interface RequestInit {
        targetAddressSpace?: string;
    }
}

async function getOKResponse(url: string, mimeType?: string, origin?: string, forceCache?: boolean): Promise<Response> {
    const cache: RequestCache = forceCache === false ? 'no-store' : 'force-cache';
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
                cache,
                credentials: 'omit',
                referrer: origin,
            },
        );
    }

    // Firefox bug, content type is "application/x-unknown-content-type"
    if (isFirefox && mimeType === 'text/css' && url.startsWith('moz-extension://') && url.endsWith('.css')) {
        return response;
    }

    const contentType = response.headers.get('Content-Type');
    if (mimeType && !(contentType === mimeType || contentType?.startsWith(`${mimeType};`))) {
        throw new Error(`Mime type mismatch when loading ${url}`);
    }

    if (response.redirected && response.url && shouldIgnoreCors(new URL(response.url))) {
        throw new Error('Cross-origin limit reached');
    }

    if (!response.ok) {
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

const FAILURE_THRESHOLD = 16;
const FAILURE_TTL = getDuration({minutes: 10});
const MAX_FAILURE_ORIGINS = 64;
const failureRecords = new Map<string, {count: number; expires: number}>();

export function hasTooManyFailures(origin: string): boolean {
    const record = failureRecords.get(origin);
    if (!record) {
        return false;
    }
    if (Date.now() > record.expires) {
        failureRecords.delete(origin);
        return false;
    }
    return record.count >= FAILURE_THRESHOLD;
}

export function countRequestFailure(origin: string): void {
    if (!origin || (typeof chrome !== 'undefined' && chrome?.extension?.inIncognitoContext === true)) {
        return;
    }
    const now = Date.now();
    const existing = failureRecords.get(origin);
    if (existing) {
        failureRecords.delete(origin);
    } else if (failureRecords.size >= MAX_FAILURE_ORIGINS) {
        for (const [key, record] of failureRecords) {
            if (now > record.expires) {
                failureRecords.delete(key);
            }
        }
        if (failureRecords.size >= MAX_FAILURE_ORIGINS) {
            const oldest = failureRecords.keys().next().value;
            if (oldest !== undefined) {
                failureRecords.delete(oldest);
            }
        }
    }
    const count = existing && now <= existing.expires ? existing.count + 1 : 1;
    failureRecords.set(origin, {count, expires: now + FAILURE_TTL});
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
