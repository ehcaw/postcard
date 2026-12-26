export const DAY_MS = 24 * 60 * 60 * 1000;

/** Midnight UTC, when the daily limits start again. Epoch days start then too. */
export const startOfDay = () => Math.floor(Date.now() / DAY_MS) * DAY_MS;
