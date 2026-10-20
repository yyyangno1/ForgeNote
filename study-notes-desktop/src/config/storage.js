// Personal desktop builds work locally by default. Cloud mode is an explicit build option.
export const isLocalMode = import.meta.env.VITE_STORAGE_MODE !== 'cloud'
