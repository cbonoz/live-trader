import { expect, type Page } from "@playwright/test";

export async function openApp(page: Page, url = "/") {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const ack = page.getByTestId("first-run-ack");
  try {
    await ack.waitFor({ state: "visible", timeout: 2500 });
    await ack.click();
  } catch {
    // already acknowledged (localStorage persisted)
  }
  await expect(page.getByTestId("quote-symbol")).toBeVisible();
  await expect(page.getByTestId("connection-status")).toHaveText("Connected", { timeout: 15000 });
}

/** Set a range input value and notify React. */
export async function setRange(page: Page, testId: string, value: number) {
  await page.getByTestId(testId).evaluate((el, v) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, String(v));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

export async function apiJson<T = any>(page: Page, path: string): Promise<T> {
  return page.evaluate(async (p) => {
    const res = await fetch(p);
    const json = await res.json();
    return json.data ?? json;
  }, path);
}
