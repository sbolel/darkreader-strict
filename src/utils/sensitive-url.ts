declare const __CHROMIUM_MV3__: boolean;

const localAliases = [
    '127-0-0-1.org.uk',
    '42foo.com',
    'domaincontrol.com',
    'fbi.com',
    'fuf.me',
    'lacolhost.com',
    'local.sisteminha.com',
    'localfabriek.nl',
    'localhost',
    'localhst.co.uk',
    'localmachine.info',
    'localmachine.name',
    'localtest.me',
    'lvh.me',
    'mouse-potato.com',
    'nip.io',
    'sslip.io',
    'vcap.me',
    'xip.io',
    'yoogle.com',
];
const localSubDomains = [
    '.corp',
    '.direct',
    '.home',
    '.internal',
    '.intranet',
    '.lan',
    '.local',
    '.localdomain',
    '.test',
    '.zz',
    ...localAliases.map((alias) => `.${alias}`),
];

function isIPHost(hostname: string): boolean {
    if (hostname.startsWith('[')) {
        return true;
    }
    const labels = hostname.split('.');
    const last = labels[labels.length - 1];
    return /^(0x[0-9a-f]+|\d+)$/i.test(last);
}

export function isLocalHostname(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/\.$/, '');
    return !host.includes('.') || host.split('.').includes('') || isIPHost(host) ||
        host === 'home.arpa' || host.endsWith('.home.arpa') ||
        localAliases.includes(host) || localSubDomains.some((suffix) => host.endsWith(suffix));
}

const sensitiveDomains = ['1password.com', 'bitwarden.com', 'bitwarden.eu', 'pass.proton.me', 'dashlane.com', 'okta.com', 'duosecurity.com'];

export function hasSensitivePaths(hostname: string): boolean {
    const host = hostname.replace(/\.$/, '');
    return host === 'proton.me' || host.endsWith('.proton.me');
}

export function isRestrictedSensitiveUrl(value?: string): boolean {
    try {
        const url = new URL(value || '');
        const host = url.hostname.replace(/\.$/, '');
        if (!['http:', 'https:'].includes(url.protocol) || isLocalHostname(url.hostname) ||
            host === 'accounts.google.com' || host === 'login.microsoftonline.com' ||
            sensitiveDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
            return true;
        }
        return hasSensitivePaths(host) && /^\/pass(?:\/|$)/i.test(decodeURIComponent(url.pathname));
    } catch {
        return true;
    }
}

export function isRestrictedForTheming(url: string): boolean {
    return (__CHROMIUM_MV3__ || /^https?:/i.test(url)) && isRestrictedSensitiveUrl(url);
}
