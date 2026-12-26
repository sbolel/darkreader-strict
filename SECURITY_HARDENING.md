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

Use a fresh, dedicated sync clone for each release. Strict and upstream publish
different objects as `v4.9.138`. Keep both published tags intact and use only
upstream tags in the sync clone. Keep this clone for review, merge and
verification. Run one step at a time. Load these functions in a POSIX shell
before running the commands below or resuming in a new shell.

Use Git, GitHub CLI (`gh`), and `jq`. To exercise the commands offline, run
`node --test tests/upstream-sync.test.mjs` from a trusted checkout with Node.js.

```sh
sync_error() {
    printf '%s\n' "$*" >&2
}

is_sync_oid() {
    case $1 in
        ''|*[!0123456789abcdef]*) return 1 ;;
    esac
    test "${#1}" -eq 40
}

check_sync_remotes() (
    if ! origin_url=$(git remote get-url --all origin) ||
        test "$origin_url" != https://github.com/sbolel/darkreader-strict.git
    then
        sync_error 'Expected the canonical Strict origin fetch URL.'
        exit 1
    fi
    if ! upstream_url=$(git remote get-url --all upstream) ||
        test "$upstream_url" != https://github.com/darkreader/darkreader.git
    then
        sync_error 'Expected the canonical Dark Reader upstream fetch URL.'
        exit 1
    fi
)

fetch_sync_main() {
    check_sync_remotes || return 1
    main_ref=refs/heads/main
    advertised_main=$(git ls-remote --exit-code --refs origin "$main_ref") ||
        return 1
    git fetch --no-tags --no-recurse-submodules --refmap= origin "$main_ref" ||
        return 1
    fork_main=$(git rev-parse --verify 'FETCH_HEAD^{commit}') || return 1
    if test "$advertised_main" != "$(printf '%s\t%s' "$fork_main" "$main_ref")"
    then
        sync_error 'Strict main changed during the fetch. Recheck current main.'
        return 1
    fi
}

check_sync_tag() {
    check_sync_remotes || return 1
    tag_name=${1-$sync_tag}
    tag_id=${2-$sync_tag_oid}
    stable_version='^v[0-9]+\.[0-9]+\.[0-9]+$'
    if ! printf '%s\n' "$tag_name" | LC_ALL=C grep -Eq "$stable_version" ||
        ! is_sync_oid "$tag_id"
    then
        sync_error 'Expected a stable release and its full raw upstream tag ID.'
        return 1
    fi
    release_ref="refs/tags/$tag_name"
    advertised_tag=$(
        git ls-remote --exit-code --refs upstream "$release_ref"
    ) || return 1
    local_tag_oid=$(git rev-parse --verify "$release_ref") || return 1
    expected_tag=$(printf '%s\t%s' "$tag_id" "$release_ref")
    if test "$local_tag_oid" != "$tag_id" ||
        test "$advertised_tag" != "$expected_tag"
    then
        sync_error 'The local and upstream tags must match the recorded raw ID.'
        return 1
    fi
    release_commit=$(git rev-parse --verify "${tag_id}^{commit}")
}

list_sync_fork_commits() {
    if ! is_sync_oid "$sync_base" || ! is_sync_oid "$sync_head" ||
        ! git merge-base --is-ancestor "$sync_base" "$sync_head" ||
        ! git merge-base --is-ancestor "$release_commit" "$sync_head"
    then
        sync_error 'The reviewed head must contain both the base and release.'
        return 1
    fi
    inventory=$(git rev-list --topo-order "$sync_head" \
        --not "$sync_base" "$release_commit") || return 1
    for fork_commit in $inventory; do
        if ! git merge-base --is-ancestor "$sync_base" "$fork_commit"; then
            sync_error "Fork commit $fork_commit lacks the reviewed base."
            return 1
        fi
    done
    printf '%s\n' "$inventory"
}

check_sync_history() {
    fork_commits=$(list_sync_fork_commits) || return 1
    actual_fork_commits=$(printf '%s\n' "$fork_commits" |
        awk 'NR > 1 {printf " "} {printf "%s", $0}') || return 1
    if test "$actual_fork_commits" != "$sync_fork_commits"; then
        sync_error 'The fork commit inventory differs from the reviewed list.'
        return 1
    fi
}

verify_sync_merge() (
    expected_merge_sha=${1-}
    case $sync_pr in
        ''|0*|*[!0-9]*)
            sync_error 'Expected the reviewed PR number.'
            exit 1
            ;;
    esac
    if ! is_sync_oid "$sync_base" || ! is_sync_oid "$sync_head"; then
        sync_error 'Expected the full reviewed base and head SHAs.'
        exit 1
    fi

    fetch_sync_main || exit 1
    check_sync_tag || exit 1

    verify_repo=sbolel/darkreader-strict
    pr_json=$(
        gh api --hostname github.com "repos/$verify_repo/pulls/$sync_pr"
    ) || exit 1
    if ! verified_merge=$(printf '%s\n' "$pr_json" | jq -esr \
        --arg pr "$sync_pr" --arg repo "$verify_repo" --arg head "$sync_head" '
        select(length == 1) | .[0]
        | select((.number | type) == "number" and (.number | tostring) == $pr
            and .base.repo.full_name == $repo and .base.ref == "main"
            and .head.sha == $head and .state == "closed" and .merged == true)
        | .merge_commit_sha | strings
    ') || ! is_sync_oid "$verified_merge"
    then
        sync_error 'GitHub did not confirm the reviewed PR and merge SHA.'
        exit 1
    fi
    if test -n "$expected_merge_sha" &&
        test "$verified_merge" != "$expected_merge_sha"
    then
        sync_error 'The recorded PR merge SHA differs from the response.'
        exit 1
    fi

    merge_parents=$(
        git rev-list --parents --max-count=1 "$verified_merge" --
    ) || exit 1
    if test "$merge_parents" != "$verified_merge $sync_base $sync_head"; then
        sync_error 'The merge parents differ from the reviewed base and head.'
        exit 1
    fi
    if ! git merge-base --is-ancestor "$release_commit" "$sync_head" ||
        ! git merge-base --is-ancestor "$verified_merge" "$fork_main" ||
        ! git merge-base --is-ancestor "$release_commit" "$fork_main"
    then
        sync_error 'The reviewed release or merge is missing from its history.'
        exit 1
    fi

    check_sync_tag || exit 1
    printf '%s\n' "$sync_tag"
)
```

