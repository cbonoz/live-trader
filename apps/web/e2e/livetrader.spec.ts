import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { apiJson, openApp, setRange } from "./helpers";

test.describe("LiveTrader Demo Mode E2E", () => {
  test("boot & honesty: first-run disclosure, demo banner, live quote/flash, chart, forecast cards, READ, cone", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/");
    await expect(page.getByTestId("first-run-modal")).toBeVisible();
    const modalText = await page.getByTestId("first-run-modal").innerText();
    expect(modalText).toContain("educational/research tool");
    expect(modalText).toContain("Analysis only — no orders or accounts");
    expect(modalText).toContain("Forecasts are uncertain");
    await page.getByTestId("first-run-ack").click();
    await expect(page.getByTestId("first-run-modal")).toHaveCount(0);

    await expect(page.getByTestId("connection-status")).toHaveText("Connected", { timeout: 15000 });
    await expect(page.getByTestId("demo-banner")).toContainText("Simulated demo data — not real market prices");
    await expect(page.getByTestId("data-freshness-pill")).toContainText("DEMO");
    await expect(page.getByTestId("market-status-pill")).toHaveText("OPEN");
    await expect(page.getByTestId("quote-symbol")).toHaveText("SPY");

    const lastEl = page.getByTestId("quote-last");
    await expect(lastEl).toHaveText(/\d+\.\d{2}/);
    const firstLast = await lastEl.innerText();
    // Live quote updates from demo ticks (4 Hz)
    await expect
      .poll(async () => (await lastEl.innerText()) !== firstLast || (await page.getByTestId("watchlist-last-SPY").innerText()) !== firstLast, { timeout: 8000 })
      .toBe(true);

    // Chart has lightweight-charts canvases + attribution link
    await expect(page.locator('[data-testid="chart-host"] canvas').first()).toBeVisible();
    await expect(page.locator('[data-testid="chart-host"] a[href*="tradingview"]')).toBeVisible();

    // Watchlist rows + session labels
    for (const sym of ["SPY", "QQQ", "BTC-USD"]) {
      await expect(page.getByTestId(`watchlist-row-${sym}`)).toBeVisible();
      await expect(page.getByTestId(`watchlist-last-${sym}`)).toHaveText(/[\d.,]+/);
    }
    await expect(page.getByTestId("watchlist-row-SPY")).toContainText("RTH");
    await expect(page.getByTestId("watchlist-row-BTC-USD")).toContainText("24/7");

    // Forecast cards + READ + cone
    await expect(page.getByTestId("forecast-tab")).toBeVisible();
    await expect(page.getByTestId("forecast-card-5m")).toContainText("5 MIN");
    await expect(page.getByTestId("forecast-card-15m")).toBeVisible();
    await expect(page.getByTestId("forecast-card-30m")).toBeVisible();
    await expect(page.getByTestId("forecast-prob-5m")).toContainText("%");
    await expect(page.getByTestId("forecast-card-5m")).toContainText("80% range");
    await expect(page.getByTestId("forecast-range-5m")).toContainText("% … ");
    const readText = await page.getByTestId("read-text").innerText();
    expect(readText.startsWith("Demo data.")).toBe(true);
    expect(readText).toContain("Not investment advice.");
    expect(readText.toLowerCase()).not.toMatch(/\b(will|guaranteed|strong buy)\b/);
    await expect(page.locator('[data-testid="forecast-cone"]')).toHaveCount(1);

    // Chart timeframe + status strip disclaimer
    await expect(page.getByTestId("status-strip")).toContainText("Personal research tool. Not investment advice. Forecasts are probabilistic and may be wrong.");
    await expect(page.getByTestId("status-strip")).not.toContainText("Simulated trading");
    console.log("console errors:", errors);
    expect(errors.filter((e) => !e.includes("favicon"))).toEqual([]);
  });

  test("command palette search, focus switching, timeframe hotkeys, watchlist hop, unknown symbol message", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("command-palette")).toBeVisible();
    const input = page.getByTestId("palette-input");
    await input.fill("QQQ");
    await expect(page.getByTestId("palette-result-QQQ")).toBeVisible();
    await input.press("Enter");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
    await expect(page.getByTestId("quote-symbol")).toHaveText("QQQ");
    await expect(page.locator('[data-testid="watchlist-row-QQQ"]')).toHaveAttribute("aria-current", "true");

    // Timeframe hotkeys 1–5
    await page.keyboard.press("2");
    await expect(page.getByTestId("tf-5m")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("forecast-card-60m")).toBeVisible();
    await page.keyboard.press("1");
    await expect(page.getByTestId("tf-1m")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("3");
    await expect(page.getByTestId("tf-15m")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("forecast-unavailable")).toContainText("Forecasts are available on 1m and 5m charts.");
    await page.keyboard.press("1");

    // Watchlist hop with ]
    await page.keyboard.press("]");
    await expect(page.getByTestId("quote-symbol")).toHaveText("BTC-USD");
    await expect(page.getByTestId("quote-session-badge")).toHaveText("24/7");
    await page.keyboard.press("[");
    await expect(page.getByTestId("quote-symbol")).toHaveText("QQQ");

    // Unknown symbol
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByTestId("palette-input").fill("ZZZZZZ");
    await expect(page.getByText(/No match for/)).toBeVisible({ timeout: 6000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);

    // Clicking a watchlist row switches focus without page reload
    await page.getByTestId("watchlist-row-SPY").click();
    await expect(page.getByTestId("quote-symbol")).toHaveText("SPY");

    // Go to latest hotkey does not throw / chart still present
    await page.keyboard.press("g");
    await expect(page.locator('[data-testid="chart-host"] canvas').first()).toBeVisible();
  });

  test("Technicals tab, indicator manager add/remove/presets, persistence across reload", async ({ page }) => {
    await openApp(page);
    await page.getByRole("tab", { name: "Technicals" }).click();
    await expect(page.getByTestId("technicals-tab")).toBeVisible();
    await expect(page.getByTestId("technicals-line-trend")).toContainText("VWAP");
    await expect(page.getByTestId("technicals-line-momentum")).toContainText("RSI");
    await expect(page.getByTestId("technicals-line-volatility")).toContainText("ATR");
    await expect(page.getByTestId("technicals-tab")).toContainText("Conditions met (observations)");
    await expect(page.getByTestId("indicator-row-rsi:14")).toBeVisible();
    const techText = await page.getByTestId("technicals-tab").innerText();
    expect(techText).not.toMatch(/strong buy/i);
    expect(await page.getByTestId("technicals-tab").getByRole("button", { name: /^(buy|sell)$/i }).count()).toBe(0);

    // Add SMA(200) via indicator manager param form
    await page.getByTestId("technicals-add-indicator").click();
    await expect(page.getByTestId("indicator-manager")).toBeVisible();
    await page.getByLabel("Search indicators").fill("Simple Moving");
    await page.getByRole("button", { name: /Simple Moving Average/ }).click();
    await expect(page.getByTestId("indicator-param-form")).toBeVisible();
    await page.getByLabel("Simple Moving Average period").fill("200");
    await page.getByTestId("add-indicator-confirm").click();
    await expect(page.getByTestId("indicator-manager")).toContainText("sma:200");
    // Validation: adding a 4th oscillator pane should be blocked
    await page.getByLabel("Search indicators").fill("Average True Range");
    await page.getByRole("button", { name: /Average True Range/ }).first().click();
    await page.getByTestId("add-indicator-confirm").click();
    await expect(page.getByTestId("indicator-manager").getByRole("alert")).toContainText("Max three oscillator panes");
    await page.getByRole("button", { name: "Close dialog" }).click();
    await expect(page.getByTestId("indicator-manager")).toHaveCount(0);
    await expect(page.getByTestId("indicator-row-sma:200")).toBeVisible({ timeout: 8000 });

    // Preset + server persistence + reload
    await page.getByTestId("open-indicators").click();
    await page.getByTestId("preset-volatility").click();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await expect.poll(async () => JSON.stringify(await apiJson(page, "/api/v1/layouts/default"))).toContain("keltner:20:10:2");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("quote-symbol")).toBeVisible();
    await page.getByTestId("open-indicators").click();
    await expect(page.getByTestId("indicator-manager")).toContainText("keltner:20:10:2");
    await expect(page.getByTestId("indicator-manager")).toContainText("atr:14");
    // Restore default layout for subsequent tests
    await page.getByTestId("preset-intraday_active").click();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("tab", { name: "Forecast" }).click();
    await expect(page.getByTestId("forecast-tab")).toBeVisible();
  });

  test("drawings: create trendline + horizontal, edit mode select/delete, undo, clear all, persistence across reload", async ({ page }) => {
    await openApp(page);
    const overlay = page.getByTestId("chart-overlay");
    await expect(overlay).toBeVisible();
    const host = page.getByTestId("chart-wrapper");
    const box = (await host.boundingBox())!;
    const clickAt = async (fx: number, fy: number) => {
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    };

    // Draw trendline (two clicks)
    await page.getByTestId("draw-menu").click();
    await page.getByTestId("draw-tool-trendline").click();
    await clickAt(0.45, 0.16);
    await clickAt(0.65, 0.24);
    await expect(page.locator('[data-testid="chart-overlay"] g[data-drawing-kind="trendline"]')).toHaveCount(1, { timeout: 6000 });
    await expect(page.getByTestId("selected-drawing-toolbar")).toBeVisible();

    // Horizontal line (single click)
    await page.getByTestId("draw-menu").click();
    await page.getByTestId("draw-tool-horizontal").click();
    await clickAt(0.5, 0.3);
    await expect(page.locator('[data-testid="chart-overlay"] g[data-drawing-kind="horizontal"]')).toHaveCount(1, { timeout: 6000 });
    await expect.poll(async () => (await apiJson<any[]>(page, "/api/v1/drawings?instrumentId=us_equity:SPY")).length).toBe(2);

    // Back to cursor + edit mode
    await page.getByTestId("draw-menu").click();
    await page.getByTestId("draw-tool-cursor").click();
    await page.getByTestId("draw-edit-toggle").click();

    // Click the trendline midpoint to select, then Delete key removes it
    const lineMid = await page.locator('[data-testid="chart-overlay"] g[data-drawing-kind="trendline"] line').boundingBox();
    // select via API-based element handle coordinates: click center of its bbox
    if (lineMid) await page.mouse.click(lineMid.x + lineMid.width / 2, lineMid.y + lineMid.height / 2);
    else await clickAt(0.55, 0.2);
    await expect(page.getByTestId("selected-drawing-toolbar")).toContainText("trendline");
    await page.keyboard.press("Delete");
    await expect(page.locator('[data-testid="chart-overlay"] g[data-drawing-kind="trendline"]')).toHaveCount(0);
    await expect.poll(async () => (await apiJson<any[]>(page, "/api/v1/drawings?instrumentId=us_equity:SPY")).length).toBe(1);

    // Undo restores it
    await page.getByTestId("draw-undo").click();
    await expect.poll(async () => (await apiJson<any[]>(page, "/api/v1/drawings?instrumentId=us_equity:SPY")).length).toBe(2);
    await expect(page.locator('[data-testid="chart-overlay"] g[data-drawing-kind="trendline"]')).toHaveCount(1);

    // Reload: drawings persist and are restored anchored to time+price
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("quote-symbol")).toBeVisible();
    await expect(page.locator('[data-testid="chart-overlay"] g[data-drawing-kind="trendline"]')).toHaveCount(1, { timeout: 8000 });
    await expect(page.locator('[data-testid="chart-overlay"] g[data-drawing-kind="horizontal"]')).toHaveCount(1);

    // Clear all with confirmation
    await page.getByTitle("Clear all drawings (asks to confirm)").click();
    await page.getByTestId("confirm-clear-drawings").click();
    await expect.poll(async () => (await apiJson<any[]>(page, "/api/v1/drawings?instrumentId=us_equity:SPY")).length).toBe(0);
    await page.getByTestId("draw-edit-toggle").click();
  });

  test("forecast READ copy, model card & track record modal, cone toggle", async ({ page }) => {
    await openApp(page);
    await page.getByTestId("copy-read").click();
    await expect(page.getByTestId("copy-read")).toContainText("Copied");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain("Not investment advice.");
    expect(clip).toContain("Model:");

    // Cone toggle
    await expect(page.locator('[data-testid="forecast-cone"]')).toHaveCount(1);
    await page.getByTestId("show-forecast-checkbox").click();
    await expect(page.locator('[data-testid="forecast-cone"]')).toHaveCount(0);
    await page.getByTestId("show-forecast-checkbox").click();
    await expect(page.locator('[data-testid="forecast-cone"]')).toHaveCount(1);

    // Model card modal
    await page.getByTestId("open-model-card").click();
    await expect(page.getByTestId("model-card-modal")).toBeVisible();
    const modal = page.getByTestId("model-card-modal");
    await expect(modal).toContainText("Out-of-sample scorecard");
    await expect(modal).toContainText("baseline_drift_vol");
    await expect(modal).toContainText("Limitations");
    const text = await modal.innerText();
    const hasMetrics = (await page.getByTestId("scorecard-metrics").count()) > 0;
    if (hasMetrics) {
      expect(text).toContain("Graded outcomes");
      expect(text).toContain("Brier score");
      expect(text).toContain("80% interval coverage");
    } else {
      expect(text).toContain("No graded outcomes yet");
    }
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByTestId("model-card-modal")).toHaveCount(0);

    // Settings → Data & Licenses shows provider + exact entitlement, no secret values
    await page.getByTestId("settings-button").click();
    await expect(page.getByTestId("data-licenses")).toContainText("Built-in Demo simulator");
    await expect(page.getByTestId("data-licenses")).toContainText("Simulated demo data");
    await expect(page.getByTestId("data-licenses")).toContainText("IEX-only real-time");
    await page.getByTestId("settings-tab-shortcuts").click();
    await expect(page.getByTestId("shortcuts-list")).toContainText("Open symbol search command palette");
    await page.getByTestId("settings-tab-about").click();
    await expect(page.getByTestId("about-disclosures")).toContainText("No broker connection, order placement, or real-money execution exists");
    await page.getByRole("button", { name: "Done" }).click();
  });

  test("server-side alerts: create pct_move + forecast alert, trigger log, toast, pause/delete", async ({ page }) => {
    await openApp(page);
    await page.getByTestId("alerts-bell").click();
    await expect(page.getByTestId("alerts-drawer")).toBeVisible();
    await page.getByTestId("alert-kind").selectOption("pct_move");
    await page.getByTestId("alert-param-thresholdPct").fill("0.0001");
    await page.getByTestId("alert-create").click();
    await expect(page.getByTestId("alerts-drawer")).toContainText("SPY % change reaches");
    await expect(page.getByTestId("alert-event-row").first()).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId("alert-event-row").first()).toContainText("Observation only, not an order");
    // one-shot -> triggered badge
    await expect(page.locator('[data-testid^="alert-row-"]').filter({ hasText: "% change reaches" }).first()).toContainText("triggered");
    // No duplicate triggers within short window
    const count1 = await page.getByTestId("alert-event-row").count();
    await page.waitForTimeout(700);
    expect(await page.getByTestId("alert-event-row").count()).toBe(count1);

    // Forecast probability alert (>= 0% always true for ok forecasts) fires on next finalized bar forecast.
    // Use repeating (not one-shot) so pause/resume remains available after the first trigger.
    await page.getByLabel("One-shot (disable after first trigger)").uncheck();
    await page.getByTestId("alert-kind").selectOption("forecast_prob");
    await page.getByTestId("alert-param-prob").fill("0");
    await page.getByTestId("alert-create").click();
    await expect(page.getByTestId("alerts-drawer")).toContainText("forecast P(up)");
    await expect
      .poll(async () => page.locator('[data-testid="alert-event-row"]').filter({ hasText: "forecast P(up)" }).count(), { timeout: 25000 })
      .toBeGreaterThan(0);

    // Pause and delete the forecast alert
    const forecastRow = page.locator('[data-testid^="alert-row-"]').filter({ hasText: "forecast P(up)" }).first();
    await forecastRow.getByRole("button", { name: "Pause alert" }).click();
    await expect(forecastRow).toContainText("paused");
    await forecastRow.getByRole("button", { name: "Delete alert" }).click();
    await expect(page.locator('[data-testid^="alert-row-"]').filter({ hasText: "forecast P(up)" })).toHaveCount(0);
    await page.getByTestId("alerts-close").click();
    await expect(page.getByTestId("alerts-drawer")).toHaveCount(0);
  });

  test("Analysis tab: evidence tally, grouped observations, forecast horizon comparison, key levels, volatility metrics, and no order UI/endpoints", async ({ page }) => {
    await openApp(page);
    await page.getByRole("tab", { name: "Analysis" }).click();
    await expect(page.getByTestId("analysis-tab")).toBeVisible();

    // Evidence tally + grouped observations (descriptive, not recommendation language)
    const tally = page.getByTestId("analysis-tally");
    await expect(tally).toContainText("Evidence tally");
    await expect(tally).toContainText("leaning upward");
    await expect(tally).toContainText("not a score, signal, or probability");
    const bodyText = await page.getByTestId("analysis-tab").innerText();
    expect(bodyText).toContain("Close vs session VWAP");
    expect(bodyText).toContain("RSI(14)");
    expect(bodyText).toContain("ATR(14) as % of price");
    expect(bodyText).toContain("Volume vs 20-bar average");
    expect(await page.getByTestId("analysis-tab").getByRole("button", { name: /^(buy|sell)$/i }).count()).toBe(0);
    expect(bodyText).not.toMatch(/strong buy/i);

    // Forecast horizon comparison rows
    const fcTable = page.getByTestId("analysis-forecasts");
    await expect(fcTable).toContainText("Forecast horizon comparison");
    await expect(fcTable).toContainText("5m");
    await expect(fcTable).toContainText("15m");
    await expect(fcTable).toContainText("30m");
    await expect(fcTable).toContainText("× ATR");
    await expect(fcTable).toContainText("P(up)");

    // Key levels table includes session, overlay, pivot, and volume-profile levels with distance
    const levels = page.getByTestId("analysis-levels");
    await expect(levels).toContainText("Key levels");
    await expect(levels).toContainText("Session VWAP");
    await expect(levels).toContainText("Bollinger upper");
    await expect(levels).toContainText("Pivot P");
    await expect(levels).toContainText("POC");
    await expect(levels).toContainText("Distance");

    // Volatility & range metrics
    const vol = page.getByTestId("analysis-volatility");
    await expect(vol).toContainText("ATR(14)");
    await expect(vol).toContainText("Bollinger bandwidth");
    await expect(vol).toContainText("Realized vol (20 bars)");
    await expect(vol).toContainText("20-bar range");

    // Analysis-only footer and absence of Paper tab / paper endpoints
    await expect(page.getByTestId("analysis-tab")).toContainText("Analysis-only workspace: no order placement, no broker connection");
    await expect(page.getByRole("tab", { name: "Paper" })).toHaveCount(0);
    const paperAccount = await page.evaluate(async () => { const r = await fetch("/api/v1/paper/account"); return { status: r.status }; });
    expect(paperAccount.status).toBe(404);
    const paperOrder = await page.evaluate(async () => { const r = await fetch("/api/v1/paper/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instrumentId: "us_equity:SPY", side: "buy", qty: "1", idempotencyKey: "e2e-no-orders-1" }) }); return { status: r.status }; });
    expect(paperOrder.status).toBe(404);

    // Replay rail no longer includes Paper tab (checked in replay flow); forecast tab still works
    await page.getByRole("tab", { name: "Forecast" }).click();
    await expect(page.getByTestId("forecast-tab")).toBeVisible();
  });

  test("Chart Recap replay: setup, deterministic playback controls, point-in-time forecasts, events, analysis, what-if, exit", async ({ page }) => {
    await openApp(page);
    await page.getByTestId("replay-toggle").click();
    await expect(page.getByTestId("replay-setup")).toBeVisible();
    await expect(page.getByTestId("replay-date")).toHaveValue("2026-12-22");
    await page.getByTestId("replay-start").click();
    await expect(page.getByTestId("replay-workspace")).toBeVisible();
    await expect(page.getByTestId("replay-controls")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("replay-rail")).toBeVisible();
    await expect(page.getByTestId("market-status-pill")).toHaveText("REPLAY");
    await expect(page.getByTestId("replay-controls")).toContainText("Hindsight simulation");

    // Paused initially, 15 bars visible at 1m (15:00 into session). Forecasts honestly show insufficient warm-up at this early bar.
    await expect(page.getByTestId("replay-play")).toContainText("Play");
    await expect(page.getByTestId("replay-controls")).toContainText("15/390 bars");
    await expect(page.getByTestId("replay-no-forecast")).toContainText("No historical forecast available for this bar.");

    // Step forward / back
    await page.getByTestId("replay-step-forward").click();
    await expect(page.getByTestId("replay-controls")).toContainText("16/390 bars");
    await page.getByTestId("replay-step-back").click();
    await expect(page.getByTestId("replay-controls")).toContainText("15/390 bars");

    // Seek to mid-session via scrubber → point-in-time forecasts + events available
    const scrub = page.getByTestId("replay-scrubber");
    const min = Number(await scrub.getAttribute("min"));
    const max = Number(await scrub.getAttribute("max"));
    await setRange(page, "replay-scrubber", min + (max - min) * 0.55);
    await expect(page.locator('[data-testid="replay-event-row"]').first()).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId("replay-forecast")).toBeVisible();
    await expect(page.getByTestId("replay-read")).toContainText("Not investment advice.");
    await expect(page.locator('[data-testid="forecast-cone"]')).toHaveCount(1);
    const clockBefore = await page.getByTestId("replay-clock").innerText();
    // Determinism: step back then forward returns to identical clock readout and indicator state
    await page.getByTestId("replay-step-back").click();
    const clockBack = await page.getByTestId("replay-clock").innerText();
    expect(clockBack).not.toBe(clockBefore);
    await page.getByTestId("replay-step-forward").click();
    await expect(page.getByTestId("replay-clock")).toHaveText(clockBefore);

    // Play/pause advances clock; speed select
    await page.getByTestId("replay-speed").selectOption("30");
    await page.getByTestId("replay-play").click();
    await expect(page.getByTestId("replay-play")).toContainText("Pause");
    await expect
      .poll(async () => (await page.getByTestId("replay-clock").innerText()) !== clockBefore, { timeout: 5000 })
      .toBe(true);
    await page.getByTestId("replay-play").click();
    await expect(page.getByTestId("replay-play")).toContainText("Play");
    const pausedClock = await page.getByTestId("replay-clock").innerText();
    await page.waitForTimeout(600);
    await expect(page.getByTestId("replay-clock")).toHaveText(pausedClock);

    // Events → what-if
    const eventRow = page.locator('[data-testid="replay-event-row"]').first();
    await eventRow.getByTestId("event-to-whatif").click();
    await expect(page.getByTestId("replay-whatif-tab")).toBeVisible();
    await page.getByTestId("whatif-size").fill("1000");
    await page.getByTestId("whatif-submit").click();
    await expect(page.getByTestId("whatif-result")).toContainText("Hypothetical result", { timeout: 8000 });
    await expect(page.getByTestId("whatif-result")).toContainText("Hindsight simulation, not a track record");
    await page.getByTestId("whatif-exit-type").selectOption("target_stop");
    await page.getByTestId("whatif-submit").click();
    await expect(page.getByTestId("whatif-result")).toContainText("stop-first");
    await expect(page.getByTestId("replay-whatif-tab")).toContainText("Options what-if");
    await expect(page.getByTestId("replay-whatif-tab")).toContainText("never synthesized");

    // Technicals tab in replay
    await page.getByRole("tab", { name: "Technicals" }).click();
    await expect(page.getByTestId("replay-technicals-tab")).toContainText("Computed from warm-up");
    // Replay Analysis tab uses only visible replay bars + point-in-time forecasts; no Paper tab exists
    await page.getByTestId("replay-rail").getByRole("tab", { name: "Analysis" }).click();
    await expect(page.getByTestId("replay-rail").getByTestId("analysis-tab")).toBeVisible();
    await expect(page.getByTestId("replay-rail").getByTestId("analysis-forecasts")).toContainText("Forecast horizon comparison");
    await expect(page.getByTestId("replay-rail").getByTestId("analysis-tally")).toContainText("Evidence tally");
    await expect(page.getByTestId("replay-rail").getByRole("tab", { name: "Paper" })).toHaveCount(0);

    // Session complete when scrubbed to end
    await setRange(page, "replay-scrubber", max);
    await expect(page.getByTestId("session-complete")).toBeVisible();
    await expect(page.getByTestId("replay-controls")).toContainText("Session complete");

    // Exit replay → live restored
    await page.getByTestId("exit-replay").click();
    await expect(page.getByTestId("replay-workspace")).toHaveCount(0);
    await expect(page.getByTestId("quote-symbol")).toHaveText("SPY");
    await expect(page.getByTestId("connection-status")).toHaveText("Connected");
    await page.getByRole("tab", { name: "Forecast" }).click();
    await expect(page.getByTestId("forecast-tab")).toBeVisible();
  });

  test("closed market behavior: frozen equity quote, CLOSED badges, forecast abstain + no cone, crypto still updates", async ({ page }) => {
    await openApp(page, "http://127.0.0.1:4318/?symbol=us_equity:SPY&interval=1m&mode=live");
    await expect(page.getByTestId("quote-session-badge")).toHaveText("CLOSED");
    await expect(page.getByTestId("market-status-pill")).toHaveText("CLOSED");
    await expect(page.getByTestId("closed-market-note")).toContainText("Market closed");
    await expect(page.getByTestId("closed-market-note")).toContainText("opens in");
    await expect(page.getByTestId("next-open-countdown")).toContainText("opens in");
    await expect(page.getByTestId("watchlist-row-SPY")).toContainText("CLOSED");
    await expect(page.getByTestId("watchlist-row-BTC-USD")).toContainText("24/7");

    // Equity quote frozen; crypto quote updates
    const spy1 = await page.getByTestId("quote-last").innerText();
    const btcLast1 = await page.getByTestId("watchlist-last-BTC-USD").innerText();
    await page.waitForTimeout(1800);
    await expect(page.getByTestId("quote-last")).toHaveText(spy1);
    await expect
      .poll(async () => (await page.getByTestId("watchlist-last-BTC-USD").innerText()) !== btcLast1, { timeout: 6000 })
      .toBe(true);

    // Forecast abstain cards + READ market closed message + no cone
    await expect(page.getByTestId("forecast-card-5m")).toContainText("Market closed — forecasts resume after the open");
    await expect(page.getByTestId("forecast-abstain-summary")).toContainText("forecasts resume after the open");
    await expect(page.getByTestId("read-text")).toContainText("Market closed — forecasts resume after the open");
    expect(await page.getByTestId("read-text").innerText()).not.toContain("probability");
    await expect(page.locator('[data-testid="forecast-cone"]')).toHaveCount(0);
    await expect(page.getByTestId("chart-closed-note")).toContainText("Market closed — no active forecast cone");

    // No trading UI exists; Analysis tab remains usable while closed (final snapshot) and paper endpoints are absent
    await expect(page.getByRole("tab", { name: "Paper" })).toHaveCount(0);
    await page.getByRole("tab", { name: "Analysis" }).click();
    await expect(page.getByTestId("analysis-tab")).toBeVisible();
    await expect(page.getByTestId("analysis-levels")).toContainText("Session VWAP");
    await page.getByTestId("watchlist-row-BTC-USD").click();
    await expect(page.getByTestId("quote-session-badge")).toHaveText("24/7");
    await page.getByRole("tab", { name: "Analysis" }).click();
    await expect(page.getByTestId("analysis-forecasts")).toContainText("Forecast horizon comparison");
  });

  test("accessibility & responsive: axe core page, keyboard focus, 1280/1100/900 layouts", async ({ page }) => {
    await openApp(page);
    const results = await new AxeBuilder({ page }).include("header").include("main").include("aside").analyze();
    const serious = results.violations.filter((v) => ["serious", "critical"].includes(v.impact ?? ""));
    if (serious.length) console.log("AXE SERIOUS:", JSON.stringify(serious.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => n.target) })), null, 2));
    expect(serious).toEqual([]);

    // Visible focus ring on keyboard navigation
    await page.keyboard.press("Tab");
    const focusedTag = await page.evaluate(() => document.activeElement?.tagName);
    expect(focusedTag).toBeTruthy();

    // Responsive checks: 1280 (full), 1100 (compact icon rail), 900 (notice)
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('aside[aria-label="Watchlist"]')).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(page.locator('aside[aria-label="Watchlist compact"]')).toBeVisible();
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(page.getByText("Full tooling is designed for desktop widths")).toBeVisible();
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(900);
  });
});
