import { chromium } from "playwright";

const BASE = "http://127.0.0.1:3001";
const results = [];

function logResult(label, ok, details) {
  results.push({ label, ok, details });
}

async function ensureChatReady(page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("helixclaw_onboarded", "true");
      localStorage.setItem("helixclaw_token", "helixclaw");
    } catch {}
  });
  await page.goto(`${BASE}/chat`, { waitUntil: "networkidle" });
  await page.waitForSelector('textarea[placeholder="Send a message"]', { timeout: 20000 });
}

async function sendMessage(page, text) {
  const textarea = page.locator('textarea[placeholder="Send a message"]');
  await textarea.fill(text);
  await page.keyboard.press("Enter");
}

async function waitForAssistantResponse(page) {
  await page.waitForTimeout(500);
  await page.waitForSelector('text=HelixClaw is thinking...', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2000);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

try {
  await ensureChatReady(page);

  // Test 1 — recall tool
  await sendMessage(page, "remember that I prefer dark mode interfaces");
  await waitForAssistantResponse(page);
  await sendMessage(page, "what are my preferences?");
  await waitForAssistantResponse(page);

  const recallToolCall = await page.locator('text=tool_call: recall').first().isVisible().catch(() => false);
  const recallCard = await page.locator('text=🔧 recall').first().isVisible().catch(() => false);
  if (recallToolCall || recallCard) {
    logResult("Test 1 — recall tool", true, "Recall tool call detected in chat UI");
  } else {
    const content = await page.locator('div').filter({ hasText: 'recall' }).first().textContent().catch(() => "");
    logResult("Test 1 — recall tool", false, `No recall tool_call found. First recall-related text: ${content || "(none)"}`);
  }

  // Test 2 — memory page
  await page.goto(`${BASE}/memory`, { waitUntil: "networkidle" });
  await page.waitForSelector('text=Facts', { timeout: 20000 });
  await page.waitForTimeout(2000);
  const memoryHasFact = await page.locator('text=dark mode').first().isVisible().catch(() => false);
  if (memoryHasFact) {
    logResult("Test 2 — memory page", true, "Found 'dark mode' fact on /memory");
  } else {
    logResult("Test 2 — memory page", false, "Did not find 'dark mode' fact on /memory");
  }

  // Test 3 — chat persistence
  await page.goto(`${BASE}/chat`, { waitUntil: "networkidle" });
  await page.waitForSelector('textarea[placeholder="Send a message"]', { timeout: 20000 });
  await page.waitForTimeout(1000);
  const hasPrefsMessage = await page.locator('text=what are my preferences?').first().isVisible().catch(() => false);
  logResult(
    "Test 3 — chat persistence",
    hasPrefsMessage,
    hasPrefsMessage ? "Chat history still present after navigation" : "Chat history missing after navigation"
  );
} catch (err) {
  logResult("Test run", false, String(err));
} finally {
  await browser.close();
}

for (const r of results) {
  const status = r.ok ? "PASS" : "FAIL";
  console.log(`${status} ${r.label}: ${r.details}`);
}
