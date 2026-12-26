import {addFallbackStyle} from './fallback-style';

declare const __FIREFOX_MV2__: boolean;

addFallbackStyle();

if (__FIREFOX_MV2__ && (location.host === 'teams.live.com' || location.host === 'teams.microsoft.com')) {
    // Microsoft Teams calls sheet.cssRules on extension styles and that
    // causes "Not allowed to access cross-origin stylesheet" in Firefox
    (() => {
        const descriptor = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'cssRules')!;
        Object.defineProperty(CSSStyleSheet.prototype, 'cssRules', {
            ...descriptor,
            get: function () {
                if (this.ownerNode?.classList?.contains('darkreader')) {
                    return [];
                }
                return descriptor.get!.call(this) as CSSStyleSheet[];
            },
        });
    })();
}
