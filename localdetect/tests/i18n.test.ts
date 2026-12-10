// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import enMessages from "../public/_locales/en/messages.json";
import zhCnMessages from "../public/_locales/zh_CN/messages.json";
import {
  detectBrowserLocale,
  setUiLanguage,
  t,
} from "../src/shared/i18n";

function extractPlaceholderIndices(msg: string): string[] {
  const matches = msg.match(/\$([1-9])/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

describe("i18n catalogs and helpers", () => {
  afterEach(() => {
    setUiLanguage("auto");
    document.body.innerHTML = "";
  });

  it("keeps en and zh_CN catalogs in complete key and placeholder parity", () => {
    const enKeys = Object.keys(enMessages).sort();
    const zhKeys = Object.keys(zhCnMessages).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys) {
      expect(key).toMatch(/^[A-Za-z0-9_@]+$/);
      const enMsg = (enMessages as Record<string, { message: string }>)[key].message;
      const zhMsg = (zhCnMessages as Record<string, { message: string }>)[key].message;
      expect(enMsg.trim().length).toBeGreaterThan(0);
      expect(zhMsg.trim().length).toBeGreaterThan(0);
      expect(extractPlaceholderIndices(zhMsg)).toEqual(extractPlaceholderIndices(enMsg));
    }
  });

  it("detects zh locales as zh_CN and non-zh locales as en", () => {
    expect(detectBrowserLocale("zh-CN")).toBe("zh_CN");
    expect(detectBrowserLocale("zh_CN")).toBe("zh_CN");
    expect(detectBrowserLocale("zh-TW")).toBe("zh_CN");
    expect(detectBrowserLocale("zh")).toBe("zh_CN");
    expect(detectBrowserLocale("en-US")).toBe("en");
    expect(detectBrowserLocale("en")).toBe("en");
    expect(detectBrowserLocale("ja-JP")).toBe("en");
  });

  it("translates in the selected language and substitutes placeholders", () => {
    setUiLanguage("en");
    expect(t("statusScanning")).toBe("Scanning locally...");
    setUiLanguage("zh_CN");
    expect(t("statusScanning")).toBe("正在本地扫描...");
    expect(t("statusBuffered", [3])).toContain("3");
  });
});
