/* Shared outside-world hooks (HTTP and the clock) so tests can replace them. */

export const deps = {
    fetch: (...args) => fetch(...args),
    now: () => new Date()
};
