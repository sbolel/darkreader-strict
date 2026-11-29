import type {UserSettings} from '../../../definitions';
import {validateSettings} from '../../../utils/validation';

export function readSettingsBackup(content: string): ReturnType<typeof validateSettings> {
    try {
        return validateSettings(JSON.parse(content));
    } catch {
        return {settings: {}, errors: ['The file does not contain valid JSON']};
    }
}

export function writeSettingsBackup(settings: UserSettings): string {
    return JSON.stringify(validateSettings(settings).settings, null, 4);
}
