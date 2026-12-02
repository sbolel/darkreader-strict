import {fileURLToPath} from 'node:url';

import {launch} from 'puppeteer-core';

import {getChromePath} from './paths.js';

export async function loadChromeMV3Release(t) {
    const browser = await launch({
        executablePath: await getChromePath(),
        headless: true,
        pipe: true,
        enableExtensions: true,
        args: [
            '--enable-unsafe-extension-debugging', '--disable-background-networking', '--disable-sync',
            '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
        ],
    });
    t.after(() => browser.close());
    const extensionDir = fileURLToPath(new URL('../../build/release/chrome-mv3', import.meta.url));
    const id = await browser.installExtension(extensionDir);
    const workerTarget = await browser.waitForTarget((target) => target.type() === 'service_worker' && target.url().startsWith(`chrome-extension://${id}/`));
    return {browser, workerTarget};
}
