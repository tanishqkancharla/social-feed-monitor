# Social Feed Monitor

Automated social feed monitoring for LinkedIn, X (Twitter), and Reddit. Uses [Libretto](https://libretto.sh) workflows to extract posts from your feeds, then an AI agent analyzes them for:

1. **Posts worth commenting on** — where you have genuine expertise to add
2. **Generally interesting posts** — aligned with your interests

Designed to run with [Craft Agent](https://craft.do) as scheduled automations (2x daily), but the Libretto workflows can also be run standalone.

## How it works

```
Libretto workflow (browser automation)
  → scrolls your feed, extracts posts as JSON
  → agent analyzes posts against your profile
  → presents comment opportunities + interesting posts
```

The workflows run using your saved browser auth profiles — no API keys needed. They use your actual logged-in feed, so results reflect your follows/algorithm.

## Setup

### 1. Install dependencies

```bash
npm install
```

This installs the [Libretto CLI](https://libretto.sh).

### 2. Create your profile

```bash
cp profile.example.md profile.md
```

Edit `profile.md` with your expertise, current goals, and engagement style. This is what the agent uses to decide which posts to surface.

### 3. Save auth profiles

You need to log into each platform once so Libretto can reuse your session:

**LinkedIn:**
```bash
libretto open https://linkedin.com --session login-linkedin
# Log in manually in the browser window
libretto save linkedin.com --session login-linkedin
libretto close --session login-linkedin
```

**X (Twitter):**
```bash
libretto open https://x.com --session login-x
# Log in manually
libretto save x.com --session login-x
libretto close --session login-x
```

**Reddit:**
```bash
libretto open https://reddit.com --session login-reddit
# Log in manually
libretto save reddit.com --session login-reddit
libretto close --session login-reddit
```

### 4. Test a workflow

```bash
# LinkedIn (headless)
libretto run ./workflows/scroll-linkedin.ts --headless --auth-profile linkedin.com

# X (headless)
libretto run ./workflows/scroll-x.ts --headless --auth-profile x.com

# Reddit (headed — headless is unreliable for Reddit)
libretto run ./workflows/scroll-reddit.ts --headed --auth-profile reddit.com
```

Each workflow saves its output as a JSON file in the current directory.

## Using with Craft Agent

### Skills

Copy the `skills/` directory into your Craft Agent workspace. The skills tell the agent how to run each workflow and analyze the results.

### Automations

Copy `automations.example.json` to `automations.json` in your workspace and adjust:
- **Cron schedules** — default is 10am and 1pm
- **Timezone** — default is `America/Los_Angeles`

### Running manually

In Craft Agent, just say:
- "Run the @scroll-linkedin skill"
- "Run the @scroll-x skill"
- "Run the @reddit-monitor skill"

## Customization

### Post count

Pass a custom target via workflow params:

```bash
libretto run ./workflows/scroll-linkedin.ts --headless --auth-profile linkedin.com --params '{"targetPosts": 100}'
```

### X dedup history

The X workflow tracks which posts you've already seen in `x_summary_history.json`. Delete this file to reset.

### Auth expiry

Sessions expire periodically. If a workflow fails with an auth error, re-run the `libretto open` / `libretto save` flow for that platform.

## File structure

```
workflows/
  scroll-linkedin.ts   # LinkedIn feed extraction
  scroll-x.ts          # X feed extraction
  scroll-reddit.ts     # Reddit feed + notifications extraction
skills/
  scroll-linkedin/     # Craft Agent skill for LinkedIn
  scroll-x/            # Craft Agent skill for X
  reddit-monitor/      # Craft Agent skill for Reddit
profile.example.md     # Template — copy to profile.md
automations.example.json  # Example Craft Agent automation schedule
```
