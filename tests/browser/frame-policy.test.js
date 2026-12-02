import assert from 'node:assert/strict';
import test from 'node:test';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

test('Chrome MV3 checks intermediate paths, revokes only their descendants and rejects late renderer startup', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    // The helper disables DNS. Every response is supplied here, including the
    // synthetic origin needed to match the shipped path-sensitive rule.
    const ordinary = 'https://frames.example.org';
    const sensitive = 'https://frame-fixture.proton.me';
    const top = `${ordinary}/top`;
    const intermediate = `${sensitive}/mail`;
    const readableChild = `${sensitive}/child`;
    const unreadableChild = `${ordinary}/cross-origin-child`;
    const protectedParent = `${sensitive}/pass/initial`;
    const protectedChild = `${sensitive}/initial-child`;
    const sibling = `${ordinary}/sibling`;
    const frames = new Map([
        [top, [intermediate, protectedParent, sibling]],
        [intermediate, [readableChild, unreadableChild]],
        [protectedParent, [protectedChild]],
        [readableChild, []], [unreadableChild, []], [protectedChild, []], [sibling, []],
    ]);
    const page = await browser.newPage();
    await page.emulateMediaFeatures([{name: 'prefers-color-scheme', value: 'dark'}]);
    await page.setRequestInterception(true);
    page.on('request', (request) => {
        const children = frames.get(request.url());
        if (!children) {
            return request.respond({status: 404});
        }
        const markup = children.map((url) => `<iframe src="${url}"></iframe>`).join('');
        const shadowMarkup = request.url() === readableChild ? `
            <div id="populated-root"></div><div id="empty-root"></div>
            <script>
                document.querySelector('#populated-root').attachShadow({mode: 'open'}).innerHTML = '<p style="color: red">Populated</p>';
                document.querySelector('#empty-root').attachShadow({mode: 'open'});
            </script>` : '';
        return request.respond({status: 200, contentType: 'text/html', body: `<!doctype html><style>p {color: red}</style><p>Fixture</p>${shadowMarkup}${markup}`});
    });
    await page.goto(top);
    function frame(url) {
        const result = page.frames().find((doc) => doc.url() === url);
        assert.ok(result, url);
        return result;
    }

    function hasTheme() {
        return document.documentElement.dataset.darkreaderMode === 'dynamic';
    }

    function hasNoTheme() {
        return !document.documentElement.hasAttribute('data-darkreader-mode') && !document.querySelector('.darkreader');
    }
    await Promise.all([top, intermediate, readableChild, sibling].map((url) => frame(url).waitForFunction(hasTheme)));
    const child = frame(readableChild);
    await child.waitForFunction(() => getComputedStyle(document.querySelector('p')).color === 'rgb(255, 26, 26)');
    for (const url of [unreadableChild, protectedParent, protectedChild]) {
        assert.equal(await frame(url).evaluate(hasNoTheme), true, url);
    }

    const expectedShadowStyles = ['darkreader--inline', 'darkreader--invert', 'darkreader--override'];
    await child.waitForFunction((classes) => ['populated-root', 'empty-root'].every((id) => {
        const root = document.getElementById(id).shadowRoot;
        return classes.every((name) => root.querySelector(`.${ name}`));
    }), {timeout: 5000}, expectedShadowStyles);
    assert.equal(await child.evaluate(() => {
        const paragraph = document.getElementById('populated-root').shadowRoot.querySelector('p');
        return getComputedStyle(paragraph).color;
    }), 'rgb(255, 26, 26)');

    async function assertCleanShadowRoots() {
        const observed = await child.evaluate(async (classes) => {
            const empty = document.getElementById('empty-root').shadowRoot;
            if (!empty.querySelector('p')) {
                const paragraph = document.createElement('p');
                paragraph.style.color = 'red';
                empty.append(paragraph);
            }
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return ['populated-root', 'empty-root'].map((id) => {
                const root = document.getElementById(id).shadowRoot;
                return {
                    styles: classes.filter((name) => root.querySelector(`.${ name}`)),
                    color: getComputedStyle(root.querySelector('p')).color,
                };
            });
        }, expectedShadowStyles);
        const original = {styles: [], color: 'rgb(255, 0, 0)'};
        assert.deepEqual(observed, [original, original]);
    }

    const branch = [frame(intermediate), frame(readableChild), frame(unreadableChild)];
    await branch[0].evaluate(() => history.pushState({}, '', '/pass/after-navigation'));
    await Promise.all(branch.map((doc) => doc.waitForFunction(hasNoTheme)));
    await assertCleanShadowRoots();
    assert.equal(await child.$eval('p', (paragraph) => getComputedStyle(paragraph).color), 'rgb(255, 0, 0)');
    assert.equal(await frame(sibling).evaluate(hasTheme), true);

    // Deliver the same packaged files a late worker injection would deliver.
    // Observe both final state and transient style insertions between bundles.
    await child.evaluate(() => {
        window.fixtureThemeInsertions = 0;
        new MutationObserver((records) => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (node.nodeType === Node.ELEMENT_NODE && node.matches('.darkreader')) {
                        window.fixtureThemeInsertions++;
                    }
                }
            }
        }).observe(document, {subtree: true, childList: true});
    });
    const decisions = await worker.evaluate(async ({top, readableChild, unreadableChild, sibling}) => {
        const [tab] = await chrome.tabs.query({url: top});
        const results = await chrome.scripting.executeScript({
            target: {tabId: tab.id, allFrames: true}, world: 'ISOLATED',
            func: () => ({url: location.href, allowed: window.__darkreader__documentPolicy?.isAllowed() === true}),
        });
        const byURL = new Map(results.map((entry) => [entry.result.url, entry]));
        await chrome.scripting.executeScript({
            target: {tabId: tab.id, documentIds: [byURL.get(readableChild).documentId]},
            world: 'ISOLATED', files: ['inject/entry.js', 'inject/index.js'], injectImmediately: true,
        });
        return [readableChild, unreadableChild, sibling].map((url) => byURL.get(url).result.allowed);
    }, {top, readableChild, unreadableChild, sibling});
    assert.deepEqual(decisions, [false, false, true]);
    assert.equal(await child.evaluate(hasNoTheme), true);
    assert.equal(await child.evaluate(() => window.fixtureThemeInsertions), 0);
    await assertCleanShadowRoots();
    const inlineStyle = await child.evaluate(async () => {
        const paragraph = document.createElement('p');
        paragraph.style.color = 'red';
        document.body.append(paragraph);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return {color: getComputedStyle(paragraph).color, overridden: paragraph.hasAttribute('data-darkreader-inline-color')};
    });
    assert.deepEqual(inlineStyle, {color: 'rgb(255, 0, 0)', overridden: false});
    assert.equal(await frame(sibling).evaluate(hasTheme), true);
});


