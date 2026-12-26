import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {
    appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, before, test} from 'node:test';

const ORIGIN = 'https://github.com/sbolel/darkreader-strict.git';
const UPSTREAM = 'https://github.com/darkreader/darkreader.git';
const WRONG = 'https://github.com/example/unrelated.git';
const PR = 'repos/sbolel/darkreader-strict/pulls/12';
const BASELINE = 'v4.9.138';
const RELEASE = 'v4.9.139';
const RELEASE_REF = 'refs/tags/' + RELEASE;
const MAIN = 'refs/heads/main';
const TRACKING = 'refs/remotes/origin/main';
const file = fileURLToPath(import.meta.url);

function json(path) {
    return JSON.parse(readFileSync(path, 'utf8'));
}

function gitArgs(args) {
    return ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgSign=false', ...args];
}

function git(cwd, env, ...args) {
    return execFileSync(env.RUNBOOK_GIT, gitArgs(args), {cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}

function shim(tool, args, env) {
    const state = json(env.RUNBOOK_STATE);
    appendFileSync(env.RUNBOOK_LOG, JSON.stringify({tool, args}) + '\n');
    if (tool === 'git') {
        const [operation] = args;
        const transports = Object.entries(state.remotes).flatMap(([url, path]) => ['-c', 'url.' + path + '.insteadOf=' + url]);
        const getUrl = operation === 'ls-remote' && args.includes('--get-url');
        const config = getUrl
            ? (state.rewriteUrl ? ['-c', 'url.' + WRONG + '.insteadOf=' + state.rewriteUrl] : [])
            : (['clone', 'fetch', 'ls-remote'].includes(operation) ? transports : []);
        if (operation === 'fetch' && state.failFetch && args.includes('origin')) {
            console.error('Fixture origin fetch failed');
            return 1;
        }
        const swap = state.swapTag && ['rev-parse', 'show-ref'].includes(operation)
            && args.some((arg) => arg === RELEASE_REF || arg === RELEASE_REF + '^{object}');
        const result = spawnSync(env.RUNBOOK_GIT, gitArgs([...config, ...args]), {
            env, encoding: 'utf8', stdio: swap ? 'pipe' : 'inherit',
        });
        if (swap && result.status === 0 && result.stdout.trim() === state.tag) {
            git(process.cwd(), env, 'update-ref', RELEASE_REF, state.checkpoint);
            appendFileSync(env.RUNBOOK_LOG, JSON.stringify({tool: 'tag moved', args: []}) + '\n');
        }
        if (swap) {
            process.stdout.write(result.stdout || '');
            process.stderr.write(result.stderr || '');
        }
        return result.status ?? 1;
    }

    assert.equal(tool, 'gh');
    assert.equal(args[0], 'api');
    const flagsWithValue = ['--hostname', '--method', '-X', '--jq', '-q', '-f', '-F', '--field', '--raw-field', '-H', '--header'];
    const endpoint = args.find((arg, index) => index > 0 && !arg.startsWith('-') && !flagsWithValue.includes(args[index - 1]));
    const methodFlag = args.findIndex((arg) => arg === '--method' || arg === '-X');
    const method = methodFlag < 0 ? 'GET' : args[methodFlag + 1];
    let value;
    let status = 0;
    if (endpoint === 'user' && method === 'GET') {
        value = {login: state.login};
        status = state.loginStatus;
    } else if (endpoint === PR && method === 'GET') {
        value = state.pr;
    } else if (endpoint === PR + '/merge' && method === 'PUT') {
        if (state.put === '405' || state.put === '409') {
            console.error('gh: mock rejection (HTTP ' + state.put + ')');
            console.error(JSON.stringify({message: 'Fixture response body'}));
            return 1;
        }
        if (state.put === 'false') {
            value = {merged: false, sha: state.merge, message: 'Fixture response was not successful'};
        } else {
            state.pr = {...state.pr, merged: true, state: 'closed', merge_commit_sha: state.merge};
            writeFileSync(env.RUNBOOK_STATE, JSON.stringify(state));
            git(state.remotes[ORIGIN], env, 'update-ref', MAIN, state.merge);
            if (state.put === 'lost') {
                console.error('gh: fixture lost the response after the server committed the merge');
                return 1;
            }
            value = {merged: true, sha: state.putResponseSha, message: 'Fixture merged'};
        }
    } else if (endpoint?.startsWith('repos/sbolel/darkreader-strict/commits/') && method === 'GET') {
        const sha = endpoint.split('/').at(-1);
        const verified = !state.unsigned.includes(sha);
        value = {sha, commit: {verification: {verified, reason: verified ? 'valid' : 'unsigned'}}};
    } else {
        throw new Error('Unexpected mock GitHub API call: ' + JSON.stringify(args));
    }
    const jq = args.findIndex((arg) => arg === '--jq' || arg === '-q');
    const body = JSON.stringify(value) + '\n';
    process.stdout.write(jq < 0 ? body : execFileSync(env.RUNBOOK_JQ, ['-r', args[jq + 1]], {input: body, env, encoding: 'utf8'}));
    return status;
}

if (process.argv[2] === '--fixture-shim') {
    process.exitCode = shim(process.argv[3], process.argv.slice(4), process.env);
} else {
    runbookTests();
}

function readSnippets() {
    const document = readFileSync(process.env.UPSTREAM_SYNC_RUNBOOK || new URL('../SECURITY_HARDENING.md', import.meta.url), 'utf8');
    const section = document.split(/^## Sync with a future upstream release\s*$/m)[1]?.split(/^## /m)[0];
    assert.ok(section, 'Runbook section is present');
    const parts = section.split(/^### (.+)$/m);
    const fences = (text) => [...text.matchAll(/^```sh\n([\s\S]*?)^```$/gm)].map((match) => match[1]);
    const snippets = {shared: fences(parts[0]).join('\n')};
    const labels = {Prepare: 'prepare', Review: 'review', Merge: 'merge', Verify: 'verify'};
    for (let i = 1; i < parts.length; i += 2) {
        const phase = labels[parts[i].split(' ')[0]];
        if (phase) {
            snippets[phase] = fences(parts[i + 1]).join('\n');
        }
    }
    if (!snippets.prepare) {
        // The reviewed runbook has a preparation fence before its first subheading.
        snippets.prepare = snippets.shared;
        snippets.shared = '';
        snippets.legacy = true;
    }
    for (const phase of ['prepare', 'merge', 'verify']) {
        assert.ok(snippets[phase], 'Documented ' + phase + ' commands are present');
    }
    return snippets;
}

function runbookTests() {
    const snippets = readSnippets();
    const root = mkdtempSync(join(tmpdir(), 'upstream-sync-test-'));
    const fixtureRepo = join(root, 'seed');
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    const resolveCommand = (name) => execFileSync('/bin/sh', ['-c', 'command -v ' + name], {encoding: 'utf8'}).trim();
    const env = {
        PATH: bin + ':/usr/bin:/bin',
        HOME: home,
        XDG_CONFIG_HOME: home,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_TERMINAL_PROMPT: '0',
        GIT_EDITOR: 'true',
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
        RUNBOOK_NODE: process.execPath,
        RUNBOOK_TEST_FILE: file,
        RUNBOOK_GIT: resolveCommand('git'),
        RUNBOOK_JQ: resolveCommand('jq'),
    };
    const ids = {};
    before(() => {
        mkdirSync(bin);
        mkdirSync(home);
        mkdirSync(fixtureRepo);
        symlinkSync(env.RUNBOOK_JQ, join(bin, 'jq'));
        for (const name of ['git', 'gh']) {
            writeFileSync(join(bin, name), '#!/bin/sh\nexec "$RUNBOOK_NODE" "$RUNBOOK_TEST_FILE" --fixture-shim ' + name + ' "$@"\n', {mode: 0o700});
        }
        git(fixtureRepo, env, 'init', '-q', '-b', 'main');
        const tree = git(fixtureRepo, env, 'write-tree');
        const commit = (message, ...parents) => git(fixtureRepo, env, 'commit-tree', tree, '-m', message, ...parents.flatMap((parent) => ['-p', parent]));
        ids.checkpoint = commit('Original upstream v4.9.138');
        ids.release = commit('Original upstream v4.9.139', ids.checkpoint);
        ids.base = commit('Rewritten Strict baseline', ids.checkpoint);
        ids.obsolete = commit('Obsolete fork lineage', ids.checkpoint);
        ids.head = commit('Sync branch', ids.base, ids.release);
        ids.stale = commit('Unexpected merge of obsolete fork lineage', ids.head, ids.obsolete);
        ids.merge = commit('GitHub merge commit', ids.base, ids.head);
        ids.wrongParent = commit('Merge with the wrong PR parent', ids.base, ids.stale);
        ids.wrongBase = commit('Merge with the wrong first parent', ids.obsolete, ids.head);
        ids.unrelated = commit('Merged fork PR without the upstream release', ids.base, ids.obsolete);
        ids.advanced = commit('Main advanced following merge', ids.merge);
        git(fixtureRepo, env, 'update-ref', MAIN, ids.base);
    });
    after(() => rmSync(root, {recursive: true, force: true}));

    function fixture(context, options = {}) {
        const dir = mkdtempSync(join(root, 'case-'));
        context.after(() => rmSync(dir, {recursive: true, force: true}));
        const repos = Object.fromEntries(['origin', 'upstream', 'sync'].map((name) => [name, join(dir, name)]));
        for (const repo of Object.values(repos)) {
            cpSync(fixtureRepo, repo, {recursive: true});
        }
        git(repos.origin, env, 'update-ref', 'refs/tags/' + BASELINE, ids.obsolete);
        git(repos.upstream, env, 'update-ref', 'refs/tags/' + BASELINE, ids.checkpoint);
        git(repos.upstream, env, 'update-ref', MAIN, ids.release);
        git(repos.sync, env, 'update-ref', 'refs/tags/' + BASELINE, ids.checkpoint);
        if (options.annotated) {
            git(repos.upstream, env, 'tag', '-a', RELEASE, '-m', 'Release notes', ids.release);
        } else {
            git(repos.upstream, env, 'update-ref', RELEASE_REF, ids.release);
        }

        const tag = git(repos.upstream, env, 'rev-parse', RELEASE_REF);
        const head = options.head || ids.head;
        const main = options.main || ids.base;
        const state = {
            remotes: { [ORIGIN]: repos.origin, [UPSTREAM]: repos.upstream, [WRONG]: repos.origin },
            login: options.login || 'sbolel',
            loginStatus: options.loginStatus || 0,
            put: options.put || 'ok',
            putResponseSha: options.putResponseSha || options.merge || ids.merge,
            merge: options.merge || ids.merge,
            tag,
            checkpoint: ids.checkpoint,
            swapTag: options.swapTag,
            failFetch: options.failFetch,
            rewriteUrl: options.rewriteUrl,
            unsigned: options.unsigned || [ids.release],
            pr: {
                number: 12,
                merged: false,
                state: 'open',
                merge_commit_sha: ids.merge,
                base: {repo: {full_name: 'sbolel/darkreader-strict'}, ref: 'main', sha: ids.base},
                head: {sha: head, ref: 'sync/' + RELEASE},
                ...options.pr,
            },
        };
        git(repos.origin, env, 'update-ref', MAIN, main);
        git(repos.sync, env, 'update-ref', TRACKING, options.tracking || ids.base);
        git(repos.sync, env, 'update-ref', MAIN, ids.base);
        git(repos.sync, env, 'switch', '-q', '-c', 'sync/' + RELEASE, head);
        git(repos.sync, env, 'remote', 'add', 'origin', options.wrong === 'origin' ? WRONG : ORIGIN);
        git(repos.sync, env, 'remote', 'add', 'upstream', options.wrong === 'upstream' ? WRONG : UPSTREAM);
        git(repos.sync, env, 'fetch', '-q', '--no-tags', repos.upstream, RELEASE_REF + ':' + RELEASE_REF);
        if (options.wrong === 'upstream') {
            git(repos.origin, env, 'update-ref', RELEASE_REF, tag);
        }
        const stateFile = join(dir, 'api.json');
        const log = join(dir, 'calls.jsonl');
        writeFileSync(stateFile, JSON.stringify(state));
        writeFileSync(log, '');
        const scriptEnv = {
            ...env, GH_HOST: 'alternate.example.invalid',
            RUNBOOK_STATE: stateFile, RUNBOOK_LOG: log,
            sync_tag: RELEASE, sync_tag_oid: tag, sync_pr: '12',
            sync_base: ids.base, sync_head: head, sync_fork_commits: options.forkCommits ?? ids.head,
        };
        const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
        return {
            dir, repos, tag, calls, readState: () => json(stateFile),
            put: () => calls().filter(({tool, args}) => tool === 'gh' && args.includes('PUT')),
            setPR(pr) {
                writeFileSync(stateFile, JSON.stringify({...json(stateFile), pr}));
            },
            run(phase, cwd = repos.sync, variables = {}) {
                const source = [snippets.shared, snippets[phase]].join('\n')
                    .replace("sync_pr='PR_NUMBER'", "sync_pr='12'")
                    .replace("sync_head='REVIEWED_FULL_HEAD_SHA'", "sync_head='" + head + "'")
                    .replace("sync_tag='vX.Y.Z'", "sync_tag='" + RELEASE + "'");
                const result = spawnSync('/bin/sh', ['-c', source], {cwd, env: {...scriptEnv, ...variables}, encoding: 'utf8', timeout: 20000});
                assert.ifError(result.error);
                assert.equal(result.signal, null);
                return result;
            },
        };
    }

    for (const [remote, url] of [['origin', ORIGIN], ['upstream', UPSTREAM]]) {
        test('prepare rejects a rewritten ' + remote + ' URL before cloning', (context) => {
            const f = fixture(context, {rewriteUrl: url});
            const parent = join(f.dir, 'fresh');
            mkdirSync(parent);
            const result = f.run('prepare', parent);
            const gitCalls = f.calls().filter(({tool}) => tool === 'git');
            assert.ok(!gitCalls.some(({args}) => args[0] === 'clone'), diagnostic(result));
            assert.ok(gitCalls.some(({args}) => args[0] === 'ls-remote' && args.includes('--get-url') && args.includes(url)));
            rejected(result);
        });
    }

    const merged = (sha) => ({merged: true, state: 'closed', merge_commit_sha: sha || ids.merge});
    const diagnostic = ({status, stdout, stderr}) => JSON.stringify({status, stdout, stderr});
    function succeeded(result) {
        assert.equal(result.status, 0, diagnostic(result));
    }
    function rejected(result) {
        assert.notEqual(result.status, 0, diagnostic(result));
        assert.ok(!result.stdout.split('\n').includes(RELEASE), diagnostic(result));
    }
    function refused(f, phase = 'merge') {
        const result = f.run(phase);
        assert.equal(f.put().length, 0, diagnostic(result));
        rejected(result);
    }

    for (const annotated of [false, true]) {
        const kind = annotated ? 'an annotated' : 'a lightweight';
        test('fresh clone prepares and reviews ' + kind + ' release despite the fork tag collision', (context) => {
            const f = fixture(context, {annotated});
            const staleCheckout = join(f.dir, 'stale');
            cpSync(f.repos.sync, staleCheckout, {recursive: true});
            git(staleCheckout, env, 'update-ref', MAIN, ids.obsolete);
            git(staleCheckout, env, 'update-ref', TRACKING, ids.obsolete);
            git(staleCheckout, env, 'update-ref', 'refs/tags/' + BASELINE, ids.obsolete);
            git(staleCheckout, env, 'update-ref', '-d', RELEASE_REF);
            const parent = join(f.dir, 'fresh');
            mkdirSync(parent);
            succeeded(f.run('prepare', snippets.legacy ? staleCheckout : parent));
            const sync = join(parent, 'sync');
            const head = git(sync, env, 'rev-parse', 'HEAD');
            assert.equal(git(sync, env, 'rev-parse', 'HEAD^1'), ids.base);
            assert.equal(git(sync, env, 'rev-parse', 'HEAD^2'), ids.release);
            assert.equal(git(sync, env, 'config', '--get', 'remote.origin.tagOpt'), '--no-tags');
            // The fixture disables real signing with -c. Check the documented clone's stored setting.
            assert.equal(git(sync, env, 'config', '--local', '--bool', '--get', 'commit.gpgSign'), 'true');
            assert.equal(git(sync, env, 'rev-parse', 'refs/tags/' + BASELINE), ids.checkpoint);
            assert.equal(git(staleCheckout, env, 'rev-parse', 'refs/tags/' + BASELINE), ids.obsolete);
            assert.equal(git(f.repos.origin, env, 'rev-parse', 'refs/tags/' + BASELINE), ids.obsolete);
            assert.equal(git(f.repos.upstream, env, 'rev-parse', 'refs/tags/' + BASELINE), ids.checkpoint);
            const {pr} = f.readState();
            f.setPR({...pr, head: {...pr.head, sha: head}});
            assert.ok(snippets.review, 'Documented review commands are present');
            succeeded(f.run('review', sync, {sync_head: head, sync_fork_commits: head}));
            assert.equal(f.put().length, 0);
        });
    }

    test('the merge refuses unreviewed stale fork history despite valid upstream ancestry and verified commits', (context) => {
        const f = fixture(context, {head: ids.stale, forkCommits: ids.stale + ' ' + ids.head});
        if (snippets.review) {
            refused(f, 'review');
        }
        refused(f);
    });

    test('the complete reviewed inventory cannot authorize obsolete fork ancestry', async (context) => {
        for (const phase of ['review', 'merge']) {
            await context.test(phase, (subtest) => {
                assert.ok(snippets[phase], 'Documented ' + phase + ' commands are present');
                const f = fixture(subtest, {head: ids.stale});
                const inventory = git(f.repos.sync, env, 'rev-list', '--topo-order', ids.stale, '--not', ids.base, ids.release).split('\n');
                assert.ok(inventory.includes(ids.obsolete));
                git(f.repos.sync, env, 'merge-base', '--is-ancestor', ids.release, ids.stale);
                assert.equal(git(f.repos.sync, env, 'rev-parse', 'refs/tags/' + BASELINE), ids.checkpoint);
                assert.equal(git(f.repos.origin, env, 'rev-parse', 'refs/tags/' + BASELINE), ids.obsolete);
                const result = f.run(phase, f.repos.sync, {sync_fork_commits: inventory.join(' ')});
                assert.equal(f.put().length, 0, diagnostic(result));
                rejected(result);
            });
        }
    });

    for (const [description, changed] of [
        ['PR number', () => ({number: 13})],
        ['base repository', () => ({base: {repo: {full_name: 'different/project'}, ref: 'main', sha: ids.base}})],
        ['base branch', () => ({base: {repo: {full_name: 'sbolel/darkreader-strict'}, ref: 'other', sha: ids.base}})],
        ['base SHA', () => ({base: {repo: {full_name: 'sbolel/darkreader-strict'}, ref: 'main', sha: ids.advanced}})],
        ['head SHA', () => ({head: {sha: ids.stale}})],
    ]) {
        test('the merge sends zero PUTs with a different ' + description, (context) => refused(fixture(context, {pr: changed()})));
    }

    test('every GitHub request pins github.com even when alternate GH_HOST returns sbolel', (context) => {
        const f = fixture(context);
        succeeded(f.run('merge'));
        const gh = f.calls().filter(({tool}) => tool === 'gh');
        assert.ok(gh.length > 0);
        for (const {args} of gh) {
            assert.equal(args[args.indexOf('--hostname') + 1], 'github.com', JSON.stringify(args));
        }
    });

    test('a failing identity lookup that prints sbolel sends zero PUTs', (context) => {
        refused(fixture(context, {loginStatus: 1}));
    });

    test('a successful identity lookup for a different login sends zero PUTs', (context) => {
        refused(fixture(context, {login: 'other-account'}));
    });

    for (const alreadyMerged of [false, true]) {
        test('a closed PR ' + (alreadyMerged ? 'with' : 'without') + ' a completed merge sends zero PUTs', (context) => {
            const f = fixture(context, {pr: alreadyMerged ? merged() : {state: 'closed'}, main: alreadyMerged ? ids.merge : ids.base});
            refused(f);
        });
    }

    for (const annotated of [false, true]) {
        const change = annotated ? 'reannotation at the same commit' : 'moving a tag to an older reachable commit';
        for (const phase of ['merge', 'verify']) {
            test(change + ' after review fails ' + phase, (context) => {
                const f = fixture(context, {annotated, pr: phase === 'verify' ? merged() : undefined, main: phase === 'verify' ? ids.merge : ids.base});
                if (annotated) {
                    git(f.repos.upstream, env, 'tag', '-a', '-f', RELEASE, '-m', 'Changed release notes', ids.release);
                } else {
                    git(f.repos.upstream, env, 'update-ref', RELEASE_REF, ids.checkpoint);
                }
                git(f.repos.sync, env, 'fetch', '-q', f.repos.upstream, '+' + RELEASE_REF + ':' + RELEASE_REF);
                assert.notEqual(git(f.repos.sync, env, 'rev-parse', RELEASE_REF), f.tag);
                assert.equal(git(f.repos.sync, env, 'rev-parse', RELEASE_REF + '^{commit}'), annotated ? ids.release : ids.checkpoint);
                refused(f, phase);
            });
        }
    }

    test('a pinned release absent from the reviewed head sends zero PUTs', (context) => {
        refused(fixture(context, {head: ids.unrelated, forkCommits: ids.unrelated + ' ' + ids.obsolete}));
    });

    test('an unsigned fork-only commit sends zero PUTs', (context) => {
        refused(fixture(context, {unsigned: [ids.release, ids.head]}));
    });

    for (const wrong of ['origin', 'upstream']) {
        test('verification rejects the wrong ' + wrong + ' before any fetch', (context) => {
            const f = fixture(context, {wrong, pr: merged(), main: ids.merge});
            const result = f.run('verify');
            assert.ok(!f.calls().some(({tool, args}) => tool === 'git' && args[0] === 'fetch'), diagnostic(result));
            rejected(result);
        });
    }

    for (const reachable of [false, true]) {
        test('a local tag move after its comparison fails with ' + (reachable ? 'reachable' : 'unreachable') + ' reviewed ancestry', (context) => {
            const f = fixture(context, {
                swapTag: true,
                head: reachable ? ids.head : ids.obsolete,
                main: reachable ? ids.merge : ids.unrelated,
                pr: merged(reachable ? ids.merge : ids.unrelated),
            });
            const result = f.run('verify');
            assert.ok(f.calls().some(({tool}) => tool === 'tag moved'), diagnostic(result));
            rejected(result);
        });
    }

    for (const annotated of [false, true]) {
        const kind = annotated ? 'annotated' : 'lightweight';
        test('verifies matching reachable ' + kind + ' tag with a confirmed PR merge', (context) => {
            const f = fixture(context, {annotated, pr: merged(), main: ids.advanced});
            const result = f.run('verify');
            succeeded(result);
            assert.equal(result.stdout.trim(), RELEASE);
        });
        test('positive ' + kind + ' merge submits the reviewed head once and reads the same PR back', (context) => {
            const f = fixture(context, {annotated});
            succeeded(f.run('merge'));
            const [put] = f.put();
            assert.equal(f.put().length, 1);
            assert.ok(put.args.includes(PR + '/merge') && put.args.includes('sha=' + ids.head) && put.args.includes('merge_method=merge'));
            const gh = f.calls().filter(({tool}) => tool === 'gh');
            const write = gh.findIndex(({args}) => args.includes('PUT'));
            assert.ok(gh.slice(0, write).some(({args}) => args.includes(PR)), 'preflight reads the reviewed PR');
            assert.ok(gh.slice(write + 1).some(({args}) => args.includes(PR)), 'readback confirms the merged PR');
            assert.equal(git(f.repos.origin, env, 'rev-parse', MAIN), ids.merge);
        });
    }

    for (const missing of ['sync', 'upstream']) {
        test('a missing release ref in ' + missing + ' stops verification', (context) => {
            const f = fixture(context, {pr: merged(), main: ids.merge});
            git(f.repos[missing], env, 'update-ref', '-d', RELEASE_REF);
            rejected(f.run('verify'));
        });
    }

    test('matching tag identities without reachable ancestry fail verification', (context) => {
        const f = fixture(context, {head: ids.obsolete, pr: merged(ids.unrelated), main: ids.unrelated});
        rejected(f.run('verify'));
    });

    for (const failFetch of [true, false]) {
        test('cached reachable history cannot pass verification when ' + (failFetch ? 'fetch fails' : 'canonical main no longer contains the merge'), (context) => {
            const f = fixture(context, {failFetch, tracking: ids.merge, pr: merged()});
            rejected(f.run('verify'));
            assert.ok(f.calls().some(({tool, args}) => tool === 'git' && args[0] === 'fetch' && args.includes('origin')));
        });
    }

    test('an open PR with a populated merge SHA and a reachable tag is not completed', (context) => {
        const f = fixture(context, {main: ids.merge});
        rejected(f.run('verify'));
    });

    for (const [description, wrongParent] of [['first parent', 'wrongBase'], ['PR parent', 'wrongParent']]) {
        test('a reachable merge with the wrong ' + description + ' fails completion verification', (context) => {
            const f = fixture(context, {pr: merged(ids[wrongParent]), main: ids[wrongParent]});
            rejected(f.run('verify'));
        });
    }

    test('a lost response that was applied is confirmed through readback with a single PUT', (context) => {
        const f = fixture(context, {put: 'lost'});
        const result = f.run('merge');
        assert.equal(f.put().length, 1, diagnostic(result));
        assert.equal(f.readState().pr.merged, true);
        succeeded(result);
        const gh = f.calls().filter(({tool}) => tool === 'gh');
        const write = gh.findIndex(({args}) => args.includes('PUT'));
        assert.ok(gh.slice(write + 1).some(({args}) => args.includes(PR)), 'the exact PR was read after dispatch');
    });

    test('a positive response with a different valid SHA from readback fails completion verification', (context) => {
        const f = fixture(context, {putResponseSha: ids.wrongParent});
        const result = f.run('merge');
        rejected(result);
        assert.equal(f.put().length, 1);
        assert.equal(f.readState().pr.merge_commit_sha, ids.merge);
        const gh = f.calls().filter(({tool}) => tool === 'gh');
        const write = gh.findIndex(({args}) => args.includes('PUT'));
        assert.ok(gh.slice(write + 1).some(({args}) => args.includes(PR)), 'the exact PR was read after dispatch');
    });

    for (const put of ['405', '409', 'false']) {
        test('the merge fails safely after response ' + put, (context) => {
            const f = fixture(context, {put});
            rejected(f.run('merge'));
            assert.equal(f.put().length, 1);
            assert.equal(git(f.repos.origin, env, 'rev-parse', MAIN), ids.base);
            if (put !== 'false') {
                const gh = f.calls().filter(({tool}) => tool === 'gh');
                const write = gh.findIndex(({args}) => args.includes('PUT'));
                assert.ok(!gh.slice(write + 1).some(({args}) => args.includes(PR)), 'explicit rejection needs no PR readback');
            }
        });
    }
}
