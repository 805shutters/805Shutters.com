// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CrmLoadingScreen, CRM_LOADING_TIMEOUT_MS } from "./CrmLoadingScreen";
type LoadingProps = NonNullable<Parameters<typeof CrmLoadingScreen>[0]>;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  vi.useRealTimers(); vi.restoreAllMocks();
});

it("bounds a hanging load and reloads without clearing the saved session", async () => {
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  window.localStorage.setItem("saved-session-test", "preserved");
  await act(async () => root.render(createElement(CrmLoadingScreen)));
  await act(async () => { await vi.advanceTimersByTimeAsync(CRM_LOADING_TIMEOUT_MS - 1); });
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("taking too long");
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(reload).toHaveBeenCalledOnce();
  expect(window.localStorage.getItem("saved-session-test")).toBe("preserved");
  window.localStorage.removeItem("saved-session-test");
});

it("honors explicit errors and retry handlers, then bounds a new attempt", async () => {
  const retry = vi.fn();
  await act(async () => root.render(createElement<LoadingProps>(CrmLoadingScreen, { error: "Service unavailable", onRetry: retry })));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Service unavailable");
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => root.render(createElement<LoadingProps>(CrmLoadingScreen, { onRetry: retry })));
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(CRM_LOADING_TIMEOUT_MS); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("taking too long");
});

it("cancels the deadline when jobs finish loading", async () => {
  await act(async () => root.render(createElement(CrmLoadingScreen)));
  await act(async () => root.render(createElement("div", null, "Active jobs")));
  await act(async () => { await vi.advanceTimersByTimeAsync(CRM_LOADING_TIMEOUT_MS); });
  expect(host.textContent).toBe("Active jobs");
  expect(vi.getTimerCount()).toBe(0);
});
