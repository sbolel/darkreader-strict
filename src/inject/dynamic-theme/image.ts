import type {Theme} from '../../definitions';
import {getSVGFilterMatrixValue} from '../../generators/svg-filter';
import {getSRGBLightness} from '../../utils/color';
import type {RGBA} from '../../utils/color';
import {callFetchMethod, hasFetchMethod} from '../../utils/library-fetch';
import {canUseDiskCache, isExtension} from '../../utils/platform';
import {logWarn} from '../utils/log';

import {getRasterSize, MAX_IMAGE_BYTES, readImageBytes, readInlineImage, toImageDataURL} from './image-data';
import type {ImageSize} from './image-data';

declare const __CHROMIUM_MV3__: boolean;

export interface ImageDetails {
    src: string;
    dataURL: string;
    width: number;
    height: number;
    isDark: boolean;
    isLight: boolean;
    isTransparent: boolean;
    isLarge: boolean;
    solidColor?: RGBA | null;
    useViewBox?: boolean;
}

const MAX_ACTIVE_IMAGES = 8;
const MAX_IMAGE_WAITERS = 64;
const IMAGE_TIMEOUT_MS = 5000;
const MAX_SOURCE_PIXELS = 1024 * 1024;
const MAX_SOURCE_EDGE = 4096;
const MAX_CACHED_IMAGES = 32;
const MAX_CACHE_CHARACTERS = 2 * 1024 * 1024;

// The content script owns these records. Page storage is shared with the visited site.
const imageCache = new Map<string, ImageDetails>();
let cachedCharacters = 0;
const activeImages = new Map<string, {controller: AbortController; promise: Promise<ImageDetails>; waiters: number}>();

function cacheImage(details: ImageDetails) {
    cachedCharacters += details.src.length + details.dataURL.length;
    imageCache.set(details.src, details);
    while (imageCache.size > MAX_CACHED_IMAGES || cachedCharacters > MAX_CACHE_CHARACTERS) {
        const oldest: ImageDetails = imageCache.values().next().value!;
        cachedCharacters -= oldest.src.length + oldest.dataURL.length;
        imageCache.delete(oldest.src);
    }
}

export async function getImageDetails(url: string): Promise<ImageDetails> {
    if (!canAnalyzeImage(url)) {
        throw new Error('Image URL is restricted or oversized');
    }
    const cached = imageCache.get(url);
    if (cached) {
        return cached;
    }
    const pending = activeImages.get(url);
    if (pending) {
        if (pending.waiters >= MAX_IMAGE_WAITERS) {
            throw new Error('Image analysis is busy');
        }
        pending.waiters++;
        return pending.promise;
    }
    if (activeImages.size >= MAX_ACTIVE_IMAGES) {
        throw new Error('Image analysis is busy');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);
    const promise = Promise.all([readImageDetails(url, controller.signal), requestBlobURLCheck()]).then(([details]) => {
        if (controller.signal.aborted) {
            throw new Error('Image analysis cancelled');
        }
        cacheImage(details);
        return details;
    }).finally(() => {
        clearTimeout(timer);
        if (activeImages.get(url)?.controller === controller) {
            activeImages.delete(url);
        }
    });
    activeImages.set(url, {controller, promise, waiters: 1});
    return promise;
}

export function canAnalyzeImage(url: string): boolean {
    if (!url || url.length > MAX_IMAGE_BYTES) {
        return false;
    }
    if (/^data:image\/[\w.+-]+[;,]/i.test(url)) {
        return true;
    }
    try {
        const parsed = new URL(url);
        return ['https:', 'http:', 'blob:'].includes(parsed.protocol) && !parsed.username && !parsed.password &&
            ((location.origin !== 'null' && parsed.origin === location.origin) ||
                (!isExtension && parsed.protocol !== 'blob:' && hasFetchMethod()));
    } catch {
        return false;
    }
}

async function fetchLibraryImage(url: string, signal: AbortSignal): Promise<Response> {
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(new Error('Image analysis cancelled'));
        signal.addEventListener('abort', abort, {once: true});
    });
    try {
        if (signal.aborted) {
            throw new Error('Image analysis cancelled');
        }
        const response = callFetchMethod(url).then((result) => {
            if (signal.aborted) {
                void result.body?.cancel().catch(() => {});
                throw new Error('Image analysis cancelled');
            }
            return result;
        });
        return await Promise.race([response, cancelled]);
    } finally {
        signal.removeEventListener('abort', abort);
    }
}

