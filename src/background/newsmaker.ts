import type {News} from '../definitions';

export default class Newsmaker {
    static async getLatest(): Promise<News[]> {
        return [];
    }

    static async markAsRead(_ids: string[]): Promise<void> { /* News is disabled. */ }
    static async markAsDisplayed(_ids: string[]): Promise<void> { /* News is disabled. */ }
}