test('the allowed document has its fallback at first paint while the worker is delayed', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    await worker.evaluate(() => {
        const execute = chrome.scripting.executeScript.bind(chrome.scripting);
        const gate = new Promise((resolve) => {
            globalThis.releaseFixtureInjection = resolve;
        });
        chrome.scripting.executeScript = async (options) => {
            if (options.func) {
                await gate;
            }
            return execute(options);
        };
    });

    const page = await browser.newPage();
    await page.emulateMediaFeatures([{name: 'prefers-color-scheme', value: 'dark'}]);
    await page.setRequestInterception(true);
    page.on('request', (request) => request.respond({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><script>
            window.initialBackground = getComputedStyle(document.documentElement).backgroundColor;
        </script><p>First paint fixture</p>`,
    }));
    try {
        await page.goto('https://paint.example.org/');
        assert.equal(await page.evaluate(() => window.initialBackground), 'rgb(24, 26, 27)');
        await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0, {timeout: 2000});
        assert.equal(await page.evaluate(() => Boolean(document.querySelector('.darkreader--fallback'))), true);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.darkreaderMode), undefined);
    } finally {
        await worker.evaluate(() => globalThis.releaseFixtureInjection());
    }
    await page.waitForFunction(() => document.documentElement.dataset.darkreaderMode === 'dynamic', {timeout: 5000});

    await page.goto('https://paint.local/');
    assert.equal(await page.evaluate(() => window.initialBackground), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.darkreader'))), false);
});


test('numeric DNS names are themed while literal IPs stay free of fallback and renderer styling', {timeout: 30000}, async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    await worker.evaluate(() => {
        globalThis.fixtureInjectionRequests = [];
        chrome.runtime.onMessage.addListener((message, sender) => {
            if (message.type === 'cs-bg-request-injection') {
                globalThis.fixtureInjectionRequests.push(sender.url);
            }
        });
    });
    const page = await browser.newPage();
    await page.emulateMediaFeatures([{name: 'prefers-color-scheme', value: 'dark'}]);
    await page.evaluateOnNewDocument(() => {
        const containsThemeStyle = (node) => node?.nodeType === Node.ELEMENT_NODE &&
            (node.matches('.darkreader') || node.querySelector('.darkreader'));
        window.fixtureStyleSeen = Boolean(containsThemeStyle(document.documentElement));
        new MutationObserver((records) => {
            if (records.some((record) => record.type === 'attributes' ||
                [...record.addedNodes].some(containsThemeStyle))) {
                window.fixtureStyleSeen = true;
            }
        }).observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ['data-darkreader-mode']});
    });
    const hosts = new Map([
        ['https://10.example.org/', true],
        ['https://192.168.example.org/', true],
        ['http://10.13.14.15/', false],
        ['http://[fd00::25]/', false],
    ]);
    await page.setRequestInterception(true);
    page.on('request', (request) => request.respond(hosts.has(request.url()) ? {
        status: 200, contentType: 'text/html', body: '<!doctype html><style>p {color: red}</style><p>Hostname fixture</p>',
    } : {status: 404}));

    for (const [url, enabled] of hosts) {
        await page.goto(url);
        await page.bringToFront();
        if (enabled) {
            await page.waitForFunction(() => getComputedStyle(document.querySelector('p')).color === 'rgb(255, 26, 26)',
                {timeout: 5000});
        } else {
            const state = await page.evaluate(async () => {
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                return {styleSeen: window.fixtureStyleSeen, color: getComputedStyle(document.querySelector('p')).color};
            });
            assert.deepEqual(state, {styleSeen: false, color: 'rgb(255, 0, 0)'}, url);
        }
        const popupURL = await worker.evaluate(async () => {
            await chrome.action.openPopup();
            return chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup);
        });
        const target = await browser.waitForTarget((entry) => entry.type() === 'page' && entry.url() === popupURL);
        const popup = await target.asPage();
        const toggle = enabled ? '.site-toggle--active' : '.site-toggle--disabled';
        await popup.waitForSelector(toggle, {timeout: 5000});
        await popup.close();
    }
    const requests = await worker.evaluate(() => globalThis.fixtureInjectionRequests);
    assert.deepEqual([...new Set(requests)].sort(), [...hosts].filter(([, enabled]) => enabled).map(([url]) => url).sort());
});
