import { workflow } from "libretto";
import * as fs from "fs";
import * as path from "path";

type Input = {
  targetPosts?: number;
  outputFile?: string;
  summaryHistoryFile?: string;
  maxPasses?: number;
  scrollsPerTab?: number;
};

type Post = {
  id: string;
  author: string;
  handle: string;
  text: string;
  link: string;
  time: string;
  externalLinks: string[];
};

type Output = {
  posts: Post[];
  outputFile: string;
};

export default workflow<Input, Output>("scroll-x", async (ctx, input): Promise<Output> => {
  const { page } = ctx;

  const TARGET = input.targetPosts || 50;
  const MAX_PASSES = input.maxPasses || 4;
  const SCROLLS_PER_TAB = input.scrollsPerTab || 8;
  const outputFile =
    input.outputFile ||
    path.resolve(process.cwd(), "x_posts.json");
  const summaryHistoryFile =
    input.summaryHistoryFile ||
    path.resolve(process.cwd(), "x_summary_history.json");

  let historyIds: string[] = [];
  try {
    const raw = fs.readFileSync(summaryHistoryFile, "utf-8");
    const history = JSON.parse(raw);
    historyIds = Array.isArray(history)
      ? history
          .map((entry: any) => (typeof entry === "string" ? entry : entry.id))
          .filter(Boolean)
      : [];
  } catch {
    console.log("No summary history found, starting fresh");
  }

  console.log(
    `Starting X extraction: target=${TARGET}, historyIds=${historyIds.length}`,
  );

  await page.goto("https://x.com/home", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('article[data-testid="tweet"]', { timeout: 20000 });
  await page.waitForTimeout(3000);

  await page.evaluate((ids: string[]) => {
    (window as any).__xHistoryIds = new Set(ids);
    (window as any).__xPosts = [];
    (window as any).__xSeenIds = new Set();
    (window as any).__extract = function () {
      const posts = Array.from(
        document.querySelectorAll('article[data-testid="tweet"]'),
      )
        .map((el) => {
          const linkEl = el.querySelector('a[href*="/status/"]');
          const href = linkEl?.getAttribute("href") || "";
          const id = href.split("/status/")[1]?.split("?")[0] || "";
          const userHandle = href.split("/status/")[0]?.replace("/", "") || "";
          const text =
            (el.querySelector('[data-testid="tweetText"]') as HTMLElement)
              ?.innerText?.slice(0, 1000) || "";
          const author =
            (el.querySelector('[data-testid="User-Name"]') as HTMLElement)
              ?.innerText?.split("\n")[0] || "";
          const time = el.querySelector("time")?.getAttribute("datetime") || "";
          const allLinks = Array.from(
            el.querySelectorAll('[data-testid="tweetText"] a[href]'),
          )
            .map((a) => a.getAttribute("href"))
            .filter(
              (h) =>
                h &&
                !h.includes("x.com/") &&
                !h.includes("twitter.com/") &&
                h.startsWith("http"),
            );

          return {
            id,
            author,
            handle: userHandle,
            text,
            link: id ? "https://x.com/" + userHandle + "/status/" + id : "",
            time,
            externalLinks: allLinks,
          };
        })
        .filter((p) => p.id && p.text.length > 0);

      const w = window as any;
      const newPosts = posts.filter(
        (p) => !w.__xSeenIds.has(p.id) && !w.__xHistoryIds.has(p.id),
      );
      newPosts.forEach((p) => w.__xSeenIds.add(p.id));
      w.__xPosts.push(...newPosts);
      return w.__xPosts.length;
    };

    (window as any).__extract();
  }, historyIds);

  const extractCount = async (waitMs = 1200) => {
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    return (await page.evaluate(() => (window as any).__extract())) as number;
  };

  const getTotal = async () => {
    return (await page.evaluate(() => (window as any).__xPosts.length)) as number;
  };

  const tabNames = ((await page.locator('[role="tab"]').evaluateAll((els) =>
    els
      .map((el) => (el.textContent || "").trim())
      .filter(Boolean),
  )) as string[]).filter((name, idx, arr) => arr.indexOf(name) === idx);

  console.log(`Tabs found: ${tabNames.join(", ") || "none"}`);

  const tabYields: Record<string, number> = {};

  for (let pass = 1; pass <= MAX_PASSES; pass++) {
    let passGain = 0;
    console.log(`Starting pass ${pass}/${MAX_PASSES}`);

    for (const tabName of tabNames) {
      const beforeTab = await getTotal();
      const tab = page.locator('[role="tab"]').filter({ hasText: tabName }).first();
      if ((await tab.count()) === 0) continue;

      await tab.click();
      let currentTotal = await extractCount(2500);
      let staleScrolls = 0;

      for (
        let scroll = 0;
        scroll < SCROLLS_PER_TAB && currentTotal < TARGET;
        scroll++
      ) {
        const beforeScroll = currentTotal;

        await page.mouse.wheel(0, 1800);
        currentTotal = await extractCount(1800);

        if (currentTotal === beforeScroll) {
          await page.keyboard.press("PageDown").catch(() => {});
          currentTotal = await extractCount(1200);
        }

        const gained = currentTotal - beforeScroll;
        if (gained === 0) {
          staleScrolls++;
          if (staleScrolls >= 3) break;
        } else {
          staleScrolls = 0;
        }
      }

      const tabGain = currentTotal - beforeTab;
      tabYields[tabName] = (tabYields[tabName] || 0) + tabGain;
      passGain += tabGain;
      console.log(
        `Pass ${pass} - ${tabName}: +${tabGain} (total: ${currentTotal})`,
      );

      if (currentTotal >= TARGET) break;
    }

    const total = await getTotal();
    console.log(`Pass ${pass} complete: +${passGain}, total=${total}`);

    if (total >= TARGET) break;
    if (passGain === 0) break;
  }

  const posts = (await page.evaluate(() =>
    JSON.parse(JSON.stringify((window as any).__xPosts)),
  )) as Post[];

  console.log(
    `Extraction complete: ${posts.length} posts (tab yields: ${JSON.stringify(tabYields)})`,
  );

  fs.writeFileSync(outputFile, JSON.stringify(posts, null, 2));
  console.log(`Saved ${posts.length} posts to ${outputFile}`);

  return { posts, outputFile };
});
