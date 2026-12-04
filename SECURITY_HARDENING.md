# Dark Reader Strict for Chrome MV3

Dark Reader Strict can start and generate themes offline. It ships its site fixes, has no news subscription and makes no install or uninstall request. For stylesheets, it uses only the CSS rules Chrome exposes in the visited document. Browser-managed settings sync starts disabled on a fresh install and remains available as a separate user preference.

## Upstream security baseline

The fork started at Dark Reader `v4.9.135` (`dbf2a1029131280d9dab21ed29f1dfdeb51a6cc7`) and is synchronized through `v4.9.138` (`ea142c7a5029df3fa38110c35a43539a3d126cf0`). Its history includes `v4.9.117`, which fixed local stylesheet disclosure, and `v4.9.128`, which includes the bitmap disclosure fix for Chrome. [Upstream stylesheet advisory](https://github.com/darkreader/darkreader/security/advisories/GHSA-x369-mcw8-8rvj) · [Upstream bitmap advisory](https://github.com/darkreader/darkreader/security/advisories/GHSA-jh5x-rphw-x532)

The 4.9.137 and 4.9.138 updates preserve the fork’s generation-based storage protocol. A failed sync save falls back to local storage even if unrelated settings changed during the write. A newer explicit sync preference takes precedence. The shared request helper defaults to `no-store`. Cache use requires an explicit request and a verified same-origin HTTP(S) URL. In an extension it also requires a known non-private context. Opaque redirect retries stay uncached.

Packaged selector lists for inversion, ignored inline styles and detector hints are checked at build time. The new color fixes constrain palette substitutions to color properties or gradient stops. The Chrome release check selects the exact extension worker for the installed ID.

## Controls and trade-offs

| Area | Enforcement | Effect on users |
| --- | --- | --- |
| News, configuration and lifecycle | The worker imports six packaged configuration files at build time. Stored sync flags and remote-load requests cannot select another source. News always returns an empty list. The popup hides news and anniversary notifications. Installation metadata stays local. | Site-fix updates arrive with a new build. User-opened help links still work. |
| Packaged site-fix CSS | The Strict build parses the dynamic and inversion fix declarations. It drops imports, resource URLs, image sets and unsupported value functions, including inside shorthand declarations and custom properties. It packages identical filtered data in the worker and configuration files. | Neighboring color rules, selectors that contain URL text, and local color templates still apply. A fix that depended on an external asset can look different. |
| Privileged stylesheet requests | The worker rejects every stylesheet request before DNS resolution, including requests for the sender's own origin. An older content script in a permitted document receives an error with its request ID. | A page cannot induce a privileged stylesheet connection or receive response bytes through the worker. |
| Stylesheet access in the document | The isolated content script reads the CSS object model (CSSOM), including readable `@import` rules. Chrome enforces access on each sheet. | Inline, same-origin and CORS-readable rules can be themed. Inaccessible sheets and imports keep the site's styling, which can leave parts of a page light. |
| Extension CSP | Chrome enforces `default-src 'none'` and `connect-src 'none'`. The UI can load packaged scripts, styles, fonts, and images, plus data images. Frames, embedded objects, child workers, forms, and changes to the document base are denied. | Popup messaging, packaged icons and fonts, and local settings downloads work offline. Visited pages load their own resources under their own policies. [Chrome extension CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy) · [CSP connection directive](https://www.w3.org/TR/CSP3/#directive-connect-src) |
| Image analysis | The renderer accepts inline or same-origin images. Direct reads use Chrome's HTTP cache only outside incognito, omit credentials, reject redirects and enforce an image MIME and a 512 KiB streaming limit. Each document permits eight concurrent analyses, with a five-second deadline and cancellation on teardown. The renderer checks dimensions before allocating pixel buffers and keeps recent results in bounded, isolated memory. | Large, unsupported or slow images keep their page styling. Reloading a document starts a fresh cache. Page session storage cannot provide image metadata to the renderer. |
| Isolated execution | The release ships no page-world proxy. All programmatic injections target a browser-issued document ID in the isolated world. Theme updates use DOM observation and the existing animation-frame checks for ordinary and adopted stylesheets. | Closed shadow roots and some CSSOM edits, including replacements that preserve rule counts, can escape detection. Polling can cost more than proxy notifications. |
| Sensitive documents | The isolated bootstrap inspects the full ancestor chain. An ancestor on a path-sensitive origin needs a readable, observable permitted path. The worker validates the tab, sender and exact document, and each injected bundle rechecks the document before initialization. A protected route revokes the theme in affected descendants. | Vaults, login pages, local hosts and descendants whose sensitive ancestry cannot be verified keep their own appearance. Permitted sibling frames continue working. Site lists and the protected-pages toggle cannot override the policy. |
| Stored settings and UI messages | Chrome restricts local and sync storage to trusted extension contexts during worker startup. The worker, import and export paths project data onto the public settings schema. Firefox-family UI ports check the extension ID, exact UI URL and accepted operation before dispatch. | Importing a settings file preserves worker-owned records. Validation diagnostics identify fields and reasons. Isolated content scripts receive their theme through extension messaging. |
| Large synchronized settings | Sync publishes each changed setting and its uniquely named fragments together. The worker remembers generations this profile published or replaced and checks the current records before removal. Reads bound bytes and fragment counts. | A delayed record can still find its fragments. Unrecognized fragments may consume sync quota. Site lists stay arrays in memory, local fallback and backups. |
| Font and alarm permissions | Font choices come from a fixed list. The release registers no periodic wake, network-cache or news alarms. One-shot alarms serve enabled time or sunrise/sunset automation. Missing alarm APIs are tolerated. | Font choices do not reveal installed fonts. Scheduled transitions depend on Chrome's alarms API. |

The vault list covers 1Password, Bitwarden (.com and .eu), Dashlane, the Proton Pass host and `/pass` routes on Proton domains. The login list covers Google Accounts, Microsoft Online login, Okta and Duo Security. A cross-origin iframe below a path-sensitive Proton ancestor stays unthemed because Chrome exposes only the ancestor origin. A same-origin descendant can theme when it can read the full path and observe navigation. After revocation, a full navigation or reload starts a fresh eligibility check. [Chrome match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns) · [Chrome content-script matching](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)

The site-fix compiler covers extension-supplied CSS. Custom styles explicitly entered in the stylesheet editor or DevTools are applied as authored.

Strict themes inline SVG logos through their individual fill and stroke colors. It skips automatic whole-logo inversion because serializing a live SVG subtree would allocate the full markup before its size could be checked. SVG images supplied as bounded data or same-origin resources still go through image analysis.

### Fragment delivery and cleanup

A device can receive a new generation’s fragments before the root record that identifies them. The root can arrive even after the worker’s last read. Cleanup therefore requires evidence that this profile published or replaced the exact generation of the setting. It also checks the fragment index against the recorded count, rereads the live roots after inventory and excludes fragments published in the current save. The worker uses `getKeys` where available. Older Chrome versions read the quota-bounded sync area only to list keys and immediately discard the values.

The worker keeps up to 512 field and generation prefixes with fragment counts under `__strict_sync_generations_v1` in local storage. It records no setting values or site text there. This metadata stays outside sync, public settings and backups. Saving this record after successful publication and before cleanup allows a restarted worker to retry a failed removal. If the local record cannot be written, cleanup stops. The sync write may already have succeeded. The existing local fallback disables sync when its own write succeeds.

Unknown and evicted generations may remain in sync storage and consume quota. An offline device may send more pieces later. The protocol assumes fresh generation IDs for each changed publication. Replaying a previously retired ID or concurrently writing unversioned legacy keys has no equivalent ordering guarantee. Tests simulate separate profiles and both inventory APIs. They do not use live cloud accounts.

### Why background stylesheet requests fail closed

An HTTPS hostname can resolve to a private or loopback address. A separate DNS lookup cannot bind Chrome's later connection to the address that was checked. The supported Chrome versions also lack a portable guarantee that `targetAddressSpace: 'public'` will constrain that connection. Strict therefore skips the request entirely, including retries. The content script never fetches a second copy of an unreadable stylesheet. [Local Network Access draft, Fetch API](https://wicg.github.io/local-network-access/#fetch-api)

The other extension targets also use readable CSSOM and settle inaccessible-sheet lookups locally. The standalone library retains its explicit caller-supplied fetch callback. Thunderbird keeps its ordinary mail-message theming behavior. The tagged release workflow distributes only the Strict Chrome MV3 package.

## Build and install unpacked

From the repository root, install the locked dependencies and build the release.

```sh
npm ci
npm run code-style
npm test
npm run build -- --release --chrome-mv3
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose `build/release/chrome-mv3`, the directory containing `manifest.json`.
3. Confirm that Chrome displays **Dark Reader Strict**. Reload an ordinary web page to apply the theme. Disable another copy of Dark Reader on the same page when checking which extension supplied the theme.
4. After rebuilding, use **Reload** on the extension card and refresh the page.

The security tests send synthetic requests through the registered background message listener and assert that the network API receives zero calls. The artifact tests build a fresh Chrome MV3 release, require the exact CSP in the generated manifest, and check the worker bundle for network transports and DNS lookups. They also check the injected code and popup bundles. The build produces `build/release/darkreader-chrome-mv3.zip`.

With Chrome installed, run the native release tests and compare the exact archive with the tested directory. The verifier prints the ZIP's SHA-256 after it checks every member.

```sh
npm run test:chrome-mv3:release
python3 tasks/verify-chrome-mv3-release.py
```

The native suite uses disposable profiles with DNS disabled. It exercises the toolbar popup and service worker connection policy, remote subresource denial, downloads, readable and inaccessible stylesheets, image analysis, packaged site fixes, nested-frame revocation and storage isolation. The fixtures supply their own responses.

The tagged workflow runs style, unit, build and browser checks with read-only repository access. It verifies the ZIP against the tested files and makes only `darkreader-chrome-mv3.zip` available to the publishing job. That job requires successful verification on a version tag, checks the downloaded ZIP's SHA-256, and publishes that one file. Dependency installation and builds run in the read-only job. Manual workflow runs produce a verification artifact.

## Sync with a future upstream release

Run this from a clean checkout. The commands verify the upstream remote, select the newest stable three-part version tag advertised by upstream, create a `sync/<tag>` branch from `main`, and merge the upstream release without fast-forwarding. Querying `git tag --merged HEAD` instead of `--first-parent` detects upstream release tags reachable through the second parent of prior sync merges.

```sh
(
    set -eu
    test -z "$(git status --porcelain)"
    git switch main
    case "$(git remote get-url upstream)" in
        https://github.com/darkreader/darkreader|https://github.com/darkreader/darkreader.git|git@github.com:darkreader/darkreader.git) ;;
        *) echo "Unexpected upstream remote URL" >&2; exit 1 ;;
    esac
    git fetch upstream --tags
    old_base=$(git tag --merged HEAD --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-version:refname | head -n 1)
    new_base=$(git ls-remote --refs --tags --sort=-version:refname upstream |
        awk '$2 ~ /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/ {sub("^refs/tags/", "", $2); print $2; exit}')
    test -n "$old_base"
    test -n "$new_base"
    if test "$old_base" = "$new_base"; then
        echo "Already synced with $new_base"
        exit 0
    fi
    git merge-base --is-ancestor "$old_base" "$new_base"
    git merge-base --is-ancestor v4.9.138 "$new_base"
    git switch -c "sync/$new_base" main
    git merge --no-ff "$new_base"
)
```

If a conflict occurs, inspect `git status` and the affected upstream change (`git log --oneline "$old_base..$new_base"`). Preserve Strict choke points (deleted background network transport, disabled extension stylesheet fetch, bounded same-origin image reads, and isolated-world policy), stage each resolved file with `git add -- <resolved-file>`, and run `git merge --continue`. To return to the pre-merge state during a conflict, run `git merge --abort`.

After a successful merge, run the build, browser and archive verification commands above before opening a pull request against `main`. Review new network entry points, injection registrations, manifest transformations and permissions when updating the policy tests.

### Merge the sync PR

Review the PR against `main` and confirm the checks pass at the head you intend to merge. Use **Create a merge commit** on GitHub. The merge commit preserves both histories, so the original upstream tag stays reachable from `main`.

Reserve the PR-only bypass for a sync that **Require signed commits** blocks because it imports unsigned commits from the original upstream tag. Confirm that each unsigned commit belongs to that tag's history, that fork-authored commits have verified signatures, and that signing is the only blocker. Keep the upstream commit IDs and tag intact. The bypass is assigned to `sbolel` on the signing ruleset. [Main — signed commits](https://github.com/sbolel/darkreader-strict/rules/28726150)

To use the bypass from the CLI, authenticate as `sbolel` and use the standard PR merge endpoint. Substitute the sync PR number and the full head SHA you reviewed. The SHA check prevents a merge if the PR head changed. GitHub applies the account's configured ruleset bypass to the PR merge. [GitHub merge endpoint](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)

```sh
(
    set -eu
    sync_pr='PR_NUMBER'
    sync_head='REVIEWED_FULL_HEAD_SHA'
    test "$(gh api user --jq .login)" = sbolel
    gh api --method PUT "repos/sbolel/darkreader-strict/pulls/$sync_pr/merge" \
        -f merge_method=merge -f "sha=$sync_head" --jq '{merged, sha, message}'
)
```

### Verify the upstream tag after merging

Set `sync_tag` to the release merged by the PR. This check fetches the fork's current `main`, confirms the local tag still matches the upstream tag ref, and verifies that the tag's commit is an ancestor of `origin/main`. A successful run prints the tag name.

```sh
(
    set -eu
    sync_tag='vX.Y.Z'
    git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
    upstream_ref=$(git ls-remote --exit-code --refs upstream "refs/tags/$sync_tag")
    upstream_tag_oid=$(printf '%s\n' "$upstream_ref" | cut -f1)
    test "$(git rev-parse --verify "refs/tags/$sync_tag")" = "$upstream_tag_oid"
    git merge-base --is-ancestor "refs/tags/${sync_tag}^{commit}" refs/remotes/origin/main
    git tag --merged refs/remotes/origin/main --list "$sync_tag"
)
```
