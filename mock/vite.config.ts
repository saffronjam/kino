import { defineConfig, loadEnv } from 'vite'

// The mock needs only the presence of a server credential. Keep values out of the bundle.
export default defineConfig(({ mode }) => {
  const names = ['TMDB_TOKEN', 'OPENSUBTITLES_API_KEY']
  const env = loadEnv(mode, process.cwd(), names)
  return {
    define: {
      __ENV_LOCKS__: JSON.stringify(Object.fromEntries(names.map((name) => [name, !!env[name]?.trim()]))),
    },
  }
})