async function fetchImage(url: string, signal: AbortSignal) {
    const response = !isExtension && new URL(url).origin !== location.origin ?
        await fetchLibraryImage(url, signal) : await fetch(url, {
            cache: canUseDiskCache() ? 'default' : 'no-store',
            mode: 'same-origin',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            redirect: 'error',
            signal,
        });
    const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() || '';
    if (!response.ok || !/^image\/[\w.+-]+$/.test(type)) {
        void response.body?.cancel().catch(() => {});
        throw new Error('Expected an image response');
    }
    return {type, bytes: await readImageBytes(response, MAX_IMAGE_BYTES, signal)};
}

function prepareSVG(bytes: Uint8Array<ArrayBuffer>) {
    const source = new TextDecoder().decode(bytes);
    if (/<!DOCTYPE|<\?xml-stylesheet/i.test(source)) {
        throw new Error('Unsupported SVG document for analysis');
    }
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    const svg = doc.documentElement;
    if (svg.localName !== 'svg' || svg.namespaceURI !== 'http://www.w3.org/2000/svg') {
        throw new Error('Invalid SVG image');
    }
    // A stylesheet or animation can override even explicit viewport attributes.
    if (svg.hasAttribute('style') || svg.querySelector('style, link, animate, set')) {
        throw new Error('SVG viewport cannot be bounded');
    }
    const viewBox = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
    const useViewBox = !svg.hasAttribute('width') && !svg.hasAttribute('height') && viewBox?.length === 4 &&
        viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0;
    const pixelDimension = (value: string | null) => value && /^(?:\d+(?:\.\d*)?|\.\d+)(?:px)?$/.test(value.trim()) ? parseFloat(value) : NaN;
    const width = useViewBox ? viewBox![2] : pixelDimension(svg.getAttribute('width'));
    const height = useViewBox ? viewBox![3] : pixelDimension(svg.getAttribute('height'));
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error('SVG viewport cannot be bounded');
    }
    if (useViewBox && !exceedsPixelBudget({width, height})) {
        // Preserve the viewBox ratio when drawing an SVG without explicit dimensions.
        svg.setAttribute('width', String(viewBox![2]));
        svg.setAttribute('height', String(viewBox![3]));
        bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(svg));
        if (bytes.length > MAX_IMAGE_BYTES) {
            throw new Error('SVG exceeds the byte limit');
        }
    }
    return {bytes, size: {width, height}, useViewBox: Boolean(useViewBox)};
}

function exceedsPixelBudget({width, height}: ImageSize) {
    return width > MAX_SOURCE_EDGE || height > MAX_SOURCE_EDGE || width * height > MAX_SOURCE_PIXELS;
}

async function readImageDetails(url: string, signal: AbortSignal): Promise<ImageDetails> {
    const input = /^data:/i.test(url) ? readInlineImage(url) : await fetchImage(url, signal);
    if (signal.aborted) {
        throw new Error('Image analysis cancelled');
    }
    let {bytes} = input;
    let size = getRasterSize(bytes);
    let useViewBox = false;
    if (!size) {
        if (input.type !== 'image/svg+xml') {
            throw new Error('Unsupported image format for analysis');
        }
        ({bytes, size, useViewBox} = prepareSVG(bytes));
    }
    const unchanged = {src: url, dataURL: '', useViewBox, isDark: false, isLight: false, isTransparent: false, isLarge: true};
    if (size && exceedsPixelBudget(size)) {
        return {...unchanged, ...size};
    }
    const dataURL = toImageDataURL(input.type, bytes);
    const image = await loadImage(dataURL, signal);
    try {
        if (signal.aborted) {
            throw new Error('Image analysis cancelled');
        }
        const {naturalWidth: width, naturalHeight: height} = image;
        if (exceedsPixelBudget({width, height})) {
            return {...unchanged, width, height};
        }
        const analysis = analyzeImage(image);
        return {src: url, dataURL: analysis.isLarge ? '' : dataURL, width, height, useViewBox, ...analysis};
    } finally {
        image.removeAttribute('src');
    }
}

function loadImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.decoding = 'async';
        function cleanUp() {
            image.onload = null;
            image.onerror = null;
            signal.removeEventListener('abort', onAbort);
        }

        function onAbort() {
            cleanUp();
            image.removeAttribute('src');
            reject(new Error('Image analysis cancelled'));
        }
        if (signal.aborted) {
            onAbort();
            return;
        }
        signal.addEventListener('abort', onAbort);
        image.onload = () => {
            cleanUp();
            resolve(image);
        };
        image.onerror = () => {
            cleanUp();
            image.removeAttribute('src');
            reject(new Error('Unable to load image'));
        };
        image.src = url;
    });
}

const ANALYSIS_SIZE = 32;
let canvas: HTMLCanvasElement | OffscreenCanvas | null;
let context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;

