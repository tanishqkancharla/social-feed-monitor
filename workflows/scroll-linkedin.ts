import { workflow } from "libretto";
import * as fs from "fs";
import * as path from "path";

type Input = {
  targetPosts?: number;
  outputFile?: string;
};

type Post = {
  author: string;
  authorProfileUrl: string;
  postUrl?: string;
  text: string;
  reactions: string;
  comments: string;
  reposts: string;
  externalLinks: string[];
};

type Output = {
  posts: Post[];
  outputFile: string;
};

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function guessActivityIdForPost(post: Post, payloads: string[]): string {
  const author = collapseWhitespace(post.author || "");
  const snippet = collapseWhitespace(post.text || "").slice(0, 100);
  const vanity = (() => {
    try {
      const u = new URL(post.authorProfileUrl || "");
      const parts = u.pathname.split("/").filter(Boolean);
      return parts.length >= 2 && parts[0] === "in" ? parts[1] : "";
    } catch {
      return "";
    }
  })();

  let best: { id: string; score: number } | null = null;

  for (const payload of payloads) {
    const activities = Array.from(
      payload.matchAll(/urn:li:activity:(\d{10,})/g),
    ).map((m) => ({ id: m[1], index: m.index || 0 }));
    if (activities.length === 0) continue;

    const anchors: Array<{ index: number; weight: number }> = [];

    if (author) {
      let idx = payload.indexOf(author);
      while (idx !== -1 && anchors.length < 3) {
        anchors.push({ index: idx, weight: 3 });
        idx = payload.indexOf(author, idx + author.length);
      }
    }

    if (snippet.length >= 30) {
      let idx = payload.indexOf(snippet);
      if (idx !== -1) anchors.push({ index: idx, weight: 4 });
    }

    if (vanity) {
      let idx = payload.indexOf(`https://www.linkedin.com/in/${vanity}`);
      if (idx !== -1) anchors.push({ index: idx, weight: 2 });
      idx = payload.indexOf(`profileCanonicalUrl\":\"https://www.linkedin.com/in/${vanity}`);
      if (idx !== -1) anchors.push({ index: idx, weight: 2 });
    }

    for (const anchor of anchors) {
      const nearest = activities
        .map((a) => ({ ...a, dist: Math.abs(a.index - anchor.index) }))
        .sort((a, b) => a.dist - b.dist)[0];
      if (!nearest) continue;
      if (nearest.dist > 40000) continue;

      const score = anchor.weight * 100000 - nearest.dist;
      if (!best || score > best.score) {
        best = { id: nearest.id, score };
      }
    }
  }

  return best?.id || "";
}

