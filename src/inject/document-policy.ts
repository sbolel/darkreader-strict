import {hasSensitivePaths, isRestrictedSensitiveUrl} from '../utils/sensitive-url';

interface DocumentPolicy {
    isAllowed(): boolean;
    onRevoke(cleanup: () => void): void;
}

declare global {
    interface Window {
        // Shared only by this extension's scripts in the document's isolated world.
        __darkreader__documentPolicy?: DocumentPolicy;
    }
}

// Chrome serializes this function for the worker's exact-document check.
export function isDocumentAllowed(): boolean {
    return window.__darkreader__documentPolicy?.isAllowed() === true;
}

function getNavigationTargets(frame: Window): Set<Navigation> | null {
    try {
        if (frame.origin !== frame.location.origin || isRestrictedSensitiveUrl(frame.location.href)) {
            return null;
        }
        const targets = new Set<Navigation>();
        const origin = frame.location.origin;
        let ancestor = frame;
        const origins = [origin, ...Array.from(frame.location.ancestorOrigins)];
        for (const [depth, ancestorOrigin] of origins.entries()) {
            // The last reported origin must correspond to the actual top window.
            if ((ancestor === frame.top) !== (depth === origins.length - 1) || isRestrictedSensitiveUrl(ancestorOrigin)) {
                return null;
            }
            if (hasSensitivePaths(new URL(ancestorOrigin).hostname)) {
                // Chrome exposes only origins across sites. An unreadable or unobservable
                // path cannot establish that this branch is permitted, even at injection time.
                if (origin !== ancestorOrigin || ancestor.location.origin !== ancestorOrigin ||
                    isRestrictedSensitiveUrl(ancestor.location.href) || !ancestor.navigation?.currentEntry) {
                    return null;
                }
                targets.add(ancestor.navigation);
            }
            ancestor = ancestor.parent;
        }
        return targets;
    } catch {
        return null;
    }
}

export function createDocumentPolicy(frame: Window): DocumentPolicy | null {
    const targets = getNavigationTargets(frame);
    if (!targets) {
        return null;
    }

    let revoked = false;
    const cleanup = new EventTarget();
    const stopWatching = () => {
        for (const target of targets) {
            target.removeEventListener('currententrychange', isAllowed, true);
        }
        frame.removeEventListener('pagehide', onPageHide);
        frame.removeEventListener('pageshow', isAllowed);
    };
    const onPageHide = (event: PageTransitionEvent) => {
        if (event.isTrusted && !event.persisted) {
            stopWatching();
        }
    };
    const isAllowed = () => {
        if (revoked) {
            return false;
        }
        const current = getNavigationTargets(frame);
        if (current && current.size === targets.size && [...current].every((target) => targets.has(target))) {
            return true;
        }
        revoked = true;
        stopWatching();
        cleanup.dispatchEvent(new Event('revoke'));
        return false;
    };

    if (targets.size > 0) {
        // Each permitted descendant observes its path-sensitive ancestors directly.
        // A same-document change revokes the affected branch, including cached frames
        // on restoration. Unrelated frames have no listener on this ancestor.
        for (const target of targets) {
            target.addEventListener('currententrychange', isAllowed, true);
        }
        frame.addEventListener('pagehide', onPageHide);
        frame.addEventListener('pageshow', isAllowed);
    }
    return {
        isAllowed,
        onRevoke(callback) {
            if (isAllowed()) {
                cleanup.addEventListener('revoke', callback, {once: true});
            } else {
                callback();
            }
        },
    };
}
