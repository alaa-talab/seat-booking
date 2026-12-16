/** "A-1-2" before "A-1-10". */
export const bySeat = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
