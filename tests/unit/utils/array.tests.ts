import {filter, find} from '../../../src/utils/array';

test('find returns the item evaluated by a mutating predicate', () => {
    const items = ['first', 'second'];
    expect(find(items, (item) => {
        items[0] = 'changed';
        return item === 'first';
    })).toBe('first');
});

test('find reads each array-like slot once and stops at the match', () => {
    const read = jest.fn(() => 'match');
    const items = {
        length: 2,
        get 0() {
            return read();
        },
        get 1(): string {
            throw new Error('Unexpected read after a match');
        },
    };
    expect(find(items, (item) => item === 'match')).toBe('match');
    expect(read).toHaveBeenCalledTimes(1);
});

test('find and filter handle empty inputs and preserve set iteration order', () => {
    const positive = (n: number) => n > 0;
    expect(find([], positive)).toBeUndefined();
    expect(filter([], positive)).toEqual([]);
    const values = new Set([-1, 4, 2]);
    expect(find(values, positive)).toBe(4);
    expect(filter(values, positive)).toEqual([4, 2]);
    expect(find(values, (n) => n > 5)).toBeUndefined();
});