export default workflow<Input, Output>("scroll-linkedin", async (ctx, input): Promise<Output> => {
  const { page } = ctx;

  const TARGET = input.targetPosts || 50;
  const outputFile =
    input.outputFile ||
    path.resolve(process.cwd(), "linkedin_posts.json");

  const paginationPayloads: string[] = [];
  const responseHandler = async (response: any) => {
    try {
      const url = response.url();
      if (!url.includes("rsc-action/actions/pagination")) return;
      const body = await response.body();
      paginationPayloads.push(body.toString("utf8"));
    } catch {
      // best effort only
    }
  };
  page.on("response", responseHandler);

  console.log(`Starting LinkedIn extraction: target=${TARGET}, outputFile=${outputFile}`);

  await page.goto("https://www.linkedin.com/feed/");
  await page.waitForSelector("h2, h3, h4", { timeout: 15000 });

  await page.evaluate(() => {
    (window as any).__extractPosts = () => {
      const headings = Array.from(
        document.querySelectorAll("h2, h3, h4"),
      ).filter((h) => h.textContent?.trim() === "Feed post");

      return headings
        .map((heading) => {
          let container: HTMLElement | null = heading as HTMLElement;
          for (let i = 0; i < 10; i++) {
            container = container?.parentElement || null;
            if (!container) break;
            const menuBtn = container.querySelector(
              'button[aria-label^="Open control menu for post by"]',
            );
            const commentBtn = Array.from(
              container.querySelectorAll("button"),
            ).find((b) => b.textContent?.trim() === "Comment");
            if (menuBtn && commentBtn) break;
          }
          if (!container) return null;

          const menuBtn = container.querySelector(
            'button[aria-label^="Open control menu for post by"]',
          );
          if (!menuBtn) return null;

          const author =
            menuBtn
              .getAttribute("aria-label")
              ?.replace("Open control menu for post by ", "") || "";
          const profileLink = container.querySelector('a[href*="/in/"]');
          const authorProfileUrl = profileLink?.getAttribute("href") || "";

          const allHrefs = Array.from(container.querySelectorAll('a[href]'))
            .map((a) => a.getAttribute("href") || "")
            .filter(Boolean);
          const directPostHref =
            allHrefs.find(
              (h) =>
                h.includes("/feed/update/") ||
                h.includes("/posts/") ||
                h.includes("/pulse/"),
            ) || "";
          const activityMatch = container.outerHTML.match(/urn:li:activity:(\d{10,})/);
          const derivedPostUrl = activityMatch
            ? `https://www.linkedin.com/feed/update/urn:li:activity:${activityMatch[1]}/`
            : "";
          const postUrl = directPostHref
            ? directPostHref.startsWith("http")
              ? directPostHref
              : "https://www.linkedin.com" + directPostHref
            : derivedPostUrl;

          const skipPatterns = [
            "reacted",
            "reaction",
            "Video Player",
            "followers",
            "comments",
            "reposts",
          ];
          const spans = Array.from(container.querySelectorAll("span"));
          let text = "";
          for (const span of spans) {
            const parentHeading = span.closest("h2, h3, h4");
            if (parentHeading && parentHeading !== heading) continue;
            const t = (span as HTMLElement).innerText || "";
            if (t.length < 40) continue;
            if (skipPatterns.some((p) => t.includes(p))) continue;
            text = t.slice(0, 1000);
            break;
          }

          const reactionsEl = container.querySelector(
            'a[aria-label*="reacted"], a[aria-label*="reaction"]',
          );
          const reactions = reactionsEl?.getAttribute("aria-label") || "";
          const commentsEl = Array.from(
            container.querySelectorAll('button[aria-label]'),
          ).find((b) => {
            const label = b.getAttribute("aria-label") || "";
            return label.includes("comment") && label !== "Comment";
          });
          const comments = commentsEl?.getAttribute("aria-label") || "";
          const repostsEl = container.querySelector('a[aria-label*="repost"]');
          const reposts = repostsEl?.getAttribute("aria-label") || "";

          const externalLinks = Array.from(container.querySelectorAll('a[href]'))
            .map((a) => a.getAttribute("href") || "")
            .filter(
              (h) =>
                (h.includes("lnkd.in") || h.startsWith("http")) &&
                !h.includes("linkedin.com/feed") &&
                !h.includes("linkedin.com/in") &&
                !h.includes("linkedin.com/company") &&
                !h.includes("linkedin.com/search") &&
                !h.includes("linkedin.com/services") &&
                !h.includes("linkedin.com/posts") &&
                !h.includes("linkedin.com/pulse"),
            );

          return {
            author,
            authorProfileUrl: authorProfileUrl.startsWith("http")
              ? authorProfileUrl
              : "https://www.linkedin.com" + authorProfileUrl,
            postUrl,
            text,
            reactions,
            comments,
            reposts,
            externalLinks,
          };
        })
        .filter((p) => p && p.text.length > 0);
    };
  });

  const initialCount = await page.evaluate(
    () => ((window as any).__extractPosts() || []).length,
  );
  console.log(`Initial extraction: ${initialCount} posts`);

  const result = await page.evaluate(async (target: number) => {
    const allPosts: Record<string, any> = {};
    let staleRounds = 0;
    let lastCount = 0;

    for (let i = 0; i < 80; i++) {
      const headings = Array.from(
        document.querySelectorAll("h2, h3, h4"),
      ).filter((h) => h.textContent?.trim() === "Feed post");
      const lastH = headings[headings.length - 1];
      if (lastH) {
        lastH.scrollIntoView({ behavior: "smooth", block: "center" });
      }

      await new Promise((r) =>
        setTimeout(r, staleRounds > 2 ? 4000 : 2000),
      );

      const btns = document.querySelectorAll("button");
      for (const b of btns) {
        const txt = b.textContent?.trim().toLowerCase() || "";
        if (
          (txt === "load more" ||
            txt.includes("show more feed") ||
            txt.includes("new posts")) &&
          (b as HTMLElement).offsetParent !== null
        ) {
          b.click();
          await new Promise((r) => setTimeout(r, 2000));
        }
      }

      const newPosts = (window as any).__extractPosts() || [];
      for (const p of newPosts) {
        const key = p.author + ":" + p.text.substring(0, 80);
        if (!allPosts[key]) allPosts[key] = p;
      }

      const count = Object.keys(allPosts).length;
      if (count === lastCount) {
        staleRounds++;
        if (staleRounds > 8) {
          (window as any).__allPosts = allPosts;
          return "stopped:" + count;
        }
      } else {
        staleRounds = 0;
      }
      lastCount = count;
      if (count >= target) {
        (window as any).__allPosts = allPosts;
        return "done:" + count;
      }
    }

    (window as any).__allPosts = allPosts;
    return "loopEnd:" + Object.keys(allPosts).length;
  }, TARGET) as string;

  page.off("response", responseHandler);
  console.log(`Scroll complete: ${result}; captured payloads=${paginationPayloads.length}`);

  const rawPosts = await page.evaluate(() => {
    const allPosts = (window as any).__allPosts || {};
    return Object.values(allPosts).map((p: any) => {
      const ext = (p.externalLinks || [])
        .filter(
          (l: string) =>
            !l.includes("linkedin.com/search") &&
            !l.includes("linkedin.com/company") &&
            !l.includes("linkedin.com/services"),
        )
        .map((l: string) => {
          const m = l.match(/url=([^&]+)/);
          return m ? decodeURIComponent(m[1]) : l;
        })
        .filter((v: string, i: number, a: string[]) => a.indexOf(v) === i)
        .slice(0, 3);
      return {
        author: p.author,
        authorProfileUrl: p.authorProfileUrl,
        postUrl: p.postUrl || "",
        text: p.text?.substring(0, 600) || "",
        reactions: p.reactions,
        comments: p.comments,
        reposts: p.reposts || "",
        externalLinks: ext,
      };
    });
  }) as Post[];

  const posts = rawPosts.map((post) => {
    if (post.postUrl) return post;
    const activityId = guessActivityIdForPost(post, paginationPayloads);
    return activityId
      ? {
          ...post,
          postUrl: `https://www.linkedin.com/feed/update/urn:li:activity:${activityId}/`,
        }
      : post;
  });

  const enrichedCount = posts.filter((p) => p.postUrl).length;
  console.log(`Extraction complete: ${posts.length} posts, postUrls=${enrichedCount}`);

  fs.writeFileSync(outputFile, JSON.stringify(posts, null, 2));
  console.log(`Saved ${posts.length} posts to ${outputFile}`);

  return { posts, outputFile };
});