### Prepare the sync branch

Run from an empty parent directory. The fresh clone excludes fork tags and old
local branch history. Keep fork tag fetching disabled throughout the sync.
Configure a signing key recognized by GitHub before starting. This clone
enables commit signing locally for both clean merges and conflict resolution.

```sh
(
    set -eu
    fork_url=https://github.com/sbolel/darkreader-strict.git
    source_url=https://github.com/darkreader/darkreader.git
    for url in "$fork_url" "$source_url"; do
        effective_url=$(git ls-remote --get-url "$url")
        if test "$effective_url" != "$url"; then
            sync_error "Git rewrites $url. Check URL configuration."
            exit 1
        fi
    done
    git clone --no-tags --single-branch --branch main "$fork_url" sync
    cd sync
    git config --local commit.gpgSign true
    origin_tag_option=$(git config --get remote.origin.tagOpt)
    test "$origin_tag_option" = --no-tags
    git remote add upstream "$source_url"
    status=$(git status --porcelain)
    test -z "$status"
    fetch_sync_main
    git fetch --no-tags --no-recurse-submodules --refmap= upstream \
        'refs/tags/*:refs/tags/*'

    advertised_tags=$(git ls-remote --exit-code --refs --tags \
        --sort=-version:refname upstream)
    latest_release=$(printf '%s\n' "$advertised_tags" |
        awk '$2 ~ /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/ {
            sub("^refs/tags/", "", $2); print $1, $2; exit
        }')
    if test -z "$latest_release"; then
        sync_error 'Upstream advertises no stable three-part release.'
        exit 1
    fi
    IFS=' ' read -r sync_tag_oid sync_tag <<EOF
$latest_release
EOF
    check_sync_tag

    canonical_tag_commit() (
        candidate=$(git rev-parse --verify "refs/tags/$1") || exit 1
        check_sync_tag "$1" "$candidate" || exit 1
        printf '%s\n' "$release_commit"
    )

    # Include upstream release tags reachable through earlier merge parents.
    merged_tags=$(git tag --merged "$fork_main" --sort=-version:refname)
    previous_tag=$(printf '%s\n' "$merged_tags" |
        awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ {print; exit}')
    test -n "$previous_tag"
    previous_commit=$(canonical_tag_commit "$previous_tag")
    anchor_commit=$(canonical_tag_commit v4.9.138)
    git merge-base --is-ancestor "$anchor_commit" "$fork_main"
    git merge-base --is-ancestor "$anchor_commit" "$release_commit"
    git merge-base --is-ancestor "$previous_commit" "$release_commit"
    if test "$previous_commit" = "$release_commit"; then
        printf 'Already synced with %s\n' "$sync_tag"
        exit 0
    fi
    git switch -c "sync/$sync_tag" "$fork_main"
    printf 'sync_tag=%s\nsync_tag_oid=%s\nupstream_range=%s..%s\n' \
        "$sync_tag" "$sync_tag_oid" "$previous_commit" "$release_commit"
    git merge --no-ff --no-edit "$release_commit"
)
```