function createCanvas() {
    canvas = document.createElement('canvas');
    canvas.width = ANALYSIS_SIZE;
    canvas.height = ANALYSIS_SIZE;
    context = canvas.getContext('2d', {willReadFrequently: true})!;
    context.imageSmoothingEnabled = false;
}

function removeCanvas() {
    canvas = null;
    context = null;
}

const LARGE_IMAGE_PIXELS_COUNT = 512 * 512;

function analyzeImage(image: HTMLImageElement) {
    if (!canvas) {
        createCanvas();
    }

    const {naturalWidth: sw, naturalHeight: sh} = image;

    if (sw === 0 || sh === 0) {
        logWarn('Image is empty');
        return {
            isDark: false,
            isLight: false,
            isTransparent: false,
            isLarge: false,
            averageColor: null,
        };
    }

    const isLarge = sw * sh > LARGE_IMAGE_PIXELS_COUNT;

    const k = Math.min(1, ANALYSIS_SIZE / Math.max(sw, sh));
    const width = Math.ceil(sw * k);
    const height = Math.ceil(sh * k);
    context!.clearRect(0, 0, width, height);

    context!.drawImage(image, 0, 0, sw, sh, 0, 0, width, height);
    const imageData = context!.getImageData(0, 0, width, height);
    const d = imageData.data;

    const TRANSPARENT_ALPHA_THRESHOLD = 0.05;
    const DARK_LIGHTNESS_THRESHOLD = 0.4;
    const LIGHT_LIGHTNESS_THRESHOLD = 0.7;

    let transparentPixelsCount = 0;
    let darkPixelsCount = 0;
    let lightPixelsCount = 0;

    let minLightness = 1;
    let maxLightness = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;

    let i: number, x: number, y: number;
    let r: number, g: number, b: number, a: number;
    let l: number;
    for (y = 0; y < height; y++) {
        for (x = 0; x < width; x++) {
            i = 4 * (y * width + x);
            r = d[i + 0];
            g = d[i + 1];
            b = d[i + 2];
            a = d[i + 3];

            sumR += r;
            sumG += g;
            sumB += b;
            sumA += a;

            if (a / 255 < TRANSPARENT_ALPHA_THRESHOLD) {
                transparentPixelsCount++;
            } else {
                l = getSRGBLightness(r, g, b);
                if (l < DARK_LIGHTNESS_THRESHOLD) {
                    darkPixelsCount++;
                }
                if (l > LIGHT_LIGHTNESS_THRESHOLD) {
                    lightPixelsCount++;
                }
                if (l < minLightness) {
                    minLightness = l;
                }
                if (l > maxLightness) {
                    maxLightness = l;
                }
            }
        }
    }

    const totalPixelsCount = width * height;
    const opaquePixelsCount = totalPixelsCount - transparentPixelsCount;

    const DARK_IMAGE_THRESHOLD = 0.7;
    const LIGHT_IMAGE_THRESHOLD = 0.7;
    const TRANSPARENT_IMAGE_THRESHOLD = 0.1;
    const SOLID_LIGHTNESS_DIFF_THRESHOLD = 0.1;

    const isSolid = (
        sumA === totalPixelsCount * 255 &&
        (maxLightness - minLightness) < SOLID_LIGHTNESS_DIFF_THRESHOLD
    );
    const solidColor = isSolid ? {
        r: Math.round(sumR / opaquePixelsCount),
        g: Math.round(sumG / opaquePixelsCount),
        b: Math.round(sumB / opaquePixelsCount),
        a: opaquePixelsCount / totalPixelsCount,
    } : null;

    return {
        isDark: ((darkPixelsCount / opaquePixelsCount) >= DARK_IMAGE_THRESHOLD),
        isLight: ((lightPixelsCount / opaquePixelsCount) >= LIGHT_IMAGE_THRESHOLD),
        isTransparent: ((transparentPixelsCount / totalPixelsCount) >= TRANSPARENT_IMAGE_THRESHOLD),
        isLarge,
        solidColor,
    };
}

let isBlobURLSupported: boolean | null = null;

let canUseProxy = false;
let blobURLCheck: Promise<void> | null = null;
let cancelBlobURLCheck: (() => void) | null = null;
if (!__CHROMIUM_MV3__) {
    document.addEventListener('__darkreader__inlineScriptsAllowed', () => canUseProxy = true, {once: true});
}

