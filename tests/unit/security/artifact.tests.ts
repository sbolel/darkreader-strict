import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import ts from 'typescript';

import {rootDir, rootPath} from '../../support/test-utils';

const releaseDir = 'build/release/chrome-mv3';
const readArtifact = (path: string) => readFileSync(rootPath(releaseDir, path), 'utf8');
let manifest: chrome.runtime.ManifestV3;

beforeAll(() => {
    // Always inspect a fresh release, including on a clean checkout.
    execFileSync(process.execPath, ['tasks/cli.js', 'build', '--release', '--chrome-mv3'], {cwd: rootDir, timeout: 180000});
    manifest = JSON.parse(readArtifact('manifest.json'));
}, 190000);

test('manifest confines scripts to the isolated world on permitted sites', () => {
    expect(manifest.name).toBe('Dark Reader Strict');
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions?.sort()).toEqual(['alarms', 'scripting', 'storage']);
    expect(manifest.content_security_policy?.extension_pages).toBe("script-src 'self'; object-src 'none'; connect-src https:;");
    expect(manifest.content_scripts?.length).toBeGreaterThan(0);
    for (const script of manifest.content_scripts!) {
        expect(script.world).toBe('ISOLATED');
        expect(script.match_about_blank).toBe(false);
        expect(script.exclude_matches).toEqual(expect.arrayContaining([
            '*://*.localhost/*', '*://*.local/*', '*://*.internal/*', '*://*.lan/*', '*://*.home.arpa/*',
            '*://*.1password.com/*', '*://*.bitwarden.com/*', '*://*.bitwarden.eu/*', '*://*.proton.me/pass/*',
            '*://*.dashlane.com/*', '*://accounts.google.com/*', '*://login.microsoftonline.com/*', '*://*.okta.com/*', '*://*.duosecurity.com/*',
        ]));
        expect(script.exclude_globs).toEqual(expect.arrayContaining(['*://10.*/*', '*://192.168.*/*', '*://172.31.*/*', '*://[*']));
        expect(script.js).toEqual(['inject/entry.js']);
    }
    expect(existsSync(rootPath(releaseDir, 'inject/proxy.js'))).toBe(false);
});

test('release worker contains one policy-controlled fetch and no remote service client', () => {
    const worker = readArtifact(manifest.background!.service_worker!);
    // Inspect executable calls. The bundled site-fix data can legitimately contain URLs.
    const file = ts.createSourceFile('worker.js', worker, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const fetchOwners: string[] = [];
    function visit(node: ts.Node, owner: string) {
        if (ts.isFunctionDeclaration(node)) {
            owner = node.name?.text || '';
        }
        if (ts.isCallExpression(node) && /(?:^|\.)fetch$/.test(node.expression.getText(file))) {
            fetchOwners.push(owner);
            expect(node.arguments[0].getText(file)).toBe('value');
        }
        ts.forEachChild(node, (child) => visit(child, owner));
    }
    visit(file, '');
    expect(fetchOwners).toEqual(['fetchStylesheet']);
    expect(worker).toContain('if (!isAllowedFetchURL(value))');
    expect(worker).not.toMatch(/new (?:XMLHttpRequest|WebSocket)\(|setUninstallURL|fontSettings|world:\s*["']MAIN["']/);
    expect(worker).not.toMatch(/darkreader\.org\/blog\/posts\.json|raw\.githubusercontent\.com\/darkreader\/darkreader\/main\/src\/config/);
});

test('content and UI bundles omit page-world bridges and OS font queries', () => {
    const script = readArtifact('inject/index.js');
    expect(script).not.toMatch(/__darkreader__(?:inlineScriptsAllowed|updateSheet|stylesheetProxy__arg|blobURLCheckResponse|isDefined|shadowDomAttaching|adoptedStyleSheetsChange)|__darkreader_activate__|window\.postMessage\(/);
    for (const path of ['ui/options/index.js', 'ui/popup/index.js']) {
        expect(readArtifact(path)).not.toContain('fontSettings');
    }
});
