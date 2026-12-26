import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

test('the shipped Japanese copy distinguishes stroke width and optional settings sync', async () => {
    const path = new URL('../../build/release/chrome-mv3/_locales/ja/messages.json', import.meta.url);
    const messages = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(messages.text_stroke.message, '文字の縁取りの太さ');
    assert.match(messages.store_listing.message, /Dark Reader Strict/);
    assert.match(messages.store_listing.message, /設定の同期は初期状態では無効/);
    assert.match(messages.store_listing.message, /ニュースは配信されません/);
});