function requestBlobURLCheck() {
    if (__CHROMIUM_MV3__ || !canUseProxy || isBlobURLSupported != null) {
        return;
    }
    if (!blobURLCheck) {
        blobURLCheck = new Promise<void>((resolve) => {
            const finish = (allowed: boolean) => {
                clearTimeout(timer);
                document.removeEventListener('__darkreader__blobURLCheckResponse', onResponse);
                cancelBlobURLCheck = null;
                isBlobURLSupported = allowed;
                resolve();
            };
            const onResponse = (e: Event) => finish((e as CustomEvent).detail?.blobURLAllowed === true);
            cancelBlobURLCheck = () => finish(false);
            const timer = setTimeout(cancelBlobURLCheck, 1000);
            document.addEventListener('__darkreader__blobURLCheckResponse', onResponse);
            document.dispatchEvent(new CustomEvent('__darkreader__blobURLCheckRequest'));
        });
    }
    return blobURLCheck;
}

function onCSPError(err: SecurityPolicyViolationEvent) {
    if (err.blockedURI === 'blob') {
        isBlobURLSupported = false;
        document.removeEventListener('securitypolicyviolation', onCSPError);
    }
}

document.addEventListener('securitypolicyviolation', onCSPError);

const filteredImageURLs = new Map<string, {matrix: string; url: string}>();

export function getFilteredImageURL({dataURL, width, height, useViewBox, src}: ImageDetails, theme: Theme): string {
    if (dataURL.startsWith('data:image/svg+xml')) {
        dataURL = escapeXML(dataURL);
    }
    const matrix = getSVGFilterMatrixValue(theme);
    const size = useViewBox ? `viewBox="0 0 ${width} ${height}"` : `width="${width}" height="${height}"`;
    const svg = [
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${size}>`,
        '<defs>',
        '<filter id="darkreader-image-filter">',
        `<feColorMatrix type="matrix" values="${matrix}" />`,
        '</filter>',
        '</defs>',
        `<image width="${width}" height="${height}" filter="url(#darkreader-image-filter)" xlink:href="${dataURL}" />`,
        '</svg>',
    ].join('');

    if (!isBlobURLSupported || (!filteredImageURLs.has(src) && filteredImageURLs.size >= MAX_CACHED_IMAGES)) {
        return `data:image/svg+xml;base64,${btoa(svg)}`;
    }

    const cached = filteredImageURLs.get(src);
    if (cached && cached.matrix === matrix) {
        return cached.url;
    }

    const bytes = new Uint8Array(svg.length);
    for (let i = 0; i < svg.length; i++) {
        bytes[i] = svg.charCodeAt(i);
    }
    const blob = new Blob([bytes], {type: 'image/svg+xml'});
    const objectURL = URL.createObjectURL(blob);
    if (cached) {
        URL.revokeObjectURL(cached.url);
    }
    filteredImageURLs.set(src, {matrix, url: objectURL});
    return objectURL;
}

export function getSolidColorImageURL({width, height, useViewBox}: ImageDetails, color: string): string {
    const size = useViewBox ? `viewBox="0 0 ${width} ${height}"` : `width="${width}" height="${height}"`;
    const svg = [
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${size}>`,
        `<rect width="100%" height="100%" fill="${escapeXML(color)}" />`,
        '</svg>',
    ].join('');
    return `data:image/svg+xml;base64,${btoa(svg)}`;
}

const xmlEscapeChars: Record<string, string> = {
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '\'': '&apos;',
    '"': '&quot;',
};

function escapeXML(str: string): string {
    return str.replace(/[<>&'"]/g, (c: string) => xmlEscapeChars[c] ?? c);
}

const dataURLBlobURLs = new Map<string, string>();

export function tryConvertDataURLToBlobURL({src, dataURL}: ImageDetails): string | null {
    if (!isBlobURLSupported || !dataURL) {
        return null;
    }
    const cached = dataURLBlobURLs.get(src);
    if (cached) {
        return cached;
    }
    if (dataURLBlobURLs.size >= MAX_CACHED_IMAGES) {
        return null;
    }
    // Analysis produces a byte-bounded, base64-encoded data URL.
    const type = dataURL.slice(5, dataURL.indexOf(';'));
    const binary = atob(dataURL.slice(dataURL.indexOf(',') + 1));
    const blob = new Blob([Uint8Array.from(binary, (c) => c.charCodeAt(0))], {type});
    const blobURL = URL.createObjectURL(blob);
    dataURLBlobURLs.set(src, blobURL);
    return blobURL;
}

export function cleanImageProcessingCache(): void {
    for (const {controller} of activeImages.values()) {
        controller.abort();
    }
    activeImages.clear();
    imageCache.clear();
    cachedCharacters = 0;
    cancelBlobURLCheck?.();
    blobURLCheck = null;
    removeCanvas();
    filteredImageURLs.forEach(({url}) => URL.revokeObjectURL(url));
    filteredImageURLs.clear();
    dataURLBlobURLs.forEach((u) => URL.revokeObjectURL(u));
    dataURLBlobURLs.clear();
}
