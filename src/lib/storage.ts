import { Preferences } from '@capacitor/preferences';

// @capacitor/preferences falls back to localStorage on the web.
export const store = {
  async get<T>(key: string): Promise<T | null> {
    const { value } = await Preferences.get({ key });
    if (!value) return null;
    try { return JSON.parse(value) as T; } catch { return null; }
  },
  async set(key: string, value: unknown): Promise<void> {
    await Preferences.set({ key, value: JSON.stringify(value) });
  },
  async remove(key: string): Promise<void> {
    await Preferences.remove({ key });
  },
};
