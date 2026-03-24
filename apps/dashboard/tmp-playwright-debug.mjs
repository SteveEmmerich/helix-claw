import { chromium } from "playwright";

const BASE = "http://127.0.0.1:3001";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

await page.addInitScript(() => {
  try {
    localStorage.setItem("helixclaw_onboarded", "true");
    localStorage.setItem("helixclaw_token", "helixclaw");
  } catch {}
});

await page.goto(`${BASE}/chat`, { waitUntil: "networkidle" });
await page.waitForSelector('textarea[placeholder="Send a message"]', { timeout: 20000 });

const send = async (text) => {
  const textarea = page.locator('textarea[placeholder="Send a message"]');
  await textarea.fill(text);
  await page.keyboard.press("Enter");
};

await send("remember that I prefer dark mode interfaces");
await page.waitForTimeout(2000);
await send("what are my preferences?");
await page.waitForTimeout(3000);

const sessionId = await page.evaluate(() => sessionStorage.getItem("active_session"));
console.log("sessionStorage active_session:", sessionId);

await page.goto(`${BASE}/memory`, { waitUntil: "networkidle" });
await page.waitForTimeout(3000);
const memoryText = await page.textContent("body");
console.log("/memory body contains dark mode:", memoryText?.toLowerCase().includes("dark mode"));

await page.goto(`${BASE}/chat`, { waitUntil: "networkidle" });
await page.waitForTimeout(2000);
const chatText = await page.textContent("body");
console.log("/chat body contains preferences question:", chatText?.includes("what are my preferences"));

await browser.close();
