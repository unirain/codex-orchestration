import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(String(key), String(value))
    },
  }
}

function ensureStorage(name: 'localStorage' | 'sessionStorage') {
  const current = (globalThis as Record<string, unknown>)[name] as Storage | undefined
  if (!current || typeof current.getItem !== 'function') {
    const mem = createMemoryStorage()
    Object.defineProperty(globalThis, name, {
      value: mem,
      configurable: true,
      writable: true,
    })
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, name, {
        value: mem,
        configurable: true,
        writable: true,
      })
    }
  }
}

ensureStorage('localStorage')
ensureStorage('sessionStorage')

afterEach(() => {
  cleanup()
  globalThis.localStorage?.clear?.()
  globalThis.sessionStorage?.clear?.()
})
