export function prepareCSPMV3(): chrome.runtime.ManifestV3['content_security_policy'] {
    return {extension_pages: "script-src 'self'; object-src 'none'; connect-src https:;"};
}
