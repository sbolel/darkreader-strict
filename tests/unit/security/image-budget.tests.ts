import type * as ImageRenderer from '../../../src/inject/dynamic-theme/image';
import {getRasterSize, MAX_IMAGE_BYTES, readImageBytes, readInlineImage} from '../../../src/inject/dynamic-theme/image-data';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAD0lEQVR4nGP4jwQYiOMAANuQL9FuRbCyAAAAAElFTkSuQmCC';

function imageResponse(chunks: number[][], headers?: Record<string, string>) {
    const cancel = jest.fn();
    const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
            const chunk = chunks.shift();
            if (chunk) {
                controller.enqueue(Uint8Array.from(chunk));
            } else {
                controller.close();
            }
        },
        cancel,
    }, {highWaterMark: 0});
    const response = new Response(stream, {headers: {'Content-Type': 'image/png', ...headers}});
    return {response, cancel};
}

test.each([{}, {'Content-Length': '1'}, {'Content-Length': '12'}])('cancels an oversized stream with headers %j', async (headers) => {
    const {response, cancel} = imageResponse([[1, 2], [3, 4, 5], [6]], headers as Record<string, string>);
    await expect(readImageBytes(response, 4, new AbortController().signal)).rejects.toThrow('byte limit');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(response.body!.locked).toBe(false);
});

test('reads a small stream up to the exact byte limit', async () => {
    const {response, cancel} = imageResponse([[1, 2], [3, 4]]);
    const bytes = await readImageBytes(response, 4, new AbortController().signal);
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
    expect(cancel).not.toHaveBeenCalled();
    expect(response.body!.locked).toBe(false);
    expect(getRasterSize(readInlineImage(png).bytes)).toEqual({width: 4, height: 4});
    expect(Array.from(readInlineImage('data:image/png,%89PNG').bytes)).toEqual([0x89, 80, 78, 71]);
});

describe('image analysis lifecycle', () => {
    let renderer: typeof ImageRenderer;
    let finishLoad = true;
    const drawImage = jest.fn();
    const releaseImage = jest.fn();
    const startDecode = jest.fn();
    const origin = 'https://images.example.org';
    class TestImage {
        naturalWidth = 4;
        naturalHeight = 4;
        onload: (() => void) | null = null;
        removeAttribute = releaseImage;
        set src(value: string) {
            startDecode(value);
            if (finishLoad) {
                queueMicrotask(() => this.onload?.());
            }
        }
    }
    beforeAll(async () => {
        Object.assign(globalThis, {
            __CHROMIUM_MV3__: true,
            location: new URL(origin),
            document: Object.assign(new EventTarget(), {
                createElement: () => ({getContext: () => ({
                    clearRect: jest.fn(), drawImage, getImageData: () => ({data: new Uint8ClampedArray(64).fill(255)}),
                })}),
            }),
            Image: TestImage,
        });
        renderer = await import('../../../src/inject/dynamic-theme/image');
    });
    afterEach(() => {
        renderer.cleanImageProcessingCache();
        jest.useRealTimers();
        jest.restoreAllMocks();
        jest.clearAllMocks();
        finishLoad = true;
    });
    afterAll(() => {
        Object.assign(globalThis, {__CHROMIUM_MV3__: false});
        for (const key of ['location', 'document', 'Image']) {
            Reflect.deleteProperty(globalThis, key);
        }
    });
    test('extension policy denies cross-origin images even with a library fetch callback', async () => {
        const {setFetchMethod} = await import('../../../src/api/fetch');
        const callback = jest.fn();
        setFetchMethod(callback);
        try {
            await expect(renderer.getImageDetails('https://cdn.example.org/icon.png')).rejects.toThrow('restricted');
            expect(callback).not.toHaveBeenCalled();
        } finally {
            setFetchMethod(null!);
        }
    });
    test('analyzes and reuses an ordinary image within the document', async () => {
        const details = await renderer.getImageDetails(png);
        expect(details).toMatchObject({width: 4, height: 4, isLight: true, isLarge: false});
        expect(await renderer.getImageDetails(png)).toBe(details);
        expect(startDecode).toHaveBeenCalledTimes(1);
        expect(releaseImage).toHaveBeenCalledWith('src');
        expect(drawImage).toHaveBeenCalledTimes(1);
    });
    test('stops oversized inline, streamed and high-resolution inputs before invoking a decoder', async () => {
        const bytes = new Uint8Array(MAX_IMAGE_BYTES + 1);
        const cancel = jest.fn();
        const stream = new ReadableStream<Uint8Array>({start: (controller) => controller.enqueue(bytes), cancel});
        const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream, {headers: {'Content-Type': 'image/png'}}));
        await expect(renderer.getImageDetails(`data:image/png;base64,${'a'.repeat(MAX_IMAGE_BYTES)}`)).rejects.toThrow('oversized');
        expect(fetch).not.toHaveBeenCalled();
        await expect(renderer.getImageDetails(`${origin}/ordinary.png`)).rejects.toThrow('byte limit');
        expect(cancel).toHaveBeenCalledTimes(1);
        // Only the header is needed to classify a 1280 by 1024 photograph.
        const header = readInlineImage(png).bytes.slice(0, 24);
        const view = new DataView(header.buffer);
        view.setUint32(16, 1280);
        view.setUint32(20, 1024);
        fetch.mockResolvedValue(new Response(header, {headers: {'Content-Type': 'image/png'}}));
        await expect(renderer.getImageDetails(`${origin}/photo.png`)).resolves.toMatchObject({dataURL: '', isLarge: true});
        expect(startDecode).not.toHaveBeenCalled();
        expect(drawImage).not.toHaveBeenCalled();
    });
    test('shares duplicate reads, caps in-flight streams and frees the slots on timeout', async () => {
        jest.useFakeTimers();
        const cancel = jest.fn();
        const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            new Response(new ReadableStream<Uint8Array>({cancel}), {headers: {'Content-Type': 'image/png'}}));
        const url = (i: number) => `${origin}/icon-${i}.png`;
        const reads = Array.from({length: 8}, (_, i) => renderer.getImageDetails(url(i)));
        const duplicate = renderer.getImageDetails(url(0));
        const settled = Promise.allSettled([...reads, duplicate]);
        await expect(renderer.getImageDetails(url(8))).rejects.toThrow('busy');
        expect(fetch).toHaveBeenCalledTimes(8);
        await jest.advanceTimersByTimeAsync(5000);
        expect((await settled).every((result) => result.status === 'rejected')).toBe(true);
        expect(cancel).toHaveBeenCalledTimes(8);
        expect(startDecode).not.toHaveBeenCalled();
        expect(fetch.mock.calls[0][1]).toMatchObject({credentials: 'omit', redirect: 'error', mode: 'same-origin'});
        expect(fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
        jest.useRealTimers();
        await expect(renderer.getImageDetails(png)).resolves.toMatchObject({isLight: true});
    });
    test('teardown and deadline each release an outstanding decode and allow a fresh render', async () => {
        jest.useFakeTimers();
        finishLoad = false;
        const first = renderer.getImageDetails(png);
        renderer.cleanImageProcessingCache();
        await expect(first).rejects.toThrow('cancelled');
        const next = expect(renderer.getImageDetails(png)).rejects.toThrow('cancelled');
        await jest.advanceTimersByTimeAsync(5000);
        await next;
        expect(releaseImage).toHaveBeenCalledTimes(2);
        expect(drawImage).not.toHaveBeenCalled();
        jest.useRealTimers();
        finishLoad = true;
        await expect(renderer.getImageDetails(png)).resolves.toMatchObject({isLight: true});
    });
});
