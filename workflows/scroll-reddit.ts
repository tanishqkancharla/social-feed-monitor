import { workflow } from "libretto";
import * as fs from "fs";
import * as path from "path";

type Input = {
  targetPosts?: number;
  outputFile?: string;
};

type Post = {
  id: string;
  subreddit: string;
  author: string;
  title: string;
  text: string;
  score: string;
  comments: string;
  link: string;
  externalLinks: string[];
};

type Notification = {
  type: string;
  text: string;
  context: string;
  time: string;
};

type Output = {
  posts: Post[];
  notifications: Notification[];
  outputFile: string;
};

export default workflow<Input, Output>("scroll-reddit", async (ctx, input): Promise<Output> => {
  const { page } = ctx;

  const TARGET = input.targetPosts || 50;
  const outputFile =
    input.outputFile ||
    path.resolve(process.cwd(), "reddit_feed.json");

  console.log(`Starting Reddit extraction: target=${TARGET}, outputFile=${outputFile}`);

  console.log("Fetching notifications...");
  await page.goto("https://www.reddit.com/notifications");
  await page.waitForTimeout(3000);

  const notifications = await page.evaluate(() => {
    const notifs: any[] = [];
    const items = document.querySelectorAll("div.flex.justify-between.items-start");

    items.forEach((item) => {
      const el = item as HTMLElement;
      const fullText = el.innerText?.trim() || "";
      if (fullText.length < 10) return;

      const titleEl = el.querySelector("div:first-child");
      const title = titleEl?.textContent?.trim() || "";
      const descEl = el.querySelector("span.line-clamp-2");
      const desc = descEl?.textContent?.trim() || "";
      const linkEl = el.querySelector("a[href]");
      const context = linkEl?.getAttribute("href") || "";
      const timeMatch = fullText.match(
        /(\d+[hmd]\s*ago|just now|\d+ (?:hour|minute|day|week|month)s? ago)/i,
      );
      const time = timeMatch?.[0] || "";

      const cleanText = (desc ? `${title}: ${desc}` : title)
        .replace(/\s+/g, " ")
        .trim();
      notifs.push({
        type: "notification",
        text: cleanText,
        context,
        time,
      });
    });

    if (notifs.length === 0) {
      const h1 = document.querySelector("h1");
      const container = h1?.closest("div") || document.querySelector('[role="main"]');
      if (container) {
        const seen = new Set<string>();
        container.querySelectorAll("a[href]").forEach((a) => {
          const parent = a.closest("div");
          if (!parent) return;
          const text = (parent as HTMLElement).innerText?.trim() || "";
          if (text.length > 15 && text.length < 500 && !seen.has(text)) {
            seen.add(text);
            notifs.push({
              type: "notification",
              text: text.slice(0, 500),
              context: a.getAttribute("href") || "",
              time: "",
            });
          }
        });
      }
    }

    return notifs.slice(0, 30);
  }) as Notification[];

  console.log(`Found ${notifications.length} notifications`);

  console.log("Navigating to home feed...");
  await page.goto("https://www.reddit.com/");
  try {
    await page.waitForFunction(
      () => document.querySelectorAll("shreddit-post").length > 0,
      { timeout: 15000 },
    );
  } catch {
    await page.waitForTimeout(5000);
  }

  await page.evaluate(() => {
    (window as any).__redditPosts = {};
    (window as any).__extractReddit = () => {
      const postEls = document.querySelectorAll("shreddit-post");
      const posts: any[] = [];

      postEls.forEach((el) => {
        const id = el.getAttribute("id") || "";
        const title = el.getAttribute("post-title") || "";
        const subreddit = el.getAttribute("subreddit-prefixed-name") || "";
        const author = el.getAttribute("author") || "";
        const score = el.getAttribute("score") || "0";
        const commentCount = el.getAttribute("comment-count") || "0";
        const permalink = el.getAttribute("permalink") || "";
        const link = permalink ? "https://www.reddit.com" + permalink : "";

        const bodyEl = el.querySelector('[slot="text-body"]');
        const text = (bodyEl as HTMLElement)?.innerText?.trim().slice(0, 600) || "";

        const externalLinks = Array.from(el.querySelectorAll('a[href]'))
          .map((a) => a.getAttribute("href") || "")
          .filter(
            (h) => h.startsWith("http") && !h.includes("reddit.com") && !h.includes("redd.it"),
          )
          .slice(0, 3);

        if (title.length > 0 && id) {
          posts.push({
            id,
            subreddit,
            author,
            title,
            text,
            score,
            comments: commentCount,
            link,
            externalLinks,
          });
        }
      });

      const store = (window as any).__redditPosts;
      let newCount = 0;
      for (const p of posts) {
        if (!store[p.id]) {
          store[p.id] = p;
          newCount++;
        }
      }
      return { total: Object.keys(store).length, newCount };
    };

    (window as any).__extractReddit();
  });

  const initialCount = (await page.evaluate(
    () => Object.keys((window as any).__redditPosts).length,
  )) as number;
  console.log(`Initial extraction: ${initialCount} posts`);

  let staleRounds = 0;
  let lastCount = initialCount;

  for (let i = 0; i < 80; i++) {
    await page.evaluate(() => {
      window.scrollBy(0, window.innerHeight * 2.5);
    });
    await page.waitForTimeout(staleRounds > 2 ? 3500 : 2000);

    const result = (await page.evaluate(
      () => (window as any).__extractReddit(),
    )) as { total: number; newCount: number };

    if (result.total === lastCount) {
      staleRounds++;
      if (staleRounds > 10) {
        console.log(`Stopped scrolling: stale for ${staleRounds} rounds at ${result.total} posts`);
        break;
      }
    } else {
      staleRounds = 0;
    }

    lastCount = result.total;
    console.log(`Scroll ${i + 1}: ${result.total} total posts (+${result.newCount} new)`);

    if (result.total >= TARGET) {
      console.log(`Reached target: ${result.total} posts`);
      break;
    }
  }

  const posts = (await page.evaluate(() => {
    return Object.values((window as any).__redditPosts).map((p: any) => ({
      ...p,
      externalLinks: (p.externalLinks || [])
        .map((l: string) => {
          try {
            const u = new URL(l);
            if (u.hostname.includes("google.com")) {
              return u.searchParams.get("q") || u.searchParams.get("url") || l;
            }
          } catch {}
          return l;
        })
        .filter((v: string, i: number, a: string[]) => a.indexOf(v) === i)
        .slice(0, 3),
    })) as any[];
  })) as Post[];

  console.log(`Extraction complete: ${posts.length} posts, ${notifications.length} notifications`);

  const output = { posts, notifications };
  fs.writeFileSync(outputFile, JSON.stringify(output, null, 2));
  console.log(`Saved to ${outputFile}`);

  return { posts, notifications, outputFile };
});
