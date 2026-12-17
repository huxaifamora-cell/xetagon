// Belt names for Telegram member tags (0-16 characters). Same order as BELTS in web/rank.js.
export const BELT_TAGS = ['No belt', 'White Belt', 'Yellow Belt', 'Orange Belt', 'Green Belt', 'Blue Belt', 'Purple Belt', 'Brown Belt', 'Black Belt 1', 'Black Belt 2', 'Black Belt 3', 'Black Belt 4', 'Black Belt 5', 'Black Belt 6', 'Black Belt 7', 'Black Belt 8', 'Black Belt 9', 'Black Belt 10'];
export function rankTag(branch, i) { return Number.isInteger(i) && i >= 0 && i < BELT_TAGS.length ? BELT_TAGS[i] : null; }
