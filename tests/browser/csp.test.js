import assert from 'node:assert/strict';
import test from 'node:test';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

// Puppeteer runs this function inside the extension context being tested.
async function observeConnection(url) {
    const target = new URL(url);
    const controller = new AbortController();
    let socket;
    let timer;
    try {
        const violation = new Promise((resolve) => {
            self.addEventListener('securitypolicyviolation', (event) => {
                if (event.blockedURI === target.href || event.blockedURI === target.origin) {
                    resolve({
                        effectiveDirective: event.effectiveDirective,
                        disposition: event.disposition,
                        originalPolicy: event.originalPolicy,
                        isTrusted: event.isTrusted,
                    });
                }
            }, {signal: controller.signal});
        });
        let connection;
        if (target.protocol === 'https:') {
            connection = fetch(url, {credentials: 'omit', signal: controller.signal});
        } else {
            connection = new Promise((resolve, reject) => {
                socket = new WebSocket(url);
                socket.onopen = resolve;
                socket.onerror = reject;
            });
        }
        const blocked = connection.then(() => false, () => true);
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timed out waiting for a blocked connection and CSP violation for ${url}`)), 5000);
        });
        return await Promise.race([Promise.all([violation, blocked]), deadline]);
    } finally {
        clearTimeout(timer);
        controller.abort();
        socket?.close();
    }
}

test('Chrome MV3 enforces the extension connection policy', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    assert.ok(worker);
    const popupURL = await worker.evaluate(async () => {
        await chrome.action.openPopup();
        return chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup);
    });
    const popupTarget = await browser.waitForTarget((target) => target.type() === 'page' && target.url() === popupURL);
    const popup = await popupTarget.asPage();
    assert.ok(await popup.evaluate(() => chrome.extension.getViews({type: 'popup'}).includes(window)));

    const attempts = [
        ['HTTPS fetch', 'https://csp-probe.invalid/'],
        ['WebSocket', 'wss://csp-probe.invalid/'],
    ];
    for (const [name, context] of [['popup', popup], ['service worker', worker]]) {
        for (const [transport, url] of attempts) {
            await t.test(`${name} blocks ${transport} with connect-src`, async () => {
                const [violation, blocked] = await context.evaluate(observeConnection, url);
                assert.equal(blocked, true);
                assert.equal(violation.effectiveDirective, 'connect-src');
                assert.equal(violation.disposition, 'enforce');
                assert.equal(violation.isTrusted, true);
                assert.match(violation.originalPolicy, /(?:^|;)\s*connect-src\s+'none'\s*(?:;|$)/);
            });
        }
    }
});