Enter the sync clone with `cd sync`. If a conflict occurs, inspect `git status`
and run `git log --oneline` with the printed `upstream_range`. Preserve Strict
choke points for deleted background network transport, disabled extension
stylesheet fetch, bounded same-origin image reads, and isolated-world policy.
Stage each resolved file with `git add -- <resolved-file>` and run
`git merge --continue`. To return to the pre-merge state during a conflict, run
`git merge --abort`.

After a successful merge, run the build, browser and archive verification
commands above before opening a pull request against `main`. Review new network
entry points, injection registrations, manifest transformations and permissions
when updating the policy tests.

### Review the sync PR

In the same sync clone, set `sync_tag` and `sync_tag_oid` to the release and raw
upstream object ID printed during preparation. Set `sync_pr` to the PR number.
Read the exact PR with
`gh api --hostname github.com "repos/sbolel/darkreader-strict/pulls/$sync_pr"`.
Confirm the PR is open against `sbolel/darkreader-strict` on `main`. Set
`sync_base` and `sync_head` to the full `.base.sha` and `.head.sha` from that
response. Confirm that the checks pass at that head.

```sh
(
    set -eu
    fetch_sync_main
    if test "$sync_base" != "$fork_main"; then
        sync_error 'The reviewed base must match current Strict main.'
        exit 1
    fi
    is_sync_oid "$sync_head"
    local_head=$(git rev-parse --verify "${sync_head}^{commit}")
    test "$local_head" = "$sync_head"
    check_sync_tag
    if test "${sync_fork_commits+x}" = x; then
        check_sync_history
    else
        list_sync_fork_commits
    fi
    git diff --stat "$sync_base" "$sync_head"
)
```

Review `git diff "$sync_base" "$sync_head"` and inspect each listed commit and
its parents. The inventory includes every incoming commit outside current fork
`main` and the pinned upstream release history. Each fork commit must descend
from the reviewed base, even if its ID is on the list. Bring any intentional
changes from older branches onto the current base as new signed commits.
Stop on unexpected history and review the new head if anything changes. Leave
`sync_fork_commits` unset on the first run to see the inventory. Once each entry
is accounted for, set `sync_fork_commits` to the listed full IDs in that order,
with one space between IDs, and run the review block again. Keep the PR number,
base and head SHAs, release label, and raw tag ID with that inventory for merge
and verification.

### Merge the sync PR

Repeat the review in the same sync clone with the recorded inputs. Confirm the
exact PR remains open against `sbolel/darkreader-strict` on `main` at the
reviewed base and head. Confirm the checks pass at that head and GitHub verifies
the signatures for every entry in the recorded fork commit inventory. For a
normal sync, use **Create a merge commit** on GitHub to preserve both histories
and the upstream release. Run the verification below after merging.

