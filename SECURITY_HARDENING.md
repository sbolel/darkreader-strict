# Dark Reader Strict for Chrome MV3

Dark Reader Strict can start and generate themes offline. It ships its site fixes, has no news subscription and makes no install or uninstall request. On a page that links an external stylesheet, the extension can still request that stylesheet over HTTPS. Browser-managed settings sync starts disabled on a fresh install and remains available as a separate user preference.

## Upstream security baseline

The branch starts at Dark Reader `v4.9.135` (`dbf2a1029131280d9dab21ed29f1dfdeb51a6cc7`). Its history includes `v4.9.117`, which fixed local stylesheet disclosure, and `v4.9.128`, which includes the bitmap disclosure fix for Chrome. [Upstream stylesheet advisory](https://github.com/darkreader/darkreader/security/advisories/GHSA-x369-mcw8-8rvj) · [Upstream bitmap advisory](https://github.com/darkreader/darkreader/security/advisories/GHSA-jh5x-rphw-x532)

## Controls and trade-offs

| Area | Enforcement | Effect on users |
| --- | --- | --- |
| News, configuration and lifecycle | The worker imports six packaged configuration files at build time. Stored sync flags and remote-load requests cannot select another source. News always returns an empty list. The popup hides news and anniversary notifications. Installation metadata stays local. | Site-fix updates arrive with a new build. User-opened help links still work. |
| Privileged stylesheet requests | Messenger requires a tab with a valid ID, the extension's own sender ID, and permitted frame and tab URLs. When supplied, the browser's sender origin must match its URL. The worker accepts only text stylesheet requests. | Web fonts, bitmaps, authenticated resources and arbitrary response types cannot be retrieved through this interface. |
| Destinations | The worker parses and normalizes absolute URLs. It allows HTTPS on the default port, with empty credentials. It rejects IP literals, single-label hosts, local suffixes, known local aliases, sensitive sites and the former news and configuration hosts. | Nonstandard ports, intranet styles and resources requiring redirects can lose styling. The policy examines URL hostnames. A public-looking DNS name that resolves to a private address is a residual risk for stylesheet requests. |
| Transport and resource limits | Requests omit credentials and referrers, bypass the HTTP cache, and reject redirects. A five-second deadline covers headers and body. The worker requires a successful response with the exact media type `text/css`, allowing parameters. It checks declared length and counts decoded response bytes from the stream, with a 2 MiB limit per response. | Oversized, slow and mislabeled stylesheets are skipped. |
| Extension CSP | Chrome enforces `script-src 'self'; object-src 'none'; connect-src https:;` for extension pages and the service worker. The JavaScript policy independently narrows the HTTPS destinations the worker can reach. | The extension relies on embedded configuration. The CSP governs extension connections. A visited page retains its own network behavior. |
| Image analysis | The worker has no bitmap response path. The content script sets `allowCrossOriginImageFetch` to `false`, and analyzes inline image data or same-origin image resources. Direct image reads omit credentials, reject redirects and check the response MIME. | Cross-origin images keep their original appearance. Some icons can have lower contrast. |
| Isolated execution | The release ships no page-world proxy. All programmatic injections target a browser-issued document ID in the isolated world. Theme updates use DOM observation and the existing animation-frame checks for ordinary and adopted stylesheets. | Closed shadow roots and some CSSOM edits, including replacements that preserve rule counts, can escape detection. Polling can cost more than proxy notifications. |
| Sensitive documents | Manifest exclusions cover the configured vault and login hosts, local suffixes and private address patterns. A small isolated entry script checks additional cases that Chrome match patterns cannot express, including arbitrary single-label names and normalized IP literals. It checks ancestor origins before messaging. The worker independently checks both the tab and frame before loading any theme scripts. Site lists and the protected-pages toggle cannot override these checks. | Vaults, login pages and local hosts keep their own appearance. About-blank frames, files and browser-internal pages receive no theme. Already-open tabs begin theming after navigation or reload. |
| Font and alarm permissions | Font choices come from a fixed list. The release registers no periodic wake, network-cache or news alarms. One-shot alarms serve enabled time or sunrise/sunset automation. Missing alarm APIs are tolerated. | Font choices do not reveal installed fonts. Scheduled transitions depend on Chrome's alarms API. |

The vault list covers 1Password, Bitwarden (.com and .eu), Dashlane, the Proton Pass host and `/pass` routes on Proton domains. The login list covers Google Accounts, Microsoft Online login, Okta and Duo Security. Chrome supports host and path match patterns and URL globs. The runtime checks also handle trailing dots, IP normalization, nested frames and restricted routes reached by same-document navigation. [Chrome match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns) · [Chrome content-script matching](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)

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

The artifact tests perform a clean Chrome MV3 release build before checking the manifest, service worker, injected code and popup bundles. The network tests use synthetic responses. The build also produces `build/release/darkreader-chrome-mv3.zip`.

## Rebase onto a future upstream release

Run this from a clean checkout. The commands verify the upstream remote, select the newest stable three-part version tag advertised by upstream, retain a local backup branch, and replay the fork commits. The backup branch remains available for comparing the result.

```sh
(
    set -eu
    test -z "$(git status --porcelain)"
    git switch feat/strict-hardening
    test "$(git remote get-url upstream)" = "https://github.com/darkreader/darkreader.git"
    git fetch upstream --tags
    old_base=$(git describe --first-parent --tags --abbrev=0 --match 'v[0-9]*' HEAD)
    new_base=$(git ls-remote --refs --tags --sort=-version:refname upstream |
        awk '$2 ~ /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/ {sub("^refs/tags/", "", $2); print $2; exit}')
    test -n "$new_base"
    if test "$old_base" = "$new_base"; then
        echo "Already based on $new_base"
        exit 0
    fi
    git merge-base --is-ancestor "$old_base" "$new_base"
    git merge-base --is-ancestor v4.9.135 "$new_base"
    backup="backup/strict-before-$new_base"
    git branch "$backup" HEAD
    git rebase --keep-empty --onto "$new_base" "$old_base" feat/strict-hardening
    git range-diff "$old_base..$backup" "$new_base..HEAD"
)
```

If a conflict occurs, inspect `git status` and the affected upstream change. After resolving each file, stage it with `git add -- <resolved-file>` and run `git rebase --continue`. To return to the original branch state during a conflict, run `git rebase --abort`.

After a successful rebase, run the four build and verification commands above. Review new network entry points, injection registrations, manifest transformations and permissions when updating the policy tests.
