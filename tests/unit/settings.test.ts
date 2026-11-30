import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, mergeSettings } from '@/core/settings';

describe('mergeSettings', () => {
  it('空值回傳預設', () => {
    expect(mergeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
  });

  it('補齊舊版缺少的欄位，保留已存的值', () => {
    const s = mergeSettings({ mobile: false, bot: { enabled: true } });
    expect(s.mobile).toBe(false);
    expect(s.background).toBe(DEFAULT_SETTINGS.background);
    expect(s.bot.enabled).toBe(true);
    expect(s.bot.pickIntervalMs).toBe(DEFAULT_SETTINGS.bot.pickIntervalMs);
  });

  it('預設不啟用掛機；實驗中的打箱子預設關閉', () => {
    expect(DEFAULT_SETTINGS.bot.enabled).toBe(false);
    expect(DEFAULT_SETTINGS.bot.seekObjects).toBe(false);
  });

  it('因果路線：預設 Niflheim；舊版開關 niflheimRoute 轉成新設定', () => {
    expect(DEFAULT_SETTINGS.bot.karmaRoute).toBe('niflheim');
    expect(mergeSettings({ bot: { niflheimRoute: false } }).bot.karmaRoute).toBe('off');
    expect(mergeSettings({ bot: { niflheimRoute: true } }).bot.karmaRoute).toBe('niflheim');
    expect(mergeSettings({ bot: { karmaRoute: 'valhalla', niflheimRoute: true } }).bot.karmaRoute).toBe('valhalla');
    expect('niflheimRoute' in mergeSettings({ bot: { niflheimRoute: false } }).bot).toBe(false);
  });
});
