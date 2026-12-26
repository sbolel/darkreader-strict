import assert from 'node:assert/strict';
import test from 'node:test';

import {loadChromeMV3Release} from './chrome-mv3-release.js';

test('only trusted Chrome contexts can read and write local and sync storage', async (t) => {
    const {browser, workerTarget} = await loadChromeMV3Release(t);
    const worker = await workerTarget.worker();
    const options = await browser.newPage();
    await options.goto(await worker.evaluate(() => chrome.runtime.getURL('ui/options/index.html')));
    await options.waitForSelector('.settings-tab-panel');
    const key = 'strict-storage-fixture';
    for (const area of ['local', 'sync']) {
        await worker.evaluate((area, key) => chrome.storage[area].set({[key]: 'worker'}), area, key);
        assert.equal(await options.evaluate(async (area, key) => (await chrome.storage[area].get(key))[key], area, key), 'worker');
        await options.evaluate((area, key) => chrome.storage[area].set({[key]: 'ui'}), area, key);
    }
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request', (request) => request.respond({status: 200, contentType: 'text/html', body: '<!doctype html><p>Storage fixture</p>'}));
    await page.goto('https://storage.example.org/');
    await page.waitForFunction(() => document.documentElement.dataset.darkreaderMode === 'dynamic');
    const results = await worker.evaluate(async (url, key) => {
        const [tab] = await chrome.tabs.query({url});
        const [{result}] = await chrome.scripting.executeScript({
            target: {tabId: tab.id}, world: 'ISOLATED', args: [key],
            func: async (key) => {
                const allowed = [];
                for (const area of ['local', 'sync']) {
                    for (const operation of ['get', 'set']) {
                        try {
                            await chrome.storage[area][operation](operation === 'get' ? key : {[key]: 'document'});
                            allowed.push([area, operation]);
                        } catch {
                            // Chrome denies access to this storage area from the isolated world.
                        }
                    }
                }
                return {id: chrome.runtime.id, allowed};
            },
        });
        return {result, id: chrome.runtime.id};
    }, page.url(), key);
    assert.equal(results.result.id, results.id);
    assert.deepEqual(results.result.allowed, []);
    for (const area of ['local', 'sync']) {
        assert.equal(await worker.evaluate(async (area, key) => (await chrome.storage[area].get(key))[key], area, key), 'ui');
    }
});