Use the CLI procedure only when unsigned commits from the pinned upstream
release are the sole reason GitHub blocks the merge. Before proceeding, confirm
the active signing ruleset applies to `main`, has only the **Require signed
commits** rule, and grants `sbolel` a pull-request-only exception. Confirm the
other applicable rules and required checks pass for the reviewed PR. Keep the
original upstream commits and tag intact.
[Main signing ruleset](https://github.com/sbolel/darkreader-strict/rules/28726150)

Recheck the reviewed PR immediately before merging on either route. The CLI
checks the base and head in its final PR read and sends the reviewed head SHA
with the request. GitHub's merge endpoint cannot guard the base SHA, so the
base can move between this read and the merge. Verify the resulting merge
parents before treating either route as complete. A 405 or 409 rejection stops
the CLI procedure. If the response may have been lost, it reads back the exact
PR and canonical `main` before reporting completion. If any check fails,
investigate the PR state and repeat the review before considering another
attempt.
[GitHub merge endpoint](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)

```sh
(
    set -eu

    abort_sync_merge() {
        sync_error "$@"
        exit 1
    }

    case $sync_pr in
        ''|0*|*[!0-9]*) abort_sync_merge 'Expected the reviewed PR number.' ;;
    esac
    sync_repo=sbolel/darkreader-strict
    pr_endpoint="repos/$sync_repo/pulls/$sync_pr"

    fetch_sync_main
    test "$fork_main" = "$sync_base" ||
        abort_sync_merge 'Strict main differs from the reviewed base.'
    check_sync_tag
    check_sync_history

    user_json=$(gh api --hostname github.com user) ||
        abort_sync_merge 'GitHub identity lookup failed.'
    printf '%s\n' "$user_json" |
        jq -es 'length == 1 and .[0].login == "sbolel"' >/dev/null ||
        abort_sync_merge 'The authenticated GitHub account must be sbolel.'

    incoming_commits=$(git rev-list "$sync_base..$sync_head")
    test -n "$incoming_commits" ||
        abort_sync_merge 'The reviewed PR has no incoming commits.'
    unsigned_upstream=false
    while IFS= read -r commit; do
        commit_json=$(
            gh api --hostname github.com "repos/$sync_repo/commits/$commit"
        ) || abort_sync_merge "Could not read signature status for $commit."
        signature=$(
            printf '%s\n' "$commit_json" | jq -esr --arg sha "$commit" '
                select(length == 1) | .[0] | select(.sha == $sha)
                | .commit.verification
                | if .verified == true then "verified"
                  elif .verified == false and .reason == "unsigned"
                  then "unsigned"
                  else empty
                  end
            '
        ) || abort_sync_merge "Unrecognized signature status for $commit."
        if test "$signature" = unsigned; then
            git merge-base --is-ancestor "$commit" "$release_commit" ||
                abort_sync_merge "Unsigned commit outside upstream: $commit"
            unsigned_upstream=true
        fi
    done <<EOF
$incoming_commits
EOF
    test "$unsigned_upstream" = true ||
        abort_sync_merge 'The reviewed PR imports no unsigned upstream commits.'

    check_sync_tag
    pr_json=$(gh api --hostname github.com "$pr_endpoint") ||
        abort_sync_merge 'Could not read the reviewed PR.'
    printf '%s\n' "$pr_json" | jq -es \
        --arg pr "$sync_pr" --arg repo "$sync_repo" \
        --arg base "$sync_base" --arg head "$sync_head" '
        length == 1 and (.[0] |
            (.number | type) == "number" and (.number | tostring) == $pr
            and .base.repo.full_name == $repo and .base.ref == "main"
            and .base.sha == $base and .head.sha == $head
            and .state == "open" and .merged == false)
    ' >/dev/null || abort_sync_merge 'The reviewed PR changed. Review it again.'

    if merge_result=$(
        gh api --hostname github.com --method PUT "$pr_endpoint/merge" \
            -f merge_method=merge -f "sha=$sync_head" 2>&1
    ); then
        if ! merge_sha=$(printf '%s\n' "$merge_result" | jq -esr '
            select(length == 1) | .[0] | select(.merged == true)
            | .sha | strings
        ') || ! is_sync_oid "$merge_sha"
        then
            abort_sync_merge 'GitHub did not confirm a merge with a full SHA.'
        fi
        verify_sync_merge "$merge_sha"
    else
        case $merge_result in
            *' (HTTP 405)'*|*' (HTTP 409)'*)
                abort_sync_merge 'GitHub rejected the merge. Inspect the PR.' ;;
        esac
        sync_error 'Merge response uncertain. Checking the recorded PR.'
        verify_sync_merge
    fi
)
```

### Verify the upstream tag after merging

Run this check in the same sync clone with the recorded `sync_pr`, `sync_base`,
`sync_head`, `sync_tag`, and `sync_tag_oid`. Use it after a GitHub merge or to
read back the result after an uncertain response. GitHub must report the exact
PR as merged into Strict `main` at the reviewed head. The merge commit's first
parent must be the reviewed base and its second parent the reviewed head.
The release must be in the reviewed head, and both the merge and the release
must be reachable from the freshly fetched canonical `main`. The check resolves
the release from its recorded raw tag ID and rechecks local and upstream tag
identity before printing the release name. If it fails, inspect the PR and
current `main` before considering another merge attempt.

```sh
(
    set -eu
    verify_sync_merge
)
```
