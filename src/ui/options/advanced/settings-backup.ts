import type {UserSettings} from '../../../definitions';
import {validateSettings} from '../../../utils/validation';

export function readSettingsBackup(content: string): ReturnType<typeof validateSettings> {
    try {
        const {settings, errors} = validateSettings(JSON.parse(content));
        delete settings.syncSettings;
        return {settings, errors};
    } catch {
        return {settings: {}, errors: ['The file does not contain valid JSON']};
    }
}

export function writeSettingsBackup(settings: UserSettings): string {
    return JSON.stringify(validateSettings(settings).settings, null, 4);
}
